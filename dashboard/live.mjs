import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { gunzipSync } from 'node:zlib';
import { ledgerCoverage, mergeLedgerCoverage, normalizeLedgerEntry, roomEntities, roomView } from './domain.mjs';
import { createRoomFeed } from './live-rooms.mjs';
import { createRoomJournal } from './room-events.mjs';

const day = 24 * 60 * 60 * 1000;
const historyPageSize = 20;
const historyRefresh = 90_000;
// Space automatic reads across all owned rooms and shards to leave room in the daily Memory quota.
const summaryReadSlot = 90_000;
const policyReadSlot = 10 * 60_000;
const roomSampleInterval = 60_000;
const api = 'https://screeps.com/api/';

function rateLimitRetryAt(resetAt) {
    const now = Date.now();
    return resetAt > now ? resetAt + 1000 : now + 6 * 60_000;
}

export async function createLiveProvider({ writes = false, fetcher = fetch,
    secrets = '.secret.json', ledgerPath = 'build/dashboard/ledger.json',
    roomHistoryPath = 'build/dashboard/room-events.json', wait = delay, connect } = {}) {
    const { main } = JSON.parse(await readFile(secrets, 'utf8'));
    if (main?.hostname !== 'screeps.com' || !main.token) throw Error('缺少官服连接配置。');
    const roomFeed = createRoomFeed({ token: main.token, connect });
    const roomJournal = createRoomJournal(roomHistoryPath);
    const journalTicks = new Map();
    const cache = new Map();
    let ledger;
    let ledgerPromise;
    let nextSync = 0;
    let ledgerBackfill;
    let memoryRetryAt = 0;
    let ownedScope;
    let observer;
    let stopped = false;

    async function request(path, query = {}, body) {
        const url = new URL(path, api);
        for (const [key, value] of Object.entries(query)) url.searchParams.set(key, value);
        const response = await fetcher(url, {
            method: body ? 'POST' : 'GET',
            headers: { 'X-Token': main.token, ...(body ? { 'Content-Type': 'application/json' } : {}) },
            body: body ? JSON.stringify(body) : undefined,
            redirect: 'error', signal: AbortSignal.timeout(12_000)
        });
        const resetAt = Number(response.headers.get('x-ratelimit-reset')) * 1000;
        if (!response.ok) throw Error('Screeps 接口 HTTP ' + response.status, { cause: { status: response.status, resetAt } });
        const data = await response.json();
        if (data.ok !== 1) throw Error('Screeps 未接受请求。');
        return { data, remaining: response.headers.get('x-ratelimit-remaining'), resetAt };
    }

    const get = async (path, query) => (await request(path, query)).data;
    function memo(key, ms, call, { keepLastOnError = false } = {}) {
        const now = Date.now();
        const saved = cache.get(key);
        if (saved?.pending) return saved.pending;
        if (saved && now < saved.until) return saved.error ? Promise.reject(saved.error) : Promise.resolve(saved.value);
        const pending = Promise.resolve().then(call).then((value) => {
            if (cache.get(key)?.pending === pending) cache.set(key, { value, until: Date.now() + ms });
            return value;
        }, (error) => {
            if (!keepLastOnError) {
                if (cache.get(key)?.pending === pending) cache.delete(key);
                throw error;
            }
            const until = error.cause?.status === 429
                ? error.cause.retryAt ?? rateLimitRetryAt(error.cause.resetAt)
                : Date.now() + Math.min(ms, roomSampleInterval);
            const hasPrevious = saved && Object.hasOwn(saved, 'value');
            if (cache.get(key)?.pending === pending) {
                cache.set(key, hasPrevious ? { value: saved.value, until } : { error, until });
            }
            if (hasPrevious) return saved.value;
            throw error;
        });
        cache.set(key, { pending });
        return pending;
    }

    async function memory(shard, path) {
        if (Date.now() < memoryRetryAt) throw Error('Screeps Memory 读取等待限额重置。', {
            cause: { status: 429, retryAt: memoryRetryAt }
        });
        const result = await request('user/memory', { shard, path }).catch((error) => {
            if (error.cause?.status === 429) memoryRetryAt = Math.max(memoryRetryAt, rateLimitRetryAt(error.cause.resetAt));
            throw error;
        });
        const { data } = result.data;
        if (result.remaining === '0') memoryRetryAt = Math.max(memoryRetryAt, rateLimitRetryAt(result.resetAt));
        return typeof data === 'string' && data.startsWith('gz:')
            ? JSON.parse(gunzipSync(Buffer.from(data.slice(3), 'base64')))
            : data;
    }

    async function scope(requested) {
        const account = await memo('account', 30_000, () => get('auth/me'));
        if (!account._id) throw Error('Screeps 账号未返回身份。');
        const owned = await memo('rooms/' + account._id, 120_000, () => get('user/rooms', { id: account._id }));
        const shards = Object.fromEntries(Object.entries(owned.shards || {}).filter(([, rooms]) => Array.isArray(rooms) && rooms.length));
        const active = Object.keys(account.cpuShard || {}).filter((shard) => account.cpuShard[shard] > 0);
        const shard = Object.hasOwn(shards, requested) ? requested
            : active.find((name) => Object.hasOwn(shards, name)) || Object.keys(shards)[0] || active[0] || 'shard3';
        shards[shard] ||= [];
        const roomCount = Object.values(shards).reduce((count, rooms) => count + rooms.length, 0);
        ownedScope = { account, shards, shard, until: Date.now() + 120_000,
            summaryInterval: Math.max(1, roomCount) * summaryReadSlot,
            policyInterval: Object.keys(shards).length * policyReadSlot };
        return ownedScope;
    }

    async function readPolicy(shard) {
        const scoped = await scope(shard);
        if (shard && shard !== scoped.shard) throw Error('分片不在当前房间范围。');
        const rawPolicy = await memory(scoped.shard, 'colony.strategy');
        if (!rawPolicy?.active) throw Error('当前分片缺少 Colony 策略。');
        return { rawPolicy, rooms: scoped.shards[scoped.shard] };
    }

    function readRoomSummary(account, shard, room, interval) {
        return memo('summary/' + shard + '/' + room, interval, async () => {
            const summary = await memory(shard, 'colony.rooms.' + room + '.summary');
            const sampledAt = Date.now();
            await roomJournal.observe([account._id, shard, room], { summary, observedAt: sampledAt }).catch(() => {});
            return { summary, sampledAt };
        }, { keepLastOnError: true });
    }

    function readRoomSample(shard, room) {
        return memo('room-sample/' + shard + '/' + room, roomSampleInterval, async () => {
            const { objects } = await get('game/room-objects', { shard, room });
            if (!Array.isArray(objects)) throw Error('Screeps 房间快照格式不完整。');
            return { source: 'sample', receivedAt: Date.now(), entities: roomEntities(objects) };
        }, { keepLastOnError: true });
    }

    function startObservation() {
        if (observer || stopped) return;
        const collect = async () => {
            let interval = 240_000;
            try {
                const { account, shards, summaryInterval } = await scope();
                interval = Math.max(interval, summaryInterval);
                for (const [shard, names] of Object.entries(shards)) {
                    for (const room of names) {
                        if (stopped) return;
                        await readRoomSummary(account, shard, room, summaryInterval).catch(() => {});
                    }
                }
            } catch {
                // Keep existing local evidence during outages and try again next interval.
            } finally {
                if (!stopped) observer = setTimeout(collect, interval).unref();
            }
        };
        observer = setTimeout(collect, 0).unref();
        void history().catch(() => {});
    }

    async function dashboard(requested, view = 'rooms') {
        const includeRooms = view === 'rooms';
        const key = 'dashboard/' + (requested || 'default') + (includeRooms ? '' : '/' + view);
        return memo(key, 15_000, async () => {
            const { account, shards, shard, summaryInterval, policyInterval } = await scope(requested);
            const frames = includeRooms ? shards[shard].map((room) => roomFeed.peek(shard, room)) : [];
            const ticks = frames.filter((frame) => frame.source === 'stream' && Number.isSafeInteger(frame.tick))
                .map((frame) => frame.tick);
            let clock = ticks.length ? Math.max(...ticks) : null;
            if (includeRooms && clock === null) {
                clock = memo('clock/' + shard, 30_000,
                    async () => (await get('game/time', { shard })).time ?? null).catch(() => null);
            }
            const strategy = view === 'earnings' ? null : memo('policy/' + shard, policyInterval,
                () => memory(shard, 'colony.strategy'), { keepLastOnError: true }).catch(() => null);
            const [tick, policy, ...rooms] = await Promise.all([
                clock,
                strategy,
                ...frames.map(async ({ name: room, source }) => {
                    const [sample, terrain, bot] = await Promise.all([
                        source === 'stream' ? null : readRoomSample(shard, room).catch(() => null),
                        memo('terrain/' + shard + '/' + room, 24 * 60 * 60 * 1000,
                            async () => (await get('game/room-terrain', { shard, room, encoded: 1 })).terrain[0].terrain,
                            { keepLastOnError: true }
                        ).catch(() => null),
                        readRoomSummary(account, shard, room, summaryInterval).catch(() => null)
                    ]);
                    let frame = roomFeed.peek(shard, room);
                    if (frame.source !== 'stream' && sample && sample.receivedAt > (frame.receivedAt ?? -1)) frame = sample;
                    return { ...roomView(room, terrain, [], bot?.summary), ...frame.entities, observed: !!frame.entities,
                        entitySource: frame.source, entityTick: frame.tick ?? null, entityReceivedAt: frame.receivedAt ?? null,
                        forecast: frame.forecast ?? null,
                        summarySampledAt: bot?.sampledAt ?? null };
                })
            ]);
            return { mode: 'live', shard, shards, rooms, tick, sampledAt: Date.now(),
                account: { credits: account.money ?? account.credits ?? null, cpu: account.cpuShard?.[shard] ?? null },
                rawPolicy: policy };
        });
    }

    async function liveRooms(requested, room) {
        // Dashboard and the low-frequency observer refresh ownership. Every high-frequency read stays in process.
        if (!ownedScope) return { shard: requested ?? null, rooms: [] };
        const { account, shards } = ownedScope;
        const shard = requested ?? ownedScope.shard;
        const names = shards[shard] || [];
        const rooms = roomFeed.rooms(shard, room ? names.filter((name) => name === room) : names);
        for (const frame of rooms) {
            if (frame.source !== 'stream' || !Number.isSafeInteger(frame.tick)) continue;
            const key = shard + '/' + frame.name;
            if ((journalTicks.get(key) ?? -1) >= frame.tick) continue;
            journalTicks.set(key, frame.tick);
            void roomJournal.observe([account._id, shard, frame.name], {
                entityTick: frame.tick, observedAt: frame.receivedAt, haulers: frame.entities.haulers
            }).catch(() => {
                if (journalTicks.get(key) === frame.tick) journalTicks.delete(key);
            });
        }
        return { shard, rooms };
    }

    async function roomHistory(shard, room) {
        const known = ownedScope && ownedScope.until > Date.now() ? ownedScope : await scope(shard);
        if (!known.shards[shard]?.includes(room)) return null;
        return roomJournal.history([known.account._id, shard, room]);
    }

    async function readHistoryPage(page) {
        const { data, remaining, resetAt } = await request('user/money-history', { page });
        if (!Array.isArray(data.list) || typeof data.hasMore !== 'boolean') throw Error('市场流水格式不完整。');
        const waitUntil = remaining !== null && Number(remaining) <= 8 ? rateLimitRetryAt(resetAt) : 0;
        return { rows: data.list.map(normalizeLedgerEntry).filter(Boolean), hasMore: data.hasMore, waitUntil };
    }

    async function syncLedger() {
        const { account } = await scope();
        if (!ledger) {
            const saved = await readFile(ledgerPath, 'utf8').then(JSON.parse).catch(() => null);
            if (saved?.account === account._id && Array.isArray(saved.entries)) ledger = saved;
        }
        const now = Date.now();
        if (ledger?.retryAt > now) {
            nextSync = ledger.retryAt;
            return ledger;
        }
        const cutoff = now - 7 * day;
        const oldIds = new Set(ledger?.entries.map((entry) => entry.id));
        const fresh = [];
        let pagesRead = 0;
        let overlap = false;
        let oldestReturnedAt = ledger?.oldestReturnedAt ?? null;
        let waitUntil = 0;
        // Leave budget for the player's other market history readers.
        for (let page = 0; page < (ledger ? 8 : 26); page++) {
            const next = await readHistoryPage(page).catch((error) => {
                if (!pagesRead) throw error;
                waitUntil = rateLimitRetryAt(error.cause?.resetAt);
                return null;
            });
            if (!next) break;
            pagesRead++;
            fresh.push(...next.rows);
            overlap = next.rows.some((row) => oldIds.has(row.id));
            waitUntil = next.waitUntil;
            if (!next.hasMore) oldestReturnedAt = fresh.at(-1)?.at ?? oldestReturnedAt;
            if (overlap || !next.hasMore || waitUntil || fresh.at(-1)?.at <= cutoff) break;
        }

        const byId = new Map([...(ledger?.entries ?? []), ...fresh].map((row) => [row.id, row]));
        let ranges = mergeLedgerCoverage([...ledgerCoverage(ledger), { from: fresh.at(-1)?.at, to: now }]);
        const latest = ranges.at(-1);
        const previous = ranges.at(-2);
        if (overlap && !waitUntil && latest?.from > Math.max(cutoff, oldestReturnedAt ?? cutoff)) {
            // Resume from the latest continuous range. Older disconnected entries do not count toward this page.
            const latestIds = new Set([...byId.values()].filter((row) => row.at >= latest.from).map((row) => row.id));
            const pageStart = Math.max(pagesRead, Math.floor((latestIds.size - 1) / historyPageSize));
            const pageLimit = previous ? 18 : 2;
            let from = latest.from;
            for (let page = pageStart; page < pageStart + pageLimit; page++) {
                const next = await readHistoryPage(page).catch((error) => {
                    waitUntil = rateLimitRetryAt(error.cause?.resetAt);
                    return null;
                });
                if (!next) break;
                waitUntil = next.waitUntil;
                if (page === pageStart && pageStart > pagesRead && !next.rows.some((row) => latestIds.has(row.id))) break;
                for (const row of next.rows) byId.set(row.id, row);
                from = Math.min(from, next.rows.at(-1)?.at ?? from);
                if (!next.hasMore) oldestReturnedAt = from;
                if (!next.hasMore || waitUntil || from <= cutoff || from <= previous?.to) break;
            }
            ranges = mergeLedgerCoverage([...ranges, { from, to: latest.from }]);
        }
        const retainFrom = cutoff - day;
        const coverageRanges = ranges.filter(({ to }) => to >= retainFrom)
            .map(({ from, to }) => ({ from: Math.max(from, retainFrom), to }));
        const entries = [...byId.values()].filter((row) => row.at >= retainFrom)
            .sort((a, b) => b.at - a.at);
        ledger = { account: account._id, entries, coverageRanges,
            coveredFrom: coverageRanges[0]?.from ?? null, syncedAt: fresh.length || !ledger ? now : ledger.syncedAt,
            oldestReturnedAt, retryAt: waitUntil || null };
        const result = ledgerPath + '.tmp';
        try {
            await mkdir(dirname(ledgerPath), { recursive: true });
            await writeFile(result, JSON.stringify(ledger), 'utf8');
            await rename(result, ledgerPath);
        } catch {
            // The current session can still use its in-memory ledger.
        }
        nextSync = Math.max(now + historyRefresh, waitUntil);
        return ledger;
    }

    function scheduleLedgerBackfill() {
        clearTimeout(ledgerBackfill);
        const previous = ledgerCoverage(ledger).at(-2);
        if (!observer || stopped || !previous || previous.to < Date.now() - 7 * day) return;
        ledgerBackfill = setTimeout(() => void history().catch(() => {}), Math.max(1000, nextSync - Date.now())).unref();
    }

    async function history() {
        if (ledgerPromise) return ledgerPromise;
        if (Date.now() < nextSync && ledger) return ledger;
        ledgerPromise = syncLedger().catch((error) => {
            nextSync = error.cause?.status === 429 ? rateLimitRetryAt(error.cause.resetAt) : Date.now() + historyRefresh;
            if (ledger) return ledger;
            throw error;
        }).finally(() => {
            ledgerPromise = null;
            scheduleLedgerBackfill();
        });
        return ledgerPromise;
    }

    async function apply(shard, change) {
        if (!writes) return { outcome: 'readonly' };
        const key = JSON.stringify(change.key);
        const value = JSON.stringify(change.after);
        const expected = JSON.stringify(change.before);
        const source = JSON.stringify(change.source);
        const expression = `(() => { const p = Colony.policy(); if (p.active !== "empire" || p.values[${key}] !== ${expected} || p.sources[${key}] !== ${source}) return "strategy_changed"; return Colony.set(${key}, ${value}).values[${key}]; })()`;
        try {
            await request('user/console', {}, { expression, shard });
        } catch {
            // A transport failure can occur after acceptance. Read back without resending.
        }
        for (let attempt = 0; attempt < 5; attempt++) {
            await wait(3000);
            const p = await memory(shard, 'colony.strategy').catch(() => null);
            if (p?.active === 'empire' && p.overrides?.[change.key] === change.after) {
                cache.delete('policy/' + shard);
                for (const scopeKey of [shard, 'default']) {
                    cache.delete('dashboard/' + scopeKey);
                    cache.delete('dashboard/' + scopeKey + '/strategy');
                }
                return { outcome: 'confirmed', value: change.after };
            }
        }
        return { outcome: 'unknown' };
    }
    return { writable: writes, dashboard, liveRooms, roomHistory, startObservation,
        ledger: history, policyState: readPolicy, apply,
        close: () => {
            stopped = true;
            clearTimeout(observer);
            clearTimeout(ledgerBackfill);
            roomFeed.close();
        } };
}

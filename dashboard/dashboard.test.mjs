import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rmdir, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { aggregateLedger, normalizeLedgerEntry, previewPolicy, productionComparison, roomEntities, roomView, strategyView } from './domain.mjs';
import { createDashboardServer } from './server.mjs';
import { createDemoProvider } from './demo.mjs';
import { createLiveProvider } from './live.mjs';
import { createRoomFeed } from './live-rooms.mjs';
import { createRoomJournal } from './room-events.mjs';
import { updateControllerForecast } from './room-progress.mjs';
import { Strategy } from '../colony/policy.js';

class RoomSocket extends EventTarget {
    readyState = 1;
    sends = [];
    send(message) { this.sends.push(message); }
    frame(value) {
        this.dispatchEvent(new MessageEvent('message', {
            data: typeof value === 'string' ? value : JSON.stringify(value)
        }));
    }
    close() { this.readyState = 3; this.dispatchEvent(new Event('close')); }
}

test('room details carry the batch quote, physical progress, hold reason and settled profit', () => {
    const batch = { mode: 'active', status: 'held', reason: 'below_profit_floor',
        quote: { product: 'OH', quantity: 500, estimatedProfit: -5000 },
        active: { id: 'W49N41/100', product: 'OH', quantity: 500, produced: 200, terminal: 40, sold: 0, profit: null },
        last: { id: 'W49N41/80', product: 'OH', quantity: 300, produced: 300, sold: 300, profit: 11500,
            sales: 32000, boughtCost: 14000, ownedValue: 4000, freight: 2500 } };
    const room = roomView('W49N41', null, [], { tick: 150, productionBatch: batch });
    assert.equal(room.productionBatch.active.terminal, 40);
    assert.equal(room.productionBatch.quote.estimatedProfit, -5000);
    assert.equal(room.productionBatch.reason, 'below_profit_floor');
    assert.equal(room.productionBatch.last.profit, 11500);
    assert.equal(roomView('W49N41', null, [], { tick: 150 }).productionBatch, null);
});

test('the room view distinguishes blocked Link geometry from a full construction queue', () => {
    const blockers = [{ x: 34, y: 34, type: 'lab' }];
    const blocked = roomView('W49N42', null, [], {
        planning: { blueprint: { linkPlan: { status: 'blocked', reason: 'warehouse_link_conflict', blockers } } }
    });
    assert.equal(blocked.linkPlan.status, 'blocked');
    assert.deepEqual(blocked.linkPlan.blockers, blockers);
    assert.equal(blocked.linkPlan.reason, 'warehouse_link_conflict');

    const planned = roomView('W49N42', null, [], {
        links: { proven: ['west-source'] },
        planning: { blueprint: { linkPlan: { status: 'planned', hub: { x: 34, y: 34 } } },
            construction: { linkHold: 'site_limit' } }
    });
    assert.equal(planned.linkPlan.status, 'planned');
    assert.equal(planned.linkPlan.constructionHold, 'site_limit');
    assert.deepEqual(planned.linkPlan.provenSources, ['west-source']);
});

test('the chain comparison applies the same OH cost and preparation hours to two actual settlements', () => {
    const direct = { sold: 500, economics: { sales: 270000, newMaterials: 0, freight: 3000, addedLabTicks: 0 } };
    const processed = { sold: 500, economics: { sales: 2800000, newMaterials: 1350000, freight: 20000, addedLabTicks: 9500 } };
    const options = { sourceCost: 150000, sourceLabTicks: 2000, tickMs: 4500 };
    const comparison = productionComparison(direct, processed, options);
    assert.equal(comparison.quantity, 500);
    assert.equal(comparison.direct.netProfit, 117000);
    assert.equal(comparison.direct.labHours, 2.5);
    assert.equal(comparison.direct.perLabHour, 46800);
    assert.equal(comparison.processed.netProfit, 1280000);
    assert.equal(comparison.processed.labHours, 14.375);
    assert.equal(comparison.processed.perLabHour, 89043.478);
    assert.equal(productionComparison(direct, { ...processed, sold: 300 }, options), null);
});

test('room journal archives a finished night incident across restarts without counting it twice', async (t) => {
    const dir = await mkdtemp(join(tmpdir(), 'colony-room-incidents-'));
    const file = join(dir, 'events.json');
    t.after(async () => { await unlink(file).catch(() => {}); await rmdir(dir); });
    const night = Date.parse('2026-12-11T02:13:00+08:00');
    const started = { id: 'threat/400', kind: 'threat', tick: 400, at: night, players: ['wanderer'],
        attackers: [], hits: 0, damage: 0, controllerHits: 0, unknownHits: 0, peakHostiles: 2,
        targetTypes: [], lossCount: 0, losses: [] };
    const settled = { ...started, attackers: ['rival'], hits: 2, damage: 310,
        firstHitTick: 401, firstHitAt: night + 9000, lastHitTick: 405, lastHitAt: night + 27000,
        targetTypes: ['spawn'], endedTick: 421, endedAt: night + 4500 * 21, lossCount: 1,
        losses: [{ type: 'spawn', name: 'Spawn4', x: 18, y: 20 }] };
    const scope = ['example', 'shard3', 'W49N42'];
    const report = (tick, records, active = null) => ({
        observedAt: night + 8 * 3600000, summary: { tick, roomIncidents: { sinceAt: night - 1000, records, active } }
    });
    let journal = createRoomJournal(file);
    await journal.observe(scope, report(430, [settled]));
    journal = createRoomJournal(file);
    await journal.observe(scope, report(410, [], started));
    await journal.observe(scope, report(430, [settled]));
    await journal.observe(scope, report(431, [], started));
    const history = await journal.history(scope);
    assert.equal(history.incidentSinceAt, night - 1000);
    assert.deepEqual(history.incidents, [settled], 'keep native event time and the settled record after restarting');
    assert.deepEqual((await journal.history(['example', 'shard2', 'W49N42'])).incidents ?? [], []);
    assert.deepEqual(roomView('W49N42', null, [], report(430, [settled]).summary).latestThreat, settled);
});

test('transport history records proven changes and completed windows once across restart', async (t) => {
    const dir = await mkdtemp(join(tmpdir(), 'colony-room-events-'));
    const file = join(dir, 'events.json');
    t.after(async () => { await unlink(file).catch(() => {}); await rmdir(dir); });
    let journal = createRoomJournal(file);
    const scope = ['fixture', 'shard3', 'W49N42'];
    const sample = (tick, flow = {}, extra = {}) => ({
        tick, reason: 'haul_backlog',
        energyFlow: { fields: [{ id: 'mine', waiting: 1800, pressure: true }], ...flow },
        ...extra
    });
    const window = (end, count) => ({
        start: end - 300, end, delivered: { mine: count }, fullTicks: { mine: 25 }, stockIn: 2250
    });
    await journal.observe(scope, { observedAt: 1000, summary: sample(1000, { lastWindow: window(990, 2600) }) });
    await journal.observe(scope, { observedAt: 1100, summary: sample(1001, { lastWindow: window(990, 2600) }) });
    await journal.observe(scope, { observedAt: 1200, summary: sample(1002, {
        lastWindow: { start: 1000, end: 1002, delivered: { mine: 60 } },
        recovery: { state: 'draining', reason: 'capacity_shortfall', waiting: 1800 }
    }) });
    await journal.observe(scope, { observedAt: 1300, entityTick: 1002, haulers: [{ name: 'existing', capacity: 500 }] });
    await journal.observe(scope, { observedAt: 1400, entityTick: 1003, haulers: [
        { name: 'existing', capacity: 500 }, { name: 'new', capacity: 500 }
    ] });
    const final = sample(1302, {
        fields: [{ id: 'mine', waiting: 300, pressure: false }],
        lastWindow: { ...window(1290, 3000), waiting: { mine: 300 } },
        lastRecovery: { state: 'recovered', verifiedAt: 1290, initialWaiting: 1800, waiting: 300, delivered: 3000 }
    }, { reason: 'sustained_surplus' });
    await journal.observe(scope, { observedAt: 2000, summary: final });
    await journal.observe(scope, { observedAt: 2100, summary: sample(1002) });
    journal = createRoomJournal(file);
    await journal.observe(scope, { observedAt: 2200, summary: final });
    const history = await journal.history(scope);
    assert.equal(history.startedAt, 1000);
    assert.equal(history.events.filter((e) => e.kind === 'window').length, 2);
    assert.equal(history.events.filter((e) => e.kind === 'hauler').length, 1);
    assert.equal(history.events.find((e) => e.kind === 'hauler').actor.name, 'new');
    assert.equal(history.events.find((e) => e.kind === 'verified').metrics.finalWaiting, 300);
    assert.equal(history.events.find((e) => e.kind === 'diagnosis').reason, 'capacity_shortfall');
    assert.equal(history.events.filter((e) => e.kind === 'pressure').length, 2);
    assert.equal((await journal.history(['fixture', 'shard2', 'W49N42'])).events.length, 0);
});

test('upgrade pace compares actual observation intervals for adjacent delivery windows', async () => {
    const journal = createRoomJournal();
    const scope = ['fixture', 'shard3', 'W49N42'];
    const observe = (tick, end, actions, goal = 'rcl5') => journal.observe(scope, {
        observedAt: tick * 1000,
        summary: { tick, progression: { goal, stats: { upgraded: actions } },
            energyFlow: { lastWindow: { start: end - 300, end, delivered: { mine: 2800 } } } }
    });
    await observe(1000, 990, 11);
    await observe(1305, 1290, 111);
    await observe(1605, 1590, 211);
    await observe(1905, 1890, 3, 'rcl6');
    const { events } = await journal.history(scope);
    assert.deepEqual(events[1].metrics.pace, { actions: 100, from: 1305, to: 1605, previousRate: 98.4, rate: 100 });
    assert.equal(events[0].metrics.pace, null);
});

test('room subscriptions share a connection and reconcile incremental updates', () => {
    let clock = 100_000;
    const sockets = [];
    const feed = createRoomFeed({
        token: 'fixture', now: () => clock,
        connect: () => { const socket = new RoomSocket(); sockets.push(socket); return socket; }
    });
    try {
        const collect = () => feed.rooms('shard3', ['W49N42'])[0];
        assert.equal(collect().source, 'waiting');
        collect();
        assert.equal(sockets.length, 1);
        const first = sockets[0];
        first.dispatchEvent(new Event('open'));
        first.frame('auth ok renewed-fixture');
        assert.deepEqual(first.sends, ['auth fixture', 'subscribe room:shard3/W49N42']);
        const send = (packet) => first.frame(['room:shard3/W49N42', packet]);
        send({ objects: {
            s: { type: 'source', x: 27, y: 23, energy: 2000 },
            c: { type: 'container', x: 28, y: 23, store: { energy: 1000 } },
            u: { type: 'creep', x: 25, y: 23 },
            w: { type: 'storage', x: 34, y: 35, store: { energy: 11000, O: 100 } }
        } });
        assert.equal(collect().tick, null, 'a full frame can arrive without a game tick');
        clock += 4000;
        send({ gameTime: 84760550, objects: {
            c: { store: { energy: 750 } }, u: null,
            w: { store: { energy: 11250 } }
        } });
        const updated = collect();
        assert.equal(updated.source, 'stream');
        assert.equal(updated.tick, 84760550);
        assert.equal(updated.entities.energy, 11250);
        assert.equal(updated.entities.storage.O, 100);
        assert.deepEqual(updated.entities.fieldWaiting, [{ id: 's', waiting: 750 }]);
        assert.equal(updated.entities.units, 0);
        clock += 4000;
        send({ gameTime: 84760551, objects: {} });
        assert.equal(collect().tick, 84760551);
        first.close();
        assert.equal(collect().source, 'stale');
        clock += 12000;
        collect();
        assert.equal(sockets.length, 2);
        sockets[1].dispatchEvent(new Event('open'));
        sockets[1].frame('auth ok renewed-fixture');
        sockets[1].frame(['room:shard3/W49N42', { objects: { w: { type: 'storage', x: 34, y: 35,
            store: { energy: 12000 } } } }]);
        const reconnected = collect();
        assert.equal(reconnected.entities.energy, 12000);
        assert.equal(reconnected.entities.tiles.length, 1, 'reconnection starts from a fresh full frame');
    } finally {
        feed.close();
    }
});

test('room snapshot distinguishes owned and hostile actors, and preserves construction and retirement evidence', () => {
    const controller = { type: 'controller', user: 'owned', x: 3, y: 3, level: 4, progress: 800, progressTotal: 0 };
    const objects = [controller,
        { _id: 'tower-site', type: 'constructionSite', structureType: 'tower', user: 'owned', x: 6, y: 7, progress: 20, progressTotal: 100 },
        { _id: 'ally', type: 'creep', user: 'owned', x: 4, y: 4 },
        { _id: 'enemy', type: 'powerCreep', user: 'other', x: 4, y: 5 },
        { _id: 'unknown', type: 'creep', x: 4, y: 6 },
        { _id: 'invader', type: 'creep', user: 'Invader', x: 4, y: 7 },
        { _id: 'link', type: 'link', user: 'owned', x: 8, y: 9 }];
    const room = roomView('W49N41', '', objects, {
        phase: 'industrial', tick: 100, objective: { goal: 'produce' }, planning: {
            tick: 99, perimeter: { state: 'sealed', ramparts: 53 },
            lifecycle: { job: { id: 'link', type: 'link', from: { x: 8, y: 9 }, action: 'remove',
                phase: 'drain', reason: 'controller_link_idle' } },
            network: { removal: { mode: 'auto', last: { id: 'road', tile: 510, outcome: 'pending' } } }
        }
    });
    assert.equal(room.phase, 'industrial');
    assert.equal(room.progressTotal, 405000, 'the official room payload can report zero for a valid RCL threshold');
    assert.deepEqual(room.tiles.filter((tile) => tile.hostile).map(({ id }) => id), ['enemy', 'invader']);
    assert.deepEqual(room.tiles.filter((tile) => tile.type === 'constructionSite').map(({ structureType, progress, progressTotal }) =>
        [structureType, progress, progressTotal]), [['tower', 20, 100]]);
    assert.equal(room.hostiles, 2);
    assert.equal(roomEntities([{ type: 'creep', user: 'unknown' }]).hostiles, null);
    assert.equal(room.perimeter.state, 'sealed');
    assert.deepEqual(room.retirements.map(({ id, x, y, phase }) => [id, x, y, phase]),
        [['link', 8, 9, 'drain'], ['road', 10, 10, 'verify']]);
    assert.deepEqual(roomView('W49N41', '', objects, { planning: { lifecycle: { last: { id: 'link', action: 'remove' } } } }).retirements, []);
});

test('room inspection keeps observed structure, resource and unit details', () => {
    const objects = [
        { _id: 'ctrl', type: 'controller', user: 'owned', x: 3, y: 3, level: 4, progress: 800, progressTotal: 0 },
        { _id: 'lab', type: 'lab', user: 'owned', x: 14, y: 15, hits: 480, hitsMax: 500, cooldown: 4,
            store: { energy: 1600, H: 23, O: 0 }, storeCapacity: 5000,
            storeCapacityResource: { energy: 2000, H: 3000, O: null }, actionLog: { runReaction: { x: 14, y: 15 } } },
        { _id: 'hauler', type: 'creep', user: 'owned', name: 'hauler-0123456789abcdef01234567-100',
            x: 14, y: 15, hits: 160, hitsMax: 300, ageTime: 200, fatigue: 0, store: { energy: 0 }, storeCapacity: 100,
            body: [{ type: 'carry', hits: 60, boost: 'KH' }, { type: 'carry', hits: 0 }, { type: 'move', hits: 100 }],
            actionLog: { build: null, repair: { x: 14, y: 15 }, say: { message: 'ignored' } } },
        { _id: 'source', type: 'source', x: 15, y: 17, energy: 0, energyCapacity: 3000, nextRegenerationTime: 220 },
        { _id: 'mineral', type: 'mineral', x: 16, y: 18, mineralType: 'O', mineralAmount: 120, density: 3 },
        { _id: 'road', type: 'road', x: 17, y: 18 }
    ];
    const tiles = new Map(roomEntities(objects).tiles.map((tile) => [tile.id, tile]));
    const lab = tiles.get('lab').details;
    assert.deepEqual(lab.store, { energy: 1600, H: 23 });
    assert.deepEqual(lab.capacityByResource, { energy: 2000, H: 3000 });
    assert.equal(lab.hits, 480);
    assert.equal(lab.cooldown, 4);
    assert.deepEqual(lab.actions, ['runReaction']);
    const unit = tiles.get('hauler').details;
    assert.equal(unit.allegiance, 'owned');
    assert.equal(unit.role, 'hauler');
    assert.equal(unit.ageTime, 200);
    assert.equal(unit.fatigue, 0);
    assert.deepEqual(unit.store, {});
    assert.deepEqual(unit.body, [
        { type: 'carry', parts: 2, active: 1, boosts: { KH: 1 } },
        { type: 'move', parts: 1, active: 1 }
    ]);
    assert.deepEqual(unit.actions, ['repair']);
    assert.equal(tiles.get('ctrl').details.progressTotal, 405000);
    assert.deepEqual(tiles.get('source').details, { energyCapacity: 3000, nextRegenerationTime: 220 });
    assert.deepEqual(tiles.get('mineral').details, { mineralType: 'O', mineralAmount: 120, density: 3 });
    assert.equal(tiles.get('road').details, undefined);
});

test('room inspection reconciles nested deltas without losing a moving unit or showing cleared actions', (t) => {
    const socket = new RoomSocket();
    const feed = createRoomFeed({ token: 'fixture', connect: () => socket });
    t.after(() => feed.close());
    const collect = () => feed.rooms('shard3', ['W49N42'])[0];
    collect();
    socket.frame('auth ok fixture');
    const send = (gameTime, objects) => socket.frame(['room:shard3/W49N42', { gameTime, objects }]);
    send(100, { u: { type: 'creep', x: 10, y: 10, body: [{ type: 'carry', hits: 100 }, { type: 'move', hits: 100 }],
        store: { energy: 40, OH: 5 }, actionLog: { repair: { x: 10, y: 11 }, heal: { x: 10, y: 10 } } } });
    send(101, { u: { y: 11, body: { 0: { hits: 0 } }, store: { energy: 0 }, actionLog: { repair: null } } });
    assert.deepEqual(collect().entities.tiles[0], {
        id: 'u', type: 'creep', x: 10, y: 11, name: null, energy: 0, hostile: false,
        details: { store: { OH: 5 }, body: [
            { type: 'carry', parts: 1, active: 0 }, { type: 'move', parts: 1, active: 1 }
        ], actions: ['heal'] }
    });
    send(102, { u: { actionLog: null } });
    assert.equal(collect().entities.tiles[0].details.actions, undefined);
});

test('room stream marks real construction changes and estimates upgrading from current-level observations', () => {
    let wall = 100_000;
    const socket = new RoomSocket();
    const feed = createRoomFeed({ token: 'fixture', connect: () => socket, now: () => wall });
    const scope = ['shard3', 'W49N42'];
    const channel = 'room:' + scope.join('/');
    try {
        feed.rooms(scope[0], [scope[1]]);
        socket.dispatchEvent(new Event('open'));
        socket.frame('auth ok fixture');
        const send = (gameTime, objects) => {
            wall = gameTime * 4000;
            socket.frame([channel, { gameTime, objects }]);
            return feed.peek(...scope);
        };
        const initial = send(100, {
            controller: { type: 'controller', user: 'owned', x: 10, y: 10, level: 4, progress: 600, progressTotal: 405000 },
            site: { type: 'constructionSite', structureType: 'extension', x: 5, y: 5, progress: 20, progressTotal: 100 }
        });
        assert.equal(initial.forecast.state, 'collecting');
        assert.equal(initial.entities.tiles.find((tile) => tile.id === 'site').building, false);
        const working = send(130, { controller: { progress: 660 }, site: { progress: 30 } });
        assert.equal(working.entities.tiles.find((tile) => tile.id === 'site').building, true);
        const upgraded = send(160, { controller: { progress: 780 } });
        assert.equal(upgraded.entities.tiles.find((tile) => tile.id === 'site').building, false);
        assert.equal(upgraded.forecast.nextRcl, 5);
        assert.equal(upgraded.forecast.rate, 3);
        assert.equal(upgraded.forecast.trend, 'accelerating');
        assert.equal(upgraded.forecast.estimatedAt, wall + Math.ceil((405000 - 780) / 3) * 4000);
        send(190, {});
        const stopped = send(220, {});
        assert.equal(stopped.forecast.state, 'stalled');
        assert.equal(stopped.forecast.estimatedAt, null);
        const next = send(221, { controller: { level: 5, progress: 20 } });
        assert.equal(next.forecast.state, 'collecting');
        assert.equal(next.forecast.nextRcl, 6);
        assert.equal(next.entities.progressTotal, 1215000, 'a level change without a threshold does not inherit the previous one');
        socket.close();
        assert.equal(feed.peek(...scope).forecast, null);
    } finally {
        feed.close();
    }
});

test('the first room estimate needs 12 ticks and real progress, then gains a longer evidence window', () => {
    const samples = [];
    const another = [];
    const forecast = (window, tick, progress) => updateControllerForecast(window,
        { rcl: 4, progress, progressTotal: 405000 }, tick, tick * 4500);
    forecast(samples, 100, 1000);
    assert.equal(forecast(samples, 111, 1033).state, 'collecting');
    const first = forecast(samples, 112, 1036);
    assert.equal(first.state, 'advancing');
    assert.equal(first.provisional, true);
    assert.equal(first.elapsed, 12);
    assert.equal(first.rate, 3);
    assert.equal(first.estimatedAt, 112 * 4500 + Math.ceil((405000 - 1036) / 3) * 4500);
    assert.equal(forecast(samples, 160, 1180).provisional, false);

    forecast(another, 100, 1000);
    assert.equal(forecast(another, 112, 1000).state, 'collecting');
    assert.equal(forecast(another, 160, 1000).state, 'stalled');
});

test('a renewed room socket reuses recent upgrade samples and drops them after a long absence', (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const sockets = [];
    let now = 1_000_000;
    const feed = createRoomFeed({ token: 'fixture', now: () => now,
        connect: () => { const socket = new RoomSocket(); sockets.push(socket); return socket; } });
    const shard = 'shard3';
    const name = 'W49N42';
    const channel = 'room:' + shard + '/' + name;
    const collect = () => feed.rooms(shard, [name])[0];
    const open = (socket) => {
        socket.dispatchEvent(new Event('open'));
        socket.frame('auth ok fixture');
    };
    const frame = (socket, tick, progress) => socket.frame([channel, { gameTime: tick, objects: {
        c: { type: 'controller', user: 'owned', x: 20, y: 20, level: 4, progress }
    } }]);
    try {
        collect();
        open(sockets[0]);
        frame(sockets[0], 100, 1000);
        now += 60 * 4500;
        frame(sockets[0], 160, 1180);
        assert.equal(collect().forecast.state, 'advancing');

        sockets[0].close();
        assert.equal(feed.peek(shard, name).forecast, null);
        now += 18_000;
        assert.equal(collect().source, 'stale');
        open(sockets[1]);
        frame(sockets[1], 164, 1192);
        assert.equal(feed.peek(shard, name).forecast?.state, 'advancing');

        t.mock.timers.tick(45_000);
        now += 45_000;
        assert.equal(feed.peek(shard, name).source, 'waiting');
        collect();
        open(sockets[2]);
        frame(sockets[2], 174, 1222);
        assert.equal(feed.peek(shard, name).forecast?.state, 'advancing');

        t.mock.timers.tick(45_000);
        now += 31 * 60_000;
        collect();
        open(sockets[3]);
        frame(sockets[3], 600, 2500);
        assert.equal(feed.peek(shard, name).forecast?.state, 'collecting');
    } finally {
        feed.close();
    }
});

test('one-second room reads share one socket and issue no official HTTP calls even after the scope cache expires', async (t) => {
    const dir = await mkdtemp(join(tmpdir(), 'colony-dashboard-room-feed-'));
    const secrets = join(dir, 'fixture.json');
    await writeFile(secrets, JSON.stringify({ main: { hostname: 'screeps.com', token: 'fixture' } }));
    t.after(async () => { await unlink(secrets); await rmdir(dir); });
    let now = 1_000_000;
    let warmed = false;
    t.mock.method(Date, 'now', () => now);
    const paths = [];
    const sockets = [];
    const fetcher = async (url) => {
        paths.push(url.pathname);
        if (url.pathname === '/api/auth/me') return Response.json({ ok: 1, _id: 'fixture', cpuShard: { shard3: 20 } });
        if (url.pathname === '/api/user/rooms') return Response.json({ ok: 1, shards: { shard3: warmed ? ['W49N41', 'W49N42'] : [] } });
        throw Error('Unexpected upstream path ' + url.pathname);
    };
    const adapter = await createLiveProvider({ fetcher, secrets, roomHistoryPath: null,
        connect: () => { const socket = new RoomSocket(); sockets.push(socket); return socket; } });
    t.after(() => adapter.close());
    assert.deepEqual(await adapter.liveRooms('shard3', 'W49N42'), { shard: 'shard3', rooms: [] });
    assert.deepEqual(paths, [], 'unprimed fast requests also stay local');
    warmed = true;
    await adapter.dashboard('shard3', 'earnings');
    const start = paths.length;
    const server = createDashboardServer(adapter).listen(0, '127.0.0.1');
    t.after(() => new Promise((done) => server.close(done)));
    await new Promise((done) => server.once('listening', done));
    const origin = 'http://127.0.0.1:' + server.address().port;
    for (let second = 0; second <= 125; second++) {
        now = 1_000_000 + second * 1000;
        const { rooms } = await fetch(origin + '/api/rooms/live?shard=shard3&room=W49N42').then((res) => res.json());
        assert.deepEqual(rooms.map(({ name }) => name), ['W49N42']);
        if (second === 0) {
            sockets[0].dispatchEvent(new Event('open'));
            sockets[0].frame('auth ok fixture');
        }
        sockets[0].frame(['room:shard3/W49N42', { gameTime: 500 + second, objects: {} }]);
    }
    assert.equal(paths.length, start, 'no auth, Memory or snapshot calls were added by detail refreshes');
    assert.equal(sockets.length, 1);
    assert.deepEqual(sockets[0].sends, ['auth fixture', 'subscribe room:shard3/W49N42']);
});

test('dashboard views share Memory reads and limit room snapshots during a stream outage', async (t) => {
    const started = Date.parse('2026-12-10T10:20:00+08:00');
    let now = started;
    t.mock.method(Date, 'now', () => now);
    const dir = await mkdtemp(join(tmpdir(), 'colony-dashboard-samples-'));
    const secrets = join(dir, 'fixture.json');
    await writeFile(secrets, JSON.stringify({ main: { hostname: 'screeps.com', token: 'fixture' } }));
    t.after(async () => { await unlink(secrets); await rmdir(dir); });

    const rooms = ['W49N41', 'W49N42'];
    const calls = [];
    const resetAt = started + 240_000;
    const fetcher = async (url) => {
        const path = url.pathname;
        calls.push({ path, selection: url.searchParams.get('path') });
        if (path === '/api/auth/me') return Response.json({ ok: 1, _id: 'fixture', cpuShard: { shard3: 20 } });
        if (path === '/api/user/rooms') return Response.json({ ok: 1, shards: { shard3: rooms } });
        if (path === '/api/game/time') return Response.json({ ok: 1, time: 5000 });
        if (path === '/api/game/room-terrain') return Response.json({ ok: 1, terrain: [{ terrain: '0'.repeat(2500) }] });
        if (path === '/api/game/room-objects') return Response.json({ ok: 1, objects: [
            { _id: 'w', type: 'storage', x: 20, y: 20, store: { energy: 8000 } }
        ] });
        assert.equal(path, '/api/user/memory');
        if (now >= started + 180_000 && now < resetAt) return Response.json({ error: 'limit' }, {
            status: 429, headers: { 'x-ratelimit-reset': String(resetAt / 1000) }
        });
        const data = url.searchParams.get('path') === 'colony.strategy' ? { active: 'empire' }
            : { tick: now === started ? 5000 : 5100, health: 'stable' };
        return Response.json({ ok: 1, data });
    };
    const adapter = await createLiveProvider({ fetcher, secrets, roomHistoryPath: null });
    t.after(() => adapter.close());
    const count = (path) => calls.filter((call) => call.path === path).length;
    const refresh = async (seconds) => {
        now = started + seconds * 1000;
        const [view] = await Promise.all([adapter.dashboard('shard3'), adapter.dashboard()]);
        return view;
    };

    assert.deepEqual((await adapter.dashboard('shard3', 'earnings')).rooms, []);
    assert.equal(count('/api/user/memory'), 0);
    assert.equal(count('/api/game/room-objects'), 0);
    const strategy = await adapter.dashboard('shard3', 'strategy');
    assert.equal(strategy.rawPolicy.active, 'empire');
    assert.deepEqual(strategy.rooms, []);
    assert.equal(count('/api/user/memory'), 1);
    assert.equal(count('/api/game/room-objects'), 0);
    const initial = await refresh(0);
    assert.equal(count('/api/user/memory'), 3);
    assert.equal(count('/api/game/room-objects'), 2);
    assert.equal(initial.rooms[0].summarySampledAt, started);
    assert.equal(initial.rooms[0].entityReceivedAt, started);
    for (const seconds of [25, 50, 55]) await refresh(seconds);
    assert.equal(count('/api/user/memory'), 3);
    assert.equal(count('/api/game/room-objects'), 2);
    const later = await refresh(75);
    assert.equal(later.rooms[0].entityReceivedAt, started + 75_000);
    assert.equal(later.rooms[0].summarySampledAt, started);
    assert.equal(count('/api/game/room-objects'), 4);

    const limited = await refresh(180);
    assert.equal(limited.rooms[0].tick, 5000);
    assert.equal(limited.rooms[0].summarySampledAt, started);
    const attempts = count('/api/user/memory');
    await refresh(205);
    await refresh(230);
    assert.equal(count('/api/user/memory'), attempts);
    const recovered = await refresh(260);
    assert.equal(recovered.rooms[0].tick, 5100);
    assert.equal(recovered.rooms[0].summarySampledAt, started + 260_000);
    assert.equal(calls.filter((call) => call.selection === 'colony.strategy').length, 1);
});

test('Credits buckets use Shanghai dates, settled changes and explicit coverage', () => {
    const entries = [
        { _id: 'sale', date: '2026-12-08T16:21:00Z', type: 'market.sell', change: 110,
          market: { resourceType: 'energy' } },
        { _id: 'fee', date: '2026-12-08T16:32:00Z', type: 'market.extendOrder', change: -10 },
        { _id: 'buy', date: '2026-12-08T17:00:00Z', type: 'market.buy', change: -30 },
        { _id: 'yesterday', date: '2026-12-08T15:46:00Z', type: 'market.sell', change: 50,
          market: { resourceType: 'O' } }
    ].map(normalizeLedgerEntry);
    const now = Date.parse('2026-12-08T17:20:00Z');
    const result = aggregateLedger({
        entries: [...entries, entries[0]], coveredFrom: Date.parse('2026-12-08T15:30:00Z'), syncedAt: now
    }, now);
    assert.equal(result.today.net, 70);
    assert.deepEqual(result.hours.buckets.slice(-2).map(b => b.net), [100, -30]);
    assert.equal(result.days.buckets.at(-1).net, 70);
    assert.equal(result.days.buckets.at(-2).coverage, 'partial');
    assert.equal(result.days.buckets[0].coverage, 'unknown');
    assert.equal(result.hours.breakdown.income.find(x => x.key === 'energy').amount, 110);
    assert.equal(result.hours.breakdown.expenses.find(x => x.key === 'fees').amount, 10);
    assert.equal(aggregateLedger({
        entries, coveredFrom: Date.parse('2026-12-08T15:30:00Z'), syncedAt: now
    }, now + 5000).today.coverage, 'complete');
});

test('earnings comparisons align dates and explain changes through realized sales and spending', () => {
    const at = (day, time) => Date.parse(`2026-12-${day}T${time}:00+08:00`);
    const transaction = (id, at, type, change, resource, quantity) => ({ id, at, type, change, resource, quantity });
    const entries = [
        transaction('old-energy', at('09','08:00'), 'market.sell', 200, 'energy', 20),
        transaction('old-oxygen', at('09','09:00'), 'market.sell', 60, 'O', 6),
        transaction('old-buy', at('09','09:59'), 'market.buy', -20, 'H', 4),
        transaction('old-afternoon', at('09','15:00'), 'market.sell', 1000, 'energy', 100),
        transaction('new-energy-1', at('10','07:00'), 'market.sell', 60, 'energy', 5),
        transaction('new-energy-2', at('10','10:00'), 'market.sell', 120, 'energy', 25),
        transaction('new-buy', at('10','08:00'), 'market.buy', -35, 'H', 4),
        transaction('new-fee', at('10','09:00'), 'market.createOrder', -5, 'energy'),
        transaction('other', at('10','09:30'), 'other', 10),
        transaction('unobserved', at('10','10:01'), 'market.sell', 999, 'energy', 10)
    ];
    const syncedAt = at('10', '10:00');
    const result = aggregateLedger({ entries, syncedAt, coveredFrom: at('08','00:00') }, at('10','10:05'));
    const { today, rolling24 } = result.comparisons;
    assert.equal(today.current.to, syncedAt);
    assert.equal(today.previous.to, at('09','10:00'));
    assert.equal(today.current.net, 150);
    assert.equal(today.previous.net, 240);
    assert.deepEqual(today.delta, { net: -90, percent: -37.5 });
    assert.equal(rolling24.current.net, 1150);
    const byKey = Object.fromEntries(today.drivers.map(row => [row.key, row]));
    assert.deepEqual(byKey.energy.sales, { previousQuantity: 20, currentQuantity: 30,
        previousPrice: 10, currentPrice: 6, quantityImpact: 100, priceImpact: -120 });
    assert.equal(byKey.O.sales.currentQuantity, 0);
    assert.equal(byKey.O.sales.currentPrice, null);
    assert.equal(byKey.purchase.netChange, -15);
    assert.equal(byKey.fees.netChange, -5);
    assert.equal(today.drivers.reduce((sum, row) => sum + row.netChange, 0), today.delta.net);
});

test('earnings comparisons avoid false deltas for gaps and false prices for missing quantities', () => {
    const at = (day, time) => Date.parse(`2026-12-${day}T${time}:00+08:00`);
    const syncedAt = at('10', '11:00');
    const entries = [
        { id: 'fee', at: at('09','08:00'), type: 'market.createOrder', change: -10 },
        { id: 'sale', at: at('10','10:00'), type: 'market.sell', resource: 'energy', change: 80 },
        { id: 'sale2', at: at('10','10:01'), type: 'market.sell', resource: 'energy', change: 40, quantity: 2 }
    ];
    const cutoff = { entries, syncedAt, coveredFrom: at('08','00:00') };
    const complete = aggregateLedger(cutoff, syncedAt).comparisons.today;
    assert.deepEqual(complete.delta, { net: 130, percent: null });
    assert.equal(complete.drivers.find(row => row.key === 'energy').sales.currentPrice, null);
    assert.equal(aggregateLedger({ ...cutoff, entries: entries.slice(1) }, syncedAt).comparisons.today.delta.percent, null);

    const { today, rolling24 } = aggregateLedger({ ...cutoff, coverageRanges: [
        { from: at('08','00:00'), to: at('09','05:00') }, { from: at('09','09:00'), to: syncedAt }
    ] }, syncedAt).comparisons;
    assert.equal(today.current.coverage, 'complete');
    assert.equal(today.previous.coverage, 'partial');
    assert.equal(today.delta, null);
    assert.deepEqual(today.drivers, []);
    assert.equal(rolling24.delta, null);
    assert.equal(aggregateLedger(cutoff, at('11','00:01')).comparisons.today, null);
});

test('72 hourly buckets carry cumulative Credits within each covered interval', () => {
    const at = (day, time) => Date.parse(`2026-12-${day}T${time}:00+08:00`);
    const entries = [
        { id: 'sale', at: at('08', '22:10'), change: 40 },
        { id: 'fee', at: at('08', '23:12'), change: -10 },
        { id: 'later-sale', at: at('09', '19:15'), change: 25 },
        { id: 'purchase', at: at('09', '20:12'), change: -50 },
        { id: 'current-fee', at: at('10', '10:03'), change: -5 }
    ];
    const result = aggregateLedger({ entries, syncedAt: at('10', '10:05'), coverageRanges: [
        { from: at('08', '21:30'), to: at('09', '00:30') },
        { from: at('09', '19:00'), to: at('10', '10:05') }
    ] }, at('10', '10:30'));
    const { buckets, totals } = result.hours72;
    assert.equal(buckets.length, 72);
    assert.equal(buckets[0].start, at('07', '11:00'));
    const bucket = (day, time) => buckets.find(item => item.start === at(day, time));
    assert.equal(bucket('08', '22:00').cumulativeNet, 40);
    assert.equal(bucket('08', '23:00').cumulativeNet, 30);
    assert.equal(bucket('09', '00:00').coverage, 'partial');
    assert.equal(bucket('09', '00:00').cumulativeNet, null);
    assert.equal(bucket('09', '18:00').cumulativeNet, null);
    assert.equal(bucket('09', '19:00').cumulativeNet, 25);
    assert.equal(bucket('09', '20:00').cumulativeNet, -25);
    assert.equal(bucket('10', '10:00').cumulativeNet, -30);
    assert.equal(totals.net, 0);
});

test('market history keeps settled entries across a restart gap and backfills in order', async (t) => {
    const now = Date.parse('2026-12-10T10:00:00+08:00');
    t.mock.method(Date, 'now', () => now);
    const dir = await mkdtemp(join(tmpdir(), 'colony-ledger-'));
    const secrets = join(dir, 'fixture.json');
    const ledgerPath = join(dir, 'ledger.json');
    t.after(async () => { await unlink(ledgerPath); await unlink(secrets); await rmdir(dir); });
    await writeFile(secrets, JSON.stringify({ main: { hostname: 'screeps.com', token: 'fixture' } }));

    const hour = 3_600_000;
    const earlier = Date.parse('2026-12-08T11:00:00+08:00');
    const dates = [
        ...Array.from({ length: 160 }, (_, i) => now - (i + 1) * hour / 12),
        ...Array.from({ length: 20 }, (_, i) => now - (16 + i / 2) * hour),
        ...Array.from({ length: 41 }, (_, i) => earlier - i * hour)
    ];
    const transactions = dates.map((at, i) => ({
        _id: `trade-${i}`, date: new Date(at).toISOString(), type: 'market.sell', change: 1
    }));
    const old = { account: 'fixture', entries: transactions.slice(180).map(normalizeLedgerEntry),
        coveredFrom: dates.at(-1), syncedAt: earlier + hour };
    await writeFile(ledgerPath, JSON.stringify(old));
    const pages = [];
    const fetcher = async (url) => {
        if (url.pathname === '/api/auth/me') return Response.json({ ok: 1, _id: 'fixture' });
        if (url.pathname === '/api/user/rooms') return Response.json({ ok: 1, shards: {} });
        assert.equal(url.pathname, '/api/user/money-history');
        const page = Number(url.searchParams.get('page'));
        pages.push(page);
        return Response.json({ ok: 1, page, list: transactions.slice(page * 20, (page + 1) * 20),
            hasMore: (page + 1) * 20 < transactions.length });
    };
    const synchronize = async () => {
        const adapter = await createLiveProvider({ fetcher, secrets, ledgerPath });
        try { return await adapter.ledger(); } finally { adapter.close(); }
    };

    const first = await synchronize();
    assert.deepEqual(pages.splice(0), [0, 1, 2, 3, 4, 5, 6, 7]);
    const onDisk = JSON.parse(await readFile(ledgerPath, 'utf8'));
    assert.equal(onDisk.entries.length, 201);
    assert.equal(first.coverageRanges.length, 2);
    const initialDays = aggregateLedger(first, now).days.buckets;
    assert.equal(initialDays.at(-2).coverage, 'partial');
    assert.equal(initialDays.at(-3).net, 12);
    assert.equal(initialDays.at(-4).coverage, 'complete');

    const recovered = await synchronize();
    assert.deepEqual(pages.splice(0), [0, 7, 8, 9]);
    assert.equal(recovered.entries.length, transactions.length);
    assert.deepEqual(recovered.coverageRanges, [{ from: dates.at(-1), to: now }]);
    const days = aggregateLedger(recovered, now).days.buckets;
    assert.equal(days.at(-2).coverage, 'complete');
    assert.equal(days.at(-5).coverage, 'partial');
    assert.equal(days.at(-6).coverage, 'unknown');

    const exhausted = await synchronize();
    assert.deepEqual(pages.splice(0), [0, 11]);
    assert.equal(exhausted.oldestReturnedAt, dates.at(-1));
    assert.equal(aggregateLedger(exhausted, now).days.buckets.at(-6).coverage, 'unknown');
    await synchronize();
    assert.deepEqual(pages, [0]);
});

test('market history resumes after the official limit resets with the page closed', async (t) => {
    const now = Date.parse('2026-12-10T09:35:00+08:00');
    const resetAt = Date.parse('2026-12-10T10:10:09+08:00');
    t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now });
    const dir = await mkdtemp(join(tmpdir(), 'colony-ledger-catch-up-'));
    const secrets = join(dir, 'fixture.json');
    const ledgerPath = join(dir, 'ledger.json');
    t.after(async () => { await unlink(ledgerPath); await unlink(secrets); await rmdir(dir); });
    await writeFile(secrets, JSON.stringify({ main: { hostname: 'screeps.com', token: 'fixture' } }));

    const dates = Array.from({ length: 121 }, (_, i) => now - (i + 1) * 600_000);
    const transactions = dates.map((at, i) => ({
        _id: `catch-up-trade-${i}`, date: new Date(at).toISOString(), type: 'market.sell', change: 1
    }));
    await writeFile(ledgerPath, JSON.stringify({ account: 'fixture', syncedAt: now, coverageRanges: [
        { from: dates.at(-1), to: dates[100] }, { from: dates[39], to: now }
    ], entries: [...transactions.slice(0, 40), ...transactions.slice(100)].map(normalizeLedgerEntry) }));

    const pages = [];
    const fetcher = async (url) => {
        if (url.pathname === '/api/auth/me') return Response.json({ ok: 1, _id: 'fixture' });
        if (url.pathname === '/api/user/rooms') return Response.json({ ok: 1, shards: {} });
        assert.equal(url.pathname, '/api/user/money-history');
        const page = Number(url.searchParams.get('page'));
        pages.push(page);
        return Response.json({ ok: 1, page, list: transactions.slice(page * 20, (page + 1) * 20),
            hasMore: (page + 1) * 20 < transactions.length }, { headers: {
            'x-ratelimit-remaining': Date.now() < resetAt ? '8' : '50', 'x-ratelimit-reset': String(resetAt / 1000)
        } });
    };
    let adapter = await createLiveProvider({ fetcher, secrets, ledgerPath });
    t.after(() => adapter.close());
    adapter.startObservation();
    const paused = await adapter.ledger();
    assert.equal(paused.coverageRanges.length, 2);
    assert.equal(aggregateLedger(paused).retryAt, resetAt + 1000);
    adapter.close();
    adapter = await createLiveProvider({ fetcher, secrets, ledgerPath });
    adapter.startObservation();
    assert.equal((await adapter.ledger()).retryAt, resetAt + 1000);
    t.mock.timers.tick(resetAt - now);
    await new Promise(setImmediate);
    assert.deepEqual(pages, [0]);

    t.mock.timers.tick(1000);
    await new Promise(setImmediate);
    assert.equal(pages.filter(page => page === 0).length, 2);
    const restored = await adapter.ledger();
    assert.deepEqual(pages, [0, 0, 1, 2, 3, 4, 5]);
    assert.deepEqual(restored.coverageRanges, [{ from: dates.at(-1), to: Date.now() }]);
    assert.equal(restored.entries.length, transactions.length);
    t.mock.timers.tick(2 * 60_000);
    await new Promise(setImmediate);
    assert.deepEqual(pages, [0, 0, 1, 2, 3, 4, 5]);
});

test('the official adapter applies a typed change once and checks Memory', async (t) => {
    const dir = await mkdtemp(join(tmpdir(), 'colony-dashboard-fixture-'));
    const secrets = join(dir, 'fixture.json');
    await writeFile(secrets, JSON.stringify({ main: { hostname: 'screeps.com', token: 'fixture' } }));
    t.after(async () => { await unlink(secrets); await rmdir(dir); });
    const raw = { active: 'empire', version: 1, overrides: {}, rooms: {} };
    const strategy = new Strategy(raw);
    let posts = 0;
    let changes = 0;
    const fetcher = async (url, options) => {
        if (url.pathname === '/api/auth/me')
            return Response.json({ ok: 1, _id: 'fixture', credits: 0, money: 2400, cpuShard: { shard3: 20 } });
        if (url.pathname === '/api/user/rooms') return Response.json({ ok: 1, shards: { shard3: [] } });
        if (url.pathname === '/api/game/time') return Response.json({ ok: 1, time: 12345 });
        if (url.pathname === '/api/user/console') {
            posts++;
            const payload = JSON.parse(options.body);
            assert.equal(payload.shard, 'shard3');
            runInNewContext(payload.expression, {
                Colony: { policy: () => strategy.policy(), set: (key, value) => { changes++; return strategy.set(key, value); } }
            });
            return Response.json({ ok: 1 });
        }
        assert.equal(url.pathname, '/api/user/memory');
        assert.equal(url.searchParams.get('path'), 'colony.strategy');
        return Response.json({ ok: 1, data: raw });
    };
    const adapter = await createLiveProvider({ writes: true, fetcher, secrets, wait: async () => {} });
    assert.equal((await adapter.dashboard('shard3')).account.credits, 2400);
    const applied = await adapter.apply('shard3', previewPolicy(raw, [], 'reserveEnergy', 14000));
    assert.deepEqual(applied, { outcome: 'confirmed', value: 14000 });
    const stale = previewPolicy(raw, [], 'reserveEnergy', 18000);
    strategy.set('reserveEnergy', 15000);
    const receipt = await adapter.apply('shard3', stale);
    assert.equal(receipt.outcome, 'unknown');
    assert.equal(posts, 2);
    assert.equal(changes, 1);
    assert.equal(strategy.policy().values.reserveEnergy, 15000);
});

test('Colony room overrides appear beside the effective empire values', () => {
    const input = { active: 'empire', version: 1, overrides: { reserveEnergy: 18000 },
        rooms: { W49N42: { reserveEnergy: 12000 } } };
    const field = strategyView(input, ['W49N41', 'W49N42']).fields.find(f => f.key === 'reserveEnergy');
    assert.equal(field.value, 18000);
    assert.deepEqual(field.rooms, [
        { room: 'W49N41', value: 18000, source: 'empire' },
        { room: 'W49N42', value: 12000, source: 'room' }
    ]);
});

test('strategy preview is validated, single-use and settled by readback', async () => {
    const provider = createDemoProvider();
    const server = createDashboardServer(provider);
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    try {
        const origin = 'http://127.0.0.1:' + server.address().port;
        const post = async (path, data, requestOrigin = origin) => {
            const res = await fetch(origin + path, { method: 'POST',
                headers: { 'content-type': 'application/json', origin: requestOrigin }, body: JSON.stringify(data) });
            return { status: res.status, value: await res.json() };
        };
        const invalid = await post('/api/strategy/preview', { shard: 'shard3', key: 'raidLimit', value: 1 });
        assert.equal(invalid.status, 400);
        const draft = await post('/api/strategy/preview', { shard: 'shard3', key: 'reserveEnergy', value: 18000 });
        assert.equal(draft.status, 200);
        assert.equal(draft.value.before, 12000);
        const crossSite = await post('/api/strategy/apply', { id: draft.value.id }, 'https://example.com');
        assert.equal(crossSite.status, 403);
        const posted = await post('/api/strategy/apply', { id: draft.value.id });
        assert.equal(posted.value.outcome, 'confirmed');
        const replay = await post('/api/strategy/apply', { id: draft.value.id });
        assert.equal(replay.status, 409);
        const now = await (await fetch(origin + '/api/dashboard?shard=shard3')).json();
        assert.equal(now.strategy.fields.find(f => f.key === 'reserveEnergy').value, 18000);
        assert.equal(now.rooms[0].terrain.length, 2500);
        const history = await (await fetch(origin + '/api/rooms/events?shard=shard3&room=W49N42')).json();
        assert.equal(history.replay, true);
        assert.equal(history.events.find(e => e.kind === 'hauler').actor.capacity, 500);
        assert.equal(history.events.find(e => e.kind === 'verified').metrics.finalWaiting, 0);
        assert.equal((await fetch(origin + '/api/rooms/events?shard=shard2&room=W49N42')).status, 404);
    } finally {
        await new Promise(resolve => server.close(resolve));
    }
});

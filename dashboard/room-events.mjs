import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';

const windowTicks = 300;
const maxEvents = 540;
const maxIncidents = 240;
const tickNumber = (n) => Number.isSafeInteger(n) && n >= 0;
const measured = (n) => Number.isFinite(n) && n >= 0 ? n : null;
const sum = (values) => values && Object.values(values).every((v) => measured(v) !== null)
    ? Object.values(values).reduce((n, v) => n + v, 0) : null;

const observedDate = (value) => Number.isFinite(value) && value > 0 && value <= 8.64e15;
const incidentList = (items) => Array.isArray(items) ? items.slice(0, 12) : [];
const names = (items) => incidentList(items).filter(item => typeof item === 'string').map(item => item.slice(0, 96));

export function incidentObservation(summary) {
    const journal = summary?.roomIncidents;
    if (!tickNumber(summary?.tick) || !observedDate(journal?.sinceAt) || !Array.isArray(journal.records)) return null;
    const events = [];
    for (const e of [...journal.records.slice(-24), journal.active]) {
        if (!e || typeof e.id !== 'string' || !tickNumber(e.tick) || !observedDate(e.at)) continue;
        const core = { id: e.id.slice(0, 80), kind: e.kind, tick: e.tick, at: e.at };
        if (e.kind === 'rcl' && Number.isInteger(e.from) && Number.isInteger(e.to))
            events.push({ ...core, from: e.from, to: e.to });
        if (e.kind !== 'threat') continue;
        events.push({
            ...core, players: names(e.players), attackers: names(e.attackers), targetTypes: names(e.targetTypes),
            hits: measured(e.hits) ?? 0, damage: measured(e.damage) ?? 0, controllerHits: measured(e.controllerHits) ?? 0,
            unknownHits: measured(e.unknownHits) ?? 0, peakHostiles: measured(e.peakHostiles) ?? 0,
            lossCount: measured(e.lossCount) ?? 0,
            losses: incidentList(e.losses).filter(loss => typeof loss?.type === 'string').map(loss => ({
                type: loss.type.slice(0, 32),
                ...(typeof loss.name === 'string' && { name: loss.name.slice(0, 96) }),
                x: Number.isInteger(loss.x) ? loss.x : null, y: Number.isInteger(loss.y) ? loss.y : null
            })),
            ...(tickNumber(e.lastThreatTick) && { lastThreatTick: e.lastThreatTick }),
            ...(tickNumber(e.firstHitTick) && { firstHitTick: e.firstHitTick }),
            ...(observedDate(e.firstHitAt) && { firstHitAt: e.firstHitAt }),
            ...(tickNumber(e.lastHitTick) && { lastHitTick: e.lastHitTick }),
            ...(observedDate(e.lastHitAt) && { lastHitAt: e.lastHitAt }),
            ...(tickNumber(e.endedTick) && observedDate(e.endedAt) && { endedTick: e.endedTick, endedAt: e.endedAt })
        });
    }
    return { tick: summary.tick, sinceAt: journal.sinceAt, events };
}

function archiveIncidents(room, observation) {
    if (!observation || observation.tick <= (room.incidentSampleTick ?? -1)) return false;
    const archive = new Map((room.incidents || []).map(event => [event.id, event]));
    const observed = new Set(observation.events.map(event => event.id));
    for (const [id, event] of archive) {
        if (event.kind === 'threat' && event.endedTick == null && !observed.has(id))
            archive.set(id, { ...event, unverified: true });
    }
    for (const event of observation.events) {
        if (archive.get(event.id)?.endedTick != null && event.endedTick == null) continue;
        archive.set(event.id, event);
    }
    const next = [...archive.values()].sort((a, b) => a.tick - b.tick).slice(-maxIncidents);
    const sinceAt = Math.min(room.incidentSinceAt ?? observation.sinceAt, observation.sinceAt);
    const changed = sinceAt !== room.incidentSinceAt || JSON.stringify(next) !== JSON.stringify(room.incidents);
    Object.assign(room, { incidentSinceAt: sinceAt, incidentSampleTick: observation.tick, incidents: next });
    return changed;
}

export function haulObservation(summary) {
    const flow = summary?.energyFlow;
    if (!flow || !tickNumber(summary.tick)) return null;
    const fields = Array.isArray(flow.fields) ? flow.fields : [];
    const pressuredFields = fields.filter((field) => field.pressure);
    const focus = (pressuredFields.length ? pressuredFields : fields)
        .reduce((best, field) => !best || field.waiting > best.waiting ? field : best, null);
    const w = flow.lastWindow;
    const completed = tickNumber(w?.start) && tickNumber(w?.end) &&
        w.end - w.start === windowTicks && w.end <= summary.tick;
    const recovery = flow.recovery;
    const verified = flow.lastRecovery;
    const crew = summary.progression;
    const spawn = summary.spawn;
    return {
        tick: summary.tick,
        pressured: summary.reason === 'haul_backlog' || fields.some((f) => f.pressure),
        waiting: fields.length ? sum(fields.map((f) => f.waiting)) : null,
        sourceId: focus?.id ?? null,
        lastTrip: focus?.lastTrip ? {
            energy: measured(focus.lastTrip.energy), ticks: measured(focus.lastTrip.ticks)
        } : null,
        depot: crew?.feederDepot || null,
        upgrade: tickNumber(crew?.stats?.upgraded)
            ? { goal: crew.goal || null, actions: crew.stats.upgraded } : null,
        spawn: spawn?.state === 'spawning' && spawn.role === 'hauler' && spawn.bodyProfile === 'bulk_hauler'
            ? { reason: spawn.reason, cost: measured(spawn.bodyCost) } : null,
        diagnosis: recovery?.state ? { state: recovery.state, reason: recovery.reason || recovery.state } : null,
        verified: tickNumber(verified?.verifiedAt) && verified.verifiedAt <= summary.tick ? {
            tick: verified.verifiedAt,
            initialWaiting: measured(verified.initialWaiting),
            finalWaiting: measured(verified.waiting), delivered: measured(verified.delivered)
        } : null,
        window: completed ? {
            start: w.start, end: w.end, delivered: sum(w.delivered), fullTicks: sum(w.fullTicks),
            waiting: sum(w.waiting), toWorkers: measured(w.toWorkers), stockIn: measured(w.stockIn)
        } : null
    };
}

function observeSummary(room, observation, observedAt, add) {
    const before = room.observation;
    if (!observation || (before && observation.tick <= before.tick)) return;
    const { tick, sourceId, waiting, diagnosis, verified, window, upgrade, depot, spawn } = observation;
    const note = (kind, extra) => add({ kind, source: 'bot', tick, observedAt, sourceId, ...extra });
    if ((!before && observation.pressured) || (before && before.pressured !== observation.pressured)) {
        note('pressure', { phase: observation.pressured ? before ? 'started' : 'observed' : 'cleared',
            metrics: { waiting } });
    }
    if (diagnosis && (diagnosis.reason !== before?.diagnosis?.reason || diagnosis.state !== before?.diagnosis?.state))
        note('diagnosis', { ...diagnosis, metrics: { waiting } });
    if (depot && before?.depot !== depot) note('shuttle', { depot });
    if (spawn) note('spawn', { ...spawn });
    if (verified && verified.tick > (room.verifiedTick ?? -1)) {
        room.verifiedTick = verified.tick;
        note('verified', {
            tick: verified.tick, source: 'settled',
            metrics: { initialWaiting: verified.initialWaiting, finalWaiting: verified.finalWaiting, delivered: verified.delivered }
        });
    }
    const prior = room.window;
    if (window && window.end > (prior?.end ?? -1)) {
        const previous = prior?.upgrade;
        const actions = window.start === prior?.end && previous && upgrade && upgrade.goal === previous.goal &&
            upgrade.actions >= previous.actions ? upgrade.actions - previous.actions : null;
        const span = prior ? tick - prior.observedTick : null;
        const pace = actions !== null && span > 0 ? {
            actions, from: prior.observedTick, to: tick, previousRate: prior.rate,
            rate: Math.round(actions * windowTicks / span * 10) / 10
        } : null;
        room.window = { end: window.end, observedTick: tick, upgrade, rate: pace?.rate ?? null };
        note('window', { tick: window.end, source: 'settled', metrics: { ...window, pace } });
    }
    room.observation = observation;
}

function observeHaulers(room, { haulers, entityTick, observedAt }, add) {
    if (!Array.isArray(haulers) || !tickNumber(entityTick) || entityTick <= (room.entityTick ?? -1)) return false;
    const first = room.entityTick == null;
    const known = new Set(room.knownHaulers || []);
    for (const actor of haulers) {
        if (!actor.name || actor.spawning || actor.capacity < 500 || !Number.isFinite(actor.capacity) || known.has(actor.name)) continue;
        known.add(actor.name);
        if (!first) add({
            kind: 'hauler', source: 'entity', tick: entityTick, observedAt,
            sourceId: room.observation?.sourceId ?? null,
            actor: { name: actor.name, capacity: actor.capacity }
        });
    }
    room.knownHaulers = [...known].slice(-maxEvents);
    room.entityTick = entityTick;
    return first;
}

export function createRoomJournal(file) {
    let records;
    let queue = Promise.resolve();
    let dirty = false;

    async function load() {
        if (!records) {
            const data = file && await readFile(file, 'utf8').then(JSON.parse).catch((error) => {
                if (error.code === 'ENOENT') return null;
                throw error;
            });
            records = new Map(data?.rooms || []);
        }
        return records;
    }

    function serialize(task) {
        const result = queue.then(task);
        queue = result.catch(() => {});
        return result;
    }

    async function save() {
        if (!file || !dirty) return;
        await mkdir(dirname(file), { recursive: true });
        const pending = file + '.' + process.pid + '.tmp';
        await writeFile(pending, JSON.stringify({ rooms: [...records] }), 'utf8');
        await rename(pending, file);
        dirty = false;
    }

    return {
        observe(scope, sample) {
            return serialize(async () => {
                const observation = haulObservation(sample.summary);
                const incidents = incidentObservation(sample.summary);
                if (!observation && !incidents && !tickNumber(sample.entityTick)) return;
                const rooms = await load();
                const key = JSON.stringify(scope);
                const room = rooms.get(key) || { startedAt: sample.observedAt, events: [] };
                if (!rooms.has(key)) {
                    rooms.set(key, room);
                    dirty = true;
                }
                const add = (event) => {
                    room.events.push({ ...event, id: [event.kind, event.tick, event.actor?.name || 'room'].join('/') });
                    dirty = true;
                };
                const count = room.events.length;
                observeSummary(room, observation, sample.observedAt, add);
                if (archiveIncidents(room, incidents)) dirty = true;
                if (observeHaulers(room, sample, add)) dirty = true;
                if (room.events.length !== count)
                    room.events.sort((a, b) => a.tick - b.tick || a.observedAt - b.observedAt);
                if (room.events.length > maxEvents) room.events.splice(0, room.events.length - maxEvents);
                await save();
            });
        },
        history(scope) {
            return serialize(async () => {
                const room = (await load()).get(JSON.stringify(scope));
                return room ? {
                    startedAt: room.startedAt,
                    events: structuredClone(room.events.slice(-60).reverse()),
                    ...(room.incidents && { incidents: structuredClone(room.incidents.slice().reverse()),
                        incidentSinceAt: room.incidentSinceAt })
                } : { startedAt: null, events: [] };
            });
        }
    };
}

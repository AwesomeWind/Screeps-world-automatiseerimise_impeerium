import { amount, nearest, approachable } from './logistics.js';

const key = (p) => p.x * 50 + p.y;
const point = (k) => ({ x: Math.floor(k / 50), y: k % 50 });
const range = (a, b) => Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y));
const newWindow = (start) => ({ start, road: 0, otherBuild: 0, upgrade: 0, delivered: 0, trips: {} });

export class WorkerRoads {
    constructor(ctx) {
        this.ctx = ctx;
        this.state = ctx.memory.workerRoads ||= {
            since: Game.time,
            heat: {},
            segment: [],
            window: newWindow(Game.time)
        };
        this.enabled =
            Game.time - this.state.since >= 300 ||
            ctx.memory.network?.starter != null ||
            !!ctx.memory.network?.shared.length;
        ctx.summary.workerRoads = {
            mode: this.enabled ? 'pave' : 'observe',
            window: this.state.window,
            lastWindow: this.state.lastWindow
        };
    }
    settle(e) {
        const building = e.event === EVENT_BUILD;
        if (!building && e.event !== EVENT_UPGRADE_CONTROLLER) return;
        const w = this.state.window;
        const road = building && e.data.structureType === STRUCTURE_ROAD;
        w[road ? 'road' : building ? 'otherBuild' : 'upgrade'] += e.data.amount;
        // Accrue a paving allowance from settled useful work. Only one tile can be committed at a time.
        this.state.allowance = Math.min(
            1500,
            Math.max(0, (this.state.allowance || 0) + (road ? -e.data.amount : e.data.amount / 2))
        );
        const c = Game.getObjectById(e.objectId);
        const m = c?.my !== false && c?.memory?.colony;
        if (!m || m.role !== 'worker' || m.operation) return;
        const kind = road ? 'road' : building ? 'build' : 'controller';
        const target = building ? e.data.targetId : this.ctx.room.controller.id;
        const trip = m.workerTrip;
        if (trip && trip.job === target && trip.moved && trip.refilled && !road) {
            const n = Game.time - 1 - trip.start;
            const group = (w.trips[kind] ||= { count: 0, ticks: 0 });
            group.count++;
            group.ticks += n;
            const byTarget = (w.byTarget ||= {});
            const sample = (byTarget[target] ||= { kind, count: 0, ticks: 0 });
            sample.count++;
            sample.ticks += n;
            w.lastTrip = { worker: c.name, kind, target, ticks: n, end: Game.time - 1 };
        }
        delete m.workerTrip;
        m.roadJob = { id: target, kind };
    }
    closeWindow() {
        const s = this.state;
        if (s.lastTick != null && s.lastTick !== Game.time - 1 && s.lastTick !== Game.time) {
            s.window = newWindow(Game.time);
        } else if (Game.time - s.window.start >= 300) {
            s.lastWindow = { ...s.window, end: Game.time };
            s.window = newWindow(Game.time);
        }
        s.lastTick = Game.time;
        Object.assign(this.ctx.summary.workerRoads, {
            window: s.window,
            lastWindow: s.lastWindow,
            segment: s.segment
        });
    }
    observe(c) {
        const m = c.memory.colony;
        const t = m.task;
        const old = m.workerStep,
            k = key(c.pos);
        if (old && old.tick === Game.time - 1 && old.k !== k && old.kind) {
            const terrain = this.ctx.room.getTerrain().get(c.pos.x, c.pos.y);
            const fatigue = terrain & TERRAIN_MASK_SWAMP ? 10 : 2;
            const saved = Math.ceil((old.weight * fatigue) / old.power) - Math.ceil(old.weight / old.power);
            if (saved > 0) {
                const cell = (this.state.heat[k] ||= { build: 0, controller: 0 });
                cell[old.kind] = Math.min(200, cell[old.kind] + saved);
                cell.last = Game.time;
            }
        }
        if (t?.tick === Game.time && !m.working && m.roadJob && !m.workerTrip && m.roadJob.kind !== 'road') {
            m.workerTrip = { job: m.roadJob.id, start: Game.time, k, refilled: false, moved: false };
        }
        if (m.workerTrip) {
            if (m.workerTrip.k !== k) m.workerTrip.moved = true;
            if (amount(c) > 0) m.workerTrip.refilled = true;
        }
        let kind = m.working ? null : m.roadJob?.kind;
        if (t?.tick === Game.time && t.method === 'upgradeController') kind = 'controller';
        if (
            t?.tick === Game.time &&
            t.method === 'build' &&
            Game.getObjectById(t.target)?.structureType !== STRUCTURE_ROAD
        )
            kind = 'build';
        if (kind !== 'controller' && kind !== 'build') kind = null;
        if (!kind) {
            delete m.workerStep;
            return;
        }
        const move = c.getActiveBodyparts(MOVE);
        if (!move) {
            delete m.workerStep;
            return;
        }
        const load = Math.ceil(c.store.getUsedCapacity() / 50);
        m.workerStep = {
            tick: Game.time,
            k,
            kind,
            weight: c.body.filter((p) => p.type !== MOVE && p.type !== CARRY).length + load,
            power: 2 * move
        };
    }
    pickSegment(canPlace, paved) {
        const { ctx, state: s } = this,
            hub = ctx.spawns[0].pos;
        for (const k of Object.keys(s.heat)) if (Game.time - s.heat[k].last > 600) delete s.heat[k];
        s.segment = s.segment.filter((k) => !paved.has(k) && canPlace(point(k)));
        // While a new RCL2 room is paying for its first crossing, only the freight
        // queue can authorize another swamp. Do not strand a site already in progress.
        const freightOnly = ctx.room.controller.level === 2 && s.fundedFreightSite != null;
        const wet = (p) => ctx.room.getTerrain().get(p.x, p.y) & TERRAIN_MASK_SWAMP;
        if (freightOnly) {
            s.segment = s.segment.filter(
                (k) =>
                    k === s.freightTile ||
                    !wet(point(k)) ||
                    ctx.sites.some((site) => site.structureType === STRUCTURE_ROAD && key(site.pos) === k)
            );
        }
        const predicted = ctx.memory.network?.starter;
        if (
            !s.started &&
            !s.committed &&
            predicted != null &&
            !paved.has(predicted) &&
            canPlace(point(predicted))
        ) {
            s.segment = [predicted];
            s.freightTile = predicted;
            s.allowance = 1500;
            s.started = true;
        }
        const hasSite = ctx.sites.some(
            (site) => site.structureType === STRUCTURE_ROAD && s.segment.includes(key(site.pos))
        );
        if (
            !hasSite &&
            !s.segment.includes(s.freightTile) &&
            this.enabled &&
            !ctx.hostiles.length &&
            (s.freightCredit ?? 1500) >= 1500 &&
            s.allowance >= 1500
        ) {
            let best,
                bestScore = 0;
            for (const [k, traffic] of Object.entries(ctx.memory.traffic || {})) {
                if (
                    !(traffic.haulerSavings >= 12 && traffic.usefulVisits >= 8) ||
                    // Require a second swamp to pay for itself within ten 300-tick windows.
                    (freightOnly && !(traffic.haulValue >= 150)) ||
                    Game.time - traffic.usefulSince >= 300
                )
                    continue;
                const cell = Number(k),
                    pos = point(cell);
                if (paved.has(cell) || !canPlace(pos)) continue;
                // A paver can build at range three and refill next to a depot at range one.
                const supplyDistance = Math.min(...ctx.sources.map((src) => range(src.pos, pos)));
                const score = traffic.haulerSavings / Math.max(1, supplyDistance - 3);
                if (score > bestScore) {
                    bestScore = score;
                    best = cell;
                }
            }
            if (best != null) {
                s.freightTile = best;
                s.segment = [s.freightTile];
                s.started = true;
            }
        }
        if (!s.segment.includes(s.freightTile)) delete s.freightTile;
        const starter = !s.started && !s.committed;
        if (!s.segment.length && this.enabled && !ctx.hostiles.length && (s.allowance >= 300 || starter)) {
            const jobs = ctx.sites.filter((j) => j.structureType !== STRUCTURE_ROAD);
            const depot = ctx.bins.find((bin) => bin.pos.getRangeTo(hub) <= 2);
            const origin = depot?.pos || hub;
            const route = (target, trunk = []) => {
                if (origin.getRangeTo(target) <= 3) return [];
                const path = origin.findPathTo(target.pos, {
                    range: 3,
                    ignoreCreeps: true,
                    maxRooms: 1,
                    costCallback: (name, costs) => {
                        for (const cell of ctx.memory.layout.cells) {
                            if (!['road', 'container', 'rampart'].includes(cell.type))
                                costs.set(cell.x, cell.y, 255);
                        }
                        for (const k of trunk) {
                            const p = point(k);
                            if (canPlace(p) && costs.get(p.x, p.y) !== 255) costs.set(p.x, p.y, 1);
                        }
                        return costs;
                    }
                });
                return path.length && range(path[path.length - 1], target.pos) <= 3 ? path.map(key) : [];
            };
            const service = ctx.memory.network?.services.find((item) => item.kind === 'controller');
            const controller = service ? service.missing || [] : route(ctx.room.controller);
            const builds = jobs.slice(0, 3).map((j) => route(j, controller));
            const building = new Set(builds.flat()),
                upgrading = new Set(controller);
            const choices = [];
            for (const path of [controller, ...builds]) {
                for (const [i, k] of path.entries()) {
                    const pos = point(k);
                    if (paved.has(k) || !canPlace(pos)) continue;
                    let build = 0,
                        ctrl = 0;
                    for (let dx = -1; dx <= 1; dx++)
                        for (let dy = -1; dy <= 1; dy++) {
                            const h = s.heat[k + dx * 50 + dy];
                            if (!h) continue;
                            const weight = dx || dy ? 0.5 : 1;
                            build = Math.max(build, h.build * weight);
                            ctrl = Math.max(ctrl, h.controller * weight);
                        }
                    const shared =
                        (building.has(k) && upgrading.has(k)) || ctx.memory.network?.shared.includes(k)
                            ? 3
                            : upgrading.has(k) && build > 0
                              ? 2
                              : ctrl > 0 && build > 0
                                ? 1
                                : 0;
                    if (freightOnly && wet(pos)) continue;
                    const factor = wet(pos) ? 5 : 1;
                    if ((s.allowance || 0) < 300 && (!starter || !shared || factor !== 1)) continue;
                    // Complete a missing controller approach before ordinary RCL3 fortification can start.
                    const controllerGap =
                        ctx.room.controller.level >= 3 &&
                        path === controller &&
                        i === 0 &&
                        s.allowance >= 300 * factor;
                    const forecast = controllerGap ? 8 : shared && factor === 1 ? 3 : 0;
                    const score = Math.max((build + ctrl) / factor, forecast);
                    if (score < (shared ? 3 : 8)) continue;
                    const connected = i === 0 || paved.has(path[i - 1]);
                    choices.push({ path, i, k, shared, connected, score, controller: upgrading.has(k) });
                }
            }
            choices.sort(
                (a, b) =>
                    b.shared - a.shared ||
                    Number(b.controller) - Number(a.controller) ||
                    Number(b.connected) - Number(a.connected) ||
                    b.score - a.score ||
                    a.i - b.i
            );
            const seed = choices[0];
            if (seed) {
                const seedCredit = starter && (s.allowance || 0) < 300;
                for (const k of seed.path.slice(seed.i, seed.i + 3)) {
                    if (paved.has(k) || !canPlace(point(k))) break;
                    const pos = point(k);
                    if ((seedCredit || freightOnly) && wet(pos)) break;
                    s.segment.push(k);
                }
                if (s.segment.length) {
                    if (seedCredit) s.allowance = s.segment.length * 300;
                    s.started = true;
                }
            }
        }
        ctx.summary.workerRoads.segment = s.segment;
        return s.segment.map((k) => ({ ...point(k), type: STRUCTURE_ROAD }));
    }
    urgentRepair(creep) {
        if (this.repairs) return this.repairs.get(creep.name);
        const ctx = this.ctx;
        const ready = ctx
            .residents('worker')
            .filter((w) => w.room.name === ctx.room.name && amount(w) > 0 && w.memory.colony.working);
        if (ready.length < 2) return ctx.urgentRepair(creep);
        this.repairs = new Map();
        const targets = new Set(ready.map((w) => ctx.urgentRepair(w)).filter(Boolean));
        for (const old of this.state.repairIds || []) {
            const target = Game.getObjectById(old);
            if (target && ctx.decaying?.some((s) => s.id === old)) targets.add(target);
        }
        this.state.repairIds = [...targets].map((t) => t.id);
        for (const target of [...targets].sort((a, b) => a.ticksToDecay - b.ticksToDecay)) {
            const worker = nearest(
                target,
                ready.filter((w) => !this.repairs.has(w.name) && approachable(w, target))
            );
            if (worker) this.repairs.set(worker.name, target);
        }
        return this.repairs.get(creep.name);
    }
    keepController(c) {
        const { ctx, state: s } = this,
            ctrl = ctx.room.controller;
        if (!this.enabled || !ctx.controllerAccess || ctrl.ticksToDowngrade >= 3600) {
            delete s.keeper;
            return false;
        }
        if (s.keeper && (!Game.creeps[s.keeper] || !amount(Game.creeps[s.keeper]))) delete s.keeper;
        if (!s.keeper && ctrl.ticksToDowngrade < 3000 && c.pos.getRangeTo(ctrl) <= 3 && amount(c) > 0)
            s.keeper = c.name;
        return s.keeper === c.name;
    }
}

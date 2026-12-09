import { amount, free, approachable, nearest, moveLocal } from './logistics.js';
import { recordRemoteDelivery } from './remote-ledger.js';

const clearFieldBelow = 500;

// All observations belong to one room. The completed window remains available through Colony.status().
export class EnergyFlow {
    constructor(ctx) {
        this.ctx = ctx;
        const state = (ctx.memory.energyFlow ||= { sources: {} });
        this.state = state;
        this.fields = ctx.sources.map((source) => ({
            source,
            bins: [],
            drops: [],
            stats: (state.sources[source.id] ||= {})
        }));
        this.depots = [];
        for (const bin of ctx.bins) {
            const field = this.nearField(bin, 2);
            if (field) field.bins.push(bin);
            else if (!ctx.minerals.some((m) => bin.pos.getRangeTo(m) <= 2)) this.depots.push(bin);
        }
        for (const drop of ctx.loose) {
            if (drop.resourceType === RESOURCE_ENERGY) this.nearField(drop, 2)?.drops.push(drop);
        }
        const consecutive = state.tick === Game.time - 1;
        if (!consecutive || !state.window || Game.time - state.window.start > 300) {
            state.window = this.window();
        }
        if (consecutive) this.settle();
        for (const field of this.fields) {
            const { source, bins, drops, stats } = field;
            field.available =
                bins.reduce((n, b) => n + amount(b), 0) + drops.reduce((n, d) => n + d.amount, 0);
            // Leave room for production during a round trip and the 25-tick pressure check.
            const route = ctx.roads && ctx.memory.network?.services.find((s) => s.source === source.id);
            const lead = route
                ? ((2 * route.steps + 4 * route.swamps + 25) * (source.energyCapacity || 3000)) / 300
                : 0;
            const high =
                bins.some(
                    (b) =>
                        amount(b) >=
                        Math.max(500, Math.min(1500, amount(b) + free(b, RESOURCE_ENERGY) - lead))
                ) || drops.some((d) => d.amount >= 500);
            stats.highTicks = high ? (consecutive ? stats.highTicks || 0 : 0) + 1 : 0;
            if (!consecutive || field.available < clearFieldBelow) stats.pressure = false;
            if (stats.highTicks >= 25) stats.pressure = true;
            if (source.ticksToRegeneration > 0 && source.ticksToRegeneration <= 2) {
                stats.beforeRefill = {
                    tick: Game.time,
                    energy: source.energy,
                    ticksLeft: source.ticksToRegeneration
                };
            }
            if (consecutive && bins.some((b) => free(b, RESOURCE_ENERGY) === 0)) {
                const id = source.id;
                state.window.fullTicks[id] = (state.window.fullTicks[id] || 0) + 1;
            }
        }
        state.tick = Game.time;
        state.window.netStock = ctx.energy - state.window.openingStock;
        if (Game.time - state.window.start === 300) {
            state.window.waiting = Object.fromEntries(this.fields.map((f) => [f.source.id, f.available]));
            if (ctx.room.controller.level === 8 && state.lastWindow?.end === state.window.start) {
                state.window.previousStockIn = state.lastWindow.stockIn;
                state.window.previousHarvested = state.lastWindow.harvested;
            }
            state.lastWindow = { ...state.window, end: Game.time };
            state.window = this.window();
        }
        ctx.summary.energyFlow = {
            fields: this.fields.map((f) => ({
                id: f.source.id,
                waiting: f.available,
                pressure: !!f.stats.pressure,
                beforeRefill: f.stats.beforeRefill,
                lastTrip: f.stats.lastTrip
            })),
            window: state.window,
            lastWindow: state.lastWindow
        };
    }
    planRecovery() {
        const { ctx, state } = this;
        const storage = ctx.room.storage;
        const report = ctx.summary.energyFlow;
        if (state.lastRecovery) report.lastRecovery = state.lastRecovery;
        if (!state.haulRecovery && !state.lastRecovery?.route && !this.fields.some((f) => f.stats.pressure)) return;
        const fields = this.fields.filter((f) => !ctx.links?.proven(f.source));
        const pressure = fields.filter((f) => f.stats.pressure);
        if (!storage || !ctx.stock.includes(storage) || !fields.length) {
            delete state.haulRecovery;
            return;
        }
        const waiting = fields.reduce((n, f) => n + f.available, 0);
        const route = [storage.id, ...fields.map((f) => f.source.id)].join('/');
        const longHaul = ctx.room.energyCapacityAvailable >= 1000 &&
            fields.some((f) => f.source.pos.getRangeTo(storage) >= 8);
        const storedGround = longHaul && state.lastRecovery?.route === route ? state.lastRecovery.ground : 0;
        const unsafe = ctx.construction.alert || ctx.summary.health !== 'stable';
        const canReceive = free(storage, RESOURCE_ENERGY) > 0;
        if (!state.haulRecovery && !pressure.length) {
            if (storedGround && !unsafe && canReceive) {
                this.recovery = { storage, ground: storedGround };
                report.recovery = { state: 'maintaining', waiting, ground: storedGround };
            }
            return;
        }
        const episode = (state.haulRecovery ||= { since: Game.time, initialWaiting: waiting });
        if (unsafe || !canReceive) {
            report.recovery = { ...episode, state: 'held', waiting, reason: unsafe ? 'room_safety' : 'storage_full' };
            return;
        }
        const last = state.lastWindow;
        const recent = last && last.end <= Game.time && Game.time - last.end < 300 &&
            last.end - last.start === 300;
        if (
            recent && last.start >= episode.since &&
            fields.every((f) => f.available < clearFieldBelow && last.waiting?.[f.source.id] < clearFieldBelow)
        ) {
            const load = fields.reduce((n, f) => {
                const trip = f.stats.lastWarehouseTrip;
                if (trip?.storage === storage.id && Game.time - trip.tick < 300)
                    return n + ((f.source.energyCapacity || 3000) * trip.ticks) / 300;
                return n + (f.source.pos.getRangeTo(storage) >= 8 ? 750 : 250);
            }, 0);
            // Keep one bulk carrier and size the rest from the completed warehouse trips.
            const ground = longHaul
                ? Math.min(3 * fields.length, Math.max(fields.length, 1 + Math.ceil((load - 500) / 250)))
                : 0;
            report.recovery = state.lastRecovery = {
                ...episode, state: 'recovered', waiting, verifiedAt: last.end, route, ground,
                delivered: fields.reduce((n, f) => n + (last.delivered[f.source.id] || 0), 0)
            };
            delete state.haulRecovery;
            if (ground) this.recovery = { storage, ground };
            return;
        }
        const detouring = Game.time - (state.haulDetour?.tick ?? -Infinity) <= 10;
        const bulk = !detouring && recent && longHaul &&
            pressure.some((f) =>
                f.source.pos.getRangeTo(storage) >= 8 &&
                (last.delivered[f.source.id] || 0) <= (f.source.energyCapacity || 3000) + f.available - clearFieldBelow
            );
        this.recovery = { storage, bulk, detouring, ground: storedGround };
        report.recovery = {
            ...episode, state: 'draining', waiting,
            reason: detouring ? 'route_detour' : bulk ? 'capacity_shortfall' : 'verify_delivery'
        };
    }
    window() {
        return {
            start: Game.time,
            openingStock: this.ctx.energy,
            netStock: 0,
            stockIn: 0,
            stockOut: 0,
            ...(this.ctx.room.controller.level === 8 && this.ctx.room.getEventLog ? { harvested: 0 } : {}),
            delivered: {},
            fullTicks: {}
        };
    }
    nearField(obj, range) {
        return this.fields.find((f) => obj.pos.getRangeTo(f.source) <= range);
    }
    hasTwoMiningPositions(field) {
        const { source, bins, stats } = field;
        if (stats.seatsChecked != null && Game.time - stats.seatsChecked < 100) return stats.twoSeats;
        const room = this.ctx.room,
            terrain = room.getTerrain();
        let seats = 0;
        for (let x = source.pos.x - 1; x <= source.pos.x + 1; x++) {
            for (let y = source.pos.y - 1; y <= source.pos.y + 1; y++) {
                if (
                    x <= 0 ||
                    y <= 0 ||
                    x >= 49 ||
                    y >= 49 ||
                    (x === source.pos.x && y === source.pos.y) ||
                    terrain.get(x, y) & TERRAIN_MASK_WALL
                )
                    continue;
                if (
                    bins.length &&
                    !bins.some((b) => Math.max(Math.abs(x - b.pos.x), Math.abs(y - b.pos.y)) <= 1)
                )
                    continue;
                const blocked = room
                    .lookForAt(LOOK_STRUCTURES, x, y)
                    .some(
                        (s) =>
                            ![STRUCTURE_CONTAINER, STRUCTURE_ROAD].includes(s.structureType) &&
                            !(s.structureType === STRUCTURE_RAMPART && (s.my || s.isPublic))
                    );
                if (!blocked) seats++;
            }
        }
        stats.seatsChecked = Game.time;
        stats.twoSeats = seats >= 2;
        return stats.twoSeats;
    }
    settle() {
        const { room, stock } = this.ctx;
        if (!room.getEventLog) return;
        const w = this.state.window;
        for (const e of room.getEventLog()) {
            if (
                w.harvested != null &&
                e.event === EVENT_HARVEST &&
                this.fields.some((f) => f.source.id === e.data.targetId)
            )
                w.harvested += e.data.amount;
            const station = this.ctx.memory.earlyUpgrade;
            if (
                station?.workerId &&
                station.tick === Game.time - 1 &&
                e.event === EVENT_UPGRADE_CONTROLLER &&
                e.objectId === station.workerId
            )
                station.stats.upgraded++;
            if (this.ctx.roads && e.event !== EVENT_TRANSFER) this.ctx.roads.settle(e);
            if (e.event !== EVENT_TRANSFER || e.data.resourceType !== RESOURCE_ENERGY) continue;
            this.ctx.links?.settle(e, w);
            const { targetId, amount: quantity } = e.data;
            const fromStock = stock.some((s) => s.id === e.objectId);
            const intoStock = stock.some((s) => s.id === targetId);
            if (intoStock && !fromStock) w.stockIn += quantity;
            if (fromStock && !intoStock) w.stockOut += quantity;
            const carrier = Game.getObjectById(e.objectId);
            const memory = carrier?.body && carrier.memory?.colony;
            if (carrier?.my && memory?.remoteCargo && room.name !== memory.remoteCargo.origin) {
                recordRemoteDelivery(memory, w, quantity, intoStock);
            }
            const trip = memory?.fieldTrip;
            if (!trip || trip.deliverAt !== Game.time - 1 || trip.to !== targetId) continue;
            const stats = this.state.sources[trip.source];
            if (!stats) continue;
            const n = Math.min(quantity, trip.remaining);
            if (this.ctx.roads) this.ctx.roads.state.window.delivered += n;
            w.delivered[trip.source] = (w.delivered[trip.source] || 0) + n;
            if (trip.workerDelivery) {
                w.toWorkers = (w.toWorkers || 0) + n;
                if (trip.workerDelivery === 'enRoute') w.toWorkersEnRoute = (w.toWorkersEnRoute || 0) + n;
            }
            trip.remaining -= n;
            trip.delivered = (trip.delivered || 0) + n;
            if (!trip.remaining || !amount(carrier)) {
                stats.lastTrip = { tick: Game.time, energy: trip.delivered, ticks: Game.time - trip.start };
                if (targetId === room.storage?.id)
                    stats.lastWarehouseTrip = { ...stats.lastTrip, storage: targetId };
                delete memory.fieldTrip;
            }
        }
    }
    workSink(creep) {
        const { ctx } = this;
        const sites = [...ctx.spawns, ...ctx.sites, ctx.room.controller];
        const workers = ctx
            .residents('worker')
            .filter(
                (c) =>
                    ((amount(creep) > 0 && creep.pos.getRangeTo(c) <= 3) ||
                        (!this.nearField(c, 3) && sites.some((s) => c.pos.getRangeTo(s) <= 3))) &&
                    ctx.freight.space(c, RESOURCE_ENERGY) >= 25
            );
        return (
            nearest(creep, workers) ||
            nearest(
                creep,
                this.depots.filter(
                    (b) =>
                        ctx.freight.space(b, RESOURCE_ENERGY) > 0 &&
                        sites.some((s) => b.pos.getRangeTo(s) <= 6)
                )
            )
        );
    }
    stageCargo(creep) {
        const { ctx } = this;
        const jobs = ctx
            .residents('worker')
            .map((c) => c.memory.colony.task)
            .filter(
                (t) =>
                    t &&
                    Game.time - t.tick <= 5 &&
                    ['build', 'repair', 'upgradeController'].includes(t.method)
            )
            .map((t) => Game.getObjectById(t.target))
            .filter(Boolean);
        const anchor = nearest(creep, jobs) || nearest(creep, ctx.sites) || ctx.spawns[0];
        if (anchor && creep.pos.getRangeTo(anchor) > 3) moveLocal(creep, anchor, 3);
    }
    collect(creep) {
        const { ctx } = this;
        let best,
            selected,
            score = 0;
        for (const f of this.fields) {
            for (const obj of [...f.bins, ...f.drops]) {
                if (!approachable(creep, obj)) continue;
                const supply = ctx.freight.supply(obj, RESOURCE_ENERGY);
                const value =
                    (Math.min(free(creep, RESOURCE_ENERGY), supply) * (f.stats.pressure ? 2 : 1)) /
                    (1 + creep.pos.getRangeTo(obj));
                if (value > score) {
                    score = value;
                    best = obj;
                    selected = f;
                }
            }
        }
        if (!best || !ctx.freight.collect(creep, best, RESOURCE_ENERGY)) return false;
        const mem = creep.memory.colony;
        if (mem.fieldTarget !== selected.source.id) {
            mem.fieldTarget = selected.source.id;
            mem.fieldDepart = Game.time;
        }
        if (mem.task.result === OK) {
            mem.fieldTrip = {
                source: selected.source.id,
                start: mem.fieldDepart,
                remaining: Math.min(free(creep, RESOURCE_ENERGY), best.amount ?? amount(best))
            };
            delete mem.fieldTarget;
            delete mem.fieldDepart;
        }
        return true;
    }
    deliver(creep, target, limit = Infinity) {
        if (!target) return false;
        const { room, freight, fieldExportTerminal } = this.ctx;
        const m = creep.memory.colony;
        if (
            fieldExportTerminal && target === room.storage && m.fieldTrip &&
            creep.pos.isNearTo(target) && creep.pos.isNearTo(fieldExportTerminal)
        ) {
            const shipment = Math.min(limit, amount(creep));
            if (
                amount(fieldExportTerminal) + shipment <= 5000 &&
                freight.space(fieldExportTerminal, RESOURCE_ENERGY) >= shipment &&
                freight.deliver(creep, fieldExportTerminal, RESOURCE_ENERGY, shipment)
            ) target = fieldExportTerminal;
            else if (!freight.deliver(creep, target, RESOURCE_ENERGY, limit)) return false;
        } else if (!freight.deliver(creep, target, RESOURCE_ENERGY, limit)) return false;
        if (m.fieldTrip && m.task.result === OK) {
            const trip = m.fieldTrip;
            Object.assign(trip, { deliverAt: Game.time, to: target.id });
            delete trip.workerDelivery;
            if (target.body && target.memory.colony?.role === 'worker') {
                const anchors = [...this.ctx.spawns, ...this.ctx.sites, this.ctx.room.controller];
                trip.workerDelivery = anchors.some((a) => target.pos.getRangeTo(a) <= 3)
                    ? 'atSite'
                    : 'enRoute';
            }
        }
        return true;
    }
    extraHaulers() {
        const { ctx } = this;
        if (!this.fields.some((f) => f.stats.pressure)) return 0;
        const sink =
            ctx.stock.some((s) => free(s, RESOURCE_ENERGY) > 0) ||
            ctx.room.energyAvailable < ctx.room.energyCapacityAvailable ||
            ctx.residents('hauler').some((c) => this.workSink(c));
        if (!sink) return 0;
        return this.fields.reduce((n, f) => {
            if (!f.stats.pressure) return n;
            const trip = f.stats.lastTrip;
            const rate = (f.source.energyCapacity || 3000) / 300;
            const count =
                trip && Game.time - trip.tick < 300 && trip.energy > 0
                    ? Math.ceil((rate * trip.ticks) / trip.energy) - 1
                    : 1;
            const limit = Game.time - f.stats.swampDelay < 300 ? 4 : 2;
            return n + Math.max(1, Math.min(limit, count));
        }, 0);
    }
}

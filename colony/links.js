import { amount, free, nearest, approachable, moveLocal } from './logistics.js';
import { linkAccessCheck } from './blueprint.js';

const distance = (a, b) => Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y));
const key = (p) => p.x * 50 + p.y;
const walkable = (s) =>
    s.structureType === 'road' ||
    s.structureType === 'container' ||
    (s.structureType === 'rampart' && (s.my || s.isPublic));

function sharedPositions(ctx, a, b) {
    const cells = [];
    for (let x = Math.max(1, a.x - 1, b.x - 1); x <= Math.min(48, a.x + 1, b.x + 1); x++)
        for (let y = Math.max(1, a.y - 1, b.y - 1); y <= Math.min(48, a.y + 1, b.y + 1); y++) {
            if (
                (x === a.x && y === a.y) ||
                (x === b.x && y === b.y) ||
                ctx.room.getTerrain().get(x, y) & TERRAIN_MASK_WALL
            )
                continue;
            if (
                [ctx.room.controller, ...ctx.sources, ...ctx.minerals].some(
                    (o) => o.pos.x === x && o.pos.y === y
                )
            )
                continue;
            if (!ctx.room.lookForAt(LOOK_STRUCTURES, x, y).every(walkable)) continue;
            cells.push(new RoomPosition(x, y, ctx.room.name));
        }
    return cells;
}

function controllerPositions(ctx, pos) {
    const ctrl = ctx.room.controller;
    return sharedPositions(ctx, pos, pos).filter((p) => ctrl.pos.getRangeTo(p) <= 3);
}

export class EnergyLinks {
    constructor(ctx) {
        this.ctx = ctx;
        const links = ctx.byType(STRUCTURE_LINK),
            storage = ctx.room.storage;
        const receivers = links.filter((l) => l.pos.getRangeTo(storage) <= 1);
        this.routes = new Map();
        this.senders = new Map();
        if (receivers.length) {
            const signature = [storage.id, ...links.map((l) => l.id), !!ctx.policy.specialists].join('/');
            let geometry = ctx.memory.linkGeometry;
            if (geometry?.signature !== signature || Game.time - geometry.tick >= 50) {
                // Old cities can require two different standing tiles for withdrawal and delivery.
                // A short walk between reachable endpoints still supports a working receiver.
                const reachable = linkAccessCheck(ctx, []);
                const approaches = (p) => sharedPositions(ctx, p, p);
                const hub = receivers.find((l) =>
                    reachable([approaches(storage.pos), approaches(l.pos)], [])
                );
                geometry = ctx.memory.linkGeometry = {
                    signature,
                    tick: Game.time,
                    hub: hub?.id,
                    sources: {}
                };
                for (const link of links) {
                    if (!hub || receivers.includes(link)) continue;
                    const source = ctx.sources.find(
                        (s) => s.pos.getRangeTo(link) <= 2 && sharedPositions(ctx, s.pos, link.pos).length
                    );
                    if (source) geometry.sources[link.id] = source.id;
                }
                if (hub && ctx.policy.specialists) {
                    const point = (p) => ({ x: p.x, y: p.y });
                    const spine = new Set(ctx.memory.network?.protectedTiles || []);
                    const station = sharedPositions(ctx, storage.pos, hub.pos).find(
                        (p) => !spine.has(key(p)) && reachable([[p]], [])
                    );
                    if (station) geometry.station = point(station);
                    for (const link of links) {
                        if (
                            receivers.includes(link) ||
                            geometry.sources[link.id] ||
                            link.pos.getRangeTo(ctx.room.controller) > 4
                        )
                            continue;
                        const seat = controllerPositions(ctx, link.pos).find((p) => reachable([[p]], []));
                        if (!seat) continue;
                        geometry.controller = link.id;
                        geometry.controllerSeat = point(seat);
                        break;
                    }
                }
            }
            this.hub = receivers.find((l) => l.id === geometry.hub);
            this.station =
                geometry.station && new RoomPosition(geometry.station.x, geometry.station.y, ctx.room.name);
            this.controller = links.find((l) => l.id === geometry.controller);
            this.controllerSeat =
                geometry.controllerSeat &&
                new RoomPosition(geometry.controllerSeat.x, geometry.controllerSeat.y, ctx.room.name);
            for (const link of links) {
                const source = geometry.sources[link.id];
                if (!source) continue;
                const route = this.routes.get(source) || [];
                route.push(link);
                this.routes.set(source, route);
                this.senders.set(link.id, source);
            }
        }
        ctx.summary.links = {
            hub: this.hub?.id,
            ...(ctx.policy.specialists ? { station: this.station, controller: this.controller?.id } : {}),
            covered: [...this.routes.keys()],
            uncovered: ctx.sources.filter((s) => !this.routes.has(s.id)).map((s) => s.id)
        };
    }
    settle(event, w) {
        if (!this.hub) return;
        const {
            objectId: from,
            data: { targetId: to, amount: n }
        } = event;
        const stats = (w.links ||= { hub: this.hub.id, sent: {}, received: 0, stored: 0 });
        if (this.senders.has(from) && to === this.hub.id) {
            const source = this.senders.get(from);
            stats.sent[source] = (stats.sent[source] || 0) + n;
            stats.received += n - Math.ceil(n * LINK_LOSS_RATIO);
            this.ctx.memory.lastLinkTransfer = Game.time;
        } else if (this.controller && from === this.hub.id && to === this.controller.id) {
            stats.controller = this.controller.id;
            stats.forwarded = (stats.forwarded || 0) + n - Math.ceil(n * LINK_LOSS_RATIO);
        } else if (from === this.controller?.id && Game.getObjectById(to)?.memory?.colony) {
            stats.controllerUsed = (stats.controllerUsed || 0) + n;
            this.ctx.memory.lastControllerLinkUse = Game.time;
        } else if (from === this.hub.id) {
            const m = Game.getObjectById(to)?.memory?.colony;
            if (m) m.linkLoad = n;
        } else {
            const m = Game.getObjectById(from)?.memory?.colony;
            if (m?.linkLoad) {
                if (to === this.ctx.room.storage.id) {
                    stats.stored += Math.min(n, m.linkLoad);
                    this.ctx.memory.lastLinkStorage = Game.time;
                    if (m.role === 'distributor') {
                        this.ctx.memory.distributionProof = {
                            hub: this.hub.id,
                            creep: from,
                            tick: Game.time
                        };
                    }
                }
                m.linkLoad = Math.max(0, m.linkLoad - n);
            }
        }
    }
    proven(source) {
        const w = this.ctx.flow.state.lastWindow?.links;
        const relayed = this.controller && w?.controller === this.controller.id;
        return (
            this.routes.has(source.id) &&
            free(this.ctx.room.storage, RESOURCE_ENERGY) > 0 &&
            Game.time -
                Math.max(
                    this.ctx.memory.lastLinkStorage || 0,
                    (relayed && this.ctx.memory.lastControllerLinkUse) || 0
                ) <=
                100 &&
            w?.hub === this.hub.id &&
            w.sent[source.id] >= source.energyCapacity * 0.75 &&
            (w.stored || 0) + (relayed ? Math.min(w.forwarded || 0, w.controllerUsed || 0) : 0) >=
                w.received * 0.8
        );
    }
    carrierFloor() {
        const { ctx } = this;
        if (!ctx.sources.some((s) => this.proven(s))) return ctx.sources.length;
        const team = ctx.residents('hauler');
        const capacity = Math.max(50, ...team.map((c) => c.getActiveBodyparts(CARRY) * 50));
        let ground = 0;
        for (const f of ctx.flow.fields) {
            if (this.proven(f.source)) continue;
            const sample = f.stats.lastTrip;
            if (
                sample &&
                Game.time - sample.tick <= 300 &&
                sample.energy >= capacity / 2 &&
                f.stats.routeSample !== sample.tick
            ) {
                f.stats.routeSample = sample.tick;
                f.stats.cycleTicks =
                    f.stats.cycleTicks == null ? sample.ticks : 0.8 * f.stats.cycleTicks + 0.2 * sample.ticks;
            }
            const lowerBound = 2 * Math.max(1, f.source.pos.getRangeTo(ctx.room.storage) - 1);
            const cycle = Math.max(lowerBound, f.stats.cycleTicks || 0);
            ground += Math.max(
                1,
                Math.min(3, Math.ceil((cycle * (f.source.energyCapacity || 3000)) / 300 / capacity))
            );
        }
        return Number(!this.distributorProven()) + ground;
    }
    replacementSeat(source, assigned) {
        return this.routes
            .get(source.id)
            ?.some((l) =>
                sharedPositions(this.ctx, source.pos, l.pos).some((p) =>
                    assigned.every((c) => c.pos.getRangeTo(p) > 0)
                )
            );
    }
    handover(creep, source) {
        const m = creep.memory.colony;
        if (!m.relieves) return false;
        const old = Game.creeps[m.relieves],
            route = this.routes.get(source.id);
        if (
            !old ||
            old.memory.colony?.role !== 'miner' ||
            old.memory.colony.source !== source.id ||
            !route ||
            creep.getActiveBodyparts(WORK) < Math.min(5, Math.ceil((source.energyCapacity || 3000) / 600))
        ) {
            delete m.relieves;
            return false;
        }
        if (creep.pos.isNearTo(source) && route.some((l) => creep.pos.isNearTo(l))) {
            // The replacement is on station. Reuse the former miner's WORK/CARRY/MOVE.
            old.memory.colony.role = 'worker';
            delete old.memory.colony.source;
            delete m.relieves;
            return false;
        }
        if (!old.pos.isNearTo(source) || this.replacementSeat(source, [old])) return false;
        if (!creep.pos.isNearTo(old)) {
            creep.moveTo(old, { range: 1, reusePath: 7, maxRooms: 1 });
            return true;
        }
        if (
            !old.fatigue &&
            !creep.fatigue &&
            old.getActiveBodyparts(MOVE) &&
            creep.getActiveBodyparts(MOVE)
        ) {
            old.move(old.pos.getDirectionTo(creep));
            creep.move(creep.pos.getDirectionTo(old));
            old.memory.colony.yieldTick = Game.time;
        }
        return true;
    }
    distributor() {
        if (!this.ctx.policy.specialists || !this.hub || !this.station || !this.routes.size) return;
        if (this.operatorChecked) return this.operator;
        this.operatorChecked = true;
        const { ctx } = this;
        const ready = ctx
            .residents('distributor')
            .filter((c) => c.room.name === ctx.room.name && c.ticksToLive > 1 && approachable(c, this.hub));
        this.operator =
            ready.find((c) => c.name === ctx.memory.distributor) || nearest({ pos: this.station }, ready);
        if (this.operator) ctx.memory.distributor = this.operator.name;
        return this.operator;
    }
    distributorProven() {
        const c = this.distributor();
        const p = this.ctx.memory.distributionProof;
        if (!c || p?.hub !== this.hub.id) return false;
        const range = c.pos.getRangeTo(this.station);
        const age = Game.time - p.tick;
        if (p.creep === c.id) return range <= 4 && age <= 100;
        if (age > 50 || range > 6) return false;
        if (range <= 1) return true;
        // During overlap, prefer a ready replacement that can reach the proven
        // seat before a new four-part emergency carrier could finish spawning.
        if (this.reliefSteps === undefined) {
            const path = c.pos.findPathTo(this.station, { range: 0, maxRooms: 1, ignoreCreeps: true });
            this.reliefSteps =
                path.length && distance(path.at(-1), this.station) === 0 ? path.length : Infinity;
        }
        return this.reliefSteps <= 12 && c.ticksToLive > this.reliefSteps;
    }

    controllerDemand() {
        const ctx = this.ctx;
        const level = ctx.room.controller.level;
        if (
            !ctx.policy.specialists ||
            !this.controller ||
            !ctx.controllerAccess ||
            ctx.room.controller.upgradeBlocked ||
            ctx.construction.alert
        )
            return 0;
        if (
            !ctx.caretaker &&
            (ctx.energy < ctx.policy.reserveEnergy ||
                (level === 8
                    ? !(ctx.canInvest && ctx.progress.goal === 'gain_gcl' && !ctx.sites.length)
                    : !['advance_controller', 'produce'].includes(ctx.progress.goal)))
        )
            return 0;
        const held = amount(this.controller) + (this.controllerSent || 0);
        return held <= 200
            ? Math.max(0, Math.min(400 - held, ctx.freight.space(this.controller, RESOURCE_ENERGY)))
            : 0;
    }

    supplyController(creep) {
        const ctrl = this.ctx.room.controller;
        const link = this.controller;
        if (
            !link ||
            this.ctx.construction.alert ||
            !this.ctx.controllerAccess ||
            ctrl.upgradeBlocked ||
            !this.ctx.freight.supply(link, RESOURCE_ENERGY) ||
            !approachable(creep, link)
        )
            return false;
        if (creep.pos.getRangeTo(ctrl) <= 3 && creep.pos.getRangeTo(link) <= 1)
            return this.ctx.freight.collect(creep, link, RESOURCE_ENERGY);
        const code = moveLocal(creep, this.controllerSeat, 0, 11);
        return code === OK || code === ERR_TIRED;
    }

    run() {
        if (!this.hub) return;
        if (this.controller && !this.hub.cooldown) {
            const n = Math.min(this.controllerDemand(), this.ctx.freight.supply(this.hub, RESOURCE_ENERGY));
            if (n >= 50 && this.hub.transferEnergy(this.controller, n) === OK) {
                this.ctx.freight.holdShipment(this.hub, this.controller, RESOURCE_ENERGY, n, true);
                this.controllerSent = n - Math.ceil(n * LINK_LOSS_RATIO);
                this.ctx.summary.links.relay = n;
            }
        }
        // Outgoing intents do not increase the space available to this tick's incoming commands.
        if (!free(this.ctx.room.storage, RESOURCE_ENERGY)) return;
        let capacity = this.ctx.freight.space(this.hub, RESOURCE_ENERGY);
        const links = [...this.routes.values()].flat().sort((a, b) => amount(b) - amount(a));
        for (const source of links) {
            const n = Math.min(amount(source), capacity);
            if (source.cooldown || amount(source) < 400 || n < 100) continue;
            if (source.transferEnergy(this.hub, n) === OK) {
                capacity -= n;
                if (this.ctx.policy.specialists)
                    this.ctx.freight.holdShipment(source, this.hub, RESOURCE_ENERGY, n, true);
            }
        }
    }
    feed(creep, source) {
        const route = this.routes.get(source.id);
        if (!route || !free(this.ctx.room.storage, RESOURCE_ENERGY)) return false;
        const available = route.filter((l) => this.ctx.freight.space(l, RESOURCE_ENERGY) >= amount(creep));
        const adjacent = available.find((l) => creep.pos.isNearTo(l) && creep.pos.isNearTo(source));
        if (adjacent) {
            if (!this.ctx.freight.deliver(creep, adjacent, RESOURCE_ENERGY)) return false;
            if (source.energy) creep.harvest(source);
            return true;
        }
        // A busy station leaves container hauling available.
        for (const l of available) {
            const spot = nearest(
                creep,
                sharedPositions(this.ctx, source.pos, l.pos)
                    .filter((p) => !this.ctx.room.lookForAt(LOOK_CREEPS, p.x, p.y).length)
                    .map((pos) => ({ pos }))
            );
            if (spot && creep.moveTo(spot.pos, { range: 0, maxRooms: 1, reusePath: 5 }) === OK) return true;
        }
        return false;
    }
    unload(creep) {
        const ctx = this.ctx,
            m = creep.memory.colony;
        if (!amount(creep) || !this.hub) delete m.linkLoad;
        if (!this.hub || !free(ctx.room.storage, RESOURCE_ENERGY)) return false;
        if (m.linkLoad && amount(creep)) return ctx.freight.deliver(creep, ctx.room.storage, RESOURCE_ENERGY);
        if (
            !this.routes.size ||
            (amount(this.hub) < 50 && Game.time - (ctx.memory.lastLinkTransfer ?? -Infinity) > 100)
        )
            return false;
        if (this.distributor()?.pos.getRangeTo(this.station) <= 2) return false;
        const team = ctx.residents('hauler');
        if (team.length < 2 && ctx.room.energyAvailable < ctx.room.energyCapacityAvailable / 2) return false;
        let attendant = team.find((c) => c.name === ctx.memory.linkAttendant && approachable(c, this.hub));
        if (!attendant) {
            attendant = nearest(
                this.hub,
                team.filter((c) => !c.memory.colony.freight && approachable(c, this.hub))
            );
            ctx.memory.linkAttendant = attendant?.name;
        }
        if (attendant !== creep || creep.store.getUsedCapacity() || m.freight) return false;
        if (amount(this.hub) >= 50) return ctx.freight.collect(creep, this.hub, RESOURCE_ENERGY);
        // A local operator waits for the next batch. The distant mineral/energy haulers keep their trips.
        if (team.length < 2 || ctx.room.energyAvailable < ctx.room.energyCapacityAvailable / 2) return false;
        if (creep.pos.getRangeTo(this.hub) > 2)
            creep.moveTo(this.hub, { range: 2, maxRooms: 1, reusePath: 10 });
        return true;
    }
}

// Adopt existing links and sites first, including layouts created before link planning existed.
export function planEnergyLinks(ctx, cells, occupied) {
    const stock = ctx.room.storage,
        limit = CONTROLLER_STRUCTURES.link?.[ctx.room.controller.level] || 0;
    if (!stock || limit < 2) return;
    const placed = new Map();
    for (const c of cells.filter((c) => c.type === 'link')) placed.set(key(c), c);
    for (const s of [...ctx.structures, ...ctx.sites].filter((s) => s.my && s.structureType === 'link')) {
        const p = { type: 'link', x: s.pos.x, y: s.pos.y };
        if (!cells.some((c) => c.type === 'link' && key(c) === key(p))) cells.push(p);
        placed.set(key(p), p);
    }
    if (placed.size >= limit) return;
    const reserved = new Set([...cells.map(key), ...(ctx.memory.layout?.labAccess || [])]);
    const soleAccess = new Set(
        cells.filter((c) => !['road', 'container', 'rampart'].includes(c.type)).map(key)
    );
    const natural = [ctx.room.controller, ...ctx.sources, ...ctx.minerals].map((o) => o.pos);
    const usable = (a, b) => sharedPositions(ctx, a, b).some((p) => !soleAccess.has(key(p)));
    const check = linkAccessCheck(ctx, cells);
    const committed = [];
    const choose = (origin, sender = false, validate = () => true) => {
        const options = [];
        for (let x = origin.x - 1; x <= origin.x + 1; x++)
            for (let y = origin.y - 1; y <= origin.y + 1; y++) {
                const p = { x, y, type: 'link' };
                if (
                    x < 2 ||
                    y < 2 ||
                    x > 47 ||
                    y > 47 ||
                    reserved.has(key(p)) ||
                    (sender && distance(p, stock.pos) <= 1) ||
                    (occupied.get(key(p)) || []).some((t) => t !== 'rampart') ||
                    natural.some((n) => key(n) === key(p)) ||
                    ctx.room.getTerrain().get(x, y) & TERRAIN_MASK_WALL ||
                    !usable(origin, p)
                )
                    continue;
                options.push(p);
            }
        return options
            .sort((a, b) => distance(a, stock.pos) - distance(b, stock.pos) || key(a) - key(b))
            .find(validate);
    };
    const add = (p) => {
        committed.push(p);
        placed.set(key(p), p);
        reserved.add(key(p));
        soleAccess.add(key(p));
        cells.push(p);
    };
    const hub = [...placed.values()].find((p) => distance(p, stock.pos) <= 1);
    const newHub = hub
        ? null
        : choose(stock.pos, false, (p) => check([sharedPositions(ctx, stock.pos, p)], [p]));
    if (!hub && !newHub) return;
    if (newHub) {
        reserved.add(key(newHub));
        soleAccess.add(key(newHub));
    }
    for (const s of [...ctx.sources].sort(
        (a, b) => distance(b.pos, stock.pos) - distance(a.pos, stock.pos)
    )) {
        const accessiblePair = (p) =>
            check(
                [sharedPositions(ctx, stock.pos, hub || newHub), sharedPositions(ctx, s.pos, p)],
                [...committed, hub || newHub, p]
            );
        const sender = [...placed.values()].some(
            (p) =>
                distance(p, stock.pos) > 1 && distance(p, s.pos) <= 2 && usable(s.pos, p) && accessiblePair(p)
        );
        if (!sender) {
            if (placed.size + (newHub && !placed.has(key(newHub)) ? 2 : 1) > limit) continue;
            const p = choose(s.pos, true, accessiblePair);
            if (!p) continue;
            if (newHub && !placed.has(key(newHub))) add(newHub);
            add(p);
        } else if (newHub && !placed.has(key(newHub))) add(newHub);
    }
    if (!ctx.policy.specialists || placed.size >= limit || !placed.has(key(hub || newHub))) return;
    const controller = ctx.room.controller.pos;
    const senders = [...placed.values()].filter(
        (p) =>
            distance(p, stock.pos) > 1 &&
            ctx.sources.some(
                (source) => distance(p, source.pos) <= 2 && sharedPositions(ctx, source.pos, p).length
            )
    );
    if (
        !ctx.sources.every((source) =>
            senders.some((p) => distance(p, source.pos) <= 2 && sharedPositions(ctx, source.pos, p).length)
        )
    )
        return;
    if (
        [...placed.values()].some(
            (p) =>
                distance(p, stock.pos) > 1 &&
                !senders.includes(p) &&
                controllerPositions(ctx, p).some((p) => !soleAccess.has(key(p)))
        )
    )
        return;
    const positions = [
        sharedPositions(ctx, stock.pos, hub || newHub),
        ...ctx.sources.map((source) =>
            senders.flatMap((p) => (distance(p, source.pos) <= 2 ? sharedPositions(ctx, source.pos, p) : []))
        )
    ];
    const output = choose(
        controller,
        false,
        (p) =>
            distance(p, stock.pos) > 1 &&
            ctx.sources.every((s) => distance(p, s.pos) > 2) &&
            check([...positions, controllerPositions(ctx, p)], [...committed, p])
    );
    if (output) add(output);
}

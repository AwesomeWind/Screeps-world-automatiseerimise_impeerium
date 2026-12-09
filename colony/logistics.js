export const amount = (object, resource = RESOURCE_ENERGY) => object?.store?.[resource] || 0;
export const free = (object, resource) => object?.store?.getFreeCapacity(resource) || 0;
export const approachable = (creep, target) =>
    (creep.memory?.colony?.noPath?.[target.id]?.retryAt || 0) <= Game.time;
export function nearest(creep, objects, available) {
    let best = null;
    let range = Infinity;
    for (const obj of objects) {
        if (!approachable(creep, obj) || (available && !available(obj))) continue;
        const distance = creep.pos.getRangeTo(obj);
        if (!best || distance < range) {
            best = obj;
            range = distance;
        }
    }
    return best;
}

// Let a loaded resident favor the retained trunk. A failed step yields to ordinary pathfinding.
export function moveLocal(creep, target, range, reusePath = 7) {
    if (creep.fatigue > 0) return ERR_TIRED;
    const memory = creep.memory.colony;
    const options = { reusePath, maxRooms: 1, range };
    let step;
    if (
        memory.role === 'hauler' && !memory.operation && target.id &&
        target.pos?.roomName === creep.room.name && creep.pos.getRangeTo(target) > range
    ) {
        const previous = memory.haulStep;
        const tile = creep.pos.x * 50 + creep.pos.y;
        const stalled = previous?.tick === Game.time - 1 && previous.room === creep.room.name &&
            previous.tile === tile && previous.target === target.id
            ? previous.stalled + 1
            : 0;
        step = { room: creep.room.name, tile, target: target.id, stalled, retryAt: previous?.retryAt || 0 };
        if (stalled >= 3 && Game.time >= step.retryAt) {
            const flow = Memory.colony?.rooms?.[creep.room.name]?.energyFlow;
            if (flow?.haulDetour?.tick !== Game.time) {
                options.reusePath = 0;
                options.ignoreCreeps = false;
                step.retryAt = Game.time + 10;
                if (flow) flow.haulDetour = { tick: Game.time, target: target.id };
            }
        }
    }
    if (options.reusePath) routeOptions(creep, target, memory, options);
    // Keep the engine's existing route, expiry and fallback. Local haulers avoid
    // repeatedly decoding and re-encoding the same path during a delivery.
    if (
        options.reusePath &&
        !options.costCallback &&
        !memory.operation &&
        memory.role === 'hauler' &&
        target.structureType &&
        target.pos?.roomName === creep.room.name
    )
        options.serializeMemory = false;
    const code = creep.moveTo(target, options);
    if (step) {
        if (code === OK) step.tick = Game.time;
        memory.haulStep = step;
    }
    if (options.costCallback && code === OK)
        memory.roadMove = { tick: Game.time, key: creep.pos.x * 50 + creep.pos.y, target: target.id };
    return code;
}

function routeOptions(creep, target, memory, options) {
    const room = creep.room;
    const state = Memory.colony?.rooms?.[room.name];
    const retiring = state?.roadAudit?.retiring;
    if (!retiring?.length || !amount(creep) || memory.operation) return;
    const k = creep.pos.x * 50 + creep.pos.y;
    const previous = memory.roadMove;
    if (
        previous?.tick === Game.time - 1 &&
        previous.key === k &&
        previous.target === target.id &&
        !creep.fatigue
    ) {
        options.reusePath = 0;
        delete memory.roadMove;
        if (state.roadAudit) state.roadAudit.jams = (state.roadAudit.jams || 0) + 1;
        return;
    }
    options.costCallback = (name, costs) => {
        if (name !== room.name) return costs;
        for (const n of retiring) {
            const x = Math.floor(n / 50),
                y = n % 50;
            if (costs.get(x, y) === 1) costs.set(x, y, 2);
        }
        return costs;
    };
}

export function act(creep, method, target, ...args) {
    if (!target || !approachable(creep, target)) return;
    const result = creep[method](target, ...args);
    const memory = creep.memory.colony;
    const previous = memory.noPath?.[target.id];
    let moveResult;
    const range = ['build', 'repair', 'upgradeController', 'rangedAttack'].includes(method) ? 3 : 1;
    if (result === ERR_NOT_IN_RANGE) {
        moveResult = moveLocal(creep, target, range, previous ? 0 : 7);
    }
    if (moveResult === ERR_NO_PATH && target.id) {
        const failures = (memory.noPath ||= {});
        // Forget old targets, including destroyed containers; one failed path alone is not a ban.
        for (const [id, failure] of Object.entries(failures))
            if (failure.tick + 20 < Game.time) delete failures[id];
        const distance = creep.pos.getRangeTo(target);
        let blocked =
            previous?.retryAt === 0 &&
            previous.tick < Game.time &&
            Game.time - previous.tick <= 20 &&
            distance >= previous.distance;
        if (!blocked) {
            // The engine can return OK for a partial path around a sealed target. Check its
            // endpoint without traffic before mistaking that movement for a usable route.
            const path = creep.pos.findPathTo(target.pos, { range, maxRooms: 1, ignoreCreeps: true });
            const end = path[path.length - 1] || creep.pos;
            blocked = Math.max(Math.abs(end.x - target.pos.x), Math.abs(end.y - target.pos.y)) > range;
        }
        failures[target.id] = { tick: Game.time, distance, retryAt: blocked ? Game.time + 10 : 0 };
    } else if (
        previous &&
        (result === OK || creep.pos.getRangeTo(target) < previous.distance || Game.time - previous.tick > 20)
    ) {
        delete memory.noPath[target.id];
    }
    memory.task = { method, target: target.id || target.name, result, moveResult, tick: Game.time };
    return result;
}

export class Freight {
    constructor(room, members = []) {
        this.room = room;
        this.out = new Map();
        this.into = new Map();

        this.requests = [];
        this.enRoute = new Map();
        for (const creep of members) {
            const job = creep.memory.colony?.freight;
            if (job && job.until >= Game.time)
                this.reserve(this.enRoute, job.to + job.res, Math.min(job.n, amount(creep, job.res)));
        }
    }
    supply(object, res) {
        const quantity = object.resourceType ? object.amount : amount(object, res);
        const key = object.id + res;
        return Math.max(0, quantity - (this.out.get(key) || 0) - (this.heldOut?.get(key) || 0));
    }
    space(object, res) {
        const general = object.store.getCapacity ? object.store.getCapacity() != null : true;
        const key = object.id + (general ? '*' : res);
        return Math.max(0, free(object, res) - (this.into.get(key) || 0) - (this.heldInto?.get(key) || 0));
    }
    holdShipment(from, to, res, quantity, collect) {
        if (collect && from) this.reserve((this.heldOut ||= new Map()), from.id + res, quantity);
        if (to) {
            const general = !to.store.getCapacity || to.store.getCapacity() != null;
            this.reserve((this.heldInto ||= new Map()), to.id + (general ? '*' : res), quantity);
        }
    }
    reserve(map, key, n) {
        map.set(key, (map.get(key) || 0) + n);
    }
    deliver(creep, to, res, limit = Infinity) {
        if (!approachable(creep, to)) return false;
        const n = Math.min(amount(creep, res), this.space(to, res), limit);
        if (n <= 0) return false;
        const key = to.id + (!to.store.getCapacity || to.store.getCapacity() != null ? '*' : res);
        const result = act(creep, 'transfer', to, res, n);
        if (!inProgress(creep, result)) return false;
        this.reserve(this.into, key, n);
        return true;
    }
    collect(creep, from, res, limit = Infinity) {
        if (!approachable(creep, from)) return false;
        const n = Math.min(free(creep, res), this.supply(from, res), limit);
        if (n <= 0) return false;
        const result = from.resourceType ? act(creep, 'pickup', from) : act(creep, 'withdraw', from, res, n);
        if (!inProgress(creep, result)) return false;
        if (from.resourceType) {
            this.reserve(this.out, from.id + res, Math.min(free(creep, res), from.amount));
        } else {
            this.reserve(this.out, from.id + res, n);
        }
        return true;
    }
    order(from, to, res, n) {
        if (!from || !to || from.id === to.id || n <= 0) return;
        const key = to.id + res;
        const committed = Math.min(n, this.enRoute.get(key) || 0);
        this.enRoute.set(key, (this.enRoute.get(key) || 0) - committed);
        if (n > committed) this.requests.push({ from, to, res, n: n - committed });
    }
    industrialJob(creep) {
        const memory = creep.memory.colony;
        const route = memory.freight;
        if (route) {
            const to = Game.getObjectById(route.to);
            if (to && route.until >= Game.time && this.deliver(creep, to, route.res, route.n)) {
                if (memory.task.result === OK) delete memory.freight;
                return true;
            }
            delete memory.freight;
        }
        for (const job of this.requests) {
            const { from, to, res } = job;
            const hasCargo = amount(creep, res) > 0;
            const n = Math.min(
                job.n,
                this.space(to, res),
                hasCargo ? amount(creep, res) : this.supply(from, res)
            );
            if (n <= 0) continue;
            if (hasCargo && this.deliver(creep, to, res, n)) {
                job.n -= n;
                return true;
            }
            if (!creep.store.getUsedCapacity() && this.collect(creep, from, res, n)) {
                const size = Math.min(n, free(creep, res));
                job.n -= size;
                if (memory.task.result === OK)
                    memory.freight = { to: to.id, res, n: size, until: Game.time + 100 };
                return true;
            }
        }
        return false;
    }
}
function inProgress(creep, result) {
    return (
        result === OK ||
        (result === ERR_NOT_IN_RANGE && [OK, ERR_TIRED].includes(creep.memory.colony.task.moveResult))
    );
}

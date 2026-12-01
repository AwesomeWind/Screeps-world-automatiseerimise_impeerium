export const amount = (object, resource = RESOURCE_ENERGY) => object?.store?.[resource] || 0;
export const free = (object, resource) => object?.store?.getFreeCapacity(resource) || 0;
export const nearest = (creep, objects) =>
    objects.reduce(
        (best, obj) => (!best || creep.pos.getRangeTo(obj) < creep.pos.getRangeTo(best) ? obj : best),
        null
    );

export function act(creep, method, target, ...args) {
    if (!target) return;
    const result = creep[method](target, ...args);
    if (result === ERR_NOT_IN_RANGE)
        creep.moveTo(target, {
            reusePath: 7,
            maxRooms: 1,
            range: ['build', 'repair', 'upgradeController', 'rangedAttack'].includes(method) ? 3 : 1
        });
    creep.memory.colony.task = { method, target: target.id || target.name, result, tick: Game.time };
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
        return Math.max(0, quantity - (this.out.get(object.id + res) || 0));
    }
    space(object, res) {
        const general = object.store.getCapacity ? object.store.getCapacity() != null : true;
        const key = object.id + (general ? '*' : res);
        return Math.max(0, free(object, res) - (this.into.get(key) || 0));
    }
    reserve(map, key, n) {
        map.set(key, (map.get(key) || 0) + n);
    }
    deliver(creep, to, res, limit = Infinity) {
        const n = Math.min(amount(creep, res), this.space(to, res), limit);
        if (n <= 0) return false;
        const key = to.id + (!to.store.getCapacity || to.store.getCapacity() != null ? '*' : res);
        this.reserve(this.into, key, n);
        act(creep, 'transfer', to, res, n);
        return true;
    }
    collect(creep, from, res, limit = Infinity) {
        const n = Math.min(free(creep, res), this.supply(from, res), limit);
        if (n <= 0) return false;
        if (from.resourceType) {
            this.reserve(this.out, from.id + res, Math.min(free(creep, res), from.amount));
            act(creep, 'pickup', from);
        } else {
            this.reserve(this.out, from.id + res, n);
            act(creep, 'withdraw', from, res, n);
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

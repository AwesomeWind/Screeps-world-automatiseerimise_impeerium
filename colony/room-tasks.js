import { amount, free, approachable, nearest, act } from './logistics.js';
import { TaskQueue, shipmentReceipt } from './task-queue.js';
import { followShipment } from './shared-paths.js';

const energy = () => RESOURCE_ENERGY;
const id = (o) => o?.id;
const ttl = (creep) => creep.ticksToLive ?? Infinity;
const roomLocal = (c, name, role) =>
    c.room.name === name && c.memory.colony.role === role && !c.memory.colony.operation && !c.spawning;

export class RoomTasks {
    constructor(ctx) {
        this.ctx = ctx;
        ctx.tasks = this;
        this.state = ctx.memory.localTasks ||= {
            claims: {},
            work: {},
            waiting: {},
            delivered: 0,
            stats: {
                assigned: 0,
                completed: 0,
                released: 0,
                preempted: 0,
                pathHits: 0,
                pathSearches: 0,
                detours: 0
            }
        };
        this.queue = new TaskQueue(Game.time);
        this.objects = new Map();
        this.enabled =
            ctx.summary.health === 'stable' &&
            !ctx.construction.alert &&
            ctx.room.controller.level >= 4 &&
            ctx.stock.includes(ctx.room.storage);
        this.refresh();
        this.summary = ctx.summary.tasks = {
            enabled: this.enabled,
            claimed: Object.keys(this.state.claims).length,
            delivered: this.state.delivered,
            stats: this.state.stats
        };
    }

    object(id) {
        if (!this.objects.has(id)) this.objects.set(id, Game.getObjectById(id));
        return this.objects.get(id);
    }

    events() {
        return (this.previousLog ||= this.ctx.room.getEventLog?.() || []);
    }

    refresh() {
        const { ctx, state } = this;
        const moves = Object.entries(state.claims);
        const actors = moves.length ? new Map(ctx.members.map((c) => [c.name, c])) : null;
        for (const [name, job] of moves) {
            const creep = actors.get(name);
            if (!creep || !roomLocal(creep, ctx.room.name, 'hauler')) {
                this.release(name, false);
                continue;
            }
            if (job.pending?.tick < Game.time) {
                const settled =
                    job.pending.tick === Game.time - 1 ? shipmentReceipt(job, creep, this.events()) : 0;
                delete job.pending;
                if (!settled) {
                    this.release(name, false);
                    continue;
                }
                if (job.phase === 'collect') {
                    job.phase = 'deliver';
                    job.quantity = Math.min(settled, amount(creep, job.resource));
                    job.expires = Game.time + job.travel;
                    delete job.step;
                    delete job.detourUntil;
                    if (job.source)
                        creep.memory.colony.fieldTrip = {
                            source: job.source,
                            start: job.created,
                            remaining: job.quantity
                        };
                } else {
                    state.delivered += settled;
                    job.quantity -= settled;
                    if (job.quantity <= 0 || !amount(creep, job.resource)) {
                        state.stats.completed++;
                        this.release(name, false);
                        continue;
                    }
                }
            }
            const from = this.object(job.from);
            const to = this.object(job.to);
            if (
                !this.enabled ||
                !to ||
                ctx.early?.feeder === creep ||
                job.expires < Game.time ||
                (job.phase === 'collect' && (!from || amount(creep, job.resource))) ||
                (job.phase === 'deliver' && !amount(creep, job.resource))
            ) {
                this.release(name, false);
                continue;
            }
            this.hold(job, job.quantity);
        }
        for (const name of Object.keys(state.work)) {
            if (
                !this.enabled ||
                !ctx.members.some((c) => c.name === name && roomLocal(c, ctx.room.name, 'worker'))
            )
                delete state.work[name];
        }
    }

    hold(job, n) {
        const from = this.object(job.from),
            to = this.object(job.to);
        this.ctx.freight.holdShipment(from, to, job.resource, n, job.phase === 'collect');
    }
    release(name, held = true) {
        const job = this.state.claims[name];
        if (!job) return;
        if (held) this.hold(job, -job.quantity);
        delete this.state.claims[name];
        if (this.summary) this.summary.claimed--;
        this.state.stats.released++;
    }

    refillAlert() {
        if (this.refill !== undefined) return this.refill;
        const { ctx, state } = this;
        const room = ctx.room;
        const min = Math.min(300, room.energyCapacityAvailable);
        if (room.energyAvailable < min) state.refillSince ??= Game.time;
        else delete state.refillSince;
        if (state.refillSince != null) {
            this.refill = { since: state.refillSince, deadline: state.refillSince + 15 };
            this.queue.add({
                id: 'spawn-refill',
                role: 'hauler',
                type: 'refill',
                level: 'urgent',
                ...this.refill
            });
        } else this.refill = null;
        return this.refill;
    }

    preemptForRefill(creep) {
        const urgent = this.refillAlert();
        if (!urgent) return false;
        if (this.responder === undefined) {
            const { ctx } = this;
            const residents = ctx.residents('hauler').filter((c) => roomLocal(c, ctx.room.name, 'hauler'));
            const anchor = ctx.spawns[0];
            this.responder = null;
            if (!anchor) return false;
            const stock = ctx.room.storage;
            const supplying = ctx.freight.supply(stock, energy()) > 0;
            let soonest = Infinity;
            let first;
            let freeWorker = false;
            for (const c of residents) {
                const cargo = amount(c);
                if (c.memory.colony.freight || c.store.getUsedCapacity() > cargo || (!cargo && !supplying))
                    continue;
                const eta =
                    (cargo
                        ? c.pos.getRangeTo(anchor)
                        : c.pos.getRangeTo(stock) + stock.pos.getRangeTo(anchor)) + 3;
                if (ttl(c) <= eta) continue;
                if (!this.state.claims[c.name]) {
                    freeWorker = true;
                    continue;
                }
                if (eta < soonest) {
                    first = c;
                    soonest = eta;
                }
            }
            if (!freeWorker && first && Game.time + soonest >= urgent.deadline) this.responder = first.name;
        }
        return this.responder === creep.name;
    }

    resumeHaul(creep) {
        if (!this.state.claims[creep.name]) return false;
        if (this.preemptForRefill(creep)) {
            this.state.stats.preempted++;
            this.release(creep.name);
            return false;
        }
        return this.execute(creep);
    }

    offers() {
        if (this.offered) return;
        this.offered = true;
        const { ctx, state } = this;
        const roomStock = ctx.room.storage;
        const has = new Set();
        for (const field of ctx.flow.fields) {
            if (ctx.links?.proven(field.source)) continue;
            for (const bin of field.bins) {
                if (!amount(bin)) continue;
                const key = 'haul/' + bin.id + '/' + roomStock.id;
                has.add(key);
                const since = (state.waiting[key] ??= Game.time);
                const rate = Math.max(1, (field.source.energyCapacity || 3000) / 300);
                const deadline = field.stats.pressure
                    ? Game.time + Math.max(5, Math.ceil(free(bin, energy()) / rate))
                    : null;
                this.queue.add({
                    id: key,
                    type: 'haul',
                    role: 'hauler',
                    level: deadline ? 'timed' : 'normal',
                    since,
                    deadline,
                    from: bin.id,
                    to: roomStock.id,
                    resource: energy(),
                    source: field.source.id
                });
            }
        }
        for (const key of Object.keys(state.waiting)) if (!has.has(key)) delete state.waiting[key];
    }

    startHaul(creep) {
        if (
            !this.enabled ||
            !roomLocal(creep, this.ctx.room.name, 'hauler') ||
            creep.store.getUsedCapacity() ||
            this.ctx.early?.feeder === creep ||
            creep.memory.colony.freight ||
            this.state.claims[creep.name]
        )
            return false;
        if (this.refillAlert()) return false;
        this.offers();
        const roomStock = this.ctx.room.storage;
        const space = this.ctx.freight.space(roomStock, energy());
        if (space <= 0) return false;
        const cap = free(creep, energy());
        const available = new Map();
        const selected = this.queue.select(
            'hauler',
            (job) => {
                if (job.type !== 'haul') return false;
                const from = this.object(job.from);
                const n = Math.floor(Math.min(cap, space, this.ctx.freight.supply(from, energy())));
                if (!n || !approachable(creep, from)) return false;
                const distance = creep.pos.getRangeTo(from);
                const travel = from.pos.getRangeTo(roomStock) + distance;
                // Avoid starting a routine long trip for a handful of energy.
                if (ttl(creep) <= travel + 3 || (travel >= 10 && n < cap / 2)) return false;
                available.set(job.id, { n, distance, travel });
                job.score = n / (travel + 1);
                return true;
            },
            (job) => available.get(job.id).distance
        );
        if (!selected) return false;
        const info = available.get(selected.id);
        const job = {
            ...selected,
            phase: 'collect',
            quantity: info.n,
            created: Game.time,
            travel: Math.max(45, 8 * info.travel + 15),
            expires: Game.time + Math.max(45, 8 * info.distance + 15)
        };
        this.state.claims[creep.name] = job;
        this.summary.claimed++;
        this.state.stats.assigned++;
        this.hold(job, job.quantity);
        return this.execute(creep);
    }

    execute(creep) {
        const { ctx, state } = this;
        const job = state.claims[creep.name];
        if (job.pending?.tick === Game.time) return true;
        const collecting = job.phase === 'collect';
        const target = this.object(collecting ? job.from : job.to);
        if (!target || !approachable(creep, target)) {
            this.release(creep.name);
            return false;
        }
        if (!creep.pos.isNearTo(target)) {
            const moveResult = followShipment(ctx, creep, target, job);
            creep.memory.colony.task = {
                method: collecting ? 'withdraw' : 'transfer',
                target: target.id,
                tick: Game.time,
                result: ERR_NOT_IN_RANGE,
                moveResult
            };
            if (moveResult === OK || moveResult === ERR_TIRED) return true;
            this.release(creep.name);
            return false;
        }

        this.hold(job, -job.quantity);
        if (collecting) {
            const n = Math.min(
                job.quantity,
                ctx.freight.supply(target, job.resource),
                free(creep, job.resource)
            );
            if (n > 0 && ctx.freight.collect(creep, target, job.resource, n)) {
                job.pending = { tick: Game.time, amount: n };
                // Freight already reserved this tick's withdrawal. Only retain the receiving side.
                ctx.freight.holdShipment(null, this.object(job.to), job.resource, job.quantity, false);
                return true;
            }
        } else {
            const n = Math.min(
                job.quantity,
                ctx.freight.space(target, job.resource),
                amount(creep, job.resource)
            );
            if (n > 0 && ctx.flow.deliver(creep, target, n)) {
                job.pending = { tick: Game.time, amount: n, to: creep.memory.colony.task.target };
                return true;
            }
        }
        this.release(creep.name, false);
        return false;
    }

    work(creep) {
        if (!this.enabled || !roomLocal(creep, this.ctx.room.name, 'worker')) return false;
        const { ctx, state } = this,
            ctrl = ctx.room.controller;
        const revision = (this.workRevision ??= ctx.sites.map((s) => s.id).join('/'));
        const valid = (task, target) => {
            if (
                !task ||
                !target ||
                task.revision !== revision ||
                task.until < Game.time ||
                !approachable(creep, target)
            )
                return false;
            if (task.type === 'build') return target.progressTotal != null;
            if (task.type === 'repair')
                return target.hits < ctx.repairGoal(target) && ctx.construction.maintain(target);
            return ctx.controllerAccess && !ctrl.upgradeBlocked;
        };
        let task = state.work[creep.name],
            target = task && this.object(task.target);
        if (!valid(task, target)) {
            delete state.work[creep.name];
            const site = ctx.construction.siteFor(creep);
            const busy = new Set(
                Object.values(state.work)
                    .filter((t) => t.type === 'repair')
                    .map((t) => t.target)
            );
            const fix = site
                ? null
                : nearest(creep, ctx.repairTargets(), (s) => !busy.has(s.id) && ctx.construction.maintain(s));
            if (site)
                this.queue.add({
                    id: 'build/' + site.id,
                    role: 'worker',
                    type: 'build',
                    level: 'timed',
                    target: site.id,
                    score: 1
                });
            if (fix)
                this.queue.add({
                    id: 'repair/' + fix.id,
                    role: 'worker',
                    type: 'repair',
                    level: 'normal',
                    target: fix.id,
                    score: 1
                });
            if (ctrl.id && ctx.controllerAccess && !ctrl.upgradeBlocked)
                this.queue.add({
                    id: 'upgrade/' + ctrl.id,
                    role: 'worker',
                    type: 'upgradeController',
                    level: 'normal',
                    target: ctrl.id
                });
            const allowed = new Set([id(site), id(fix), id(ctrl)]);
            const next = this.queue.select('worker', (j) => allowed.has(j.target));
            if (!next) return false;
            task = state.work[creep.name] = {
                type: next.type,
                target: next.target,
                revision,
                until: Game.time + 50
            };
            target = this.object(task.target);
            if (!valid(task, target)) return false;
        }
        if (task.type === 'build') (ctx.summary.constructionWorkers ||= {})[creep.name] = target.id;
        act(creep, task.type, target);
        return true;
    }
}

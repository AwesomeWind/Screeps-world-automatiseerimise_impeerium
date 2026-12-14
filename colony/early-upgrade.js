import { amount, nearest, approachable, moveLocal } from './logistics.js';

function approach(creep, target, range) {
    const result = moveLocal(creep, target, range);
    return result === OK || result === ERR_TIRED;
}

function advancingController(ctx) {
    const level = ctx.room.controller.level;
    return level > 2 && level < 8 && ['advance_controller', 'produce'].includes(ctx.progress.goal);
}

// A proven mining Link can replace field hauling while the controller still needs a ground feeder.
export function controllerFeedDepot(ctx) {
    const { links, room, memory } = ctx;
    if (!advancingController(ctx) || !ctx.controllerAccess || ctx.construction.alert || ctx.summary.health !== 'stable' ||
        !links?.distributorProven() || !ctx.sources.every(source => links.proven(source)) ||
        amount(room.storage) < ctx.policy.reserveEnergy) return;
    const relay = links.controller;
    if (relay && memory.lastControllerLink === relay.id && Game.time - memory.lastControllerLinkUse <= 100) return;
    return room.storage;
}

// Keep a supplied worker at the controller when the room can afford the next RCL.
export function earlyUpgrade(ctx) {
    const { room, memory } = ctx;
    const level = room.controller.level;
    const matureSurplus =
        level === 8 && ctx.progress.goal === 'gain_gcl' && ctx.canInvest && !ctx.sites.length;
    const advancing = advancingController(ctx);
    if (level !== 2 && !advancing && !matureSurplus) {
        delete memory.earlyUpgrade;
        return;
    }
    const relay = ctx.links?.controller && ctx.links?.distributor();
    const workers = ctx.residents('worker').filter((c) => c.room.name === room.name);
    const carriers = ctx.residents('hauler').filter((c) => c.room.name === room.name);
    const available = carriers.filter(
        (c) => !c.memory.colony.freight && c.store.getUsedCapacity() === amount(c)
    );
    const miners = ctx.residents('miner');
    const infrastructure = ctx.sites.some((s) =>
        level === 2
            ? [STRUCTURE_SPAWN, STRUCTURE_CONTAINER, STRUCTURE_EXTENSION].includes(s.structureType)
            : s.structureType === STRUCTURE_CONTAINER &&
              ctx.sources.some(
                  (src) => src.pos.getRangeTo(s) <= 1 && !ctx.bins.some((bin) => bin.pos.getRangeTo(src) <= 1)
              )
    );
    const feederCount = ctx.controllerDepot ? 1 : 2;
    if (
        !ctx.controllerAccess ||
        ctx.construction.alert ||
        ctx.summary.health !== 'stable' ||
        !ctx.spawns.length ||
        infrastructure ||
        ctx.byType(STRUCTURE_EXTENSION).length < CONTROLLER_STRUCTURES[STRUCTURE_EXTENSION][2] ||
        !ctx.sources.every((s) => miners.some((c) => c.memory.colony.source === s.id)) ||
        workers.length < 2 ||
        (!relay && (carriers.length < feederCount || !available.length))
    ) {
        if (memory.earlyUpgrade) delete memory.earlyUpgrade.workerId;
        return;
    }
    return new ControllerStation(ctx, workers, available);
}

class ControllerStation {
    constructor(ctx, workers, available) {
        this.ctx = ctx;
        this.state = ctx.memory.earlyUpgrade ||= {};
        this.worker = workers.find((c) => c.name === this.state.worker);
        if (!this.worker) {
            this.worker =
                workers
                    .filter((c) => c.ticksToLive > 60)
                    .sort(
                        (a, b) =>
                            b.getActiveBodyparts(WORK) - a.getActiveBodyparts(WORK) ||
                            a.pos.getRangeTo(ctx.room.controller) - b.pos.getRangeTo(ctx.room.controller)
                    )[0] || workers[0];
            this.state.worker = this.worker.name;
        }
        const depot = ctx.flow.recovery?.storage;
        this.supplyDepot = ctx.controllerDepot;
        if (!this.supplyDepot && depot && amount(depot) >= ctx.policy.reserveEnergy &&
            ctx.flow.fields.some((f) => f.source.pos.getRangeTo(this.worker) > depot.pos.getRangeTo(this.worker)))
            this.supplyDepot = depot;
        let eligible = this.supplyDepot && ctx.policy.localTasks === 'active'
            ? available.filter((c) => !ctx.memory.localTasks?.claims?.[c.name])
            : available;
        if (this.supplyDepot) {
            const localShuttles = eligible.filter((c) => c.getActiveBodyparts(CARRY) < 10);
            if (localShuttles.length) eligible = localShuttles;
        }
        this.feeder = eligible.find((c) => c.name === this.state.feeder);
        if (!this.feeder || (!this.supplyDepot && !amount(this.feeder))) {
            this.feeder =
                nearest(
                    this.worker,
                    eligible.filter((c) => amount(c) > 0 && (!this.supplyDepot || !c.memory.colony.fieldTrip))
                ) ||
                this.feeder ||
                eligible.sort(
                    (a, b) =>
                        b.getActiveBodyparts(CARRY) - a.getActiveBodyparts(CARRY) || amount(b) - amount(a)
                )[0];
        }
        this.state.feeder = this.feeder?.name;
        this.crew = workers;
        this.carriers = available;
        this.state.workerId = this.worker.id;
        this.state.tick = Game.time;
        const stats = (this.state.stats ||= { assigned: 0, fueledInRange: 0, upgraded: 0 });
        stats.assigned++;
        if (amount(this.worker) && this.worker.pos.getRangeTo(ctx.room.controller) <= 3)
            stats.fueledInRange++;
        ctx.summary.progression = {
            goal: ctx.room.controller.level === 8 ? 'gcl' : 'rcl' + (ctx.room.controller.level + 1),
            worker: this.worker.name,
            feeder: this.feeder?.name,
            ...(this.supplyDepot && this.feeder ? { feederDepot: this.supplyDepot.id } : {}),
            stats
        };
    }
    canWorkHere(c) {
        return (
            c === this.worker ||
            (this.crew.includes(c) &&
                c.memory.colony.roadJob?.kind === 'controller' &&
                c.pos.getRangeTo(this.ctx.room.controller) <= 3)
        );
    }
    waitForFuel(creep) {
        if (!this.canWorkHere(creep)) return false;
        if (this.ctx.links?.supplyController(creep)) return true;
        if (!this.feeder) return false;
        const ctrl = this.ctx.room.controller;
        const m = creep.memory.colony;
        m.upgradeWait ??= Game.time;
        if (Game.time - m.upgradeWait >= (creep === this.worker ? 100 : 12)) return false;
        if (creep.pos.getRangeTo(ctrl) > 3) {
            if (amount(this.feeder) && this.feeder.pos.getRangeTo(ctrl) <= 6) {
                return approach(creep, ctrl, 3);
            }
            return false;
        }
        const local = nearest(
            creep,
            this.ctx.supplies(RESOURCE_ENERGY).filter((b) => creep.pos.isNearTo(b))
        );
        if (local && this.ctx.freight.collect(creep, local, RESOURCE_ENERGY)) return true;
        if (creep !== this.worker)
            return this.carriers.some(
                (h) => amount(h) > 0 && h.pos.getRangeTo(creep) <= 5 && approachable(h, creep)
            );
        return true;
    }
    supply(creep) {
        if (
            !this.carriers.includes(creep) ||
            creep.memory.colony.freight ||
            creep.store.getUsedCapacity() > amount(creep)
        )
            return false;
        const { ctx, worker } = this;
        const depot = this.supplyDepot;
        if (
            depot && creep.memory.colony.fieldTrip &&
            !(creep === this.feeder && creep.pos.isNearTo(worker)) &&
            ctx.freight.space(depot, RESOURCE_ENERGY) > 0 && approachable(creep, depot)
        ) return false;
        if (amount(creep)) {
            const receivers = this.crew.filter(
                (c) =>
                    c.pos.getRangeTo(ctx.room.controller) <= 3 &&
                    c.pos.isNearTo(creep) &&
                    ctx.freight.space(c, RESOURCE_ENERGY) >= Math.min(amount(creep), 25) &&
                    approachable(creep, c)
            );
            receivers.sort(
                (a, b) => amount(a) / a.getActiveBodyparts(WORK) - amount(b) / b.getActiveBodyparts(WORK)
            );
            if (receivers.length) return ctx.flow.deliver(creep, receivers[0]);
        }
        if (creep !== this.feeder) return false;
        if (!amount(creep)) {
            if (depot && ctx.freight.collect(creep, depot, RESOURCE_ENERGY)) return true;
            return ctx.flow.collect(creep);
        }
        if (worker.pos.getRangeTo(ctx.room.controller) > 3) return false;
        // Travel during the worker's remaining fuel time, even if its inventory is currently full.
        const empty = nearest(
            creep,
            this.crew.filter(
                (c) =>
                    !amount(c) &&
                    c.pos.getRangeTo(ctx.room.controller) <= 3 &&
                    ctx.freight.space(c, RESOURCE_ENERGY) > 0
            )
        );
        const target = empty || worker;
        return creep.pos.isNearTo(target) || approach(creep, target, 1);
    }
}

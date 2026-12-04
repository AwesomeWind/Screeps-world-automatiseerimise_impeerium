import { amount, nearest, approachable } from './logistics.js';

function approach(creep, target, range) {
    const result = creep.moveTo(target, { range, maxRooms: 1, reusePath: 7 });
    return result === OK || result === ERR_TIRED;
}

// Keep one funded upgrader in range until RCL3. Local survival and spawn refills retain priority.
export function earlyUpgrade(ctx) {
    const { room, memory } = ctx;
    if (room.controller.level !== 2) {
        delete memory.earlyUpgrade;
        return;
    }
    const workers = ctx.residents('worker').filter((c) => c.room.name === room.name);
    const carriers = ctx.residents('hauler').filter((c) => c.room.name === room.name);
    const available = carriers.filter(
        (c) => !c.memory.colony.freight && c.store.getUsedCapacity() === amount(c)
    );
    const miners = ctx.residents('miner');
    const infrastructure = ctx.sites.some((s) =>
        [STRUCTURE_SPAWN, STRUCTURE_CONTAINER, STRUCTURE_EXTENSION].includes(s.structureType)
    );
    if (
        !ctx.controllerAccess ||
        ctx.construction.alert ||
        ctx.summary.health !== 'stable' ||
        !ctx.spawns.length ||
        infrastructure ||
        ctx.byType(STRUCTURE_EXTENSION).length < CONTROLLER_STRUCTURES[STRUCTURE_EXTENSION][2] ||
        !ctx.sources.every((s) => miners.some((c) => c.memory.colony.source === s.id)) ||
        workers.length < 2 ||
        carriers.length < 2 ||
        !available.length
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
        this.feeder = available.find((c) => c.name === this.state.feeder);
        if (!this.feeder || !amount(this.feeder)) {
            this.feeder =
                nearest(
                    this.worker,
                    available.filter((c) => amount(c) > 0)
                ) ||
                this.feeder ||
                available.sort(
                    (a, b) =>
                        b.getActiveBodyparts(CARRY) - a.getActiveBodyparts(CARRY) || amount(b) - amount(a)
                )[0];
            this.state.feeder = this.feeder?.name;
        }
        this.crew = workers;
        this.carriers = available;
        this.state.workerId = this.worker.id;
        this.state.tick = Game.time;
        const stats = (this.state.stats ||= { assigned: 0, fueledInRange: 0, upgraded: 0 });
        stats.assigned++;
        if (amount(this.worker) && this.worker.pos.getRangeTo(ctx.room.controller) <= 3)
            stats.fueledInRange++;
        ctx.summary.progression = {
            goal: 'rcl3',
            worker: this.worker.name,
            feeder: this.feeder?.name,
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
        if (!this.feeder || !this.canWorkHere(creep)) return false;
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
        if (!amount(creep)) return ctx.flow.collect(creep);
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

import { act, amount, nearest, approachable, moveLocal } from './logistics.js';

export function repairQuota(ctx) {
    const { memory, policy, room } = ctx;
    if (
        !policy.specialists ||
        room.controller.level < 6 ||
        policy.workers < 3 ||
        ctx.summary.health !== 'stable' ||
        ctx.construction.alert ||
        !ctx.stock.includes(room.storage) ||
        ctx.energy < policy.reserveEnergy
    ) {
        delete memory.repairsNeededSince;
        return false;
    }
    if (Game.time % 25 === 0 || memory.repairCapacityCheck == null) {
        memory.repairCapacityCheck = Game.time;
        const targets = ctx.repairTargets().filter((o) => ctx.construction.maintain(o));
        const deficit = targets.reduce((n, o) => n + Math.min(15000, ctx.repairGoal(o) - o.hits), 0);
        if (targets.length >= 3 && deficit >= 20000) memory.repairsNeededSince ??= Game.time;
        else delete memory.repairsNeededSince;
    }
    return memory.repairsNeededSince != null && Game.time - memory.repairsNeededSince >= 50;
}

export function runRepairer(ctx, creep) {
    if (
        !ctx.policy.specialists ||
        ctx.caretaker === creep ||
        ctx.summary.health !== 'stable' ||
        ctx.construction.alert
    )
        return ctx.worker(creep);
    if (!amount(creep)) return ctx.gather(creep);
    const urgent = ctx.urgentRepair(creep);
    if (urgent) return act(creep, 'repair', urgent);
    const m = creep.memory.colony;
    let target = m.repairTarget && Game.getObjectById(m.repairTarget);
    if (
        !target ||
        !approachable(creep, target) ||
        target.hits >= ctx.repairGoal(target) ||
        !ctx.construction.maintain(target)
    ) {
        target = nearest(creep, ctx.repairTargets(), (s) => ctx.construction.maintain(s));
    }
    if (target) {
        m.repairTarget = target.id;
        return act(creep, 'repair', target);
    }
    delete m.repairTarget;
    return ctx.worker(creep);
}

export function runDistributor(ctx, creep) {
    const { links, room, freight } = ctx;
    const m = creep.memory.colony;
    const operator = links?.distributor();
    if (!operator || ctx.summary.health === 'threatened') return ctx.hauler(creep);
    // Keep the new distributor at the station during its overlap with the incumbent.
    if (operator !== creep) {
        const cargo = Object.keys(creep.store).find((r) => amount(creep, r) > 0);
        if (cargo && freight.deliver(creep, room.storage, cargo)) return;
        if (creep.pos.getRangeTo(links.station) > 1) moveLocal(creep, links.station, 1, 11);
        return;
    }
    const hub = links.hub,
        storage = room.storage;
    const energy = RESOURCE_ENERGY;
    const cargo = Object.keys(creep.store).find((r) => amount(creep, r) > 0);
    if (!cargo) {
        delete m.linkLoad;
        delete m.relayFuel;
    }
    if (m.freight && freight.industrialJob(creep)) return;
    if (cargo && cargo !== energy) {
        if (freight.deliver(creep, storage, cargo)) return;
        return ctx.hauler(creep);
    }
    const sending = links.controllerDemand();
    if (cargo && m.linkLoad && freight.deliver(creep, storage, energy)) return;
    const nearby = room.energyAvailable < room.energyCapacityAvailable && ctx.fillTarget(creep);
    const refill = nearby && links.station.getRangeTo(nearby) <= 2 ? nearby : null;
    if (cargo) {
        // Preserve the link-origin receipt until this amount has reached its sink.
        if (refill && room.energyAvailable < 300 && freight.deliver(creep, refill, energy)) return;
        const fuel = m.relayFuel && Math.min(sending, ctx.freight.space(hub, energy));
        if (fuel && freight.deliver(creep, hub, energy, fuel)) return;
        if (refill && freight.deliver(creep, refill, energy)) return;
        if (freight.deliver(creep, storage, energy)) return;
        return ctx.hauler(creep);
    }
    if (refill && room.energyAvailable < 300 && freight.collect(creep, storage, energy)) return;
    const excess = freight.supply(hub, energy) - sending;
    if (excess >= 50 && freight.space(storage, energy) > 0 && freight.collect(creep, hub, energy, excess))
        return;
    const fuel = Math.min(
        sending - amount(hub),
        freight.space(hub, energy),
        ctx.energy - ctx.policy.reserveEnergy
    );
    if (fuel >= 50 && freight.collect(creep, storage, energy, fuel)) {
        if (m.task.result === OK) m.relayFuel = true;
        return;
    }
    if (refill && freight.collect(creep, storage, energy)) return;
    if (freight.industrialJob(creep)) return;
    if (creep.pos.getRangeTo(links.station) > 0) moveLocal(creep, links.station, 0, 11);
}

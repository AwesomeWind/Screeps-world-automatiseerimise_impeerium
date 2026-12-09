export function externalWindow(window, origin) {
    const routes = (window.external ||= {});
    return (routes[origin] ||= { warehouse: 0, localUse: 0, spawnEnergy: 0, cpu: 0, creepTicks: 0 });
}

export function confirmRemotePickup(creep) {
    const memory = creep.memory.colony;
    const carried = creep.store[RESOURCE_ENERGY] || 0;
    if (memory.remoteCargo && !carried) delete memory.remoteCargo;
    else if (memory.remoteCargo) memory.remoteCargo.energy = Math.min(carried, memory.remoteCargo.energy);
    const pickup = memory.remotePickup;
    if (!pickup || pickup.tick >= Game.time) return;
    delete memory.remotePickup;
    if (pickup.tick !== Game.time - 1) return;
    const energy = (creep.store[RESOURCE_ENERGY] || 0) - pickup.before;
    if (energy <= 0) return;
    if (memory.remoteCargo?.origin === pickup.origin)
        memory.remoteCargo.energy = Math.min(carried, memory.remoteCargo.energy + energy);
    else memory.remoteCargo = { origin: pickup.origin, energy };
}

export function recordRemoteDelivery(memory, window, amount, warehouse) {
    const cargo = memory.remoteCargo;
    const n = Math.min(amount, cargo?.energy || 0);
    if (n <= 0) return 0;
    const row = externalWindow(window, cargo.origin);
    row[warehouse ? 'warehouse' : 'localUse'] += n;
    cargo.energy -= n;
    if (!cargo.energy) delete memory.remoteCargo;
    return n;
}

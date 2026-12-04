import { canServe } from './population.js';

// Scout, claim, and post-claim assistance have different lifetimes.
export function portalRules(policy, shard, room) {
    const matches =
        (!policy.portalShard || policy.portalShard === shard) &&
        (!policy.portalRoom || policy.portalRoom === room);
    return {
        scout: matches && policy.portalMode !== 'off',
        claim: !!room && matches && policy.portalMode === 'named' && policy.expansionSlots > 0,
        slots: policy.expansionSlots
    };
}

export function expansionPriority(policy, kind, normal) {
    return policy.expansionFocus === kind ? 55 : normal;
}

export function establishingRooms(state, owned) {
    const previous = new Set(state.establishingRooms || []);
    // On upgrade, recover a live sponsorship even if its first spawn was just completed.
    if (!state.establishingRooms) {
        for (const op of Object.values(state.operations || {}))
            if (op.kind === 'colony' && op.status === 'active') previous.add(op.target);
        if (state.portal?.inbound?.claimed) previous.add(state.portal.inbound.target);
    }
    const rooms = [];
    for (const name of owned) {
        const room = Game.rooms[name];
        if (!room) continue;
        if (room.find(FIND_MY_SPAWNS).some((s) => !s.isActive || s.isActive())) {
            if (!previous.has(name)) continue;
            const local = room
                .find(FIND_MY_CREEPS)
                .filter((c) => !c.spawning && c.memory.colony?.home === name && !c.memory.colony.operation);
            if (
                ['miner', 'hauler'].every((role) =>
                    local.some((c) => c.memory.colony.role === role && canServe(c, role))
                )
            )
                continue;
        }
        rooms.push(name);
    }
    return (state.establishingRooms = rooms.sort());
}

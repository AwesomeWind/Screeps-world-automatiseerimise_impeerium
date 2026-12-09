import { cleanupHold } from './lifecycle-policy.js';

const tile = (pos) => pos.x * 50 + pos.y;
const minimumIdleTicks = 1000;

export function roadMode(policy) {
    return policy.roadRemoval ?? (policy.retireRoads ? 'decay' : 'observe');
}

// A request is not a receipt. Check the original object and tile on a later planning tick.
function settle(state, roads) {
    const last = state.last;
    if (last?.outcome !== 'pending' || last.tick >= Game.time) return;
    const current = roads.get(last.tile);
    if (!current) {
        last.outcome = 'removed';
        state.removed++;
    } else {
        last.outcome = current.id === last.id ? 'unconfirmed' : 'replaced';
    }
    last.checked = Game.time;
}

export function manageRoadRemoval(ctx, report) {
    const { memory, room, policy } = ctx;
    const net = memory.network;
    const audit = memory.roadAudit;
    const mode = roadMode(policy);
    const evaluate = mode === 'observe' || mode === 'remove' || mode === 'auto';
    const state = (memory.roadRemoval ||= { removed: 0 });
    const status = (report.network.removal = { mode, removed: state.removed, last: state.last });
    if (!evaluate && state.last?.outcome !== 'pending') return;
    const roads = new Map(
        ctx.structures.filter((o) => o.structureType === STRUCTURE_ROAD).map((o) => [tile(o.pos), o])
    );
    settle(state, roads);
    status.removed = state.removed;
    if (!evaluate) return;
    const hold = cleanupHold(ctx, mode === 'auto');
    if (hold) {
        status.hold = hold;
        return;
    }
    if (
        ctx.construction.young ||
        audit.lastTick !== Game.time ||
        state.last?.outcome === 'unconfirmed' ||
        state.last?.outcome === 'pending'
    )
        return;
    if (state.last && Game.time - state.last.tick < CREEP_LIFE_TIME) return;
    if (ctx.sites.length || report.placed || net.tiles.length) {
        status.hold = 'unfinished_construction';
        return;
    }
    const income = memory.energyFlow?.lastWindow;
    if (
        state.last?.outcome === 'removed' &&
        state.last.stockIn > 0 &&
        (!income || income.start < state.last.tick || income.stockIn < state.last.stockIn * 0.8)
    ) {
        status.hold = 'check_income';
        return;
    }
    if (typeof FIND_POWER_CREEPS !== 'undefined' && room.find(FIND_POWER_CREEPS).length) return;
    // traceRoads retains an entire shortest path for every served hub/endpoint pair.
    // Subtracting a tile outside that union cannot lengthen any of these paths.
    if (!net.protectedTiles.length || !net.protectedTiles.every((n) => roads.has(n))) return;
    const candidates = net.bypass.filter((n) => {
        const road = roads.get(n);
        if (!road) return false;
        const { x, y } = road.pos;
        const terrain = room.getTerrain().get(x, y);
        // A swamp crossing is expensive to replace. Leave it to the separate decay policy.
        const idle = Game.time - Math.max(audit.since, audit.lastUse[n]);
        return (
            x > 2 &&
            x < 47 &&
            y > 2 &&
            y < 47 &&
            !(terrain & (TERRAIN_MASK_WALL | TERRAIN_MASK_SWAMP)) &&
            idle >= minimumIdleTicks &&
            !net.protectedTiles.includes(n) &&
            !memory.layout.cells.some((c) => tile(c) === n)
        );
    });
    candidates.sort((a, b) => audit.lastUse[a] - audit.lastUse[b] || a - b);
    status.eligible = candidates.length;
    const candidate = (status.candidate = candidates[0]);
    if (candidate == null || mode === 'observe') return;
    const road = roads.get(candidate);
    const code = road.destroy();
    status.last = state.last = {
        tick: Game.time,
        tile: candidate,
        id: road.id,
        code,
        stockIn: income?.stockIn,
        outcome: code === OK ? 'pending' : 'rejected'
    };
}

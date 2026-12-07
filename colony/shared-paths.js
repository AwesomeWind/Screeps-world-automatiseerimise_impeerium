import { moveLocal } from './logistics.js';

const roomPaths = new Map();
const cell = (p) => p.x * 50 + p.y;
const directions = [
    [8, 7, 6],
    [1, 0, 5],
    [2, 3, 4]
];

function lookup(ctx, origin, target, job, range) {
    const name = ctx.room.name;
    const version = ctx.memory.network?.tick;
    let cache = roomPaths.get(name);
    if (!cache || cache.version !== version || Game.time < cache.tick || Game.time - cache.tick > 150) {
        cache = { version, tick: Game.time, paths: new Map() };
        roomPaths.delete(name);
        roomPaths.set(name, cache);
        if (roomPaths.size > 20) roomPaths.delete(roomPaths.keys().next().value);
    }
    const key = target.id + '/' + range + '/' + (job.phase || job.type);
    let table = cache.paths.get(key);
    let direction = table?.get(cell(origin));
    if (direction) {
        ctx.tasks.state.stats.pathHits++;
        return direction;
    }
    if (ctx.tasks.pathBuilt) return;
    ctx.tasks.pathBuilt = true;
    const path = origin.findPathTo(target.pos, { range, maxRooms: 1, ignoreCreeps: true });
    ctx.tasks.state.stats.pathSearches++;
    const end = path.at(-1);
    if (!end || Math.max(Math.abs(end.x - target.pos.x), Math.abs(end.y - target.pos.y)) > range) return;
    table ||= new Map();
    if (!cache.paths.has(key)) {
        cache.paths.set(key, table);
        if (cache.paths.size > 24) cache.paths.delete(cache.paths.keys().next().value);
    }
    let p = origin;
    for (const next of path) {
        const dx = next.x - p.x,
            dy = next.y - p.y;
        if (Math.abs(dx) > 1 || Math.abs(dy) > 1 || (!dx && !dy)) break;
        table.set(cell(p), directions[dx + 1][dy + 1]);
        p = next;
    }
    return table.get(cell(origin));
}

export function followShipment(ctx, creep, target, job, range = 1) {
    if (creep.fatigue > 0) return ERR_TIRED;
    if (
        !creep.move ||
        !creep.pos.findPathTo ||
        ctx.construction.alert ||
        ctx.memory.roadAudit?.retiring?.length ||
        target.pos.roomName !== creep.room.name ||
        job.diverted
    )
        return moveLocal(creep, target, range);
    const tile = cell(creep.pos);
    if (job.step?.tick === Game.time - 1 && job.step.tile === tile) {
        job.detourUntil = Game.time + 4;
        ctx.tasks.state.stats.detours++;
    }
    if (job.detourUntil >= Game.time) return moveLocal(creep, target, range);
    const direction = lookup(ctx, creep.pos, target, job, range);
    if (!direction) return moveLocal(creep, target, range);
    const code = creep.move(direction);
    if (code === OK) job.step = { tick: Game.time, tile };
    return code;
}

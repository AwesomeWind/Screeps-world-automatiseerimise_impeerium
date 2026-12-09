const key = (p) => p.x * 50 + p.y;
const point = (k) => ({ x: Math.floor(k / 50), y: k % 50 });
const distance = (a, b) => Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y));
const adjacent = (k) =>
    [k - 51, k - 50, k - 49, k - 1, k + 1, k + 49, k + 50, k + 51].filter(
        (n) => n >= 0 && n < 2500 && Math.abs((n % 50) - (k % 50)) <= 1
    );

// Protect one shortest paved route from every hub to each reachable service point.
// Ties favor blueprint tiles, so whole parallel strips can be evaluated together.
function traceRoads(hub, paved, blueprint, terminals, protectedTiles) {
    const start = key(hub);
    if (!paved.size) return [start];
    const parent = new Map([[start, null]]);
    const queue = [start];
    const order = new Map([[start, 0]]);
    for (const k of queue) {
        const next = adjacent(k).filter((n) => paved.has(n) && !parent.has(n));
        next.sort((a, b) => Number(blueprint.has(b)) - Number(blueprint.has(a)));
        for (const n of next) {
            parent.set(n, k);
            order.set(n, queue.length);
            queue.push(n);
        }
    }
    for (const obj of terminals) {
        const reach = obj.structureType === STRUCTURE_CONTROLLER ? 3 : 1;
        let k;
        for (let x = Math.max(0, obj.pos.x - reach); x <= Math.min(49, obj.pos.x + reach); x++) {
            for (let y = Math.max(0, obj.pos.y - reach); y <= Math.min(49, obj.pos.y + reach); y++) {
                const n = x * 50 + y;
                if (order.has(n) && (k == null || order.get(n) < order.get(k))) k = n;
            }
        }
        while (k != null && k !== start) {
            protectedTiles.add(k);
            k = parent.get(k);
        }
    }
    return queue;
}

// Connect actual service points to the existing paved component first. Future building pads stay reserved.
export function roadNetwork(ctx, origin) {
    const { room, memory, structures } = ctx;
    const hub = ctx.stock.includes(room.storage) ? room.storage.pos : origin;
    if (!hub) return { tiles: [], bypass: [], services: [], shared: [], tick: Game.time };
    const terrain = room.getTerrain();
    const blocked = new Set([room.controller, ...ctx.sources, ...ctx.minerals].map((o) => key(o.pos)));
    const paved = new Set(),
        blueprint = new Set();
    for (const obj of [...structures, ...ctx.sites]) {
        const type = obj.structureType;
        if (type === 'road') {
            if (obj.progressTotal == null) paved.add(key(obj.pos));
        } else if (type !== 'container' && !(type === 'rampart' && (obj.my || obj.isPublic)))
            blocked.add(key(obj.pos));
    }
    for (const c of memory.layout.cells) {
        if (c.type === 'road') blueprint.add(key(c));
        else if (!['container', 'rampart'].includes(c.type) && !paved.has(key(c))) blocked.add(key(c));
    }
    for (const k of blocked) paved.delete(k);
    const terminals = [
        ...ctx.sources,
        ...ctx.minerals,
        room.controller,
        ...ctx.owned.filter((s) => !['road', 'rampart'].includes(s.structureType)),
        ...ctx.bins
    ];
    const protectedTiles = new Set();
    const queue = traceRoads(hub, paved, blueprint, terminals, protectedTiles);
    for (const spawn of ctx.spawns)
        if (key(spawn.pos) !== key(hub)) traceRoads(spawn.pos, paved, blueprint, terminals, protectedTiles);
    const tiles = new Set(),
        services = [],
        demand = new Map();
    const targets = ctx.sources.map((src) => ({
        kind: 'source',
        obj: ctx.bins.find((b) => b.pos.getRangeTo(src) <= 1) || src,
        src
    }));
    targets.push({ kind: 'controller', obj: room.controller });
    if (ctx.byType('extractor').length) {
        const station = ctx.mineralStation;
        for (const mineral of ctx.minerals) {
            const assigned = station?.mineral === mineral;
            if (assigned && !station.pos) continue;
            const stand = assigned && station.pos;
            const obj = stand ? { id: mineral.id, pos: new RoomPosition(stand.x, stand.y, room.name) } : mineral;
            targets.push({ kind: 'mineral', obj });
        }
    }
    for (const obj of ctx.owned)
        if (['spawn', 'tower', 'terminal', 'factory', 'lab'].includes(obj.structureType))
            targets.push({ kind: obj.structureType, obj });
    let starter,
        peakDemand = 0;
    for (const { kind, obj, src } of targets) {
        const reach = kind === 'controller' ? 3 : 1;
        const served =
            distance(hub, obj.pos) <= reach || queue.some((k) => distance(point(k), obj.pos) <= reach);
        if (served || (src && ctx.links?.proven(src))) {
            services.push({ kind, id: obj.id, state: served ? 'connected' : 'link' });
            continue;
        }
        const path = hub.findPathTo(obj.pos, {
            range: reach,
            ignoreCreeps: true,
            maxRooms: 1,
            plainCost: 4,
            swampCost: 12,
            costCallback: (name, costs) => {
                for (const k of blueprint) {
                    const p = point(k);
                    costs.set(p.x, p.y, terrain.get(p.x, p.y) & TERRAIN_MASK_SWAMP ? 8 : 3);
                }
                for (const k of tiles) costs.set(Math.floor(k / 50), k % 50, 1);
                for (const k of paved) costs.set(Math.floor(k / 50), k % 50, 1);
                for (const k of blocked) costs.set(Math.floor(k / 50), k % 50, 255);
                return costs;
            }
        });
        if (
            !path.length ||
            distance(path[path.length - 1], obj.pos) > reach ||
            path.some(
                (p) =>
                    blocked.has(key(p)) ||
                    p.x < 1 ||
                    p.y < 1 ||
                    p.x > 48 ||
                    p.y > 48 ||
                    (!paved.has(key(p)) && terrain.get(p.x, p.y) & TERRAIN_MASK_WALL)
            )
        ) {
            services.push({ kind, id: obj.id, state: 'unreachable' });
            continue;
        }
        const missing = [];
        for (const p of path) {
            if (distance(p, obj.pos) < reach) continue;
            if (paved.has(key(p))) {
                protectedTiles.add(key(p));
                continue;
            }
            const k = key(p);
            tiles.add(k);
            missing.push(k);
            demand.set(k, (demand.get(k) || 0) + 1);
        }
        const service = { kind, id: obj.id, state: 'planned', missing };
        services.push(service);
        if (src) {
            const wet = missing.filter((k) => terrain.get(Math.floor(k / 50), k % 50) & TERRAIN_MASK_SWAMP);
            if (wet.length) {
                // First invest at the hub end of the most exposed source corridor.
                const delay = wet.length * (src.energyCapacity || 3000);
                if (delay > peakDemand) {
                    peakDemand = delay;
                    starter = wet[0];
                }
                service.source = src.id;
                service.steps = path.length;
                service.swamps = wet.length;
            }
        }
    }
    const connected = new Set(queue);
    const bypass = [];
    for (const k of paved) {
        if (blueprint.has(k) || protectedTiles.has(k)) continue;
        if (connected.has(k) || adjacent(k).some((n) => protectedTiles.has(n))) bypass.push(k);
    }
    return {
        tiles: [...tiles],
        services,
        starter,
        shared: [...demand].filter(([, count]) => count > 1).map(([k]) => k),
        bypass,
        protectedTiles: [...protectedTiles],
        tick: Game.time
    };
}

// Keep the safety observation independent of optional CPU scheduling for construction.
export function observeRoadUse(ctx) {
    const audit = ctx.memory.roadAudit;
    if (audit) {
        if (audit.lastTick !== Game.time - 1) {
            audit.since = Game.time;
            audit.retiring = [];
        }
        audit.lastTick = Game.time;
        if (Game.time - (audit.windowStart || 0) >= 300) {
            audit.windowStart = Game.time;
            audit.jams = 0;
        }
        for (const c of ctx.room.find(FIND_MY_CREEPS)) {
            const k = key(c.pos);
            if (audit.lastUse[k] != null) audit.lastUse[k] = Game.time;
        }
    }
}

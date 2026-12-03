const tile = (x, y) => x * 50 + y;
const distance = (a, b) => Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y));

const padTypes = new Set(['spawn', 'extension', 'tower', 'storage', 'terminal', 'factory']);

function indexOccupants(ctx) {
    const occupied = new Map();
    for (const obj of [...ctx.structures, ...ctx.sites]) {
        const key = tile(obj.pos.x, obj.pos.y);
        if (!occupied.has(key)) occupied.set(key, []);
        occupied.get(key).push(obj.structureType);
    }
    return occupied;
}

function fits(type, occupants) {
    if (!occupants || occupants.includes(type)) return true;
    if (type === 'rampart') return !occupants.includes('constructedWall');
    return occupants.every(
        (other) =>
            other === 'rampart' ||
            (type === 'road' && other === 'container') ||
            (type === 'container' && other === 'road')
    );
}

function byDistance(center) {
    return (a, b) => distance(a, center) - distance(b, center) || a.y - b.y || a.x - b.x;
}

function buildPad(p, center, natural) {
    return ((p.x + p.y - center.x - center.y) & 1) === 0 && natural.every((o) => distance(o.pos, p) > 1);
}

// Reuse the saved plan. Relocate only blocked general-purpose pads and their protective ramparts.
function repairPads(ctx, cells, occupied) {
    const blocked = cells.filter((c) => padTypes.has(c.type) && !fits(c.type, occupied.get(tile(c.x, c.y))));
    if (!blocked.length) return;
    const center = ctx.spawns[0]?.pos || cells.find((c) => c.type === 'spawn') || ctx.room.controller.pos;
    const terrain = ctx.room.getTerrain();
    const natural = [ctx.room.controller, ...ctx.sources, ...ctx.minerals];
    const reserved = new Set(cells.map((c) => tile(c.x, c.y)));
    const pads = [];
    for (let x = 3; x < 47; x++)
        for (let y = 3; y < 47; y++) {
            if (
                !reserved.has(tile(x, y)) &&
                !(terrain.get(x, y) & TERRAIN_MASK_WALL) &&
                buildPad({ x, y }, center, natural)
            )
                pads.push({ x, y });
        }
    pads.sort(byDistance(center));
    for (const c of blocked) {
        const dest = pads.find(
            (p) => !reserved.has(tile(p.x, p.y)) && fits(c.type, occupied.get(tile(p.x, p.y)))
        );
        if (!dest) continue;
        const cover = cells.find((p) => p.type === 'rampart' && p.x === c.x && p.y === c.y);
        if (cover) Object.assign(cover, dest);
        Object.assign(c, dest);
        reserved.add(tile(dest.x, dest.y));
    }
}

function design(ctx, occupied) {
    const { room, sources, minerals } = ctx;
    const terrain = room.getTerrain();
    const cells = [],
        used = new Map(),
        blocked = new Set();
    const natural = [room.controller, ...sources, ...minerals];
    for (const obj of natural) blocked.add(tile(obj.pos.x, obj.pos.y));
    const legal = (x, y) =>
        x >= 2 &&
        y >= 2 &&
        x <= 47 &&
        y <= 47 &&
        !(terrain.get(x, y) & TERRAIN_MASK_WALL) &&
        !blocked.has(tile(x, y));
    function place(type, x, y) {
        const key = tile(x, y);
        if (!legal(x, y) || used.has(key) || !fits(type, occupied.get(key))) return false;
        used.set(key, type);
        cells.push({ type, x, y });
        return true;
    }
    const existing = ctx.spawns[0] || ctx.sites.find((s) => s.structureType === 'spawn');
    const candidates = [];
    for (let x = 3; x < 47; x++)
        for (let y = 3; y < 47; y++) {
            if (legal(x, y)) candidates.push({ x, y });
        }
    const center =
        existing?.pos ||
        candidates
            .filter((p) => !occupied.has(tile(p.x, p.y)) && distance(p, room.controller.pos) > 2)
            .sort(
                (a, b) =>
                    distance(a, room.controller.pos) +
                    distance(a, { x: 25, y: 25 }) -
                    distance(b, room.controller.pos) -
                    distance(b, { x: 25, y: 25 })
            )[0];
    if (!center) return { cells };
    place('spawn', center.x, center.y);
    candidates.sort(byDistance(center));
    const near = (obj) => candidates.filter((p) => distance(p, obj.pos) === 1);
    for (const s of [...sources, ...minerals]) {
        for (const p of near(s)) if (place('container', p.x, p.y)) break;
    }
    for (const m of minerals) cells.push({ type: 'extractor', x: m.pos.x, y: m.pos.y });
    for (const obj of [...sources, room.controller, ...minerals]) {
        const path = new RoomPosition(center.x, center.y, room.name).findPathTo(obj.pos, {
            range: 1,
            ignoreCreeps: true,
            maxRooms: 1,
            costCallback: (name, costs) => {
                for (const c of cells)
                    costs.set(c.x, c.y, c.type === 'road' ? 1 : c.type === 'container' ? 2 : 255);
                return costs;
            }
        });
        for (const step of path) place('road', step.x, step.y);
    }
    // Two input labs in the middle can reach every output of this 4 x 3 cluster.
    const labOffsets = [
        [1, 1],
        [2, 1],
        [0, 0],
        [1, 0],
        [2, 0],
        [3, 0],
        [0, 2],
        [1, 2],
        [2, 2],
        [3, 2]
    ];
    for (const p of candidates) {
        const slots = labOffsets.map(([dx, dy]) => ({ x: p.x + dx, y: p.y + dy }));
        if (
            !slots.every(
                (q) =>
                    legal(q.x, q.y) && !used.has(tile(q.x, q.y)) && fits('lab', occupied.get(tile(q.x, q.y)))
            )
        )
            continue;
        for (const q of slots) place('lab', q.x, q.y);
        break;
    }
    // Alternate building pads and diagonal travel lanes; keep an open approach to work positions.
    const pads = candidates.filter((p) => buildPad(p, center, natural));
    for (const [type, count] of [
        ['tower', 1],
        ['extension', 5],
        ['storage', 1],
        ['terminal', 1],
        ['factory', 1],
        ['spawn', 2],
        ['tower', 5],
        ['extension', 55]
    ]) {
        let left = count;
        for (const p of pads) if (place(type, p.x, p.y) && --left === 0) break;
    }
    for (const c of cells.filter((c) => ['storage', 'spawn', 'tower', 'terminal'].includes(c.type)))
        cells.push({ ...c, type: 'rampart' });
    return { cells };
}

const priority = [
    'spawn',
    'extension',
    'tower',
    'container',
    'storage',
    'terminal',
    'extractor',
    'lab',
    'factory',
    'rampart',
    'road'
];

function recordTraffic(ctx) {
    const traffic = (ctx.memory.traffic ||= {});
    for (const creep of ctx.members) {
        if (creep.room.name !== ctx.room.name || !creep.store.getUsedCapacity()) continue;
        const { x, y } = creep.pos;
        if (x < 2 || y < 2 || x > 47 || y > 47) continue;
        const key = tile(x, y),
            mem = creep.memory.colony;
        if (mem.lastTile === key && mem.lastRoom === ctx.room.name) continue;
        mem.lastTile = key;
        mem.lastRoom = ctx.room.name;
        const entry = (traffic[key] ||= { visits: 0 });
        entry.visits = Math.min(entry.visits + 1, 100);
        entry.last = Game.time;
    }
    return traffic;
}
export function planCity(ctx) {
    const { memory, room, policy } = ctx;
    const traffic = recordTraffic(ctx);
    if (memory.layout && memory.planning && Game.time - memory.planning.tick < 25) {
        ctx.summary.planning = memory.planning;
        return;
    }
    const occupied = indexOccupants(ctx);
    if (!memory.layout) memory.layout = design(ctx, occupied);
    else repairPads(ctx, memory.layout.cells, occupied);
    const siteTiles = new Set(ctx.sites.map((s) => tile(s.pos.x, s.pos.y)));
    const counts = {};
    for (const obj of [...ctx.structures, ...ctx.sites]) {
        if (obj.my || ['container', 'road'].includes(obj.structureType))
            counts[obj.structureType] = (counts[obj.structureType] || 0) + 1;
    }
    const report = { tick: Game.time, placed: 0, conflicts: [], trafficRoads: 0 };
    const limit = Math.max(ctx.spawns.length ? 0 : 1, policy.buildSites);
    const roadPads = new Set(memory.layout.cells.map((c) => tile(c.x, c.y)));
    const extra = [];
    for (const [key, entry] of Object.entries(traffic)) {
        if (Game.time - entry.last > 300) {
            delete traffic[key];
            continue;
        }
        if (entry.visits >= 8 && !roadPads.has(Number(key)) && fits('road', occupied.get(Number(key)))) {
            extra.push({ type: 'road', x: Math.floor(key / 50), y: key % 50 });
        }
    }
    report.trafficRoads = extra.length;
    let cells = [...extra, ...memory.layout.cells].sort(
        (a, b) => priority.indexOf(a.type) - priority.indexOf(b.type)
    );
    const active = ctx.roads?.enabled && policy.buildSites > 0;
    const spareWorker =
        active &&
        ctx.summary.health === 'stable' &&
        ctx.residents('worker').filter((c) => c.room.name === room.name).length >= 2;
    let workerRoadPlaced = false;
    if (active) {
        const reserved = new Set(
            memory.layout.cells
                .filter((c) => !['road', 'container', 'rampart'].includes(c.type))
                .map((c) => tile(c.x, c.y))
        );
        const paved = new Set(
            ctx.structures.filter((s) => s.structureType === 'road').map((s) => tile(s.pos.x, s.pos.y))
        );
        const natural = [room.controller, ...ctx.sources, ...ctx.minerals];
        const canPlace = (p) =>
            p.x > 1 &&
            p.y > 1 &&
            p.x < 48 &&
            p.y < 48 &&
            !(room.getTerrain().get(p.x, p.y) & TERRAIN_MASK_WALL) &&
            !natural.some((o) => distance(o.pos, p) === 0) &&
            !reserved.has(tile(p.x, p.y)) &&
            fits('road', occupied.get(tile(p.x, p.y)));
        const segment = ctx.roads.pickSegment(canPlace, paved);
        const critical = cells.filter((c) => c.type === 'spawn' || c.type === 'tower');
        cells = [
            ...critical,
            ...segment,
            ...cells.filter((c) => !['road', 'spawn', 'tower'].includes(c.type))
        ];
        workerRoadPlaced = ctx.sites.some(
            (s) => s.structureType === 'road' && segment.some((c) => c.x === s.pos.x && c.y === s.pos.y)
        );
    }
    for (const c of cells) {
        if (
            active &&
            c.type === 'road' &&
            (!spareWorker ||
                workerRoadPlaced ||
                (ctx.roads.state.allowance || 0) <
                    (room.getTerrain().get(c.x, c.y) & TERRAIN_MASK_SWAMP ? 1500 : 300) ||
                ctx.room.controller.ticksToDowngrade < 3000 ||
                ctx.hostiles.length)
        )
            continue;
        const allowed = CONTROLLER_STRUCTURES[c.type]?.[room.controller.level] || 0;
        if ((counts[c.type] || 0) >= allowed) continue;
        const key = tile(c.x, c.y);
        const occupants = occupied.get(key);
        if (occupants?.includes(c.type)) continue;
        if (!fits(c.type, occupants)) {
            if (report.conflicts.length < 12) report.conflicts.push(c);
            continue;
        }
        if (report.placed + ctx.sites.length >= limit || siteTiles.has(key)) continue;
        const code = room.createConstructionSite(c.x, c.y, c.type);
        if (code === OK) {
            if (active && c.type === 'road') workerRoadPlaced = true;
            siteTiles.add(key);
            counts[c.type] = (counts[c.type] || 0) + 1;
            report.placed++;
        } else if (code === -8) break;
    }
    ctx.summary.planning = memory.planning = report;
}

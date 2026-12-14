const index = (x, y) => y * 50 + x;
const tile = (x, y) => x * 50 + y; // Occupancy keys used by the city planner.
const limits = { spawn: 3, extension: 60, tower: 6, storage: 1, terminal: 1, factory: 1, lab: 10 };
const full = [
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
const square = [
    [0, 0],
    [0, 1],
    [1, 0],
    [1, 1]
];
const shapes = [
    full,
    full.map(([x, y]) => [2 - y, x]),
    [
        [0, 0],
        [1, 0],
        [2, 0]
    ],
    [
        [0, 0],
        [0, 1],
        [0, 2]
    ],
    ...square.map((corner) => square.filter((cell) => cell !== corner))
];
const near = (a, b) => Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y));
const passable = (t) => ['road', 'container', 'rampart', 'extractor'].includes(t);

// Distances start at the walkable exits of the primary (built or planned) spawn.
// Treat every planned blocking building as completed; temporary creep traffic is excluded.
function obstacles(ctx, cells, tunnels) {
    const terrain = ctx.room.getTerrain(),
        raw = terrain.getRawBuffer?.();
    const dist = new Int16Array(2500).fill(-1);
    for (let y = 0; y < 50; y++)
        for (let x = 0; x < 50; x++) {
            const t = raw ? raw[index(x, y)] : terrain.get(x, y);
            const i = index(x, y);
            if (x === 0 || x === 49 || y === 0 || y === 49 || ((t & TERRAIN_MASK_WALL) && !tunnels?.has(i)))
                dist[i] = -2;
        }
    for (const c of cells) if (!passable(c.type)) dist[index(c.x, c.y)] = -2;
    for (const o of [...ctx.structures, ...ctx.sites]) {
        if (!passable(o.structureType) || (o.structureType === 'rampart' && !o.my && !o.isPublic))
            dist[index(o.pos.x, o.pos.y)] = -2;
    }
    for (const o of [ctx.room.controller, ...ctx.sources, ...ctx.minerals])
        dist[index(o.pos.x, o.pos.y)] = -2;
    return dist;
}
function access(grid, origin, extra = []) {
    const dist = grid.slice();
    for (const p of extra) dist[index(p.x, p.y)] = -2;
    const queue = new Int16Array(2500);
    let head = 0,
        tail = 0;
    const expand = (x, y, steps) => {
        for (let j = Math.max(0, y - 1); j <= Math.min(49, y + 1); j++)
            for (let i = Math.max(0, x - 1); i <= Math.min(49, x + 1); i++) {
                const k = index(i, j);
                if (dist[k] === -1) {
                    queue[tail++] = k;
                    dist[k] = steps;
                }
            }
    };
    for (const start of Array.isArray(origin) ? origin : [origin]) {
        if (start) expand(start.x, start.y, 0);
    }
    while (head < tail) {
        const k = queue[head++];
        expand(k % 50, Math.floor(k / 50), dist[k] + 1);
    }
    return dist;
}
// Check all service positions against the same projected set of new links.
export function linkAccessCheck(ctx, cells, services = []) {
    const grid = obstacles(ctx, cells),
        origin = ctx.spawns[0]?.pos || cells.find((c) => c.type === 'spawn');
    const base = access(grid, origin);
    const protectedServices = services.filter(({ pos, range }) => stepsTo(base, pos, range) !== null);
    const reachable = (groups, dist) =>
        groups.every((options) => options.some((p) => dist[index(p.x, p.y)] >= 0));
    return (groups, extra, stands) => {
        if (!reachable(groups, base)) return false;
        const projected = access(grid, origin, extra);
        if (!reachable(groups, projected)) return false;
        if (protectedServices.some(({ pos, range }) => stepsTo(projected, pos, range) === null)) return false;
        if (stands) stands.push(...groups.map(options => options.filter(p => projected[index(p.x, p.y)] >= 0)));
        return true;
    };
}
function stepsTo(dist, p, range) {
    let steps = Infinity;
    for (let y = Math.max(0, p.y - range); y <= Math.min(49, p.y + range); y++)
        for (let x = Math.max(0, p.x - range); x <= Math.min(49, p.x + range); x++) {
            const d = dist[index(x, y)];
            if (d >= 0) steps = Math.min(steps, d);
        }
    return Number.isFinite(steps) ? steps : null;
}

export function rampartBuildAccess(ctx, cells, tunnels) {
    const origins = ctx.spawns?.map((s) => s.pos);
    const dist = access(obstacles(ctx, cells, tunnels), origins?.length ? origins : cells.find((c) => c.type === 'spawn'));
    return (i) => stepsTo(dist, { x: i % 50, y: Math.floor(i / 50) }, 3) !== null;
}
// The miner occupies the stand permanently. Score the route to a neighboring
// loading tile using road, plain and swamp movement costs.
function freightCost(reached, weights, depot, stand) {
    const source = index(depot.x, depot.y);
    const best = new Int32Array(2500).fill(-1);
    const pending = [[source]];
    best[source] = 0;
    for (let cost = 0; cost < pending.length; cost++) {
        for (const i of pending[cost] || []) {
            if (best[i] !== cost) continue;
            const x = i % 50, y = Math.floor(i / 50);
            if (i !== source && Math.max(Math.abs(stand.x - x), Math.abs(stand.y - y)) === 1) return cost;
            for (let yy = Math.max(1, y - 1); yy <= Math.min(48, y + 1); yy++) {
                for (let xx = Math.max(1, x - 1); xx <= Math.min(48, x + 1); xx++) {
                    const next = index(xx, yy);
                    if (reached[next] < 0) continue;
                    const nextCost = cost + weights[next];
                    if (best[next] >= 0 && best[next] <= nextCost) continue;
                    best[next] = nextCost;
                    (pending[nextCost] ||= []).push(next);
                }
            }
        }
    }
    return Infinity;
}

export function chooseMineralStand(ctx, cells, mineral, previous, origin) {
    if (!origin) return null;
    const pos = mineral.pos;
    const terrain = ctx.room.getTerrain();
    const at = (o) => index(o.pos.x, o.pos.y);
    const paved = new Set(ctx.structures.filter((o) => o.structureType === 'road').map(at));
    const grid = obstacles(ctx, cells, paved);
    const home = access(grid, origin);
    const depots = ctx.stock.length ? ctx.stock.map((s) => s.pos) :
        [cells.find((c) => c.type === 'storage') || cells.find((c) => c.type === 'terminal') || origin];
    const critical = [{ pos: ctx.room.controller.pos, range: 3 },
        ...ctx.sources.map((s) => ({ pos: s.pos, range: 1 })),
        ...depots.map((p) => ({ pos: p, range: 1 }))
    ].filter((target) => stepsTo(home, target.pos, target.range) !== null);
    const built = new Set(ctx.bins.map(at));
    const building = new Set(ctx.sites.filter((s) => s.structureType === 'container').map(at));
    const unsuitable = new Set([
        ...ctx.structures.filter((o) => (o.structureType === 'container' && !built.has(at(o))) ||
            (o.structureType === 'rampart' && !o.my)).map(at),
        ...(ctx.memory.lifecycle?.excluded || []).filter((p) => p.type === 'container').map((p) => index(p.x, p.y))
    ]);
    function evaluate(stand) {
        const { x, y } = stand;
        if (!Number.isInteger(x) || !Number.isInteger(y) || x <= 0 || y <= 0 || x >= 49 || y >= 49 ||
            near(stand, pos) !== 1 || home[index(x, y)] < 0 || unsuitable.has(index(x, y)) ||
            (terrain.get(x, y) & TERRAIN_MASK_WALL) || ctx.sources.some((s) => near(stand, s.pos) <= 1)) return null;
        const reached = access(grid, origin, [stand]);
        if (stepsTo(reached, stand, 1) === null ||
            critical.some((target) => stepsTo(reached, target.pos, target.range) === null)) return null;
        const depot = depots.find((p) => stepsTo(reached, p, 1) !== null);
        return depot && { reached, depot };
    }

    if (previous && evaluate(previous)) return previous;
    const weights = new Uint8Array(2500);
    const raw = terrain.getRawBuffer?.();
    for (let i = 0; i < weights.length; i++) {
        if (grid[i] === -2) continue;
        const ground = raw ? raw[i] : terrain.get(i % 50, Math.floor(i / 50));
        weights[i] = paved.has(i) ? 1 : (ground & TERRAIN_MASK_SWAMP) ? 10 : 2;
    }

    let best, bestReuse = -1, bestCost = Infinity;
    for (let y = pos.y - 1; y <= pos.y + 1; y++) {
        for (let x = pos.x - 1; x <= pos.x + 1; x++) {
            const stand = { x, y };
            const i = index(x, y);
            const reuse = built.has(i) ? 2 : building.has(i) ? 1 : 0;
            if (reuse < bestReuse) continue;
            const eligible = evaluate(stand);
            if (!eligible) continue;
            const cost = freightCost(eligible.reached, weights, eligible.depot, stand);
            if (!Number.isFinite(cost) || (reuse === bestReuse && cost >= bestCost)) continue;
            best = stand;
            bestReuse = reuse;
            bestCost = cost;
        }
    }
    return best || null;
}

function locations(ctx, cells, type) {
    const coords = new Map();
    for (const c of cells) if (c.type === type) coords.set(index(c.x, c.y), c);
    for (const o of [...ctx.structures, ...ctx.sites])
        if (o.structureType === type && (o.my || type === 'container'))
            coords.set(index(o.pos.x, o.pos.y), o.pos);
    return [...coords.values()];
}

function serviceLanes(dist, slots) {
    const reserved = new Set();
    for (const s of slots) {
        let p = s,
            steps = stepsTo(dist, s, 1);
        if (steps === null) return null;
        while (steps >= 0) {
            let next;
            for (let y = p.y - 1; y <= p.y + 1 && !next; y++)
                for (let x = p.x - 1; x <= p.x + 1; x++)
                    if (x >= 0 && x < 50 && y >= 0 && y < 50 && dist[index(x, y)] === steps) {
                        next = { x, y };
                        break;
                    }
            reserved.add(tile(next.x, next.y));
            p = next;
            steps--;
        }
    }
    return [...reserved];
}
function reactionOutputs(labs) {
    let outputs = 0;
    for (let i = 0; i < labs.length; i++)
        for (let j = i + 1; j < labs.length; j++) {
            const count = labs.filter(p => p !== labs[i] && p !== labs[j] && near(p, labs[i]) <= 2 && near(p, labs[j]) <= 2).length;
            outputs = Math.max(outputs, count);
        }
    return outputs;
}

export function labPads(ctx, cells, center, candidates, occupied, workTiles = [], replacePad = false) {
    const fixed = locations(ctx, cells, 'lab');
    const terrain = ctx.room.getTerrain(),
        reserved = new Set([
            ...cells.filter((c) => c.type !== 'lab' && c.type !== 'rampart').map((c) => tile(c.x, c.y)),
            ...workTiles
        ]);
    const natural = new Set(
        [ctx.room.controller, ...ctx.sources, ...ctx.minerals].map((o) => tile(o.pos.x, o.pos.y))
    );
    const grid = obstacles(ctx, cells),
        dist = access(grid, center);
    if (fixed.length >= 10) return { slots: fixed, lanes: serviceLanes(dist, fixed) || [] };
    const allowed = (x, y) => {
        const k = tile(x, y);
        return (
            x >= 2 &&
            y >= 2 &&
            x <= 47 &&
            y <= 47 &&
            !reserved.has(k) &&
            !natural.has(k) &&
            !(terrain.get(x, y) & TERRAIN_MASK_WALL) &&
            (occupied.get(k) || []).every((t) => t === 'lab' || t === 'rampart')
        );
    };
    for (const offsets of shapes) {
        if (offsets.length <= fixed.length) continue;
        const origins = fixed.length
            ? offsets.map(([dx, dy]) => ({ x: fixed[0].x - dx, y: fixed[0].y - dy }))
            : candidates;
        for (const p of origins) {
            if (!offsets.every(([dx, dy]) => allowed(p.x + dx, p.y + dy))) continue;
            const slots = offsets.map(([dx, dy]) => ({ x: p.x + dx, y: p.y + dy }));
            if (!fixed.every((f) => slots.some((s) => s.x === f.x && s.y === f.y))) continue;
            const keys = new Set(slots.map((s) => index(s.x, s.y)));
            if (
                slots.every((s) => {
                    for (let y = s.y - 1; y <= s.y + 1; y++)
                        for (let x = s.x - 1; x <= s.x + 1; x++) {
                            const k = index(x, y);
                            if (!keys.has(k) && dist[k] >= 0) return true;
                        }
                    return false;
                })
            ) {
                const lanes = serviceLanes(access(grid, center, slots), slots);
                if (lanes) return { slots, lanes };
            }
        }
    }
    if (replacePad && fixed.length) {
        const reachable = fixed.filter(p => stepsTo(dist, p, 1) !== null);
        const additions = candidates.filter(p => allowed(p.x, p.y) && !fixed.some(q => near(p, q) === 0) &&
            reachable.some(q => near(p, q) <= 2) && stepsTo(dist, p, 1) !== null)
            .map(p => ({ p, outputs: reactionOutputs([...reachable, p]) }))
            .sort((a, b) => b.outputs - a.outputs);
        for (const { p } of additions) {
            const next = access(grid, center, [p]);
            const lanes = serviceLanes(next, [...reachable, p]);
            if (lanes) return { slots: [...fixed, p], lanes };
        }
    }
    return { slots: fixed, lanes: serviceLanes(dist, fixed) || [] };
}

// Check the completed layout and all existing service positions before clearing the old tile.
export function previewMove(ctx, obj, dest, openLab) {
    const origin = ctx.spawns.find((s) => s !== obj)?.pos || ctx.spawns[0]?.pos;
    const { cells, audit } = ctx.memory.layout;
    const type = obj.structureType;
    const next = cells.filter((c) => !(c.type === type && near(c, obj.pos) === 0));
    next.push({ type, ...dest });
    const future = { ...ctx, structures: ctx.structures.filter((o) => o !== obj) };
    const after = auditBlueprint(future, next, origin);
    if (openLab && !after.services.some((s) => s.type === 'lab' && near(s, openLab) === 0 && s.steps != null))
        return false;
    if (after.reactionOutputs < audit.reactionOutputs) return false;
    const grid = access(obstacles(future, next), origin);
    if (stepsTo(grid, dest, 1) == null) return false;
    const before = access(obstacles(ctx, cells), origin);
    const targets = [
        ...future.structures.filter(
            (o) => (o.my || o.structureType === 'container') && !['rampart', 'road'].includes(o.structureType)
        ),
        ...ctx.sources,
        ...ctx.minerals,
        ctx.room.controller
    ];
    return targets.every((o) => {
        const range = o === ctx.room.controller ? 3 : 1;
        return stepsTo(before, o.pos, range) == null || stepsTo(grid, o.pos, range) != null;
    });
}

export function auditBlueprint(ctx, cells, origin) {
    const dist = access(obstacles(ctx, cells), origin);
    const missing = {},
        services = [];
    for (const [type, required] of Object.entries(limits)) {
        const positions = locations(ctx, cells, type);
        if (positions.length < required) missing[type] = required - positions.length;
        if (['storage', 'terminal', 'lab'].includes(type))
            for (const p of positions) services.push({ type, x: p.x, y: p.y, steps: stepsTo(dist, p, 1) });
    }
    const ctrl = ctx.room.controller.pos;
    services.push({ type: 'controller', x: ctrl.x, y: ctrl.y, steps: stepsTo(dist, ctrl, 3) });
    const bins = locations(ctx, cells, 'container');
    for (const s of [...ctx.sources, ...ctx.minerals]) {
        const nearby = bins.filter((p) => near(s.pos, p) <= 1);
        if (!nearby.length) {
            missing.container = (missing.container || 0) + 1;
            services.push({
                type: 'container',
                source: s.id,
                x: s.pos.x,
                y: s.pos.y,
                missing: true,
                steps: null
            });
        }
        for (const p of nearby)
            services.push({ type: 'container', x: p.x, y: p.y, source: s.id, steps: stepsTo(dist, p, 1) });
    }
    const extractors = locations(ctx, cells, 'extractor');
    for (const m of ctx.minerals)
        if (!extractors.some((p) => near(m.pos, p) === 0)) missing.extractor = (missing.extractor || 0) + 1;
    const labs = services.filter((s) => s.type === 'lab' && s.steps !== null);
    return {
        tick: Game.time,
        origin: origin ? { x: origin.x, y: origin.y } : null,
        missing,
        services,
        reactionOutputs: reactionOutputs(labs)
    };
}

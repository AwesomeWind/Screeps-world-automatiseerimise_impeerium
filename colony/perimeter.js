import { neighbors, rampartObstacles } from './rampart-plan.js';
import { rampartBuildAccess } from './blueprint.js';
import { fortifyPerimeter } from './perimeter-tactics.js';
import { perimeterSettings } from './policy.js';

const size = 50;
const tileCount = size * size;
const depth = 4;
const infinite = 100000000;
const weight = tileCount + 1;
const index = (p) => p.y * size + p.x;
const edge = Array.from({ length: tileCount }, (_, i) => {
    const x = i % size;
    const y = Math.floor(i / size);
    return Math.min(x, y, size - 1 - x, size - 1 - y);
});

// Inside the candidate band, movement is uncuttable. Contract each such area to one node.
function interiorAreas(walkable, fixed, targets) {
    const area = new Uint16Array(tileCount);
    const protectedAreas = [false];
    const queue = new Uint16Array(tileCount);
    for (let i = 0; i < tileCount; i++) {
        if (edge[i] <= depth || !walkable[i] || fixed.has(i) || area[i]) continue;
        const label = protectedAreas.length;
        let protect = false;
        area[i] = label;
        queue[0] = i;
        let end = 1;
        for (let head = 0; head < end; head++) {
            const from = queue[head];
            protect ||= targets.has(from);
            neighbors(from, (j) => {
                if (edge[j] <= depth || !walkable[j] || fixed.has(j) || area[j]) return;
                area[j] = label;
                queue[end++] = j;
            });
        }
        protectedAreas.push(protect);
    }
    return { area, protectedAreas };
}

function minimumCut(walkable, fixed, targets, available, reusable) {
    const { area, protectedAreas } = interiorAreas(walkable, fixed, targets);
    const firstArea = tileCount * 2;
    const source = firstArea + protectedAreas.length;
    const sink = source + 1;
    const graph = Array.from({ length: sink + 1 }, () => []);
    function connect(from, to, capacity) {
        graph[from].push({ to, capacity, reverse: graph[to].length });
        graph[to].push({ to: from, capacity: 0, reverse: graph[from].length - 1 });
    }

    // Splitting each tile gives a cost for blocking the tile across all eight approaches.
    for (let i = 0; i < tileCount; i++) {
        if (!walkable[i] || fixed.has(i) || edge[i] > depth) continue;
        const inside = i * 2;
        const outside = inside + 1;
        const cost = available(i) ? weight + Number(!reusable.has(i)) : infinite;
        connect(inside, outside, cost);
        if (!edge[i]) connect(source, inside, infinite);
        const adjacentAreas = new Set();
        neighbors(i, (j) => {
            if (!walkable[j] || fixed.has(j)) return;
            if (area[j]) adjacentAreas.add(area[j]);
            else connect(outside, j * 2, infinite);
        });
        // Empty areas remain passable and may connect two sections of the perimeter.
        for (const label of adjacentAreas) {
            connect(outside, firstArea + label, infinite);
            connect(firstArea + label, inside, infinite);
        }
        if (targets.has(i)) connect(outside, sink, infinite);
    }
    for (let label = 1; label < protectedAreas.length; label++) {
        if (protectedAreas[label]) connect(firstArea + label, sink, infinite);
    }

    const level = new Int16Array(graph.length);
    const queue = new Uint16Array(graph.length);
    const next = new Uint16Array(graph.length);
    function search() {
        level.fill(-1);
        level[source] = 0;
        queue[0] = source;
        let end = 1;
        for (let head = 0; head < end; head++) {
            const from = queue[head];
            for (const arc of graph[from]) {
                if (!arc.capacity || level[arc.to] >= 0) continue;
                level[arc.to] = level[from] + 1;
                queue[end++] = arc.to;
            }
        }
        return level[sink] >= 0;
    }
    function send(from, amount) {
        if (from === sink) return amount;
        for (; next[from] < graph[from].length; next[from]++) {
            const arc = graph[from][next[from]];
            if (!arc.capacity || level[arc.to] !== level[from] + 1) continue;
            const flow = send(arc.to, Math.min(amount, arc.capacity));
            if (!flow) continue;
            arc.capacity -= flow;
            graph[arc.to][arc.reverse].capacity += flow;
            return flow;
        }
        return 0;
    }
    let total = 0;
    while (search()) {
        next.fill(0);
        let flow;
        while ((flow = send(source, infinite))) {
            total += flow;
            if (total >= infinite) return null;
        }
    }
    const cut = [];
    for (let i = 0; i < tileCount; i++)
        if (level[i * 2] >= 0 && level[i * 2 + 1] < 0) cut.push(i);
    return cut;
}

export function planPerimeter(ctx, layout, settings = perimeterSettings(ctx.policy)) {
    const { mode, limit, key: policyKey } = settings;
    const tactical = mode === 'fortify';
    const enabled = mode === 'seal' || tactical;
    if (!enabled || ctx.room.controller.level < 2) {
        layout.perimeterPlan = { mode, limit, policyKey, summary: { state: enabled ? 'rcl' : 'off' } };
        return;
    }

    const terrain = ctx.room.getTerrain();
    const raw = terrain.getRawBuffer?.();
    const wall = (i) => (raw ? raw[i] : terrain.get(i % size, Math.floor(i / size))) & TERRAIN_MASK_WALL;
    const walkable = new Uint8Array(tileCount);
    for (let i = 0; i < tileCount; i++)
        if (!wall(i)) walkable[i] = 1;

    const tunnels = new Set();
    function includeRoad(pos) {
        const i = index(pos);
        if (!walkable[i]) {
            walkable[i] = 1;
            tunnels.add(i);
        }
    }
    for (const o of [...ctx.structures, ...ctx.sites])
        if (o.structureType === 'road') includeRoad(o.pos);
    for (const p of layout.cells)
        if (p.type === 'road') includeRoad(p);

    const retired = ctx.memory.lifecycle?.retired || {};
    const exclusions = ctx.memory.lifecycle?.excluded || [];
    const excluded = new Set(exclusions.filter((p) => p.type === 'rampart').map(index));
    const natural = [ctx.room.controller, ...ctx.sources, ...ctx.minerals];
    const fixed = new Set(natural.map((o) => index(o.pos)));
    const closed = new Set(
        ctx.byType('rampart').filter((r) => !r.isPublic && r.hits !== 0 && !excluded.has(index(r.pos)))
            .map((r) => index(r.pos))
    );
    const unavailable = new Set(excluded);
    const reusable = new Set(closed);
    const targets = new Set();
    const assets = new Set();
    const addAsset = (i) => {
        targets.add(i);
        if (tactical) assets.add(i);
    };
    for (const o of natural) {
        neighbors(index(o.pos), (i) => targets.add(i));
    }
    const workAsset = (type) => !['road', 'rampart', 'constructedWall'].includes(type);
    for (const p of layout.cells) {
        if (workAsset(p.type) && !exclusions.some((old) => old.type === p.type && index(old) === index(p)))
            addAsset(index(p));
    }
    for (const o of ctx.structures) {
        const i = index(o.pos);
        if (o.structureType === 'constructedWall') {
            if (!retired[o.id]) fixed.add(i);
            unavailable.add(i);
        } else if (o.structureType === 'rampart') {
            if (!closed.has(i)) unavailable.add(i);
        } else if (workAsset(o.structureType) && (o.my || o.structureType === 'container')) {
            addAsset(i);
        }
    }
    for (const s of ctx.sites) {
        const i = index(s.pos);
        if (s.structureType === 'rampart' && s.my) reusable.add(i);
        else if (s.structureType === 'constructedWall' || !s.my) unavailable.add(i);
        else if (workAsset(s.structureType)) addAsset(i);
    }
    const legal = (i) => edge[i] > 0 && edge[i] <= depth && !targets.has(i) &&
        !unavailable.has(i) && !wall(i);

    let available = (i) => edge[i] >= 2 && legal(i);
    let geometry;
    const inputs = [tunnels, fixed, unavailable, targets];
    if (tactical) {
        const blocked = new Set(fixed);
        for (const o of ctx.structures) {
            if (rampartObstacles.has(o.structureType) || (o.structureType === 'rampart' && !o.my && !o.isPublic))
                blocked.add(index(o.pos));
        }
        const towers = ctx.byType('tower').map((o) => index(o.pos));
        const canBuild = rampartBuildAccess(ctx, layout.cells, tunnels);
        const supportable = new Set();
        for (let i = 0; i < tileCount; i++) {
            if (!legal(i)) continue;
            let byExit = false;
            if (edge[i] === 1) neighbors(i, (j) => { byExit ||= edge[j] === 0 && !wall(j); });
            if (!byExit && (canBuild(i) || (closed.has(i) && towers.length))) supportable.add(i);
        }
        available = (i) => supportable.has(i);
        geometry = { walkable, blocked, edge, assets, reusable, towers, available };
        inputs.push(blocked, assets, towers, supportable);
    }

    // Reuse an optimal line while its build sites turn into ramparts.
    const key = 'work-area/' + policyKey + '/' + inputs
        .map((tiles) => [...tiles].sort((a, b) => a - b).join(',')).join('/');
    const previous = layout.perimeterPlan;
    let { cut, screens, summary: { threat } = {} } = previous || {};
    if (previous?.key !== key) {
        const solve = (allow = available, goal = targets, terrainBlocked = fixed) =>
            minimumCut(walkable, terrainBlocked, goal, allow, reusable);
        cut = solve();
        screens = undefined;
        threat = undefined;
        if (tactical && cut) ({ cut, screens, threat } = fortifyPerimeter(geometry, cut, settings, solve));
    }
    const ramparts = cut?.length || 0;
    const missing = cut?.filter((i) => !closed.has(i)).length || 0;
    const state = !cut ? 'no_cut' : limit && ramparts > limit ? 'over_budget' : missing ? 'building' : 'sealed';
    const summary = { state, ramparts, missing, energyPer1000: ramparts * 30 };
    if (threat) {
        summary.threat = threat;
        summary.coreMissing = missing - (screens || []).filter((i) => !closed.has(i)).length;
    }
    layout.perimeterPlan = {
        mode, limit, key, policyKey, cut, ...(screens?.length ? { screens } : {}), summary
    };
    return targets;
}

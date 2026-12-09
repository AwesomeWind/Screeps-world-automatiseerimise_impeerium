export const RAMPART_PLAN_REVISION = 4;
export const CORE_COVER_TYPES = new Set(['spawn', 'tower', 'storage', 'terminal']);

const size = 50;
const index = (p) => p.y * size + p.x;
export const rampartObstacles = new Set(
    typeof OBSTACLE_OBJECT_TYPES === 'undefined'
        ? ['spawn', 'tower', 'storage', 'terminal', 'extension', 'link', 'lab', 'factory', 'constructedWall']
        : OBSTACLE_OBJECT_TYPES
);

export function neighbors(i, visit) {
    const x = i % size;
    const y = Math.floor(i / size);
    for (let yy = Math.max(0, y - 1); yy <= Math.min(size - 1, y + 1); yy++) {
        for (let xx = Math.max(0, x - 1); xx <= Math.min(size - 1, x + 1); xx++) {
            const next = yy * size + xx;
            if (next !== i) visit(next);
        }
    }
}

function reachableAreas(blocked, core) {
    const labels = new Uint16Array(blocked.length);
    const queue = new Uint16Array(blocked.length);
    let areas = 0;
    for (let i = 0; i < blocked.length; i++) {
        if (blocked[i] || labels[i]) continue;
        const area = ++areas;
        labels[i] = area;
        queue[0] = i;
        let end = 1;
        for (let head = 0; head < end; head++) {
            neighbors(queue[head], (j) => {
                if (blocked[j] || labels[j]) return;
                labels[j] = area;
                queue[end++] = j;
            });
        }
    }
    // Each bit represents access to the approach of one core structure.
    const assets = new Uint16Array(areas + 1);
    for (const [i, asset] of core.entries()) {
        neighbors(index(asset.pos), (j) => {
            if (labels[j]) assets[labels[j]] |= 1 << i;
        });
    }
    return { labels, assets };
}

function perimeter(ctx, standalone, core) {
    const optional = new Map(standalone.filter((r) => !r.isPublic).map((r) => [index(r.pos), r]));
    if (!optional.size || !core.length) return [];
    const terrain = ctx.room.getTerrain();
    const raw = terrain.getRawBuffer?.();
    const blocked = new Uint8Array(size * size);
    for (let i = 0; i < blocked.length; i++) {
        const t = raw ? raw[i] : terrain.get(i % size, Math.floor(i / size));
        blocked[i] = t & TERRAIN_MASK_WALL;
    }
    for (const o of ctx.structures) if (o.structureType === 'road') blocked[index(o.pos)] = 0;
    for (const o of [ctx.room.controller, ...ctx.sources, ...ctx.minerals]) blocked[index(o.pos)] = 1;
    const retired = ctx.memory.lifecycle?.retired || {};
    for (const o of ctx.structures) {
        const i = index(o.pos);
        if (rampartObstacles.has(o.structureType) ||
            (o.structureType === 'rampart' && o.my && !o.isPublic && !optional.has(i) && !retired[o.id]))
            blocked[i] = 1;
    }
    const open = reachableAreas(blocked, core);
    for (const i of optional.keys()) blocked[i] = 1;
    const defended = reachableAreas(blocked, core);
    const outside = new Set();
    const coveredExits = new Set();
    function reviewExit(i) {
        const before = open.assets[open.labels[i]];
        const after = defended.assets[defended.labels[i]];
        if (!(before & ~after)) return;
        if (defended.labels[i]) outside.add(defended.labels[i]);
        else coveredExits.add(i);
    }
    for (let i = 0; i < size; i++) {
        reviewExit(i);
        reviewExit((size - 1) * size + i);
        reviewExit(i * size);
        reviewExit(i * size + size - 1);
    }

    const keep = [];
    // Keep connected layers of ramparts together where they separate an exterior area.
    for (const [i, rampart] of optional) {
        const cluster = [{ i, rampart }];
        optional.delete(i);
        const touches = new Set();
        let coversExit = false;
        for (const part of cluster) {
            coversExit ||= coveredExits.has(part.i);
            neighbors(part.i, (j) => {
                if (defended.labels[j]) touches.add(defended.labels[j]);
                if (!optional.has(j)) return;
                cluster.push({ i: j, rampart: optional.get(j) });
                optional.delete(j);
            });
        }
        if (coversExit || (touches.size > 1 && [...touches].some((area) => outside.has(area))))
            keep.push(...cluster.map((part) => part.rampart));
    }
    return keep;
}

export function planRamparts(ctx, layout) {
    const { cells } = layout;
    for (let i = cells.length - 1; i >= 0; i--) {
        if (cells[i].type === 'rampart') cells.splice(i, 1);
    }
    const core = ctx.structures.filter((s) => s.my && CORE_COVER_TYPES.has(s.structureType));
    const targets = new Map(core.map((s) => [index(s.pos), s.pos]));
    const mineralStand = ctx.mineralStation?.container?.pos;
    if (mineralStand) targets.set(index(mineralStand), mineralStand);
    const attached = new Set(ctx.structures.filter((s) =>
        (s.my || s.structureType === 'container') &&
        !['road', 'rampart', 'constructedWall'].includes(s.structureType)
    ).map((s) => index(s.pos)));
    const plan = layout.perimeterPlan;
    const seal = plan?.summary.state === 'building' || plan?.summary.state === 'sealed'
        ? new Set(plan.cut) : new Set();
    for (const i of seal) targets.set(i, { x: i % size, y: Math.floor(i / size) });
    const retired = ctx.memory.lifecycle?.retired || {};
    const standalone = [];
    const selected = [];
    for (const r of ctx.structures) {
        if (r.structureType !== 'rampart' || !r.my || retired[r.id]) continue;
        if (seal.has(index(r.pos))) selected.push(r);
        else if (attached.has(index(r.pos))) targets.set(index(r.pos), r.pos);
        else standalone.push(r);
    }

    const barriers = perimeter(ctx, standalone, core);
    for (const barrier of barriers) targets.set(index(barrier.pos), barrier.pos);
    for (const pos of targets.values()) cells.push({ type: 'rampart', x: pos.x, y: pos.y });
    const guarded = new Set([...barriers, ...selected].map((s) => s.id));
    layout.perimeterRamparts = [...guarded];
    layout.surplusRamparts = core.length ? standalone.filter((s) => !guarded.has(s.id)).map((s) => s.id) : [];
}

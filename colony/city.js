import { BuildingLifecycle } from './building-lifecycle.js';
import { roadMode } from './road-removal.js';
import { roadNetwork } from './road-network.js';
import { labPads, auditBlueprint } from './blueprint.js';
import { LINK_PLAN_REVISION, planEnergyLinks } from './links.js';
import { RAMPART_PLAN_REVISION, planRamparts } from './rampart-plan.js';
import { planPerimeter } from './perimeter.js';
import { perimeterSettings } from './policy.js';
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

export function fits(type, occupants) {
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

function reserveLinks(ctx) {
    const setting = ctx.summary.specialistsStage?.setting ?? ctx.policy.specialists;
    return setting === 'auto' || setting === true;
}

function linkWorkTiles(plan) {
    return [plan?.distributorStand, ...(plan?.sources || []).map(source => source.minerStand)]
        .filter(Boolean).map(p => tile(p.x, p.y));
}

function nearbyPads(origin) {
    const pads = [];
    for (let x = 3; x < 47; x++) for (let y = 3; y < 47; y++) pads.push({ x, y });
    return pads.sort(byDistance(origin));
}

function preservesServicePaths(before, after) {
    return before.services.every(s => s.type === 'lab' || s.steps == null || after.services.some(p =>
        p.type === s.type && p.source === s.source && p.steps != null));
}

function reflowLinkPlan(ctx, layout, occupied, origin, options, blocked) {
    if (!origin) return null;
    const movablePads = plan => (plan.blockers || []).filter(p => p.movable &&
        (p.type === 'lab' || p.type === 'road' || (padTypes.has(p.type) && p.type !== 'storage')));
    const movable = movablePads(blocked);
    if (!movable.length) return null;
    const before = auditBlueprint(ctx, layout.cells, origin);
    const pads = nearbyPads(origin);
    const terrain = ctx.room.getTerrain();
    const natural = [ctx.room.controller, ...ctx.sources, ...ctx.minerals];
    function tryLayout(moves) {
        const cells = layout.cells.filter(c => !moves.some(p => c.type === p.type && distance(c, p) === 0));
        const selected = planEnergyLinks(ctx, cells, occupied, true, options);
        if (!selected?.sources?.length || !selected.distributorStand) return { blocked: selected };
        const workTiles = linkWorkTiles(selected);
        let labAccess = layout.labAccess;
        for (const from of moves) {
            if (from.type === 'lab') {
                const restored = labPads(ctx, cells, origin, pads, occupied, workTiles, true);
                const newPad = restored.slots.find(p => !cells.some(c => c.type === 'lab' && distance(c, p) === 0));
                if (!newPad) return {};
                cells.push({ type: 'lab', x: newPad.x, y: newPad.y });
                labAccess = restored.lanes;
            } else if (from.type !== 'road') {
                const reserved = new Set([...cells.map(c => tile(c.x, c.y)), ...(labAccess || []), ...workTiles]);
                const dest = pads.find(p => !reserved.has(tile(p.x, p.y)) && buildPad(p, origin, natural) &&
                    !(terrain.get(p.x, p.y) & TERRAIN_MASK_WALL) && fits(from.type, occupied.get(tile(p.x, p.y))));
                if (!dest) return {};
                cells.push({ type: from.type, ...dest });
            }
        }
        const plan = planEnergyLinks(ctx, cells, occupied, true, { ...options, labAccess });
        if (!plan?.sources?.length || !plan.distributorStand) return {};
        const audit = auditBlueprint(ctx, cells, origin);
        if (!preservesServicePaths(before, audit) || (before.reactionOutputs && !audit.reactionOutputs)) return {};
        return { repair: { cells, labAccess, plan, reactionOutputs: audit.reactionOutputs } };
    }

    let best;
    const next = [];
    for (const from of movable) {
        const { repair, blocked: conflict } = tryLayout([from]);
        if (repair?.reactionOutputs >= before.reactionOutputs) return repair;
        if (repair && (!best || repair.reactionOutputs > best.reactionOutputs)) best = repair;
        if (conflict?.status === 'blocked') next.push({ from, remaining: movablePads(conflict) });
    }
    if (best) return best;

    // A receiver and its stationary operator may need separate reserved pads.
    const tried = new Set();
    for (const { from, remaining } of next) {
        for (const second of remaining) {
            const key = [tile(from.x, from.y), tile(second.x, second.y)].sort((a, b) => a - b).join('/');
            if (tried.has(key)) continue;
            tried.add(key);
            const { repair } = tryLayout([from, second]);
            if (repair?.reactionOutputs >= before.reactionOutputs) return repair;
            if (repair && (!best || repair.reactionOutputs > best.reactionOutputs)) best = repair;
        }
    }
    return best;
}

// Reuse the saved plan. Relocate only blocked general-purpose pads and their protective ramparts.
function repairPads(ctx, cells, occupied) {
    const blocked = cells.filter((c) => padTypes.has(c.type) && !fits(c.type, occupied.get(tile(c.x, c.y))));
    if (!blocked.length) return;
    const center = ctx.spawns[0]?.pos || cells.find((c) => c.type === 'spawn') || ctx.room.controller.pos;
    const terrain = ctx.room.getTerrain();
    const natural = [ctx.room.controller, ...ctx.sources, ...ctx.minerals];
    const reserved = new Set(cells.map((c) => tile(c.x, c.y)));
    for (const k of ctx.memory.layout.labAccess || []) reserved.add(k);
    for (const k of linkWorkTiles(ctx.memory.layout.audit?.linkPlan)) reserved.add(k);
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
    for (const s of sources) {
        for (const p of near(s)) if (place('container', p.x, p.y)) break;
    }
    for (const m of minerals) cells.push({ type: 'extractor', x: m.pos.x, y: m.pos.y });
    for (const obj of [...sources, room.controller]) {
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
    const pads = candidates.filter((p) => buildPad(p, center, natural));
    const reserve = reserveLinks(ctx);
    let workTiles = [];
    if (room.storage || reserve) {
        // Compare local warehouse pads while the surrounding building slots are still movable.
        const warehouses = room.storage ? [room.storage.pos] : pads.filter(p =>
            !used.has(tile(p.x, p.y)) && fits('storage', occupied.get(tile(p.x, p.y)))).slice(0, 8);
        for (const storage of warehouses) {
            const warehouse = { type: 'storage', x: storage.x, y: storage.y };
            const candidate = [...cells, warehouse];
            const plan = planEnergyLinks(ctx, candidate, occupied, true, { storage, reserve, labAccess: [] });
            if (!plan || plan.status === 'blocked' || !place('storage', warehouse.x, warehouse.y)) continue;
            for (const link of candidate.filter(c => c.type === 'link')) place(link.type, link.x, link.y);
            workTiles = linkWorkTiles(plan);
            for (const k of workTiles) if (!used.has(k)) used.set(k, 'access');
            break;
        }
    }
    const labs = labPads(ctx, cells, center, candidates, occupied, workTiles);
    for (const p of labs.slots) place('lab', p.x, p.y);
    for (const k of labs.lanes) if (!used.has(k)) used.set(k, 'access');
    // Alternate building pads and diagonal travel lanes; keep an open approach to work positions.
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
        if (type === 'storage' && cells.some(c => c.type === 'storage')) continue;
        let left = count;
        for (const p of pads) if (place(type, p.x, p.y) && --left === 0) break;
    }
    return { cells, labAccess: labs.lanes };
}

function recordSwampHaul(ctx, step, key, saved, entry) {
    entry.haulerSavings = Math.min(300, (entry.haulerSavings || 0) + saved);
    if (!step.source || !step.cargo || !ctx.spawns.length) return;
    const field = ctx.flow.fields.find((f) => f.source.id === step.source);
    if (!field) return;
    ctx.pavedTraffic ||= new Set(
        ctx.structures.filter((s) => s.structureType === STRUCTURE_ROAD).map((s) => tile(s.pos.x, s.pos.y))
    );
    // Value a crossing at the observed energy carried per round-trip tick.
    const trip = Math.max(
        1,
        field.stats.lastTrip?.ticks || 0,
        2 * field.source.pos.getRangeTo(ctx.spawns[0])
    );
    const value = (saved * step.cargo) / trip;
    if (!ctx.pavedTraffic.has(key)) {
        field.stats.swampDelay = Game.time;
        entry.haulValue = (entry.haulValue || 0) + value;
        return;
    }
    const budget = ctx.roads?.state;
    if (budget?.freightCredit < 1500) budget.freightCredit = Math.min(1500, budget.freightCredit + value);
}

// Only consecutive observed positions establish a traversal. Use the load before moving.
function recordRoadBenefit(ctx, creep, key, load, traffic) {
    const m = creep.memory.colony,
        prev = m.loadedStep;
    const { x, y } = creep.pos;
    if (
        prev?.tick === Game.time - 1 &&
        prev.room === ctx.room.name &&
        prev.key !== key &&
        Math.max(Math.abs(Math.floor(prev.key / 50) - x), Math.abs((prev.key % 50) - y)) === 1
    ) {
        const factor = ctx.room.getTerrain().get(x, y) & TERRAIN_MASK_SWAMP ? 10 : 2;
        const saved = Math.ceil((prev.weight * factor) / prev.power) - Math.ceil(prev.weight / prev.power);
        if (saved > 0) {
            const e = (traffic[key] ||= { visits: 0 });
            if (e.usefulSince == null || Game.time - e.usefulSince >= 300) {
                e.usefulSince = Game.time;
                e.usefulVisits = 0;
                delete e.haulerSavings;
                delete e.haulValue;
            }
            e.usefulVisits = Math.min(8, e.usefulVisits + 1);
            if (ctx.construction.young && factor === 10 && m.role === 'hauler' && !m.operation)
                recordSwampHaul(ctx, prev, key, saved, e);
            e.last = Game.time;
        }
    }
    const move = load && creep.getActiveBodyparts(MOVE);
    if (!move || creep.body.some((p) => p.boost && (p.type === MOVE || p.type === CARRY))) {
        delete m.loadedStep;
        return;
    }
    const weight =
        Math.ceil(load / 50) + creep.body.filter((p) => p.type !== MOVE && p.type !== CARRY).length;
    m.loadedStep = { key, room: ctx.room.name, tick: Game.time, power: 2 * move, weight };
    if (ctx.construction.young && m.role === 'hauler') {
        m.loadedStep.cargo = creep.store[RESOURCE_ENERGY] || 0;
        m.loadedStep.source = m.fieldTrip?.source || m.fieldTarget;
    }
}
function recordTraffic(ctx) {
    const traffic = (ctx.memory.traffic ||= {});
    for (const creep of ctx.members) {
        if (creep.room.name !== ctx.room.name) continue;
        const { x, y } = creep.pos;
        if (x < 2 || y < 2 || x > 47 || y > 47) continue;
        const key = tile(x, y),
            mem = creep.memory.colony;

        const load = creep.store.getUsedCapacity();
        if (!ctx.construction.young || (mem.role === 'hauler' && !mem.operation))
            recordRoadBenefit(ctx, creep, key, load, traffic);
        if (!load) continue;
        if (mem.lastTile === key && mem.lastRoom === ctx.room.name) continue;
        mem.lastTile = key;
        mem.lastRoom = ctx.room.name;
        const entry = (traffic[key] ||= { visits: 0 });
        if (entry.since == null || Game.time - entry.since >= 300) {
            entry.since = Game.time;
            entry.visits = 0;
        }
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
    const fresh = !memory.layout;
    if (fresh) memory.layout = design(ctx, occupied);
    else repairPads(ctx, memory.layout.cells, occupied);
    const report = { tick: Game.time, placed: 0, conflicts: [], trafficRoads: 0 };
    const layout = memory.layout;
    const origin = ctx.spawns[0]?.pos || layout.cells.find((c) => c.type === 'spawn');
    const defense = perimeterSettings(policy);
    const reserve = reserveLinks(ctx);
    const lifecycleState = memory.lifecycle;
    const defenseTopology = defense.mode === 'off' ? '' : [
        (lifecycleState?.excluded || []).map((c) => c.type + tile(c.x, c.y)).sort().join(','),
        Object.keys(lifecycleState?.retired || {}).sort().join(',')
    ].join('/');
    const fixed = [...ctx.structures, ...ctx.sites]
        .map(
            (o) =>
                o.structureType +
                tile(o.pos.x, o.pos.y) +
                (o.progressTotal != null ? 's' : '') +
                (o.my ? 'm' : '') +
                (o.isPublic ? 'p' : '')
        )
        .sort()
        .join(',');
    const signature = () =>
        layout.cells.map((c) => c.type + tile(c.x, c.y)).join(',') +
        '|' +
        fixed +
        '|' +
        (origin ? tile(origin.x, origin.y) : '-') +
        '|' + defenseTopology;
    const topology = signature();
    const linkWindow = ctx.flow?.state?.lastWindow;
    const linkUseWindow = linkWindow?.links?.sentByLink ? linkWindow.end : undefined;
    // Existing duplicates are re-evaluated after a new observation window.
    const reviewLinks = linkUseWindow !== undefined && layout.linkUseWindow !== linkUseWindow &&
        [...(ctx.links?.routes?.values() || [])].some((route) => route.length > 1);
    const stand = layout.audit?.linkPlan?.distributorStand;
    const standOnTrunk = stand && memory.network?.protectedTiles?.includes(tile(stand.x, stand.y));
    if (
        !layout.audit ||
        layout.topology !== topology ||
        layout.linkPlanRevision !== LINK_PLAN_REVISION ||
        layout.rampartPlanRevision !== RAMPART_PLAN_REVISION ||
        layout.perimeterPlan?.policyKey !== defense.key ||
        layout.mineralSiteKey !== (ctx.mineralStation?.planningKey() || '') ||
        reviewLinks || standOnTrunk ||
        layout.linkLevel !== room.controller.level ||
        !!layout.reserveLinks !== reserve ||
        !!layout.specialLinkPlan !== !!policy.specialists
    ) {
        const planned = layout.cells.filter((c) => c.type === 'lab');
        // Older generated layouts had either ten labs or none. Preserve custom partial plans.
        if (!fresh && origin && (planned.length === 0 || (layout.labAccess && planned.length < 10))) {
            const candidates = nearbyPads(origin);
            const added = labPads(ctx, layout.cells, origin, candidates, occupied, linkWorkTiles(layout.audit?.linkPlan));
            for (const p of added.slots)
                if (!planned.some((c) => distance(c, p) === 0))
                    layout.cells.push({ type: 'lab', x: p.x, y: p.y });
            if (added.lanes.length) layout.labAccess = added.lanes;
        }
        ctx.mineralStation?.planLayout(layout.cells, origin);
        layout.mineralSiteKey = ctx.mineralStation?.planningKey() || '';
        const linkOptions = {
            reserve, storage: layout.cells.find(c => c.type === 'storage')
        };
        let linkPlan = planEnergyLinks(ctx, layout.cells, occupied, true, linkOptions);
        if (linkPlan?.status === 'blocked' && reserve) {
            const repair = reflowLinkPlan(ctx, layout, occupied, origin, linkOptions, linkPlan);
            if (repair) {
                layout.cells = repair.cells;
                layout.labAccess = repair.labAccess;
                linkPlan = repair.plan;
            }
        }
        if (linkPlan?.status === 'blocked') {
            for (const o of [...ctx.structures, ...ctx.sites])
                if (o.my && o.structureType === 'link' && !layout.cells.some(c => c.type === 'link' && distance(c, o.pos) === 0))
                    layout.cells.push({ type: 'link', x: o.pos.x, y: o.pos.y });
        }
        planPerimeter(ctx, layout, defense);
        planRamparts(ctx, layout);
        layout.rampartPlanRevision = RAMPART_PLAN_REVISION;
        layout.linkPlanRevision = LINK_PLAN_REVISION;
        layout.linkUseWindow = linkUseWindow;
        layout.linkLevel = room.controller.level;
        layout.reserveLinks = reserve;
        layout.specialLinkPlan = !!policy.specialists;
        layout.audit = auditBlueprint(ctx, layout.cells, origin);
        if (linkPlan) layout.audit.linkPlan = linkPlan;
        layout.topology = signature();
    }
    report.blueprint = layout.audit;
    report.perimeter = layout.perimeterPlan.summary;
    for (const [key, entry] of Object.entries(traffic)) {
        if (Game.time - entry.last > 300) delete traffic[key];
    }
    const linkMask = ctx.sources.map((src) => Number(!!ctx.links?.proven(src))).join('');
    if (
        !memory.roadAudit ||
        !memory.network ||
        memory.network.audit !== layout.audit.tick ||
        memory.network.linkMask !== linkMask
    ) {
        const network = roadNetwork(ctx, ctx.spawns[0]?.pos);
        memory.network = { ...network, audit: layout.audit.tick, linkMask };
        const old = memory.roadAudit;
        memory.roadAudit = {
            since: old?.since ?? Game.time,
            lastTick: Game.time,
            jams: old?.jams || 0,
            windowStart: old?.windowStart ?? Game.time,
            lastUse: Object.fromEntries(network.bypass.map((k) => [k, old?.lastUse?.[k] ?? Game.time]))
        };
    }
    const net = memory.network;
    const audit = memory.roadAudit;
    const quiet = net.bypass.filter((k) => Game.time - Math.max(audit.since, audit.lastUse[k]) >= 3000);
    audit.retiring = roadMode(policy) === 'decay' && !ctx.construction.alert ? quiet : [];
    report.network = {
        tick: net.tick,
        jams: audit.jams || 0,
        planned: net.tiles.length,
        starter: net.starter,
        shared: net.shared.length,
        bypass: net.bypass,
        quiet,
        retiring: audit.retiring,
        services: net.services.map(({ kind, id, state, steps, swamps }) => ({
            kind,
            id,
            state,
            steps,
            swamps
        }))
    };
    const roads = net.tiles.map((k) => ({ type: 'road', x: Math.floor(k / 50), y: k % 50 }));
    const hasRoadBlueprint = layout.cells.some((c) => c.type === 'road');
    report.trafficRoads = roads.filter((c) => {
        const use = traffic[tile(c.x, c.y)];
        return use?.usefulVisits >= 8 && Game.time - use.usefulSince < 300;
    }).length;
    const buildings = layout.cells.filter((c) => c.type !== 'road');
    let cells = [
        ...buildings,
        ...(room.controller.level >= 2 && (!ctx.roads || hasRoadBlueprint) ? roads : [])
    ];
    if (ctx.roads?.enabled && policy.buildSites > 0) {
        const reserved = new Set(
            memory.layout.cells
                .filter((c) => !['road', 'container', 'rampart'].includes(c.type))
                .map((c) => tile(c.x, c.y))
        );
        const paved = new Set(
            ctx.structures.filter((s) => s.structureType === 'road').map((s) => tile(s.pos.x, s.pos.y))
        );
        const natural = [room.controller, ...ctx.sources, ...ctx.minerals];
        const allowed = new Set(net.tiles);
        const canPlace = (p) =>
            allowed.has(tile(p.x, p.y)) &&
            p.x > 1 &&
            p.y > 1 &&
            p.x < 48 &&
            p.y < 48 &&
            !(room.getTerrain().get(p.x, p.y) & TERRAIN_MASK_WALL) &&
            !natural.some((o) => distance(o.pos, p) === 0) &&
            !reserved.has(tile(p.x, p.y)) &&
            fits('road', occupied.get(tile(p.x, p.y)));
        const segment = ctx.roads.pickSegment(canPlace, paved);
        cells = [...segment, ...buildings];
    }
    const lifecycle = new BuildingLifecycle(ctx);
    lifecycle.run(report);
    ctx.construction.open(cells.filter(c =>
        (c.type !== 'link' || layout.audit.linkPlan?.status === 'planned') && lifecycle.allow(c)), occupied, report);
    lifecycle.roads(report);
    ctx.summary.planning = memory.planning = report;
}

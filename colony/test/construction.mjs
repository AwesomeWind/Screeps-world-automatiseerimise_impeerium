import assert from 'node:assert/strict';
import { reset, room, structure, creep, Position } from './world.mjs';
import { RoomEconomy } from '../room.js';
import { planCity } from '../city.js';
import { protectedSource } from '../lifecycle-policy.js';
import { Strategy } from '../policy.js';

reset();
const r = room('W1N1', 2);
Object.assign(CONTROLLER_STRUCTURES, { rampart: { 2: 2500, 3: 2500 }, tower: { 3: 1 } });
CONTROLLER_STRUCTURES.road[3] = 2500;
const sp = structure(r, 'spawn', { energy: 300 }, 25, 25);
const worker = creep(r, 'labor', [WORK, CARRY, MOVE], {
    colony: { role: 'worker', home: r.name, working: true }
});
worker.store.energy = 50;
const memory = {
    layout: {
        cells: [
            { type: 'rampart', x: 22, y: 25 },
            { type: 'tower', x: 22, y: 25 },
            { type: 'rampart', x: 25, y: 25 },
            { type: 'road', x: 24, y: 24 }
        ]
    }
};
const policy = { workers: 1, buildSites: 3, reserveEnergy: 12000, fortifyEarly: false };
const ctx = () => new RoomEconomy(r, [worker], policy, memory, true);
planCity(ctx());
assert.equal(
    r.sites.some((s) => s.t === 'rampart'),
    false,
    'young peaceful room must defer defense until the core route is usable'
);
assert.ok(r.sites.some((s) => s.t === 'road'));
memory.layout.cells.push({ type: 'road', x: 23, y: 23 });
function schedule() {
    Game.time += 25;
    r.sites = [];
    const c = ctx();
    planCity(c);
    return c;
}
policy.fortifyEarly = true;
schedule();
assert.equal(
    r.sites.filter((s) => s.t === 'road').length,
    1,
    'unselected roads must not fill the construction slots'
);
assert.deepEqual(
    r.sites.filter((s) => s.t === 'rampart').map((s) => [s.x, s.y]),
    [[25, 25]],
    'only cover real buildings'
);
policy.fortifyEarly = false;
structure(r, 'road', {}, 24, 24);
for (let n = 24; n >= 18; n--) structure(r, 'road', {}, n, n - 1);
schedule();
assert.ok(r.sites.some((s) => s.t === 'rampart' && s.x === 25));
assert.ok(!r.sites.some((s) => s.t === 'rampart' && s.x === 22));
const site = (id, structureType, x, y) => ({
    id,
    structureType,
    my: true,
    pos: new Position(x, y, r.name),
    progress: 10,
    progressTotal: 300
});
const roads = [site('one', 'road', 24, 23), site('two', 'road', 25, 22)];
r.objects[FIND_MY_CONSTRUCTION_SITES] = roads;
r.controller.level = 3;
r.objects[FIND_HOSTILE_CREEPS] = [{ pos: sp.pos }];
schedule();
assert.deepEqual(
    r.sites.map((s) => s.t),
    ['tower'],
    'the first tower gets the remaining slot under threat'
);
const towerSite = site('shield', 'tower', 22, 25);
r.objects[FIND_MY_CONSTRUCTION_SITES].push(towerSite);
ctx().worker(worker);
assert.equal(worker.intent?.args[0]?.id, 'shield', 'creep must actually build the urgent tower');
const legacy = structure(r, 'rampart', {}, 22, 25);
Object.assign(legacy, { hits: 2000, hitsMax: 300000, ticksToDecay: 30 });
r.objects[FIND_HOSTILE_CREEPS] = [];
let test = ctx();
assert.equal(test.construction.maintain(legacy), false, 'skip routine work on empty future pads');
legacy.hits = 1;
legacy.ticksToDecay = 1;
assert.equal(test.urgentRepair(worker)?.id, legacy.id, 'existing covers can still get decay rescue');
structure(r, 'tower', {}, 22, 25);
assert.equal(ctx().construction.maintain(legacy), true);
console.log('PASS construction dependencies, trunk readiness, shared slot and worker ranking');

// A mature room with three inherited lab sites must free a slot without destroying invested work.
reset();
const home = room('W8N8', 8);
structure(home, 'spawn', { energy: 300 });
const stock = structure(home, 'storage', { energy: 20000, O: 5, H: 5 });
structure(home, 'lab', {}, 30, 30);
structure(home, 'lab', {}, 32, 30);
const builder = creep(home, 'builder', [WORK, CARRY, MOVE], { colony: { role: 'worker', home: home.name } });
const matureMemory = { traffic: { 1224: { visits: 30, last: Game.time } } };
const make = () =>
    new RoomEconomy(
        home,
        [builder],
        { ...policy, industry: true, reaction: 'OH', stockTarget: 1000 },
        matureMemory,
        true
    );
const labSite = (id, x, y, progress) => ({
    id,
    my: true,
    structureType: 'lab',
    pos: new Position(x, y, home.name),
    progress,
    progressTotal: 50000
});
const finish = labSite('finish', 38, 35, 30000),
    unlock = labSite('unlock', 31, 29, 100),
    extra = labSite('extra', 40, 35, 1200);
const busySites = [extra, finish, unlock],
    road = { type: 'road', x: 24, y: 24 },
    lab = { type: 'lab', x: 31, y: 29 };
const incoming = [lab, road, { type: 'lab', x: 40, y: 35 }];
const open = (ctx, items = incoming) => {
    home.sites = [];
    ctx.construction.open(items, new Map(), { placed: 0, conflicts: [] });
    return home.sites;
};
home.objects[FIND_MY_CONSTRUCTION_SITES] = busySites;
let mature = make();
assert.equal(mature.construction.siteFor(builder), finish, 'finish the most advanced equal-value lab first');
assert.equal(open(mature).length, 0);
CONTROLLER_STRUCTURES.lab = { 8: 10 };
home.objects[FIND_MY_CONSTRUCTION_SITES] = [extra, unlock];
matureMemory.traffic[1224].usefulSince = Game.time;
matureMemory.traffic[1224].usefulVisits = 8;
mature = make();
assert.deepEqual(
    open(mature).map((c) => c.t),
    ['road'],
    'opened slot goes to a proven road'
);
const roadSite = {
    id: 'road',
    my: true,
    structureType: 'road',
    pos: new Position(24, 24, home.name),
    progress: 0,
    progressTotal: 300
};
home.objects[FIND_MY_CONSTRUCTION_SITES] = [roadSite, extra, unlock];
mature = make();
assert.equal(mature.construction.siteFor(builder), roadSite);
mature = make();
mature.canInvest = true;
assert.equal(
    mature.construction.siteFor(builder),
    unlock,
    'ready reaction geometry and inputs can unlock production'
);
stock.store.H = 4;
mature = make();
mature.canInvest = true;
assert.equal(mature.construction.siteFor(builder), roadSite, 'insufficient input cannot unlock a reaction');
stock.store.H = 5;
structure(home, 'lab', {}, 31, 31);
mature = make();
mature.canInvest = true;
assert.equal(mature.construction.siteFor(builder), roadSite, 'a further lab is expansion');
console.log('PASS road versus lab priority and recovery from occupied slots');

reset();
const protectedRoom = room('W7N7', 8);
CONTROLLER_STRUCTURES.rampart = { 8: 2500 };
structure(protectedRoom, 'spawn', { energy: 300 }, 25, 31);
structure(protectedRoom, 'storage', { energy: 22000 }, 26, 31);
structure(protectedRoom, 'tower', {}, 27, 31);
const storageCover = structure(protectedRoom, 'rampart', {}, 26, 31);
const towerCover = structure(protectedRoom, 'rampart', {}, 27, 31);
const gate = structure(protectedRoom, 'rampart', {}, 25, 12);
const orphan = structure(protectedRoom, 'rampart', {}, 40, 8);
for (const s of [storageCover, towerCover, gate, orphan])
    Object.assign(s, { hits: 40000, hitsMax: 300000000 });
protectedRoom.getTerrain = () => ({ get: (x, y) => y === 12 && x !== 25 ? TERRAIN_MASK_WALL : 0 });
const protectedMemory = { layout: { cells: [
    { type: 'spawn', x: 25, y: 31 },
    { type: 'storage', x: 28, y: 31 },
    { type: 'tower', x: 29, y: 31 },
    { type: 'rampart', x: 28, y: 31 },
    { type: 'rampart', x: 29, y: 31 }
] } };
const protectedPolicy = {
    ...policy, buildSites: 0, rampartMaintenance: 'targeted', criticalRampartHits: 100000
};
const protectedContext = () => new RoomEconomy(protectedRoom, [], protectedPolicy, protectedMemory, true);
let defended = protectedContext();
planCity(defended);
const covers = () => protectedMemory.layout.cells.filter((p) => p.type === 'rampart').map((p) => p.x + ',' + p.y).sort();
assert.deepEqual(covers(), ['25,12', '25,31', '26,31', '27,31']);
assert.equal(defended.repairGoal(storageCover), 100000);
assert.equal(defended.repairGoal(towerCover), 50000);
assert.equal(defended.repairGoal(gate), 50000);
assert.equal(defended.repairGoal(orphan), 0);
assert.ok(protectedMemory.lifecycle.review.some((item) => item.id === orphan.id));
assert.ok(!protectedMemory.lifecycle.review.some((item) => item.id === gate.id));
assert.equal(protectedSource(defended, gate, { type: 'rampart' }), 'active_cover');
protectedPolicy.fortifyEarly = true;
assert.equal(protectedContext().repairGoal(orphan), 50000, 'alert restores repair opportunities');
protectedPolicy.fortifyEarly = false;
protectedPolicy.rampartMaintenance = 'all';
assert.equal(protectedContext().repairGoal(orphan), 50000, 'all retains the established upkeep behavior');
protectedPolicy.rampartMaintenance = 'targeted';
gate.isPublic = true;
Game.time += 25;
defended = protectedContext();
planCity(defended);
assert.ok(!covers().includes('25,12'), 'an open gate cannot provide a closed barrier');
assert.equal(defended.repairGoal(gate), 0);

reset();
const roomStrategy = new Strategy({ active: 'defense', custom: {}, overrides: {}, rooms: {} });
assert.equal(roomStrategy.policy('W1N1').values.perimeterDefense, 'off');
roomStrategy.set('perimeterDefense', 'seal', 'W1N1');
assert.equal(roomStrategy.policy('W1N2').values.perimeterDefense, 'off');

CONTROLLER_STRUCTURES.rampart = { 8: 2500 };
const openPlain = room('W1N1', 8);
structure(openPlain, 'spawn', {}, 25, 25);
const openMemory = { layout: { cells: [{ type: 'spawn', x: 25, y: 25 }] } };
const seal = (r, memory, mode, limit = 0, overrides = {}) => {
    Game.time += 25;
    const ctx = new RoomEconomy(r, [], {
        ...policy, industry: false, buildSites: 0, rampartMaintenance: 'targeted',
        perimeterDefense: mode, perimeterRampartLimit: limit, ...overrides
    }, memory, true);
    planCity(ctx);
    return ctx;
};
const openCtx = seal(openPlain, openMemory, 'seal', 163);
assert.equal(openCtx.summary.planning.perimeter.state, 'over_budget');
assert.equal(openCtx.summary.planning.perimeter.ramparts, 164);
assert.equal(openMemory.layout.cells.filter((c) => c.type === 'rampart').length, 1);

const narrowRoom = room('W2N2', 8);
structure(narrowRoom, 'spawn', {}, 25, 25);
const approach = new Set(['20,0', '20,1', '21,2', '22,3', '23,4', '24,5']);
narrowRoom.getTerrain = () => ({
    get: (x, y) => approach.has(x + ',' + y) || (x >= 5 && x <= 44 && y >= 5 && y <= 44) ? 0 : TERRAIN_MASK_WALL
});
const narrowMemory = { layout: { cells: [{ type: 'spawn', x: 25, y: 25 }] } };
const narrowCtx = seal(narrowRoom, narrowMemory, 'seal');
assert.equal(narrowCtx.summary.planning.perimeter.state, 'building');
assert.equal(narrowCtx.summary.planning.perimeter.ramparts, 1);
const gateTile = narrowMemory.layout.cells.find((p) => p.type === 'rampart' && p.y < 5);
assert.ok(gateTile && approach.has(gateTile.x + ',' + gateTile.y));
structure(narrowRoom, 'road', {}, gateTile.x, gateTile.y);
narrowRoom.objects[FIND_MY_CONSTRUCTION_SITES] = [{
    structureType: 'rampart', my: true, pos: new Position(gateTile.x, gateTile.y, narrowRoom.name), progressTotal: 1
}];
assert.equal(seal(narrowRoom, narrowMemory, 'seal').summary.planning.perimeter.state, 'building');
narrowRoom.objects[FIND_MY_CONSTRUCTION_SITES] = [];
const closedGate = structure(narrowRoom, 'rampart', {}, gateTile.x, gateTile.y);
assert.equal(seal(narrowRoom, narrowMemory, 'seal').summary.planning.perimeter.state, 'sealed');
closedGate.isPublic = true;
assert.equal(seal(narrowRoom, narrowMemory, 'seal').summary.planning.perimeter.state, 'building');
assert.equal(seal(narrowRoom, narrowMemory, 'off').summary.planning.perimeter.state, 'off');
assert.ok(!narrowMemory.layout.cells.some((p) => p.type === 'rampart' && p.y < 5));

const tunnelRoom = room('W3N3', 8);
structure(tunnelRoom, 'spawn', {}, 25, 25);
tunnelRoom.getTerrain = () => ({
    get: (x, y) => (x === 25 && (y === 0 || y === 1)) || (x >= 5 && x <= 44 && y >= 5 && y <= 44)
        ? 0 : TERRAIN_MASK_WALL
});
for (const y of [2, 3, 4]) structure(tunnelRoom, 'road', {}, 25, y);
const tunnelMemory = { layout: { cells: [{ type: 'spawn', x: 25, y: 25 }] } };
const tunnelCtx = seal(tunnelRoom, tunnelMemory, 'seal');
assert.equal(tunnelCtx.summary.planning.perimeter.state, 'no_cut', 'a road through wall terrain is still an entrance');
assert.equal(tunnelMemory.layout.cells.filter((c) => c.type === 'rampart').length, 1);

const emptyPocket = room('W4N4', 8);
structure(emptyPocket, 'spawn', {}, 25, 25);
const northPocket = [[7,0],[7,1],[7,2],[7,3],[7,4],[7,5],[7,6],[8,6]];
const northLane = [[21,0],[21,1],[21,2],[21,3],[21,4],[21,5]];
const corridors = [...northPocket, ...northLane];
emptyPocket.getTerrain = () => ({
    get(x, y) {
        return corridors.some(([xx, yy]) => xx === x && yy === y) ||
            (x >= 18 && x <= 44 && y >= 5 && y <= 44) ? 0 : TERRAIN_MASK_WALL;
    }
});
const pocketLayout = { layout: { cells: [{ type: 'spawn', x: 25, y: 25 }] } };
const pocketCtx = seal(emptyPocket, pocketLayout, 'seal');
assert.equal(pocketCtx.summary.planning.perimeter.ramparts, 1, 'an isolated empty pocket needs no rampart');
assert.ok(!pocketLayout.layout.cells.some((p) => p.type === 'rampart' && p.x < 10));
pocketLayout.layout.cells.push({ type: 'extension', x: 8, y: 6 });
assert.equal(seal(emptyPocket, pocketLayout, 'seal').summary.planning.perimeter.ramparts, 2,
    'a planned work position makes a pocket relevant');

const transitRoom = room('W5N5', 8);
structure(transitRoom, 'spawn', {}, 25, 25);
const transit = [...northPocket, [8,5], [9,4], [10,4], [11,4], [12,4], [13,4], [14,4], [15,4], [16,4], [17,4]];
transitRoom.getTerrain = () => ({
    get: (x,y) => transit.some(([xx,yy]) => xx === x && yy === y) ||
        (x >= 18 && x <= 44 && y >= 5 && y <= 44) ? 0 : TERRAIN_MASK_WALL
});
const transitLayout = { layout: { cells: [{ type: 'spawn', x: 25, y: 25 }] } };
assert.equal(seal(transitRoom, transitLayout, 'seal').summary.planning.perimeter.ramparts, 1,
    'a pocket still counts as a transit corridor if it leads back into the work area');

const convergingRoom = room('W6N6', 8);
structure(convergingRoom, 'spawn', {}, 25, 25);
const entrance = new Set([
    '20,0', '20,1', '20,2', '24,0', '24,1', '24,2',
    '20,3', '21,3', '22,3', '23,3', '24,3', '22,4'
]);
convergingRoom.getTerrain = () => ({
    get: (x, y) => entrance.has(x + ',' + y) || (x >= 5 && x <= 44 && y >= 5 && y <= 44)
        ? 0 : TERRAIN_MASK_WALL
});
const convergingMemory = { layout: { cells: [{ type: 'spawn', x: 25, y: 25 }] } };
const innerSeal = seal(convergingRoom, convergingMemory, 'seal', 1).summary.planning.perimeter;
assert.equal(innerSeal.state, 'building', 'the one-rampart seal stays within the construction cap');
assert.deepEqual(convergingMemory.layout.perimeterPlan.cut, [4 * 50 + 22],
    'one inner rampart takes priority over denying more space with two outer ramparts');
const outerMemory = {
    layout: { cells: [{ type: 'spawn', x: 25, y: 25 }] },
    lifecycle: { excluded: [{ type: 'rampart', x: 22, y: 4 }], retired: {} }
};
const outerSeal = seal(convergingRoom, outerMemory, 'seal', 1).summary.planning.perimeter;
assert.equal(outerSeal.state, 'over_budget');
assert.deepEqual(outerMemory.layout.perimeterPlan.cut, [2 * 50 + 20, 2 * 50 + 24]);

const fortifiedFork = { layout: { cells: [{ type: 'spawn', x: 25, y: 25 }] } };
const forkCapped = seal(convergingRoom, fortifiedFork, 'fortify', 1).summary.planning.perimeter;
assert.equal(forkCapped.state, 'building', 'fortify can fall back to the one affordable gate');
assert.equal(forkCapped.threat.attackSlots, 9);
assert.equal(forkCapped.threat.withinLimits, false);
const forkOutward = seal(convergingRoom, fortifiedFork, 'fortify', 2).summary.planning.perimeter;
assert.deepEqual(fortifiedFork.layout.perimeterPlan.cut, [2 * 50 + 20, 2 * 50 + 24]);
assert.equal(forkOutward.threat.attackSlots, 1, 'two outer gates reduce the worst concentration');
assert.equal(forkOutward.threat.withinLimits, true);

function flankRoom(name, serviceable) {
    const r = room(name, 8);
    structure(r, 'spawn', {}, 14, 10);
    structure(r, 'tower', {}, 16, 9);
    r.controller.pos = new Position(15, 15, name);
    r.objects[FIND_SOURCES][0].pos = new Position(12, 15, name);
    const lane = new Set(['20,0', '20,1', '20,2', '19,3', '18,4', '17,5']);
    r.getTerrain = () => ({ get(x, y) {
        const flank = x >= 23 && x <= 25 && y <= (serviceable ? 3 : 5);
        const work = x >= 8 && y >= 5 && y <= 17 && x <= (serviceable ? 26 : 18);
        return flank || work || lane.has(x + ',' + y) ? 0 : TERRAIN_MASK_WALL;
    } });
    return r;
}

const isolatedFlank = flankRoom('W7N7', false);
const flankLayout = () => ({ layout: { cells: [{ type: 'spawn', x: 14, y: 10 }] } });
const isolatedPlan = flankLayout();
const flankNoAccess = seal(isolatedFlank, isolatedPlan, 'fortify', 4).summary.planning.perimeter;
assert.deepEqual(isolatedPlan.layout.perimeterPlan.cut, [3 * 50 + 19]);
assert.equal(flankNoAccess.threat.attackSlots, 2);
assert.equal(flankNoAccess.threat.healSlots, 5);
assert.equal(flankNoAccess.threat.withinLimits, false,
    'flank sites that a resident cannot reach from within the room are omitted');

const workableFlank = flankRoom('W8N8', true);
const workablePlan = flankLayout();
const sameCost = seal(workableFlank, workablePlan, 'fortify', 4, { perimeterExtraRamparts: 0 }).summary.planning.perimeter;
assert.equal(sameCost.ramparts, 1);
assert.equal(sameCost.threat.attackSlots, 2);
const reinforcedContext = seal(workableFlank, workablePlan, 'fortify', 4, { perimeterExtraRamparts: 3 });
const reinforced = reinforcedContext.summary.planning.perimeter;
assert.deepEqual(workablePlan.layout.perimeterPlan.cut, [2 * 50 + 20, 2 * 50 + 23, 2 * 50 + 24, 2 * 50 + 25]);
assert.equal(reinforced.threat.attackSlots, 2);
assert.equal(reinforced.threat.healSlots, 2);
assert.equal(reinforced.threat.withinLimits, true);
assert.ok(reinforcedContext.construction.rank('rampart', { x: 20, y: 2 }) <
    reinforcedContext.construction.rank('rampart', { x: 23, y: 2 }),
    'workers finish the work-area gate ahead of the supplemental flank');
workablePlan.lifecycle = { excluded: [{ type: 'rampart', x: 24, y: 2 }], retired: {} };
seal(workableFlank, workablePlan, 'fortify', 4, { perimeterExtraRamparts: 3 });
assert.ok(!workablePlan.layout.perimeterPlan.cut.includes(2 * 50 + 24),
    'an excluded position invalidates a cached tactical plan');
const relaxed = seal(workableFlank, workablePlan, 'fortify', 4, { perimeterHealLimit: 3 }).summary.planning.perimeter;
assert.equal(relaxed.ramparts, 1, 'a relaxed room threshold replans to the cheaper line');

const quietPocket = seal(emptyPocket, { layout: { cells: [{ type: 'spawn', x: 25, y: 25 }] } },
    'fortify', 8).summary.planning.perimeter;
assert.equal(quietPocket.ramparts, 1, 'a distant empty pocket stays open during fortification');
assert.equal(quietPocket.threat.withinLimits, true);

const disconnectedSpawns = flankRoom('W9N9', true);
const corridorTerrain = disconnectedSpawns.getTerrain();
disconnectedSpawns.getTerrain = () => ({ get: (x, y) =>
    (x >= 30 && x <= 33 && y >= 10 && y <= 14) ? 0 : corridorTerrain.get(x, y)
});
const distantSpawn = structure(disconnectedSpawns, 'spawn', {}, 31, 12);
const objects = disconnectedSpawns.objects[FIND_STRUCTURES];
objects.splice(objects.indexOf(distantSpawn), 1);
objects.unshift(distantSpawn);
assert.equal(seal(disconnectedSpawns, flankLayout(), 'fortify', 4).summary.planning.perimeter.ramparts, 4,
    'workers from any active Spawn may provide construction access');

const exposedAsset = room('W10N10', 8);
structure(exposedAsset, 'spawn', {}, 23, 8);
exposedAsset.controller.pos = new Position(18, 13, exposedAsset.name);
exposedAsset.objects[FIND_SOURCES][0].pos = new Position(20, 13, exposedAsset.name);
exposedAsset.getTerrain = () => ({ get: (x, y) => (x === 25 && y <= 6) ||
    (x >= 17 && x <= 23 && y >= 5 && y <= 15) ? 0 : TERRAIN_MASK_WALL
});
const nearWall = { layout: { cells: [{ type: 'spawn', x: 23, y: 8 }] } };
assert.equal(seal(exposedAsset, nearWall, 'seal').summary.planning.perimeter.ramparts, 0);
const protectedAsset = seal(exposedAsset, nearWall, 'fortify', 1).summary.planning.perimeter;
assert.deepEqual(nearWall.layout.perimeterPlan.cut, [2 * 50 + 25]);
assert.equal(protectedAsset.threat.assetAttackSlots, 0, 'a natural wall across the attack range is not protection');

roomStrategy.set('perimeterDefense', 'fortify', 'W8N8');
assert.equal(roomStrategy.set('perimeterExtraRamparts', 0, 'W8N8').values.perimeterExtraRamparts, 0);
assert.equal(roomStrategy.set('perimeterAttackLimit', 4, 'W8N8').values.perimeterAttackLimit, 4);
assert.equal(roomStrategy.set('perimeterHealLimit', 5, 'W8N8').values.perimeterHealLimit, 5);
assert.equal(roomStrategy.policy('W1N2').values.perimeterDefense, 'off');

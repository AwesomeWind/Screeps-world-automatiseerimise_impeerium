import assert from 'node:assert/strict';
import { reset, room, structure, creep, Position } from './world.mjs';
import { RoomEconomy } from '../room.js';
import { planCity } from '../city.js';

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

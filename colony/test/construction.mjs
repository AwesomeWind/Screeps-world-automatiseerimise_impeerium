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

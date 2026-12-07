import assert from 'node:assert/strict';
import { reset, room, structure, creep, Position } from './world.mjs';
import { RoomEconomy } from '../room.js';
import { planCity } from '../city.js';

reset();
const r = room('W1N1', 2);
structure(r, 'spawn', { energy: 300 }, 25, 25);
const workers = ['one', 'two'].map((name) =>
    creep(r, name, [WORK, WORK, CARRY, MOVE], { colony: { home: r.name, role: 'worker', working: true } })
);
const carrier = creep(r, 'carrier', [CARRY, MOVE], { colony: { home: r.name, role: 'hauler' } });
const site = (id, t, x, y) => ({
    id,
    structureType: t,
    pos: new Position(x, y, r.name),
    progress: 0,
    progressTotal: 300
});
r.objects[FIND_MY_CONSTRUCTION_SITES] = [site('project', 'container', 17, 16)];
const mem = { layout: { cells: [] } };
const policy = { buildSites: 3, reserveEnergy: 12000 };
const context = () => new RoomEconomy(r, [...workers, carrier], policy, mem, true);
let ctx = context();
assert.ok(ctx.roads, 'young room must track worker travel');
Game.time += 301;
mem.workerRoads.allowance = 6.5; // W49N42's measured 300-tick warmup in a maintenance-heavy room.
mem.workerRoads.heat = {
    1224: { controller: 4, build: 3, last: Game.time },
    1173: { controller: 3, build: 5, last: Game.time },
    1020: { controller: 0, build: 0, last: Game.time }
};
planCity((ctx = context()));
assert.ok(
    r.sites.some((s) => s.t === 'road' && s.x === 24 && s.y === 24),
    'start the shared approach by the spawn'
);
const road = site('paved', 'road', 24, 24);
assert.ok(mem.workerRoads.started && mem.workerRoads.allowance >= 300 && mem.workerRoads.allowance <= 900);
const initialSegment = [...mem.workerRoads.segment];
mem.workerRoads.segment = [];
mem.workerRoads.allowance = 0;
assert.deepEqual(
    ctx.roads.pickSegment(() => true, new Set()),
    [],
    'starter is granted only once'
);
mem.workerRoads.segment = initialSegment;
mem.workerRoads.allowance = 300;
r.objects[FIND_MY_CONSTRUCTION_SITES].push(road);
for (const w of workers) w.store.energy = 50;
ctx = context();
workers.forEach((w) => ctx.worker(w));
assert.equal(
    workers.filter((w) => w.intent?.args[0] === road).length,
    1,
    'only one worker is allocated to paving'
);
r.controller.ticksToDowngrade = 100;
ctx = context();
workers.forEach((w) => ctx.worker(w));
assert.ok(workers.every((w) => w.intent?.action === 'upgradeController'));
// One urgent repair has a capable responder. The other worker stays on useful work.
r.controller.ticksToDowngrade = 6000;
const cover = structure(r, 'rampart', {}, 25, 24);
Object.assign(cover, { hits: 1, hitsMax: 300000, ticksToDecay: 5 });
ctx = context();
workers.forEach((w) => ctx.worker(w));
assert.equal(workers.filter((w) => w.intent?.action === 'repair').length, 1);
// Controller events have no targetId; match the real room controller for a closed commute.
global.EVENT_BUILD = 4;
global.EVENT_UPGRADE_CONTROLLER = 9;
r.controller.id = 'ctrl';
const m = workers[0].memory.colony;
m.workerTrip = { job: 'ctrl', start: Game.time - 16, moved: true, refilled: true };
ctx.roads.settle({ event: 9, objectId: workers[0].id, data: { amount: 3 } });
assert.deepEqual(ctx.roads.state.window.byTarget.ctrl, { kind: 'controller', count: 1, ticks: 15 });
console.log('PASS shared worker approach, single road builder and controller rescue');
mem.workerRoads.segment = [];
delete mem.workerRoads.committed;
mem.workerRoads.allowance = 1500;
mem.traffic = { 916: { haulerSavings: 50, usefulVisits: 8, usefulSince: Game.time, last: Game.time } };
r.getTerrain = () => ({ get: (x, y) => (x === 18 && y === 16 ? TERRAIN_MASK_SWAMP : 0) });
assert.ok(
    context()
        .roads.pickSegment(() => true, new Set())
        .some((c) => c.x === 18 && c.y === 16),
    'use loaded hauler traffic even outside controller and worksite routes'
);
mem.workerRoads.segment = [];
mem.workerRoads.freightCredit = 0;
assert.equal(
    context()
        .roads.pickSegment(() => true, new Set())
        .some((c) => c.x === 18 && c.y === 16),
    false,
    'do not finance another swamp crossing solely from a busy construction queue'
);
const sourceId = r.find(FIND_SOURCES)[0].id;
structure(r, 'road', {}, 18, 16);
carrier.pos = new Position(18, 16, r.name);
carrier.store.energy = 50;
Game.time++;
carrier.memory.colony.loadedStep = {
    room: r.name,
    tick: Game.time - 1,
    key: 17 * 50 + 16,
    weight: 1,
    power: 2,
    source: sourceId,
    cargo: 50
};
planCity(context());
const credit = mem.workerRoads.freightCredit;
assert.ok(credit > 0, 'a settled loaded crossing earns the estimated saving');
Game.time++;
planCity(context());
assert.equal(mem.workerRoads.freightCredit, credit, 'standing on a road earns nothing');

mem.workerRoads.fundedFreightSite = 'first';
mem.workerRoads.freightCredit = 1500;
mem.workerRoads.segment = [];
mem.traffic = {
    917: { haulerSavings: 50, usefulVisits: 8, usefulSince: Game.time, last: Game.time, haulValue: 5 }
};
assert.ok(
    !context()
        .roads.pickSegment(() => true, new Set())
        .some((c) => c.x === 18 && c.y === 17),
    'past savings cannot authorize an unprofitable next crossing'
);
mem.workerRoads.segment = [];
mem.traffic[917].haulValue = 150;
assert.ok(
    context()
        .roads.pickSegment(() => true, new Set())
        .some((c) => c.x === 18 && c.y === 17),
    'allow a follow-up with a demonstrated payback'
);
mem.workerRoads.freightCredit = 0;

// A busy worksite and its adjacent segment must not spend a second swamp tile via a different queue.
mem.workerRoads.segment = [];
mem.workerRoads.allowance = 1500;
mem.workerRoads.fundedFreightSite = 'first';
mem.workerRoads.heat = { 1224: { build: 200, controller: 200, last: Game.time } };
mem.traffic = {};
r.getTerrain = () => ({ get: () => TERRAIN_MASK_SWAMP });
assert.deepEqual(
    context().roads.pickSegment(() => true, new Set()),
    [],
    'an unfunded swamp tile cannot sneak into the worker queue'
);
r.getTerrain = () => ({ get: (x) => (x < 24 ? TERRAIN_MASK_SWAMP : 0) });
assert.deepEqual(
    context()
        .roads.pickSegment(() => true, new Set())
        .map((p) => p.x),
    [24],
    'stop the segment at the boundary of an unfunded swamp'
);

import assert from 'node:assert/strict';
import { reset, room, structure, creep, Position } from './world.mjs';
import { RoomEconomy } from '../room.js';

reset();
const r = room('W4N2', 2),
    sp = structure(r, 'spawn', { energy: 300 }, 25, 25);
const cover = structure(r, 'rampart', {}, 25, 25);
Object.assign(cover, { hits: 49801, hitsMax: 300000, ticksToDecay: 70 });
const workers = ['paver', 'helper', 'other'].map((name, i) => {
    const c = creep(r, name, [WORK, WORK, CARRY, MOVE], {
        colony: { role: 'worker', home: r.name, working: true }
    });
    c.store.energy = 50;
    c.pos = new Position(25 + i, 24, r.name);
    return c;
});
const hauler = creep(r, 'hauler', [CARRY, MOVE], { colony: { role: 'hauler', home: r.name } });
const policy = { buildSites: 3, reserveEnergy: 12000 },
    mem = {};
function step(order = workers) {
    Game.time++;
    const ctx = new RoomEconomy(r, [...workers, hauler], policy, mem, true);
    for (const c of order) {
        delete c.intent;
        ctx.runResident(c);
    }
    ctx.upkeep?.finish();
    return ctx;
}
const repairing = () => workers.filter((c) => c.intent?.action === 'repair');
step();
assert.equal(repairing().length, 0, 'a minor decay to 49801 must not send workers back to the spawn');
cover.hits = 29000;
step();
assert.equal(repairing().length, 1);
cover.hits = 40500;
step([...workers].reverse());
assert.equal(repairing().length, 1, 'continue the open repair batch');
cover.hits = 50000;
step();
cover.hits = 49801;
step();
assert.equal(repairing().length, 0);
Game.time += 301;
mem.healthySince = 1;
const road = {
    id: 'trunk',
    my: true,
    structureType: 'road',
    pos: new Position(25, 24, r.name),
    progress: 120,
    progressTotal: 300
};
r.objects[FIND_MY_CONSTRUCTION_SITES] = [road];
mem.workerRoads.segment = [25 * 50 + 24];
mem.workerRoads.allowance = 300;
mem.workerRoads.site = road.id;
mem.workerRoads.builder = 'paver';
const builders = () => workers.filter((c) => c.intent?.action === 'build');
step([...workers].reverse());
assert.equal(builders().length, 2);
road.progress = 295;
step();
assert.equal(builders().length, 1, 'no assistant when the primary finishes this tick');
road.progress = 120;
workers[1].pos = workers[2].pos = new Position(40, 40, r.name);
step();
assert.equal(builders().length, 1, 'no speculative trip by a distant worker');
r.controller.ticksToDowngrade = 120;
step();
assert.ok(workers.every((c) => c.intent?.action === 'upgradeController'));
console.log('PASS peaceful rampart hysteresis, unique maintenance and productive on-site road help');

import assert from 'node:assert/strict';
import { reset, room, structure, creep, Position } from './world.mjs';
import { loop } from '../main.js';
reset();
const home = room('W49N41', 8),
    colony = room('W49N42', 1),
    remote = room('W48N41', 0, false);
Game.map.describeExits = (name) => (name === home.name ? { 1: colony.name, 3: remote.name } : {});
Game.gcl.level = 2;
home.energyAvailable = home.energyCapacityAvailable = 800;
structure(home, 'spawn', { energy: 300 });
structure(home, 'storage', { energy: 11951 });
const worker = creep(home, 'labor', [WORK, CARRY, MOVE]),
    haul = creep(home, 'haul', [CARRY, MOVE]);
const source = home.find(FIND_SOURCES)[0];
creep(home, 'miner', [WORK, CARRY, MOVE], { colony: { role: 'miner', home: home.name, source: source.id } });
const site = {
    id: 'foundation',
    structureType: 'spawn',
    pos: new Position(30, 25, colony.name),
    progress: 1600,
    progressTotal: 15000
};
colony.objects[FIND_MY_CONSTRUCTION_SITES] = [site];
colony.controller.ticksToDowngrade = 15213;
const step = () => {
    Game.time++;
    loop();
};
step();
Colony.set('workers', 1, home.name);
Colony.set('colonyTarget', colony.name, home.name);
Colony.set('colonyLimit', 1, home.name);
Colony.set('remoteLimit', 1, home.name);
const id = home.name + '/colony/' + colony.name;
Memory.colony.operations[id] = {
    id,
    home: home.name,
    kind: 'colony',
    target: colony.name,
    status: 'paused',
    reason: 'below_reserve'
};
Game.time += 30;
step();
const status = () => Colony.status(home.name);
assert.equal(
    Memory.colony.operations[id].status,
    'active',
    'owned outpost must retain existing authorization below the investment reserve'
);
assert.equal(status().canInvest, false);
assert.equal(status().spawn.role, 'pioneer');
assert.ok(!Object.values(Memory.colony.operations).some((o) => o.kind === 'remote' && o.status === 'active'));
assert.equal(Colony.status(colony.name).spawn.state, 'no_spawn');
assert.equal(Colony.status(colony.name).bootstrap.workersPresent, 0);
const p = creep(home, 'already-paid', [WORK, CARRY, MOVE], {
    colony: { role: 'pioneer', home: home.name, operation: id }
});
Game.cpu.bucket = 0;
step();
assert.equal(p.move.target.roomName, colony.name);
assert.equal(Colony.status(colony.name).bootstrap.enRoute, 1);
p.room = colony;
p.pos = site.pos;
home.objects[FIND_MY_CREEPS] = [worker, haul];
colony.objects[FIND_MY_CREEPS] = [p];
p.store.energy = 50;
step();
assert.equal(p.intent.action, 'build');
assert.equal(Colony.status(colony.name).bootstrap.workersPresent, 1);
colony.controller.ticksToDowngrade = 80;
step();
assert.equal(p.intent.action, 'upgradeController');
// Losing local haul capacity preempts new bootstrap hiring; an already deployed worker can stay.
delete Game.creeps.haul;
step();
assert.equal(status().spawn.role, 'hauler');
assert.equal(p.intent.action, 'upgradeController');
home.objects[FIND_HOSTILE_CREEPS] = [{ id: 'h', pos: worker.pos }];
step();
assert.equal(Memory.colony.operations[id].status, 'paused');
assert.equal(p.move.target.roomName, home.name);
home.objects[FIND_HOSTILE_CREEPS] = [];
colony.objects[FIND_HOSTILE_CREEPS] = [{ id: 'h2', pos: p.pos }];
step();
assert.equal(Memory.colony.operations[id].status, 'paused');
colony.objects[FIND_HOSTILE_CREEPS] = [];
Game.time += 60;
Colony.set('colonyLimit', 0, home.name);
step();
assert.equal(Memory.colony.operations[id].status, 'paused');
Colony.set('colonyLimit', 1, home.name);
delete Memory.colony.operations[id];
step();
assert.equal(Memory.colony.operations[id].status, 'active');
structure(colony, 'spawn');
step();
assert.equal(Memory.colony.operations[id].status, 'complete');
console.log(
    'PASS owned outpost continuity, minimum pioneer, transit and site counts, real emergency precedence, retreat and completion'
);

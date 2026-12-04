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
delete p.intent;
delete p.move;
step();
assert.equal(Memory.colony.operations[id].status, 'paused');
assert.equal(
    p.intent.action,
    'upgradeController',
    'the settler already in the safe owned room keeps it alive'
);
home.objects[FIND_HOSTILE_CREEPS] = [];
colony.objects[FIND_HOSTILE_CREEPS] = [{ id: 'h2', pos: p.pos }];
step();
assert.equal(Memory.colony.operations[id].status, 'paused');
colony.objects[FIND_HOSTILE_CREEPS] = [];
Game.time += 60;
Colony.set('colonyLimit', 0, home.name);
step();
assert.equal(Memory.colony.operations[id].status, 'active', 'closing new claims retains existing support');
Colony.set('colonyLimit', 1, home.name);
delete Memory.colony.operations[id];
step();
assert.equal(Memory.colony.operations[id].status, 'active');
structure(colony, 'spawn');
step();
assert.equal(Memory.colony.operations[id].reason, 'local_staffing');
for (const role of ['miner', 'hauler'])
    creep(colony, 'native-' + role, role === 'miner' ? [WORK, MOVE] : [CARRY, MOVE], {
        colony: { role, home: colony.name }
    });
step();
assert.equal(Memory.colony.operations[id].status, 'complete');
console.log(
    'PASS owned outpost continuity, minimum pioneer, transit and site counts, real emergency precedence, retreat and completion'
);

// Exercise the real operation queue and both spawns of a mature sponsor.
reset();
const sponsor = room('W1N1', 8);
const front = room('W1N2', 1);
Game.map.describeExits = (name) => (name === sponsor.name ? { 1: front.name } : {});
Game.gcl.level = 2;
sponsor.energyAvailable = sponsor.energyCapacityAvailable = 5000;
const first = structure(sponsor, 'spawn'),
    second = structure(sponsor, 'spawn');
structure(sponsor, 'storage', { energy: 90000 });
creep(sponsor, 'builder', [WORK, CARRY, MOVE]);
const driver = creep(sponsor, 'driver', [CARRY, MOVE]);
creep(sponsor, 'extractor', [WORK, MOVE], {
    colony: {
        role: 'miner',
        home: sponsor.name,
        source: sponsor.find(FIND_SOURCES)[0].id
    }
});
front.controller.ticksToDowngrade = 14000;
step();
Colony.set('workers', 1, sponsor.name);
Colony.set('colonyTarget', front.name, sponsor.name);
Colony.set('colonyLimit', 1, sponsor.name);
function spawnPair() {
    delete first.request;
    delete second.request;
    Memory.colony.rooms[sponsor.name].pending = [];
    step();
    return [first.request, second.request].filter(Boolean).map((r) => r.body.length);
}
Game.time += 30;
assert.deepEqual(
    spawnPair(),
    [7, 22],
    'dispatch a compact first responder and a plain-mobile construction worker'
);
const builderBody = second.request.body;
assert.deepEqual(
    [WORK, CARRY, MOVE].map((part) => builderBody.filter((p) => p === part).length),
    [5, 6, 11]
);
assert.equal(
    builderBody.reduce((cost, part) => cost + BODYPART_COST[part], 0),
    1350
);
front.controller.ticksToDowngrade = 200;
assert.deepEqual(spawnPair(), [7, 7], 'expensive bodies must not delay emergency relief');
front.controller.ticksToDowngrade = 14000;
sponsor.energyAvailable = 1000;
assert.deepEqual(spawnPair(), [7, 7], 'use remaining spawn energy without waiting for the large body');
sponsor.energyAvailable = 5000;
driver.ticksToLive = 50;
assert.deepEqual(spawnPair(), [7], 'keep the last idle spawn available for the next local replacement');
driver.ticksToLive = 1400;
sponsor.energyAvailable = 200;
assert.deepEqual(spawnPair(), [3], 'a rescue can leave immediately on the minimum useful budget');
sponsor.energyAvailable = 5000;
for (const [name, ttl] of [
    ['retiring-settler', 110],
    ['resident-settler', 500]
]) {
    const resident = creep(front, name, [WORK, WORK, WORK, CARRY, CARRY, MOVE, MOVE], {
        colony: { role: 'pioneer', home: sponsor.name, operation: sponsor.name + '/colony/' + front.name }
    });
    resident.ticksToLive = ttl;
}
assert.deepEqual(spawnPair(), [22], 'start the larger successor in time for its own incubation and trip');

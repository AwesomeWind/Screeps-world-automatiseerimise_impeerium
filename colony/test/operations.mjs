import assert from 'node:assert/strict';
import { reset, room, structure, creep, Position } from './world.mjs';
import { loop } from '../main.js';
reset();
const home = room('W1N1', 8),
    neighbor = room('W1N2', 0, false);
home.energyCapacityAvailable = 800;
home.energyAvailable = 800;
Game.map.describeExits = (name) => (name === home.name ? { 1: neighbor.name } : { 5: home.name });
structure(home, 'spawn');
structure(home, 'storage', { energy: 50000 });
creep(home, 'labor', [WORK, CARRY, MOVE]);
const haul = creep(home, 'haul', [CARRY, MOVE]);
loop();
Colony.set('remoteLimit', 1);
Game.time += 30;
loop();
const operations = () => Object.values(Memory.colony.operations);
const remote = operations().find((o) => o.kind === 'remote');
assert.ok(remote, 'sustained surplus must start a remote operation');
assert.equal(remote.status, 'active');
const homeSpawn = home.find(FIND_MY_SPAWNS)[0];
homeSpawn.spawning = { name: 'committed' };
Game.time++;
loop();
Game.time += 31;
loop();
assert.equal(Colony.status(home.name).canInvest, false);
assert.equal(remote.status, 'active', 'a busy spawn must not recall an already funded expedition');
homeSpawn.spawning = null;
Game.time++;
loop();
Game.time += 30;
loop();
const assignment = {
    colony: {
        role: 'prospector',
        home: home.name,
        operation: remote.id,
        source: neighbor.find(FIND_SOURCES)[0].id
    }
};
const miner = creep(neighbor, 'remoteMiner', [WORK, CARRY, MOVE], assignment);
Game.time++;
loop();
assert.equal(miner.intent.action, 'harvest');
const courier = creep(neighbor, 'courier', [CARRY, MOVE], {
    colony: { role: 'courier', home: home.name, operation: remote.id }
});
neighbor.objects[FIND_DROPPED_RESOURCES] = [
    { id: 'loose', resourceType: 'energy', amount: 80, pos: miner.pos }
];
Game.time++;
loop();
assert.equal(courier.intent.action, 'pickup');
courier.store.energy = 50;
Game.time++;
loop();
assert.equal(courier.move.target.roomName, home.name);
courier.room = home;
courier.pos = home.storage.pos;
Game.time++;
loop();
assert.equal(courier.intent.action, 'transfer');
const reserver = creep(neighbor, 'reserve', [CLAIM, MOVE], {
    colony: { role: 'reserver', home: home.name, operation: remote.id }
});
Game.time++;
loop();
assert.equal(reserver.intent.action, 'reserveController');
neighbor.objects[FIND_HOSTILE_CREEPS] = [{ pos: miner.pos }];
Game.time++;
loop();
assert.equal(remote.status, 'paused');
assert.equal(miner.move.target.roomName, home.name);
delete Game.rooms[neighbor.name];
Game.time += 55;
loop();
assert.equal(remote.status, 'paused', 'lost visibility must not clear a last-seen hostile');
Game.rooms[neighbor.name] = neighbor;
neighbor.objects[FIND_HOSTILE_CREEPS] = [];
Game.time += 60;
loop();
assert.equal(remote.status, 'active');
delete Game.creeps[haul.name];
Game.time++;
loop();
assert.equal(remote.status, 'paused');
assert.equal(Colony.status(home.name).spawn.role, 'hauler');
creep(home, 'replacement', [CARRY, MOVE]);
Game.time++;
loop();
Game.time += 30;
Colony.set('remoteLimit', 2);
Colony.set('colonyLimit', 1);
loop();
const colony = operations().find((o) => o.kind === 'colony' && o.status === 'active');
assert.ok(colony, 'expansion should prefer a claimable adjacent room');
const cl = creep(neighbor, 'claim', [CLAIM, MOVE], {
    colony: { role: 'claimer', home: home.name, operation: colony.id }
});
Game.time++;
loop();
assert.equal(cl.intent.action, 'claimController');
neighbor.controller.my = true;
neighbor.controller.level = 1;
neighbor.controller.owner = { username: 'me' };
Game.time++;
loop();
assert.equal(colony.status, 'active');
const spawnSite = { id: 'colony-foundation', pos: neighbor.controller.pos, structureType: 'spawn' };
neighbor.objects[FIND_MY_CONSTRUCTION_SITES] = [spawnSite];
const pioneer = creep(neighbor, 'settler', [WORK, CARRY, MOVE], {
    colony: { role: 'pioneer', home: home.name, operation: colony.id }
});
pioneer.store.energy = 50;
Game.time++;
loop();
assert.equal(pioneer.intent.action, 'build');
assert.equal(pioneer.intent.args[0], spawnSite);
structure(neighbor, 'spawn');
Game.time++;
loop();
assert.equal(colony.reason, 'local_staffing');
for (const role of ['miner', 'hauler'])
    creep(neighbor, 'native-' + role, role === 'miner' ? [WORK, MOVE] : [CARRY, MOVE], {
        colony: { role, home: neighbor.name }
    });
Game.time++;
loop();
assert.equal(colony.status, 'complete');
const hostile = room('W2N1', 4, false);
hostile.controller.owner = { username: 'enemy' };
hostile.objects[FIND_HOSTILE_STRUCTURES] = [
    { id: 'their-spawn', structureType: 'spawn', hits: 5000, pos: hostile.controller.pos }
];
Game.map.describeExits = (name) => (name === home.name ? { 3: hostile.name } : {});
Colony.set('raidLimit', 1);
Game.time++;
loop();
const raid = operations().find((o) => o.kind === 'raid');
assert.equal(raid.status, 'active');
const attacker = creep(hostile, 'attacker', [ATTACK, MOVE], {
    colony: { role: 'raider', home: home.name, operation: raid.id }
});
hostile.objects[FIND_HOSTILE_CREEPS] = [{ id: 'enemy', pos: attacker.pos }];
Game.time++;
loop();
assert.equal(attacker.intent.action, 'attack');
Colony.set('raidLimit', 0);
Game.time++;
loop();
assert.equal(attacker.move.target.roomName, home.name);
Colony.set('raidLimit', 1);
hostile.objects[FIND_HOSTILE_CREEPS] = [];
hostile.objects[FIND_HOSTILE_STRUCTURES] = [];
Game.time++;
loop();
assert.equal(raid.status, 'complete');
reset();
const homes = [room('W2N2', 8), room('W4N2', 8)];
const targets = [room('W2N3', 0, false), room('W4N3', 0, false)];
for (const base of homes) {
    base.energyCapacityAvailable = 800;
    structure(base, 'spawn');
    structure(base, 'storage', { energy: 60000 });
    creep(base, base.name + 'work', [WORK, CARRY, MOVE]);
    creep(base, base.name + 'haul', [CARRY, MOVE]);
}
Game.gcl.level = 5;
Game.map.describeExits = (name) =>
    Object.fromEntries(homes.flatMap((h, i) => (h.name === name ? [[1, targets[i].name]] : [])));
loop();
Colony.set('remoteLimit', 2);
Colony.set('colonyLimit', 1);
Game.time += 30;
loop();
assert.equal(
    operations().filter((o) => o.kind === 'colony' && o.status === 'active').length,
    1,
    'empire-wide colonization budget'
);
console.log('PASS remote start, work, retreat, resume, home recovery, colonization and game combat');
const scoutOp = {
    id: 'survey',
    kind: 'scout',
    target: targets[0].name,
    home: homes[0].name,
    status: 'complete'
};
Memory.colony.operations.survey = scoutOp;
const observer = creep(targets[0], 'observer', [MOVE], {
    colony: { home: homes[0].name, role: 'scout', operation: 'survey' }
});
observer.pos.y = 49;
Game.time++;
loop();
assert.equal(
    observer.move.target.roomName,
    targets[0].name,
    'observing scout must clear the border into the safe room'
);
// A single authorized destination stays binding after claim, construction and global resets.
const base = homes[0],
    destination = room('W3N2', 0, false);
Game.map.describeExits = (name) => (name === base.name ? { 1: targets[0].name, 3: destination.name } : {});
Colony.set('colonyTarget', destination.name, base.name);
assert.throws(() => Colony.set('colonyTarget', 'anywhere', base.name));
Game.time++;
loop();
assert.deepEqual(
    operations()
        .filter((o) => o.home === base.name && o.kind === 'colony' && o.status === 'active')
        .map((o) => o.target),
    [destination.name]
);
destination.controller.my = true;
destination.controller.owner = { username: 'me' };
destination.controller.level = 1;
Game.time++;
loop();
assert.ok(
    operations().some((o) => o.target === destination.name && o.kind === 'colony' && o.status === 'active')
);
structure(destination, 'spawn');
Game.time++;
loop();
assert.equal(Colony.expansion(base.name).used, 1);
for (const role of ['miner', 'hauler'])
    creep(destination, 'local-' + role, role === 'miner' ? [WORK, MOVE] : [CARRY, MOVE], {
        colony: { role, home: destination.name }
    });
Game.time++;
loop();
assert.equal(
    operations().filter((o) => o.home === base.name && o.kind === 'colony' && o.status === 'active').length,
    0
);

reset();
const guardHome = room('W49N41', 8);
const guardOutpost = room('W48N41', 0, false);
guardHome.energyAvailable = guardHome.energyCapacityAvailable = 1000;
const guardSpawn = structure(guardHome, 'spawn');
structure(guardHome, 'storage', { energy: 50000 });
creep(guardHome, 'guard-test-worker', [WORK, CARRY, MOVE]);
creep(guardHome, 'guard-test-hauler', [CARRY, MOVE]);
Game.map.describeExits = (name) => name === guardHome.name ? { 3: guardOutpost.name } : { 7: guardHome.name };
loop();
Colony.set('remoteLimit', 1, guardHome.name);
Colony.set('remoteGuardTarget', guardOutpost.name, guardHome.name);
assert.throws(() => Colony.set('remoteGuardTarget', 'overside', guardHome.name));
Game.time += 30;
loop();
const guardedMine = operations().find((o) => o.kind === 'remote' && o.target === guardOutpost.name);
assert.equal(guardedMine.status, 'active');
const workingProspector = creep(guardOutpost, 'guard-test-prospector', [WORK, MOVE], {
    colony: { role: 'prospector', home: guardHome.name, operation: guardedMine.id, source: guardOutpost.find(FIND_SOURCES)[0].id }
});
const workingCourier = creep(guardOutpost, 'guard-test-courier', [CARRY, MOVE], {
    colony: { role: 'courier', home: guardHome.name, operation: guardedMine.id }
});
workingCourier.store.energy = 30;
const intruder = { id: 'guard-test-intruder', pos: workingProspector.pos,
    body: [{ type: MOVE, hits: 100 }], hits: 100, hitsMax: 100 };
guardOutpost.objects[FIND_HOSTILE_CREEPS] = [intruder];
Game.time++;
loop();
const protection = operations().find((o) => o.kind === 'remote_guard');
assert.ok(protection, 'configured remote records a separate protection operation');
assert.equal(protection.reason, 'unarmed_intruder');
assert.equal(guardedMine.status, 'paused');
assert.equal(workingProspector.move.target.roomName, guardHome.name);
assert.equal(workingCourier.move.target.roomName, guardHome.name);

intruder.body.push({ type: ATTACK, hits: 100 });
Game.time++;
loop();
assert.equal(protection.status, 'active');
assert.equal(guardSpawn.request.memory.colony.operation, protection.id);
assert.ok(guardSpawn.request.body.includes(RANGED_ATTACK));
assert.ok(guardSpawn.request.body.filter((p) => p === MOVE).length >= guardSpawn.request.body.length / 2,
    'the remote guard can kite an unboosted melee opponent on plain terrain');
assert.equal(Colony.policy(guardHome.name).values.raidLimit, 0);
const protector = creep(guardOutpost, 'guard-test-protector', [RANGED_ATTACK, RANGED_ATTACK, RANGED_ATTACK, MOVE, MOVE, MOVE], {
    colony: { role: 'guard', home: guardHome.name, operation: protection.id }
});
protector.pos.x += 3;
Game.time++;
loop();
assert.deepEqual(protector.intent.args, [intruder]);
assert.equal(protector.intent.action, 'rangedAttack');

intruder.body.find((p) => p.type === ATTACK).hits = 0;
protector.intent = undefined;
Game.time++;
loop();
assert.equal(protection.reason, 'finishing_engagement');
assert.equal(protector.intent?.args[0], intruder,
    'a hit already committed against this intruder remains actionable after its weapon is disabled');
intruder.body.find((p) => p.type === ATTACK).hits = 100;
Game.time++;
loop();

protector.room = guardHome;
protector.pos = guardSpawn.pos;
delete Game.rooms[guardOutpost.name];
Game.time += 55;
loop();
assert.equal(protection.status, 'active', 'a committed guard can finish the trip after the miners lose vision');
assert.equal(protector.move.target.roomName, guardOutpost.name);
assert.equal(guardedMine.status, 'paused');
Game.rooms[guardOutpost.name] = guardOutpost;
protector.room = guardOutpost;
protector.pos = workingProspector.pos;

guardOutpost.objects[FIND_HOSTILE_CREEPS].push({ ...intruder, id: 'second-armed-intruder' });
protector.intent = undefined;
Game.time++;
loop();
assert.equal(protection.reason, 'threat_exceeds_guard');
assert.equal(protection.status, 'paused');
assert.equal(protector.intent, undefined);
assert.equal(protector.move.target.roomName, guardHome.name);
protector.room = guardHome;
protector.pos = new Position(49, 25, guardHome.name);
protector.move = undefined;
Game.time++;
loop();
assert.equal(protector.move?.target.roomName, guardHome.name, 'a recalled guard clears the home exit');
delete Game.rooms[guardOutpost.name];
Game.time += 55;
loop();
assert.equal(guardedMine.status, 'paused', 'stale hostile intel keeps miners at home');
assert.equal(protection.reason, 'intel_expired');
Game.rooms[guardOutpost.name] = guardOutpost;
guardOutpost.objects[FIND_HOSTILE_CREEPS] = [];
Game.time++;
loop();
assert.equal(guardedMine.status, 'active');
assert.equal(protection.status, 'complete');
console.log('PASS assigned outpost retreat, threat-sized guard dispatch, overload hold and safe reopening');

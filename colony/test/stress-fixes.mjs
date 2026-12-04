import assert from 'node:assert/strict';
import { reset, room, structure, creep } from './world.mjs';
import { RoomEconomy } from '../room.js';

reset();
const r = room('W1N1', 4);
const spawn = structure(r, 'spawn', { energy: 0 });
spawn.hits = spawn.hitsMax = 5000;
const enemy = creep(r, 'foe', [ATTACK, MOVE]);
r.objects[FIND_HOSTILE_CREEPS] = [enemy];
r.controller.safeModeAvailable = 1;
let shields = 0;
r.controller.activateSafeMode = () => {
    shields++;
    return OK;
};
const memory = {};
const miner = creep(r, 'survivor', [WORK, WORK, CARRY, MOVE], { colony: { role: 'miner', home: r.name } });
miner.store.energy = 50;
const ctx = (people = [miner]) =>
    new RoomEconomy(r, people, { reserveEnergy: 12000, buildSites: 3 }, memory, true);
ctx().defend();
assert.equal(shields, 0, 'hostile presence alone does not spend the charge');
Game.time++;
spawn.hits -= 600;
ctx().defend();
assert.equal(shields, 1, 'protect the only spawn taking damage with an empty defense');
structure(r, 'tower', { energy: 1000 }).attack = () => OK;
Game.time++;
spawn.hits -= 200;
ctx().defend();
assert.equal(shields, 1, 'a charged tower has time to defend the healthy spawn');
Game.time++;
spawn.hits = 300;
ctx().defend();
assert.equal(shields, 2, 'a charged tower cannot by itself justify ignoring a lethal damage rate');
r.controller.upgradeBlocked = 10;
ctx().defend();
assert.equal(shields, 2);
delete r.controller.upgradeBlocked;
spawn.hits = 20;
delete memory.spawnDefense;
const manual = ctx();
manual.policy.protectLastSpawn = false;
manual.defend();
assert.equal(shields, 2, 'respect the room override even when the next hit would be lethal');
ctx().defend();
assert.equal(shields, 3, 'an exposed spawn can be lost on the first observed attack tick');
r.controller.safeMode = 100;
ctx().defend();
assert.equal(shields, 3, 'never request a second charge during active safe mode');
r.controller.safeMode = 0;
r.objects[FIND_HOSTILE_CREEPS] = [];
r.controller.ticksToDowngrade = 80;
ctx().runResident(miner);
assert.equal(miner.intent?.action, 'upgradeController');
assert.equal(miner.memory.colony.role, 'miner');
r.controller.ticksToDowngrade = 2000;
ctx().runResident(miner);
assert.notEqual(miner.intent?.action, 'upgradeController');
r.controller.ticksToDowngrade = 80;
const helper = creep(r, 'replacement', [WORK, CARRY, MOVE], { colony: { role: 'worker', home: r.name } });
ctx([miner, helper]).runResident(miner);
assert.notEqual(
    miner.intent?.action,
    'upgradeController',
    'leave the mining duty intact when a worker can respond'
);
console.log('PASS last spawn protection and temporary cross-role rescue');

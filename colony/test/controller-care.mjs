import assert from 'node:assert/strict';
import { reset, room, structure, creep } from './world.mjs';
import { RoomEconomy } from '../room.js';

reset();
const r = room('W1N1', 8);
structure(r, 'spawn', { energy: 300 });
structure(r, 'tower', { energy: 1000 });
structure(r, 'storage', { energy: 9000 });
const site = {
    id: 'lab-site',
    structureType: 'lab',
    pos: r.controller.pos,
    progress: 20,
    progressTotal: 50000
};
r.objects[FIND_MY_CONSTRUCTION_SITES] = [site];
const members = ['worker', 'worker', 'miner', 'hauler'].map((role, i) =>
    creep(r, role + i, [WORK, CARRY, MOVE], { colony: { role, home: r.name } })
);
members[0].pos = r.controller.pos;
members[0].store.energy = 5;
const memory = { healthySince: -50 };
const context = (left, access = true) => {
    r.controller.ticksToDowngrade = left;
    return new RoomEconomy(r, members, { workers: 2, reserveEnergy: 12000, buildSites: 3 }, memory, access);
};
assert.equal(context(146000).summary.controllerCare?.state, 'standby');
let ctx = context(104999);
ctx.worker(members[0]);
assert.equal(
    members[0].intent?.action,
    'upgradeController',
    'one partly loaded worker can preempt construction'
);
assert.equal(ctx.summary.controllerCare.worker, members[0].name);
members[0].store.energy = 0;
ctx = context(105100);
ctx.worker(members[0]);
assert.equal(members[0].intent?.action, 'withdraw');
assert.equal(members[0].intent?.args[0], r.storage);
members[0].store.energy = 5;
assert.equal(context(107000).summary.controllerCare.state, 'maintaining');
assert.equal(context(110000).summary.controllerCare.state, 'standby');
memory.energyFlow.lastWindow = {
    start: Game.time - 300,
    end: Game.time,
    stockIn: 200,
    previousStockIn: 1800,
    netStock: -400
};
assert.equal(context(122000).summary.controllerCare.reason, 'income_loss');
r.controller.upgradeBlocked = 5;
assert.equal(context(122010).summary.controllerCare.state, 'upgrade_blocked');
delete r.controller.upgradeBlocked;
r.objects[FIND_HOSTILE_CREEPS] = [{ pos: members[0].pos }];
assert.equal(context(122000).summary.controllerCare.state, 'under_attack');
r.objects[FIND_HOSTILE_CREEPS] = [{ pos: r.find(FIND_SOURCES)[0].pos }];
assert.equal(
    context(2900).summary.controllerCare.worker,
    members[0].name,
    'a loaded worker already at the controller can prevent imminent downgrade during a distant attack'
);
r.objects[FIND_HOSTILE_CREEPS] = [{ pos: members[0].pos }];
assert.equal(context(2900).summary.controllerCare.worker, undefined, 'never send the caretaker into melee');
const idle = context(2900);
idle.sites = [];
idle.fillTarget = () => null;
idle.construction.siteFor = () => undefined;
members[0].intent = undefined;
members[0].memory.colony.working = true;
idle.worker(members[0]);
assert.notEqual(
    members[0].intent?.action,
    'upgradeController',
    'the idle fallback must also respect a nearby attacker'
);
r.objects[FIND_HOSTILE_CREEPS] = [];
assert.equal(context(122000).summary.controllerCare.reason, 'recent_attack');
assert.equal(context(122000, false).summary.controllerCare.state, 'no_access');
assert.equal(context(130000).summary.controllerCare.state, 'standby');
delete memory.controllerCare.lastThreat;
memory.energyFlow.lastWindow = {
    start: Game.time - 300,
    end: Game.time,
    stockIn: 900,
    netStock: 0,
    harvested: 500,
    previousHarvested: 2800
};
assert.equal(
    context(124000).summary.controllerCare.reason,
    'income_loss',
    'a stockpile can temporarily mask a drop in mining'
);
// The assigned creep can be alive but unable to reach energy because of traffic.
delete memory.controllerCare;
ctx = context(104950);
const stalled = ctx.summary.controllerCare.worker;
Game.time += 80;
members[1].store.energy = 20;
ctx = context(104870);
assert.notEqual(ctx.summary.controllerCare.worker, stalled, 'rotate an assignment with no settled renewal');
assert.equal(ctx.summary.controllerCare.state, 'maintaining');
members.splice(1);
r.energyAvailable = 50;
r.storage.store.energy = 0;
assert.equal(
    context(90000).summary.controllerCare.state,
    'restoring_spawn',
    'keep the last worker on economic recovery'
);
r.controller.level = 7;
assert.equal(context(50000).summary.controllerCare, undefined);
console.log('PASS RCL8 controller buffer, falling income, attack, block, access and release');

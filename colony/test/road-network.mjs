import assert from 'node:assert/strict';
import { reset, room, creep, structure, Position } from './world.mjs';
import { RoomEconomy } from '../room.js';
import { planCity } from '../city.js';
import { manageRoadRemoval } from '../road-removal.js';
import { Strategy } from '../policy.js';
import { act } from '../logistics.js';

reset();
const strategy = new Strategy({ active: 'develop', custom: {}, overrides: {}, rooms: {} });
assert.equal(strategy.policy('W3N4').values.roadRemoval, 'auto');
strategy.set('roadRemoval', 'remove', 'W3N4');
assert.equal(strategy.policy('W5N5').values.roadRemoval, 'auto');
assert.throws(() => strategy.set('roadRemoval', 'all'));
assert.throws(() => strategy.set('buildingRemoval', 'remove'));
const r = room('W3N4', 4);
structure(r, 'spawn', {}, 25, 25);
CONTROLLER_STRUCTURES.road[4] = 2500;
r.find(FIND_SOURCES)[0].pos = new Position(21, 20, r.name);
const memory = { layout: { cells: [] } };
Memory.colony = { rooms: { [r.name]: memory } };
const policy = { workers: 2, reserveEnergy: 12000, buildSites: 3 };
const unit = creep(r, 'cart', [CARRY, MOVE], { colony: { home: r.name, role: 'hauler' } });
unit.store.energy = 50;
const miner = creep(r, 'miner', [WORK, MOVE], { colony: { home: r.name, role: 'miner' } });
const ctx = () => new RoomEconomy(r, [unit, miner], policy, memory, true);
for (let n = 24; n >= 16; n--) {
    structure(r, 'road', {}, n, n);
    if (n !== 21) memory.layout.cells.push({ type: 'road', x: n, y: n });
}
const bypass = structure(r, 'road', {}, 23, 24);
const k = 23 * 50 + 24;
memory.traffic = {
    [k]: { visits: 100, last: Game.time },
    [22 * 50 + 23]: { usefulVisits: 8, usefulSince: Game.time, last: Game.time, visits: 100 }
};
planCity(ctx());
assert.equal(r.sites.length, 0, 'a connected trunk is not widened by passing traffic');
assert.ok(memory.network.bypass.includes(k));
assert.ok(memory.network.protectedTiles.includes(21 * 50 + 21), 'an off-plan bridge is protected');
unit.transfer = () => ERR_NOT_IN_RANGE;
const target = { id: 'store', pos: new Position(18, 18, r.name) };
act(unit, 'transfer', target, RESOURCE_ENERGY);
assert.equal(unit.move.opts.costCallback, undefined, 'active traffic keeps normal route costs');
memory.roadAudit.retiring = [k];
policy.roadRemoval = 'decay';
Game.time++;
act(unit, 'transfer', target, RESOURCE_ENERGY);
assert.equal(typeof unit.move.opts.costCallback, 'function');
const costs = new Map([[k, 1]]);
unit.move.opts.costCallback(r.name, {
    get: (x, y) => costs.get(x * 50 + y),
    set: (x, y, v) => costs.set(x * 50 + y, v)
});
assert.equal(costs.get(k), 2, 'a backup lane stays passable at a small extra cost');
Game.time++;
act(unit, 'transfer', target, RESOURCE_ENERGY);
assert.equal(unit.move.opts.reusePath, 0, 'a blocked carrier can immediately reroute');
assert.equal(unit.move.opts.costCallback, undefined);
delete policy.roadRemoval;
Object.assign(bypass, { hits: 100, hitsMax: 5000, ticksToDecay: 1 });
unit.pos = new Position(28, 28, r.name);
for (let i = 0; i < 3030; i++) {
    Game.time++;
    const current = ctx();
    if (i % 25 === 0) planCity(current);
}
assert.ok(memory.roadAudit.lastUse[k] <= Game.time - 3000);
assert.ok(memory.planning.network.quiet.includes(k));
Game.time++;
assert.ok(ctx().repairGoal(bypass) > 0, 'retirement is opt-in');
policy.retireRoads = true;
for (let i = 0; i < 26; i++) {
    Game.time++;
    planCity(ctx());
}
Game.time++;
assert.equal(ctx().repairGoal(bypass), 0);
r.objects[FIND_STRUCTURES] = r.find(FIND_STRUCTURES).filter((s) => s.pos.x !== 21 || s.pos.y !== 21);
Game.time++;
assert.ok(ctx().repairGoal(bypass) > 0, 'a lost bridge suspends retirement immediately');
structure(r, 'road', {}, 21, 21);
unit.pos = bypass.pos;
Game.time++;
assert.ok(ctx().repairGoal(bypass) > 0, 'renewed traffic re-enables repair');
assert.equal(memory.roadAudit.lastUse[k], Game.time);
policy.retireRoads = false;
policy.roadRemoval = 'observe';
unit.pos = new Position(28, 28, r.name);
let calls = 0;
bypass.destroy = () => {
    calls++;
    return OK;
};
function advance(ticks) {
    for (let i = 0; i < ticks; i++) {
        Game.time++;
        planCity(ctx());
    }
}
advance(1050);
assert.equal(calls, 0);
assert.equal(memory.planning.network.removal.candidate, k);
const flat = r.getTerrain;
r.getTerrain = () => ({ get: () => TERRAIN_MASK_SWAMP });
advance(30);
assert.equal(memory.planning.network.removal.candidate, undefined, 'do not actively destroy swamp roads');
advance(2000);
assert.equal(
    memory.planning.network.removal.candidate,
    undefined,
    'idle swamp routes stay eligible only for decay'
);
r.getTerrain = flat;
policy.roadRemoval = 'remove';
r.objects[FIND_HOSTILE_CREEPS] = [{ pos: bypass.pos }];
advance(30);
assert.equal(calls, 0, 'no removal during alerts');
r.objects[FIND_HOSTILE_CREEPS] = [];
r.controller.ticksToDowngrade = 50;
advance(30);
assert.equal(calls, 0, 'pause removal for controller recovery');
r.controller.ticksToDowngrade = 10000;
Game.time += 2;
advance(30);
assert.equal(calls, 0, 'reset after interrupted observation');
advance(1050);
assert.equal(calls, 1);
assert.equal(memory.planning.network.removal.last.outcome, 'unconfirmed', 'OK alone is not settlement');
assert.equal(memory.roadRemoval.removed, 0);
advance(550);
assert.equal(calls, 1, 'never replay an unconfirmed deletion');
// Income must be from a full post-removal window. A cached low or incomplete window holds the next tile.
const auditRemoval = (start, stockIn) => {
    const current = ctx();
    memory.energyFlow.lastWindow = { start, stockIn };
    const report = { network: {}, placed: 0 };
    manageRoadRemoval(current, report);
    return report.network.removal;
};
const removedAt = Game.time - CREEP_LIFE_TIME - 10;
memory.roadRemoval.last = { tick: Game.time - 700, stockIn: 1000, outcome: 'removed' };
Game.time++;
assert.equal(
    auditRemoval(Game.time - 400, 1200).candidate,
    undefined,
    'limit removal to one per creep lifetime'
);
memory.roadRemoval.last = { tick: removedAt, stockIn: 1000, outcome: 'removed' };
Game.time++;
assert.equal(auditRemoval(removedAt - 10, 1100).hold, 'check_income');
Game.time++;
assert.equal(auditRemoval(removedAt + 1, 700).hold, 'check_income');
assert.equal(calls, 1);
policy.roadRemoval = 'disabled';
Game.time++;
assert.equal(auditRemoval(removedAt + 1, 1200).candidate, undefined);
assert.equal(calls, 1);
policy.roadRemoval = strategy.policy('W5N5').values.roadRemoval;
Game.time++;
assert.equal(auditRemoval(removedAt + 1, 1200).hold, 'below_reserve');
assert.equal(calls, 1);
policy.reserveEnergy = 0;
memory.surplusSince = Game.time - 50;
Game.time++;
const original = bypass.id;
bypass.destroy = () => {
    calls++;
    r.objects[FIND_STRUCTURES] = r.find(FIND_STRUCTURES).filter((o) => o.id !== original);
    return OK;
};
assert.equal(auditRemoval(removedAt + 1, 1200).last.outcome, 'pending');
Game.time++;
assert.equal(auditRemoval(removedAt + 1, 1200).last.outcome, 'removed');
assert.equal(memory.roadRemoval.removed, 1);
assert.equal(calls, 2);
const young = room('W5N5', 1);
structure(young, 'spawn', {}, 25, 25);
young.getTerrain = () => ({ get: (x, y) => (x === 23 && y === 23 ? TERRAIN_MASK_SWAMP : 0) });
const seed = {};
planCity(new RoomEconomy(young, [], policy, seed, true));
assert.equal(seed.network.starter, 23 * 50 + 23, 'predict the swamp crossing before the first loaded trip');
assert.ok(!young.sites.some((s) => s.t === 'road'), 'leave the slot free while workers focus on RCL 2');
console.log('PASS main corridor, no heat-only bypass, rerouting and conditional retirement');

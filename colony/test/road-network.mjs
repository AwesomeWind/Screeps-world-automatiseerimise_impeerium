import assert from 'node:assert/strict';
import { reset, room, creep, structure, Position } from './world.mjs';
import { RoomEconomy } from '../room.js';
import { planCity } from '../city.js';
import { act } from '../logistics.js';

reset();
const r = room('W3N4', 4);
structure(r, 'spawn', {}, 25, 25);
CONTROLLER_STRUCTURES.road[4] = 2500;
r.find(FIND_SOURCES)[0].pos = new Position(21, 20, r.name);
const memory = { layout: { cells: [] } };
Memory.colony = { rooms: { [r.name]: memory } };
const policy = { workers: 2, reserveEnergy: 12000, buildSites: 3 };
const unit = creep(r, 'cart', [CARRY, MOVE], { colony: { home: r.name, role: 'hauler' } });
unit.store.energy = 50;
const ctx = () => new RoomEconomy(r, [unit], policy, memory, true);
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
const young = room('W5N5', 1);
structure(young, 'spawn', {}, 25, 25);
young.getTerrain = () => ({ get: (x, y) => (x === 23 && y === 23 ? TERRAIN_MASK_SWAMP : 0) });
const seed = {};
planCity(new RoomEconomy(young, [], policy, seed, true));
assert.equal(seed.network.starter, 23 * 50 + 23, 'predict the swamp crossing before the first loaded trip');
assert.ok(!young.sites.some((s) => s.t === 'road'), 'leave the slot free while workers focus on RCL 2');
console.log('PASS main corridor, no heat-only bypass, rerouting and conditional retirement');

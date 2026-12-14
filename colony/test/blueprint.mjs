import assert from 'node:assert/strict';
import { reset, room, structure, Position } from './world.mjs';
import { RoomEconomy } from '../room.js';
import { loop } from '../main.js';

function setup(width) {
    reset();
    const r = room('W4N4', 8);
    structure(r, 'spawn', { energy: 300 }, 25, 25);
    r.getTerrain = () => ({ get: (x, y) => (y !== 25 && x % 5 >= width ? TERRAIN_MASK_WALL : 0) });
    return r;
}
function layout(r) {
    return Memory.colony.rooms[r.name].layout;
}
function labs(r) {
    return layout(r).cells.filter((c) => c.type === 'lab');
}
let r = setup(2);
loop();
assert.equal(labs(r).length, 3, 'narrow room must receive a reaction-capable fallback group');
assert.equal(Colony.status(r.name).planning.blueprint.missing.lab, 7);
assert.equal(layout(r).audit.reactionOutputs, 1);
assert.ok(
    Colony.status(r.name)
        .planning.blueprint.services.filter((s) => s.type === 'lab')
        .every((s) => s.steps !== null)
);
r = setup(3);
// Three-wide strips with cross aisles allow a rotated cluster to be serviced from both sides.
r.getTerrain = () => ({ get: (x, y) => (x % 6 >= 3 && y % 5 !== 0 ? TERRAIN_MASK_WALL : 0) });
loop();
assert.equal(labs(r).length, 10, 'rotate the full cluster into a three-wide strip');
assert.equal(layout(r).audit.reactionOutputs, 8);
r = setup(2);
loop();
const [existing] = labs(r);
structure(r, 'lab', {}, existing.x, existing.y);
layout(r).cells = layout(r).cells.filter((c) => c.type !== 'lab');
Game.time += 25;
loop();
assert.equal(labs(r).length, 3);
assert.ok(labs(r).some((c) => c.x === existing.x && c.y === existing.y));
r = setup(5);
r.getTerrain = () => ({ get: (x, y) => (x === 27 && y !== 0 ? TERRAIN_MASK_WALL : 0) });
loop();
layout(r).cells.push({ type: 'terminal', x: 36, y: 28 });
Game.time += 25;
loop();
const audit = Colony.status(r.name).planning.blueprint;
assert.ok(audit.services.some((s) => s.type === 'terminal' && s.x === 36 && s.steps === null));
assert.ok(audit.services.some((s) => s.type === 'controller' && Number.isInteger(s.steps)));
Game.time += 25;
loop();
assert.equal(layout(r).audit.tick, audit.tick, 'reuse the audit when the layout and obstacles are unchanged');

function blockedWarehouse(locked) {
    reset();
    CONTROLLER_STRUCTURES.link = { 5: 2, 6: 3 };
    const room42 = room('W49N42', 5);
    room42.controller.pos = new Position(43, 41, room42.name);
    room42.find(FIND_SOURCES)[0].pos = new Position(27, 23, room42.name);
    structure(room42, 'spawn', { energy: 300 }, 33, 32);
    structure(room42, 'storage', { energy: 20000 }, 34, 35);
    structure(room42, 'container', { energy: 100 }, 28, 23);
    const roads = [34, 35, 36].map(y => structure(room42, 'road', {}, 35, y));
    const labSlots = [[32,35], [33,35], [31,34], [32,34], [33,34], [34,34], [31,36], [32,36], [33,36], [34,36]];
    if (locked) for (const [x,y] of labSlots.filter(([x]) => x >= 33)) structure(room42, 'extension', {}, x, y);
    loop();
    const cells = [
        { type: 'spawn', x: 33, y: 32 }, { type: 'storage', x: 34, y: 35 }, { type: 'container', x: 28, y: 23 },
        ...roads.map(o => ({ type: 'road', x: o.pos.x, y: o.pos.y })),
        ...labSlots.map(([x,y]) => ({ type: 'lab', x, y }))
    ];
    Memory.colony.rooms[room42.name].layout = { cells, linkPlanRevision: 3, linkLevel: 5 };
    Memory.colony.rooms[room42.name].network.protectedTiles = [34, 35, 36].map(y => 35 * 50 + y);
    Game.time += 25;
    loop();
    return room42;
}

r = blockedWarehouse(false);
const repaired = layout(r);
const checkedAt = repaired.audit.tick;
const links = repaired.cells.filter(c => c.type === 'link');
assert.equal(links.length, 2, 'a future Lab must yield to a working RCL5 Link pair');
assert.equal(labs(r).length, 10, 'the displaced Lab receives a replacement pad');
assert.ok(repaired.audit.reactionOutputs >= 1);
assert.ok(repaired.audit.linkPlan.distributorStand && repaired.audit.linkPlan.sources[0].minerStand);
const stand = repaired.audit.linkPlan.distributorStand;
assert.notEqual(stand.x, 35, 'the distributor must have a reserved work tile off the protected road');
assert.ok(!labs(r).some(p => p.x === stand.x && p.y === stand.y));
assert.deepEqual(repaired.cells.filter(c => c.type === 'road').map(c => [c.x,c.y]), [[35,34], [35,35], [35,36]]);
Game.time += 25;
loop();
assert.equal(layout(r).audit.tick, checkedAt);
assert.deepEqual(layout(r).cells.filter(c => c.type === 'link'), links);
for (const p of links) structure(r, 'link', {}, p.x, p.y);
const memory = Memory.colony.rooms[r.name];
memory.network.protectedTiles = [34, 35, 36].map(y => 35 * 50 + y);
r.controller.level = 6;
for (const p of labs(r).slice(0, 3)) structure(r, 'lab', {}, p.x, p.y);
const operational = new RoomEconomy(r, [], { specialists: true, reserveEnergy: 12000 }, memory, true);
assert.deepEqual({ x: operational.links.station.x, y: operational.links.station.y }, stand,
    'the distributor uses the same reserved, accessible work tile after the first Labs are installed');

r = blockedWarehouse(false);
const revised = layout(r).audit;
const previousStand = revised.linkPlan.distributorStand;
Memory.colony.rooms[r.name].network.protectedTiles.push(previousStand.x * 50 + previousStand.y);
Game.time += 25;
loop();
assert.ok(layout(r).audit.tick > revised.tick, 'a station adopted by a protected path invalidates the saved Link layout');
assert.notDeepEqual(layout(r).audit.linkPlan.distributorStand, previousStand);

r = blockedWarehouse(true);
const limited = layout(r);
assert.equal(limited.audit.linkPlan.status, 'blocked');
assert.equal(limited.audit.linkPlan.reason, 'warehouse_link_conflict');
assert.ok(limited.audit.linkPlan.blockers.some(p => p.type === 'extension' && !p.movable));
assert.equal(limited.cells.filter(c => c.type === 'link').length, 0);

console.log('PASS rotated and compact labs, legacy anchors and disconnected blueprint services');

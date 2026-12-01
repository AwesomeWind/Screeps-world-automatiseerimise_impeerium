import assert from 'node:assert/strict';
import { reset, room, structure, Position } from './world.mjs';
import { loop } from '../main.js';
reset();
const r = room('W2N2', 2);
structure(r, 'spawn');
loop();
assert.ok(
    r.sites.some((s) => s.t === 'extension'),
    'RCL2 needs extension sites'
);
const first = r.sites.find((s) => s.t === 'extension');
structure(r, 'container', {}, first.x, first.y);
r.sites = [];
Game.time += 100;
loop();
assert.ok(r.sites.every((s) => s.x !== first.x || s.y !== first.y));
assert.ok(Colony.status(r.name).planning.conflicts.some((s) => s.x === first.x && s.y === first.y));
const outpost = room('W2N3', 1);
Game.time++;
loop();
assert.ok(
    outpost.sites.some((s) => s.t === 'spawn'),
    'claimed room needs a spawn project'
);
const labRoom = room('W3N3', 8);
structure(labRoom, 'spawn');
loop();
assert.ok(Memory.colony.rooms[labRoom.name].layout.cells.filter((c) => c.type === 'lab').length >= 3);
assert.ok(Memory.colony.rooms[labRoom.name].layout.cells.some((c) => c.type === 'road'));
// Loaded trips through an unplanned corridor should earn a road. Standing still must not.
const { creep } = await import('./world.mjs');
const runner = creep(labRoom, 'runner', [CARRY, MOVE]);
runner.store.energy = 50;
for (let i = 0; i < 32; i++) {
    runner.pos = new Position(8 + (i % 2), 8, labRoom.name);
    Game.time++;
    loop();
}
assert.ok(Colony.status(labRoom.name).planning.trafficRoads > 0);
console.log('PASS progressive city, occupied tiles, colony spawn, lab layout and roads');

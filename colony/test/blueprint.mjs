import assert from 'node:assert/strict';
import { reset, room, structure } from './world.mjs';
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
console.log('PASS rotated and compact labs, legacy anchors and disconnected blueprint services');

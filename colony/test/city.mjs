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
assert.ok(
    !Memory.colony.rooms[r.name].layout.cells.some(
        (c) => c.type === 'extension' && c.x === first.x && c.y === first.y
    )
);
assert.equal(Memory.colony.rooms[r.name].layout.cells.filter((c) => c.type === 'extension').length, 60);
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
// Repeated detours outside a service route are telemetry only.
const { creep } = await import('./world.mjs');
const runner = creep(labRoom, 'runner', [CARRY, MOVE]);
runner.store.energy = 50;
for (let i = 0; i < 32; i++) {
    runner.pos = new Position(8 + (i % 2), 8, labRoom.name);
    Game.time++;
    loop();
}
assert.equal(Colony.status(labRoom.name).planning.trafficRoads, 0);
assert.ok(!labRoom.sites.some(s=>s.t==='road' && s.x===8 && s.y===8));
const observed = Memory.colony.rooms[labRoom.name].traffic;
assert.ok(!observed[408].usefulVisits, 'full-speed loaded hauler on plains earns no movement bonus');
const slow = creep(labRoom, 'slow', [WORK, WORK, CARRY, MOVE]);
slow.store.energy = 50;
for (let i = 0; i < 20; i++) {
    slow.pos = new Position(12 + (i % 2), 12, labRoom.name);
    Game.time++;
    loop();
}
const hot = observed[612];
assert.equal(hot.usefulVisits, 8, 'recurring slow loaded crossings qualify for road priority');
Game.time += 301;
slow.pos = new Position(13, 12, labRoom.name);
loop();
Game.time++;
slow.pos = new Position(12, 12, labRoom.name);
loop();
assert.equal(observed[612].usefulVisits, 1, 'expired crossings are not carried forward');
console.log('PASS progressive city, occupied tiles, colony spawn, lab layout and roads');

// Shard3 legacy blueprint, including a legitimate terminal/road overlap and an active spawn site.
const live = room('W49N41', 8);
const blocked = [
    ['spawn', 33, 25],
    ['extension', 30, 22],
    ['extension', 28, 26],
    ['extension', 27, 21],
    ['extension', 29, 21],
    ['extension', 31, 21],
    ['tower', 28, 22],
    ['tower', 29, 27],
    ['factory', 27, 25]
];
const cell = ([type, x, y]) => ({ type, x, y });
const fixed = [
    ['spawn', 30, 24],
    ['spawn', 27, 27],
    ['terminal', 32, 24],
    ['lab', 34, 26]
].map(cell);
const covered = [
    ['rampart', 33, 25],
    ['rampart', 28, 22],
    ['rampart', 29, 27]
].map(cell);
structure(live, 'spawn', {}, 30, 24);
structure(live, 'terminal', {}, 32, 24);
structure(live, 'road', {}, 32, 24);
for (const [, x, y] of blocked) structure(live, 'road', {}, x, y);
structure(live, 'rampart', {}, 27, 25);
live.objects[FIND_MY_CONSTRUCTION_SITES] = [
    { structureType: 'spawn', my: true, pos: new Position(27, 27, live.name) }
];
const legacy = [...fixed, ...blocked.map(cell), ...covered];
const saved = (Memory.colony.rooms[live.name] = { layout: { cells: JSON.parse(JSON.stringify(legacy)) } });
loop();
const cells = saved.layout.cells;
for (const [type, x, y] of blocked)
    assert.ok(!cells.some((c) => c.type === type && c.x === x && c.y === y), type + ' left on road');
for (const c of fixed) assert.ok(cells.some((p) => p.type === c.type && p.x === c.x && p.y === c.y));
for (const type of new Set(legacy.filter((c) => c.type !== 'rampart').map((c) => c.type)))
    assert.equal(cells.filter((c) => c.type === type).length, legacy.filter((c) => c.type === type).length);
assert.deepEqual(
    cells.filter((c) => c.type === 'rampart').map((c) => [c.x, c.y]),
    [[30, 24], [32, 24]],
    'covers follow the physical spawn and terminal'
);
const stable = JSON.stringify(cells);
Game.time += 25;
loop();
assert.equal(JSON.stringify(saved.layout.cells), stable);
// Fresh planning must keep a road under a rampart and an unfinished road in the transport network.
const fresh = room('W8N8', 8);
structure(fresh, 'spawn');
const pads = Memory.colony.rooms[labRoom.name].layout.cells.filter((c) => c.type === 'extension').slice(0, 2);
structure(fresh, 'road', {}, pads[0].x, pads[0].y);
structure(fresh, 'rampart', {}, pads[0].x, pads[0].y);
fresh.objects[FIND_MY_CONSTRUCTION_SITES] = [
    { structureType: 'road', my: true, pos: new Position(pads[1].x, pads[1].y, fresh.name) }
];
loop();
for (const p of pads)
    assert.ok(
        !Memory.colony.rooms[fresh.name].layout.cells.some(
            (c) => !['road', 'rampart', 'container'].includes(c.type) && c.x === p.x && c.y === p.y
        )
    );
// No legal replacement: keep the original intent visible for diagnosis.
const tight = room('W8N7', 8);
structure(tight, 'spawn');
structure(tight, 'road', {}, 22, 22);
tight.getTerrain = () => ({ get: () => TERRAIN_MASK_WALL });
Memory.colony.rooms[tight.name] = { layout: { cells: [cell(['extension', 22, 22])] } };
loop();
assert.ok(Colony.status(tight.name).planning.conflicts.some((c) => c.x === 22 && c.y === 22));
console.log(
    'PASS live road coordinates, legacy blueprint recovery, ramparts, existing sites and exhausted pads'
);

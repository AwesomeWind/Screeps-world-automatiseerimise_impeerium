import assert from 'node:assert/strict';
import { reset, room, structure, creep, Position, store } from './world.mjs';
import { RoomEconomy } from '../room.js';
import BodyBuilder from '../../src/core/BodyBuilder.js';
import { planCity } from '../city.js';
import { planEnergyLinks } from '../links.js';
import { protectedSource } from '../lifecycle-policy.js';

reset();
const home = room('W1N1', 8),
    spawn = structure(home, 'spawn', { energy: 300 });
const storage = structure(home, 'storage', { energy: 8000 }, 30, 30);
const source = home.find(FIND_SOURCES)[0];
const bin = structure(home, 'container', {}, 19, 20);
const send = structure(home, 'link', {}, 21, 20),
    hub = structure(home, 'link', {}, 30, 29);
hub.store = store({}, 800);
send.store = store({ energy: 600 }, 800);
let intent;
send.transferEnergy = (to, n) => {
    intent = [to.id, n];
    return OK;
};
const miner = creep(home, 'miner', [WORK, WORK, WORK, WORK, WORK, CARRY, MOVE], {
    colony: { role: 'miner', source: source.id, home: home.name }
});
miner.pos = new Position(20, 21, home.name);
miner.store.energy = 50;
const ctx = () =>
    new RoomEconomy(home, [miner], { reserveEnergy: 12000, workers: 1, buildSites: 3 }, {}, true);
let a = ctx();
a.links?.run();
assert.deepEqual(intent, [hub.id, 600], 'send energy to the storage receiver');
a.miner(miner);
assert.equal(miner.memory.colony.task.target, send.id, 'miner feeds the local sender');
send.store.energy = 800;
hub.store.energy = 800;
miner.pos = bin.pos;
a = ctx();
a.miner(miner);
assert.equal(miner.memory.colony.task.target, bin.id, 'blocked link retains container fallback');
send.store.energy = 450;
hub.store = store({ energy: 500 }, 800);
const extra = structure(home, 'link', { energy: 450 }, 19, 21);
const sends = [];
extra.transferEnergy = send.transferEnergy = (to, n) => {
    sends.push(n);
    return OK;
};
ctx().links.run();
assert.deepEqual(sends, [300], 'senders must share the available receiver capacity');
send.cooldown = extra.cooldown = 5;
sends.length = 0;
ctx().links.run();
assert.equal(sends.length, 0);
CONTROLLER_STRUCTURES.link = { 5: 2, 6: 3, 7: 4, 8: 6 };
const newHome = room('W2N2', 5);
structure(newHome, 'spawn', { energy: 300 }, 30, 30);
structure(newHome, 'storage', { energy: 20000 }, 31, 30);
const other = new RoomEconomy(newHome, [], { reserveEnergy: 12000 }, {}, true);
const cells = [{ type: 'storage', x: 31, y: 30 }];
const occ = new Map(other.structures.map((s) => [s.pos.x * 50 + s.pos.y, [s.structureType]]));
planEnergyLinks(other, cells, occ);
const pair = cells.filter((c) => c.type === 'link');
assert.equal(pair.length, 2);
assert.ok(pair.some((c) => Math.max(Math.abs(c.x - 31), Math.abs(c.y - 30)) <= 1));
assert.ok(pair.some((c) => Math.max(Math.abs(c.x - 20), Math.abs(c.y - 20)) <= 1));
planEnergyLinks(other, cells, occ);
assert.equal(cells.filter((c) => c.type === 'link').length, 2);
const separated = [{ type: 'storage', x: 31, y: 30 }];
const originalTerrain = newHome.getTerrain;
newHome.getTerrain = () => ({ get: (x) => (x === 26 ? TERRAIN_MASK_WALL : 0) });
planEnergyLinks(other, separated, occ);
assert.equal(
    separated.filter((c) => c.type === 'link').length,
    0,
    'no pair for a source sealed off from the spawn'
);
newHome.getTerrain = originalTerrain;
planCity(other);
assert.equal(
    other.memory.layout.cells.filter((c) => c.type === 'link').length,
    2,
    'fresh RCL5 blueprint needs a real sender/receiver pair'
);

const staged = room('W8N8', 4);
structure(staged, 'spawn', { energy: 300 }, 30, 30);
const stagedMemory = {};
const stagedContext = (enabled) => {
    const context = new RoomEconomy(staged, [], { reserveEnergy: 12000, buildSites: 0, specialists: enabled }, stagedMemory, true);
    context.summary.specialistsStage = { setting: 'auto', enabled };
    return context;
};
planCity(stagedContext(false));
const reservedPair = stagedMemory.layout.cells.filter(c => c.type === 'link');
assert.equal(reservedPair.length, 2, 'reserve the first Link pair around the future warehouse at RCL4');
assert.equal(stagedMemory.layout.audit.linkPlan.status, 'reserved');
assert.equal(stagedMemory.layout.audit.linkPlan.sources.length, 1);
assert.ok(stagedMemory.layout.audit.linkPlan.distributorStand);
assert.equal(staged.sites.filter(s => s.t === 'link').length, 0);
const warehouse = stagedMemory.layout.cells.find(c => c.type === 'storage');
structure(staged, 'storage', { energy: 20000 }, warehouse.x, warehouse.y);
staged.controller.level = 5;
Game.time += 25;
planCity(stagedContext(true));
assert.equal(stagedMemory.layout.audit.linkPlan.status, 'planned');
assert.deepEqual(stagedMemory.layout.cells.filter(c => c.type === 'link'), reservedPair,
    'RCL5 uses the pair reserved before the warehouse was built');
assert.equal(stagedMemory.planning.construction.linkHold, 'site_limit');
const ready = stagedContext(true);
ready.policy.buildSites = 2;
const stagingOccupancy = new Map(ready.structures.map(s => [s.pos.x * 50 + s.pos.y, [s.structureType]]));
const stagedReport = { placed: 0, conflicts: [] };
ready.construction.open(reservedPair, stagingOccupancy, stagedReport);
assert.equal(staged.sites.filter(s => s.t === 'link').length, 2, 'open both Links once the two site slots are free');

const noSpare = room('W3N3', 8);
structure(noSpare, 'spawn', { energy: 300 });
structure(noSpare, 'storage', { energy: 8000 }, 31, 24);
for (const [x, y] of [
    [22, 27],
    [21, 25],
    [21, 27],
    [31, 25],
    [30, 25],
    [32, 26]
])
    structure(noSpare, 'link', {}, x, y);
const imported = new RoomEconomy(noSpare, [], { reserveEnergy: 12000 }, {}, true),
    saved = [];
planEnergyLinks(imported, saved, new Map());
assert.equal(saved.length, 2, 'existing surplus links do not consume desired role slots');
assert.equal(imported.byType(STRUCTURE_LINK).length, 6, 'all existing links still occupy the room quota');

const narrow = room('W5N5', 8);
narrow.controller.pos = new Position(33, 27, narrow.name);
structure(narrow, 'spawn', { energy: 300 }, 30, 24);
structure(narrow, 'storage', { energy: 20000 }, 31, 24);
structure(narrow, 'container', { energy: 1500 }, 43, 30);
const west = { id: 'west', pos: new Position(22, 26, narrow.name) };
const east = { id: 'east', pos: new Position(44, 31, narrow.name) };
narrow.objects[FIND_SOURCES] = [west, east];
narrow.getTerrain = () => ({
    get(x, y) {
        return Math.max(Math.abs(x - 44), Math.abs(y - 31)) <= 1 && (x !== 43 || y !== 30)
            ? TERRAIN_MASK_WALL : 0;
    }
});
for (const [x, y] of [[22, 27], [21, 25], [21, 27], [31, 25], [32, 26]])
    structure(narrow, 'link', {}, x, y);
const spare = structure(narrow, 'link', {}, 30, 25);
const narrowMemory = { layout: { cells: [{ type: 'container', x: 43, y: 30 }] } };
function planNarrow() {
    const context = new RoomEconomy(narrow, [], { reserveEnergy: 12000, specialists: true }, narrowMemory, true);
    const occupancy = new Map(context.structures.map((s) => [s.pos.x * 50 + s.pos.y, [s.structureType]]));
    planEnergyLinks(context, narrowMemory.layout.cells, occupancy);
    return context;
}
const atCap = planNarrow();
const targets = narrowMemory.layout.cells.filter((c) => c.type === 'link');
assert.equal(targets.length, 4);
assert.ok(targets.some((c) => c.x === 42 && c.y === 29));
atCap.policy.buildSites = 1;
const atCapOccupancy = new Map(atCap.structures.map((s) => [s.pos.x * 50 + s.pos.y, [s.structureType]]));
atCap.construction.open(targets, atCapOccupancy, { placed: 0, conflicts: [] });
assert.equal(narrow.sites.length, 0, 'surplus physical links still consume the RCL quota');
narrow.objects[FIND_STRUCTURES] = narrow.objects[FIND_STRUCTURES].filter((s) => s !== spare);
narrowMemory.lifecycle = { retired: {}, excluded: [{ id: spare.id, type: 'link', x: 30, y: 25 }] };
const narrowCtx = planNarrow();
assert.deepEqual(
    narrowMemory.layout.cells.filter((c) => c.type === 'link' && c.x >= 42),
    [{ type: 'link', x: 42, y: 29 }],
    'reuse the retired quota for a range-two sender beside the mining container'
);
assert.ok(!narrowMemory.layout.cells.some((c) => c.type === 'link' && c.x === 30 && c.y === 25));
planNarrow();
assert.equal(narrowMemory.layout.cells.filter((c) => c.type === 'link').length, 4);
assert.equal(narrowCtx.links.controller.pos.x, 32);
assert.equal(protectedSource(narrowCtx, narrowCtx.links.controller, { type: 'link' }), 'active_link');

// Use the existing west sender and finish the same target network while legacy extras are still present.
const eastSender = structure(narrow, 'link', {}, 42, 29);
const westSender = narrow.objects[FIND_STRUCTURES].find((o) => o.structureType === 'link' && o.pos.x === 22);
const westExtras = narrow.objects[FIND_STRUCTURES].filter((o) => o.structureType === 'link' && o.pos.x === 21);
const staffed = planNarrow();
assert.equal(staffed.byType(STRUCTURE_LINK).length, 6);
assert.equal(narrowMemory.layout.cells.filter((c) => c.type === 'link').length, 4);
assert.ok(!narrowMemory.layout.cells.some((c) => c.type === 'link' && c.x === 21));
narrowMemory.lastLinkStorage = Game.time;
staffed.flow.state.lastWindow = {
    start: Game.time - 300, end: Game.time,
    links: { hub: staffed.links.hub.id, received: 5820, stored: 5820, sent: { west: 3000, east: 3000 } }
};
west.energyCapacity = east.energyCapacity = 3000;
for (const extraLink of westExtras)
    assert.equal(protectedSource(staffed, extraLink, { type: 'link' }), 'active_link', 'old aggregate counters cannot prove that this link is idle');
staffed.flow.state.lastWindow.links.sentByLink = { [westSender.id]: 3000, [eastSender.id]: 3000 };
for (const extraLink of westExtras)
    assert.equal(protectedSource(staffed, extraLink, { type: 'link' }), null);
assert.equal(protectedSource(staffed, westSender, { type: 'link' }), 'active_link');
staffed.flow.state.lastWindow.start++;
assert.equal(protectedSource(staffed, westExtras[0], { type: 'link' }), 'active_link', 'collect a whole window first');
staffed.flow.state.lastWindow.start--;
staffed.flow.state.window.links = { sentByLink: { [westExtras[0].id]: 400 } };
assert.equal(protectedSource(staffed, westExtras[0], { type: 'link' }), 'active_link', 'current traffic vetoes old idle evidence');
delete staffed.flow.state.window.links;
staffed.flow.state.lastWindow.links.sentByLink[westExtras[0].id] = 400;
assert.equal(protectedSource(staffed, westExtras[0], { type: 'link' }), 'active_link');
const previousPlan = narrowMemory.layout.cells.filter((c) => c.type === 'link');
narrow.objects[FIND_STRUCTURES] = narrow.objects[FIND_STRUCTURES].filter((o) => !westExtras.includes(o));
planNarrow();
assert.deepEqual(narrowMemory.layout.cells.filter((c) => c.type === 'link'), previousPlan, 'a manual demolition must not restore either extra slot');


narrow.objects[FIND_STRUCTURES] = narrow.objects[FIND_STRUCTURES].filter((s) => s.structureType !== 'link');
for (const [level, number] of [[5, 2], [6, 3], [7, 4], [8, 4]]) {
    narrow.controller.level = level;
    const skeleton = [
        { type: 'container', x: 43, y: 30 },
        { type: 'storage', x: 31, y: 24 },
        { type: 'spawn', x: 30, y: 24 }
    ];
    const layout = { cells: skeleton };
    const context = new RoomEconomy(narrow, [], { reserveEnergy: 12000, specialists: true }, { layout }, true);
    const occupancy = new Map(context.structures.map((s) => [s.pos.x * 50 + s.pos.y, [s.structureType]]));
    planEnergyLinks(context, skeleton, occupancy);
    const plannedLinks = skeleton.filter((c) => c.type === 'link');
    assert.equal(plannedLinks.length, number, 'allocate only the useful Link roles for the RCL');
    assert.ok(plannedLinks.some((p) => p.x === 42 && p.y === 29), 'cover the farther source first');
}



const close = room('W6N6', 6);
structure(close, 'spawn', { energy: 300 }, 30, 29);
structure(close, 'storage', { energy: 20000 }, 31, 30);
const sharedSender = structure(close, 'link', {}, 21, 20);
structure(close, 'link', {}, 31, 29);
close.objects[FIND_SOURCES] = [
    { id: 'closeLeft', pos: new Position(20, 20, close.name) },
    { id: 'closeRight', pos: new Position(22, 20, close.name) }
];
const closeCtx = new RoomEconomy(close, [], { reserveEnergy: 12000 }, {}, true);
const closeCells = [];
const closeOccupancy = new Map(closeCtx.structures.map((s) => [s.pos.x * 50 + s.pos.y, [s.structureType]]));
planEnergyLinks(closeCtx, closeCells, closeOccupancy);
assert.equal(closeCells.length, 3, 'two nearby sources receive distinct senders');
assert.ok(closeCells.some((p) => p.x === sharedSender.pos.x && p.y === sharedSender.pos.y));

const corridor = room('W9N9', 5);
corridor.controller.pos = new Position(41, 24, corridor.name);
corridor.find(FIND_SOURCES)[0].pos = new Position(30, 24, corridor.name);
corridor.getTerrain = () => ({ get: (x, y) => (y === 25 && x >= 8 && x <= 43) ||
    (y === 24 && [13, 14, 30, 31, 41].includes(x)) ? 0 : TERRAIN_MASK_WALL });
structure(corridor, 'spawn', { energy: 300 }, 8, 25);
structure(corridor, 'storage', { energy: 20000 }, 13, 24);
const corridorContext = new RoomEconomy(corridor, [], { reserveEnergy: 12000, specialists: true }, {}, true);
const corridorCells = [];
const corridorOccupancy = new Map(corridorContext.structures.map(s => [s.pos.x * 50 + s.pos.y, [s.structureType]]));
const corridorPlan = planEnergyLinks(corridorContext, corridorCells, corridorOccupancy);
assert.equal(corridorCells.length, 2, 'try another hub and sender if a Link would cut the only supply route');
assert.deepEqual(corridorPlan.hub, { x: 14, y: 24 });
assert.deepEqual(corridorPlan.sources[0].link, { x: 31, y: 24 });

const weak = creep(home, 'weak', [WORK, CARRY, MOVE], {
    colony: { role: 'miner', home: home.name, source: source.id }
});
const worker = creep(home, 'local', [WORK, CARRY, MOVE], { colony: { role: 'worker', home: home.name } });
const lift = creep(home, 'lift', [CARRY, MOVE], { colony: { role: 'hauler', home: home.name } });
home.energyCapacityAvailable = home.energyAvailable = 1500;
source.energyCapacity = 3000;
a = new RoomEconomy(home, [weak, worker, lift], { reserveEnergy: 12000, workers: 1 }, {}, true);
a.planPopulation();
assert.ok(
    a.population.queue.some((q) => q.role === 'miner' && q.source === source.id && q.workTarget === 5),
    'bring an underpowered staffed link source up to sustainable yield'
);
// Unsettled packets and an inactive warehouse must never reduce road capacity.
assert.equal(a.links.proven(source), false);
a.flow.state.lastWindow = {
    links: { hub: hub.id, received: 2800, stored: 0, sent: { [source.id]: 2900 } },
    stockIn: 1500,
    netStock: 100
};
a.memory.lastLinkStorage = Game.time;
assert.equal(a.links.proven(source), false);
a.flow.state.lastWindow.links.stored = 2750;
assert.equal(a.links.proven(source), true);
a.summary.health = 'stable';
a.canInvest = true;
a.energy = 12000;
a.sites = [{ structureType: 'lab', pos: spawn.pos }];
const large = a.workerBody().bodyProfile;
assert.equal(large, 'hub_worker');
assert.equal(BodyBuilder.build('worker', home, { bodyProfile: large }).capacity.workParts, 6);
a.energy = 1000;
assert.equal(a.workerBody().bodyProfile, undefined);
const young = room('W4N4', 2);
structure(young, 'spawn', { energy: 300 });
young.energyCapacityAvailable = young.energyAvailable = 550;
const mover = creep(young, 'local-haul', [CARRY, MOVE], { colony: { role: 'hauler', home: young.name } });
young.controller.pos = new Position(41, 42, young.name);
const b = new RoomEconomy(young, [mover], { reserveEnergy: 12000 }, {}, true);
b.summary.health = 'stable';
const mobile = b.workerBody().bodyProfile;
assert.equal(mobile, 'travel_worker');
assert.deepEqual(BodyBuilder.build('worker', young, { bodyProfile: mobile }).capacity, {
    workParts: 2,
    carryParts: 2,
    moveParts: 4
});
assert.equal(b.links, undefined);
const mineral = { id: 'oxygen', pos: source.pos, mineralType: 'O', mineralAmount: 30000 };
home.objects[FIND_MINERALS] = [mineral];
structure(home, 'extractor', {}, source.pos.x, source.pos.y);
const driller = creep(home, 'driller', [WORK, CARRY, MOVE], { colony: { role: 'driller', home: home.name } });
driller.pos = miner.pos;
driller.store.O = 50;
const industry = new RoomEconomy(home, [driller], { industry: true, reserveEnergy: 12000 }, {}, true);
industry.canInvest = true;
industry.miner(driller, true);
assert.equal(driller.intent.args[0].id, bin.id);
assert.equal(driller.intent.args[1], 'O', 'minerals stay on ordinary freight');
console.log('PASS live link intents, mineral exclusion and fallback');

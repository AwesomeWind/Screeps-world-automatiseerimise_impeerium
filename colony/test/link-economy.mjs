import assert from 'node:assert/strict';
import { reset, room, structure, creep, Position, store } from './world.mjs';
import { RoomEconomy } from '../room.js';
import BodyBuilder from '../../src/core/BodyBuilder.js';
import { planCity } from '../city.js';
import { planEnergyLinks } from '../links.js';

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
CONTROLLER_STRUCTURES.link = { 5: 2, 6: 3, 8: 6 };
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
assert.equal(saved.length, 6, 'adopt legacy links without exceeding the RCL limit');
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

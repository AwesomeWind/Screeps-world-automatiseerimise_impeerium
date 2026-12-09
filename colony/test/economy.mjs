import assert from 'node:assert/strict';
import { reset, room, structure, creep, Position, store } from './world.mjs';
import BodyBuilder from '../../src/core/BodyBuilder.js';
import { RoomEconomy } from '../room.js';
reset();
const { loop } = await import('../main.js');
assert.equal(typeof loop, 'function', 'new bot must export a playable loop');
const r = room();
const sp = structure(r, 'spawn', { energy: 300 });
loop();
assert.equal(sp.request.memory.colony.role, 'worker');
assert.ok(sp.request.body.includes(WORK) && sp.request.body.includes(CARRY));
assert.equal(Colony.status(r.name).health, 'recovering');
assert.equal(Colony.policy(r.name).active, 'empire');
assert.equal(Colony.use, undefined, 'the empire has one strategy and budgets');
assert.equal(Colony.save, undefined);
Colony.set('remoteLimit', 1);
assert.equal(Colony.policy(r.name).values.remoteLimit, 1);
Colony.set('remoteLimit', 0, r.name);
assert.equal(Colony.policy(r.name).sources.remoteLimit, 'room');
Colony.clear('remoteLimit', r.name);
assert.equal(Colony.policy(r.name).values.remoteLimit, 1);
assert.throws(() => Colony.set('remoteLimit', -1));
const worker = creep(r, 'old-builder', [WORK, CARRY, MOVE], { role: 'builder', other: 'keep' });
Game.time++;
loop();
assert.equal(worker.memory.other, 'keep');
assert.equal(worker.memory.colony.home, r.name);
assert.equal(worker.intent.action, 'harvest');
assert.equal(Colony.status(r.name).spawn.role, 'hauler');
// RCL1 should unlock extensions before spending thousands of energy on optional roads.
sp.store.energy = 300;
worker.store.energy = 50;
worker.memory.colony.working = true;
r.objects[FIND_MY_CONSTRUCTION_SITES] = [{ id: 'early-road', structureType: 'road', pos: sp.pos }];
Game.time++;
loop();
assert.equal(worker.intent.action, 'upgradeController');
worker.body.find((part) => part.type === WORK).hits = 0;
Game.time += 30;
loop();
assert.equal(
    Colony.status(r.name).spawn.role,
    'worker',
    'disabled WORK parts must trigger an affordable replacement'
);
Memory.creeps = { expired: { colony: { home: r.name } }, legacy: { other: 7 }, [worker.name]: worker.memory };
Game.time = 100;
loop();
assert.ok(!Memory.creeps.expired);
assert.equal(Memory.creeps.legacy.other, 7);
console.log('PASS bootstrap, takeover, emergency logistics and unified strategy policy inheritance');

reset();
const mineralHome = room('W49N41', 8);
mineralHome.energyAvailable = 1600;
mineralHome.energyCapacityAvailable = 1600;
structure(mineralHome, 'spawn');
const warehouse = structure(mineralHome, 'storage', { energy: 50000 });
const oxygen = { id: 'oxygen', mineralType: 'O', mineralAmount: 10000, pos: new Position(31, 33, mineralHome.name) };
mineralHome.objects[FIND_MINERALS] = [oxygen];
structure(mineralHome, 'extractor', {}, 31, 33);
const station = structure(mineralHome, 'container', {}, 31, 34);
station.store = store({ O: 2000 }, 2000);
creep(mineralHome, 'regular-worker', [WORK, CARRY, MOVE]);
creep(mineralHome, 'energy-hauler', [CARRY, MOVE]);
const oxygenMiner = creep(mineralHome, 'oxygen-miner', [WORK, WORK, WORK, MOVE], {
    colony: { role: 'mineralMiner', home: mineralHome.name }
});
const oxygenHauler = creep(mineralHome, 'oxygen-hauler', [CARRY, CARRY, MOVE, MOVE], {
    colony: { role: 'mineralHauler', home: mineralHome.name }
});
oxygenMiner.pos = new Position(32, 34, mineralHome.name);
loop();
Memory.colony.strategy.rooms[mineralHome.name] = { mineralStand: '33,33' };
Game.time += 30;
loop();
const mineralPlan = Memory.colony.rooms[mineralHome.name].mineralSites?.[oxygen.id];
assert.deepEqual(mineralPlan, { x: 31, y: 34 }, 'the existing working container is adopted without a coordinate setting');
assert.equal(Colony.policy(mineralHome.name).values.mineralStand, undefined);
assert.equal(Memory.colony.strategy.rooms[mineralHome.name].mineralStand, undefined);
assert.throws(() => Colony.set('mineralStand', '31,34', mineralHome.name), /Invalid policy key/);
Game.time++;
loop();
assert.equal(oxygenMiner.move.target.id, station.id);
assert.equal(oxygenMiner.move.opts.range, 0);
assert.equal(oxygenHauler.intent.action, 'withdraw');
assert.deepEqual(oxygenHauler.intent.args.slice(0, 2), [station, 'O']);
assert.ok(Memory.colony.rooms[mineralHome.name].layout.cells
    .some((p) => p.type === 'rampart' && p.x === 31 && p.y === 34), 'the built mineral stand receives a cover');

oxygenMiner.pos = station.pos;
oxygenMiner.intent = undefined;
Game.time++;
loop();
assert.equal(oxygenMiner.intent, undefined, 'the mineral miner stops at a full container');
station.store.O = 1998;
oxygenHauler.store.O = 100;
Game.time++;
loop();
assert.equal(oxygenMiner.intent, undefined, 'a harvest that would spill is held');
assert.deepEqual(oxygenHauler.intent.args.slice(0, 2), [warehouse, 'O']);
station.store.O = 1990;
Game.time++;
loop();
assert.deepEqual(oxygenMiner.intent.args, [oxygen]);
assert.equal(oxygenMiner.intent.action, 'harvest');
const mineralBody = BodyBuilder.build('mineralMiner', mineralHome, { bodyProfile: 'mineral_miner' }).body;
assert.ok(mineralBody.includes(WORK) && mineralBody.includes(MOVE));
assert.ok(mineralBody.every((part) => part === WORK || part === MOVE));
station.store = store({ energy: 2000 }, 2000);
oxygenHauler.store.O = 0;
oxygenMiner.intent = undefined;
Game.time++;
loop();
assert.equal(oxygenHauler.intent.args[0].id, station.id,
    'the dedicated carrier can reclaim space when legacy cargo has filled its container');
assert.equal(oxygenHauler.intent.args[1], RESOURCE_ENERGY);
assert.equal(oxygenMiner.intent, undefined);
const scheduled = new RoomEconomy(mineralHome, Object.values(Game.creeps), Colony.policy(mineralHome.name).values,
    Memory.colony.rooms[mineralHome.name], true).construction;
assert.ok(scheduled.rank('rampart', station.pos) < scheduled.rank('link', new Position(23, 24, mineralHome.name)),
    'protecting an active mineral stand takes precedence over an optional Link');
console.log('PASS fixed mineral station, container backpressure, dedicated freight and work-pad cover');

reset();
const automatedHome = room('W3N3', 8);
const surveyedOre = { id: 'surveyed-ore', mineralType: 'H', mineralAmount: 9000,
    pos: new Position(31, 33, automatedHome.name) };
const hub = structure(automatedHome, 'storage', { energy: 50000 }, 30, 30);
const entry = structure(automatedHome, 'spawn', {}, 28, 30);
automatedHome.objects[FIND_MINERALS] = [surveyedOre];
const walls = new Set(['30,32', '31,32', '32,32', '30,34', '31,34', '32,34']);
automatedHome.getTerrain = () => ({ get: (x, y) => walls.has(x + ',' + y) ? TERRAIN_MASK_WALL : 0 });
for (const [x, y] of [[31, 31], [32, 31], [33, 32]]) structure(automatedHome, 'road', {}, x, y);
Memory.colony = {
    strategy: { active: 'develop', custom: {}, overrides: {}, rooms: {} },
    rooms: { [automatedHome.name]: { layout: { cells: [
        { type: 'spawn', x: entry.pos.x, y: entry.pos.y }, { type: 'storage', x: hub.pos.x, y: hub.pos.y }
    ] } } },
    intel: {}, operations: {}, boosts: {}
};
loop();
const planForOre = () => Memory.colony.rooms[automatedHome.name].mineralSites?.[surveyedOre.id];
assert.deepEqual(planForOre(), { x: 32, y: 33 }, 'paved loading access wins when no old container has to be reused');
assert.ok(Memory.colony.rooms[automatedHome.name].layout.cells
    .some((c) => c.type === 'container' && c.x === 32 && c.y === 33));
assert.ok(Memory.colony.rooms[automatedHome.name].layout.cells
    .some((c) => c.type === 'extractor' && c.x === 31 && c.y === 33));

Memory.colony = JSON.parse(JSON.stringify(Memory.colony));
const availableElsewhere = structure(automatedHome, 'container', {}, 30, 33);
Game.time += 30;
loop();
assert.deepEqual(planForOre(), { x: 32, y: 33 }, 'a working saved stand survives a replan and Memory reload');
structure(automatedHome, 'extension', {}, 32, 33);
Game.time += 30;
loop();
assert.deepEqual(planForOre(), { x: 30, y: 33 }, 'a permanent blocker forces an automatic reselection');
assert.ok(!Memory.colony.rooms[automatedHome.name].layout.cells
    .some((c) => c.type === 'container' && c.x === 32 && c.y === 33));
assert.ok(automatedHome.objects[FIND_STRUCTURES].includes(availableElsewhere));
console.log('PASS automatic mineral site selection, planned container, persistence and reselection');

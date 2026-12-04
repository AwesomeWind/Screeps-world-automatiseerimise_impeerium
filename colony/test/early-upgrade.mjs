import assert from 'node:assert/strict';
import { reset, room, structure, creep, Position, store } from './world.mjs';
import { RoomEconomy } from '../room.js';

reset();
const r = room('W2N2', 2),
    home = r.name;
r.controller.id = 'controller';
structure(r, 'spawn', { energy: 300 });
for (let i = 0; i < 5; i++)
    structure(r, 'extension', { energy: 50 }, 25 + i, 28).store = store({ energy: 50 }, 50);
const src = r.find(FIND_SOURCES)[0];
const bin = structure(r, 'container', { energy: 1800 }, 20, 21);
const make = (name, parts, role) => creep(r, name, parts, { colony: { role, home } });
const station = make('station', [WORK, WORK, CARRY, MOVE], 'worker'),
    mobile = make('mobile', [WORK, CARRY, MOVE], 'worker');
station.pos = new Position(16, 16, home);
const miner = make('mine', [WORK, CARRY, MOVE], 'miner');
miner.memory.colony.source = src.id;
const feeder = make('haul', [CARRY, CARRY, MOVE, MOVE], 'hauler'),
    other = make('other', [CARRY, MOVE], 'hauler');
feeder.pos = new Position(17, 16, home);
feeder.store.energy = 90;
const memory = { healthySince: -50 },
    units = [station, mobile, miner, feeder, other];
const context = () =>
    new RoomEconomy(r, units, { workers: 2, buildSites: 3, reserveEnergy: 12000 }, memory, true);
let ctx = context();
ctx.worker(station);
assert.equal(
    station.intent,
    undefined,
    'empty stationed worker remains at the controller awaiting a delivery'
);
station.store.energy = 20;
ctx = context();
ctx.worker(station);
assert.equal(station.intent?.action, 'upgradeController', 'use a partial load immediately');
ctx.hauler(feeder);
assert.equal(feeder.intent?.args[0]?.name, 'station');
station.store.energy = 50;
feeder.pos = new Position(22, 16, home);
delete feeder.move;
ctx = context();
ctx.hauler(feeder);
assert.equal(feeder.move?.target, station, 'loaded carrier approaches before the worker empties');
const originalMove = feeder.moveTo;
feeder.moveTo = () => ERR_NO_PATH;
assert.equal(ctx.early.supply(feeder), false, 'a failed pre-positioning move yields to ordinary hauling');
feeder.moveTo = originalMove;
station.store.energy = 0;
station.memory.colony.upgradeWait = Game.time - 101;
ctx = context();
ctx.worker(station);
assert.equal(station.intent?.args[0], bin, 'dry station can resume gathering if supply fails');
station.store.energy = 50;
r.objects[FIND_HOSTILE_CREEPS] = [{ pos: mobile.pos }];
ctx = context();
assert.equal(ctx.early, undefined, 'release station for defense');
r.objects[FIND_HOSTILE_CREEPS] = [];
r.objects[FIND_MY_CONSTRUCTION_SITES] = [{ id: 'bin', structureType: 'container', pos: src.pos }];
ctx = context();
assert.equal(ctx.early, undefined, 'complete essential local infrastructure before assigning the specialist');
r.objects[FIND_MY_CONSTRUCTION_SITES] = [];
units.splice(units.indexOf(miner), 1);
ctx = context();
assert.equal(ctx.summary.progression?.worker, undefined);
units.push(miner);
r.controller.level = 3;
ctx = context();
assert.equal(ctx.summary.progression?.worker, undefined, 'release the assignment for the missing first tower');
console.log('PASS stationary RCL2 upgrade, advance supply and withdrawal of assignment');

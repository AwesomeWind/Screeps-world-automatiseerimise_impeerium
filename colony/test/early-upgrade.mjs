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

reset();
Game.time = 500;
CONTROLLER_STRUCTURES.link = { 5: 2 };
const linked = room('W49N42', 5);
linked.controller.pos = new Position(39, 39, linked.name);
structure(linked, 'spawn', { energy: 300 }, 29, 28);
structure(linked, 'tower', { energy: 1000 }, 28, 28).store = store({ energy: 1000 }, 1000);
for (let i = 0; i < 5; i++)
    structure(linked, 'extension', {}, 25 + i, 26).store = store({ energy: 50 }, 50);
const warehouse = structure(linked, 'storage', { energy: 80000 }, 30, 30);
const receiver = structure(linked, 'link', {}, 30, 29);
structure(linked, 'link', {}, 21, 20);
const localSource = linked.find(FIND_SOURCES)[0];
localSource.energyCapacity = 3000;
const linkedRole = (name, role, parts) => creep(linked, name, parts, { colony: { role, home: linked.name } });
const linkedMiner = linkedRole('linked-miner', 'miner', [WORK, CARRY, MOVE]);
linkedMiner.memory.colony.source = localSource.id;
const distributor = linkedRole('warehouse-distributor', 'distributor', [CARRY, MOVE]);
const upgrader = linkedRole('stationed-upgrader', 'worker', [WORK, WORK, CARRY, MOVE]);
upgrader.pos = new Position(38, 38, linked.name);
const planner = linkedRole('second-worker', 'worker', [WORK, CARRY, MOVE]);
const linkMemory = { healthySince: 450, surplusSince: 450, lastLinkStorage: Game.time };
const linkedPolicy = { workers: 2, buildSites: 3, reserveEnergy: 12000, specialists: true };
const linkedMembers = [linkedMiner, distributor, upgrader, planner];
const linkedContext = () => new RoomEconomy(linked, linkedMembers, linkedPolicy, linkMemory, true);
let served = linkedContext();
distributor.pos = served.links.station;
linkMemory.distributionProof = { hub: receiver.id, creep: distributor.id, tick: Game.time };
served.flow.state.lastWindow = { links: { hub: receiver.id, sent: { [localSource.id]: 3000 }, received: 2910, stored: 2910 } };
served = linkedContext();
assert.ok(served.links.proven(localSource) && served.links.distributorProven());
served.planPopulation();
assert.equal(served.summary.specialists.groundHaulers, 1, 'mine and warehouse Links still need a controller feeder');

const shuttle = linkedRole('controller-feeder', 'hauler', [CARRY, CARRY, MOVE, MOVE]);
linkedMembers.push(shuttle);
shuttle.pos = new Position(29, 30, linked.name);
served = linkedContext();
assert.equal(served.summary.progression.feeder, shuttle.name);
served.hauler(shuttle);
assert.equal(shuttle.intent?.action, 'withdraw');
assert.equal(shuttle.intent.args[0], warehouse, 'the controller feeder draws from the proven warehouse intake');

linked.controller.level = 6;
structure(linked, 'terminal', {}, 32, 28);
linkMemory.productionBatch = { active: { id: linked.name + '/batch' } };
const producing = new RoomEconomy(linked, linkedMembers, {
    ...linkedPolicy, industry: true, trade: true, productionMode: 'active'
}, linkMemory, true);
producing.planPopulation();
assert.equal(producing.summary.specialists.groundHaulers, 2, 'production freight can run alongside the controller feeder');
assert.ok(producing.population.queue.some(request => request.reason === 'production_batch_transport'));

console.log('PASS stationary RCL2 upgrade, advance supply and withdrawal of assignment');

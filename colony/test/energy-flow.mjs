import assert from 'node:assert/strict';
import { reset, room, structure, creep, store, Position } from './world.mjs';
import { RoomEconomy } from '../room.js';
import { Strategy } from '../policy.js';

reset();
const r = room('W1N1', 2);
const sp = structure(r, 'spawn', { energy: 300 });
const source = r.find(FIND_SOURCES)[0];
source.energyCapacity = 3000;
const field = structure(r, 'container', {}, 19, 20);
field.store = store({ energy: 1900 }, 2000);
const depot = structure(r, 'container', {}, 26, 24);
depot.store = store({}, 2000);
const people = ['hauler', 'miner', 'worker'].map((role) =>
    creep(r, role, role === 'hauler' ? [CARRY, MOVE] : [WORK, CARRY, MOVE], {
        colony: { role, home: r.name }
    })
);
const [carrier, miner] = people;
people[2].store.energy = 50;
const memory = {};
const ctx = () =>
    new RoomEconomy(
        r,
        people,
        new Strategy({ active: 'develop', rooms: {}, overrides: {}, custom: {} }).policy(r.name).values,
        memory,
        true
    );
let economy = ctx();
economy.hauler(carrier);
assert.equal(
    carrier.intent?.args[0],
    field,
    'collect field energy even when spawn is full and room has no storage'
);
carrier.store.energy = 50;
economy = ctx();
economy.hauler(carrier);
assert.equal(carrier.intent?.args[0], depot, 'take cargo away from the source to a work depot');
miner.pos = new Position(19, 20, r.name);
miner.store.energy = 50;
let harvested = false,
    unloaded = false;
miner.harvest = () => {
    harvested = true;
    return OK;
};
miner.transfer = () => {
    unloaded = true;
    return OK;
};
economy.miner(miner);
assert.ok(harvested && unloaded, 'adjacent miner can submit both compatible intents');
for (let t = 0; t < 35; t++) {
    Game.time++;
    economy = ctx();
}
economy.planPopulation();
assert.ok(economy.population.queue.some((x) => x.role === 'hauler' && x.reason === 'field_backlog'));
const stats = economy.flow.fields[0].stats;
stats.lastTrip = { tick: Game.time, ticks: 60, energy: 100 };
stats.swampDelay = Game.time;
assert.equal(economy.flow.extraHaulers(), 4, 'size temporary transport for a slow, backed-up swamp route');
delete stats.lastTrip;
delete stats.swampDelay;
// Do not shuttle from a work depot back into the source bin.
carrier.store.energy = 0;
field.store.energy = 0;
depot.store.energy = 500;
delete carrier.intent;
economy = ctx();
economy.hauler(carrier);
assert.notEqual(carrier.intent?.args[0], depot);
console.log('PASS source hauling, persistent container pressure and concurrent unloading');

// A successful intent is counted only after an actual transfer event and for the settled amount.
global.EVENT_TRANSFER = 12;
const stock = structure(r, 'storage', { energy: 100 });
carrier.memory.colony.fieldTrip = {
    source: source.id,
    start: Game.time - 10,
    remaining: 50,
    deliverAt: Game.time,
    to: stock.id
};
Game.time++;
r.getEventLog = () => [
    {
        event: EVENT_TRANSFER,
        objectId: carrier.id,
        data: {
            targetId: stock.id,
            resourceType: RESOURCE_ENERGY,
            amount: 35
        }
    }
];
economy = ctx();
assert.equal(economy.summary.energyFlow.window.delivered[source.id], 35);
assert.equal(economy.summary.energyFlow.window.stockIn, 35);
assert.equal(economy.flow.fields[0].stats.lastTrip.energy, 35);
source.ticksToRegeneration = 1;
source.energy = 1400;
miner.memory.colony.source = source.id;
r.getEventLog = () => [];
Game.time++;
economy = ctx();
economy.planPopulation();
assert.ok(
    economy.population.queue.some((q) => q.role === 'miner' && q.reason === 'unused_source_energy'),
    'add extraction only when a weak miner, refill loss, a drained field and confirmed transport coincide'
);
field.store.energy = 1800;
Game.time++;
economy = ctx();
economy.planPopulation();
assert.ok(!economy.population.queue.some((q) => q.reason === 'unused_source_energy'));
// A loaded carrier and an empty worker meet well outside the construction radius.
const stagingRoom = room('W2N1', 2);
const stagingSpawn = structure(stagingRoom, 'spawn', { energy: 300 });
const moving = creep(stagingRoom, 'commuter', [WORK, CARRY, MOVE], {
    colony: { role: 'worker', home: stagingRoom.name }
});
const loaded = creep(stagingRoom, 'supply', [CARRY, MOVE], {
    colony: {
        role: 'hauler',
        home: stagingRoom.name,
        fieldTrip: { source: 'field', start: Game.time, remaining: 50 }
    }
});
moving.pos = new Position(36, 17, stagingRoom.name);
loaded.pos = new Position(35, 17, stagingRoom.name);
loaded.store.energy = 50;
const staged = new RoomEconomy(stagingRoom, [moving, loaded], economy.policy, {}, true);
staged.hauler(loaded);
assert.equal(loaded.intent?.args[0]?.id, moving.id, 'transfer to the worker met en route');
assert.equal(loaded.memory.colony.fieldTrip.workerDelivery, 'enRoute');
moving.store.energy = 50;
delete loaded.intent;
staged.hauler(loaded);
assert.equal(loaded.move?.target, stagingSpawn, 'wait with loaded energy near the work area');
field.store.energy = 0;
Game.time += 101;
r.getTerrain = () => ({ get: (x, y) => (x === 19 && y === 20 ? 0 : TERRAIN_MASK_WALL) });
economy = ctx();
economy.planPopulation();
assert.ok(!economy.population.queue.some((q) => q.reason === 'unused_source_energy'));

reset();
const wetRoom = room('W5N5', 2);
structure(wetRoom, 'spawn', { energy: 300 });
const wetBin = structure(wetRoom, 'container', {}, 20, 19);
wetBin.store = store({ energy: 1250 }, 2000);
const wetMemory = {
    network: { shared: [], services: [{ source: wetRoom.find(FIND_SOURCES)[0].id, steps: 16, swamps: 11 }] }
};
for (let i = 0; i < 25; i++) {
    Game.time++;
    economy = new RoomEconomy(wetRoom, [], { reserveEnergy: 12000 }, wetMemory, true);
}
assert.equal(
    economy.flow.fields[0].stats.pressure,
    true,
    'start hauling before the container fills during a slow round trip'
);

reset();
Game.time = 1000;
const recoveryRoom = room('W6N5', 4);
recoveryRoom.energyAvailable = recoveryRoom.energyCapacityAvailable = 1300;
recoveryRoom.controller.pos = new Position(42, 42, recoveryRoom.name);
structure(recoveryRoom, 'spawn', { energy: 300 }, 33, 32);
structure(recoveryRoom, 'tower', {}, 36, 35).store = store({ energy: 1000 }, 1000);
for (let i = 0; i < 20; i++)
    structure(recoveryRoom, 'extension', { energy: 50 }, 22 + i % 5, 25 + Math.floor(i / 5))
        .store = store({ energy: 50 }, 50);
const recoverySource = recoveryRoom.find(FIND_SOURCES)[0];
recoverySource.pos = new Position(27, 23, recoveryRoom.name);
recoverySource.energyCapacity = 3000;
const mineBox = structure(recoveryRoom, 'container', {}, 28, 23);
mineBox.store = store({ energy: 1900 }, 2000);
const warehouse = structure(recoveryRoom, 'storage', {}, 34, 35);
warehouse.store = store({ energy: 150000 }, 1000000);
const member = (name, role, parts) => creep(recoveryRoom, name, parts, {
    colony: { role, home: recoveryRoom.name }
});
const upgrader = member('upgrader', 'worker', [WORK, CARRY, MOVE]);
upgrader.pos = new Position(40, 42, recoveryRoom.name);
const recoveryMiner = member('mine', 'miner', [WORK, CARRY, MOVE]);
recoveryMiner.memory.colony.source = recoverySource.id;
const haulerParts = [CARRY, MOVE, CARRY, MOVE, CARRY, MOVE, CARRY, MOVE, CARRY, MOVE];
const shuttle = member('shuttle', 'hauler', haulerParts);
const fieldCarrier = member('field', 'hauler', haulerParts);
const otherCarrier = member('field-other', 'hauler', haulerParts);
shuttle.pos = new Position(38, 40, recoveryRoom.name);
fieldCarrier.pos = new Position(39, 41, recoveryRoom.name);
const recoveryUnits = [upgrader, member('builder2', 'worker', [WORK, CARRY, MOVE]),
    member('builder3', 'worker', [WORK, CARRY, MOVE]), recoveryMiner, shuttle, fieldCarrier, otherCarrier];
const recoveryMemory = {
    healthySince: Game.time - 40,
    earlyUpgrade: { worker: upgrader.name, feeder: shuttle.name },
    energyFlow: {
        tick: Game.time - 1,
        sources: { [recoverySource.id]: { pressure: true, highTicks: 30 } },
        lastWindow: { start: 650, end: 950, delivered: { [recoverySource.id]: 2646 } }
    }
};
const recoveryPolicy = new Strategy({ active: 'empire', overrides: {}, rooms: {} }).policy(recoveryRoom.name).values;
const recoveryContext = () => new RoomEconomy(recoveryRoom, recoveryUnits, recoveryPolicy, recoveryMemory, true);
const recovery = recoveryContext();
recovery.planPopulation();
const relief = recovery.population.queue.find(q => q.role === 'hauler');
assert.equal(relief?.bodyProfile, 'bulk_hauler', 'give an already staffed room a larger relief hauler');
assert.equal(recovery.population.queue.filter(q => q.role === 'hauler').length, 1);
assert.equal(recovery.early.supply(shuttle), true);
assert.equal(shuttle.memory.colony.task.target, warehouse.id, 'feed the controller from the nearby warehouse');
fieldCarrier.store.energy = 250;
fieldCarrier.memory.colony.fieldTrip = { source: recoverySource.id, start: Game.time - 40, remaining: 250 };
recovery.hauler(fieldCarrier);
assert.equal(fieldCarrier.memory.colony.task.target, warehouse.id, 'keep the long haul assigned to the warehouse');
warehouse.store.energy = 0;
assert.equal(recovery.early.supply(shuttle), true);
assert.equal(shuttle.memory.colony.task.target, mineBox.id, 'fall back to the mine when the warehouse runs dry');
warehouse.store.energy = 150000;

recoveryMemory.pending = [{ role: 'hauler', minCarry: 10, name: 'relief', until: Game.time + 60 }];
Game.time++;
const waiting = recoveryContext();
waiting.planPopulation();
assert.ok(!waiting.population.queue.some(q => q.role === 'hauler'), 'count the accepted relief spawn');
recoveryMemory.pending = [];
recoveryMemory.energyFlow.haulDetour = { tick: Game.time, target: mineBox.id };
Game.time++;
const rerouting = recoveryContext();
rerouting.planPopulation();
assert.equal(rerouting.summary.energyFlow.recovery.reason, 'route_detour');
assert.ok(!rerouting.population.queue.some(q => q.role === 'hauler'), 'let the current crew recover its route first');
mineBox.store.energy = 300;
Game.time++;
assert.equal(recoveryContext().summary.energyFlow.recovery.state, 'draining', 'keep the allocation until a full window verifies it');
Game.time += 325;
recoveryMemory.energyFlow.lastWindow = {
    start: Game.time - 300, end: Game.time, waiting: { [recoverySource.id]: 300 },
    delivered: { [recoverySource.id]: 3420 }
};
recoveryMemory.energyFlow.sources[recoverySource.id].lastWarehouseTrip = {
    tick: Game.time - 4, energy: 250, ticks: 63, storage: warehouse.id
};
const verified = recoveryContext();
assert.equal(verified.summary.energyFlow.recovery.state, 'recovered');
assert.equal(verified.summary.energyFlow.recovery.verifiedAt, Game.time);
recoveryUnits.splice(recoveryUnits.indexOf(fieldCarrier), 1);
Game.time++;
const handover = recoveryContext();
handover.planPopulation();
const replacements = handover.population.queue.filter(q => q.role === 'hauler');
assert.equal(replacements.length, 1);
assert.equal(replacements[0].bodyProfile, 'bulk_hauler', 'keep one bulk carrier after relief has ended');
assert.equal(handover.summary.progression.feederDepot, warehouse.id, 'keep the short controller shuttle after turnover');
structure(recoveryRoom, 'storage', {}, 35, 35).store = store({ energy: 150000 }, 1000000);
Game.time++;
const afterMigration = recoveryContext();
afterMigration.planPopulation();
assert.ok(!afterMigration.population.queue.some(q => q.bodyProfile === 'bulk_hauler'));
assert.equal(afterMigration.summary.progression.feederDepot, undefined, 'relearn the route when its warehouse changes');
console.log('PASS autonomous recovery capacity, controller shuttle and complete-window verification');

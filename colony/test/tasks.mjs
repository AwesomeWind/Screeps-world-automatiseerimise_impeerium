import assert from 'node:assert/strict';
import { reset, room, structure, creep, Position } from './world.mjs';
import { TaskQueue, shipmentReceipt } from '../task-queue.js';
import { RoomEconomy } from '../room.js';
import { followShipment } from '../shared-paths.js';

reset();
const q = new TaskQueue(100);
q.add({ id: 'build', role: 'worker', type: 'build', level: 'urgent' });
q.add({ id: 'normal', role: 'hauler', type: 'haul', level: 'normal' });
q.add({ id: 'due', role: 'hauler', type: 'haul', level: 'timed', deadline: 115 });
q.add({ id: 'earlier', role: 'hauler', type: 'refill', level: 'timed', deadline: 109 });
assert.equal(
    q.select(
        'hauler',
        () => true,
        () => 6
    ).id,
    'earlier'
);
assert.equal(
    q.select(
        'hauler',
        (t) => t.id !== 'earlier',
        () => 6
    ).id,
    'due'
);
assert.equal(q.select('worker').id, 'build');
q.add({ id: 'earlier', role: 'hauler', type: 'refill', level: 'urgent' });
assert.equal(q.jobs.size, 4, 'deduplicate repeated alerts');

const sample = {
    from: 'bin',
    to: 'stock',
    resource: RESOURCE_ENERGY,
    stage: 'collect',
    pending: { tick: 5, amount: 50 }
};
const log = [
    { event: 42, objectId: 'bin', data: { targetId: 'a', resourceType: RESOURCE_ENERGY, amount: 40 } }
];
global.EVENT_TRANSFER = 42;
assert.equal(shipmentReceipt(sample, { id: 'a' }, log), 40);
assert.equal(shipmentReceipt(sample, { id: 'b' }, log), 0);

const r = room('W7N7', 4);
const spawn = structure(r, 'spawn', { energy: 300 }, 23, 24);
const depot = structure(r, 'storage', { energy: 40000 }, 25, 25);
const bin = structure(r, 'container', { energy: 250 }, 19, 19);
const carrier = creep(r, 'a', [CARRY, MOVE], { colony: { role: 'hauler', home: r.name } });
const second = creep(r, 'b', [CARRY, MOVE], { colony: { role: 'hauler', home: r.name } });
carrier.pos = new Position(18, 19, r.name);
second.pos = carrier.pos;
const miner = creep(r, 'miner', [WORK, MOVE], { colony: { role: 'miner', home: r.name } });
const mem = { healthySince: Game.time - 50 };
const policy = { reserveEnergy: 12000, localTasks: 'active', buildSites: 3 };
let events = [];
r.getEventLog = () => events;
function ctx(units = [carrier, second]) {
    const c = new RoomEconomy(r, [...units, miner], policy, mem, true);
    return c;
}
let current = ctx(),
    tasks = current.tasks;
assert.equal(tasks.startHaul(carrier), true);
assert.equal(carrier.intent.action, 'withdraw');
assert.equal(current.freight.supply(bin, RESOURCE_ENERGY), 200);
const job = mem.localTasks.claims.a;
assert.equal(job.phase, 'collect', 'an OK intent is pending until the tick settles');
assert.equal(job.pending.amount, 50);

Game.time++;
carrier.store.energy = 40;
bin.store.energy = 210;
events = log.map((e) => ({ ...e, objectId: bin.id, data: { ...e.data, targetId: carrier.id } }));
current = ctx();
tasks = current.tasks;
assert.equal(mem.localTasks.claims.a.phase, 'deliver');
assert.equal(mem.localTasks.claims.a.quantity, 40);
assert.equal(tasks.resumeHaul(carrier), true);
assert.equal(carrier.move.target, depot);
assert.equal(current.freight.space(depot, RESOURCE_ENERGY), 59960);

Game.time++;
current = ctx([second]);
tasks = current.tasks;
assert.equal(mem.localTasks.claims.a, undefined);
assert.equal(current.freight.space(depot, RESOURCE_ENERGY), 60000, 'death releases receipt capacity');
assert.ok(tasks.startHaul(second));

Game.time++;
second.store.energy = 50;
events = [
    {
        event: EVENT_TRANSFER,
        objectId: bin.id,
        data: { targetId: second.id, resourceType: RESOURCE_ENERGY, amount: 50 }
    }
];
current = ctx([second]);
tasks = current.tasks;
second.pos = new Position(24, 25, r.name);
assert.equal(tasks.resumeHaul(second), true);
assert.equal(second.intent.action, 'transfer');
assert.equal(mem.localTasks.delivered, 0);
Game.time++;
second.store.energy = 0;
events = [
    {
        event: EVENT_TRANSFER,
        objectId: second.id,
        data: { targetId: depot.id, resourceType: RESOURCE_ENERGY, amount: 50 }
    }
];
current = ctx([second]);
tasks = current.tasks;
assert.equal(mem.localTasks.delivered, 50);
assert.equal(mem.localTasks.claims.b, undefined);
assert.equal(spawn.store.energy, 300);

const shipment = () => ({
    from: bin.id,
    to: depot.id,
    resource: RESOURCE_ENERGY,
    phase: 'deliver',
    quantity: 50,
    expires: Game.time + 100
});
carrier.store.energy = 50;
second.store.energy = 50;
carrier.pos = new Position(18, 19, r.name);
second.pos = new Position(24, 24, r.name);
r.energyAvailable = 0;
events = [];
Object.assign(mem.localTasks.claims, { a: shipment(), b: shipment() });
current = ctx();
assert.equal(current.tasks.preemptForRefill(second), false, 'urgent demand first waits for an idle carrier');
Game.time += 16;
current = ctx();
assert.equal(current.tasks.preemptForRefill(carrier), false);
assert.equal(current.tasks.preemptForRefill(second), true);
assert.equal(current.tasks.resumeHaul(second), false, 'an overdue alert releases the nearer carrier');
assert.equal(mem.localTasks.stats.preempted, 1);
assert.equal(second.store.energy, 50, 'preemption preserves carried energy');
assert.equal(current.freight.space(depot, RESOURCE_ENERGY), 59950);

r.energyAvailable = 300;
carrier.pos = new Position(20, 21, r.name);
second.pos = carrier.pos;
let searches = 0;
const search = carrier.pos.findPathTo.bind(carrier.pos);
carrier.pos.findPathTo = (...args) => {
    searches++;
    return search(...args);
};
carrier.move = second.move = () => OK;
current = ctx();
const j1 = shipment(),
    j2 = shipment();
assert.equal(followShipment(current, carrier, depot, j1), OK);
assert.equal(followShipment(current, second, depot, j2), OK);
assert.equal(searches, 1, 'two carriers on a fixed route share one search');
Game.time++;
current = ctx();
assert.equal(followShipment(current, carrier, depot, j1), OK);
assert.ok(j1.detourUntil > Game.time, 'a blocked tracked carrier can use its ordinary movement');
console.log('PASS task priorities, settlement, reservations, preemption and shared route recovery');

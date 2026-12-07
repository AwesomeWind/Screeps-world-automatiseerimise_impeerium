import assert from 'node:assert/strict';
import { reset, room, structure, creep, Position, store } from './world.mjs';
import { RoomEconomy } from '../room.js';
import { canServe } from '../population.js';
import { Strategy } from '../policy.js';
import { planEnergyLinks } from '../links.js';
import BodyBuilder from '../../src/core/BodyBuilder.js';

reset();
Object.assign(global, { LINK_LOSS_RATIO: 0.03, EVENT_TRANSFER: 2, REPAIR_POWER: 100 });
CONTROLLER_STRUCTURES.link = { 5: 2, 6: 3, 7: 4, 8: 6 };
Game.time = 350;
const r = room('W7N9', 7);
r.energyAvailable = r.energyCapacityAvailable = 1500;
r.controller.pos = new Position(39, 35, r.name);
r.controller.ticksToDowngrade = 100000;
structure(r, 'spawn', { energy: 300 }, 24, 23);
structure(r, 'tower', { energy: 500 }, 28, 24);
structure(r, 'terminal', {}, 28, 25);
for (let n = 0; n < 5; n++) structure(r, 'extension', {}, 23, n + 19);
const depot = structure(r, 'storage', { energy: 80000 }, 25, 25);
const a = structure(r, 'link', {}, 21, 20),
    c = structure(r, 'link', {}, 26, 25),
    b = structure(r, 'link', {}, 39, 34);
a.store = store({ energy: 800 }, 800);
c.store = store({ energy: 200 }, 800);
b.store = store({}, 800);
const calls = [];
for (const l of [a, b, c])
    l.transferEnergy = (to, n) => {
        calls.push([l.id, to.id, n]);
        return OK;
    };
const source = r.find(FIND_SOURCES)[0];
source.energyCapacity = 3000;
const role = (name, kind, body) => creep(r, name, body, { colony: { role: kind, home: r.name } });
const miner = role('miner', 'miner', [WORK, WORK, CARRY, MOVE]);
miner.memory.colony.source = source.id;
const worker = role('worker', 'worker', [WORK, CARRY, MOVE]);
const dist = role('dist', 'distributor', [CARRY, CARRY, MOVE]);
const helper = role('helper', 'repairer', [WORK, CARRY, MOVE]);
const policy = {
    specialists: true,
    workers: 3,
    reserveEnergy: 12000,
    buildSites: 3,
    industry: false,
    trade: false
};
const memory = { healthySince: Game.time - 50 };
const ctx = (members = [miner, worker, dist]) => new RoomEconomy(r, members, policy, memory, true);
assert.ok(canServe(dist, 'distributor'));
assert.equal(canServe(role('bad', 'distributor', [MOVE]), 'distributor'), false);
assert.equal(canServe(role('badwork', 'repairer', [MOVE, WORK]), 'repairer'), false);
const body = BodyBuilder.build('distributor', r, {
    bodyProfile: 'distributor',
    energyCapacity: 1500
}).capacity;
assert.ok(body.carryParts >= 5 && body.moveParts >= 1 && body.moveParts < body.carryParts);

let current = ctx();
assert.equal(current.links.controller, b, 'a controller Link is distinct from the hub and mining sender');
dist.pos = new Position(current.links.station.x, current.links.station.y, r.name);
current.links.run();
assert.deepEqual(
    calls,
    [
        [c.id, b.id, 200],
        [a.id, c.id, 600]
    ],
    'send from existing C stock and respect original receiving space'
);
assert.equal(current.freight.supply(c, RESOURCE_ENERGY), 0, 'the relay reserves C energy before dispatch');
assert.equal(current.freight.space(c, RESOURCE_ENERGY), 0, 'the sender reserves C capacity before dispatch');
b.store.energy = 100;
worker.pos = new Position(38, 34, r.name);
assert.equal(current.links.supplyController(worker), true);
assert.equal(worker.intent.args[0], b);

Game.time++;
current = ctx();
current.planPopulation();
assert.ok(
    current.population.queue.some((q) => q.role === 'hauler'),
    'keep a hauler until both transport and distributor settle'
);
current.flow.state.lastWindow = {
    links: { hub: c.id, sent: { [source.id]: 2950 }, received: 2800, stored: 2750 }
};
memory.lastLinkStorage = Game.time;
const w = {};
current.links.settle({ objectId: c.id, data: { targetId: dist.id, amount: 100 } }, w);
assert.equal(current.links.distributorProven(), false, 'withdrawing from the hub alone is insufficient');
current.links.settle({ objectId: dist.id, data: { targetId: depot.id, amount: 100 } }, w);
assert.equal(current.links.distributorProven(), true);
const proven = current.flow.state.lastWindow;
const relayWindow = {
    links: { hub: c.id, sent: { [source.id]: 2950 }, received: 2800, stored: 1600 }
};
current.links.settle({ objectId: c.id, data: { targetId: b.id, amount: 1100 } }, relayWindow);
current.flow.state.lastWindow = relayWindow;
assert.equal(current.links.proven(source), false, 'energy parked at B does not prove delivery to its worker');
current.links.settle({ objectId: b.id, data: { targetId: worker.id, amount: 1000 } }, relayWindow);
assert.equal(current.links.proven(source), true, 'actual access to B counts as an end-to-end delivery');
current.flow.state.lastWindow = proven;
const successor = role('successor', 'distributor', [CARRY, CARRY, MOVE]);
successor.pos = dist.pos;
let handover = ctx([miner, worker, successor]);
assert.equal(handover.links.distributorProven(), true, 'fresh station receipts cover a ready successor');
successor.pos = new Position(dist.pos.x - 2, dist.pos.y, r.name);
successor.pos.findPathTo = () => [
    { x: dist.pos.x - 1, y: dist.pos.y },
    { x: dist.pos.x, y: dist.pos.y }
];
handover = ctx([miner, worker, successor]);
assert.equal(handover.links.distributorProven(), true, 'a verified short approach covers overlap');
successor.pos.findPathTo = () => [];
handover = ctx([miner, worker, successor]);
assert.equal(handover.links.distributorProven(), false, 'a sealed relief path still asks for a backup');
successor.pos = new Position(1, 1, r.name);
handover = ctx([miner, worker, successor]);
assert.equal(handover.links.distributorProven(), false, 'a remote successor cannot remove rescue staffing');
current.population.queue = [];
current.planPopulation();
assert.equal(
    current.population.queue.some((q) => q.role === 'hauler'),
    false,
    'settled transport can remove the replenishment slot'
);

Game.time++;
current = ctx([miner, worker]);
current.planPopulation();
assert.ok(
    current.population.queue.some((q) => q.role === 'hauler' && q.priority >= 95),
    'distributor loss restores emergency transport'
);

const damaged = structure(r, 'road', {}, 23, 25);
Object.assign(damaged, { hits: 10, hitsMax: 5000, ticksToDecay: 60 });
helper.store.energy = 50;
helper.pos = new Position(23, 26, r.name);
memory.healthySince = Game.time - 20;
current = ctx([miner, worker, dist, helper]);
current.runResident(helper);
assert.equal(helper.intent.action, 'repair');
assert.equal(helper.intent.args[0], damaged);

const single = room('W8N8', 6);
single.controller.pos = new Position(38, 34, single.name);
structure(single, 'spawn', { energy: 300 }, 23, 24);
structure(single, 'storage', { energy: 25000 }, 25, 25);
const test = new RoomEconomy(single, [], policy, {}, true);
const layout = [];
planEnergyLinks(
    test,
    layout,
    new Map(test.structures.map((o) => [o.pos.x * 50 + o.pos.y, [o.structureType]]))
);
assert.equal(layout.filter((o) => o.type === 'link').length, 3);
assert.ok(layout.some((o) => o.type === 'link' && Math.max(Math.abs(o.x - 38), Math.abs(o.y - 34)) <= 4));

single
    .find(FIND_SOURCES)
    .push({ id: 'other-source', pos: new Position(32, 19, single.name), energyCapacity: 3000 });
const dual = new RoomEconomy(single, [], policy, {}, true),
    dualLayout = [];
planEnergyLinks(
    dual,
    dualLayout,
    new Map(dual.structures.map((o) => [o.pos.x * 50 + o.pos.y, [o.structureType]]))
);
assert.equal(dualLayout.filter((o) => o.type === 'link').length, 3);
assert.ok(dualLayout.some((o) => o.type === 'link' && Math.max(Math.abs(o.x - 32), Math.abs(o.y - 19)) <= 2));
assert.ok(
    !dualLayout.some((o) => o.type === 'link' && Math.max(Math.abs(o.x - 38), Math.abs(o.y - 34)) <= 4),
    'source and warehouse links use the RCL6 limit before an optional controller relay'
);

const rules = new Strategy({ active: 'develop', custom: {}, overrides: {}, rooms: {} });
single.controller.level = 4;
assert.equal(rules.policy(single.name).values.specialists, false);
assert.equal(rules.policy(single.name).specialistsStage.reason, 'rcl_below_5');
single.controller.level = 5;
assert.equal(rules.policy(single.name).values.specialists, true);
assert.equal(rules.policy(single.name).specialistsStage.setting, 'auto');
const warehouse = single.storage;
delete single.storage;
assert.equal(rules.policy(single.name).specialistsStage.reason, 'storage_unavailable');
single.storage = warehouse;
rules.save('retainedAuto');
rules.use('defense');
assert.equal(rules.policy(single.name).values.specialists, false);
rules.use('retainedAuto');
assert.equal(rules.policy(single.name).values.specialists, true);
rules.set('specialists', false, single.name);
assert.equal(rules.policy(single.name).values.specialists, false);
rules.set('specialists', 'auto', single.name);
assert.equal(rules.policy(single.name).values.specialists, true);
single.controller.level = 4;
assert.equal(rules.policy(single.name).values.specialists, false, 'downgrade reevaluates the stage');
assert.throws(() => rules.set('specialists', 'always'));
console.log('PASS three-Link relay, specialist staffing and automatic room stages');

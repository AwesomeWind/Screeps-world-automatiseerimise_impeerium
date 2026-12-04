import assert from 'node:assert/strict';
import { reset, room, structure, creep, store } from './world.mjs';
import { RoomEconomy } from '../room.js';
import { Production } from '../industry.js';
reset();
const r = room('W3N3', 4),
    home = r.name;
structure(r, 'spawn', { energy: 300 });
structure(r, 'tower', { energy: 1000 }).store = store({ energy: 1000 }, 1000);
for (let i = 0; i < 5; i++)
    structure(r, 'extension', { energy: 50 }, 25 + i, 28).store = store({ energy: 50 }, 50);
const source = r.find(FIND_SOURCES)[0];
const unit = (name, role, body) => creep(r, name, body, { colony: { role, home } });
const worker = unit('one', 'worker', [WORK, CARRY, MOVE]),
    extra = unit('two', 'worker', [WORK, CARRY, MOVE]);
const miner = unit('miner', 'miner', [WORK, CARRY, MOVE]);
miner.memory.colony.source = source.id;
const units = [
    worker,
    extra,
    miner,
    unit('haul', 'hauler', [CARRY, MOVE]),
    unit('lift', 'hauler', [CARRY, MOVE])
];
const memory = { healthySince: -50 },
    policy = {
        reserveEnergy: 12000,
        workers: 2,
        buildSites: 3,
        industry: true,
        reaction: 'OH',
        commodity: 'battery',
        stockTarget: 1000
    };
const context = () => new RoomEconomy(r, units, policy, memory, true);
let ctx = context();
assert.equal(ctx.summary.objective?.goal, 'build_storage', 'RCL4 economy needs its first warehouse');
const warehouse = structure(r, 'storage', { energy: 6000, O: 5000, H: 5000 });
ctx = context();
assert.equal(ctx.summary.objective.goal, 'rebuild_reserve');
extra.store.energy = 50;
ctx.worker(extra);
assert.equal(extra.intent?.args[0]?.id, warehouse.id, 'reserve assistance deposits carried energy');
warehouse.store.energy = 12001;
ctx = context();
assert.equal(ctx.summary.objective.goal, 'rebuild_reserve');
warehouse.store.energy = 14000;
ctx = context();
assert.equal(ctx.summary.objective.goal, 'advance_controller');
assert.equal(ctx.summary.progression.goal, 'rcl5');
r.controller.level = 8;
warehouse.store.energy = 90000;
structure(r, 'terminal', { energy: 5000 });
const labs = [
    structure(r, 'lab', { O: 100 }, 20, 21),
    structure(r, 'lab', { H: 100 }, 21, 21),
    structure(r, 'lab', { OH: 5 }, 22, 21)
];
labs.forEach((l, i) => {
    l.mineralType = ['O', 'H', 'OH'][i];
    l.runReaction = () => 0;
});
const factory = structure(r, 'factory', { energy: 600 });
factory.produce = () => 0;
Game.time += 100;
ctx = context();
ctx.canInvest = true;
new Production({ boosts: {} }, [ctx]).plan(ctx);
assert.equal(ctx.summary.objective.goal, 'produce');
assert.ok(
    ctx.freight.requests.some((j) => j.to === factory && j.n >= 1200),
    'preload multiple factory cycles'
);
assert.ok(
    !ctx.freight.requests.some((j) => j.from === labs[2]),
    'do not make a freight trip for one output batch'
);
warehouse.store.OH = 1000;
warehouse.store.battery = 1000;
memory.surplusSince = Game.time - 30;
ctx = context();
assert.equal(ctx.summary.objective.goal, 'gain_gcl');
assert.equal(ctx.summary.progression?.goal, 'gcl');
// A small final deficit must not schedule a full carrier load of each precursor.
globalThis.REACTIONS = { ...REACTIONS, U: { O: 'UO' }, UO: { OH: 'UHO2' } };
warehouse.store.U = 500;
warehouse.store.UHO2 = 990;
policy.reaction = 'UHO2';
ctx = context();
new Production({ boosts: {} }, [ctx]).plan(ctx);
assert.equal(memory.labBatch.product, 'UO');
assert.equal(memory.labBatch.target, 10);
warehouse.store.UO = 10;
memory.labBatch.target = 200;
ctx = context();
new Production({ boosts: {} }, [ctx]).plan(ctx);
assert.equal(ctx.summary.industry.labProduct, 'UHO2');
// The reagents are still available while a hauler is moving them between labs.
warehouse.store.UO = 0;
units.find((c) => c.memory.colony.role === 'hauler').store.UO = 10;
ctx = context();
new Production({ boosts: {} }, [ctx]).plan(ctx);
assert.equal(ctx.summary.industry.labProduct, 'UHO2', 'do not switch back to a precursor during transit');
policy.stockTarget = 980;
ctx = context();
new Production({ boosts: {} }, [ctx]).plan(ctx);
assert.equal(memory.labBatch, undefined, 'cancel work when a new policy already meets its stock target');
console.log('PASS infrastructure, reserve hysteresis, later controller growth and industrial batches');

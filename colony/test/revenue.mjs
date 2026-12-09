import assert from 'node:assert/strict';
import { reset, room, structure, creep, Position } from './world.mjs';
import { RoomEconomy } from '../room.js';
import { Production } from '../industry.js';
import { energyBudget, settleCash } from '../revenue.js';
import { confirmRemotePickup, recordRemoteDelivery } from '../remote-ledger.js';

reset();
Game.time = 100;
const r = room('W49N41', 6);
r.energyAvailable = 300;
r.energyCapacityAvailable = 1300;
r.controller.progress = 2000;
r.controller.progressTotal = 80000;
structure(r, 'spawn', { energy: 300 }, 24, 24);
structure(r, 'tower', { energy: 500 }, 25, 26);
const stock = structure(r, 'storage', { energy: 22400 }, 25, 25);
const terminal = structure(r, 'terminal', {}, 24, 25);
const worker = creep(r, 'worker', [WORK, WORK, CARRY, MOVE], { colony: { role: 'worker', home: r.name } });
const hauler = creep(r, 'carrier', [CARRY, MOVE], { colony: { role: 'hauler', home: r.name } });
const policy = {
    trade: true, industry: false, workers: 3, reserveEnergy: 12000, saleReserve: 3000, energyPrice: 0.05, buildSites: 3
};
const memory = { healthySince: 50 };
r.objects[FIND_MY_CONSTRUCTION_SITES] = [{
    id: 'milestone', my: true, structureType: 'link', progress: 2000, progressTotal: 5000,
    pos: new Position(23, 23, r.name)
}];
function withBacklog() {
    const ctx = new RoomEconomy(r, [worker, hauler], policy, memory, true);
    ctx.summary.health = 'stable';
    ctx.summary.reason = 'haul_backlog';
    ctx.canInvest = false;
    return ctx;
}
let ctx = withBacklog();
const budget = energyBudget(ctx, 0);
assert.equal(budget.upgradeHold, 600);
assert.equal(budget.constructionHold, 3000);
assert.equal(budget.floor, 18600);
assert.equal(budget.reason, 'ready');
const state = { boosts: {}, rooms: { [r.name]: memory } };
let p = new Production(state, [ctx]);
p.plan(ctx);
assert.ok(
    !ctx.freight.requests.some((o) => o.from === stock && o.to === terminal),
    'market never takes a separate hauler trip during backlog'
);
hauler.store.energy = 50;
hauler.memory.colony.fieldTrip = { source: 'mine', start: Game.time - 10, remaining: 50 };
hauler.pos = new Position(23, 24, r.name);
assert.ok(ctx.flow.deliver(hauler, stock));
assert.equal(hauler.memory.colony.task.target, stock.id, 'the shared approach keeps the original arrival tile');
hauler.pos = new Position(25, 24, r.name);
assert.ok(ctx.flow.deliver(hauler, stock));
assert.equal(hauler.intent.args[0].id, terminal.id, 'staging uses a field return already next to the Terminal');
hauler.store.energy = 0;
delete hauler.memory.colony.fieldTrip;

stock.store.energy = 17400;
terminal.store.energy = 5000;
ctx = withBacklog();
const orders = [
    { id: 'near', type: ORDER_BUY, roomName: 'W48N41', price: 10, amount: 5000, remainingAmount: 5000 },
    { id: 'far', type: ORDER_BUY, roomName: 'W18N41', price: 12, amount: 5000, remainingAmount: 5000 }
];
Game.market.getAllOrders = ({ type }) => type === ORDER_BUY ? orders : [];
Game.market.calcTransactionCost = (n, from, to) => Math.ceil(n * (to === 'W48N41' ? 0.1 : 0.8));
const calls = [];
Game.market.deal = (id, n, dest) => {
    calls.push([id, n, dest]);
    return OK;
};
function trade() {
    const production = new Production(state, [ctx]);
    production.plan(ctx);
    production.trade(ctx);
}
trade();
assert.deepEqual(calls, [['near', 3454, r.name]], 'best effective credits respects the floor including fee');
assert.equal(ctx.summary.terminal.fee, 346);
r.energyAvailable = 200;
Game.time += 25;
ctx = withBacklog();
assert.equal(energyBudget(ctx, 0).reason, 'spawn_refill');
trade();
assert.equal(calls.length, 1);
r.energyAvailable = 300;
ctx.memory.drainUntil = Game.time + 1;
assert.equal(energyBudget(ctx, 0).reason, 'reserves_falling');
delete ctx.memory.drainUntil;
state.priceRules = { energy: { manual: 10 } };
trade();
assert.equal(calls.length, 1, 'manual floor includes the energy spent on fees');
r.controller.ticksToDowngrade = 250;
assert.equal(energyBudget(ctx, 0).reason, 'controller_risk');

Game.market.outgoingTransactions = [
    { transactionId: 'sale', time: Game.time, from: r.name, to: 'W48N41', amount: 3454,
        resourceType: 'energy', order: { id: 'near', price: 10 } },
    { transactionId: 'transfer', time: Game.time, from: r.name, to: 'W48N41', amount: 700, resourceType: 'energy' }
];
Game.market.incomingTransactions = [
    { transactionId: 'buy', time: Game.time, from: 'W48N41', to: r.name, amount: 15,
        resourceType: 'H', order: { id: 'buy-h', price: 11 } }
];
settleCash(state, [ctx]);
settleCash(state, [ctx]);
assert.equal(memory.roomCash.sales, 34540);
assert.equal(memory.roomCash.purchases, 165);
assert.equal(memory.roomCash.net, 34375);
assert.equal(memory.roomCash.soldEnergy, 3454);

const cm = hauler.memory.colony;
const courier = creep(r, 'remote-carrier', [CARRY, MOVE], {
    colony: { role: 'courier', home: r.name, operation: 'remote' }
});
courier.store.energy = 50;
const loaded = new RoomEconomy(r, [worker, hauler, courier], policy, memory, true);
assert.equal(loaded.industrialStock(RESOURCE_ENERGY), 22400, 'remote cargo at home is still in transit');
cm.remotePickup = { before: 0, tick: Game.time, origin: 'W48N41' };
const window = {};
assert.equal(recordRemoteDelivery(cm, window, 40, true), 0, 'an instruction does not add external inventory');
hauler.store.energy = 40;
Game.time++;
confirmRemotePickup(hauler);
assert.equal(cm.remoteCargo.energy, 40);
recordRemoteDelivery(cm, window, 25, false);
recordRemoteDelivery(cm, window, 30, true);
assert.equal(window.external.W48N41.localUse, 25);
assert.equal(window.external.W48N41.warehouse, 15, 'count only the actual external share of a mixed shipment');
assert.equal(cm.remoteCargo, undefined);
console.log('PASS independent energy liquidation, development protection, actual cash and tagged remote delivery');

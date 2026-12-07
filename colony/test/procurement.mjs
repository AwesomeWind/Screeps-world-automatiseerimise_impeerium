import assert from 'node:assert/strict';
import { loop } from '../main.js';
import { Procurement } from '../procurement.js';
import { creep, reset, room, structure } from './world.mjs';

reset();
const r = room('W49N41', 8);
structure(r, 'spawn', { energy: 300 });
structure(r, 'storage', { energy: 100000 });
const terminal = structure(r, 'terminal', { energy: 2000 }, 25, 26);
const oxygen = structure(r, 'lab', { O: 290 }, 26, 19);
oxygen.mineralType = 'O';
const hydrogen = structure(r, 'lab', {}, 25, 19);
const output = structure(r, 'lab', {}, 25, 20);
output.runReaction = () => OK;
for (const [name, body] of [
    ['miner', [WORK, MOVE]],
    ['worker', [WORK, CARRY, MOVE]],
    ['hauler', [CARRY, MOVE]]
]) {
    creep(r, name, body, { colony: { role: name, home: r.name } });
}
Game.market.credits = 30;
Game.market.orders = { own: true };
const order = (id, price, roomName, n = 100) => ({
    id,
    type: ORDER_SELL,
    resourceType: 'H',
    roomName,
    price,
    amount: n,
    remainingAmount: n
});
Game.market.getAllOrders = ({ resourceType, type }) =>
    resourceType === 'H' && type === ORDER_SELL
        ? [order('own', 0.01, 'W1N1'), order('far', 0.3, 'W9N9'), order('near', 0.4, 'W49N42')]
        : [];
Game.market.calcTransactionCost = (n, from) => Math.ceil(n * (from === 'W9N9' ? 0.5 : 0.02));
let calls = [];
Game.market.deal = (...args) => {
    calls.push(args);
    return OK;
};
const check = () => Colony.status(r.name).procurement;
loop();
Game.time += 30;
loop();
assert.equal(check().mode, 'observe');
assert.equal(check().needs[0].resource, 'H');
assert.equal(check().needs[0].gap, 100);
assert.equal(calls.length, 0);

Colony.set('purchaseMode', 'buy', r.name);
Colony.set('purchaseBudget', 20, r.name);
Colony.set('purchaseCreditReserve', 10, r.name);
Colony.set('energyPrice', 1, r.name);
Colony.priceRule('H', { maxBuy: 0.41 });
Game.time += 30;
loop();
assert.equal(check().reason, 'price_ceiling');
assert.equal(calls.length, 0);
Colony.priceRule('H', { maxBuy: 0.45 });
Game.time += 30;
loop();
assert.deepEqual(calls, [['near', 50, r.name]]);
assert.equal(check().receipt.status, 'submitted');
assert.equal(check().spent, 0);
const tick = Game.time;
Game.time++;
Game.market.credits -= 20;
terminal.store.H = 50;
Game.market.incomingTransactions = [
    {
        transactionId: 'purchase-1',
        time: tick + 1,
        resourceType: 'H',
        from: 'W49N42',
        to: r.name,
        amount: 50,
        order: { id: 'near', type: ORDER_SELL, price: 0.4 }
    }
];
loop();
assert.equal(check().spent, 20);
assert.equal(check().receipt.status, 'confirmed');
assert.equal(check().receipt.transaction, 'purchase-1');
assert.equal(check().needs[0].gap, 50);
Game.time += 50;
loop();
assert.equal(calls.length, 1);
assert.equal(check().reason, 'budget_exhausted');
// A stale order can be partly filled. Charge the amount the market actually settled.
Colony.set('purchaseBudget', 60, r.name);
Game.market.credits = 100;
Game.time += 30;
loop();
assert.deepEqual(calls.at(-1), ['near', 50, r.name]);
const partialAt = Game.time;
Game.time++;
terminal.store.H += 20;
Game.market.incomingTransactions.push({
    transactionId: 'short',
    time: partialAt,
    resourceType: 'H',
    from: 'W49N42',
    to: r.name,
    amount: 20,
    order: { id: 'near', type: ORDER_SELL, price: 0.4 }
});
loop();
assert.equal(check().receipt.status, 'confirmed');
assert.equal(check().receipt.filled, 20);
assert.equal(check().spent, 28);

// A missing receipt keeps a reservation, even if another resource still has an order.
Game.time += 25;
loop();
assert.equal(check().receipt.status, 'submitted');
const sent = calls.length;
Game.time += 26;
loop();
assert.equal(check().receipt.status, 'unconfirmed');
assert.equal(check().spent, 28);
Game.time += 50;
loop();
assert.equal(calls.length, sent);
assert.throws(() => Colony.set('purchaseMode', 'yes'));
assert.throws(() => Colony.priceRule('pixel', { maxBuy: 1 }));
// Two rooms cannot spend the same credits or take the same listed quantity in one tick.
const candidate = (name) => {
    const room = { name, terminal, controller: { my: true } };
    return {
        room,
        memory: {},
        stock: [terminal],
        energy: 50000,
        controllerAccess: true,
        policy: {
            purchaseMode: 'buy',
            purchaseBudget: 20,
            purchaseCreditReserve: 10,
            energyPrice: 1,
            reserveEnergy: 12000
        },
        summary: { health: 'stable' },
        construction: { alert: false }
    };
};
const rooms = [candidate('W2N1'), candidate('W2N2')];
const purchase = new Procurement({ priceRules: { H: { maxBuy: 0.45 } } }, rooms);
const plan = { inputs: { H: 100 }, protected: {}, total: () => 0, fieldStock: () => 0 };
Game.market.credits = 30;
assert.equal(purchase.run(rooms[0], plan, new Map(), new Map()), true);
assert.equal(purchase.run(rooms[1], plan, new Map(), new Map()), false);
assert.equal(rooms[1].summary.procurement.reason, 'credits_reserved');

// A room with a one-deal cap cannot spend its leftover budget on another shipment.
const once = candidate('W2N3');
once.policy.purchaseDealLimit = 1;
once.policy.purchaseLot = 40;
once.policy.purchaseBudget = 100;
Game.market.credits = 150;
const one = new Procurement({ priceRules: { H: { maxBuy: 0.45 } } }, [once]);
assert.equal(one.run(once, plan, new Map(), new Map()), true);
assert.equal(once.memory.procurement.submissions, 1);
const request = once.memory.procurement.receipt;
assert.equal(request.quantity, 40);
Game.time++;
Game.market.incomingTransactions = [
    {
        transactionId: 'one-deal',
        time: request.tick,
        resourceType: 'H',
        from: request.from,
        to: once.room.name,
        amount: request.quantity / 2,
        order: { id: request.order, price: request.price }
    }
];
const spentCalls = calls.length;
Game.time += 30;
const afterOne = new Procurement({ priceRules: { H: { maxBuy: 0.45 } } }, [once]);
assert.equal(afterOne.run(once, plan, new Map(), new Map()), false);
assert.equal(calls.length, spentCalls);
assert.equal(once.summary.procurement.reason, 'deal_limit');
assert.ok(once.memory.procurement.spent < once.policy.purchaseBudget);

reset();
COMMODITIES.test_product = { amount: 10, components: { Z: 25, energy: 10 } };
const factoryRoom = room('W7N7', 8);
structure(factoryRoom, 'spawn', { energy: 300 });
structure(factoryRoom, 'storage', { energy: 100000 });
structure(factoryRoom, 'terminal', { energy: 2000 });
structure(factoryRoom, 'factory', {});
structure(factoryRoom, 'container', { Z: 25 }, 24, 24);
for (const [role, body] of [
    ['worker', [WORK, CARRY, MOVE]],
    ['hauler', [CARRY, MOVE]]
])
    creep(factoryRoom, role, body, { colony: { role, home: factoryRoom.name } });
loop();
Colony.set('commodity', 'test_product', factoryRoom.name);
Game.time += 30;
loop();
assert.deepEqual(
    Colony.status(factoryRoom.name).procurement.needs.map((n) => [n.resource, n.target, n.gap]),
    [['Z', 100, 75]]
);
console.log(
    'PASS production purchase quote, permission, price ceiling, budget, settlement and factory input'
);

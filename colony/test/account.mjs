import assert from 'node:assert/strict';
import { reset } from './world.mjs';
import { loop } from '../main.js';

reset();
Game.shard = { name: 'shard3', access: true };
Game.resources = { pixel: 12, cpuUnlock: 1, accessKey: 2 };
Game.cpu.bucket = 10000;
Game.market.credits = 100;
const orders = [
    { id: 'own', type: 'buy', resourceType: 'pixel', price: 100, amount: 200, remainingAmount: 200 },
    { id: 'first', type: 'buy', resourceType: 'pixel', price: 10, amount: 2, remainingAmount: 50 },
    { id: 'second', type: 'buy', resourceType: 'pixel', price: 8, amount: 6, remainingAmount: 6 },
    { id: 'ask', type: 'sell', resourceType: 'cpuUnlock', price: 20, amount: 3, remainingAmount: 3 }
];
Game.market.orders = { own: orders[0] };
Game.market.getAllOrders = ({ resourceType }) => orders.filter((o) => o.resourceType === resourceType);
Game.market.getOrderById = (id) => orders.find((o) => o.id === id);
const calls = [];
Game.market.deal = (...args) => {
    calls.push(args);
    return OK;
};
Game.cpu.generatePixel = () => {
    calls.push('pixel');
    return OK;
};
const tick = () => {
    Game.time++;
    loop();
};
tick();
assert.equal(typeof Colony.account, 'function', 'account console is installed');
const view = Colony.account();
assert.equal(view.inventory.pixel, 12);
assert.deepEqual(Object.values(view.policy.permissions), [false, false, false, false, false]);
assert.equal(view.quotes.pixel.bid.price, 10);
assert.equal(view.quotes.pixel.bid.available, 2);
view.policy.permissions.sell = true;
tick();
assert.equal(calls.length, 0);
assert.throws(() => Colony.configureAccount({ permissions: { sell: 'yes' } }));
Colony.configureAccount({ rules: { pixel: { stock: 5, lot: 5, minSell: 9 } }, permissions: { sell: true } });
tick();
assert.deepEqual(calls, [], 'persist the execution ticket before spending');
assert.equal(Colony.account().quotes.pixel.bid.credits, 44);
tick();
assert.deepEqual(calls, [['first', 2]]);
// OK just schedules an intent. Simulate a global reset and delayed settlement.
global.Memory = JSON.parse(JSON.stringify(Memory));
tick();
assert.equal(calls.length, 1);
Game.resources.pixel -= 2;
Game.market.credits += 20;
orders[1].amount = 0;
orders[1].remainingAmount -= 2;
Game.market.outgoingTransactions = [
    {
        time: Game.time,
        resourceType: 'pixel',
        amount: 2,
        transactionId: 'receipt-1',
        order: { id: 'first', price: 10 }
    }
];
tick();
assert.equal(Colony.account().last.status, 'confirmed');
assert.equal(Colony.account().last.quantity, 2);
assert.deepEqual(Colony.account().last.transactions, ['receipt-1']);
Colony.configureAccount({
    permissions: { sell: false, buy: true },
    creditFloor: 95,
    rules: { cpuUnlock: { stock: 5, lot: 3, maxBuy: 21 } }
});
tick();
tick();
assert.deepEqual(calls.at(-1), ['ask', 1]);
Game.resources.cpuUnlock++;
Game.market.credits -= 20;
orders[3].amount--;
orders[3].remainingAmount--;
tick();
assert.equal(Colony.account().last.status, 'confirmed');
Colony.configureAccount({
    permissions: { buy: false, producePixel: true },
    pixel: { shard: 'shard3', maxRecoveryTicks: 500 }
});
Memory.colony.cpuHistory.summary = {
    ...Memory.colony.cpuHistory.summary,
    mean: 10,
    limit: 50,
    samples: 100,
    missingTicks: 0
};
tick();
assert.equal(Colony.account().assessment.producePixel.reason, 'stock_ceiling');
Colony.configureAccount({ pixel: { maxStock: 25, minBid: 9 } });
tick();
assert.equal(Colony.account().assessment.producePixel.reason, 'bid_below_production_floor');
Colony.configureAccount({ pixel: { minBid: 8 } });
tick();
tick();
assert.equal(calls.at(-1), 'pixel');
Game.resources.pixel++;
Game.cpu.bucket = 35;
tick();
assert.equal(Colony.account().last.status, 'confirmed');
assert.ok(Colony.account().shards.shard3.pixel.recoveryTicks > 0);
assert.equal(Colony.account().quotes.pixel.bid.quantity, 5);
assert.equal(Colony.account().quotes.pixel.bid.credits, 40);
// Even an authorized sale must recheck its price between authorization and execution.
Colony.configureAccount({
    permissions: { producePixel: false, sell: true },
    rules: { pixel: { minSell: 8, lot: 12, stock: 0 } }
});
tick();
const oldCalls = calls.length;
orders[2].price = 2;
tick();
tick();
assert.equal(calls.length, oldCalls);
assert.equal(Colony.account().last.status, 'refused');
assert.throws(() =>
    Colony.configureAccount({ permissions: { buy: true }, rules: { pixel: { maxBuy: 100, minSell: 1 } } })
);
assert.equal(Colony.account().policy.permissions.buy, false);
orders[2].price = 8;
Colony.configureAccount({ rules: { pixel: { lot: 4, minSell: 7 } } });
tick();
tick();
assert.deepEqual(calls.at(-1), ['second', 4]);
Game.resources.pixel--;
Game.market.credits += 38;
Game.market.outgoingTransactions = [
    { time: Game.time, resourceType: 'energy', amount: 10, order: { id: 'room-trade', price: 3 } }
];
orders[2].amount--;
orders[2].remainingAmount--;
tick();
assert.equal(Colony.account().last.quantity, 1);
assert.equal(Colony.account().last.evidence, 'inventory_credits_and_order');
console.log(
    'PASS account default observation, order depth, separate permissions, price limits, credit floor and settlement'
);

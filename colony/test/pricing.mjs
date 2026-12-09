import assert from 'node:assert/strict';
import { reset, room, structure, creep } from './world.mjs';
import { loop } from '../main.js';

reset();
const home = room('W1N1', 8);
structure(home, 'spawn');
structure(home, 'storage', { energy: 80000, H: 1000, O: 2000, OH: 8000, Z: 9000 });
structure(home, 'terminal', { energy: 12000, OH: 2000, Z: 5000 });
creep(home, 'worker', [WORK, CARRY, MOVE]);
creep(home, 'carrier', [CARRY, MOVE]);
Game.resources = { pixel: 12, cpuUnlock: 0, accessKey: 0 };
global.COMMODITIES.battery = { amount: 50, components: { energy: 600 } };
const today = Date.UTC(2026, 11, 2, 12);
const date = Date.now;
Date.now = () => today;
function history(res) {
    return Array.from({ length: 8 }, (_, i) => ({
        resourceType: res,
        date: new Date(today - i * 86400000).toISOString().slice(0, 10),
        avgPrice: i === 0 ? 2 : 10,
        transactions: 10,
        volume: 200,
        stddevPrice: 1
    }));
}
let histories = {};
Game.market.getHistory = (res) => histories[res] || history(res);
let books = {
    pixel: [
        [12, 2],
        [10, 4]
    ],
    OH: [[12, 100]],
    O: [[8, 100]],
    H: [[7, 100]],
    Z: [
        [13, 50],
        [12, 50]
    ],
    energy: [[1, 2000]],
    battery: [[14, 100]]
};
let index = 0;
Game.market.getAllOrders = ({ resourceType }) =>
    (books[resourceType] || []).map(([price, amount]) => ({
        id: String(++index),
        resourceType,
        type: 'buy',
        price,
        amount,
        remainingAmount: amount,
        ...(['pixel', 'cpuUnlock', 'accessKey'].includes(resourceType) ? {} : { roomName: 'W2N2' })
    }));
Game.market.calcTransactionCost = (n) => Math.ceil(n / 10);
let deals = 0;
Game.market.deal = () => {
    deals++;
    return OK;
};
loop();
assert.equal(typeof Colony.pricing, 'function', 'read-only lot pricing available in the game console');
Colony.set('trade', false, home.name);
Game.time += 30;
loop();
const baseline = deals;
Colony.configureAccount({ rules: { pixel: { stock: 1, lot: 5, minSell: 9 } } });
Game.time++;
loop();
const px = () => Colony.account().pricing.pixel;
assert.equal(px().quote.quantity, 5);
assert.equal(px().quote.net, 54);
assert.equal(px().history.days, 7);
assert.equal(px().history.today.avgPrice, 2);
assert.equal(px().history.median, 10);
assert.equal(px().floor.unit, 9.5);
assert.ok(px().history.todayWarning);
assert.equal(px().permission, false);
histories.pixel = [...history('pixel'), history('pixel')[1]];
Game.time += 500;
loop();
assert.equal(px().history.reason, 'ambiguous_dates');
assert.equal(px().history.median, null);
assert.equal(px().floor.unit, 9);
assert.equal(px().floor.source, 'manual');
Colony.configureAccount({ rules: { pixel: { minSell: 0 } } });
assert.equal(px().verdict, 'observe');
const book = (resource, lot = 100) => Colony.pricing(resource, { room: home.name, lot });
const oh = book('OH');
assert.equal(oh.floor.source, 'ingredients');
assert.equal(oh.floor.total, 1499);
assert.equal(oh.quote.net, 1199.5);
assert.equal(oh.verdict, 'wait');
const zinc = book('Z');
assert.equal(zinc.verdict, 'sell');
assert.equal(zinc.permission, false);
assert.equal(zinc.quote.net, 1249.5);
assert.equal(zinc.floor.total, 950);
Colony.priceRule('Z', { manual: 14 });
assert.equal(book('Z').floor.source, 'manual');
assert.equal(book('Z').verdict, 'wait');
Colony.priceRule('Z', null);
assert.equal(book('Z').verdict, 'sell');
Colony.priceRule('raw', { discount: 0.8 });
assert.equal(book('Z').floor.total, 800);
assert.throws(() => Colony.priceRule('raw', { discount: -1 }));
books.H = [[7, 2]];
Game.time++;
assert.equal(book('OH').verdict, 'observe');
Colony.priceRule('OH', { manual: 14 });
assert.equal(book('OH').costStatus, 'unknown');
assert.equal(book('OH').verdict, 'wait');
Colony.priceRule('OH', null);
Memory.colony.rooms[home.name].energyFlow.lastWindow = {
    start: Game.time - 300,
    end: Game.time,
    external: { W1N2: { warehouse: 420, localUse: 40, spawnEnergy: 300, cpu: 1, creepTicks: 150 } }
};
const battery = book('battery', 25);
assert.equal(battery.ingredients[0].required, 600);
assert.equal(battery.ingredients[0].warehouse, 92000);
assert.equal(battery.ingredients[0].external.routes.W1N2.warehouse, 420);
assert.equal(battery.floor.source, 'ingredients');
assert.equal(battery.floor.total, 298.5);
assert.equal(battery.directMargin, battery.quote.net - 298.5);
assert.equal(battery.reason, 'inventory_reserved');
books.Z = [[13, 10]];
Game.time++;
assert.equal(book('Z').verdict, 'observe');
histories.Z = [history('Z')[1]];
Game.time += 500;
assert.equal(book('Z').history.reason, 'thin_history');
assert.equal(book('energy', 1000000).verdict, 'observe');
histories.Z = history('Z').map((r) => ({ ...r, stddevPrice: 100 }));
Game.time += 500;
assert.equal(book('Z').history.reason, 'thin_history');
assert.throws(() => Colony.priceRule('account', { manual: 1 }));
assert.throws(() => Colony.priceRule('__proto__', { manual: 1 }));
assert.equal(deals, baseline);
assert.equal(Colony.account().policy.permissions.sell, false);
Date.now = date;
console.log(
    'PASS shadow pricing: seven dates, ambiguous scope, liquidity, manual/category rules, net recipe cost and no trades'
);

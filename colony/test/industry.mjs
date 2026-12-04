import assert from 'node:assert/strict';
import { reset, room, structure, creep } from './world.mjs';
import { loop } from '../main.js';
reset();
const r = room('W3N1', 8);
structure(r, 'spawn', { energy: 300 });
const storage = structure(r, 'storage', { energy: 50000, O: 1000, H: 1000 });
const terminal = structure(r, 'terminal', { energy: 10000, O: 2500, Z: 5000 });
const [a, b, out] = [
    structure(r, 'lab', { O: 100 }, 22, 22),
    structure(r, 'lab', { H: 100 }, 23, 22),
    structure(r, 'lab', {}, 22, 23)
];
a.mineralType = 'O';
b.mineralType = 'H';
for (const lab of [a, b, out])
    lab.runReaction = (x, y) => {
        lab.reaction = [x.id, y.id];
        return OK;
    };
const factory = structure(r, 'factory', { energy: 600 });
factory.produce = (p) => {
    factory.made = p;
    return OK;
};
const worker = creep(r, 'worker', [WORK, CARRY, MOVE]);
const hauler = creep(r, 'hauler', [CARRY, MOVE]);
loop();
Colony.set('saleReserve', 0);
Game.time = 101;
const deals = [];
Game.market.getAllOrders = ({ resourceType }) => [
    { type: 'buy', id: resourceType, roomName: 'W8N8', amount: 10000, remainingAmount: 10000, price: 1 }
];
Game.market.deal = (...args) => {
    deals.push(args);
    return OK;
};
loop();
assert.deepEqual(out.reaction, [a.id, b.id], 'reaction should consume the configured reagents');
assert.equal(factory.made, 'battery');
assert.ok(deals.length, 'surplus should be sold');
for (const [id, quantity] of deals) if (id === 'O') assert.ok(quantity <= 2500);
const target = room('W3N2', 6);
structure(target, 'spawn');
structure(target, 'terminal', { energy: 100 });
terminal.send = (res, n, name) => {
    terminal.sent = { res, n, name };
    return OK;
};
Game.time += 25;
loop();
assert.equal(terminal.sent.name, target.name);
const depleted = room('W3N3', 6);
structure(depleted, 'terminal', { energy: 1 });
Game.time += 25;
loop();
assert.equal(terminal.sent.name, depleted.name, 'support the room with the largest proportional deficit');
depleted.terminal.store.energy = 15000;
out.mineralType = 'LH';
out.store.LH = 100;
out.store.energy = 100;
worker.pos = out.pos;
out.boostCreep = (c) => {
    out.boosted = c.name;
    return OK;
};
Colony.boost(worker.name, 'LH');
Game.time++;
loop();
assert.equal(out.boosted, worker.name);
worker.body[0].boost = 'LH';
Game.time++;
loop();
assert.ok(!Memory.colony.boosts[worker.name]);
// Isolate input replenishment after finished product has been removed.
delete out.store.LH;
out.mineralType = undefined;
delete a.store.O;
a.mineralType = undefined;
Game.time++;
loop();
assert.equal(hauler.intent.action, 'withdraw');
assert.equal(hauler.intent.args[1], 'O');
Game.time++;
hauler.store.O = 50;
loop();
assert.equal(hauler.intent.action, 'transfer');
assert.equal(hauler.intent.args[0].id, a.id);
// A mature second room needs H for its labs. An internal shipment wins over selling it.
structure(target, 'storage', { energy: 45000, O: 2000 });
for (let i = 0; i < 3; i++) {
    const lab = structure(target, 'lab', {}, 23 + i, 24);
    lab.runReaction = () => OK;
}
creep(target, 'otherWorker', [WORK, CARRY, MOVE]);
creep(target, 'otherHauler', [CARRY, MOVE]);
terminal.store.H = 6000;
Game.time++;
loop();
Game.time += 30;
loop();
assert.equal(terminal.sent.res, 'H');
assert.equal(terminal.sent.name, target.name);
const mineral = { id: 'mineral', pos: storage.pos, mineralType: 'Z', mineralAmount: 2000 };
r.objects[FIND_MINERALS] = [mineral];
structure(r, 'extractor');
const driller = creep(r, 'driller', [WORK, CARRY, MOVE], { colony: { role: 'driller', home: r.name } });
Game.time++;
loop();
assert.equal(driller.intent.action, 'harvest');
assert.equal(driller.intent.args[0], mineral);
r.objects[FIND_STRUCTURES] = r.objects[FIND_STRUCTURES].filter((s) => s.structureType !== 'extractor');
driller.intent = undefined;
Game.time++;
loop();
assert.equal(driller.intent, undefined, 'a destroyed extractor must suspend drilling');
console.log('PASS industry, input logistics, boost, net market deal and internal terminal priority');

import test from 'node:test';
import assert from 'node:assert/strict';
import { reset, room, structure, creep, Position } from './world.mjs';
import { loop } from '../main.js';
import { moveLocal } from '../logistics.js';

function home(energy = 30000) {
    reset();
    const r = room('W1N1', 8);
    structure(r, 'spawn', { energy: 300 });
    const storage = structure(r, 'storage', { energy }, 31, 24);
    const worker = creep(r, 'worker', [WORK, CARRY, MOVE]);
    return { r, storage, worker };
}
function next() {
    Game.time++;
    loop();
}
test('a stationary hauler retries around traffic, then uses its ordinary route after moving', () => {
    reset();
    const r = room();
    Memory.colony = { rooms: { [r.name]: { energyFlow: {} } } };
    const bin = structure(r, 'container', { energy: 800 }, 31, 24);
    const h = creep(r, 'hauler', [CARRY, MOVE], { colony: { role: 'hauler', home: r.name } });
    const move = () => {
        Game.time++;
        return moveLocal(h, bin, 1);
    };
    for (let i = 0; i < 3; i++) {
        assert.equal(move(), OK);
        assert.equal(h.move.opts.reusePath, 7);
    }
    h.fatigue = 2;
    assert.equal(move(), ERR_TIRED);
    h.fatigue = 0;
    for (let i = 0; i < 3; i++) {
        assert.equal(move(), OK);
        assert.equal(h.move.opts.reusePath, 7);
    }
    assert.equal(move(), OK);
    assert.equal(h.move.opts.reusePath, 0);
    assert.equal(h.move.opts.ignoreCreeps, false);
    assert.equal(Memory.colony.rooms[r.name].energyFlow.haulDetour.tick, Game.time);
    h.pos = new Position(h.pos.x + 1, h.pos.y, r.name);
    assert.equal(move(), OK);
    assert.equal(h.move.opts.reusePath, 7);
});
test('a repeated no-path is local, temporary, and distinct from fatigue', () => {
    reset();
    const r = room();
    structure(r, 'spawn', { energy: 300 });
    const near = structure(r, 'container', { energy: 100 }, 27, 24),
        far = structure(r, 'container', { energy: 100 }, 30, 24);
    const w = creep(r, 'worker', [WORK, CARRY, MOVE]);
    let reachable = false;
    w.withdraw = () => ERR_NOT_IN_RANGE;
    w.moveTo = (o) => (o === near && !reachable ? ERR_NO_PATH : OK);
    next();
    assert.equal(w.memory.colony.task.moveResult, ERR_NO_PATH);
    next();
    next();
    assert.equal(w.memory.colony.task.target, far.id);
    const other = creep(r, 'other', [WORK, CARRY, MOVE]);
    other.withdraw = () => ERR_NOT_IN_RANGE;
    other.moveTo = () => ERR_TIRED;
    for (let i = 0; i < 4; i++) next();
    assert.equal(other.memory.colony.task.target, near.id);
    Game.time += 20;
    reachable = true;
    next();
    assert.equal(w.memory.colony.task.target, near.id);
});
test('dying infrastructure precedes long construction, ordinary repairs wait', () => {
    const { r, worker } = home();
    worker.store.energy = 50;
    const bin = structure(r, 'container', {}, 23, 24);
    bin.hits = 1;
    bin.hitsMax = 250000;
    bin.ticksToDecay = 1;
    const project = { id: 'factory-site', structureType: 'factory', pos: new Position(26, 24, r.name) };
    r.objects[FIND_MY_CONSTRUCTION_SITES] = [project];
    next();
    assert.equal(worker.intent.action, 'repair');
    assert.equal(worker.intent.args[0], bin);
    bin.hits = 100000;
    next();
    assert.equal(worker.intent.action, 'build');
    const road = structure(r, 'road', {}, 22, 22);
    road.hits = 400;
    road.hitsMax = 25000;
    road.ticksToDecay = 5;
    r.getTerrain = () => ({ get: () => TERRAIN_MASK_SWAMP });
    next();
    assert.equal(worker.intent.args[0], road);
});
test('a legacy worker first unloads minerals, including a mixed load', () => {
    const { worker, storage } = home();
    worker.memory.role = 'builder';
    worker.store.Z = 50;
    next();
    assert.equal(worker.intent.action, 'transfer');
    assert.equal(worker.intent.args[0], storage);
    assert.equal(worker.intent.args[1], 'Z');
    worker.store.Z = 10;
    worker.store.energy = 40;
    next();
    assert.equal(worker.intent.args[1], 'Z');
    delete worker.store.Z;
    worker.store.energy = 50;
    next();
    assert.equal(worker.intent.action, 'upgradeController');
});
test('an idle fueled tower saves infrastructure during construction', () => {
    const { r } = home();
    const tower = structure(r, 'tower', { energy: 800 }, 24, 24),
        road = structure(r, 'road', {}, 22, 24);
    road.hits = 5;
    road.hitsMax = 5000;
    road.ticksToDecay = 1;
    tower.repair = (t) => {
        tower.saved = t;
        return OK;
    };
    next();
    assert.equal(tower.saved, road);
});
function market(energy, terminalStock, orders) {
    const { r } = home(energy);
    structure(r, 'terminal', terminalStock);
    creep(r, 'carry', [CARRY, MOVE]);
    Game.market.getAllOrders = ({ resourceType }) => orders.filter((o) => o.resourceType === resourceType);
    Game.market.calcTransactionCost = (n) => Math.ceil(n / 3);
    const calls = [];
    Game.market.deal = (id, n) => {
        calls.push({ id, n });
        return OK;
    };
    loop();
    Game.time += 30;
    loop();
    return calls;
}
const bid = (id, resourceType, price, amount) => ({
    id,
    resourceType,
    type: 'buy',
    roomName: 'W2N2',
    price,
    amount,
    remainingAmount: 5000
});
test('terminal compares executable order quantities', () => {
    assert.deepEqual(
        market(50000, { energy: 5000, Z: 10000 }, [bid('tiny', 'Z', 10, 1), bid('liquid', 'Z', 9, 5000)]),
        [{ id: 'liquid', n: 5000 }]
    );
});
test('an energy sale pays both cargo and transaction energy out of the surplus', () => {
    const [{ n }] = market(10000, { energy: 10000 }, [bid('buy', 'energy', 30, 5000)]);
    assert.equal(n, 3750);
    assert.equal(20000 - n - Math.ceil(n / 3), 15000);
    const estimate = Colony.pricing('energy', { room: 'W1N1', lot: 5000 });
    assert.equal(estimate.quote.quantity, n);
    assert.equal(estimate.quote.fee, Math.ceil(n / 3));
});
test('shadow lot immediately follows config decreases and increases', () => {
    reset();
    Game.shard = { name: 'shard3' };
    Game.resources = { pixel: 20 };
    Game.market.credits = 100;
    Game.market.getAllOrders = ({ resourceType }) =>
        resourceType === 'pixel' ? [bid('pixel', 'pixel', 12, 20)] : [];
    Game.market.getHistory = () => [];
    next();
    Colony.configureAccount({ rules: { pixel: { lot: 5, minSell: 40 } } });
    next();
    for (const lot of [1, 9]) {
        Colony.configureAccount({ rules: { pixel: { lot } } });
        const p = Colony.account().pricing.pixel;
        assert.ok(p.verdict === 'wait' || p.verdict === 'observe');
        if (p.quote) {
            assert.equal(p.quote.quantity, lot);
            assert.equal(p.quote.net, 12 * lot);
        }
        const cached = Colony.account().quotes.pixel?.bid;
        if (cached) assert.equal(cached.lot, lot);
    }
});

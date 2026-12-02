import assert from 'node:assert/strict';
import { reset, room, structure, creep } from './world.mjs';
import { loop } from '../main.js';

const originalNow = Date.now;
let wall = 1800000000000;
Date.now = () => wall;
const items = { pixel: 0, cpuUnlock: 3, accessKey: 2 },
    mail = {},
    actions = [];
function world(name) {
    reset();
    Game.shard = { name, access: name === 'shard3' };
    Game.resources = items;
    Game.cpu.shardLimits = { shard3: 20, shardX: 20 };
    Game.cpu.limit = 20;
    Game.cpu.bucket = 10000;
    Game.cpu.getUsed = () => 18;
    Game.market.credits = 300;
    const r = room('W1N1', 8);
    structure(r, 'spawn', { energy: 300 });
    creep(r, 'worker', [WORK, CARRY, MOVE]);
    creep(r, 'haul', [CARRY, MOVE]);
    Game.cpu.unlock = () => {
        actions.push([name, 'unlock']);
        return OK;
    };
    Game.shard.activateAccess = () => {
        actions.push([name, 'key']);
        return OK;
    };
    return { name, game: Game, memory: Memory };
}
const home = world('shard3'),
    other = world('shardX');
let active;
global.InterShardMemory = {
    getLocal: () => mail[active.name] || '',
    getRemote: (name) => mail[name] || '',
    setLocal: (v) => (mail[active.name] = v)
};
function tick(w) {
    active = w;
    global.Game = w.game;
    global.Memory = w.memory;
    Game.time++;
    loop();
    // A persisted-only runtime on every tick also exercises cache resets.
    w.memory = JSON.parse(JSON.stringify(Memory));
    return Colony.account();
}
function config(p) {
    active = home;
    global.Memory = home.memory;
    global.Game = home.game;
    loop();
    Colony.configureAccount(p);
    home.memory = Memory;
}
function round() {
    wall += 3000;
    tick(home);
    tick(other);
}
home.game.time = 500;
other.game.time = 10000;
for (let i = 0; i < 60; i++) round();
assert.deepEqual(actions, []);
assert.throws(() => Colony.configureAccount({ permissions: { buy: true } }), /shard3/);
config({ permissions: { useCpuUnlock: true }, cpuUnlock: { shard: 'shardX', renewBeforeHours: 1 } });
for (let i = 0; i < 8; i++) round();
assert.deepEqual(actions, [['shardX', 'unlock']]);
const firstFrame = mail.shard3;
items.cpuUnlock--;
for (let i = 0; i < 60; i++) round();
assert.deepEqual(actions, [['shardX', 'unlock']], 'debited item with delayed expiry must not retry');
other.game.cpu.unlocked = true;
other.game.cpu.unlockedTime = wall + 86400000;
for (let i = 0; i < 8; i++) round();
assert.equal(home.memory.colony.accountResources.last.status, 'confirmed');
assert.equal(home.memory.colony.accountResources.last.kind, 'useCpuUnlock');
config({
    permissions: { useCpuUnlock: false, useAccessKey: true },
    accessKey: { shard: 'shardX', renewBeforeHours: 5 }
});
for (let i = 0; i < 10; i++) round();
assert.deepEqual(actions, [
    ['shardX', 'unlock'],
    ['shardX', 'key']
]);
items.accessKey--;
other.game.shard.access = true;
other.game.shard.accessTime = wall + 30 * 86400000;
for (let i = 0; i < 8; i++) round();
assert.equal(home.memory.colony.accountResources.last.kind, 'useAccessKey');
assert.equal(home.memory.colony.accountResources.last.status, 'confirmed');
assert.ok(JSON.parse(mail.shard3).colonyClaimsV1);
assert.ok(JSON.parse(mail.shardX).colonyAccountV1);

// A lost submit-tick Memory write leaves only the previously armed ticket. It may never execute late.
other.game.shard.access = false;
other.game.shard.accessTime = 0;
config({ accessKey: { shard: 'shardX' } });
let armed;
for (let i = 0; i < 60 && !armed; i++) {
    round();
    if (other.memory.colony.accountResources.receipt?.status === 'armed')
        armed = JSON.stringify(other.memory);
}
assert.ok(armed);
round();
assert.equal(actions.length, 3);
other.memory = JSON.parse(armed);
for (let i = 0; i < 4; i++) round();
assert.equal(actions.length, 3);
wall += 620000;
round();
assert.equal(home.memory.colony.accountResources.pending.status, 'needs_review');
const id = home.memory.colony.accountResources.pending.id;
config({ permissions: { useAccessKey: false } });
Colony.resolveAccount(id);
assert.equal(Colony.account().last.status, 'operator_closed');
assert.equal(actions.length, 3);
// Even a replay of an older grant within its original time window cannot replace newer receipts.
const receiptId = other.memory.colony.accountResources.receipt.id;
mail.shard3 = firstFrame;
wall = JSON.parse(firstFrame).at + 1000;
tick(other);
assert.equal(other.memory.colony.accountResources.receipt.id, receiptId);
Date.now = originalNow;
delete global.InterShardMemory;
console.log(
    'PASS single authority, target-only execution, delayed activation, ambiguous reset and explicit review'
);

import assert from 'node:assert/strict';
import { reset, room, structure, creep } from './world.mjs';
import { loop } from '../main.js';
import { CpuBudget } from '../cpu.js';

function scenario(name, home, frontier) {
    reset();
    Game.shard = { name, access: true };
    const r = room(home, 8),
        dest = room(frontier, 0, false);
    r.energyAvailable = r.energyCapacityAvailable = 800;
    structure(r, 'spawn', { energy: 300 });
    structure(r, 'storage', { energy: 60000 });
    const worker = creep(r, 'builder', [WORK, CARRY, MOVE]);
    creep(r, 'carrier', [CARRY, MOVE]);
    Game.map.describeExits = (n) => (n === home ? { 1: frontier } : {});
    Game.gcl.level = 3;
    return { name, r, dest, worker, game: Game, mem: Memory };
}
function tick(w) {
    global.Game = w.game;
    global.Memory = w.mem;
    Game.time++;
    loop();
    return Colony.status(w.r.name);
}
const x = scenario('restricted', 'W1N1', 'W1N2');
x.game.shard.access = false;
tick(x);
Colony.set('remoteLimit', 2);
Colony.set('colonyLimit', 1);
x.game.time += 30;
let status = tick(x);
assert.ok(
    !status.operations.some((o) => o.kind === 'colony' && o.status === 'active'),
    'restricted shard must reject colonization before spawning'
);
assert.ok(status.operations.some((o) => o.kind === 'remote' && o.status === 'active'));
assert.equal(status.controllerAccess, false);
x.worker.store.energy = 50;
x.worker.memory.colony.working = true;
x.r.controller.ticksToDowngrade = 400;
x.worker.intent = null;
tick(x);
assert.notEqual(x.worker.intent?.action, 'upgradeController');
x.game.shard.access = true;
assert.ok(tick(x).operations.some((o) => o.kind === 'colony' && o.status === 'active'));
x.game.shard.access = false;
assert.ok(!tick(x).operations.some((o) => o.kind === 'colony' && o.status === 'active'));
const remote = Object.values(x.mem.colony.operations).find((o) => o.kind === 'remote');
const reserver = creep(x.dest, 'old-reserver', [CLAIM, MOVE], {
    colony: { role: 'reserver', home: x.r.name, operation: remote.id }
});
tick(x);
assert.equal(reserver.intent, undefined);
assert.equal(reserver.move.target.roomName, x.r.name);
Colony.set('colonyLimit', 0);
x.game.shard.access = true;
tick(x);
assert.equal(reserver.intent.action, 'reserveController');
// With no building or maintenance work, a restricted room needs no extra upgrade workers.
const quiet = scenario('quiet', 'W7N1', 'W7N2');
quiet.game.shard.access = false;
quiet.r.objects[FIND_SOURCES] = [];
assert.equal(tick(quiet).spawn.state, 'staffed');

const w = scenario('local', 'W2N2', 'W2N3');
w.game.cpu.limit = 20;
w.game.cpu.tickLimit = 500;
let used = 30;
w.game.cpu.getUsed = () => used;
tick(w);
Colony.set('remoteLimit', 1);
for (let i = 0; i < 70; i++) status = tick(w);
assert.ok(
    !status.operations.some((o) => o.kind === 'remote' && o.status === 'active'),
    'full bucket must not authorize sustained overspend'
);
assert.equal(status.industry, undefined);
assert.equal(Colony.runtime().cpu.p95, 30);
assert.equal(Colony.runtime().cpu.mean, 30);
assert.equal(Colony.runtime().cpu.limit, 20);
used = 5;
w.game.cpu.limit = 80;
for (let i = 0; i < 100; i++) status = tick(w);
assert.ok(status.operations.some((o) => o.kind === 'remote' && o.status === 'active'));
used = 100;
w.game.cpu.limit = 10;
for (let i = 0; i < 120; i++) status = tick(w);
assert.ok(
    status.operations.some((o) => o.kind === 'remote' && o.status === 'active'),
    'existing remote workers can continue'
);
assert.ok(Colony.runtime().cpu.samples >= 200);
assert.ok(Colony.runtime().cpu.modules.population >= 0);
const samples = {};
w.game.cpu.limit = 20;
w.game.cpu.tickLimit = 500;
for (let i = 0; i < 1200; i++) {
    Game.time++;
    used = 0;
    const budget = new CpuBudget(samples);
    if (i === 0) {
        used = 24;
        assert.ok(!budget.optional({ cpuFloor: 1500 }));
        assert.ok(budget.optional({ cpuFloor: 1500 }, true));
        w.game.cpu.tickLimit = 26;
        assert.ok(!budget.optional({ cpuFloor: 1500 }, true));
        w.game.cpu.tickLimit = 500;
    }
    used = 0;
    budget.measure(
        'creeps',
        () => {
            used += 8;
        },
        w.r.name
    );
    budget.finish(i < 700 ? 1 : 2, {});
}
assert.equal(samples.cpuHistory.summary.samples, 1000);
assert.deepEqual(samples.cpuHistory.summary.roomRange, [1, 2]);
assert.equal(samples.cpuHistory.summary.byRoom[w.r.name], 8);
assert.equal(samples.cpuHistory.summary.modules.creeps, 8);
used = 0;
Game.cpu.bucket = 10000;
const stress = {
    cpuHistory: {
        blocks: [],
        summary: { samples: 100, mean: 26, bucketPerTick: 0, bucketStart: 10000, modules: {} }
    }
};
assert.equal(
    new CpuBudget(stress).allowNew({ cpuFloor: 1500 }),
    false,
    'current tick can be cheap in a chronically overloaded shard'
);
stress.cpuHistory.summary.mean = 10;
stress.cpuHistory.summary.bucketPerTick = -4;
Game.cpu.bucket = 8000;
assert.equal(
    new CpuBudget(stress).allowNew({ cpuFloor: 1500 }),
    false,
    'rapidly declining reserves suppress new investment'
);

// Two distinct simulation clocks and two independent Memory trees. Deliver writes after both ticks.
const a = scenario('east', 'W3N1', 'W3N2'),
    b = scenario('west', 'W4N1', 'W4N2');
const mailbox = { east: JSON.stringify({ otherPlugin: { keep: 1 } }) },
    writes = {};
let current;
global.InterShardMemory = {
    getLocal: () => mailbox[current] || '',
    getRemote: (n) => mailbox[n] || '',
    setLocal: (v) => {
        writes[current] = v;
    }
};
a.game.time = 180000;
b.game.time = 20;
for (const z of [a, b]) z.game.cpu.shardLimits = { east: 10, west: 10 };
function round() {
    const result = [];
    for (const z of [a, b]) {
        current = z.name;
        const s = tick(z);
        result.push(s.operations.some((o) => o.kind === 'colony' && o.status === 'active'));
    }
    Object.assign(mailbox, writes);
    return result;
}
round();
// First installation may have older rooms on shards without allocated CPU.
a.mem.colony.initialShardRooms = { east: [a.r.name], west: [b.r.name], idle: [] };
for (const z of [a, b]) {
    z.mem.colony.strategy.overrides.colonyLimit = 1;
    z.game.time += 30;
}
let winner;
for (let i = 0; i < 12; i++) {
    const acting = round();
    assert.ok(acting.filter(Boolean).length <= 1, 'last account slot awarded twice');
    if (acting.includes(true)) winner = acting[0] ? a : b;
}
assert.ok(winner, 'one shard can use the last room');
const firstWinner = winner;
firstWinner.mem.colony.strategy.overrides.colonyLimit = 0;
let next;
for (let i = 0; i < 6; i++) {
    const acting = round();
    assert.ok(acting.filter(Boolean).length <= 1);
    next = acting.includes(true) ? (acting[0] ? a : b) : null;
}
assert.ok(next && next !== firstWinner, 'cancelling a claim releases the unused slot');
firstWinner.mem.colony.strategy.overrides.colonyLimit = 1;
winner = next;
winner.dest.controller.my = true;
winner.dest.controller.owner = { username: 'me' };
winner.dest.controller.level = 1;
const loser = winner === a ? b : a;
for (let i = 0; i < 8; i++) {
    round();
    assert.ok(
        !Object.values(loser.mem.colony.operations).some((o) => o.kind === 'colony' && o.status === 'active')
    );
}
assert.deepEqual(JSON.parse(mailbox.east).otherPlugin, { keep: 1 });
// Increase GCL. Offline/stale replies must not allow the waiting shard to claim even
// though it now knows there is capacity. A fresh peer round lets it proceed.
a.game.gcl.level = b.game.gcl.level = 4;
// The newly owned room still occupies a support slot; open a second one for this GCL handshake test.
loser.mem.colony.strategy.overrides.expansionSlots = 2;
current = loser.name;
tick(loser);
Object.assign(mailbox, writes);
const stale = JSON.parse(mailbox[winner.name]);
stale.colonyClaimsV1.seenAt = Date.now() - 200000;
stale.colonyClaimsV1.replies[loser.name] = JSON.parse(mailbox[loser.name]).colonyClaimsV1.request.id;
const validWinner = mailbox[winner.name];
mailbox[winner.name] = JSON.stringify(stale);
assert.ok(!tick(loser).operations.some((o) => o.kind === 'colony' && o.status === 'active'));
stale.colonyClaimsV1.seenAt = Date.now();
stale.colonyClaimsV1.replies[loser.name] = 'a-different-claim-round';
mailbox[winner.name] = JSON.stringify(stale);
assert.ok(!tick(loser).operations.some((o) => o.kind === 'colony' && o.status === 'active'));
mailbox[winner.name] = validWinner;
for (let i = 0; i < 10; i++) round();
assert.ok(
    Object.values(loser.mem.colony.operations).some((o) => o.kind === 'colony' && o.status === 'active')
);
// A live peer shares the install census with a newly joined shard. Offline occupied rooms
// still consume capacity, and unreadable inter-shard data must never be overwritten.
const z = scenario('third', 'W5N1', 'W5N2');
current = z.name;
z.game.cpu.shardLimits = { third: 20, idle: 0 };
tick(z);
z.mem.colony.strategy.overrides.colonyLimit = 1;
z.game.time += 30;
assert.ok(!tick(z).operations.some((o) => o.kind === 'colony' && o.status === 'active'));
assert.match(Colony.runtime().claims.reason, /census/);
z.mem.colony.initialShardRooms = { idle: ['W8N1', 'W8N2'] };
assert.ok(!tick(z).operations.some((o) => o.kind === 'colony' && o.status === 'active'));
assert.equal(Colony.runtime().claims.remoteOwned, 2);
mailbox.third = 'existing non-JSON data';
delete writes.third;
tick(z);
assert.equal(writes.third, undefined);
assert.match(Colony.runtime().claims.reason, /unreadable/);
assert.ok(Colony.runtime().cpu.byRoom[z.r.name] >= 0);
console.log('PASS sustained CPU, critical work, controller access and simultaneous cross-shard last slot');

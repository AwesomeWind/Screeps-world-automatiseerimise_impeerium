import assert from 'node:assert/strict';
import { reset, room, structure, creep } from './world.mjs';
reset();
const { loop } = await import('../main.js');
assert.equal(typeof loop, 'function', 'new bot must export a playable loop');
const r = room();
const sp = structure(r, 'spawn', { energy: 300 });
loop();
assert.equal(sp.request.memory.colony.role, 'worker');
assert.ok(sp.request.body.includes(WORK) && sp.request.body.includes(CARRY));
assert.equal(Colony.status(r.name).health, 'recovering');
Colony.set('remoteLimit', 1);
Colony.save('slowGrowth');
Colony.use('defense');
assert.equal(Colony.policy(r.name).values.remoteLimit, 0);
Colony.use('slowGrowth');
assert.equal(Colony.policy(r.name).values.remoteLimit, 1);
Colony.set('remoteLimit', 0, r.name);
assert.equal(Colony.policy(r.name).sources.remoteLimit, 'room');
Colony.clear('remoteLimit', r.name);
assert.equal(Colony.policy(r.name).values.remoteLimit, 1);
assert.throws(() => Colony.set('remoteLimit', -1));
const worker = creep(r, 'old-builder', [WORK, CARRY, MOVE], { role: 'builder', other: 'keep' });
Game.time++;
loop();
assert.equal(worker.memory.other, 'keep');
assert.equal(worker.memory.colony.home, r.name);
assert.equal(worker.intent.action, 'harvest');
assert.equal(Colony.status(r.name).spawn.role, 'hauler');
// RCL1 should unlock extensions before spending thousands of energy on optional roads.
sp.store.energy = 300;
worker.store.energy = 50;
worker.memory.colony.working = true;
r.objects[FIND_MY_CONSTRUCTION_SITES] = [{ id: 'early-road', structureType: 'road', pos: sp.pos }];
Game.time++;
loop();
assert.equal(worker.intent.action, 'upgradeController');
worker.body.find((part) => part.type === WORK).hits = 0;
Game.time += 30;
loop();
assert.equal(
    Colony.status(r.name).spawn.role,
    'worker',
    'disabled WORK parts must trigger an affordable replacement'
);
Memory.creeps = { expired: { colony: { home: r.name } }, legacy: { other: 7 }, [worker.name]: worker.memory };
Game.time = 100;
loop();
assert.ok(!Memory.creeps.expired);
assert.equal(Memory.creeps.legacy.other, 7);
console.log('PASS bootstrap, takeover, emergency logistics, policy inheritance and custom presets');

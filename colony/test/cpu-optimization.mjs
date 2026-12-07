import assert from 'node:assert/strict';
import { reset, room, structure, creep } from './world.mjs';
import { RoomEconomy } from '../room.js';
import { moveLocal } from '../logistics.js';
import { splitLegacyMemory } from '../../scripts/colony-memory-archive.mjs';

const before = { empire: { history: [1,2] }, rooms: { W1N1: { old:true } },
    constructionTasks: [], generateIndex: 0, colony:{rooms:{W1N1:{level:8}}},
    creeps: {a:{_move:'route'}}, spawns:{x:{}}, custom: { keep:true }};
const {legacy, retained} = splitLegacyMemory(before);
assert.deepEqual({...retained,...legacy},before);
assert.deepEqual(Object.keys(legacy),['empire','rooms','constructionTasks','generateIndex']);
assert.deepEqual(retained.colony,before.colony);
assert.deepEqual(retained.creeps,before.creeps);
assert.deepEqual(splitLegacyMemory(retained).legacy,{});

reset();
const r = room('W4N4', 8);
const spawn = structure(r, 'spawn', { energy: 300 });
const storage = structure(r, 'storage', { energy: 35000 }, 25, 24);
const a = structure(r, 'extension', {}, 23, 25);
const b = structure(r, 'extension', {}, 24, 25);
const foreign = structure(r, 'extension', {}, 23, 26);
foreign.my = false;
const unknown = structure(r, 'custom_test', {}, 22, 25);
CONTROLLER_STRUCTURES.storage = { 7: 1, 8: 1 };
CONTROLLER_STRUCTURES.extension[7] = 1;
CONTROLLER_STRUCTURES.spawn[7] = 1;
const called = [];
for (const s of [spawn, storage, a, b, foreign, unknown])
    s.isActive = () => {
        called.push(s.id);
        return s !== b || r.controller.level >= 8;
    };
const policy = { workers: 3, reserveEnergy: 12000 };
const ctx = () => new RoomEconomy(r, [], policy, {}, true);
let current = ctx();
assert.deepEqual(current.byType('extension'), [a, b]);
assert.deepEqual(current.stock, [storage]);
assert.deepEqual(called, [unknown.id], 'perform the native check only for the unknown type');

r.controller.level = 7;
called.length = 0;
current = ctx();
assert.deepEqual(current.byType('extension'), [a]);
assert.deepEqual(current.byType('spawn'), [spawn]);
assert.deepEqual(
    called,
    [a.id, b.id, unknown.id],
    'preserve native priority for an over-quota type after downgrade'
);

r.controller.level = 6;
CONTROLLER_STRUCTURES.extension[6] = 0;
called.length = 0;
a.isActive = () => {
    called.push(a.id);
    return false;
};
current = ctx();
assert.deepEqual(current.byType('extension'), []);
assert.ok(called.includes(a.id));

r.controller.level = 8;
const carrier = creep(r, 'carrier', [CARRY, MOVE], { colony: { role: 'hauler', home: r.name } });
carrier.store.energy = 50;
a.store.energy = 99960;
b.store.energy = 99960;
current = new RoomEconomy(r, [carrier], policy, {}, true);
assert.equal(current.fillTarget(carrier), a);
assert.ok(current.freight.deliver(carrier, a, RESOURCE_ENERGY));
assert.equal(current.fillTarget(carrier), b, 'the next hauler sees the first capacity reservation');

moveLocal(carrier, storage, 1);
assert.equal(carrier.move.opts.reusePath, 7, 'retain the engine path expiry');
assert.equal(carrier.move.opts.serializeMemory, false, 'avoid route re-encoding during freight movement');
const previous = carrier.move;
carrier.fatigue = 3;
assert.equal(moveLocal(carrier, storage, 1), ERR_TIRED);
assert.equal(carrier.move, previous, 'fatigue does not initiate another path search');
carrier.fatigue = 0;
moveLocal(carrier, b, 1, 0);
assert.equal(carrier.move.opts.reusePath, 0, 'explicit no-cache override survives');
const builder = creep(r, 'builder', [WORK, CARRY, MOVE], {
    colony: { role: 'worker', home: r.name, working: true }
});
builder.store.energy = 50;
current = new RoomEconomy(r, [builder, carrier], policy, {}, true);
current.summary.health = 'stable';
current.fillTarget = () => {
    throw Error('healthy worker should not search for a spawn refill');
};
current.worker(builder);
console.log('PASS batched building activation preserves native overflow and downgrade rules');

import assert from 'node:assert/strict';
import { reset, room, structure, creep } from './world.mjs';
import { RoomEconomy } from '../room.js';
import { auditBlueprint } from '../blueprint.js';
import { BuildingLifecycle, lifecycleCommand } from '../building-lifecycle.js';
import { Strategy } from '../policy.js';

reset();
const strategy = new Strategy({ active: 'develop', custom: {}, overrides: {}, rooms: {} });
assert.equal(strategy.policy('W1N1').values.labLifecycle, 'observe');
assert.throws(() => strategy.set('storageLifecycle', 'remove'));
assert.throws(() => strategy.set('extensionLifecycle', 'retire'));
strategy.set('extensionLifecycle', 'migrate', 'W1N1');
assert.equal(strategy.policy('W1N2').values.extensionLifecycle, 'observe');

let seq = 0;
function scenario(type, limit = 1) {
    const r = room('W' + ++seq + 'N9', 8);
    const spawn = structure(r, 'spawn', { energy: 300 });
    const obj = structure(r, type, {}, type === 'link' ? 29 : 23, 24);
    if (type === 'tower' || type === 'extension') structure(r, type, {}, 19, 22);
    if (type !== 'storage') structure(r, 'storage', { energy: 150000 }, 22, 24);
    if (type !== 'terminal') structure(r, 'terminal', { energy: 80000 }, 21, 24);
    const policy = { workers: 2, reserveEnergy: 12000, buildSites: 3, [type + 'Lifecycle']: 'migrate' };
    const memory = { layout: { cells: [{ type, x: obj.pos.x, y: 24 }] }, healthySince: Game.time - 50 };
    const units = ['worker', 'hauler'].map((role) =>
        creep(r, role + seq, [WORK, CARRY, MOVE], { colony: { home: r.name, role } })
    );
    (CONTROLLER_STRUCTURES[type] ||= {})[8] = limit;
    const ctx = () => new RoomEconomy(r, units, policy, memory, true);
    memory.layout.audit = auditBlueprint(ctx(), memory.layout.cells, spawn.pos);
    const request = { id: obj.id, confirm: obj.id, action: 'migrate', to: { x: 19, y: 25 } };
    let destroyed = 0;
    obj.destroy = () => {
        destroyed++;
        r.objects[FIND_STRUCTURES] = r.find(FIND_STRUCTURES).filter((s) => s !== obj);
        return OK;
    };
    const tick = () => {
        Game.time++;
        const c = ctx();
        new BuildingLifecycle(c).run({ placed: 0 });
        return memory.lifecycle;
    };
    return { r, obj, policy, memory, ctx, request, tick, destroyed: () => destroyed };
}
for (const type of [
    'extension',
    'container',
    'tower',
    'rampart',
    'link',
    'lab',
    'factory',
    'spawn',
    'storage',
    'terminal'
]) {
    const t = scenario(type, ['spawn', 'extension', 'tower'].includes(type) ? 2 : 1);
    assert.throws(() => lifecycleCommand(t.ctx(), { ...t.request, confirm: 'wrong' }));
    assert.throws(() => lifecycleCommand(t.ctx(), { ...t.request, to: { x: 25, y: 25 } }));
    lifecycleCommand(t.ctx(), t.request);
    t.r.controller.ticksToDowngrade = 30;
    assert.equal(t.tick().job.hold, 'safety');
    assert.equal(t.destroyed(), 0);
    t.r.controller.ticksToDowngrade = 100000;
    assert.equal(t.tick().job.phase, 'verify', type);
    assert.equal(t.destroyed(), 1);
    assert.equal(t.tick().job.phase, 'building');
    assert.deepEqual(t.r.sites[0], { x: 19, y: 25, t: type });
    structure(t.r, type, {}, 19, 25);
    const s = t.tick();
    assert.equal(s.last.outcome, 'completed');
    assert.equal(s.job, undefined);
    assert.ok(!new BuildingLifecycle(t.ctx()).allow({ type, x: t.obj.pos.x, y: 24 }));
}
const spare = scenario('extension', 3);
lifecycleCommand(spare.ctx(), spare.request);
assert.equal(spare.tick().job.phase, 'building');
assert.equal(spare.destroyed(), 0, 'use spare quota before clearing source');
structure(spare.r, 'extension', {}, 19, 25);
spare.tick();
assert.equal(spare.destroyed(), 1);
assert.equal(spare.tick().last.outcome, 'completed');
const busy = scenario('storage');
busy.obj.store.energy = 300;
lifecycleCommand(busy.ctx(), busy.request);
assert.equal(busy.tick().job.phase, 'drain');
assert.equal(busy.destroyed(), 0);
busy.policy.storageLifecycle = 'observe';
assert.equal(busy.tick().job.hold, 'permission');
assert.equal(busy.destroyed(), 0);
const last = scenario('spawn', 1);
last.r.objects[FIND_STRUCTURES] = last.r
    .find(FIND_STRUCTURES)
    .filter((o) => o.structureType !== 'spawn' || o === last.obj);
lifecycleCommand(last.ctx(), last.request);
assert.equal(last.tick().job.hold, 'last_spawn');
assert.equal(last.destroyed(), 0);
const cover = scenario('rampart');
structure(cover.r, 'extension', {}, 23, 24);
cover.policy.rampartLifecycle = 'retire';
lifecycleCommand(cover.ctx(), { ...cover.request, action: 'retire' });
assert.equal(cover.tick().job.hold, 'active_cover');
const retained = scenario('container');
retained.policy.containerLifecycle = 'remove';
retained.obj.destroy = () => OK;
lifecycleCommand(retained.ctx(), { ...retained.request, action: 'remove' });
retained.tick();
assert.equal(retained.tick().last.outcome, 'unconfirmed');
assert.equal(retained.tick().job, undefined);
const lost = scenario('factory');
lifecycleCommand(lost.ctx(), lost.request);
lost.tick();
lost.tick();
assert.equal(lost.tick().job.hold, 'site_unconfirmed');
assert.equal(lost.r.sites.length, 1, 'do not repeat an unconfirmed placement');
lifecycleCommand(lost.ctx(), { action: 'retrySite', id: lost.obj.id, confirm: lost.obj.id });
lost.tick();
assert.equal(lost.r.sites.length, 2);
const hub = scenario('link');
hub.policy.linkLifecycle = 'remove';
lifecycleCommand(hub.ctx(), { ...hub.request, action: 'remove' });
const linked = hub.ctx();
linked.links.hub = hub.obj;
new BuildingLifecycle(linked).run({});
assert.equal(hub.memory.lifecycle.job.hold, 'active_link');
assert.equal(hub.destroyed(), 0);
const race = scenario('factory');
race.policy.siteLifecycle = 'cancel';
const site = { id: 'late', my: true, pos: race.obj.pos, structureType: 'extension', remove: () => OK };
race.r.objects[FIND_MY_CONSTRUCTION_SITES] = [site];
lifecycleCommand(race.ctx(), { action: 'cancel', id: site.id, confirm: site.id });
race.tick();
race.r.objects[FIND_MY_CONSTRUCTION_SITES] = [];
structure(race.r, 'extension', {}, site.pos.x, site.pos.y);
assert.equal(race.tick().last.outcome, 'unconfirmed', 'completion raced cancellation');
assert.equal(race.memory.lifecycle.excluded.length, 0);
console.log('PASS lifecycle migration, quota, cargo, permissions, protected assets and settlement');

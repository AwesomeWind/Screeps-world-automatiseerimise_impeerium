import assert from 'node:assert/strict';
import { reset, room, structure, creep } from './world.mjs';
import { Strategy } from '../policy.js';
import { ClaimLedger } from '../claims.js';
import { portalRules } from '../expansion.js';
import { loop } from '../main.js';

reset();
const state = { strategy: { active: 'defense', custom: {}, overrides: {}, rooms: {} }, operations: {} };
const strategy = new Strategy(state.strategy);
strategy.save('winter');
strategy.use('winter');
assert.equal(
    strategy.policy('W1N1').values.portalMode,
    'off',
    'custom defense inherits the same admission rules'
);
delete state.strategy.custom.winter.portalMode;
delete state.strategy.custom.winter.expansionSlots;
assert.equal(strategy.policy('W1N1').values.expansionSlots, 0, 'load previously saved defensive parameters');
strategy.set('portalMode', 'survey', 'W1N1');
assert.equal(strategy.policy('W1N1').values.portalMode, 'survey');
strategy.clear('portalMode', 'W1N1');
strategy.use('develop');
assert.equal(strategy.policy('W1N1').values.expansionSlots, 1);
assert.throws(() => strategy.set('portalMode', 'all'));
const outpost = room('W1N2', 1);
let ledger = new ClaimLedger(state, new Set([outpost.name]), null);
assert.equal(
    ledger.supportAvailable('other', 1),
    false,
    'already owned spawnless room consumes support, not GCL'
);
structure(outpost, 'spawn');
ledger = new ClaimLedger(state, new Set([outpost.name]), null);
assert.equal(ledger.supportAvailable('other', 1), false, 'an empty spawn is not an independent economy');
for (const role of ['miner', 'hauler'])
    creep(outpost, role, role === 'miner' ? [WORK, MOVE] : [CARRY, MOVE], {
        colony: { role, home: outpost.name }
    });
ledger = new ClaimLedger(state, new Set([outpost.name]), null);
assert.equal(ledger.supportAvailable('other', 1), true);
state.operations.local = {
    id: 'local',
    kind: 'colony',
    status: 'active',
    target: 'W1N3',
    home: outpost.name
};
assert.equal(ledger.supportAvailable('portal', 1), false);
assert.equal(ledger.supportAvailable('local', 1), true, 'an existing applicant must not count itself twice');
ledger.peers.west = { pending: [], establishing: ['W1N4'] };
assert.equal(ledger.supportAvailable('local', 1), false);
assert.equal(ledger.supportAvailable('local', 2), true);
strategy.set('portalShard', 'west');
strategy.set('portalRoom', 'W2N3');
const rules = strategy.policy(outpost.name).values;
assert.equal(portalRules(rules, 'west', 'W2N3').claim, true);
assert.equal(portalRules(rules, 'east', 'W2N3').scout, false);
assert.equal(portalRules(rules, 'west', 'W2N4').claim, false);

reset();
const home = room('W1N1', 8),
    frontier = room('W1N2', 0, false);
structure(home, 'spawn', { energy: 300 });
structure(home, 'storage', { energy: 80000 });
home.energyAvailable = home.energyCapacityAvailable = 800;
creep(home, 'w', [WORK, CARRY, MOVE]);
creep(home, 'h', [CARRY, MOVE]);
Game.map.describeExits = (n) => (n === home.name ? { 1: frontier.name } : {});
loop();
Colony.use('expand');
Colony.set('expansionFocus', 'remote');
Game.time += 30;
loop();
const active = (kind) =>
    Object.values(Memory.colony.operations).some((o) => o.kind === kind && o.status === 'active');
assert.ok(active('remote') && !active('colony'));
Colony.set('expansionFocus', 'local');
Game.time++;
loop();
assert.ok(
    active('colony') && !active('remote'),
    'the same safe neighbor follows the newly selected expansion focus'
);
console.log('PASS custom expansion policy and shared support lifecycle');

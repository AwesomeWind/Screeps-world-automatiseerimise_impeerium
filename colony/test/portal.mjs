import assert from 'node:assert/strict';
import { reset, room, creep, structure } from './world.mjs';
import { loop } from '../main.js';
import { PortalExpedition } from '../portal.js';
import { ShardChannel } from '../shard-channel.js';
import { ClaimLedger } from '../claims.js';

reset();
Game.shard = { name: 'east', access: true };
Game.cpu.shardLimits = { east: 10, west: 10 };
const documents = { east: '{"other":1}', west: '{"other":2}' };
global.InterShardMemory = {
    getLocal: () => documents[Game.shard.name],
    getRemote: (name) => documents[name] || '',
    setLocal: (raw) => {
        documents[Game.shard.name] = raw;
    }
};
const home = room('W1N1', 6);
structure(home, 'spawn', { energy: 300 });
loop();
assert.equal(typeof Colony.startCrossShard, 'function', 'an explicit target starts a portal expedition');
const id = Colony.startCrossShard(home.name, 'west', 'W2N2', home.name);
assert.equal(
    Colony.startCrossShard(home.name, 'west', 'W2N2', home.name),
    id,
    'repeat requests are idempotent'
);
assert.throws(() => Colony.startCrossShard(home.name, 'west', 'W2N3', home.name));
assert.throws(() => Colony.startCrossShard(home.name, 'east', 'W2N3'));
Game.time++;
loop();
assert.equal(JSON.parse(documents.east).other, 1);
assert.equal(JSON.parse(documents.east).colonyPortalV1.order.id, id);
Colony.cancelCrossShard(id);
Game.time++;
loop();
assert.equal(JSON.parse(documents.east).colonyPortalV1.order, null);
Game.cpu.shardLimits.west = 0;
const survey = Colony.startCrossShard(home.name, 'west');
Game.time++;
loop();
assert.equal(Colony.crossShard().order.phase, 'awaiting_target_cpu', 'record intent without allocating CPU');
assert.equal(JSON.parse(documents.east).colonyPortalV1.order.policy.claim, false);
Colony.cancelCrossShard(survey);
Game.cpu.shardLimits.west = 10;
assert.ok(JSON.parse(documents.east).colonyClaimsV1);
const ledger = new ClaimLedger(Memory.colony, new Set([home.name]), new ShardChannel(InterShardMemory));
ledger.channel.setLocal(JSON.stringify({ ...JSON.parse(documents.east), concurrent: 1 }));
ledger.local.clock++;
ledger.finish({});
assert.equal(JSON.parse(documents.east).concurrent, 1, 'a ledger commit must preserve other protocol writes');

Game.shard.name = 'west';
const s = {
    operations: {},
    portal: { inbound: { id: 'm', origin: 'east', claimed: true, phase: 'building' } }
};
const receiver = () => new PortalExpedition(s, new ShardChannel(InterShardMemory));
const order = {
    id: 'm',
    home: 'W1N1',
    shard: 'west',
    target: 'W2N2',
    tickets: {},
    policy: { scout: true, claim: true, slots: 1 }
};
const frame = (at, order) => {
    documents.east = JSON.stringify({ colonyPortalV1: { at, order } });
};
frame(Date.now() - 240000, order);
receiver().receive(ledger);
assert.equal(s.portal.inbound?.claimed, true, 'retain ownership history while an origin is offline');
assert.equal(s.portal.inbound.phase, 'peer_unavailable');
frame(Date.now(), null);
receiver().receive(ledger);
assert.equal(s.portal.inbound, undefined, 'an explicit withdrawal ends the pending receipt');
const front = room('W2N2', 0, false);
const claimed = creep(front, 'cl', [CLAIM, MOVE]);
claimed.memory = {};
order.tickets.cl = { role: 'claimer' };
frame(Date.now(), order);
const limits = {
    owned: new Set(),
    remoteOwned: Game.gcl.level,
    peerPending: () => 0,
    authorize: () => true,
    supportAvailable: () => true
};
receiver().receive(limits);
assert.equal(s.portal.inbound.phase, 'no_gcl');
assert.notEqual(claimed.intent?.action, 'claimController');
limits.remoteOwned = 0;
front.controller.reservation = { username: 'other' };
receiver().receive(limits);
assert.equal(s.portal.inbound.phase, 'unsuitable_target');
delete front.controller.reservation;
Game.shard.access = false;
receiver().receive(limits);
assert.equal(s.portal.inbound.phase, 'controller_access_required');
Game.shard.access = true;
order.hasGate = false;
frame(Date.now(), order);
receiver().receive(limits);
assert.equal(
    s.portal.inbound.phase,
    'scouting',
    'release the GCL reservation while the sponsor looks for a replacement portal'
);
assert.ok(!limits.portalClaim);
delete order.hasGate;
Game.shard.name = 'east';
Game.map.findRoute = () => [];
const mission = {
    id: 'm',
    home: home.name,
    target: 'W2N2',
    shard: 'west',
    tickets: { departed: { role: 'scout', until: 1000 } },
    visited: {}
};
const sponsor = { operations: {}, portal: { order: mission } };
documents.west = JSON.stringify({
    colonyPortalV1: { at: Date.now(), inbound: { id: 'm', phase: 'ready', alive: ['departed'] } }
});
const origin = () => new PortalExpedition(sponsor, new ShardChannel(InterShardMemory));
const needs = [];
const ctx = {
    room: home,
    controllerAccess: true,
    canInvest: true,
    policy: {},
    summary: { health: 'stable' },
    hostiles: [],
    population: { need: (...args) => needs.push(args) }
};
mission.gate = { id: 'vanished', room: home.name, expires: null };
origin().plan(ctx, { allowNew: () => true });
assert.equal(mission.gate, undefined);
assert.equal(
    needs.at(-1)?.[0],
    'scout',
    'dispatch a local replacement to find a lost portal even if one scout already crossed'
);
documents.west = JSON.stringify({
    colonyPortalV1: { at: Date.now(), inbound: { id: 'old', phase: 'ready', alive: [] } }
});
ctx.canInvest = false;
origin().plan(ctx, { allowNew: () => true });
assert.equal(mission.phase, 'sponsor_paused');
assert.ok(!needs.some((n) => n[0] === 'claimer'), 'an old reply cannot authorize a new claimer');
mission.tickets = { settler: { role: 'pioneer', until: Game.time - 1, confirmed: true } };
mission.probed = true;
ctx.canInvest = true;
documents.west = '';
const wait = origin();
wait.plan(ctx, { allowNew: () => true });
assert.ok(mission.tickets.settler, 'silence cannot retire an acknowledged remote pioneer');
assert.equal(mission.phase, 'awaiting_destination', 'do not send reinforcements against an unknown roster');
function gate(shard, ttl, x) {
    const p = structure(home, 'portal', {}, x, 24);
    p.destination = { shard, room: 'W2N2' };
    p.ticksToDecay = ttl;
    return p;
}
gate('wrong', 1000, 23);
gate('west', 4, 25);
const viable = gate('west', 1000, 24);
const exp = origin();
exp.route(mission);
assert.equal(mission.gate.id, viable.id);
const passenger = creep(home, 'probe', [MOVE], {
    colony: { role: 'scout', home: home.name, operation: 'm', portalMission: true }
});
mission.phase = 'scouting';
mission.probed = false;
exp.channel.setLocal = () => {
    throw Error('full');
};
exp.outbound(passenger);
assert.equal(passenger.move, undefined, 'do not enter a portal if the transfer manifest cannot be written');
assert.equal(exp.error, 'unwritable_channel');
console.log(
    'PASS explicit portal mission, channel isolation, stale origin, cancellation, GCL and ownership gates'
);

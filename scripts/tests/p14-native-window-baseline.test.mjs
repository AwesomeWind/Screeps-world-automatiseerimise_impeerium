import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {createHash} from 'node:crypto';
import {collectWindowMilestones} from '../../src/services/LocalSpawnPilotWindowEvidence.js';
import {reviewNativeWindow} from '../single-room-native-window-review.mjs';
import fixture from '../../src/tests/helpers/local-spawn-pilot-window-data.cjs';

const root = new URL('../../.superpowers/sdd/2026-11-16-empire-refactor-p1/pilot-run-20261126-10/', import.meta.url);
const terminal = {runId: '6473458d-556a-400f-a58d-c40850c9ffd6', observedTicks: 2564, snapshots: 323};
const endpoint = '/api/user/memory?shard=shard3';
const failedPoll = [
    {event: 'proxy_connect_headers', status: 200, endpoint},
    {event: 'target_tls_error', causes: [{code: 'ECONNRESET'}], endpoint}
];
const failedStages = ['http_authenticated', 'websocket_close', 'local_close_intent'];
const successfulStages = ['http_authenticated', 'websocket_upgrade', 'console_result_received', 'local_close_intent', 'websocket_close'];

function validatePoll(rows) {
    const connect = rows.findIndex(row => row.event === 'proxy_connect_headers' && row.status === 200);
    const reset = rows.findIndex(row => row.event === 'target_tls_error' &&
        row.causes?.some(cause => cause.code === 'ECONNRESET'));
    return connect >= 0 && reset > connect && rows.every(row => row.endpoint === endpoint &&
        row.event !== 'target_tls_complete' && row.event !== 'origin_response_headers');
}
function classifyShutdown(stages, posts) {
    const upgrade = stages.indexOf('websocket_upgrade');
    const result = stages.indexOf('console_result_received');
    const close = stages.indexOf('websocket_close');
    const dispose = stages.indexOf('local_close_intent');
    if (posts === 0 && stages.indexOf('http_authenticated') === 0 && upgrade < 0 && close > 0 && dispose > close)
        return 'ws_before_upgrade';
    if (posts === 1 && upgrade >= 0 && result > upgrade && dispose > result && close > dispose)
        return 'result_before_local_close';
    return 'unresolved';
}

test('tls_reset_suppresses_game_time', () => {
    assert.equal(validatePoll(failedPoll), true);
    assert.equal(validatePoll(failedPoll.slice(0, 1)), false);
    assert.equal(validatePoll([...failedPoll, {event: 'read_started', endpoint: '/api/game/time?shard=shard3'}]), false);
});

test('websocket_never_upgraded_sends_zero_posts', () => {
    assert.equal(classifyShutdown(failedStages, 0), 'ws_before_upgrade');
    assert.equal(classifyShutdown(failedStages, 1), 'unresolved');
    assert.equal(classifyShutdown(failedStages.toReversed(), 0), 'unresolved');
});

test('local_close_after_result_is_not_handshake_failure', () => {
    assert.equal(classifyShutdown(successfulStages, 1), 'result_before_local_close');
});

test('sealed_run_never_contributes_to_next_window', () => {
    const newRequest=fixture.request({activationAtTick:84580000,endsAtTick:84590001,preflightTick:84579999});
    const oldRow={requestId:'REQ_SPAWN_84572032_0',roomName:'W49N41',role:'hauler',state:'born',admittedAt:84572032,
        expireAt:84572033,observeUntil:84572072,bornAt:84572062,spawningSeenAt:84572033,name:'OldHauler',
        spawnName:'Spawn1',quotaKey:'hauler:W49N41:core'};
    assert.equal(collectWindowMilestones(undefined,{request:newRequest,tick:84580000,receipts:[oldRow]}).pages.milestones,undefined);
    const proof=reviewNativeWindow({summary:terminal,pages:{},expected:newRequest});
    assert.equal(proof.windowComplete,false);
    assert.equal(proof.business.births.length,0);
});

test('sealed tenth round fingerprint and shutdown receipts', {skip: !fs.existsSync(root)}, () => {
    const read = file => fs.readFileSync(new URL(file, root));
    const json = file => JSON.parse(read(file));
    const sha = file => createHash('sha256').update(read(file)).digest('hex');
    assert.equal(sha('samples.jsonl'), '9335b6964bffe21d998aeab86d0a8325d9ee598e8cd30073ee22a7ab29f9d730');
    assert.equal(sha('samples.jsonl.requests.jsonl'), 'eb5377043eb105261933898e5f9f2980a4e4b817cfe275ea0de74f7c8f0c44cc');
    const source = json('terminal.json');
    assert.deepEqual([source.runId, source.observedTicks, source.snapshots], [terminal.runId, 2564, 323]);
    const rows = read('samples.jsonl.requests.jsonl').toString().trimEnd().split(/\r?\n/).map(JSON.parse);
    assert.equal(validatePoll(rows.filter(row => row.pollId === 324)), true);
    const life = json('disable-preflight-lifecycle.json');
    assert.equal(classifyShutdown(json('disable-preflight-stages.json').map(row => row.stage), life.counts.posts), 'ws_before_upgrade');
    const applied = json('withdrawal-recovery/disable-reply.json');
    const readback = json('withdrawal-recovery/disable-readback.json');
    assert.deepEqual([applied.status, applied.tick, readback.selector, readback.tick], ['applied', 84573958, null, 84573961]);
    assert.equal(json('withdrawal-recovery/observation-review.json').births.length, 8);
});

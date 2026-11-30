const assert = require('node:assert/strict');
const {test} = require('node:test');
const {request, fact, clock, approval} = require('./helpers/local-spawn-pilot-window-data.cjs');
const model = () => import('../services/LocalSpawnPilotWindowModel.js');

test('single fixed-tick admission binds both clocks and all proof', async () => {
    const {admitWindow, assessPilotPermission} = await model();
    const q = request();
    const good = admitWindow(undefined, q, fact(q), clock());
    assert.equal(good.status, 'active');
    assert.equal(assessPilotPermission(good.store, fact(q), clock()).allowed, true);
    for (const badClock of [clock({tick: 99}), clock({tick: 101}), clock({nowMs: q.issuedAtMs + 30001}),
        clock({version: 'different'}), clock({shard: 'shard2'})]) {
        assert.notEqual(admitWindow(undefined, q, fact(q), badClock).status, 'active');
    }
    for (const invalid of [fact(q, {admissionReady: false}), fact(q, {safe: false}),
        fact(q, {legacySelector: 'W49N41'})]) {
        assert.notEqual(admitWindow(undefined, q, invalid, clock()).status, 'active');
    }
    for (const change of [{preflightTick: 89}, {preflightTick: 101}, {expiresAtMs: q.expiresAtMs + 1},
        {endsAtTick: q.endsAtTick + 1}, {roomName: 'W50N41'}]) {
        const candidate = {...q, ...change};
        assert.notEqual(admitWindow(undefined, candidate, fact(candidate), clock()).status, 'active');
    }
    assert.notEqual(admitWindow(good.store, q, fact(q), clock()).status, 'active');
});

test('an accepted request expires at 16h and identity cannot change', async () => {
    const {admitWindow, assessPilotPermission} = await model();
    const q = request();
    const {store} = admitWindow(undefined, q, fact(q), clock());
    assert.equal(assessPilotPermission(store, fact(q), clock({nowMs:q.expiresAtMs - 1})).allowed, true);
    assert.equal(assessPilotPermission(store, fact(q), clock({nowMs:q.expiresAtMs})).allowed, false);
    assert.equal(assessPilotPermission(store, fact({...q, requestId:'other'}), clock()).allowed, false);
    assert.equal(assessPilotPermission(store, fact(q, {safe:false}), clock()).allowed, false);
    assert.equal(assessPilotPermission(undefined, fact(q), clock()).allowed, false);
});

test('a request self-report cannot substitute the independently bound artifact and clock', async () => {
    const {admitWindow} = await model();
    const q = request(), verified = approval(q);
    for (const change of [{mainSha256:'c'.repeat(64)},{mapSha256:'d'.repeat(64)},{preflightTick:91}]) {
        const forged = {...q,...change};
        assert.notEqual(admitWindow(undefined,forged,fact(forged,{approval:verified}),clock()).status,'active');
    }
    assert.notEqual(admitWindow(undefined,q,fact(q,{approval:null}),clock()).status,'active');
});

test('exact completed tick span and closure survive JSON reload without moving either deadline', async () => {
    const {admitWindow, advanceWindow, confirmPilotClosure, assessPilotPermission} = await model();
    const q = request();
    let {store} = admitWindow(undefined, q, fact(q), clock());
    for (let tick = 100; tick <= 10100; tick++) {
        const now = clock({tick, nowMs: 1_000_000 + (tick - 100) * 4000});
        store = advanceWindow(store, {...fact(q), completed: true}, now);
        if (tick === 10099) assert.equal(store.status, 'active');
        if (tick % 257 === 0) store = JSON.parse(JSON.stringify(store));
    }
    assert.equal(store.completedTicks, 10001);
    assert.equal(store.lastCompletedTick, 10100);
    assert.equal(store.terminal.reason, 'complete');
    const closing = JSON.parse(JSON.stringify(store));
    assert.equal(assessPilotPermission(closing, fact(q), clock({tick:10101})).allowed, false);
    assert.equal(confirmPilotClosure(closing, clock({tick:10100}), null), closing);
    assert.equal(confirmPilotClosure(closing, clock({tick:10101}), 'W49N41'), closing);
    const closed = confirmPilotClosure(closing, clock({tick:10101,nowMs:41_004_000}), null);
    assert.equal(closed.terminal.closureVerifiedAtTick, 10101);
    assert.deepEqual(closed.request, q);
});

test('holes, uncompleted required phases, duplicated ticks and wall rollback do not increase coverage', async () => {
    const {admitWindow, advanceWindow, assessPilotPermission} = await model();
    const q = request(), facts = {...fact(q), completed: true};
    const {store} = admitWindow(undefined, q, facts, clock());
    const first = advanceWindow(store, facts, clock());
    assert.equal(advanceWindow(first, facts, clock()), first);
    assert.equal(assessPilotPermission(JSON.parse(JSON.stringify(first)), facts, clock({tick:102})).allowed, false);
    const gap = advanceWindow(first, facts, clock({tick:102}));
    assert.equal(gap.terminal.reason, 'tick_gap');
    assert.equal(gap.completedTicks, 1);
    assert.equal(advanceWindow(first, facts, clock({tick:101, nowMs:999500})).terminal.reason, 'clock_rollback');
    assert.equal(advanceWindow(first, facts, clock({tick:101, nowMs:q.expiresAtMs})).terminal.reason, 'wall_deadline');
    const missed = advanceWindow(store, {...facts, completed:false}, clock());
    assert.equal(missed.terminal.reason, 'tick_incomplete');
    assert.equal(missed.completedTicks, 0);
});

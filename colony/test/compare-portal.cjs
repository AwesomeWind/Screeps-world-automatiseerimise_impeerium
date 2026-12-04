const { fork } = require('node:child_process');
const assert = require('node:assert/strict');
const worker = (mode) =>
    fork(require.resolve('./private-server.cjs'), [mode], { execArgv: ['--no-node-snapshot'] });
function next(child, request) {
    return new Promise((resolve, reject) => {
        const clean = () => {
            child.off('exit', onExit);
            child.off('message', onMessage);
        };
        const onExit = (code) => {
            clean();
            reject(Error('world stopped: ' + code));
        };
        const onMessage = (m) => {
            clean();
            resolve(m);
        };
        child.once('message', onMessage);
        child.once('exit', onExit);
        if (request) child.send(request);
    });
}
async function run() {
    const worlds = [worker('portal-source'), worker('portal-target')];
    const evidence = { crossed: {} };
    try {
        await Promise.all(worlds.map((w) => next(w)));
        let frames = ['', ''],
            arrivals = [];
        let delayed, cancelAt;
        for (let tick = 1; tick <= 6500; tick++) {
            const blackout = process.env.PORTAL_TEST_GAP && tick >= 600 && tick < 680;
            if (delayed && tick === cancelAt + 8) {
                arrivals = delayed.map((x) => ({ ...x, ttl: x.ttl - 8 }));
                delayed = null;
            }
            const [a, b] = await Promise.all(
                worlds.map((w, i) =>
                    next(w, {
                        tick,
                        frame: blackout ? '' : frames[1 - i],
                        arrivals: i ? arrivals : [],
                        cancel: !i && tick === cancelAt
                    })
                )
            );
            frames = [a.frame, b.frame];
            arrivals = a.departures;
            for (const x of arrivals) (evidence.crossed[x.unit.name.split('-')[0]] ||= []).push(tick);
            if (
                process.env.PORTAL_TEST_BLOCK === 'cancel' &&
                !cancelAt &&
                arrivals.some((x) => x.unit.name.startsWith('claimer-'))
            ) {
                delayed = arrivals;
                arrivals = [];
                cancelAt = tick + 1;
            }
            if (process.env.PORTAL_TEST_BLOCK) {
                assert.ok(!b.owned && !b.spawn, 'a denied or withdrawn expedition claimed a room');
                if (tick === 400) {
                    assert.equal(evidence.crossed.scout.length, 1);
                    if (process.env.PORTAL_TEST_BLOCK === 'gcl') {
                        assert.equal(b.phase, 'no_gcl');
                        assert.ok(!evidence.crossed.claimer);
                    } else {
                        assert.equal(a.finished, 'cancelled');
                        assert.equal(evidence.crossed.claimer.length, 1);
                        assert.ok(b.arrived.some((name) => name.startsWith('claimer-')));
                        assert.ok(!b.phase);
                    }
                    assert.ok(!evidence.crossed.pioneer);
                    assert.equal(b.claims.pending.length, 0);
                    console.log(
                        JSON.stringify({
                            ticks: tick,
                            block: process.env.PORTAL_TEST_BLOCK,
                            cancelAt,
                            ...evidence
                        })
                    );
                    return;
                }
            }
            if (!b.owned && b.arrived.length) evidence.zeroRoomArrival ??= tick;
            if (b.phase === 'ready') evidence.authorized ??= tick;
            if (b.owned) evidence.claim ??= tick;
            if (b.site > 0) evidence.build ??= tick;
            if (b.spawn) evidence.spawn ??= tick;
            if (b.phase === 'peer_unavailable') evidence.paused ??= tick;
            if (tick >= 680 && b.phase === 'building' && evidence.paused) evidence.resumed ??= tick;
            if (b.spawn && b.newResidents.length) evidence.localBirth ??= tick;
            if (b.spawn && !b.supported && tick > (evidence.crossed.pioneer?.at(-1) || 0) + 1500) {
                if (b.harvest) evidence.localHarvest ??= tick;
                if (b.delivery) evidence.localDelivery ??= tick;
            }
            if (tick % 500 === 0)
                console.log(
                    JSON.stringify({
                        tick,
                        src: a.phase,
                        dst: b.phase,
                        site: b.site,
                        crossed: evidence.crossed
                    })
                );
            if (
                a.finished === 'spawn_online' &&
                evidence.localHarvest &&
                evidence.localDelivery &&
                ['worker', 'miner', 'hauler'].every((role) =>
                    b.newResidents.some((name) => name.startsWith(role + '-'))
                )
            ) {
                assert.ok(evidence.zeroRoomArrival < evidence.claim && evidence.authorized < evidence.claim);
                assert.ok(evidence.claim < evidence.build && evidence.build < evidence.spawn);
                assert.equal(evidence.crossed.claimer.length, 1);
                assert.ok(evidence.crossed.pioneer.length > 0);
                if (process.env.PORTAL_TEST_GAP) {
                    assert.ok(evidence.paused && evidence.resumed);
                    assert.ok(
                        !evidence.crossed.pioneer.some((t) => t >= 600 && t <= 1200),
                        'silence triggered duplicate settlers'
                    );
                }
                assert.equal(b.claims.pending.length, 0);
                if (process.env.PORTAL_TEST_SPLIT) assert.deepEqual([a.limit, b.limit], [15, 5]);
                console.log(
                    JSON.stringify({
                        ...evidence,
                        verified: tick,
                        residents: b.newResidents,
                        cpu: [a.cpu, b.cpu]
                    })
                );
                return;
            }
        }
        assert.fail('no independent colony: ' + JSON.stringify(evidence));
    } finally {
        for (const w of worlds) if (w.connected) w.send({ stop: true });
    }
}
run().catch((e) => {
    console.error(e);
    process.exitCode = 1;
});

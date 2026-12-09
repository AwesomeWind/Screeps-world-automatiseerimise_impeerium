const assert = require('node:assert/strict');

module.exports = function autonomousCleanup(server, snap, home, stress, distances) {
    const { world } = server;
    const { db } = server.common.storage;
    const names = Object.keys(snap.rooms);
    const holdUntil = stress ? 1100 : 0;
    const { objects } = snap.rooms[home];
    const controller = objects.find((o) => o.type === 'controller');
    const linkAt = (x, y) => objects.find((o) => o.type === 'link' && o.x === x && o.y === y);
    const extras = [linkAt(21, 25), linkAt(21, 27)];
    const retained = { west: linkAt(22, 27), east: linkAt(42, 29), hub: linkAt(31, 25), controller: linkAt(32, 26) };
    assert.ok(extras.every((o) => o?.store.energy > 0));
    assert.ok(Object.values(retained).every(Boolean));
    const initialStock = Object.fromEntries(extras.map((o) => [o._id, o.store.energy]));
    const evidence = {
        holdUntil,
        holds: {},
        links: [],
        drained: {},
        postCleanupDelivered: { west: 0, east: 0 },
        roads: [],
        checkedRoutes: {}
    };
    const linkConfirmations = new Set();
    const roadConfirmations = new Set();
    let strategy;
    let lastTick;

    return {
        async before(i) {
            if (i <= holdUntil && i % 10 === 1) {
                const downgradeTime = snap.end + i + 500;
                await db['rooms.objects'].update({ _id: controller._id }, { $set: { downgradeTime } });
            } else if (holdUntil && i === holdUntil + 1) {
                await db['rooms.objects'].update({ _id: controller._id }, {
                    $set: { downgradeTime: controller.downgradeTime }
                });
            }
        },
        async sample(i, bot) {
            if (i % 5 !== 1 && i !== holdUntil) return;
            const { colony } = JSON.parse(await bot.memory);
            assert.equal(colony.strategy.active, 'empire');
            strategy ??= structuredClone(colony.strategy);
            assert.deepEqual(colony.strategy, strategy, 'strategy changed during the private run');
            const m = colony.rooms[home];
            lastTick = m.summary.tick;
            const linkHold = m.planning?.lifecycle?.linkCleanup?.hold;
            const roadHold = m.planning?.network?.removal?.hold;
            if (i <= holdUntil) {
                if (linkHold === 'safety') evidence.holds.link ??= m.planning.tick;
                if (roadHold === 'safety') evidence.holds.road ??= m.planning.tick;
                assert.equal(m.lifecycle?.job?.reason === 'redundant_source_link', false);
                assert.equal(m.roadRemoval?.removed ?? 0, 0);
                if (i === holdUntil) {
                    const current = await world.roomObjects(home);
                    assert.ok(extras.every((link) => current.some((o) => o._id === link._id)));
                }
            }
            const lastLink = m.lifecycle?.last;
            if (lastLink?.outcome === 'completed' && Object.hasOwn(initialStock, lastLink.id) &&
                !linkConfirmations.has(lastLink.id)) {
                const link = extras.find((o) => o._id === lastLink.id);
                linkConfirmations.add(link._id);
                evidence.links.push({ id: link._id, at: [link.x, link.y], confirmed: lastLink.tick });
            }
            for (const name of names) {
                const last = colony.rooms[name].roadRemoval?.last;
                if (last?.outcome !== 'removed' || roadConfirmations.has(last.id)) continue;
                roadConfirmations.add(last.id);
                evidence.roads.push({ room: name, at: [Math.floor(last.tile / 50), last.tile % 50], confirmed: last.checked });
            }
        },
        events(events, C) {
            for (const e of events) {
                if (e.event !== C.EVENT_TRANSFER) continue;
                if (Object.hasOwn(initialStock, e.objectId) && e.data.targetId !== retained.hub._id)
                    evidence.drained[e.objectId] = (evidence.drained[e.objectId] || 0) + e.data.amount;
                if (evidence.links.length !== 2 || e.data.targetId !== retained.hub._id) continue;
                for (const side of ['west', 'east']) {
                    if (e.objectId === retained[side]._id) evidence.postCleanupDelivered[side] += e.data.amount;
                }
            }
        },
        async finish(state) {
            console.log(JSON.stringify({ autonomousCleanup: evidence }));
            for (const config of [strategy.overrides, ...Object.values(strategy.rooms)]) {
                assert.equal(Object.hasOwn(config, 'roadRemoval'), false);
                assert.equal(Object.hasOwn(config, 'linkLifecycle'), false);
            }
            assert.equal(evidence.links.length, 2, 'confirm both redundant Links');
            assert.ok(evidence.links[1].confirmed - evidence.links[0].confirmed >= 300);
            assert.ok(lastTick - evidence.links[1].confirmed >= 300, 'observe a full window after both removals');
            assert.ok(Object.values(evidence.postCleanupDelivered).every((amount) => amount > 0));
            assert.ok(extras.every((link) => evidence.drained[link._id] >= initialStock[link._id]));
            assert.ok(evidence.roads.length, 'confirm autonomous removal of a bypass');
            if (stress) {
                assert.ok(evidence.holds.link && evidence.holds.road);
                assert.ok(evidence.links[0].confirmed > snap.end + holdUntil);
                assert.ok(evidence.roads.some((road) => road.room === home && road.confirmed > snap.end + holdUntil));
            }
            for (const name of names) {
                const original = snap.rooms[name].objects.filter((o) => !Object.hasOwn(initialStock, o._id));
                const final = await world.roomObjects(name);
                const before = distances(original);
                const after = distances(final);
                for (const [pair, steps] of Object.entries(before))
                    assert.ok(after[pair] <= steps, name + ' lost or lengthened a paved service path ' + pair);
                evidence.checkedRoutes[name] = Object.keys(before).length;
                assert.equal(state.rooms[name].summary.health, 'stable');
                const oldLocations = evidence.roads.filter((road) => road.room === name);
                for (const { at: [x, y] } of oldLocations) {
                    assert.ok(!final.some((o) => o.x === x && o.y === y &&
                        (o.type === 'road' || o.structureType === 'road')), 'removed road was rebuilt');
                }
                if (name !== home) continue;
                assert.ok(Object.values(retained).every((link) => final.some((o) => o._id === link._id)));
                assert.ok(!extras.some((link) => final.some((o) => o.x === link.x && o.y === link.y &&
                    (o.type === 'link' || o.structureType === 'link'))));
            }
            return evidence;
        }
    };
};

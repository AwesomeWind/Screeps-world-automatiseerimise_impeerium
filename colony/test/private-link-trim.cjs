const assert = require('node:assert/strict');

module.exports = function linkTrim(server, snapshot, home, automatic = false) {
    const { world } = server;
    const at = (o, x, y) => o.x === x && o.y === y;
    const initial = snapshot.rooms[home].objects.filter((o) => o.type === 'link');
    const west = initial.find((o) => at(o, 22, 27));
    const east = initial.find((o) => at(o, 42, 29));
    const hub = initial.find((o) => at(o, 31, 25));
    const controller = initial.find((o) => at(o, 32, 26));
    const extras = initial.filter((o) => at(o, 21, 25) || at(o, 21, 27));
    assert.ok(west && east && hub && controller);
    assert.equal(extras.length, 2);
    const ids = new Set(extras.map((o) => o._id));
    const retained = [west, east, hub, controller];
    const data = { removed: null, sentAfter: { west: 0, east: 0 } };
    const confirmed = new Set();
    if (automatic) Object.assign(data, { settlements: [], drained: {} });

    function checkPlan(room) {
        const cells = room.layout.cells.filter((c) => c.type === 'link');
        assert.equal(cells.length, 4);
        for (const o of retained) assert.ok(cells.some((p) => at(p, o.x, o.y)));
    }

    return {
        async sample(i, bot) {
            if (i % 10) return;
            const { colony } = JSON.parse(await bot.memory);
            const state = colony.rooms[home];
            checkPlan(state);
            if (data.removed) return;
            if (automatic && data.enabled) {
                for (const reservation of state.lifecycle.excluded) {
                    if (!ids.has(reservation.id) || confirmed.has(reservation.id)) continue;
                    confirmed.add(reservation.id);
                    data.settlements.push({ id: reservation.id, tick: state.lifecycle.lastLinkTrim });
                }
                if (confirmed.size === 2) data.removed = i;
                return;
            }
            const review = state.lifecycle.review.filter((item) => ids.has(item.id));
            if (review.length !== 2 || review.some((item) => item.hold)) return;
            const objects = await world.roomObjects(home);
            assert.equal(objects.filter((o) => o.type === 'link').length, 6);
            assert.ok(extras.every((old) => objects.some((o) => o._id === old._id)));
            assert.ok(review.every((item) => item.reason === 'outside_target_layout'));
            assert.equal(state.lifecycle.job, undefined);
            data.candidates = review;
            data.before = state.energyFlow.lastWindow.links.sentByLink;
            assert.ok(data.before[west._id] > 0 && data.before[east._id] > 0);
            assert.ok(extras.every((o) => !data.before[o._id]));
            const collection = server.common.storage.db['rooms.objects'];
            if (automatic) {
                // Recreate the residual energy observed in the two idle links.
                for (const [index, o] of extras.entries())
                    await collection.update({ room: home, _id: o._id }, { $set: { store: { energy: 165 + index * 21 } } });
                await bot.console('Colony.set("linkLifecycle","trim",' + JSON.stringify(home) + ')');
                data.enabled = i;
                return;
            }
            // Simulate a player's direct dismantling in the isolated world.
            for (const o of extras) await collection.removeWhere({ room: home, _id: o._id });
            data.removed = i;
        },
        events(i, events, constants) {
            if (automatic && data.enabled) {
                for (const e of events) {
                    if (e.event === constants.EVENT_TRANSFER && ids.has(e.objectId) && e.data.targetId !== hub._id)
                        data.drained[e.objectId] = (data.drained[e.objectId] || 0) + e.data.amount;
                }
            }
            if (!data.removed || i <= data.removed) return;
            for (const e of events) {
                if (e.event !== constants.EVENT_TRANSFER || e.data.targetId !== hub._id) continue;
                if (e.objectId === west._id) data.sentAfter.west += e.data.amount;
                if (e.objectId === east._id) data.sentAfter.east += e.data.amount;
            }
        },
        async finish(state) {
            console.log(JSON.stringify(data));
            assert.ok(data.removed, 'per-link evidence never confirmed the two extras');
            assert.ok(data.sentAfter.west > 0 && data.sentAfter.east > 0);
            const room = state.rooms[home];
            checkPlan(room);
            assert.equal(room.summary.links.covered.length, 2);
            assert.equal(room.summary.health, 'stable');
            const objects = await world.roomObjects(home);
            assert.equal(objects.filter((o) => o.type === 'link').length, 4);
            for (const o of retained) assert.ok(objects.some((v) => v._id === o._id));
            assert.ok(!objects.some((o) =>
                extras.some((old) => at(o, old.x, old.y)) &&
                (o.type === 'link' || (o.type === 'constructionSite' && o.structureType === 'link'))
            ));
            assert.ok(extras.every((o) => room.lifecycle.excluded.some((p) => p.id === o._id) === automatic));
            if (automatic) {
                assert.equal(data.settlements.length, 2);
                assert.ok(data.settlements[1].tick - data.settlements[0].tick >= 300);
                assert.ok(extras.every((o) => data.drained[o._id] > 0));
            }
            assert.ok(!room.lifecycle.review.some((item) => ids.has(item.id)));
            return data;
        }
    };
};

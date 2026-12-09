const assert = require('node:assert/strict');

module.exports = function linkReplan(server, snapshot, home) {
    const { world } = server;
    const at = (o, x, y) => o.x === x && o.y === y;
    const before = snapshot.rooms[home].objects.filter((o) => o.type === 'link');
    const old = before.find((o) => at(o, 30, 25));
    const hub = before.find((o) => at(o, 31, 25));
    const controller = before.find((o) => at(o, 32, 26));
    assert.equal(before.length, 6);
    assert.ok(old && hub && controller && !old.store?.energy);
    const storage = snapshot.rooms[home].objects.find((o) => o.type === 'storage');
    const cargo = new Map();
    const data = { old: old._id, hub: hub._id, controller: controller._id, eastSent: 0, storedAfterEast: 0 };

    return {
        async sample(i, bot) {
            if (i === 1) {
                await bot.console(
                    'Colony.set("linkLifecycle","remove",' + JSON.stringify(home) + ');' +
                    'Colony.lifecycle(' + JSON.stringify(home) + ',' +
                    JSON.stringify({ action: 'remove', id: old._id, confirm: old._id }) + ')'
                );
            }
            if (i % 10 !== 0 || data.planned) return;
            const state = JSON.parse(await bot.memory).colony.rooms[home];
            if (state.layout.cells.some((p) => p.type === 'link' && at(p, 42, 29))) data.planned = i;
        },
        events(i, events, constants, byId) {
            const east = [...byId.values()].find((o) => o.type === 'link' && at(o, 42, 29));
            if (east) data.installed ||= { tick: i, id: east._id };
            for (const e of events) {
                if (e.event === constants.EVENT_BUILD && e.data.structureType === 'link' && at(e.data, 42, 29))
                    data.firstBuild ||= i;
                if (e.event !== constants.EVENT_TRANSFER || e.data.resourceType !== 'energy') continue;
                const { targetId, amount } = e.data;
                if (east && e.objectId === east._id && targetId === hub._id) {
                    data.firstEastSend ||= i;
                    data.eastSent += amount;
                }
                if (e.objectId === hub._id && byId.get(targetId)?.type === 'creep') cargo.set(targetId, amount);
                if (data.firstEastSend && targetId === storage._id && cargo.has(e.objectId)) {
                    const received = Math.min(amount, cargo.get(e.objectId));
                    data.storedAfterEast += received;
                    cargo.set(e.objectId, cargo.get(e.objectId) - received);
                }
            }
        },
        async finish(state) {
            const room = state.rooms[home];
            const objects = await world.roomObjects(home);
            const links = objects.filter((o) => o.type === 'link');
            const east = links.find((o) => at(o, 42, 29));
            const job = room.lifecycle.last;
            data.lifecycle = job;
            data.geometry = room.linkGeometry;
            console.log(JSON.stringify(data));
            assert.equal(job?.id, old._id);
            assert.equal(job?.outcome, 'completed');
            assert.ok(!objects.some((o) =>
                at(o, 30, 25) && (o.type === 'link' || (o.type === 'constructionSite' && o.structureType === 'link'))
            ));
            assert.ok(room.lifecycle.excluded.some((p) => p.id === old._id));
            assert.ok(!room.layout.cells.some((p) => p.type === 'link' && at(p, 30, 25)));
            assert.equal(links.length, before.length);
            for (const link of before.filter((o) => o !== old)) assert.ok(links.some((o) => o._id === link._id));
            assert.equal(data.installed?.id, east?._id);
            assert.ok(data.planned && data.firstBuild && data.installed && data.eastSent > 0 && data.storedAfterEast > 0);
            assert.equal(room.linkGeometry.hub, hub._id);
            assert.equal(room.linkGeometry.controller, controller._id);
            assert.deepEqual(room.linkGeometry.station, { x: 30, y: 25 });
            assert.equal(room.summary.links.covered.length, 2);
            assert.equal(room.summary.health, 'stable');
            return data;
        }
    };
};

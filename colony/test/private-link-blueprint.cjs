const assert = require('node:assert/strict');

module.exports = function linkBlueprint(server, snapshot, home, expectLinks) {
    const roomName = Object.keys(snapshot.rooms).find(name => name !== home);
    const room = snapshot.rooms[roomName];
    const storage = room.objects.find(o => o.type === 'storage');
    const controller = room.objects.find(o => o.type === 'controller');
    const roads = room.objects.filter(o => o.type === 'road' && o.x === 35 && o.y >= 34 && o.y <= 36);
    assert.equal(roomName, 'W49N42');
    assert.deepEqual([storage.x, storage.y], [34, 35]);
    assert.equal(roads.length, 3);
    assert.equal(room.objects.filter(o => o.type === 'link').length, 0);
    Object.assign(controller, { level: 5, progress: 0, downgradeTime: snapshot.end + 80000 });
    (snapshot.strategy.rooms[roomName] ||= {}).specialists = 'auto';

    const recorded = { planned: null, opened: [], building: null, installed: null, firstSend: null, proven: null,
        storedByDistributor: 0, steadyUpgrade: 0 };
    const loads = new Map();
    const audits = new Set();
    return {
        roomName,
        async sample(i, bot) {
            if (i % 10) return;
            const state = JSON.parse(await bot.memory).colony.rooms[roomName];
            const audit = state.layout.audit;
            audits.add(audit.tick);
            const plan = audit.linkPlan;
            if (plan?.status === 'planned' && !recorded.planned)
                recorded.planned = { tick: i, hub: plan.hub, distributorStand: plan.distributorStand, sources: plan.sources };
            for (const site of state.summary.planning?.construction?.opened || []) {
                if (site.type !== 'link' || recorded.opened.some(p => p.x === site.x && p.y === site.y)) continue;
                recorded.opened.push({ tick: state.summary.planning.tick - snapshot.end + 1, x: site.x, y: site.y });
            }
            if (state.summary.specialists?.provenSources && state.summary.specialists.warehouseProven)
                recorded.proven ??= i;
        },
        events(i, objects, events, constants, byId) {
            const links = objects.filter(o => o.type === 'link');
            if (links.length === 2 && !recorded.installed)
                recorded.installed = { tick: i, positions: links.map(({ x, y }) => ({ x, y })) };
            for (const event of events) {
                if (event.event === constants.EVENT_BUILD && event.data.structureType === 'link')
                    recorded.building ??= i;
                if (event.event === constants.EVENT_UPGRADE_CONTROLLER && i > 2200)
                    recorded.steadyUpgrade += event.data.amount;
                if (event.event !== constants.EVENT_TRANSFER || event.data.resourceType !== 'energy') continue;
                const from = byId.get(event.objectId), to = byId.get(event.data.targetId);
                if (from?.type === 'link' && to?.type === 'link') recorded.firstSend ??= i;
                if (from?.type === 'link' && to?.name?.startsWith('distributor-'))
                    loads.set(to._id, (loads.get(to._id) ?? 0) + event.data.amount);
                if (!loads.has(event.objectId)) continue;
                const delivered = Math.min(event.data.amount, loads.get(event.objectId));
                if (to?._id === storage._id) recorded.storedByDistributor += delivered;
                loads.set(event.objectId, loads.get(event.objectId) - delivered);
            }
        },
        async finish(state, metrics) {
            const objects = await server.world.roomObjects(roomName);
            const layout = state.rooms[roomName].layout;
            const links = objects.filter(o => o.type === 'link');
            const main = metrics[home];
            const target = metrics[roomName];
            const result = {
                room: roomName, ...recorded, audits: audits.size, links: links.length,
                plan: layout.audit.linkPlan, labPads: layout.cells.filter(c => c.type === 'lab').length,
                geometry: state.rooms[roomName].linkGeometry, specialists: state.rooms[roomName].summary.specialists,
                reactionOutputs: layout.audit.reactionOutputs,
                stored: target.linkToStorage, upgraded: target.upgrade, homeStored: main.linkToStorage,
                keptRoads: roads.filter(road => objects.some(o => o._id === road._id)).length,
                keptWarehouse: objects.some(o => o._id === storage._id)
            };
            console.log(JSON.stringify({ linkBlueprint: result }));
            assert.ok(result.keptWarehouse && result.keptRoads === 3);
            assert.ok(result.upgraded > 0 && result.homeStored > 0);
            if (expectLinks) {
                assert.equal(links.length, 2);
                assert.ok(recorded.planned && recorded.opened.length === 2 && recorded.building && recorded.installed && recorded.firstSend);
                assert.ok(recorded.storedByDistributor > 0 && recorded.proven);
                assert.deepEqual(result.geometry.station, result.plan.distributorStand);
                assert.ok(!layout.cells.some(c => c.type === 'lab' &&
                    c.x === result.geometry.station.x && c.y === result.geometry.station.y));
                assert.equal(result.labPads, 10);
                assert.ok(result.reactionOutputs > 0);
            } else assert.equal(links.length, 0);
            return result;
        }
    };
};

const assert = require('node:assert/strict');

module.exports = function specialists(db, snapshot, room, mode) {
    const home = snapshot.rooms[room];
    const hub = home.objects.find((o) => o.type === 'link' && o.x === 31 && o.y === 25);
    const controller = home.objects.find((o) => o.type === 'link' && o.x === 32 && o.y === 26);
    const east = home.objects.find((o) => o.type === 'link' && o.x === 42 && o.y === 29);
    const storage = home.objects.find((o) => o.type === 'storage');
    const eastBin = home.objects.find((o) => o.type === 'container' && o.x === 43 && o.y === 30);
    assert.ok(eastBin, 'missing the ground fallback depot');
    assert.ok(hub && controller && east && storage, 'use the surveyed three-role link fixture');
    const ctrl = home.objects.find((o) => o.type === 'controller');
    ctrl.downgradeTime = snapshot.end + 75000;
    const enabled = mode !== 'control';
    const metrics = {
        mode,
        hub: hub._id,
        controller: controller._id,
        east: east._id,
        counts: [],
        spawnChecks: [],
        lateTransportMoves: { hauler: 0, distributor: 0 },
        relay: 0,
        linkedUpgrade: 0,
        warehouseByDistributor: 0,
        repairByRepairer: 0
    };
    const received = new Map();
    const newHaulers = new Set();
    const roadCargo = new Map();
    const previous = new Map();
    const carriers = (objects) => {
        const counts = { hauler: 0, distributor: 0, repairer: 0, worker: 0 };
        for (const o of objects) {
            if (o.type !== 'creep' || o.spawning || !o.name) continue;
            const role = o.name.split('-')[0];
            if (Object.hasOwn(counts, role)) counts[role]++;
        }
        return counts;
    };
    return {
        setup() {
            Object.assign(snapshot.strategy.rooms[room], {
                ...(mode === 'auto' ? {} : { specialists: enabled }),
                industry: false,
                trade: false,
                stockTarget: 0,
                ...(mode === 'loss' ? { buildSites: 0 } : {})
            });
        },
        async before(i, bot) {
            if (mode !== 'loss' || metrics.loss || i < 1600 || i % 20) return;
            const state = JSON.parse(await bot.memory).colony.rooms[room];
            if (!state.summary.specialists?.handoff || !metrics.last || metrics.last.hauler > 0) return;
            await db['rooms.objects'].removeWhere({ room, _id: east._id });
            metrics.loss = i;
        },
        async observeSpawn(tick, objects, bot) {
            for (const o of objects) {
                if (o.type !== 'creep' || o.spawning || !o.name) continue;
                const role = o.name.split('-')[0];
                if (!Object.hasOwn(metrics.lateTransportMoves, role)) continue;
                const old = previous.get(o._id);
                if (tick > 2000 && tick <= 2600 && old?.tick === tick - 1 && (old.x !== o.x || old.y !== o.y))
                    metrics.lateTransportMoves[role]++;
                previous.set(o._id, { tick, x: o.x, y: o.y });
            }
            const born = objects.find(
                (o) =>
                    o.type === 'creep' &&
                    o.spawning &&
                    o.name?.startsWith('hauler-') &&
                    !newHaulers.has(o.name)
            );
            if (!born) return;
            newHaulers.add(born.name);
            const m = JSON.parse(await bot.memory).colony.rooms[room];
            metrics.spawnChecks.push({
                tick,
                name: born.name,
                summary: m.summary.specialists,
                spawn: m.summary.spawn,
                proof: m.distributionProof,
                operator: objects.find((c) => c.name === m.summary.specialists?.distributor),
                station: m.linkGeometry?.station,
                lastWindow: m.energyFlow.lastWindow?.links
            });
        },
        sample(i, objects) {
            const count = carriers(objects);
            if (metrics.loss && i % 100 === 0) {
                (metrics.groundSamples ||= []).push({
                    tick: i,
                    bin: objects.find((o) => o._id === eastBin._id)?.store.energy,
                    east: objects.find((o) => o.x === 42 && o.y === 29 && o.type === 'link')?._id
                });
            }
            metrics.last = count;
            if (!count.hauler && !count.distributor) metrics.coverageGaps = (metrics.coverageGaps || 0) + 1;
            if (i % 50 === 0) metrics.counts.push({ tick: i, ...count });
            if (metrics.loss && i > metrics.loss && count.hauler > 0) metrics.roadBackup ||= i;
        },
        events(i, log, C, byId) {
            for (const e of log) {
                const targetId = e.data?.targetId,
                    amount = e.data?.amount || 0,
                    actor = byId.get(e.objectId);
                if (e.event === C.EVENT_REPAIR && actor?.name?.startsWith('repairer-'))
                    metrics.repairByRepairer += amount;
                if (
                    e.event === C.EVENT_UPGRADE_CONTROLLER &&
                    received.has(e.objectId) &&
                    i - received.get(e.objectId) < 30
                )
                    metrics.linkedUpgrade += amount;
                if (e.event !== C.EVENT_TRANSFER || e.data.resourceType !== 'energy') continue;
                if (metrics.loss && (e.objectId === eastBin._id || targetId === eastBin._id)) {
                    const rows = (metrics.groundTransfers ||= []);
                    if (rows.length < 12)
                        rows.push({ tick: i, event: e, from: actor?.name, to: byId.get(targetId)?.name });
                }
                if (
                    metrics.loss &&
                    e.objectId === eastBin._id &&
                    byId.get(targetId)?.name?.startsWith('hauler-')
                ) {
                    roadCargo.set(targetId, (roadCargo.get(targetId) || 0) + amount);
                    metrics.roadPickup ||= { tick: i, amount };
                }
                if (roadCargo.has(e.objectId)) {
                    const loaded = roadCargo.get(e.objectId);
                    if (targetId === storage._id)
                        metrics.roadDelivery ||= { tick: i, amount: Math.min(loaded, amount) };
                    if (loaded > amount) roadCargo.set(e.objectId, loaded - amount);
                    else roadCargo.delete(e.objectId);
                }
                if (e.objectId === hub._id && targetId === controller._id) {
                    metrics.relay += amount;
                    metrics.firstRelay ||= i;
                }
                if (e.objectId === controller._id && byId.get(targetId)?.type === 'creep') {
                    metrics.firstWithdrawal ||= i;
                    received.set(targetId, i);
                }
                if (targetId === storage._id && actor?.name?.startsWith('distributor-'))
                    metrics.warehouseByDistributor += amount;
            }
        },
        finish(state) {
            const mem = state.rooms[room];
            metrics.status = mem.summary.specialists;
            if (mode === 'auto') {
                const other = Object.keys(snapshot.rooms).find((n) => n !== room);
                metrics.stages = [mem.summary.specialistsStage, state.rooms[other].summary.specialistsStage];
                assert.equal(metrics.stages[0]?.enabled, true);
                assert.equal(metrics.stages[1]?.enabled, false);
                assert.equal(metrics.stages[1]?.reason, 'rcl_below_5');
            }
            metrics.controllerCare = mem.summary.controllerCare;
            const tail = metrics.counts.slice(-6);
            metrics.lateHaulers = tail.reduce((a, b) => a + b.hauler, 0) / tail.length;
            metrics.lateDistributors = tail.reduce((a, b) => a + b.distributor, 0) / tail.length;
            console.log(JSON.stringify({ specialists: metrics }));
            if (!enabled) {
                assert.equal(metrics.relay, 0);
                assert.equal(metrics.lateDistributors, 0);
                return metrics;
            }
            assert.ok(
                metrics.relay > 0 && metrics.firstWithdrawal && metrics.linkedUpgrade > 0,
                'no settled controller relay and upgrade'
            );
            assert.ok(metrics.warehouseByDistributor > 0, 'no warehouse delivery from the distributor');
            assert.ok(
                metrics.counts.some((c) => c.distributor === 1),
                'a real distributor never arrived'
            );
            assert.ok(metrics.repairByRepairer > 0, 'a repairer never worked');
            if (mode === 'loss')
                assert.ok(
                    metrics.loss && metrics.roadBackup > metrics.loss,
                    'ground transport did not return after the Link loss'
                );
            else assert.equal(metrics.lateHaulers, 0, 'the verified hub did not replace ordinary haulers');
            assert.equal(metrics.coverageGaps || 0, 0, 'no transport role available');
            if (mode === 'loss')
                assert.ok(
                    metrics.roadPickup && metrics.roadDelivery?.tick >= metrics.roadPickup.tick,
                    'the ground backup did not deliver the affected mine cargo to storage'
                );
            return metrics;
        }
    };
};

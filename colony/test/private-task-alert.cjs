const assert = require('node:assert/strict');

module.exports = function taskAlert(db, snapshot, room) {
    const evidence = { room };
    const trigger = 360;
    return {
        async before(tick, bot) {
            if (tick === trigger + 95) {
                const site = await db['rooms.objects'].insert({
                    room,
                    type: 'constructionSite',
                    structureType: 'road',
                    x: 31,
                    y: 35,
                    user: bot.id,
                    progress: 0,
                    progressTotal: 300
                });
                evidence.site = site._id;
            }
            if (tick !== trigger) return;
            const mem = JSON.parse(await bot.memory).colony.rooms[room];
            evidence.trigger = tick;
            evidence.claimsAtAlert = Object.keys(mem.localTasks?.claims || {}).length;
            evidence.stableBefore = mem.summary?.health;
            const objects = await db['rooms.objects'].find({ room });
            const sinks = objects.filter((o) => ['spawn', 'extension'].includes(o.type));
            assert.ok(sinks.length > 1, 'expected a staffed room with spawn and extensions');
            evidence.sinks = sinks.map((o) => o._id);
            for (const o of sinks)
                await db['rooms.objects'].update(
                    { _id: o._id },
                    { $set: { store: { ...o.store, energy: 0 } } }
                );
            const ctrl = objects.find((o) => o.type === 'controller');
            evidence.controllerLevel = ctrl.level;
            evidence.controllerDeadline = tick + 150;
            await db['rooms.objects'].update(
                { _id: ctrl._id },
                { $set: { downgradeTime: snapshot.end + evidence.controllerDeadline } }
            );
        },
        events(tick, ctrl, log, constants, objects) {
            if (!evidence.trigger) return;
            assert.equal(
                ctrl.level,
                evidence.controllerLevel,
                'the controller downgraded after a task alert'
            );
            for (const e of log) {
                if (evidence.site && e.event === constants.EVENT_BUILD && e.data.targetId === evidence.site)
                    evidence.build = (evidence.build || 0) + e.data.amount;
                if (e.event === constants.EVENT_UPGRADE_CONTROLLER)
                    evidence.firstUpgrade ||= { tick, amount: e.data.amount };
                if (e.event !== constants.EVENT_TRANSFER || e.data.resourceType !== constants.RESOURCE_ENERGY)
                    continue;
                if (evidence.sinks.includes(e.data.targetId))
                    evidence.firstRefill ||= { tick, amount: e.data.amount };
                if (
                    evidence.firstRefill &&
                    evidence.firstUpgrade &&
                    objects.get(e.data.targetId)?.type === 'storage'
                )
                    evidence.normalResumed ||= { tick, amount: e.data.amount };
            }
        },
        finish() {
            assert.ok(evidence.firstRefill, 'spawn refill never settled');
            assert.ok(
                evidence.firstUpgrade && evidence.firstUpgrade.tick < evidence.controllerDeadline,
                'upgrade missed its deadline'
            );
            assert.ok(evidence.normalResumed, 'normal storage delivery did not resume');
            assert.ok(evidence.build >= 300, 'the post-alert road did not complete');
            console.log(JSON.stringify({ taskAlert: evidence }));
            return evidence;
        }
    };
};

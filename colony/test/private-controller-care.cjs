// Alter only the stress condition in the isolated replica. Timing, creep actions and production settle normally.
module.exports = function careTrial(server, snap, room, mode) {
    const ctrl = snap.rooms[room].objects.find((o) => o.type === 'controller');
    const C = server.common.configManager.config.common.constants;
    const records = {
        mode,
        upgrades: 0,
        energy: 0,
        build: 0,
        simultaneous: 0,
        peakWorkers: 0,
        reasons: {},
        states: {}
    };
    const { db } = server.common.storage;
    let initialDeadline;
    return {
        records,
        async before(i) {
            // Let income monitoring accumulate two complete, consecutive windows before the outage.
            if (i !== (mode === 'income' ? 701 : 1)) return;
            const now = snap.end + i - 1;
            initialDeadline =
                mode === 'peace' ? ctrl.downgradeTime : now + (['routine', 'blocked'].includes(mode) ? 104950 : 124950);
            const condition = { downgradeTime: initialDeadline };
            if (mode === 'blocked') condition.upgradeBlocked = now + 65;
            await db['rooms.objects'].update({ _id: ctrl._id }, { $set: condition });
            if (mode === 'income') {
                await db['rooms.objects'].update(
                    { room, type: 'source' },
                    { $set: { energy: 0, nextRegenerationTime: now + 2000 } },
                    { multi: true }
                );
            }
            if (mode === 'threat') {
                await server.world.addRoomObject(room, 'creep', ctrl.x + 1, ctrl.y, {
                    name: 'invader-care-fixture',
                    user: '2',
                    body: [
                        { type: 'attack', hits: 100 },
                        { type: 'move', hits: 100 }
                    ],
                    hits: 200,
                    hitsMax: 200,
                    store: {},
                    storeCapacity: 0,
                    ageTime: now + 50,
                    fatigue: 0
                });
            }
            records.start = i;
        },
        async sample(i, controller, events, bot) {
            if (initialDeadline == null) return;
            const care = JSON.parse(await bot.memory).colony.rooms[room].summary.controllerCare;
            if (care) {
                records.states[care.state] ??= i;
                records.reasons[care.reason] ??= i;
            }
            const upgrade = events.filter((e) => e.event === C.EVENT_UPGRADE_CONTROLLER);
            const build = events
                .filter((e) => e.event === C.EVENT_BUILD)
                .reduce((n, e) => n + e.data.amount, 0);
            records.build += build;
            if (upgrade.length) {
                records.firstUpgrade ??= i;
                records.lastUpgrade = i;
                records.upgrades++;
                records.energy += upgrade.reduce((n, e) => n + e.data.energySpent, 0);
                records.peakWorkers = Math.max(records.peakWorkers, upgrade.length);
                if (build) records.simultaneous++;
            }
            if (events.some((e) => e.event === C.EVENT_ATTACK)) records.firstAttack ??= i;
            if (records.firstUpgrade && care?.state === 'standby') records.released ??= i;
            records.remaining = controller.downgradeTime - snap.end - i;
            records.deadlineGain = controller.downgradeTime - initialDeadline;
        }
    };
};

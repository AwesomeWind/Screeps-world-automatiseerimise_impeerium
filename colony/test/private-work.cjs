const assert = require('node:assert/strict');

module.exports = async function verifyWork(server, bot, home) {
    const world = server.world,
        db = server.common.storage.db;
    await db['rooms.objects'].update(
        { room: home, type: 'controller' },
        { $set: { level: 8, downgradeTime: 150000 } }
    );
    const add = (type, x, y, v) => world.addRoomObject(home, type, x, y, v);
    const box = (x, y, energy, hits, nextDecayTime) =>
        add('container', x, y, {
            store: { energy },
            storeCapacity: 2000,
            hits,
            hitsMax: 250000,
            nextDecayTime
        });
    await box(10, 10, 500, 250000, 500);
    await box(17, 10, 600, 250000, 500);
    await box(25, 20, 0, 1, 30);
    for (let x = 9; x <= 11; x++)
        for (let y = 9; y <= 11; y++)
            if (x !== 10 || y !== 10) await add('constructedWall', x, y, { hits: 50000, hitsMax: 50000 });
    await add('storage', 26, 25, {
        user: bot.id,
        store: { energy: 8000 },
        storeCapacity: 1000000,
        hits: 10000,
        hitsMax: 10000
    });
    await add('constructionSite', 23, 20, {
        user: bot.id,
        structureType: 'factory',
        progress: 0,
        progressTotal: 100000
    });
    const unit = (name, body, x, y, store) =>
        add('creep', x, y, {
            user: bot.id,
            name,
            body: body.map((type) => ({ type, hits: 100 })),
            store,
            storeCapacity: body.filter((p) => p === 'carry').length * 50,
            hits: 100 * body.length,
            hitsMax: 100 * body.length,
            fatigue: 0,
            ageTime: 1400
        });
    await unit('route', ['work', 'carry', 'move'], 12, 10, {});
    await unit('rescue', ['work', 'work', 'work', 'work', 'work', 'carry', 'carry', 'move'], 24, 20, {
        energy: 100
    });
    await unit('legacy', ['work', 'carry', 'move'], 26, 24, { Z: 50 });
    await unit('carrier', ['carry', 'move'], 25, 21, {});
    await unit('miner', ['work', 'carry', 'move'], 23, 22, {});
    const memories = { legacy: { role: 'builder', custom: 'keep' }, miner: { role: 'miner' } };
    const { env } = server.common.storage;
    await env.set(env.keys.MEMORY + bot.id, JSON.stringify({ creeps: memories }));
    await server.start();
    const evidence = {};
    for (let tick = 1; tick <= 90; tick++) {
        await server.tick();
        assert.deepEqual(
            (await bot.newNotifications).map((n) => n.message),
            []
        );
        const m = JSON.parse(await bot.memory),
            objects = await world.roomObjects(home);
        const container = (x, y) => objects.find((o) => o.type === 'container' && o.x === x && o.y === y);
        const storage = objects.find((o) => o.type === 'storage'),
            route = objects.find((o) => o.name === 'route');
        if (m.creeps.route?.colony?.task?.moveResult === -2) evidence.noPath ||= tick;
        if (
            evidence.noPath &&
            m.creeps.route?.colony?.task?.method === 'withdraw' &&
            m.creeps.route.colony.task.result === 0 &&
            m.creeps.route.colony.task.target === container(17, 10)._id &&
            route.store.energy > 0
        )
            evidence.alternative ||= tick;
        if (
            storage.store.Z === 50 &&
            !objects.find((o) => o.name === 'legacy').store.Z &&
            m.creeps.legacy.custom === 'keep'
        )
            evidence.unloaded ||= tick;
        if (evidence.unloaded && objects.find((o) => o.name === 'legacy').store.energy > 0)
            evidence.workerRecovered ||= tick;
        if (tick >= 31 && container(25, 20)?.hits > 0 && container(25, 20).nextDecayTime > 30)
            evidence.survivedDecay ||= tick;
        if (
            m.creeps.rescue?.colony?.task?.method === 'repair' &&
            m.creeps.rescue.colony.task.result === 0 &&
            objects.some((o) => o.type === 'constructionSite' && o.structureType === 'factory')
        )
            evidence.priority ||= tick;
        if (Object.keys(evidence).length === 6) {
            console.log(JSON.stringify(evidence));
            return;
        }
    }
    assert.fail(JSON.stringify(evidence));
};

const assert = require('node:assert/strict');

module.exports = async function verifyStorage(server, bot, home) {
    const world = server.world,
        db = server.common.storage.db;
    await db['rooms.objects'].update(
        { room: home, type: 'controller' },
        { $set: { level: 8, downgradeTime: 150000 } }
    );
    const add = (type, x, y, fields) => world.addRoomObject(home, type, x, y, fields);
    await add('storage', 26, 25, {
        user: bot.id,
        store: { energy: 1500 },
        storeCapacity: 1000000,
        hits: 10000,
        hitsMax: 10000
    });
    // Spawn already occupies (25,25). Only the two northwestern approaches stay walkable.
    for (const [x, y] of [
        [27, 24],
        [27, 25],
        [25, 26],
        [26, 26],
        [27, 26]
    ])
        await add('constructedWall', x, y, { hits: 10000, hitsMax: 10000 });
    await add('container', 22, 23, {
        store: { energy: 1500 },
        storeCapacity: 2000,
        hits: 250000,
        hitsMax: 250000,
        nextDecayTime: 500
    });
    const memories = {};
    for (const [name, role, x, y, e] of [
        ['first', 'pioneer', 25, 24, 0],
        ['second', 'pioneer', 26, 24, 50],
        ['carrier', 'hauler', 25, 23, 50],
        ['localWorker', 'worker', 21, 20, 0],
        ['localMiner', 'miner', 23, 22, 0]
    ]) {
        const parts = role === 'hauler' ? ['carry', 'move'] : ['work', 'carry', 'move'];
        await add('creep', x, y, {
            name,
            user: bot.id,
            body: parts.map((type) => ({ type, hits: 100 })),
            store: { energy: e },
            storeCapacity: 50,
            ageTime: 1500,
            hits: parts.length * 100,
            hitsMax: parts.length * 100,
            fatigue: 0
        });
        memories[name] = {
            colony: { role, home, ...(role === 'pioneer' ? { operation: 'paused-route' } : {}) }
        };
    }
    const { env } = server.common.storage;
    await env.set(env.keys.MEMORY + bot.id, JSON.stringify({ creeps: memories }));
    await server.start();
    let previous, cleared, delivered, drained;
    for (let tick = 1; tick <= 100; tick++) {
        await server.tick();
        assert.deepEqual(
            (await bot.newNotifications).map((n) => n.message),
            []
        );
        const memory = JSON.parse(await bot.memory),
            objects = await world.roomObjects(home);
        const storage = objects.find((o) => o.type === 'storage'),
            carrier = objects.find((o) => o.name === 'carrier');
        const pioneers = objects.filter((o) => ['first', 'second'].includes(o.name));
        if (
            pioneers.length === 2 &&
            pioneers.every((c) => Math.max(Math.abs(c.x - 26), Math.abs(c.y - 25)) > 1)
        )
            cleared ||= tick;
        const task = memory.creeps.carrier.colony.task;
        if (
            previous &&
            task?.method === 'transfer' &&
            task.target === storage._id &&
            task.result === 0 &&
            task.tick === tick &&
            previous.cargo > (carrier.store.energy || 0) &&
            storage.store.energy > previous.stock
        )
            delivered ||= tick;
        if (objects.find((o) => o.type === 'container' && o.x === 22).store.energy < 1500) drained ||= tick;
        previous = { cargo: carrier.store.energy || 0, stock: storage.store.energy };
        if (cleared && delivered && drained) {
            console.log(JSON.stringify({ cleared, delivered, drained }));
            return;
        }
    }
    assert.fail('Warehouse regression: ' + JSON.stringify({ cleared, delivered, drained }));
};

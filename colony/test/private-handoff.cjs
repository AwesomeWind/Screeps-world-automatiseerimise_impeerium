const assert = require('node:assert/strict');

module.exports = async function handoff(server, bot, room) {
    const { world } = server;
    const { db, env } = server.common.storage;
    await db['rooms.objects'].update(
        { room, type: 'controller' },
        { $set: { level: 2, downgradeTime: 30000 } }
    );
    // Both creeps are off the worksite and far from every source. Empty spawn demand would mask this case.
    await world.addRoomObject(room, 'constructionSite', 24, 26, {
        user: bot.id,
        structureType: 'extension',
        progress: 0,
        progressTotal: 3000
    });
    const memories = {};
    for (const [name, role, x, parts, energy] of [
        ['commuter', 'worker', 35, ['work', 'carry', 'move'], 0],
        ['transporter', 'hauler', 36, ['carry', 'carry', 'move'], 100],
        ['miner', 'miner', 22, ['work', 'carry', 'move'], 0]
    ]) {
        await world.addRoomObject(room, 'creep', x, name === 'miner' ? 22 : 15, {
            user: bot.id,
            name,
            body: parts.map((type) => ({ type, hits: 100 })),
            store: { energy },
            storeCapacity: parts.filter((p) => p === 'carry').length * 50,
            ageTime: 1000,
            hits: parts.length * 100,
            hitsMax: parts.length * 100,
            fatigue: 0
        });
        memories[name] = { colony: { role, home: room } };
    }
    const src = (await world.roomObjects(room)).find((o) => o.type === 'source');
    memories.transporter.colony.fieldTrip = { source: String(src._id), start: 0, remaining: 100 };
    await env.set(
        env.keys.MEMORY + bot.id,
        JSON.stringify({
            creeps: memories,
            colony: {
                intel: {},
                rooms: {},
                operations: {},
                boosts: {},
                strategy: {
                    active: 'develop',
                    custom: {},
                    rooms: {},
                    overrides: { workers: 1, buildSites: 0, scout: false }
                }
            }
        })
    );
    await server.start();
    let moved, work;
    for (let tick = 1; tick <= 100; tick++) {
        await server.tick();
        const data = await world.roomObjects(room);
        const carrier = data.find((o) => o.name === 'transporter');
        const worker = data.find((o) => o.name === 'commuter');
        if (tick === 1) {
            assert.equal(carrier.store.energy, 50);
            assert.equal(worker.store.energy, 50);
        }
        const site = data.find((o) => o.type === 'constructionSite' && o.structureType === 'extension');
        if (Math.max(Math.abs(carrier.x - 24), Math.abs(carrier.y - 26)) < 10) moved ||= tick;
        if (site?.progress > 0) work ||= tick;
        if (moved && work) {
            console.log(JSON.stringify({ handoff: 1, amount: 50, staged: moved, built: work }));
            return;
        }
    }
    assert.fail('Loaded hauler did not advance to a working destination');
};

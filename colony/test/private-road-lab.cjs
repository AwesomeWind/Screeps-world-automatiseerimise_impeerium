const assert = require('node:assert/strict');

module.exports = async function verify(server, bot, room) {
    const { env, db } = server.common.storage,
        world = server.world;
    const add = (type, x, y, props) => world.addRoomObject(room, type, x, y, props);
    await db['rooms.objects'].update(
        { room, type: 'controller' },
        { $set: { level: 8, downgradeTime: 150000 } }
    );
    await add('container', 24, 24, {
        store: { energy: 1800 },
        storeCapacity: 2000,
        hits: 250000,
        hitsMax: 250000,
        nextDecayTime: 2000
    });
    const labs = [
        [29, 24, 49990],
        [28, 22, 900],
        [24, 21, 100]
    ];
    for (const [x, y, progress] of labs)
        await add('constructionSite', x, y, {
            user: bot.id,
            structureType: 'lab',
            progress,
            progressTotal: 50000
        });
    const memories = {};
    for (const [role, x, y, parts, energy] of [
        ['worker', 26, 24, ['work', 'work', 'work', 'carry', 'carry', 'move', 'move'], 100],
        ['miner', 23, 24, ['work', 'work', 'carry', 'move'], 0],
        ['hauler', 24, 23, ['carry', 'move'], 0]
    ]) {
        await add('creep', x, y, {
            user: bot.id,
            name: role,
            body: parts.map((type) => ({ type, hits: 100 })),
            ageTime: 1500,
            store: { energy },
            storeCapacity: parts.filter((p) => p === 'carry').length * 50,
            hits: parts.length * 100,
            hitsMax: parts.length * 100,
            fatigue: 0
        });
        memories[role] = { colony: { role, home: room, working: role === 'worker' } };
    }
    const road = { type: 'road', x: 24, y: 25 };
    const cells = [...labs.map(([x, y]) => ({ type: 'lab', x, y })), { type: 'lab', x: 29, y: 22 }, road];
    await env.set(
        env.keys.MEMORY + bot.id,
        JSON.stringify({
            creeps: memories,
            colony: {
                strategy: {
                    active: 'develop',
                    custom: {},
                    rooms: {},
                    overrides: { workers: 1, scout: false }
                },
                rooms: {
                    [room]: {
                        layout: { cells },
                        traffic: { 1225: { visits: 12, usefulVisits: 8, usefulSince: 0, last: 0 } }
                    }
                },
                boosts: {},
                operations: {},
                intel: {}
            }
        })
    );
    await server.start();
    const events = {};
    for (let tick = 1; tick <= 250; tick++) {
        await server.tick();
        assert.deepEqual(
            (await bot.newNotifications).filter((n) => /Error:|timed out/.test(n.message)),
            []
        );
        const data = await world.roomObjects(room),
            sites = data.filter((o) => o.type === 'constructionSite');
        assert.ok(sites.length <= 3);
        if (data.some((o) => o.type === 'lab' && o.x === 29 && o.y === 24)) events.labCompleted ||= tick;
        assert.ok(
            !sites.some((o) => o.structureType === 'lab' && o.x === 29 && o.y === 22),
            'another expansion must not take the released slot'
        );
        const site = sites.find((o) => o.structureType === 'road' && o.x === 24 && o.y === 25);
        if (site) events.roadOpened ||= tick;
        if (site?.progress > 0) events.roadBuilt ||= tick;
        if (data.some((o) => o.type === 'road' && o.x === 24 && o.y === 25)) {
            assert.ok(events.labCompleted < events.roadOpened && events.roadBuilt);
            assert.equal(sites.filter((o) => o.structureType === 'lab').length, 2);
            console.log(JSON.stringify({ ...events, roadComplete: tick }));
            return;
        }
    }
    assert.fail('Released slot did not yield a completed road: ' + JSON.stringify(events));
};

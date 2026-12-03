const assert = require('node:assert/strict');

module.exports = async function upkeep(server, bot, room) {
    const { db, env } = server.common.storage,
        world = server.world,
        C = server.common.configManager.config.common.constants;
    const add = (type, x, y, props) => world.addRoomObject(room, type, x, y, props);
    await db['rooms.objects'].update(
        { room, type: 'controller' },
        { $set: { level: 2, downgradeTime: 10000 } }
    );
    await add('rampart', 25, 25, {
        user: bot.id,
        hits: 49801,
        hitsMax: 300000,
        nextDecayTime: 250,
        isPublic: false
    });
    await add('constructionSite', 26, 26, {
        user: bot.id,
        structureType: 'road',
        progress: 0,
        progressTotal: 300
    });
    await add('container', 24, 24, {
        store: { energy: 1800 },
        storeCapacity: 2000,
        hits: 250000,
        hitsMax: 250000,
        nextDecayTime: 2000
    });
    const memories = {};
    for (const [name, role, x, y, w, c, m, e] of [
        ['paver', 'worker', 25, 26, 3, 2, 2, 100],
        ['second', 'worker', 26, 25, 3, 2, 2, 100],
        ['third', 'worker', 26, 24, 3, 2, 2, 100],
        ['miner', 'miner', 23, 24, 3, 1, 2, 0],
        ['hauler', 'hauler', 24, 23, 0, 2, 2, 0]
    ]) {
        const body = [...Array(w).fill('work'), ...Array(c).fill('carry'), ...Array(m).fill('move')].map(
            (type) => ({ type, hits: 100 })
        );
        await add('creep', x, y, {
            name,
            user: bot.id,
            body,
            store: { energy: e },
            storeCapacity: c * 50,
            hits: 100 * body.length,
            hitsMax: 100 * body.length,
            ageTime: 1450,
            fatigue: 0
        });
        memories[name] = { colony: { role, home: room, working: true } };
    }
    const initial = await world.roomObjects(room);
    const site = initial.find((o) => o.type === 'constructionSite'),
        rampart = initial.find((o) => o.type === 'rampart');
    const rooms = {
        [room]: {
            healthySince: -50,
            layout: { cells: [{ type: 'road', x: 26, y: 26 }] },
            planning: { tick: 1 },
            workerRoads: {
                since: -400,
                started: true,
                heat: {},
                segment: [26 * 50 + 26],
                allowance: 300,
                site: site._id,
                builder: 'paver',
                window: { start: 1, road: 0, otherBuild: 0, upgrade: 0, delivered: 0, trips: {} }
            }
        }
    };
    await env.set(
        env.keys.MEMORY + bot.id,
        JSON.stringify({
            creeps: memories,
            colony: {
                rooms,
                intel: {},
                operations: {},
                boosts: {},
                strategy: {
                    active: 'develop',
                    custom: {},
                    rooms: {},
                    overrides: { workers: 3, scout: false, industry: false, trade: false }
                }
            }
        })
    );
    await server.start();
    let nearFullRepairs = 0,
        roadWork = 0,
        peakBuilders = 0;
    for (let tick = 1; tick <= 160; tick++) {
        await server.tick();
        assert.deepEqual(
            (await bot.newNotifications).filter((n) => /Error:|timed out/.test(n.message)),
            []
        );
        const events = JSON.parse((await env.hget(env.keys.ROOM_EVENT_LOG, room)) || '[]');
        const builds = events.filter((e) => e.event === C.EVENT_BUILD && e.data.targetId === site._id);
        peakBuilders = Math.max(peakBuilders, new Set(builds.map((e) => e.objectId)).size);
        roadWork += builds.reduce((n, e) => n + e.data.amount, 0);
        nearFullRepairs += events.filter(
            (e) => e.event === C.EVENT_REPAIR && e.data.targetId === rampart._id
        ).length;
        const objects = await world.roomObjects(room);
        if (objects.some((o) => o.type === 'road' && o.x === 26 && o.y === 26)) {
            assert.equal(roadWork, 300);
            if (!process.argv[3]) {
                assert.equal(nearFullRepairs, 0, 'minor rampart decay should not trigger upkeep');
                assert.equal(peakBuilders, 2, 'the second on-site worker should actually spend energy building');
            }
            console.log(JSON.stringify({ complete: tick, roadWork, nearFullRepairs, peakBuilders }));
            return;
        }
    }
    assert.fail('Approved road did not complete');
};

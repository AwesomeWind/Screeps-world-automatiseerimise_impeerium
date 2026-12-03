const assert = require('node:assert/strict');
module.exports = async function verify(server, bot, room, alert) {
    const { db, env } = server.common.storage;
    const world = server.world,
        obj = db['rooms.objects'];
    const add = (type, x, y, props) => world.addRoomObject(room, type, x, y, props);
    const ctrl = (level) =>
        obj.update({ room, type: 'controller' }, { $set: { level, downgradeTime: 30000 } });
    await ctrl(2);
    const cells = [
        { type: 'rampart', x: 25, y: 25 },
        { type: 'rampart', x: 27, y: 25 },
        { type: 'tower', x: 27, y: 25 },
        { type: 'extension', x: 28, y: 25 }
    ];
    for (let i = 0; i < 5; i++)
        await add('extension', 20 + i, 28, {
            user: bot.id,
            hits: 1000,
            hitsMax: 1000,
            store: { energy: 50 },
            storeCapacityResource: { energy: 50 }
        });
    await add('container', 24, 24, {
        store: { energy: 2000 },
        storeCapacity: 2000,
        hits: 250000,
        hitsMax: 250000,
        nextDecayTime: 2000
    });
    const memories = {};
    for (const [name, x, y, parts] of [
        ['worker', 26, 25, ['work', 'work', 'work', 'carry', 'carry', 'carry', 'move', 'move', 'move']],
        ['miner', 23, 24, ['work', 'work', 'work', 'work', 'work', 'carry', 'move']],
        ['hauler', 24, 25, ['carry', 'carry', 'carry', 'carry', 'move', 'move', 'move', 'move']]
    ]) {
        const cap = 50 * parts.filter((p) => p === 'carry').length;
        await add('creep', x, y, {
            user: bot.id,
            name,
            body: parts.map((type) => ({ type, hits: 100 })),
            store: { energy: name === 'worker' ? cap : 0 },
            storeCapacity: cap,
            ageTime: 1500,
            hits: 100 * parts.length,
            hitsMax: 100 * parts.length,
            fatigue: 0
        });
        memories[name] = { colony: { role: name, home: room, working: true } };
    }
    await env.set(
        env.keys.MEMORY + bot.id,
        JSON.stringify({
            creeps: memories,
            colony: {
                strategy: {
                    active: 'develop',
                    custom: {},
                    rooms: {},
                    overrides: { workers: 1, scout: false, trade: false, industry: false }
                },
                rooms: { [room]: { layout: { cells } } },
                intel: {},
                boosts: {},
                operations: {}
            }
        })
    );
    await server.start();
    const ev = {};
    const expected = alert ? 'tower' : 'extension';
    for (let t = 1; t <= 1400; t++) {
        await server.tick();
        assert.deepEqual(
            (await bot.newNotifications).filter((n) => /Error:|timed out/.test(n.message)),
            []
        );
        const data = await world.roomObjects(room);
        const sites = data.filter((o) => o.type === 'constructionSite');
        if (t === 1) {
            assert.equal(sites.length, 0, 'RCL2 without a paved trunk must hold both defense pads');
            for (const x of [32, 33])
                await add('constructionSite', x, 29, {
                    user: bot.id,
                    structureType: 'road',
                    progress: 0,
                    progressTotal: 300
                });
            await ctrl(3);
            if (alert)
                await add('creep', 4, 4, {
                    name: 'observer',
                    user: '2',
                    body: [{ type: 'move', hits: 100 }],
                    store: {},
                    storeCapacity: 0,
                    ageTime: 1490,
                    hits: 100,
                    hitsMax: 100,
                    fatigue: 0
                });
        }
        if (!ev.placed) {
            const opened = sites.filter((s) => s.structureType !== 'road');
            if (opened.length) {
                assert.equal(
                    sites.filter((s) => s.structureType === 'road').length,
                    2,
                    'two legacy roads must still occupy slots'
                );
                assert.equal(opened[0].structureType, expected);
                ev.placed = t;
            }
        }
        assert.ok(
            !sites.some((s) => s.structureType === 'rampart' && s.x === 27) ||
                data.some((o) => o.type === 'tower' && o.x === 27)
        );
        const site = sites.find((s) => s.structureType === expected && s.x === (alert ? 27 : 28));
        if (site?.progress > 0) ev.built ||= t;
        if (data.some((o) => o.type === expected && o.x === (alert ? 27 : 28) && o.y === 25)) {
            assert.ok(ev.placed && ev.built);
            console.log(JSON.stringify({ alert, expected, ...ev, complete: t }));
            return;
        }
    }
    assert.fail('Project incomplete: ' + JSON.stringify(ev));
};

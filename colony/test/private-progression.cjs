const assert = require('node:assert/strict');

// Identical initial conditions for either supplied bundle. Use real settlement after seeding the checkpoint.
module.exports = async function progress(server, bot, room, mode) {
    const { world } = server,
        { db, env } = server.common.storage,
        C = server.common.configManager.config.common.constants;
    const delayedReagent = mode === 'feed-gap' || mode === 'feed-gap-long';
    const industrial = ['industry', 'chain'].includes(mode) || delayedReagent,
        saving = mode === 'reserve';
    const gcl = mode === 'gcl';
    const level = industrial || gcl ? 8 : saving ? 5 : Number(mode);
    assert.ok(Number.isInteger(level) && level >= 1 && level <= 8);
    const distanceToLevel = level === 1 ? 200 : 1800;
    const startProgress =
        industrial || saving || gcl ? 0 : Math.max(0, C.CONTROLLER_LEVELS[level] - distanceToLevel);
    await db['rooms.objects'].update(
        { room, type: 'controller' },
        { $set: { level, progress: startProgress, downgradeTime: C.CONTROLLER_DOWNGRADE[level] } }
    );
    const add = (type, x, y, fields) => world.addRoomObject(room, type, x, y, fields);
    const own = { user: bot.id, hits: 5000, hitsMax: 5000 };
    if (level >= 4)
        await add('storage', 26, 25, {
            ...own,
            store: {
                energy: saving ? 8000 : industrial ? 110000 : 40000,
                O: 4000,
                H: 4000,
                U: delayedReagent ? 0 : 2000
            },
            storeCapacity: 1000000
        });
    if (level >= 6) await add('terminal', 27, 25, { ...own, store: { energy: 5000 }, storeCapacity: 300000 });
    if (level >= 3)
        await add('tower', 24, 26, {
            ...own,
            store: { energy: 1000 },
            storeCapacityResource: { energy: 1000 }
        });
    const cap = level >= 7 ? (level === 8 ? 200 : 100) : 50;
    if (level >= 2)
        for (let i = 0; i < 5; i++)
            await add('extension', 23 + i, 28, {
                ...own,
                store: { energy: cap },
                storeCapacityResource: { energy: cap }
            });
    await add('container', 23, 24, {
        store: { energy: 1600 },
        storeCapacity: 2000,
        hits: 250000,
        hitsMax: 250000,
        nextDecayTime: 1500
    });
    if (saving)
        await add('constructionSite', 30, 27, {
            user: bot.id,
            structureType: 'container',
            progress: 0,
            progressTotal: 5000
        });
    if (industrial) {
        await add('factory', 26, 22, { ...own, store: {}, storeCapacity: C.FACTORY_CAPACITY });
        for (const [x, y] of [
            [31, 20],
            [32, 20],
            [31, 21],
            [32, 21],
            [30, 20],
            [30, 21]
        ])
            await add('lab', x, y, {
                ...own,
                store: { energy: 300 },
                storeCapacity: C.LAB_ENERGY_CAPACITY + C.LAB_MINERAL_CAPACITY,
                storeCapacityResource: { energy: C.LAB_ENERGY_CAPACITY }
            });
    }
    const memories = {};
    const members = [
        ['miner', 'miner', 22, 23, 5, 2, 2],
        ['hauler-a', 'hauler', 23, 25, 0, 4, 4],
        ['hauler-b', 'hauler', 24, 25, 0, 4, 4],
        ['worker-a', 'worker', 19, 19, 3, 2, 2],
        ['worker-b', 'worker', 26, 24, 3, 2, 2],
        ['worker-c', 'worker', 26, 26, 3, 2, 2]
    ];
    for (const [name, role, x, y, w, c, m] of members) {
        const body = [...Array(w).fill('work'), ...Array(c).fill('carry'), ...Array(m).fill('move')].map(
            (type) => ({ type, hits: 100 })
        );
        await add('creep', x, y, {
            user: bot.id,
            name,
            body,
            store: { energy: w && role === 'worker' ? c * 50 : 0 },
            storeCapacity: 50 * c,
            hits: body.length * 100,
            hitsMax: body.length * 100,
            ageTime: 1500,
            fatigue: 0
        });
        memories[name] = { colony: { role, home: room, working: role === 'worker' } };
    }
    const product = mode === 'chain' || delayedReagent ? 'UHO2' : 'OH';
    await env.set(
        env.keys.MEMORY + bot.id,
        JSON.stringify({
            creeps: memories,
            colony: {
                rooms: {},
                intel: {},
                operations: {},
                boosts: {},
                strategy: {
                    active: 'develop',
                    rooms: {},
                    custom: {},
                    overrides: {
                        workers: 3,
                        scout: false,
                        trade: false,
                        industry: industrial,
                        buildSites: 0,
                        reaction: product,
                        commodity: 'battery',
                        stockTarget: 5000
                    }
                }
            }
        })
    );
    const startingGcl = (await db.users.findOne({ _id: bot.id })).gcl || 0;
    await server.start();
    const r = {
        mode,
        level,
        startProgress,
        ticks: 0,
        firstReserve: null,
        reserveTicks: 0,
        build: 0,
        upgrade: 0,
        harvest: 0,
        missingHauler: 0,
        missingMiner: 0,
        labProduct: 0,
        commodity: 0
    };
    const horizon = mode === 'feed-gap-long' ? 3600 : saving || industrial || gcl ? 1200 : 2600;
    for (let t = 1; t <= horizon; t++) {
        if (delayedReagent && t === 601) {
            const warehouse = await db['rooms.objects'].findOne({ room, type: 'storage' });
            await db['rooms.objects'].update(
                { _id: warehouse._id },
                { $set: { store: { ...warehouse.store, U: 2000 } } }
            );
            r.supplied = (await db['rooms.objects'].findOne({ _id: warehouse._id })).store.U;
            assert.equal(r.supplied, 2000, 'the private store must actually receive U before the tick');
        }
        await server.tick();
        const [objects, log] = await Promise.all([
            world.roomObjects(room),
            env.hget(env.keys.ROOM_EVENT_LOG, room)
        ]);
        const ctrl = objects.find((o) => o.type === 'controller');
        if (delayedReagent) {
            const quantity = objects.reduce((n, o) => n + (o.store?.[product] || 0), 0);
            if (t === 600) r.beforeDelivery = quantity;
            if (quantity > 0) r.firstProduct ??= t;
            if (mode === 'feed-gap-long' && (t === 601 || t % 300 === 0)) {
                const rm = JSON.parse(await bot.memory).colony.rooms[room];
                (r.productionSamples ||= []).push({
                    t, target: rm.summary.industry?.labProduct, state: rm.summary.industry?.labState,
                    batch: rm.labBatch, labs: objects.filter(o => o.type === 'lab').map(l => l.store),
                    stock: objects.find(o => o.type === 'storage')?.store,
                    carried: objects.filter(o => o.type === 'creep').map(o => [o.name,o.store]),
                    product: quantity
                });
            }
        }
        assert.equal(ctrl.user, bot.id);
        assert.ok(ctrl.level >= level);
        const units = objects.filter((o) => o.type === 'creep' && !o.spawning);
        if (!units.some((c) => c.name.startsWith('miner'))) r.missingMiner++;
        if (!units.some((c) => c.name.startsWith('hauler'))) r.missingHauler++;
        r.stock = objects
            .filter((o) => ['storage', 'terminal'].includes(o.type))
            .reduce((n, s) => n + (s.store?.energy || 0), 0);
        if (r.stock >= 12000) {
            r.firstReserve ??= t;
            r.reserveTicks++;
        }
        for (const e of JSON.parse(log || '[]')) {
            if (e.event === C.EVENT_BUILD) r.build += e.data.amount;
            if (e.event === C.EVENT_UPGRADE_CONTROLLER) r.upgrade += e.data.amount;
            if (e.event === C.EVENT_HARVEST) r.harvest += e.data.amount;
        }
        if (t % 100 === 0 || t === 1 || ctrl.level > level)
            assert.deepEqual(
                (await bot.newNotifications).filter((n) => /Error:|timed out/.test(n.message)),
                []
            );
        if (t === horizon || (!saving && !industrial && ctrl.level > level)) {
            r.ticks = t;
            r.endLevel = ctrl.level;
            r.gclGain = ((await db.users.findOne({ _id: bot.id })).gcl || 0) - startingGcl;
            // No starting products, exports or consumers; count output even while in transit.
            for (const o of objects) {
                r.labProduct += o.store?.[product] || 0;
                r.commodity += o.store?.battery || 0;
            }
            const summary = JSON.parse(await bot.memory).colony;
            r.goal = summary.rooms[room].summary.objective?.goal;
            r.p95 = summary.cpuHistory.summary.p95;
            console.log(JSON.stringify(r));
            return;
        }
    }
};

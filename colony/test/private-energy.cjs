const assert = require('node:assert/strict');

module.exports = async function energyTrial(server, bot, room, mature) {
    const { world } = server;
    const { db, env } = server.common.storage;
    const objects = db['rooms.objects'];
    const add = (type, x, y, fields) => world.addRoomObject(room, type, x, y, fields);
    const owner = { user: bot.id, hits: 1000, hitsMax: 1000 };
    await objects.update(
        { room, type: 'source' },
        { $set: { x: 6, y: 9, energy: 3000, energyCapacity: 3000 } }
    );
    await objects.update(
        { room, type: 'controller' },
        { $set: { level: mature ? 6 : 2, downgradeTime: 30000 } }
    );
    const bin = { hits: 250000, hitsMax: 250000, nextDecayTime: 1000, storeCapacity: 2000 };
    await add('container', 7, 9, { ...bin, store: { energy: 1900 } });
    if (mature) await add('storage', 26, 25, { ...owner, storeCapacity: 1000000, store: { energy: 1500 } });
    else await add('container', 26, 25, { ...bin, store: {} });
    for (let i = 0; i < 4; i++)
        await add('extension', 23 + i, 28, {
            ...owner,
            store: { energy: 50 },
            storeCapacityResource: { energy: 50 }
        });
    await add('constructionSite', 30, 24, {
        user: bot.id,
        structureType: 'container',
        progress: 0,
        progressTotal: 5000
    });
    const memories = {};
    for (const [name, role, x, y, work, carry, move, life] of [
        ['extract', 'miner', 7, 9, mature ? 5 : 2, mature ? 2 : 1, 2, mature ? 1300 : 450],
        ['lift', 'hauler', 8, 10, 0, mature ? 5 : 2, mature ? 5 : 2, 1300],
        ['build', 'worker', 29, 24, 2, 2, 2, 1300]
    ]) {
        const body = [
            ...Array(work).fill('work'),
            ...Array(carry).fill('carry'),
            ...Array(move).fill('move')
        ].map((type) => ({ type, hits: 100 }));
        await add('creep', x, y, {
            user: bot.id,
            name,
            body,
            store: {},
            storeCapacity: carry * 50,
            hits: body.length * 100,
            hitsMax: body.length * 100,
            fatigue: 0,
            ageTime: life
        });
        memories[name] = { colony: { role, home: room } };
    }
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
                    custom: {},
                    rooms: {},
                    overrides: { workers: 1, buildSites: 0, industry: false, trade: false, scout: false }
                }
            }
        })
    );
    await server.start();
    const C = server.common.configManager.config.common.constants;
    let summary,
        cpu,
        stock = 0;
    const periods = [];
    let cycle, priorEnergy;
    const refills = [];
    for (let t = 1; t <= 901; t++) {
        await server.tick();
        assert.deepEqual(
            (await bot.newNotifications).filter((n) => /Error:|timed out/.test(n.message)),
            []
        );
        const data = await world.roomObjects(room);
        const src = data.find((o) => o.type === 'source'),
            field = data.find((o) => o.type === 'container' && o.x === 7);
        const store = data.find((o) => o.type === 'storage');
        const byId = new Map(data.map((o) => [String(o._id), o]));
        const events = JSON.parse((await env.hget(env.keys.ROOM_EVENT_LOG, room)) || '[]');
        if ((t - 1) % 300 === 0) {
            cycle = { harvest: 0, delivered: 0, build: 0, full: 0 };
            periods.push(cycle);
        }
        for (const e of events) {
            if (e.event === C.EVENT_HARVEST && e.data.targetId === String(src._id))
                cycle.harvest += e.data.amount;
            if (e.event === C.EVENT_BUILD) cycle.build += e.data.amount;
            const from = byId.get(e.objectId),
                to = byId.get(e.data.targetId);
            if (
                e.event === C.EVENT_TRANSFER &&
                e.data.resourceType === 'energy' &&
                from?.type === 'creep' &&
                (from.name === 'lift' || from.name.startsWith('hauler-')) &&
                to &&
                to !== field
            )
                cycle.delivered += e.data.amount;
        }
        if ((field.store.energy || 0) >= 2000) cycle.full++;
        if (src.energy > priorEnergy) refills.push({ tick: t, before: priorEnergy, after: src.energy });
        priorEnergy = src.energy;
        stock = store?.store.energy || 0;
        if (t % 300 === 0) {
            cycle.stock = stock;
            cycle.bin = field.store.energy || 0;
        }
        if (t === 901) {
            const state = JSON.parse(await bot.memory).colony;
            summary = state.rooms[room].summary;
            const history = state.cpuHistory.summary;
            cpu = { mean: history.mean, p95: history.p95, samples: history.samples };
        }
    }
    console.log(
        JSON.stringify({
            mature,
            periods: periods.slice(0, 3),
            refills,
            cpu,
            fields: summary.energyFlow?.fields,
            telemetry: summary.energyFlow?.lastWindow
        })
    );
};

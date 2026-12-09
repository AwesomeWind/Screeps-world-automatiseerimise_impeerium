const assert = require('node:assert/strict');
const { TerrainMatrix } = require('screeps-server-mockup');

async function prepareRemote(server, bot, home) {
    const world = server.world,
        db = server.common.storage.db,
        target = 'W1N2';
    const terrain = new TerrainMatrix();
    for (let i = 0; i < 50; i++) {
        terrain.set(i, 0, 'wall');
        terrain.set(i, 49, 'wall');
        terrain.set(0, i, 'wall');
        terrain.set(49, i, 'wall');
    }
    terrain.set(25, 49, 'plain');
    await world.addRoom(target);
    await world.setTerrain(target, terrain);
    await world.addRoomObject(target, 'controller', 27, 41, { level: 0 });
    await world.addRoomObject(target, 'source', 26, 44, {
        energy: 1500,
        energyCapacity: 1500,
        ticksToRegeneration: 300
    });
    await db['rooms.objects'].update(
        { room: home, type: 'controller' },
        { $set: { level: 6, downgradeTime: 100000 } }
    );
    await world.addRoomObject(home, 'storage', 26, 25, {
        user: bot.id,
        storeCapacity: 1000000,
        store: { energy: 55000 },
        hits: 10000,
        hitsMax: 10000
    });
    await server.start();
}

module.exports = async function verifyRemote(server, bot, home, verifyAccounting = false) {
    const world = server.world,
        target = 'W1N2';
    await prepareRemote(server, bot, home);
    const evidence = {};
    const { env } = server.common.storage;
    const constants = server.common.configManager.config.common.constants;
    const awayCargo = new Map();
    const bodies = new Set();
    const physical = { warehouse: 0, localUse: 0, spawnEnergy: 0 };
    const closed = { ...physical, cpu: 0, creepTicks: 0 };
    let closedAt;
    let prior = {},
        returner;
    const threatAt = verifyAccounting ? 1800 : 0;
    for (let tick = 1; tick <= threatAt + 1400; tick++) {
        await server.tick();
        assert.deepEqual(
            (await bot.newNotifications).map((n) => n.message),
            []
        );
        const memory = JSON.parse(await bot.memory);
        if (tick === 1) await bot.console('Colony.set("remoteLimit",1)');
        const here = await world.roomObjects(home),
            there = await world.roomObjects(target);
        const units = [...here, ...there].filter(
            (o) => o.type === 'creep' && o.user === bot.id && !o.spawning
        );
        if (verifyAccounting) {
            const flow = memory.colony.rooms[home].energyFlow;
            const last = flow.lastWindow;
            if (last && last.end !== closedAt) {
                closedAt = last.end;
                for (const k of Object.keys(closed)) closed[k] += last.external?.[target]?.[k] || 0;
            }
            const totals = Object.fromEntries(Object.entries(closed).map(([key, n]) =>
                [key, n + (flow.window.external?.[target]?.[key] || 0)]
            ));
            for (const key of Object.keys(physical)) assert.equal(totals[key], physical[key], key + ' at ' + tick);
            if (totals.warehouse) {
                evidence.firstWarehouse ||= tick;
                evidence.accounting = totals;
            }
            const objects = [...here, ...there];
            for (const o of objects) {
                if (bodies.has(o._id) || o.type !== 'creep' || o.user !== bot.id) continue;
                if (!['courier', 'prospector', 'reserver'].some((role) => o.name.startsWith(role + '-')))
                    continue;
                bodies.add(o._id);
                physical.spawnEnergy += o.body.reduce((n, b) => n + constants.BODYPART_COST[b.type], 0);
            }
            const [log] = await env.hmget(env.keys.ROOM_EVENT_LOG, [home]);
            const warehouses = new Set(here.filter((o) => ['storage', 'terminal'].includes(o.type)).map((o) => o._id));
            for (const e of JSON.parse(log || '[]')) {
                if (e.event !== constants.EVENT_TRANSFER || e.data.resourceType !== 'energy') continue;
                const carried = awayCargo.get(e.objectId) || 0;
                const quantity = Math.min(carried, e.data.amount);
                if (!quantity) continue;
                physical[warehouses.has(e.data.targetId) ? 'warehouse' : 'localUse'] += quantity;
                awayCargo.set(e.objectId, carried - quantity);
            }
            for (const c of units) {
                if (c.room !== target || !c.name.startsWith('courier-')) continue;
                const energy = c.store?.energy || 0;
                if (energy > (prior[c.name]?.energy || 0)) awayCargo.set(c._id, energy);
            }
        }
        const remote = Object.values(memory.colony.operations).find((o) => o.kind === 'remote');
        if (memory.colony.intel[target]?.seen) evidence.scouted ||= tick;
        if (remote?.status === 'active') evidence.activated ||= tick;
        if (there.some((o) => o.type === 'source' && o.energy < 1500)) evidence.harvest ||= tick;
        for (const c of units.filter((c) => c.name.startsWith('courier-'))) {
            if (c.room === target && c.store?.energy > 0) evidence.collected ||= tick;
            if (
                c.room === home &&
                prior[c.name]?.energy > 0 &&
                !c.store?.energy &&
                memory.creeps[c.name]?.colony.task?.method === 'transfer' &&
                memory.creeps[c.name].colony.task.tick === tick
            )
                evidence.delivered ||= tick;
        }
        if (tick >= threatAt && evidence.delivered && (!verifyAccounting || evidence.accounting) && !evidence.threat) {
            returner = units.find((c) => c.room === target && c.name.startsWith('prospector-'))?.name;
            if (returner) {
                await world.addRoomObject(target, 'creep', 20, 40, {
                    name: 'intruder',
                    user: '2',
                    body: [{ type: 'move', hits: 100 }],
                    ageTime: tick + 80,
                    hits: 100,
                    hitsMax: 100,
                    store: {},
                    storeCapacity: 0,
                    fatigue: 0
                });
                evidence.threat = tick;
            }
        }
        if (evidence.threat && remote?.reason === 'route_threat') evidence.paused ||= tick;
        if (evidence.paused && here.some((c) => c.name === returner)) evidence.evacuated ||= tick;
        if (evidence.evacuated && remote?.status === 'active' && there.some((c) => c.name === returner)) {
            evidence.resumed = tick;
            if (verifyAccounting) {
                assert.ok(evidence.accounting.warehouse > 0);
                assert.ok(evidence.accounting.spawnEnergy > 0);
                assert.ok(evidence.accounting.cpu > 0 && evidence.accounting.creepTicks > 0);
            }
            console.log(JSON.stringify({ ticks: tick, evidence }, null, 2));
            return;
        }
        prior = Object.fromEntries(units.map((c) => [c.name, { energy: c.store?.energy || 0 }]));
        if (tick % 200 === 0)
            console.log(JSON.stringify({ tick, evidence, summary: memory.colony.rooms[home].summary }));
    }
    assert.fail('Remote acceptance incomplete: ' + JSON.stringify(evidence));
};
module.exports.prepareRemote = prepareRemote;

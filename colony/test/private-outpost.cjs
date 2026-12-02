const assert = require('node:assert/strict');
const { TerrainMatrix } = require('screeps-server-mockup');

module.exports = async function outpost(server, bot, home) {
    const world = server.world,
        db = server.common.storage.db,
        front = 'W1N2',
        id = [home, 'colony', front].join('/');
    await db['rooms.objects'].update(
        { room: home, type: 'controller' },
        { $set: { level: 6, downgradeTime: 120000 } }
    );
    await world.addRoomObject(home, 'storage', 26, 25, {
        user: bot.id,
        store: { energy: 2500 },
        storeCapacity: 1000000,
        hits: 10000,
        hitsMax: 10000
    });
    // The room is already owned. There are no workers, no local spawn and no free GCL slot.
    const terrain = new TerrainMatrix();
    for (let i = 0; i < 50; i++) {
        terrain.set(i, 0, 'wall');
        terrain.set(i, 49, 'wall');
        terrain.set(0, i, 'wall');
        terrain.set(49, i, 'wall');
    }
    terrain.set(25, 49, 'plain');
    await world.addRoom(front);
    await world.setTerrain(front, terrain);
    await world.addRoomObject(front, 'controller', 25, 43, {
        user: bot.id,
        level: 1,
        progress: 0,
        downgradeTime: 240
    });
    await world.addRoomObject(front, 'source', 25, 45, {
        energy: 3000,
        energyCapacity: 3000,
        ticksToRegeneration: 300
    });
    const body = ['work', 'carry', 'move'];
    const memories = {};
    for (const [name, parts, x, y] of [
        ['worker', body, 23, 24],
        ['miner', body, 23, 22],
        ['haul', ['carry', 'move'], 26, 24]
    ]) {
        await world.addRoomObject(home, 'creep', x, y, {
            user: bot.id,
            name,
            body: parts.map((type) => ({ type, hits: 100 })),
            store: { energy: 0 },
            storeCapacity: 50,
            hits: parts.length * 100,
            hitsMax: parts.length * 100,
            ageTime: 1400,
            fatigue: 0
        });
        memories[name] = { role: name === 'haul' ? 'hauler' : name };
    }
    const state = {
        strategy: {
            active: 'develop',
            custom: {},
            overrides: { workers: 1 },
            rooms: { [home]: { colonyTarget: front, colonyLimit: 1, scout: false } }
        },
        intel: {},
        boosts: {},
        rooms: {},
        operations: {
            [id]: { id, home, kind: 'colony', target: front, status: 'paused', reason: 'below_reserve' }
        }
    };
    const { env } = server.common.storage;
    await env.set(env.keys.MEMORY + bot.id, JSON.stringify({ creeps: memories, colony: state }));
    await server.start();
    const ev = {};
    let beforeLoss;
    for (let tick = 1; tick <= 1500; tick++) {
        await server.tick();
        const errors = (await bot.newNotifications).filter((n) => /Error:|timed out/.test(n.message));
        assert.deepEqual(errors, []);
        const m = JSON.parse(await bot.memory),
            a = m.colony.rooms[home].summary,
            b = m.colony.rooms[front].summary;
        assert.ok(a.energy < 12000 && !a.canInvest);
        const objects = await world.roomObjects(front),
            ctrl = objects.find((o) => o.type === 'controller');
        assert.equal(ctrl.user, bot.id, 'frontier ownership lost');
        const pioneers = objects.filter((o) => o.type === 'creep' && o.name.startsWith('pioneer-'));
        if (m.colony.operations[id].status === 'active') ev.support ||= tick;
        if (b.bootstrap?.enRoute > 0) ev.enRoute ||= tick;
        if (b.bootstrap?.workersPresent > 0 && pioneers.length) ev.arrived ||= tick;
        if (pioneers.some((c) => c.store?.energy > 0)) ev.harvest ||= tick;
        if (ctrl.downgradeTime > 240) ev.downgradeExtended ||= tick;
        const site = objects.find((o) => o.type === 'constructionSite' && o.structureType === 'spawn');
        if (site?.progress > 0) {
            ev.built ||= tick;
            if (!beforeLoss && pioneers.length) {
                beforeLoss = pioneers[0].name;
                await bot.console('Game.creeps[' + JSON.stringify(beforeLoss) + '].suicide()');
            }
        }
        if (
            tick > 240 &&
            beforeLoss &&
            pioneers.some((c) => c.name !== beforeLoss && c.store?.energy > 0) &&
            !pioneers.some((c) => c.name === beforeLoss)
        ) {
            ev.replacementWorked = tick;
            assert.ok(ev.enRoute && ev.arrived && ev.downgradeExtended && ev.built && tick > 240);
            console.log(
                JSON.stringify({
                    evidence: ev,
                    remaining: ctrl.downgradeTime - tick,
                    siteProgress: site?.progress,
                    homeStock: a.energy
                })
            );
            return;
        }
    }
    assert.fail('Outpost did not recover: ' + JSON.stringify(ev));
};

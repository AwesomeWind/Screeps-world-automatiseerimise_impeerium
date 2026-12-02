const assert = require('node:assert/strict');
const { TerrainMatrix } = require('screeps-server-mockup');

module.exports = async function outpost(server, bot, home, measureConstruction = false) {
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
        store: { energy: measureConstruction ? 100000 : 2500 },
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
        downgradeTime: measureConstruction ? 20000 : 240
    });
    await world.addRoomObject(front, 'source', 25, 45, {
        energy: 3000,
        energyCapacity: 3000,
        ticksToRegeneration: 300
    });
    const body = ['work', 'carry', 'move'];
    const memories = {};
    if (measureConstruction) {
        for (let i = 0; i < 32; i++) {
            await world.addRoomObject(home, 'extension', 16 + (i % 16), 28 + Math.floor(i / 16), {
                user: bot.id,
                hits: 1000,
                hitsMax: 1000,
                store: { energy: 50 },
                storeCapacityResource: { energy: 50 }
            });
        }
        await world.addRoomObject(front, 'constructionSite', 32, 30, {
            user: bot.id,
            name: 'Frontier',
            structureType: 'spawn',
            progress: 0,
            progressTotal: 15000
        });
    }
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
            ageTime: measureConstruction && name === 'haul' ? 108 : 1400,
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
    if (measureConstruction) return measureFirstSpawn(server, bot, home, front);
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

async function measureFirstSpawn(server, bot, home, front) {
    const seen = new Set();
    const result = {
        firstArrival: null,
        firstBuild: null,
        firstHaulerReplacement: null,
        haulGap: 0,
        minerGap: 0,
        workerGap: 0,
        bodies: {}
    };
    for (let tick = 1; tick <= 8000; tick++) {
        await server.tick();
        const [base, frontier, notices] = await Promise.all([
            server.world.roomObjects(home),
            server.world.roomObjects(front),
            bot.newNotifications
        ]);
        assert.deepEqual(
            notices.filter((n) => /Error:|timed out/.test(n.message)),
            []
        );
        assert.equal(frontier.find((o) => o.type === 'controller').user, bot.id);
        const pioneers = frontier.filter((o) => o.type === 'creep' && o.name.startsWith('pioneer-'));
        if (pioneers.length) result.firstArrival ||= tick;
        for (const unit of pioneers) {
            if (seen.has(unit.name)) continue;
            seen.add(unit.name);
            const size = unit.body.length;
            result.bodies[size] = (result.bodies[size] || 0) + 1;
        }
        const haulers = base.filter(
            (o) => o.type === 'creep' && !o.spawning && (o.name === 'haul' || o.name.startsWith('hauler-'))
        );
        if (!haulers.length) result.haulGap++;
        if (haulers.some((o) => o.name !== 'haul')) result.firstHaulerReplacement ||= tick;
        for (const role of ['miner', 'worker']) {
            const staffed = base.some(
                (o) => o.type === 'creep' && !o.spawning && (o.name === role || o.name.startsWith(role + '-'))
            );
            if (!staffed) result[role + 'Gap']++;
        }
        const site = frontier.find((o) => o.type === 'constructionSite' && o.structureType === 'spawn');
        if (site?.progress > 0) result.firstBuild ||= tick;
        if (frontier.some((o) => o.type === 'spawn' && o.user === bot.id)) {
            assert.ok(result.firstArrival && result.firstBuild && result.firstHaulerReplacement);
            console.log(JSON.stringify({ completed: tick, ...result }));
            return;
        }
        if (tick % 1000 === 0) console.log(JSON.stringify({ tick, progress: site?.progress, ...result }));
    }
    assert.fail('First spawn unfinished after 8000 ticks: ' + JSON.stringify(result));
}

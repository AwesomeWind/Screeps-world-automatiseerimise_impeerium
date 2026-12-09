const assert = require('node:assert/strict');
const { TerrainMatrix } = require('screeps-server-mockup');

module.exports = async function campaign(server, bot, home) {
    const world = server.world,
        db = server.common.storage.db,
        objects = db['rooms.objects'];
    const frontier = 'W1N2',
        enemyRoom = 'W1N0';
    const owner = { user: bot.id, hits: 5000, hitsMax: 5000 };
    await db.users.update({ _id: bot.id }, { $set: { gcl: 10000000 } });
    await objects.update({ room: home, type: 'controller' }, { $set: { level: 6, downgradeTime: 120000 } });
    await world.addRoomObject(home, 'storage', 26, 25, {
        ...owner,
        store: { energy: 100000 },
        storeCapacity: 1000000
    });
    for (let i = 0; i < 10; i++)
        await world.addRoomObject(home, 'extension', 20 + i, 28, {
            ...owner,
            store: { energy: 50 },
            storeCapacityResource: { energy: 50 }
        });
    for (const [room, exitY] of [
        [frontier, 49],
        [enemyRoom, 0]
    ]) {
        const terrain = new TerrainMatrix();
        for (let i = 0; i < 50; i++) {
            terrain.set(0, i, 'wall');
            terrain.set(49, i, 'wall');
            terrain.set(i, 0, 'wall');
            terrain.set(i, 49, 'wall');
        }
        terrain.set(25, exitY, 'plain');
        await world.addRoom(room);
        await world.setTerrain(room, terrain);
        await world.addRoomObject(room, 'controller', 24, 24, { level: 0 });
        await world.addRoomObject(room, 'source', 22, 22, {
            energy: 1500,
            energyCapacity: 1500,
            ticksToRegeneration: 300
        });
    }
    const foe = await world.addBot({
        username: 'opponent',
        room: enemyRoom,
        x: 25,
        y: 12,
        active: 0,
        modules: { main: 'exports.loop=()=>{};' }
    });
    await objects.update(
        { room: enemyRoom, type: 'controller' },
        { $set: { safeMode: 0, downgradeTime: 150000 } }
    );
    await objects.update({ room: enemyRoom, type: 'spawn' }, { $set: { hits: 60 } });
    await server.start();
    const evidence = {};
    for (let tick = 1; tick <= 2500; tick++) {
        await server.tick();
        const notices = (await bot.newNotifications).map((e) => e.message);
        assert.deepEqual(
            notices.filter((n) => /Error:|ReferenceError|SyntaxError|timed out/.test(n)),
            []
        );
        const memory = JSON.parse(await bot.memory);
        assert.equal(memory.colony.rooms[home].summary.tick, tick);
        const data = await world.roomObjects(frontier);
        const ctrl = data.find((o) => o.type === 'controller');
        if (tick === 1) await bot.console('Colony.set("remoteLimit",1)');
        if (!evidence.reserved && ctrl.reservation?.user === bot.id) {
            evidence.reserved = tick;
            await bot.console('Colony.set("remoteLimit",2);Colony.set("colonyLimit",1)');
        }
        if (ctrl.user === bot.id) evidence.claimed ||= tick;
        const site = data.find((o) => o.type === 'constructionSite' && o.structureType === 'spawn');
        if (site && site.progress > 0 && !evidence.pioneerBuild) {
            evidence.pioneerBuild = tick;
            // Shorten the construction wait only after a real pioneer spent energy building the new spawn.
            await objects.update({ _id: site._id }, { $set: { progress: site.progressTotal - 5 } });
        }
        if (data.some((o) => o.type === 'spawn' && o.user === bot.id)) evidence.newSpawn ||= tick;
        const ops = Object.values(memory.colony.operations);
        if (
            !evidence.colonyComplete &&
            evidence.newSpawn &&
            ops.some((o) => o.target === frontier && o.kind === 'colony' && o.status === 'complete')
        ) {
            evidence.colonyComplete = tick;
            await bot.console('Colony.set("colonyLimit",0);Colony.set("raidLimit",1)');
        }
        const target = (await world.roomObjects(enemyRoom)).find(
            (o) => o.type === 'spawn' && o.user === foe.id
        );
        if (evidence.colonyComplete && target && target.hits < 60) evidence.damage ||= tick;
        if (evidence.colonyComplete && !target) evidence.destroyed ||= tick;
        if (
            evidence.destroyed &&
            ops.some((o) => o.target === enemyRoom && o.kind === 'raid' && o.status === 'complete')
        ) {
            evidence.raidComplete = tick;
            const cpu = memory.colony.cpuHistory.summary;
            assert.ok(cpu.samples >= 25 && Number.isFinite(cpu.p95));
            assert.equal(cpu.missingTicks, 0);
            assert.ok(Object.hasOwn(cpu.byRoom, home) && Object.hasOwn(cpu.byRoom, frontier));
            assert.equal(memory.colony.claimStatus.localOwned, 2);
            assert.equal(memory.colony.claimStatus.pending.length, 0);
            console.log(JSON.stringify({ ticks: tick, evidence, cpu }, null, 2));
            return;
        }
        if (tick % 250 === 0)
            console.log(JSON.stringify({ tick, evidence, summary: memory.colony.rooms[home].summary }));
    }
    assert.fail('Campaign did not finish: ' + JSON.stringify(evidence));
};

const assert = require('node:assert/strict');
const { addCreep, stockedHome } = require('./private-stocked-home.cjs');

module.exports = async function verifyMineralStation(server, bot, home) {
    const { world } = server;
    const { db, env } = server.common.storage;
    const creeps = await stockedHome(server, bot, home);
    await world.addRoomObject(home, 'mineral', 31, 33, { mineralType: 'O', mineralAmount: 12000, density: 3 });
    await world.addRoomObject(home, 'extractor', 31, 33, { user: bot.id, hits: 500, hitsMax: 500, cooldown: 0 });
    await world.addRoomObject(home, 'container', 31, 34, {
        store: {}, storeCapacity: 2000, hits: 230000, hitsMax: 250000, nextDecayTime: 1000
    });
    await addCreep(world, home, bot.id, 'legacy-driller', 32, 34,
        ['work', 'carry', 'move'], { store: { O: 30 }, ageTime: 500 });
    creeps['legacy-driller'] = { colony: { role: 'driller', home } };
    await env.set(env.keys.MEMORY + bot.id, JSON.stringify({
        creeps,
        colony: {
            strategy: { active: 'develop', custom: {}, overrides: {}, rooms: {
                [home]: { scout: false, trade: false, specialists: false,
                    workers: 1, buildSites: 3, rampartMaintenance: 'targeted' }
            } },
            rooms: { [home]: {
                layout: { cells: [
                    { type: 'spawn', x: 25, y: 25 }, { type: 'storage', x: 24, y: 25 },
                    { type: 'container', x: 31, y: 34 }, { type: 'extractor', x: 31, y: 33 }
                ] },
                healthySince: -100, surplusSince: -100
            } },
            intel: {}, operations: {}, boosts: {}
        }
    }));

    const evidence = {};
    const stock = (o) => o?.store?.O || 0;
    const onStand = (o) => o?.x === 31 && o.y === 34;
    let previous = { ore: 12000, bin: 0 }, fullSample, final;
    await server.start();
    for (let tick = 1; tick <= 800; tick++) {
        await server.tick();
        const objects = await world.roomObjects(home);
        const memory = JSON.parse(await bot.memory);
        const summary = memory.colony.rooms[home].summary;
        const bin = objects.find((o) => o.type === 'container' && onStand(o));
        const ore = objects.find((o) => o.type === 'mineral').mineralAmount;
        const cooling = objects.find((o) => o.type === 'extractor').cooldown;
        const miners = objects.filter((o) => o.type === 'creep' && o.name?.startsWith('mineralMiner-'));
        const carriers = objects.filter((o) => o.type === 'creep' && o.name?.startsWith('mineralHauler-'));
        const miner = miners.find((o) => !o.spawning && onStand(o));
        const storage = objects.find((o) => o.type === 'storage');
        if (miners.length) {
            assert.ok(miners.every((o) => o.body.every((p) => ['work', 'move'].includes(p.type))));
            evidence.minerSpawned ||= tick;
        }
        if (carriers.length) evidence.carrierSpawned ||= tick;
        if (miner) evidence.seated ||= tick;
        if (ore < previous.ore) {
            assert.ok(miner, 'the ore can only decrease with a zero-CARRY miner on the container');
            assert.equal(stock(miner), 0);
            if (!fullSample && stock(bin) > previous.bin) evidence.directIntake ||= tick;
            if (evidence.fullPause) evidence.resumed ||= tick;
        }
        for (const carrier of carriers) {
            const task = memory.creeps[carrier.name]?.colony?.task;
            const oldCargo = previous.carriers?.[carrier.name] || 0;
            if (stock(carrier) > oldCargo && task?.method === 'withdraw' && task.target === bin._id)
                evidence.withdrawn ||= tick;
            if (stock(carrier) < oldCargo && stock(storage) > (previous.storage || 0) &&
                task?.method === 'transfer' && task.target === storage._id) {
                evidence.delivered ||= tick;
                evidence.hauled = (evidence.hauled || 0) + oldCargo - stock(carrier);
                if (!fullSample || carrier.name === fullSample.carrier)
                    evidence.minedOInWarehouse ||= oldCargo - stock(carrier);
            }
        }
        if (objects.some((o) => o.type === 'rampart' && onStand(o) && o.user === bot.id && !o.isPublic && o.hits > 0))
            evidence.coverBuilt ||= tick;
        if (tick % 100 === 0) {
            const planning = summary.planning;
            final = {
                tick,
                coverPlanned: memory.colony.rooms[home].layout.cells.some((p) => p.type === 'rampart' && onStand(p)),
                planningTick: planning?.tick,
                construction: planning?.construction,
                objects: objects.filter((o) => o.type === 'constructionSite' || o.type === 'rampart')
                    .map((o) => [o.type, o.structureType, o.x, o.y, o.progress, o.hits]),
                builder: memory.creeps['trial-worker']?.colony?.task
            };
        }
        if (fullSample && !evidence.fullPause) {
            assert.equal(ore, fullSample.ore, 'the extractor was ready while the container was full');
            assert.equal(summary.mineral.state, 'container_full');
            evidence.fullPause = tick;
        }
        assert.ok(!objects.some((o) => o.type === 'energy' && o.resourceType === 'O'), 'no oxygen spills to the floor');

        const loaded = carriers.find((c) => stock(c) && Math.max(Math.abs(c.x - 31), Math.abs(c.y - 34)) >= 3);
        if (!fullSample && evidence.directIntake && miner && !cooling && loaded) {
            await db['rooms.objects'].update({ _id: bin._id }, { $set: { store: { ...bin.store, O: 2000 } } });
            const primed = (await world.roomObjects(home)).find((o) => o._id === bin._id);
            assert.equal(stock(primed), 2000, 'the fixture has primed the actual container');
            fullSample = { ore, carrier: loaded.name };
        }
        if (evidence.resumed && evidence.minedOInWarehouse && evidence.withdrawn && evidence.coverBuilt) {
            console.log(JSON.stringify({ tick, evidence, stand: [31, 34], resource: 'O', station: summary.mineral }));
            return;
        }
        previous = { ore, bin: stock(bin), storage: stock(storage),
            carriers: Object.fromEntries(carriers.map((c) => [c.name, stock(c)])) };
    }
    assert.fail('Mineral station acceptance incomplete: ' + JSON.stringify({ evidence, final }));
};

const assert = require('node:assert/strict');
const { TerrainMatrix } = require('screeps-server-mockup');
const { addCreep, stockedHome } = require('./private-stocked-home.cjs');

module.exports = async function verifyRemoteGuard(server, bot, home) {
    const { world } = server;
    const { env } = server.common.storage;
    const C = server.common.configManager.config.common.constants;
    const target = 'W48N41';
    await world.addRoom(target);
    for (const name of [home, target]) {
        const terrain = new TerrainMatrix();
        for (let i = 0; i < 50; i++) {
            terrain.set(i, 0, 'wall');
            terrain.set(i, 49, 'wall');
            terrain.set(0, i, 'wall');
            terrain.set(49, i, 'wall');
        }
        for (const y of [24, 25, 26]) terrain.set(name === home ? 49 : 0, y, 'plain');
        await world.setTerrain(name, terrain);
    }
    await world.addRoomObject(target, 'controller', 13, 25,
        { level: 0, reservation: { user: bot.id, endTime: 2000 } });
    await world.addRoomObject(target, 'source', 5, 25, {
        energy: 3000, energyCapacity: 3000, ticksToRegeneration: 300
    });
    const creeps = await stockedHome(server, bot, home);
    const mine = [home, 'remote', target].join('/');
    const defense = [home, 'remote_guard', target].join('/');
    const source = (await world.roomObjects(target)).find((o) => o.type === 'source');
    await addCreep(world, target, bot.id, 'trial-prospector', 5, 24,
        ['work', 'work', 'work', 'carry', 'move', 'move']);
    await addCreep(world, target, bot.id, 'trial-courier', 4, 25,
        ['carry', 'carry', 'move', 'move'], { store: { energy: 30 } });
    creeps['trial-prospector'] = { colony: { role: 'prospector', home, operation: mine, source: source._id } };
    creeps['trial-courier'] = { colony: { role: 'courier', home, operation: mine } };
    await env.set(env.keys.MEMORY + bot.id, JSON.stringify({
        creeps,
        colony: {
            strategy: { active: 'develop', custom: {}, overrides: {}, rooms: {
                [home]: { remoteLimit: 1, remoteGuardTarget: target, scout: false, trade: false,
                    industry: false, specialists: false, workers: 1, buildSites: 0 }
            } },
            rooms: { [home]: {
                layout: { cells: [{ type: 'spawn', x: 25, y: 25 }, { type: 'storage', x: 24, y: 25 }] },
                healthySince: -100, surplusSince: -100
            } },
            intel: {},
            operations: { [mine]: { id: mine, kind: 'remote', home, target, status: 'active', created: 1 } },
            boosts: {}
        }
    }));

    const evidence = {};
    let priorEnergy = source.energy, weakId;
    await server.start();
    for (let tick = 1; tick <= 450; tick++) {
        await server.tick();
        const memory = JSON.parse(await bot.memory);
        const operation = memory.colony.operations[mine];
        const escort = memory.colony.operations[defense];
        const [here, there] = await Promise.all([world.roomObjects(home), world.roomObjects(target)]);
        const remoteSource = there.find((o) => o._id === source._id);
        const enemy = there.find((o) => o.type === 'creep' && o.name === 'weak-intruder');
        const defenders = [...here, ...there].filter((o) => o.type === 'creep' &&
            o.user === bot.id && memory.creeps[o.name]?.colony?.operation === defense);
        assert.ok(!Object.values(memory.colony.operations).some((op) => op.kind === 'raid'));
        if (!evidence.invasion && remoteSource.energy < priorEnergy) {
            await addCreep(world, target, '2', 'weak-intruder', 9, 25, ['attack', 'move'], { ageTime: 1000 });
            evidence.invasion = tick;
        }
        if (enemy) weakId ||= enemy._id;
        if (evidence.invasion && operation.status === 'paused') evidence.recall ||= tick;
        if (escort?.status === 'active') evidence.dispatched ||= tick;
        if (defenders.length) {
            evidence.spawned ||= tick;
            assert.ok(defenders.every((o) => o.body.some((p) => p.type === 'ranged_attack')));
        }
        if (evidence.recall && ['trial-prospector', 'trial-courier'].every((name) => here.some((o) => o.name === name)))
            evidence.evacuated ||= tick;
        const inOutpost = defenders.find((o) => o.room === target && !o.spawning);
        if (inOutpost) {
            evidence.arrived ||= tick;
            const [raw] = await env.hmget(env.keys.ROOM_EVENT_LOG, [target]);
            if (JSON.parse(raw || '[]').some((e) =>
                e.event === C.EVENT_ATTACK && e.objectId === inOutpost._id && e.data.targetId === weakId))
                evidence.hit ||= tick;
        }
        if (evidence.hit && !enemy && escort?.status === 'complete') evidence.cleared ||= tick;
        if (evidence.cleared && operation.status === 'active' && remoteSource.energy < priorEnergy && !evidence.resumed) {
            const miner = there.find((o) => o.name === 'trial-prospector');
            assert.ok(miner, 'the returning prospector actually harvests');
            evidence.resumed = tick;
            await addCreep(world, target, '2', 'armed-group-one', 10, 26, ['attack', 'move'], { ageTime: 1000 });
            await addCreep(world, target, '2', 'armed-group-two', 10, 27, ['attack', 'move'], { ageTime: 1000 });
            evidence.strongThreat = tick;
        }
        if (evidence.strongThreat && tick > evidence.strongThreat && escort?.reason === 'threat_exceeds_guard') {
            assert.equal(operation.status, 'paused');
            assert.equal(escort.status, 'paused');
            assert.equal(escort.threat.armed, 2);
            assert.ok(evidence.evacuated && evidence.recall < evidence.arrived);
            assert.equal(evidence.recall, evidence.invasion + 1);
            assert.equal(evidence.dispatched, evidence.recall);
            evidence.held = tick;
            console.log(JSON.stringify({ tick, home, target, evidence }));
            return;
        }
        priorEnergy = remoteSource.energy;
    }
    const memory = JSON.parse(await bot.memory);
    assert.fail('Outpost guard acceptance incomplete: ' + JSON.stringify({
        evidence, operation: memory.colony.operations[mine], guard: memory.colony.operations[defense],
        intel: memory.colony.intel[target], spawn: memory.colony.rooms[home].summary.spawn
    }));
};

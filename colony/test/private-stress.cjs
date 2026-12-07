const assert = require('node:assert/strict');
const { performance } = require('node:perf_hooks');
const { TerrainMatrix } = require('screeps-server-mockup');

const terrainCases = ['near', 'far', 'swamp', 'swamp-road', 'swamp-east', 'pass'];
const siegeCases = ['tower-full', 'tower-empty', 'shield-control'];
const recoveryCases = ['last-miner', 'last-worker', 'miner-headroom'];

async function setTerrain(server, room, terrain, mode) {
    if (mode === 'near') return;
    await server.common.storage.db['rooms.objects'].update(
        { room, type: 'source' },
        { $set: mode === 'swamp-east' ? { x: 41, y: 34 } : { x: 9, y: 24 } }
    );
    for (let y = 1; y < 49; y++) {
        if (mode === 'swamp' || mode === 'swamp-road') {
            for (let x = 11; x <= 21; x++) terrain.set(x, y, 'swamp');
        }
        if (mode === 'swamp-east') for (let x = 30; x <= 37; x++) terrain.set(x, y, 'swamp');
        if (mode === 'pass' && y !== 10) terrain.set(13, y, 'wall');
    }
    await server.world.setTerrain(room, terrain);
    if (mode === 'swamp-road') {
        // Transport-only counterfactual: the starting road has no construction cost in this trial.
        const C = server.common.configManager.config.common.constants;
        const hits = C.ROAD_HITS * C.CONSTRUCTION_COST_ROAD_SWAMP_RATIO;
        for (let x = 11; x <= 21; x++)
            await server.world.addRoomObject(room, 'road', x, 24, {
                hits,
                hitsMax: hits,
                nextDecayTime: C.ROAD_DECAY_TIME
            });
    }
}

async function setSiege(server, bot, room, mode) {
    const { world } = server;
    const objects = server.common.storage.db['rooms.objects'];
    await objects.update(
        { room, type: 'controller' },
        {
            $set: {
                level: 4,
                progress: 0,
                downgradeTime: 40000,
                safeMode: 0,
                safeModeCooldown: 0,
                safeModeAvailable: 1
            }
        }
    );
    await objects.update({ room, type: 'spawn' }, { $set: { hits: 5000, hitsMax: 5000 } });
    const own = { user: bot.id, hits: 3000, hitsMax: 3000 };
    await world.addRoomObject(room, 'storage', 38, 35, {
        ...own,
        store: { energy: 15000 },
        storeCapacity: 1000000
    });
    await world.addRoomObject(room, 'tower', 27, 25, {
        ...own,
        store: { energy: mode === 'tower-full' ? 1000 : 0 },
        storeCapacityResource: { energy: 1000 }
    });
    const rivalRoom = 'W1N2';
    await world.addRoom(rivalRoom);
    await world.setTerrain(rivalRoom, new TerrainMatrix());
    await world.addRoomObject(rivalRoom, 'controller', 18, 18, { level: 0 });
    const rival = await world.addBot({
        username: 'stress-rival',
        room: rivalRoom,
        x: 25,
        y: 25,
        modules: {
            main: 'exports.loop=()=>{for(const c of Object.values(Game.creeps)){const s=c.room.find(FIND_HOSTILE_SPAWNS)[0];if(s)c.attack(s);}}'
        }
    });
    // The mock runner initializes its shared accessible-room map on the first player tick.
    await server.common.storage.db.users.update({ _id: rival.id }, { $set: { active: 0 } });
    async function unit(user, name, x, y, parts, energy = 0) {
        const body = parts.map((type) => ({ type, hits: 100 }));
        await world.addRoomObject(room, 'creep', x, y, {
            user,
            name,
            body,
            store: { energy },
            storeCapacity: parts.filter((p) => p === 'carry').length * 50,
            hits: parts.length * 100,
            hitsMax: parts.length * 100,
            ageTime: 1500,
            fatigue: 0
        });
    }
    const raider = [...Array(10).fill('attack'), ...Array(10).fill('move')];
    await unit(rival.id, 'red-a', 24, 25, raider);
    await unit(rival.id, 'red-b', 25, 24, raider);
    await unit(bot.id, 'miner', 22, 23, ['work', 'work', 'carry', 'move']);
    await unit(bot.id, 'worker', 20, 20, ['work', 'carry', 'move']);
    await unit(bot.id, 'hauler', 37, 34, ['carry', 'carry', 'move', 'move']);
    const { env } = server.common.storage;
    const creeps = Object.fromEntries(
        ['miner', 'worker', 'hauler'].map((role) => [role, { colony: { role, home: room } }])
    );
    await env.set(env.keys.MEMORY + bot.id, JSON.stringify({ creeps }));
    return rival;
}

async function setRecovery(server, bot, room, mode) {
    const { db, env } = server.common.storage;
    const objects = db['rooms.objects'];
    await objects.update(
        { room, type: 'controller' },
        {
            $set: {
                level: 4,
                progress: 0,
                downgradeTime: mode === 'miner-headroom' ? 2000 : 80,
                safeMode: 0
            }
        }
    );
    await objects.update({ room, type: 'spawn' }, { $set: { store: { energy: 0 } } });
    await server.world.addRoomObject(room, 'storage', 24, 24, {
        user: bot.id,
        hits: 10000,
        hitsMax: 10000,
        store: { energy: 15000 },
        storeCapacity: 1000000
    });
    await server.world.addRoomObject(room, 'container', 22, 23, {
        hits: 250000,
        hitsMax: 250000,
        store: { energy: 500 },
        storeCapacity: 2000,
        nextDecayTime: 1500
    });
    const parts = ['work', 'work', 'carry', 'carry', 'move', 'move'];
    await server.world.addRoomObject(room, 'creep', 23, 24, {
        user: bot.id,
        name: 'survivor',
        body: parts.map((type) => ({ type, hits: 100 })),
        hits: 600,
        hitsMax: 600,
        ageTime: 1500,
        fatigue: 0,
        store: { energy: 100 },
        storeCapacity: 100
    });
    const role = mode === 'last-worker' ? 'worker' : 'miner';
    await env.set(
        env.keys.MEMORY + bot.id,
        JSON.stringify({ creeps: { survivor: { colony: { role, home: room } } } })
    );
}

module.exports = async function stress(server, bot, room, terrain, mode) {
    const siege = siegeCases.includes(mode);
    const recovery = recoveryCases.includes(mode);
    assert.ok(siege || recovery || terrainCases.includes(mode), 'unknown stress scenario ' + mode);
    const rival = siege ? await setSiege(server, bot, room, mode) : null;
    if (recovery) await setRecovery(server, bot, room, mode);
    if (terrainCases.includes(mode)) await setTerrain(server, room, terrain, mode);
    const { db, env } = server.common.storage;
    const C = server.common.configManager.config.common.constants;
    const ticks = siege ? 240 : recovery ? 600 : Number(process.env.TERRAIN_TICKS || 2500);
    assert.ok(Number.isSafeInteger(ticks) && ticks > 0);
    const result = {
        mode,
        ticks,
        milestones: {},
        harvest: 0,
        spawnDelivery: 0,
        build: 0,
        roadEnergy: 0,
        upgrade: 0,
        firstLifeHarvest: 0,
        lowestSpawnHits: 5000,
        peakFatigued: 0,
        loadedHaulerTicks: 0,
        loadedHaulerFatigueTicks: 0,
        sourceUnworked: 0
    };
    const marks = result.milestones;
    const lastLoad = new Map();
    const completed = new Set();
    const [spawn] = await db['rooms.objects'].find({ room, type: 'spawn' });
    const [source] = await db['rooms.objects'].find({ room, type: 'source' });
    const [tower] = await db['rooms.objects'].find({ room, type: 'tower' });
    await server.start();
    const start = performance.now();
    for (let tick = 1; tick <= ticks; tick++) {
        await server.tick();
        if (siege && tick === 1) await db.users.update({ _id: rival.id }, { $set: { active: 10000 } });
        if (mode === 'shield-control' && tick === 2)
            await bot.console('Game.rooms[' + JSON.stringify(room) + '].controller.activateSafeMode()');
        const [objects, log] = await Promise.all([
            server.world.roomObjects(room),
            env.hget(env.keys.ROOM_EVENT_LOG, room)
        ]);
        const ctrl = objects.find((o) => o.type === 'controller');
        assert.equal(ctrl.user, bot.id);
        const units = objects.filter((o) => o.type === 'creep' && o.user === bot.id && !o.spawning);
        for (const unit of units) {
            if (!unit.name.startsWith('hauler')) continue;
            const key = unit.x * 50 + unit.y;
            const from = lastLoad.get(unit.name);
            if (from != null && from !== key && completed.has(key)) {
                marks.firstLoadedRoad ??= tick;
                result.loadedCrossings = (result.loadedCrossings || 0) + 1;
            }
            if (unit.store?.energy) lastLoad.set(unit.name, key);
            else lastLoad.delete(unit.name);
        }
        completed.clear();
        for (const o of objects) {
            if (o.type === 'road') completed.add(o.x * 50 + o.y);
            if (o.type === 'constructionSite' && o.structureType === 'road') marks.firstRoadSite ??= tick;
        }
        if (!recovery && !siege && ctrl.level >= 2) marks.rcl2 ??= tick;
        if ((recovery || siege) && ctrl.level < 4) marks.downgrade ??= tick;
        if (
            units.some((c) => c.name.startsWith('miner') || (c.name === 'survivor' && mode !== 'last-worker'))
        )
            marks.miner ??= tick;
        if (units.some((c) => c.name.startsWith('hauler'))) marks.hauler ??= tick;
        result.peakFatigued = Math.max(result.peakFatigued, units.filter((c) => c.fatigue > 0).length);
        for (const carrier of units.filter((c) => c.name.startsWith('hauler') && c.store?.energy > 0)) {
            result.loadedHaulerTicks++;
            if (carrier.fatigue > 0) result.loadedHaulerFatigueTicks++;
        }
        if (
            !units.some(
                (c) =>
                    c.body.some((p) => p.type === 'work' && p.hits > 0) &&
                    Math.max(Math.abs(c.x - source.x), Math.abs(c.y - source.y)) <= 1
            )
        )
            result.sourceUnworked++;
        const original = objects.find((o) => o._id === spawn._id);
        if (!original) marks.spawnLost ??= tick;
        result.lowestSpawnHits = Math.min(result.lowestSpawnHits, original?.hits || 0);
        if (ctrl.safeMode > tick) marks.safeMode ??= tick;
        if (rival && !objects.some((o) => o.type === 'creep' && o.user === rival.id))
            marks.attackersGone ??= tick;
        for (const e of JSON.parse(log || '[]')) {
            if (e.event === C.EVENT_HARVEST && e.data.targetId === source._id) {
                result.harvest += e.data.amount;
                if (tick <= 1500) result.firstLifeHarvest += e.data.amount;
            }
            if (e.event === C.EVENT_TRANSFER && e.data.resourceType === 'energy') {
                if (e.data.targetId === spawn._id) {
                    marks.spawnDelivery ??= tick;
                    result.spawnDelivery += e.data.amount;
                }
                if (e.data.targetId === tower?._id) marks.towerDelivery ??= tick;
            }
            if (e.event === C.EVENT_BUILD) {
                result.build += e.data.amount;
                // All builders in these fixtures are unboosted; one build progress costs one energy.
                if (e.data.structureType === 'road') {
                    marks.firstRoadBuild ??= tick;
                    result.roadEnergy += e.data.amount;
                }
            }
            if (e.event === C.EVENT_UPGRADE_CONTROLLER) {
                result.upgrade += e.data.amount;
                marks.firstUpgrade ??= tick;
            }
            if (e.event === C.EVENT_ATTACK && e.objectId === tower?._id) marks.towerShot ??= tick;
            if (e.event === C.EVENT_ATTACK && e.data.targetId === spawn._id) marks.spawnAttacked ??= tick;
        }
        if (tick % 100 === 0 || tick === ticks) {
            for (const player of [bot, rival].filter(Boolean)) {
                const errors = (await player.newNotifications).filter((n) =>
                    /Error:|timed out/.test(n.message)
                );
                assert.deepEqual(errors, []);
            }
        }
        if (terrainCases.includes(mode) && !marks.firstRoad && objects.some((o) => o.type === 'road'))
            marks.firstRoad = tick;
        if (mode === 'swamp' && process.env.ROAD_DIAGNOSTICS && tick % 300 === 0) {
            const rm = JSON.parse(await bot.memory).colony.rooms[room];
            console.log(
                JSON.stringify({
                    tick,
                    role: rm.summary.health,
                    sites: objects
                        .filter((o) => o.type === 'constructionSite')
                        .map((o) => [o.structureType, o.progress]),
                    allowance: rm.workerRoads?.allowance,
                    segment: rm.workerRoads?.segment,
                    savings: Object.values(rm.traffic || {})
                        .map((t) => t.haulerSavings || 0)
                        .sort((a, b) => b - a)
                        .slice(0, 3)
                })
            );
        }
        if (tick === ticks) {
            result.end = {
                level: ctrl.level,
                progress: ctrl.progress,
                creeps: units.length,
                roads: objects.filter((o) => o.type === 'road').length,
                spawnAlive: !!original,
                charges: ctrl.safeModeAvailable,
                sourceEnergy: objects.find((o) => o._id === source._id).energy
            };
        }
    }
    result.tps = +((ticks * 1000) / (performance.now() - start)).toFixed(2);
    console.log(JSON.stringify(result));
};

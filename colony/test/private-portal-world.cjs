const assert = require('node:assert/strict');
const { TerrainMatrix } = require('screeps-server-mockup');
const quotas = process.env.PORTAL_TEST_SPLIT ? { east: 15, west: 5 } : { east: 20, west: 20 };

// The mockup exposes one world per process. Only the shard API and the transport between worlds are bridged.
exports.modules = (bundle, mode) => ({
    colony: bundle,
    main: `const colony=require('colony');exports.loop=()=>{
        Game.shard.name=${JSON.stringify(mode === 'portal-source' ? 'east' : 'west')};
        Game.cpu.shardLimits=${JSON.stringify(quotas)};
        global.InterShardMemory={getLocal:()=>Memory.localFrame||'',getRemote:()=>Memory.peerFrame||'',
            setLocal:v=>{Memory.localFrame=v}};
        colony.loop();
    }`
});

exports.run = async function (server, bot, room, mode) {
    const source = mode === 'portal-source',
        { world } = server,
        { db, env } = server.common.storage;
    const objects = db['rooms.objects'],
        key = env.keys.MEMORY + bot.id;
    const own = { user: bot.id, hits: 5000, hitsMax: 5000 };
    const offset = source ? 2000 : 1;
    const distant = process.env.PORTAL_TEST_ROUTE === 'travel';
    const twoSlots = process.env.EXPANSION_TRIAL === 'two-slots';
    const contest = source && ['contest', 'portal-first', 'two-slots'].includes(process.env.EXPANSION_TRIAL);
    const gateRoom = distant ? 'W1N2' : 'W1N1',
        landing = distant ? 'W2N3' : 'W2N2';
    if (distant || contest) {
        const neighbor = contest ? 'W1N2' : source ? gateRoom : landing;
        await world.addRoom(neighbor);
        for (const [name, exit] of [
            [room, 0],
            [neighbor, 49]
        ]) {
            const terrain = new TerrainMatrix();
            for (let i = 0; i < 50; i++) {
                terrain.set(0, i, 'wall');
                terrain.set(49, i, 'wall');
                terrain.set(i, 0, 'wall');
                terrain.set(i, 49, 'wall');
            }
            terrain.set(25, exit, 'plain');
            await world.setTerrain(name, terrain);
        }
    }
    const memories = {};
    await db.users.update(
        { _id: bot.id },
        {
            $set: {
                cpu: source ? quotas.east : quotas.west,
                gcl: process.env.PORTAL_TEST_BLOCK === 'gcl' ? 0 : 10000000
            }
        }
    );
    await env.set(env.keys.GAMETIME, offset);
    if (source) {
        await objects.update(
            { room, type: 'controller' },
            { $set: { level: 6, downgradeTime: offset + 120000 } }
        );
        await world.addRoomObject(gateRoom, 'portal', 30, 25, {
            destination: { shard: 'west', room: landing }
        });
        await world.addRoomObject(room, 'storage', 26, 25, {
            ...own,
            store: { energy: 100000 },
            storeCapacity: 1000000
        });
        for (let i = 0; i < 30; i++)
            await world.addRoomObject(room, 'extension', 10 + i, 30, {
                ...own,
                store: { energy: 50 },
                storeCapacityResource: { energy: 50 }
            });
        for (const [role, x, y, parts] of [
            ['miner', 22, 23, ['work', 'work', 'carry', 'move']],
            ['hauler', 25, 24, ['carry', 'carry', 'carry', 'move', 'move']],
            ['worker', 24, 24, ['work', 'carry', 'move']]
        ]) {
            await world.addRoomObject(room, 'creep', x, y, {
                user: bot.id,
                name: role,
                body: parts.map((type) => ({ type, hits: 100 })),
                hits: parts.length * 100,
                hitsMax: parts.length * 100,
                ageTime: offset + 1450,
                fatigue: 0,
                store: { energy: 0 },
                storeCapacity: 50 * parts.filter((p) => p === 'carry').length
            });
            memories[role] = { colony: { role, home: room } };
        }
        if (contest) {
            await world.addRoomObject('W1N2', 'controller', 22, 38, { level: 0 });
            await world.addRoomObject('W1N2', 'source', 23, 42, {
                energy: 3000,
                energyCapacity: 3000,
                ticksToRegeneration: 300
            });
            await world.addRoomObject('W1N2', 'creep', 25, 40, {
                user: bot.id,
                name: 'observer',
                body: [{ type: 'move', hits: 100 }],
                hits: 100,
                hitsMax: 100,
                ageTime: offset + 1400,
                store: {},
                storeCapacity: 0,
                fatigue: 0
            });
            memories.observer = { colony: { role: 'scout', home: room } };
        }
    } else {
        await db.users.update({ _id: bot.id }, { $set: { rooms: [] } });
        await objects.removeWhere({ room, type: 'spawn' });
        await objects.removeWhere({ room, type: 'controller' });
        await world.addRoomObject(room, 'controller', 18, 18, { level: 0 });
    }
    await env.set(
        key,
        JSON.stringify(
            source
                ? {
                      creeps: memories,
                      colony: {
                          initialShardRooms: { east: ['W1N1'], west: [] },
                          rooms: {},
                          intel: {},
                          operations: {},
                          boosts: {},
                          strategy: {
                              active: 'develop',
                              custom: {},
                              rooms: {},
                              overrides: {
                                  scout: false,
                                  remoteLimit: 0,
                                  trade: false,
                                  industry: false,
                                  workers: 2,
                                  ...(contest
                                      ? {
                                            colonyLimit: 1,
                                            expansionSlots: twoSlots ? 2 : 1,
                                            colonyTarget: 'W1N2',
                                            expansionFocus:
                                                process.env.EXPANSION_TRIAL === 'portal-first'
                                                    ? 'portal'
                                                    : 'local'
                                        }
                                      : {}),
                                  ...(process.env.EXPANSION_TRIAL === 'survey'
                                      ? { portalMode: 'survey' }
                                      : {})
                              }
                          }
                      }
                  }
                : {}
        )
    );
    await server.start();
    const migrated = new Set();
    process.send({ ready: true });
    await new Promise((resolve, reject) => {
        process.on('message', async (msg) => {
            if (msg.stop) {
                resolve();
                return;
            }
            try {
                const { tick, frame, arrivals } = msg;
                const mem = JSON.parse(await bot.memory);
                if (mem.peerFrame !== frame) {
                    mem.peerFrame = frame;
                    await env.set(key, JSON.stringify(mem));
                }
                for (const { unit, ttl } of arrivals) {
                    assert.ok(!migrated.has(unit.name));
                    migrated.add(unit.name);
                    assert.ok(!mem.creeps?.[unit.name], 'destination must start with no creep Memory');
                    const occupied = await world.roomObjects(landing);
                    let x = 24;
                    while (occupied.some((o) => o.x === x && o.y === 23)) x++;
                    const fields = Object.fromEntries(
                        ['name', 'body', 'store', 'storeCapacity', 'hits', 'hitsMax', 'fatigue'].map((k) => [
                            k,
                            unit[k]
                        ])
                    );
                    await world.addRoomObject(landing, 'creep', x, 23, {
                        ...fields,
                        user: bot.id,
                        ageTime: offset + tick - 1 + ttl
                    });
                    // On the public server the inter-shard transfer service wakes the receiving room and user.
                    await env.sadd(env.keys.ACTIVE_ROOMS, landing);
                    await db.rooms.update({ _id: landing }, { $set: { active: true } });
                    await db.users.update({ _id: bot.id }, { $set: { active: 10000 } });
                }
                if (source && msg.cancel)
                    await bot.console('Colony.cancelCrossShard(Colony.crossShard().order.id)');
                if (!source && twoSlots && arrivals.some(({ unit }) => unit.name.startsWith('scout-')))
                    await bot.console('Colony.set("expansionSlots",2)');
                if (msg.retreat)
                    await bot.console('Colony.set("portalMode","off");Colony.set("expansionSlots",0)');
                if (msg.resume) await bot.console('Colony.clear("portalMode");Colony.clear("expansionSlots")');
                await server.tick();
                if (source && tick === 1)
                    await bot.console(
                        process.env.EXPANSION_TRIAL === 'landing'
                            ? 'Colony.startCrossShard("W1N1","west")'
                            : distant
                              ? 'Colony.startCrossShard("W1N1","west","W2N2",' +
                                JSON.stringify(gateRoom) +
                                ')'
                              : 'Colony.startCrossShard("W1N1","west","W2N2")'
                    );
                const state = JSON.parse(await bot.memory);
                const data = await world.roomObjects(room);
                const ctrl = data.find((o) => o.type === 'controller');
                const departures = [];
                const gateObjects = source && distant ? await world.roomObjects(gateRoom) : data;
                for (const c of gateObjects.filter((o) => o.type === 'creep' && o.interRoom?.shard)) {
                    assert.equal(c.interRoom.shard, 'west');
                    assert.equal(c.interRoom.room, landing);
                    assert.equal(c.x, 30);
                    assert.equal(c.y, 25);
                    departures.push({ unit: c, ttl: c.ageTime - offset - tick });
                    await objects.removeWhere({ _id: c._id });
                }
                if (tick % 100 === 0 || tick < 6)
                    assert.deepEqual(
                        (await bot.newNotifications).filter((n) => /Error:|timed out/.test(n.message)),
                        []
                    );
                const spawn = data.find((o) => o.type === 'spawn');
                const events = JSON.parse((await env.hget(env.keys.ROOM_EVENT_LOG, room)) || '[]');
                const local = data.filter((o) => o.type === 'creep' && !o.spawning && !migrated.has(o.name));
                const localIds = new Set(local.map((c) => String(c._id)));
                const C = server.common.configManager.config.common.constants;
                process.send({
                    frame: state.localFrame || '',
                    departures,
                    owned: ctrl.user === bot.id,
                    spawn: !!spawn,
                    phase: state.colony?.portal?.inbound?.phase || state.colony?.portal?.order?.phase,
                    finished: state.colony?.portal?.last?.status,
                    claims: state.colony?.claimStatus,
                    localColony: contest ? state.colony?.operations?.['W1N1/colony/W1N2']?.status : undefined,
                    neighborSpawn:
                        contest && !!(await objects.findOne({ room: 'W1N2', type: 'spawn', user: bot.id })),
                    survey: state.colony?.portal?.order?.observation,
                    strategy: state.colony?.strategy?.active,
                    site: data.find((o) => o.type === 'constructionSite' && o.structureType === 'spawn')
                        ?.progress,
                    newResidents: local.map((c) => c.name),
                    supported: data.some(
                        (c) => c.type === 'creep' && migrated.has(c.name) && c.name.startsWith('pioneer-')
                    ),
                    harvest: events.some(
                        (e) => e.event === C.EVENT_HARVEST && localIds.has(String(e.objectId))
                    ),
                    delivery: events.some(
                        (e) =>
                            e.event === C.EVENT_TRANSFER &&
                            e.data.targetId === spawn?._id &&
                            e.data.resourceType === 'energy' &&
                            e.data.amount > 0 &&
                            localIds.has(String(e.objectId))
                    ),
                    arrived: [...migrated],
                    cpu: state.colony?.cpuHistory?.summary?.p95,
                    limit: state.colony?.cpuHistory?.summary?.limit
                });
            } catch (err) {
                reject(err);
            }
        });
    });
};

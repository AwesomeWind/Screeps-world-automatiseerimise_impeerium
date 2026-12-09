function addCreep(world, room, user, name, x, y, parts, extra = {}) {
    return world.addRoomObject(room, 'creep', x, y, {
        user, name, body: parts.map((type) => ({ type, hits: 100 })), store: {},
        storeCapacity: parts.filter((part) => part === 'carry').length * 50,
        ageTime: 1500, hits: parts.length * 100, hitsMax: parts.length * 100, fatigue: 0,
        ...extra
    });
}

async function stockedHome(server, bot, room) {
    const { world } = server;
    const { db } = server.common.storage;
    await db['rooms.objects'].update({ room, type: 'controller' },
        { $set: { level: 8, downgradeTime: 200000 } });
    await world.addRoomObject(room, 'storage', 24, 25, {
        user: bot.id, store: { energy: 90000 }, storeCapacity: 1000000, hits: 10000, hitsMax: 10000
    });
    for (let i = 0; i < 12; i++) {
        await world.addRoomObject(room, 'extension', 18 + i % 6, 26 + Math.floor(i / 6), {
            user: bot.id, store: { energy: 200 }, storeCapacityResource: { energy: 200 },
            hits: 1000, hitsMax: 1000
        });
    }
    await addCreep(world, room, bot.id, 'trial-worker', 30, 35,
        ['work', 'work', 'carry', 'move', 'move'], { store: { energy: 50 } });
    await addCreep(world, room, bot.id, 'trial-hauler', 24, 24,
        ['carry', 'carry', 'carry', 'move', 'move', 'move']);
    await addCreep(world, room, bot.id, 'trial-miner', 23, 24,
        ['work', 'work', 'work', 'work', 'work', 'carry', 'carry', 'move', 'move']);
    const source = (await world.roomObjects(room)).find((o) => o.type === 'source');
    return {
        'trial-worker': { colony: { role: 'worker', home: room, working: true } },
        'trial-hauler': { colony: { role: 'hauler', home: room } },
        'trial-miner': { colony: { role: 'miner', home: room, source: source._id } }
    };
}
module.exports = { addCreep, stockedHome };

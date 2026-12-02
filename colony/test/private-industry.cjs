const assert = require('node:assert/strict');

module.exports = async function verifyIndustry(server, bot, room) {
    const C = server.constants,
        world = server.world,
        db = server.common.storage.db;
    await db['rooms.objects'].update(
        { room, type: 'controller' },
        { $set: { level: 8, downgradeTime: 150000 } }
    );
    const owner = { user: bot.id, hits: 5000, hitsMax: 5000 };
    const add = (type, x, y, extra) => world.addRoomObject(room, type, x, y, { ...owner, ...extra });
    await add('storage', 26, 25, {
        store: { energy: 90000, O: 1000, H: 1000 },
        storeCapacity: C.STORAGE_CAPACITY
    });
    await add('terminal', 27, 25, { store: { energy: 10000, Z: 9000 }, storeCapacity: C.TERMINAL_CAPACITY });
    await add('factory', 26, 26, { store: { energy: 600 }, storeCapacity: C.FACTORY_CAPACITY });
    for (const [index, mineral] of ['O', 'H', null, 'LH'].entries()) {
        const store = { energy: 100 },
            limits = { energy: C.LAB_ENERGY_CAPACITY };
        if (mineral) {
            store[mineral] = 100;
            limits[mineral] = C.LAB_MINERAL_CAPACITY;
        }
        await add('lab', 20 + index, 20, {
            store,
            storeCapacityResource: limits,
            storeCapacity: mineral ? null : C.LAB_ENERGY_CAPACITY + C.LAB_MINERAL_CAPACITY
        });
    }
    await world.addRoomObject(room, 'mineral', 28, 28, { mineralType: 'Z', density: 3, mineralAmount: 3000 });
    await add('extractor', 28, 28, {});
    const unit = async (name, types, x, y) =>
        add('creep', x, y, {
            name,
            body: types.map((type) => ({ type, hits: 100 })),
            store: { energy: 0 },
            storeCapacity: 50,
            ageTime: 1500,
            fatigue: 0,
            hits: types.length * 100,
            hitsMax: types.length * 100
        });
    await unit('builder', ['work', 'carry', 'move'], 23, 21);
    await unit('carrier', ['carry', 'move'], 25, 24);
    await unit('mineral-worker', ['work', 'carry', 'move'], 28, 27);

    // A separate synthetic player supplies an actual public buy order on this private server.
    const buyerRoom = 'W1N2';
    const { TerrainMatrix } = require('screeps-server-mockup');
    await world.addRoom(buyerRoom);
    await world.setTerrain(buyerRoom, new TerrainMatrix());
    await world.addRoomObject(buyerRoom, 'controller', 20, 20, { level: 0 });
    const buyCode =
        'exports.loop=()=>{if(!Object.keys(Game.market.orders).length) Game.market.createOrder({type:ORDER_BUY,resourceType:"Z",price:1,totalAmount:3000,roomName:"W1N2"});}';
    const buyer = await world.addBot({
        username: 'colony-buyer',
        room: buyerRoom,
        x: 25,
        y: 25,
        modules: { main: buyCode }
    });
    await db.users.update({ _id: buyer.id }, { $set: { money: 100000000, active: 0 } });
    await db['rooms.objects'].update(
        { room: buyerRoom, type: 'controller' },
        { $set: { level: 8, downgradeTime: 150000 } }
    );
    await world.addRoomObject(buyerRoom, 'terminal', 26, 26, {
        ...owner,
        user: buyer.id,
        store: { energy: 5000 },
        storeCapacity: C.TERMINAL_CAPACITY
    });
    await server.start();
    const evidence = {};
    for (let tick = 1; tick <= 250; tick++) {
        await server.tick();
        assert.deepEqual(
            (await bot.newNotifications).map((n) => n.message),
            []
        );
        const objects = await world.roomObjects(room);
        const memory = JSON.parse(await bot.memory);
        assert.ok(memory.colony?.rooms[room]?.summary);
        if (tick === 1) {
            await db.users.update({ _id: buyer.id }, { $set: { active: 10000 } });
            await bot.console('Memory.creeps["mineral-worker"].colony.role="driller"');
            await bot.console('Colony.boost("builder","LH")');
        }
        if (tick === 8)
            await bot.console(
                `Colony.priceRule("Z",{manual:1000});Memory.priceCheck=Colony.pricing("Z",{room:"${room}",lot:10})`
            );
        if (objects.some((o) => o.store?.OH > 0)) evidence.reaction ||= tick;
        if (objects.some((o) => o.store?.battery > 0)) evidence.factory ||= tick;
        if (objects.some((o) => o.name === 'builder' && o.body.some((p) => p.boost === 'LH')))
            evidence.boost ||= tick;
        if (objects.find((o) => o.type === 'mineral').mineralAmount < 3000) evidence.extraction ||= tick;
        const buyerTerminal = (await world.roomObjects(buyerRoom)).find((o) => o.type === 'terminal');
        if (buyerTerminal.store.Z > 0 && (await db.users.findOne({ _id: bot.id })).money > 0)
            evidence.sale ||= tick;
        if (Object.keys(evidence).length === 5) {
            assert.equal(memory.priceCheck.floor.unit, 1000);
            assert.ok(memory.priceCheck.quote.fee > 0 && memory.priceCheck.quote.net < 10);
            assert.notEqual(memory.priceCheck.verdict, 'sell');
            console.log(JSON.stringify({ ticks: tick, evidence }, null, 2));
            return;
        }
        if (tick % 50 === 0)
            console.log(JSON.stringify({ tick, evidence, summary: memory.colony.rooms[room].summary }));
    }
    assert.fail('Advanced settlement missing: ' + JSON.stringify(evidence));
};

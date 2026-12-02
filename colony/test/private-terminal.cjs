const assert = require('node:assert/strict');
const { TerrainMatrix } = require('screeps-server-mockup');
module.exports = async function verifyMarket(server, bot, home, energySale) {
    const w = server.world,
        db = server.common.storage.db;
    async function own(room, id) {
        await db['rooms.objects'].update(
            { room, type: 'controller' },
            { $set: { level: 8, downgradeTime: 150000 } }
        );
    }
    const stock = (room, id, type, x, y, store, capacity) =>
        w.addRoomObject(room, type, x, y, {
            user: id,
            store,
            storeCapacity: capacity,
            hits: 10000,
            hitsMax: 10000
        });
    await own(home, bot.id);
    await stock(home, bot.id, 'storage', 26, 25, { energy: energySale ? 10000 : 40000 }, 1000000);
    await stock(
        home,
        bot.id,
        'terminal',
        27,
        25,
        { energy: 10000, ...(energySale ? {} : { Z: 10000 }) },
        300000
    );
    for (const [name, body] of [
        ['worker', ['work', 'carry', 'move']],
        ['carrier', ['carry', 'move']]
    ])
        await w.addRoomObject(home, 'creep', 24, name === 'worker' ? 23 : 24, {
            user: bot.id,
            name,
            body: body.map((type) => ({ type, hits: 100 })),
            store: {},
            storeCapacity: 50,
            ageTime: 1500,
            hits: body.length * 100,
            hitsMax: body.length * 100,
            fatigue: 0
        });
    const resource = energySale ? 'energy' : 'Z',
        buyerIds = {};
    for (const [room, name, price, money] of [
        ['W1N2', 'liquid', 9, 100000000],
        ...(!energySale ? [['W2N1', 'tiny', 10, 10000]] : [])
    ]) {
        await w.addRoom(room);
        await w.setTerrain(room, new TerrainMatrix());
        await w.addRoomObject(room, 'controller', 20, 20, { level: 0 });
        const buyer = await w.addBot({
            username: name,
            room,
            x: 25,
            y: 25,
            active: 0,
            modules: { main: 'exports.loop=()=>{}' }
        });
        await own(room, buyer.id);
        await stock(room, buyer.id, 'terminal', 26, 26, {}, 300000);
        await db.users.update({ _id: buyer.id }, { $set: { money } });
        const record = await db['market.orders'].insert({
            user: buyer.id,
            type: 'buy',
            resourceType: resource,
            roomName: room,
            price: price * 1000,
            active: true,
            amount: name === 'tiny' ? 1 : 5000,
            remainingAmount: 5000,
            totalAmount: 5000,
            created: 1,
            createdTimestamp: Date.now()
        });
        buyerIds[name] = record._id;
    }
    await server.start();
    for (let tick = 1; tick <= 100; tick++) {
        await server.tick();
        assert.deepEqual(
            (await bot.newNotifications).map((n) => n.message),
            []
        );
        const m = JSON.parse(await bot.memory),
            s = m.colony.rooms[home].summary,
            t = s.terminal;
        if (!t || t.code !== 0 || t.action !== 'sell') continue;
        assert.equal(t.id, buyerIds.liquid);
        const dest = (await w.roomObjects('W1N2')).find((o) => o.type === 'terminal');
        assert.equal(dest.store[resource], t.n);
        const cash = (await db.users.findOne({ _id: bot.id })).money / 1000;
        assert.equal(cash, t.n * 9);
        const fee = (n) => Math.ceil(n * (1 - Math.exp(-1 / 30)));
        const stores = (await w.roomObjects(home)).filter(
            (o) => o.type === 'storage' || o.type === 'terminal'
        );
        const ids = new Set(stores.map((o) => o._id));
        const endingEnergy = stores.reduce((sum, o) => sum + (o.store.energy || 0), 0);
        await bot.console(
            `Memory.saleTransfers=Game.rooms["${home}"].getEventLog().filter(e=>e.event===EVENT_TRANSFER&&e.data.resourceType===RESOURCE_ENERGY)`
        );
        await server.tick();
        const events = JSON.parse(await bot.memory).saleTransfers;
        const localDelta = events.reduce(
            (sum, e) =>
                sum + e.data.amount * (Number(ids.has(e.data.targetId)) - Number(ids.has(e.objectId))),
            0
        );
        assert.equal(endingEnergy - localDelta, s.energy - fee(t.n) - (energySale ? t.n : 0));
        if (energySale) {
            assert.ok(s.energy - t.n - fee(t.n) >= 15000);
            assert.ok(s.energy - (t.n + 1) - fee(t.n + 1) < 15000);
        } else {
            assert.equal(t.n, 5000);
            const low = await db['market.orders'].findOne({ _id: buyerIds.tiny });
            assert.equal(low.remainingAmount, 5000);
        }
        console.log(
            JSON.stringify({
                tick,
                resource,
                sold: t.n,
                fee: fee(t.n),
                credits: cash,
                startingEnergy: s.energy,
                afterSaleEnergy: endingEnergy - localDelta,
                endingEnergy,
                localDelta
            })
        );
        return;
    }
    assert.fail('No qualified deal settled');
};

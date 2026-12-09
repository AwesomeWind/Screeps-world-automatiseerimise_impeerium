const assert = require('node:assert/strict');
const { TerrainMatrix } = require('screeps-server-mockup');

module.exports = function revenue(server, snapshot, home, expectSale) {
    const { world } = server;
    const { db } = server.common.storage;
    const room = 'W48N41';
    const frontier = Object.keys(snapshot.rooms).find((name) => name !== home);
    const frontierObjects = snapshot.rooms[frontier].objects;
    const pad = frontierObjects.find((o) => o.type === 'extension' && o.x === 39 && o.y === 28);
    assert.ok(pad, 'missing frontier extension on the fixture');
    const { _id, x, y, user } = pad;
    const progressTotal = server.common.configManager.config.common.constants.CONSTRUCTION_COST.extension;
    // Give the identical RCL4 room a real unlock build to finish in both runs.
    frontierObjects.splice(frontierObjects.indexOf(pad), 1, {
        _id, room: frontier, x, y, user, type: 'constructionSite', structureType: 'extension',
        progress: progressTotal - 500, progressTotal
    });
    const limit = 20000;
    const price = 50;
    const orders = [];
    let unconfirmed = 0;
    let buyer, id;

    return {
        async setup(bot) {
            snapshot.strategy.rooms[home].trade = true;
            const objects = snapshot.rooms[home].objects;
            assert.equal(objects.find((o) => o.type === 'terminal').store.energy, 0);
            assert.equal(snapshot.rooms[home].memory.summary.reason, 'haul_backlog');
            await db.users.update({ _id: bot.id }, { $set: { money: 0 } });
            await world.addRoom(room);
            await world.setTerrain(room, new TerrainMatrix());
            await world.addRoomObject(room, 'controller', 20, 20, { level: 0 });
            buyer = await world.addBot({
                username: 'energy-buyer', room, x: 25, y: 25, active: 0,
                modules: { main: 'exports.loop=()=>{}' }
            });
            await db['rooms.objects'].update(
                { room, type: 'controller' },
                { $set: { level: 8, downgradeTime: snapshot.end + 100000 } }
            );
            await world.addRoomObject(room, 'terminal', 26, 26, {
                user: buyer.id, store: {}, storeCapacity: 300000, hits: 3000, hitsMax: 3000
            });
            await db.users.update({ _id: buyer.id }, { $set: { money: limit * price * 1000 } });
            const order = await db['market.orders'].insert({
                user: buyer.id, type: 'buy', resourceType: 'energy', roomName: room, price: price * 1000,
                active: true, amount: limit, remainingAmount: limit, totalAmount: limit,
                created: snapshot.end, createdTimestamp: Date.now()
            });
            id = order._id;
        },
        async sample(i, bot, objects, events, constants) {
            const state = JSON.parse(await bot.memory).colony.rooms[home].summary;
            const sale = state.terminal;
            if (sale?.id !== id || sale.code !== 0) return;
            const receipt = await db.transactions.findOne({
                sender: bot.id, recipient: buyer.id, time: state.tick, 'order.id': id
            });
            if (!receipt) {
                unconfirmed++;
                return;
            }
            const sold = receipt.amount;
            const fee = Math.ceil(sold * (1 - Math.exp(-1 / 30)));
            if (expectSale) {
                const { floor } = state.economy.energyExport;
                assert.ok(state.energy - fee - sold >= floor, 'sale spent protected energy');
                assert.ok(fee <= sale.fee && sold <= sale.n, 'settlement exceeded the quote');
            }
            const stock = objects.filter((o) => o.type === 'storage' || o.type === 'terminal');
            const ids = new Set(stock.map((o) => o._id));
            const localDelta = events.reduce((n, e) => {
                if (e.event !== constants.EVENT_TRANSFER || e.data.resourceType !== 'energy') return n;
                return n + e.data.amount * (Number(ids.has(e.data.targetId)) - Number(ids.has(e.objectId)));
            }, 0);
            const afterTrade = stock.reduce((n, o) => n + (o.store.energy || 0), 0) - localDelta;
            assert.equal(afterTrade, state.energy - fee - sold, JSON.stringify({
                tick: state.tick, i, sold, fee, sale, opening: state.energy, localDelta,
                stock: stock.map((o) => [o.type, o.store.energy]),
                localTransfers: events.filter((e) => ids.has(e.objectId) || ids.has(e.data.targetId))
            }));
            orders.push({ i, sold, fee, afterTrade, reason: state.reason });
        },
        async finish(bot, state) {
            const sold = orders.reduce((n, order) => n + order.sold, 0);
            const soldDuringBacklog = orders.filter((order) => order.reason === 'haul_backlog')
                .reduce((n, order) => n + order.sold, 0);
            const fee = orders.reduce((n, order) => n + order.fee, 0);
            const credits = (await db.users.findOne({ _id: bot.id })).money / 1000;
            const received = (await world.roomObjects(room)).find((o) => o.type === 'terminal').store.energy || 0;
            const built = (await world.roomObjects(frontier)).some((o) => o.type === 'extension' && o.x === x && o.y === y);
            assert.ok(built, 'frontier extension did not finish');
            const remaining = (await db['market.orders'].findOne({ _id: id })).remainingAmount;
            const cash = state.rooms[home].roomCash;
            assert.equal(credits, sold * price);
            assert.equal(received, sold);
            assert.equal(remaining, limit - sold);
            if (expectSale) {
                assert.ok(soldDuringBacklog > 0, 'no sale settled during genuine haul backlog');
                assert.equal(cash.soldEnergy, sold);
                assert.equal(cash.net, credits);
            } else assert.equal(soldDuringBacklog, 0, 'baseline already exports energy during backlog');
            const result = { sold, soldDuringBacklog, fee, credits, received, cash, unconfirmed, built, first: orders[0] };
            console.log(JSON.stringify(result));
            return result;
        }
    };
};

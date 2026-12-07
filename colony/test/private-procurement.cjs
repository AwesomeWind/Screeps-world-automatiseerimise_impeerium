const assert = require('node:assert/strict');
const { TerrainMatrix } = require('screeps-server-mockup');

module.exports = function procurement(server, snap, room, mode) {
    const { world } = server;
    const db = server.common.storage.db;
    const replica = snap.rooms[room];
    const at = (o, x, y) => o.x === x && o.y === y;
    const inputLab = replica.objects.find((o) => o.type === 'lab' && at(o, 26, 19));
    const extension = replica.objects.find((o) => o.type === 'extension' && at(o, 27, 19));
    // Restore the verified post-migration geometry from the saved shard3 snapshot.
    assert.ok(inputLab && extension);
    assert.ok(!replica.objects.some((o) => at(o, 38, 26)));
    Object.assign(extension, { x: 38, y: 26 });
    inputLab.store.O = 290;
    const { layout } = replica.memory;
    layout.cells = layout.cells.filter((c) => !(c.type === 'extension' && at(c, 27, 19)));
    if (!layout.cells.some((c) => c.type === 'extension' && at(c, 38, 26))) {
        layout.cells.push({ type: 'extension', x: 38, y: 26 });
    }
    (layout.labAccess ||= []).push(27 * 50 + 19);
    delete layout.topology;
    for (const o of replica.objects) assert.equal(o.store?.H || 0, 0, 'buyer starts without hydrogen');

    const active = mode === 'procurement-buy';
    const vendorRoom = 'W49N43';
    const openingCredits = 500;
    const price = 0.5;
    const budget = 65;
    const lot = 120;
    const done = {};
    let id, seller, sellerTerminal;
    let lastStock = {};

    return {
        rules: { H: { maxBuy: 0.6 } },
        async setup(bot) {
            Object.assign(snap.strategy.rooms[room], {
                purchaseBudget: budget,
                purchaseDealLimit: 1,
                purchaseLot: lot,
                purchaseCreditReserve: 100,
                ...(active ? { purchaseMode: 'buy' } : {})
            });
            await db.users.update({ _id: bot.id }, { $set: { money: openingCredits * 1000 } });
            await world.addRoom(vendorRoom);
            await world.setTerrain(vendorRoom, new TerrainMatrix());
            await world.addRoomObject(vendorRoom, 'controller', 20, 20, { level: 0 });
            seller = await world.addBot({
                username: 'hydrogen-seller',
                room: vendorRoom,
                x: 25,
                y: 25,
                active: 0,
                modules: { main: 'exports.loop=()=>{}' }
            });
            await db['rooms.objects'].update(
                { room: vendorRoom, type: 'controller' },
                { $set: { level: 8, downgradeTime: snap.end + 100000 } }
            );
            await world.addRoomObject(vendorRoom, 'terminal', 26, 26, {
                user: seller.id,
                store: { H: 1000 },
                storeCapacity: 300000,
                hits: 3000,
                hitsMax: 3000
            });
            sellerTerminal = (await world.roomObjects(vendorRoom)).find((o) => o.type === 'terminal')._id;
            const order = await db['market.orders'].insert({
                user: seller.id,
                type: 'sell',
                resourceType: 'H',
                roomName: vendorRoom,
                price: price * 1000,
                active: true,
                amount: 1000,
                remainingAmount: 1000,
                totalAmount: 1000,
                created: snap.end,
                createdTimestamp: Date.now()
            });
            id = order._id;
        },
        events(i, events, C, byId) {
            for (const e of events) {
                if (e.event !== C.EVENT_TRANSFER || e.data.resourceType !== 'H') continue;
                if (byId.get(e.data.targetId)?.type !== 'lab' || byId.get(e.objectId)?.type !== 'creep')
                    continue;
                done.labDelivery ||= {
                    i,
                    lab: e.data.targetId,
                    creep: byId.get(e.objectId).name,
                    amount: e.data.amount
                };
            }
        },
        sample(i, objects, state) {
            const term = objects.find((o) => o.type === 'terminal');
            const incoming = term.store.H || 0;
            if (incoming) done.terminal ||= { i, quantity: incoming };
            const labs = objects.filter((o) => o.type === 'lab');
            const outputs = labs.filter((l) => l.store?.OH > 0);
            if (outputs.length)
                done.reaction ||= {
                    i,
                    labs: outputs.map((o) => o._id),
                    quantity: outputs.reduce((n, l) => n + l.store.OH, 0)
                };
            done.peakOH = Math.max(
                done.peakOH || 0,
                objects.reduce((n, o) => n + (o.store?.OH || 0), 0)
            );
            lastStock = {
                O: labs.find((l) => l._id === inputLab._id)?.store?.O || 0,
                OH: objects.reduce((n, o) => n + (o.store?.OH || 0), 0)
            };
            const view = state.rooms[room].summary.procurement;
            if (view?.indicative?.resource === 'H') done.quote ||= { i, view };
        },
        async finish(bot, state) {
            const mem = state.rooms[room];
            const receipt = mem.procurement?.receipt;
            const remaining = (await db['market.orders'].findOne({ _id: id })).remainingAmount;
            const credits = (await db.users.findOne({ _id: bot.id })).money / 1000;
            const outgoing = (await db['rooms.objects'].findOne({ _id: sellerTerminal })).store.H;
            const report = {
                mode,
                order: id,
                openingCredits,
                credits,
                remaining,
                outgoing,
                spent: mem.procurement?.spent,
                receipt,
                last: mem.summary.procurement,
                lastStock,
                ...done
            };
            console.log(JSON.stringify(report));
            assert.ok(done.quote, 'no hydrogen demand quote recorded');
            if (!active) {
                assert.equal(done.terminal, undefined);
                assert.equal(done.reaction, undefined);
                assert.equal(credits, openingCredits);
                assert.equal(remaining, 1000);
            } else {
                assert.ok(
                    done.terminal && done.labDelivery && done.reaction,
                    'end-to-end replenishment incomplete'
                );
                assert.equal(receipt?.status, 'confirmed');
                assert.equal(receipt.order, id);
                assert.equal(receipt.quantity, lot);
                assert.equal(receipt.credits, lot * price);
                assert.equal(mem.procurement.submissions, 1);
                assert.equal(mem.summary.procurement.reason, 'deal_limit');
                assert.equal(receipt.fee, Math.ceil(receipt.quantity * (1 - Math.exp(-2 / 30))));
                assert.equal(done.terminal.quantity, receipt.quantity);
                assert.equal(credits, openingCredits - lot * price);
                assert.equal(remaining, 1000 - receipt.quantity);
                assert.equal(outgoing, remaining);
                assert.ok(done.terminal.i < done.labDelivery.i && done.labDelivery.i < done.reaction.i);
                assert.ok(lastStock.O < 290, 'original lab did not supply oxygen to OH');
            }
            return report;
        }
    };
};

const assert = require('node:assert/strict');
const { TerrainMatrix } = require('screeps-server-mockup');

// Synthetic accounts with no terminals. Inspect both sides of the engine's account ledger.
async function nestedResourceIncrements(collection, operations, bulk) {
    // Loki's private storage handles $inc keys literally. Preserve all engine-generated
    // amounts and keys, translating only account resource increments at the DB boundary.
    const balances = new Map(),
        translated = [];
    for (const op of operations) {
        const inc = op.update?.$inc;
        if (!inc || !Object.keys(inc).some((k) => k.startsWith('resources.'))) {
            translated.push(op);
            continue;
        }
        if (!balances.has(op.id))
            balances.set(op.id, { ...(await collection.findOne({ _id: op.id })).resources });
        const resources = balances.get(op.id),
            other = {};
        for (const [key, delta] of Object.entries(inc)) {
            if (key.startsWith('resources.')) {
                const res = key.slice(10);
                resources[res] = (resources[res] || 0) + delta;
            } else other[key] = delta;
        }
        const update = { ...op.update, $set: { ...op.update.$set, resources: { ...resources } } };
        delete update.$inc;
        if (Object.keys(other).length) update.$inc = other;
        translated.push({ ...op, update });
    }
    return bulk(translated);
}
module.exports = async function verifyAccount(server, bot, room, raw = false) {
    const world = server.world,
        db = server.common.storage.db;
    await db.users.update({ _id: bot.id }, { $set: { money: 100000, resources: { pixel: 4 } } });
    const other = 'W2N1';
    await world.addRoom(other);
    await world.setTerrain(other, new TerrainMatrix());
    await world.addRoomObject(other, 'controller', 20, 20, { level: 0 });
    const code =
        'exports.loop=()=>{if(!Memory.placed){Game.market.createOrder({type:ORDER_BUY,resourceType:"pixel",price:10,totalAmount:4});Game.market.createOrder({type:ORDER_SELL,resourceType:"cpuUnlock",price:20,totalAmount:3});Memory.placed=true;}}';
    const trader = await world.addBot({
        username: 'account-counterparty',
        room: other,
        x: 25,
        y: 25,
        active: 0,
        modules: { main: code }
    });
    await db.users.update({ _id: trader.id }, { $set: { money: 1000000, resources: { cpuUnlock: 3 } } });
    if (!raw) {
        const bulk = db.users.bulk.bind(db.users);
        db.users.bulk = (ops) => nestedResourceIncrements(db.users, ops, bulk);
    }
    await server.start();
    const evidence = {};
    for (let tick = 1; tick <= 180; tick++) {
        await server.tick();
        assert.deepEqual(
            (await bot.newNotifications).map((n) => n.message),
            []
        );
        const memory = JSON.parse(await bot.memory),
            s = memory.colony?.accountResources;
        assert.ok(s);
        if (tick === 1) await db.users.update({ _id: trader.id }, { $set: { active: 10000 } });
        if (
            !evidence.observed &&
            s.quotes.pixel?.bid?.price === 10 &&
            s.quotes.cpuUnlock?.ask?.price === 20
        ) {
            const user = await db.users.findOne({ _id: bot.id });
            assert.equal(user.money, 100000);
            assert.equal(user.resources.pixel, 4);
            assert.ok(!s.pending && !s.last);
            evidence.observed = tick;
            await bot.console(
                'Colony.configureAccount({rules:{pixel:{lot:3,minSell:11}}});Memory.priceCheck=Colony.account().pricing.pixel'
            );
        }
        if (memory.priceCheck && !evidence.shadow) {
            const report = memory.priceCheck;
            assert.equal(report.quote.net, 30);
            assert.equal(report.floor.total, 33);
            assert.equal(report.verdict, 'wait');
            assert.equal(report.permission, false);
            assert.equal(s.sequence, 0);
            evidence.shadow = tick;
            await bot.console(
                'Colony.configureAccount({rules:{pixel:{lot:1,minSell:15}}});Memory.smallCheck=Colony.account().pricing.pixel'
            );
        }
        if (memory.smallCheck && !evidence.resized) {
            assert.equal(memory.smallCheck.quote.quantity, 1);
            assert.equal(memory.smallCheck.quote.net, 10);
            assert.equal(memory.smallCheck.verdict, 'wait');
            assert.equal(s.sequence, 0);
            evidence.resized = tick;
            await bot.console(
                'Colony.configureAccount({permissions:{sell:true},rules:{pixel:{stock:2,lot:4,minSell:9}}})'
            );
        }
        if (!evidence.sold && s.last?.kind === 'sell' && s.last.status === 'confirmed') {
            const user = await db.users.findOne({ _id: bot.id }),
                counter = await db.users.findOne({ _id: trader.id });
            assert.equal(user.resources.pixel, 2);
            assert.equal(counter.resources.pixel, 2);
            assert.equal(user.money, 120000);
            evidence.sold = tick;
            await bot.console(
                'Colony.configureAccount({permissions:{sell:false,buy:true},rules:{cpuUnlock:{stock:3,lot:3,maxBuy:20}},creditFloor:99})'
            );
        }
        if (raw && tick >= 90 && s.pending && s.receipt?.code === 0) {
            const user = await db.users.findOne({ _id: bot.id });
            assert.equal(user.resources.pixel, 4);
            assert.equal(user.money, 120000);
            assert.equal(s.sequence, 1);
            assert.equal((await db['users.resources'].find({ user: bot.id })).length, 1);
            console.log(
                JSON.stringify({ observed: evidence.observed, ambiguous: tick, submissions: s.sequence })
            );
            return;
        }
        if (evidence.sold && s.last?.kind === 'buy' && s.last.status === 'confirmed') {
            const user = await db.users.findOne({ _id: bot.id }),
                counter = await db.users.findOne({ _id: trader.id });
            assert.equal(user.resources.cpuUnlock, 1);
            assert.equal(counter.resources.cpuUnlock, 2);
            assert.equal(user.money, 100000);
            const receipts = await db['users.resources'].find({ user: bot.id });
            assert.ok(receipts.some((r) => r.marketOrderId && r.resourceType === 'pixel' && r.change === -2));
            assert.ok(
                receipts.some((r) => r.market?.orderId && r.resourceType === 'cpuUnlock' && r.change === 1)
            );
            console.log(
                JSON.stringify({
                    ...evidence,
                    bought: tick,
                    credits: user.money / 1000,
                    resources: user.resources
                })
            );
            return;
        }
        if (tick % 40 === 0)
            console.log(
                JSON.stringify({
                    tick,
                    decision: s.decision,
                    quotes: s.quotes,
                    receipt: s.receipt,
                    unexpected: s.quoteError
                })
            );
    }
    assert.fail('Account market settlement did not finish: ' + JSON.stringify(evidence));
};

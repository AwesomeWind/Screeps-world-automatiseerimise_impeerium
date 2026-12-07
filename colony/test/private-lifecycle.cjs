const assert = require('node:assert/strict');

module.exports = function lifecycle(server, snap, variant) {
    const home = 'W49N41',
        side = 'W49N42';
    const at = (o, x, y) => o.x === x && o.y === y;
    const initial = snap.rooms[home].objects;
    const lab = initial.find((o) => o.type === 'lab' && at(o, 26, 19));
    const blocker = initial.find((o) => o.type === 'extension' && at(o, 27, 19));
    const data = { variant, labId: lab._id, initialO: lab.store.O };
    const feed = variant === 'lifecycle-feed';
    const active = variant === 'lifecycle' || feed;
    const outputs = new Set();
    const actions = variant === 'lifecycle-actions';
    const tasks = [];
    return {
        events(i, events, C, byId) {
            for (const e of events) {
                if (e.event !== C.EVENT_TRANSFER) continue;
                if (e.objectId === blocker._id) data.withdrawn = (data.withdrawn || 0) + e.data.amount;
                if (e.data.targetId !== lab._id || !byId.get(e.objectId)?.name) continue;
                data.firstDelivery ||= {
                    i,
                    resource: e.data.resourceType,
                    amount: e.data.amount,
                    carrier: byId.get(e.objectId).name
                };
            }
        },
        async setup(bot) {
            if (actions) {
                const world = server.world;
                await world.addRoomObject(side, 'constructionSite', 39, 31, {
                    user: bot.id,
                    structureType: 'road',
                    progress: 0,
                    progressTotal: 300
                });
                await world.addRoomObject(side, 'rampart', 38, 32, {
                    user: bot.id,
                    hits: 45000,
                    hitsMax: 3000000,
                    nextDecayTime: snap.end + 200
                });
                await world.addRoomObject(side, 'container', 31, 35, {
                    hits: 200000,
                    hitsMax: 250000,
                    store: { energy: 0 },
                    storeCapacity: 2000,
                    nextDecayTime: snap.end + 500
                });
                await world.addRoomObject(side, 'container', 31, 33, {
                    hits: 210000,
                    hitsMax: 250000,
                    store: { energy: 150 },
                    storeCapacity: 2000,
                    nextDecayTime: snap.end + 500
                });
                const objs = await world.roomObjects(side);
                for (const [x, y, type, action] of [
                    [39, 31, 'site', 'cancel'],
                    [38, 32, 'rampart', 'retire'],
                    [31, 35, 'container', 'remove']
                ]) {
                    snap.strategy.rooms[side][type + 'Lifecycle'] = action;
                    const id = objs.find((o) => at(o, x, y))._id;
                    tasks.push({ id, confirm: id, action });
                }
                const id = objs.find((o) => at(o, 31, 33))._id;
                tasks.push({ id, confirm: id, action: 'migrate', to: { x: 30, y: 36 } });
                data.actions = [];
            }
            if (active) snap.strategy.rooms[home].extensionLifecycle = 'migrate';
        },
        async sample(i, bot) {
            if (feed && i === 600) {
                const stock = (await server.world.roomObjects(home)).find((o) => o.type === 'storage');
                assert.equal(stock.store.H || 0, 0);
                await server.common.storage.db['rooms.objects'].update(
                    { _id: stock._id },
                    { $set: { store: { ...stock.store, H: 500 } } }
                );
                data.feed = { tick: i, H: 500 };
            }
            if (actions && tasks[0]?.action === 'migrate' && tasks[0].issued) {
                const objects = await server.world.roomObjects(side);
                const source = objects.find((o) => o._id === tasks[0].id);
                const next = objects.find((o) => o.type === 'container' && at(o, 30, 36));
                if (source && next) data.overlap ||= i;
                if (!source) {
                    assert.ok(next && data.overlap, 'spare quota did not preserve service');
                    data.oldGone ||= i;
                }
            }
            if (actions && i % 10 === 1 && tasks.length) {
                const state = JSON.parse(await bot.memory).colony.rooms[side].lifecycle;
                if (state?.last?.id === tasks[0].id) {
                    if (state.last.action === 'retire') {
                        const o = (await server.world.roomObjects(side)).find(
                            (obj) => obj._id === state.last.id
                        );
                        data.retiredAt = { tick: i, hits: o.hits };
                    }
                    data.actions.push(state.last);
                    tasks.shift();
                }
                if (tasks.length && !state?.job && !tasks[0].issued) {
                    const enable =
                        tasks[0].action === 'migrate'
                            ? 'Colony.set("containerLifecycle","migrate","W49N42");'
                            : '';
                    await bot.console(
                        enable +
                            'Colony.lifecycle(' +
                            JSON.stringify(side) +
                            ',' +
                            JSON.stringify(tasks[0]) +
                            ')'
                    );
                    tasks[0].issued = i;
                }
            }
            if (i % 25) return;
            const objects = await server.world.roomObjects(home);
            if (feed) {
                for (const obj of objects.filter((o) => o.type === 'lab' && o.store.OH > 0))
                    outputs.add(obj._id);
                data.realOutputs = outputs.size;
                data.peakOH = Math.max(
                    data.peakOH || 0,
                    objects.reduce((n, o) => n + (o.store?.OH || 0), 0)
                );
            }
            const current = objects.find((o) => o._id === lab._id);
            const extension = objects.find((o) => o._id === blocker._id);
            assert.ok(current, 'original lab lost');
            if (extension?.store.energy === 0) data.empty ||= i;
            if (!extension) data.open ||= i;
            const count = objects.filter((o) => o.type === 'extension').length;
            if (count < 59) throw Error('lost more than one extension');
            if (data.open && count === 60) data.rebuilt ||= i;
            if (objects.some((o) => o.type === 'creep' && at(o, 27, 19))) data.accessed ||= i;
            if (current.store.O !== lab.store.O || current.store.energy) data.stockChanged ||= i;
            data.finalStore = current.store;
            data.extensions = count;
            data.labs = objects.filter((o) => o.type === 'lab').length;
            data.otherExtensionsLost = initial.filter(
                (o) => o.type === 'extension' && o !== blocker && !objects.some((obj) => obj._id === o._id)
            ).length;
        },
        async finish(state) {
            const room = state.rooms[home];
            data.life = room.lifecycle;
            data.lab = room.layout.audit.services.find((s) => s.type === 'lab' && at(s, 26, 19));
            data.outputs = room.layout.audit.reactionOutputs;
            data.side = state.rooms[side].lifecycle;
            console.log(JSON.stringify(data));
            assert.equal(data.labs, 10);
            assert.equal(data.otherExtensionsLost, 0);
            if (actions) {
                const objects = await server.world.roomObjects(side);
                assert.equal(data.actions.length, 4);
                const installed = objects.find((o) => o.type === 'container' && at(o, 30, 36));
                assert.equal(installed?._id, data.actions[3].replacement);
                assert.ok(data.actions[3].cleared > data.actions[3].created);
                assert.ok(data.actions.every((a) => a.outcome === 'completed'));
                data.remaining = objects.filter((o) => at(o, 39, 31) || at(o, 31, 35)).map((o) => o.type);
                assert.ok(
                    !data.remaining.some((type) => ['container', 'road', 'constructionSite'].includes(type))
                );
                assert.ok(
                    !objects.some((o) => data.actions.some((a) => a.action !== 'retire' && a.id === o._id))
                );
                const retired = objects.find((o) => at(o, 38, 32));
                data.retiredEnd = retired?.hits;
                console.log(
                    JSON.stringify({
                        retiredAt: data.retiredAt,
                        retiredEnd: data.retiredEnd,
                        remaining: data.remaining
                    })
                );
                assert.ok(retired && retired.hits < data.retiredAt.hits && data.side.retired[retired._id]);
            }
            if (active) {
                assert.ok(data.firstDelivery, 'no actual lab delivery');
                assert.equal(data.withdrawn, 200);
                assert.equal(data.extensions, 60);
                const final = await server.world.roomObjects(home);
                const replacement = final.find((o) => o._id === data.life.last.replacement);
                assert.ok(
                    replacement &&
                        replacement.type === 'extension' &&
                        at(replacement, data.life.last.to.x, data.life.last.to.y)
                );
                assert.ok(
                    !final.some(
                        (o) =>
                            at(o, 27, 19) &&
                            (o.type === 'extension' ||
                                (o.type === 'constructionSite' && o.structureType === 'extension'))
                    )
                );
                assert.ok(data.open && data.rebuilt && data.lab.steps !== null);
                assert.equal(data.outputs, 8);
                if (feed) assert.equal(data.realOutputs, 8);
                assert.equal(data.life.last.outcome, 'completed');
            } else {
                assert.equal(data.open, undefined);
                assert.equal(data.lab.steps, null);
            }
            return data;
        }
    };
};

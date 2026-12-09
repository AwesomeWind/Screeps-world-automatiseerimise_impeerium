const assert = require('node:assert/strict');
const { stockedHome } = require('./private-stocked-home.cjs');

module.exports = async function verifyRoadCleanup(server, bot, home) {
    const { world } = server;
    const { env } = server.common.storage;
    const creeps = await stockedHome(server, bot, home);
    const trunks = [[23, 24], [22, 23], [21, 22], [20, 21]];
    const bypass = [19, 20];
    for (const [x, y] of [...trunks, bypass])
        await world.addRoomObject(home, 'road', x, y, { hits: 5000, hitsMax: 5000, nextDecayTime: 10000 });
    await env.set(env.keys.MEMORY + bot.id, JSON.stringify({
        creeps,
        colony: {
            strategy: { active: 'develop', custom: {}, overrides: {}, rooms: {
                [home]: { scout: false, trade: false, industry: false, specialists: false,
                    workers: 1, buildSites: 0, roadRemoval: 'observe' }
            } },
            intel: {}, operations: {}, boosts: {},
            rooms: { [home]: { layout: { cells: [
                { type: 'spawn', x: 25, y: 25 }, { type: 'storage', x: 24, y: 25 }
            ] }, healthySince: -100, surplusSince: -100 } }
        }
    }));

    let observed;
    const key = ([x, y]) => 50 * x + y;
    await server.start();
    for (let tick = 1; tick <= 1150; tick++) {
        await server.tick();
        if (tick < 1000) continue;
        const memory = JSON.parse(await bot.memory).colony.rooms[home];
        const status = memory.planning?.network?.removal;
        if (!observed && status?.mode === 'observe' && status.candidate === key(bypass)) {
            const roads = await world.roomObjects(home);
            assert.ok(roads.some((o) => o.type === 'road' && key([o.x, o.y]) === key(bypass)));
            assert.equal(status.removed, 0);
            observed = tick;
            await bot.console('Colony.set("roadRemoval","remove",' + JSON.stringify(home) + ')');
        }
        if (status?.removed) {
            const roads = new Set((await world.roomObjects(home)).filter((o) => o.type === 'road')
                .map((o) => key([o.x,o.y])));
            assert.ok(observed && status.last.outcome === 'removed');
            assert.equal(status.last.tile, key(bypass));
            assert.equal(status.removed, 1);
            assert.ok(!roads.has(key(bypass)));
            assert.ok(trunks.every((p) => roads.has(key(p))));
            assert.ok(memory.planning.network.services.every((entry) => entry.state === 'connected'));
            console.log(JSON.stringify({ observed, confirmed: tick, removed: bypass, retainedRoads: trunks.length }));
            return;
        }
    }
    const summary = JSON.parse(await bot.memory).colony.rooms[home];
    assert.fail('Road cleanup incomplete: ' + JSON.stringify({
        observed, planning: summary.planning, health: summary.summary.health
    }));
};

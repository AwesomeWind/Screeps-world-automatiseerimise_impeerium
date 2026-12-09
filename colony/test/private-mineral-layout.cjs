const assert = require('node:assert/strict');
const { TerrainMatrix } = require('screeps-server-mockup');
const { addCreep, stockedHome } = require('./private-stocked-home.cjs');

module.exports = async function verifyMineralLayout(server, bot, home) {
    const { world } = server;
    const { db, env } = server.common.storage;
    const terrain = new TerrainMatrix();
    for (let y = 0; y < 50; y++) {
        for (let x = 0; x < 50; x++) {
            const edge = x === 0 || y === 0 || x === 49 || y === 49;
            const ring = Math.max(Math.abs(x - 33), Math.abs(y - 35)) === 1;
            terrain.set(x, y, edge || (ring && (x !== 34 || y !== 36)) ? 'wall' : 'plain');
        }
    }
    await world.setTerrain(home, terrain);
    const creeps = await stockedHome(server, bot, home);
    await world.addRoomObject(home, 'mineral', 33, 35, { mineralType: 'H', mineralAmount: 6000, density: 3 });
    const mineral = (await world.roomObjects(home)).find((o) => o.type === 'mineral');
    await addCreep(world, home, bot.id, 'mineral-site-builder', 35, 36,
        [...Array(12).fill('work'), ...Array(20).fill('carry'), ...Array(12).fill('move')],
        { store: { energy: 1000 } });
    creeps['mineral-site-builder'] = { colony: { role: 'worker', home, working: true } };
    await env.set(env.keys.MEMORY + bot.id, JSON.stringify({
        creeps,
        colony: {
            strategy: { active: 'develop', custom: {}, overrides: {}, rooms: {
                [home]: { scout: false, trade: false, specialists: false, workers: 2, buildSites: 3 }
            } },
            intel: {}, operations: {}, boosts: {},
            rooms: { [home]: {
                healthySince: -100, surplusSince: -100,
                layout: { cells: [{ type: 'spawn', x: 25, y: 25 }, { type: 'storage', x: 24, y: 25 }] }
            } }
        }
    }));
    const isStand = (o) => o.x === 34 && o.y === 36;
    const evidence = {};
    await server.start();
    for (let tick = 1; tick <= 420; tick++) {
        await server.tick();
        const memory = JSON.parse(await bot.memory);
        const state = memory.colony.rooms[home];
        const site = state.mineralSites?.[mineral._id];
        const objects = await world.roomObjects(home);
        if (site) {
            evidence.selected ||= tick;
            assert.deepEqual(site, { x: 34, y: 36 });
            assert.ok(state.layout.cells.some((c) => c.type === 'extractor' && c.x === 33 && c.y === 35));
            assert.equal(memory.colony.strategy.rooms[home].mineralStand, undefined);
        }
        if (objects.some((o) => o.type === 'constructionSite' && o.structureType === 'container' && isStand(o))) {
            evidence.siteOpened ||= tick;
            if (evidence.removed) {
                evidence.rebuildOpened = tick;
                assert.ok(site);
                console.log(JSON.stringify({ home, site, evidence }));
                return;
            }
        }
        const box = objects.find((o) => o.type === 'container' && isStand(o));
        if (box && !evidence.removed) {
            evidence.built = tick;
            // A sandbox loss tests that the saved pad drives reconstruction.
            await db['rooms.objects'].removeWhere({ room: home, _id: box._id });
            evidence.removed = tick;
        }
    }
    const memory = JSON.parse(await bot.memory);
    assert.fail('Mineral layout acceptance incomplete: ' + JSON.stringify({
        evidence, summary: memory.colony.rooms[home].summary.mineral,
        construction: memory.colony.rooms[home].summary.planning?.construction,
        builder: memory.creeps['mineral-site-builder']?.colony?.task
    }));
};

const assert = require('node:assert/strict');
const { TerrainMatrix } = require('screeps-server-mockup');

module.exports = async function fortifyTrial(server, bot, room) {
    const { world } = server;
    const { db, env } = server.common.storage;
    const terrain = new TerrainMatrix();
    const lane = new Set(['20,0', '20,1', '20,2', '19,3', '18,4', '17,5']);
    const flank = (x, y) => x >= 23 && x <= 25 && y >= 0 && y <= 3;
    const work = (x, y) => x >= 8 && x <= 26 && y >= 5 && y <= 44;
    const walkable = (x, y) => flank(x, y) || work(x, y) || lane.has(x + ',' + y);
    for (let y = 0; y < 50; y++)
        for (let x = 0; x < 50; x++) terrain.set(x, y, walkable(x, y) ? 'plain' : 'wall');
    await world.setTerrain(room, terrain);
    await db['rooms.objects'].update({ room, type: 'controller' }, { $set: { level: 4, downgradeTime: 40000 } });
    await world.addRoomObject(room, 'tower', 16, 9, {
        user: bot.id, store: { energy: 1000 }, storeCapacityResource: { energy: 1000 }, hits: 3000, hitsMax: 3000
    });
    await world.addRoomObject(room, 'storage', 22, 7, {
        user: bot.id, store: { energy: 20000 }, storeCapacity: 1000000, hits: 10000, hitsMax: 10000
    });
    await world.addRoomObject(room, 'creep', 20, 5, {
        user: bot.id, name: 'fortify-worker', store: { energy: 50 }, storeCapacity: 50,
        body: ['work', 'carry', 'move'].map((type) => ({ type, hits: 100 })),
        ageTime: 1500, hits: 300, hitsMax: 300, fatigue: 0
    });
    await env.set(env.keys.MEMORY + bot.id, JSON.stringify({
        creeps: { 'fortify-worker': { colony: { role: 'worker', home: room, working: true } } },
        colony: {
            strategy: { active: 'develop', custom: {}, overrides: {}, rooms: {
                [room]: { industry: false, trade: false, scout: false, workers: 1, buildSites: 0,
                    perimeterDefense: 'seal', rampartMaintenance: 'targeted' }
            } },
            rooms: { [room]: { layout: { cells: [
                { type: 'spawn', x: 25, y: 25 }, { type: 'storage', x: 22, y: 7 }, { type: 'tower', x: 16, y: 9 }
            ] } } },
            intel: {}, operations: {}, boosts: {}
        }
    }));
    const where = JSON.stringify(room);
    const planned = ['20,2', '23,2', '24,2', '25,2'];
    const point = (o) => o.x + ',' + o.y;
    const stats = {};
    await server.start();
    for (let tick = 1; tick <= 450; tick++) {
        await server.tick();
        const state = JSON.parse(await bot.memory).colony.rooms[room];
        const perimeter = state.summary.planning?.perimeter;
        const plan = state.layout.perimeterPlan;
        if (tick === 1) {
            assert.equal(perimeter.ramparts, 1);
            assert.deepEqual(plan.cut, [2 * 50 + 20]);
            stats.minimum = tick;
            await bot.console('Colony.set("perimeterRampartLimit",4,' + where + ');' +
                'Colony.set("perimeterExtraRamparts",0,' + where + ');Colony.set("perimeterDefense","fortify",' + where + ');');
        }
        if (plan?.mode === 'fortify' && !stats.relocated) {
            assert.deepEqual(plan.cut, [3 * 50 + 19]);
            assert.equal(perimeter.threat.attackSlots, 2);
            assert.equal(perimeter.threat.healSlots, 3);
            stats.relocated = tick;
            await bot.console('Colony.set("perimeterExtraRamparts",3,' + where + ');Colony.set("buildSites",3,' + where + ');');
        }
        if (perimeter?.threat?.supplementalRamparts === 3) {
            assert.deepEqual(plan.cut, [2 * 50 + 20, 2 * 50 + 23, 2 * 50 + 24, 2 * 50 + 25]);
            assert.equal(perimeter.threat.withinLimits, true);
            stats.reinforced ||= tick;
        }
        if (!stats.reinforced) continue;
        const objects = await world.roomObjects(room);
        const ramparts = objects.filter((o) => o.type === 'rampart' && o.user === bot.id &&
            !o.isPublic && o.hits > 0 && planned.includes(point(o)));
        if (!stats.coreBuilt && ramparts.some((o) => point(o) === planned[0])) stats.coreBuilt = tick;
        if (!stats.screenBuilt && ramparts.some((o) => point(o) !== planned[0])) stats.screenBuilt = tick;
        if (perimeter.state !== 'sealed') continue;

        assert.equal(perimeter.missing, 0);
        assert.equal(ramparts.length, 4);
        assert.ok(stats.coreBuilt <= stats.screenBuilt);
        assert.ok(ramparts.every((o) => state.layout.perimeterRamparts.includes(o._id)));
        const blocked = new Set(ramparts.map(point));
        const reachable = new Set();
        const queue = [[20, 0], [23, 0], [24, 0], [25, 0]];
        for (const [x, y] of queue) {
            const k = x + ',' + y;
            if (reachable.has(k) || blocked.has(k) || !walkable(x, y)) continue;
            reachable.add(k);
            for (let dy = -1; dy <= 1; dy++)
                for (let dx = -1; dx <= 1; dx++)
                    if (dx || dy) queue.push([x + dx, y + dy]);
        }
        assert.ok(!reachable.has('18,5') && !reachable.has('23,3'), 'built gates close both approaches');
        const attacking = [...reachable].filter((k) => {
            const [x, y] = k.split(',').map(Number);
            return y > 0 && Math.max(Math.abs(x - 20), Math.abs(y - 2)) <= 3;
        });
        assert.deepEqual(attacking.sort(), ['20,1', '23,1']);
        console.log(JSON.stringify({ ...stats, sealed: tick, cut: ramparts.map(point).sort(), perimeter }));
        return;
    }
    const last = JSON.parse(await bot.memory).colony.rooms[room];
    assert.fail('Fortification did not finish: ' + JSON.stringify({ stats, planning: last.summary.planning }));
};

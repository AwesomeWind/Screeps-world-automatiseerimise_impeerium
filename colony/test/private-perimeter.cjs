const assert = require('node:assert/strict');
const { TerrainMatrix } = require('screeps-server-mockup');

module.exports = async function perimeterTrial(server, bot, room, includePocket = false) {
    const { world } = server;
    const { db, env } = server.common.storage;
    const terrain = new TerrainMatrix();
    for (let y = 0; y < 50; y++)
        for (let x = 0; x < 50; x++)
            terrain.set(x, y, x >= 5 && x <= 44 && y >= 5 && y <= 44 ? 'plain' : 'wall');
    const north = [[19, 0], [20, 1], [21, 2], [22, 3], [23, 4], [24, 5]];
    const east = [[49, 20], [48, 20], [47, 20], [46, 20], [45, 20], [44, 20]];
    const pocket = includePocket ? [[7, 0], [7, 1], [7, 2], [7, 3], [7, 4], [7, 5], [7, 6], [8, 6]] : [];
    const pocketBox = (x, y) => includePocket && x >= 6 && x <= 9 && y >= 5 && y <= 8;
    if (includePocket) {
        for (let y = 5; y <= 8; y++)
            for (let x = 6; x <= 9; x++) terrain.set(x, y, 'wall');
    }
    for (const [x, y] of [...north, ...east, ...pocket]) terrain.set(x, y, 'plain');
    await world.setTerrain(room, terrain);
    await db['rooms.objects'].update({ room, type: 'controller' }, { $set: { level: 4, downgradeTime: 40000 } });
    for (const [x, y] of north.slice(2, 5))
        await world.addRoomObject(room, 'road', x, y, { hits: 5000, hitsMax: 5000, nextDecayTime: 10000 });
    await world.addRoomObject(room, 'rampart', 47, 20, {
        user: bot.id, hits: 50000, hitsMax: 3000000, nextDecayTime: 10000
    });
    await world.addRoomObject(room, 'storage', 24, 24, {
        user: bot.id, store: { energy: 20000 }, storeCapacity: 1000000, hits: 10000, hitsMax: 10000
    });
    await world.addRoomObject(room, 'creep', 22, 5, {
        user: bot.id, name: 'perimeter-worker', store: { energy: 50 }, storeCapacity: 50,
        body: ['work', 'carry', 'move'].map((type) => ({ type, hits: 100 })),
        ageTime: 1500, hits: 300, hitsMax: 300, fatigue: 0
    });
    await world.addRoomObject(room, 'creep', 24, 25, {
        user: bot.id, name: 'perimeter-hauler', store: {}, storeCapacity: 50,
        body: ['carry', 'move'].map((type) => ({ type, hits: 100 })),
        ageTime: 1500, hits: 200, hitsMax: 200, fatigue: 0
    });
    await env.set(env.keys.MEMORY + bot.id, JSON.stringify({
        creeps: {
            'perimeter-worker': { colony: { role: 'worker', home: room, working: true } },
            'perimeter-hauler': { colony: { role: 'hauler', home: room } }
        },
        colony: {
            strategy: { active: 'develop', custom: {}, overrides: {}, rooms: {
                [room]: { industry: false, trade: false, scout: false, workers: 1, buildSites: 3,
                    fortifyEarly: true, rampartMaintenance: 'targeted' }
            } },
            rooms: {
                [room]: { layout: { cells: [
                    { type: 'spawn', x: 25, y: 25 }, { type: 'storage', x: 24, y: 24 }
                ] } }
            }, intel: {}, operations: {}, boosts: {}
        }
    }));
    const where = JSON.stringify(room);
    const onNorth = (o) => north.slice(2, 5).some(([x, y]) => o.x === x && o.y === y);
    const data = {};
    function reach(blocked) {
        const exits = [north[0], east[0], ...pocket.slice(0, 1)];
        const allowed = new Set([...north, ...east, ...pocket].map(([x, y]) => x + ',' + y));
        const workArea = (x, y) => x >= 5 && x <= 44 && y >= 5 && y <= 44 && !pocketBox(x, y);
        const result = { inside: false, pocket: false };
        const visited = new Set(exits.map(([x, y]) => x + ',' + y));
        for (const [x, y] of exits) {
            result.inside ||= workArea(x, y);
            result.pocket ||= pocketBox(x, y);
            for (let dy = -1; dy <= 1; dy++) {
                for (let dx = -1; dx <= 1; dx++) {
                    const xx = x + dx, yy = y + dy;
                    const k = xx + ',' + yy;
                    if (blocked.has(k) || visited.has(k) ||
                        (!allowed.has(k) && !workArea(xx, yy))) continue;
                    visited.add(k);
                    exits.push([xx, yy]);
                }
            }
        }
        return result;
    }
    await server.start();
    for (let i = 1; i <= 180; i++) {
        await server.tick();
        const state = JSON.parse(await bot.memory).colony.rooms[room];
        const perimeter = state.summary.planning?.perimeter;
        if (i === 1) {
            assert.equal(perimeter.state, 'off');
            assert.ok(!state.layout.cells.some((p) => p.type === 'rampart' && onNorth(p)));
            await bot.console('Colony.set("perimeterRampartLimit",1,' + where + ');Colony.set("perimeterDefense","seal",' + where + ');');
        }
        if (perimeter?.state === 'over_budget' && !data.budget) {
            assert.equal(perimeter.ramparts, 2);
            assert.ok(!state.layout.cells.some((p) => p.type === 'rampart' && onNorth(p)));
            data.budget = i;
            await bot.console('Colony.set("perimeterRampartLimit",2,' + where + ');');
        }
        if (perimeter?.state === 'building') {
            assert.ok(data.budget);
            data.planned ||= i;
            assert.equal(perimeter.missing, 1);
        }
        if (perimeter?.state === 'sealed') {
            const objects = await world.roomObjects(room);
            const cut = objects.filter((o) => o.type === 'rampart' && !o.isPublic &&
                (onNorth(o) || (o.x === 47 && o.y === 20)));
            assert.equal(cut.length, 2);
            assert.ok(cut.some(onNorth));
            const newGate = cut.find(onNorth);
            assert.ok(objects.some((o) => o.type === 'road' && o.x === newGate.x && o.y === newGate.y));
            assert.ok(cut.every((o) => state.layout.perimeterRamparts.includes(o._id)));
            assert.equal(perimeter.missing, 0);
            const outsideReach = reach(new Set(cut.map((o) => o.x + ',' + o.y)));
            assert.equal(outsideReach.inside, false);
            assert.equal(outsideReach.pocket, includePocket, 'the isolated pocket stays open');
            assert.equal(reach(new Set()).inside, true);
            if (includePocket) {
                assert.ok(!state.layout.cells.some((p) =>
                    p.type === 'rampart' && pocket.some(([x, y]) => x === p.x && y === p.y)
                ));
                data.pocketReachable = outsideReach.pocket;
            }
            assert.ok(data.planned);
            console.log(JSON.stringify({ ...data, sealed: i, cut: cut.map((o) => [o.x, o.y]), perimeter }));
            return;
        }
    }
    assert.fail('No closed perimeter: ' + JSON.stringify(JSON.parse(await bot.memory).colony.rooms[room].summary.planning));
};

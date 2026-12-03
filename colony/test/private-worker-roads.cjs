const assert = require('node:assert/strict');
const { performance } = require('node:perf_hooks');

module.exports = async function roads(server, bot, room, lowBudget=false) {
    const { db, env } = server.common.storage,
        world = server.world,
        C = server.common.configManager.config.common.constants;
    const add = (type, x, y, props) => world.addRoomObject(room, type, x, y, props);
    await db['rooms.objects'].update(
        { room, type: 'controller' },
        { $set: { x: 11, y: 26, level: 2, downgradeTime: 3250 } }
    );
    await db['rooms.objects'].update({ room, type: 'source' }, { $set: { x: 36, y: 25 } });
    const owner = { user: bot.id, hits: 1000, hitsMax: 1000 };
    for (let i = 0; i < 5; i++)
        await add('extension', 25 + i, 28, {
            ...owner,
            store: { energy: 50 },
            storeCapacityResource: { energy: 50 }
        });
    const bin = { hits: 250000, hitsMax: 250000, nextDecayTime: 1000, storeCapacity: 2000 };
    await add('container', 35, 25, { ...bin, store: { energy: 1800 } });
    await add('container', 26, 25, { ...bin, store: { energy: 1600 } });
    if (!lowBudget) await add('constructionSite', 10, 22, {
        user: bot.id,
        structureType: 'container',
        progress: 0,
        progressTotal: 5000
    });
    const memories = {};
    const rooms = {};
    if(lowBudget){
        const heat={};
        for(let x=21;x<=25;x++)for(let y=23;y<=27;y++)heat[x*50+y]={build:5,controller:5,last:0};
        rooms[room]={layout:{cells:[]},workerRoads:{since:-300,heat,segment:[],allowance:6.5,
            window:{start:0,road:0,otherBuild:0,upgrade:0,delivered:0,trips:{}}}};
    }
    for (const [name, role, x, y, w, c, m] of [
        ['worker-a', 'worker', 25, 24, 3, 2, 2],
        ['worker-b', 'worker', 26, 24, 3, 2, 2],
        ['worker-c', 'worker', 27, 24, 3, 2, 2],
        ['miner', 'miner', 35, 25, 5, 1, 1],
        ['hauler-a', 'hauler', 34, 25, 0, 4, 4]
    ]) {
        const body = [...Array(w).fill('work'), ...Array(c).fill('carry'), ...Array(m).fill('move')].map(
            (type) => ({ type, hits: 100 })
        );
        await add('creep', x, y, {
            user: bot.id,
            name,
            body,
            store: {},
            storeCapacity: c * 50,
            ageTime: 1450,
            hits: body.length * 100,
            hitsMax: body.length * 100,
            fatigue: 0
        });
        memories[name] = { colony: { role, home: room } };
    }
    await env.set(
        env.keys.MEMORY + bot.id,
        JSON.stringify({
            creeps: memories,
            colony: {
                rooms,
                intel: {},
                operations: {},
                boosts: {},
                strategy: {
                    active: 'develop',
                    rooms: {},
                    custom: {},
                    overrides: { workers: 3, scout: false, industry: false, trade: false }
                }
            }
        })
    );
    await server.start();
    if(lowBudget){
        let placed;
        for(let tick=1;tick<=300;tick++){
            await server.tick();
            const data=await world.roomObjects(room);
            if(data.some(o=>o.type==='constructionSite' && o.structureType==='road'))placed ||= tick;
            if(data.some(o=>o.type==='road')){
                assert.ok(placed && placed<=51);
                console.log(JSON.stringify({placed,completed:tick}));return;
            }
        }
        assert.fail('Low construction volume prevented first shared road');
    }
    const stats = { road: 0, otherBuild: 0, upgrade: 0, delivered: 0, trips: {}, builtRoads: 0 };
    const tracks = new Map();
    const phases = [];
    const start = performance.now();
    let engineMs = 0;
    for (let tick = 1; tick <= 2100; tick++) {
        const at = performance.now();
        await server.tick();
        engineMs += performance.now() - at;
        const [data, raw] = await Promise.all([
            world.roomObjects(room),
            env.hget(env.keys.ROOM_EVENT_LOG, room)
        ]);
        const ids = new Map(data.map((o) => [String(o._id), o]));
        for (const e of JSON.parse(raw || '[]')) {
            const from = ids.get(String(e.objectId));
            if (
                e.event === C.EVENT_TRANSFER &&
                from?.name?.startsWith('hauler') &&
                e.data.resourceType === 'energy'
            )
                stats.delivered += e.data.amount;
            if (e.event !== C.EVENT_BUILD && e.event !== C.EVENT_UPGRADE_CONTROLLER) continue;
            const kind =
                e.event === C.EVENT_UPGRADE_CONTROLLER
                    ? 'upgrade'
                    : e.data.structureType === 'road'
                      ? 'road'
                      : 'otherBuild';
            stats[kind] += e.data.amount;
            if (!from?.name?.startsWith('worker')) continue;
            let track = tracks.get(from.name) || {};
            const target =
                e.event === C.EVENT_UPGRADE_CONTROLLER
                    ? String(data.find((o) => o.type === 'controller')._id)
                    : e.data.targetId;
            if (
                track.trip &&
                track.job === target &&
                track.trip.moved &&
                track.trip.refilled &&
                kind !== 'road'
            ) {
                const list = (stats.trips[kind] ||= []);
                list.push(tick - track.trip.start);
            }
            track.trip = null;
            track.job = target;
            tracks.set(from.name, track);
        }
        for (const u of data) {
            const t = tracks.get(u.name);
            if (!t?.job) continue;
            if (!u.store.energy && !t.trip) t.trip = { start: tick, x: u.x, y: u.y };
            if (t.trip) {
                if (u.x !== t.trip.x || u.y !== t.trip.y) t.trip.moved = true;
                if (u.store.energy > 0) t.trip.refilled = true;
            }
        }
        if (tick % 100 === 0) {
            const errors = (await bot.newNotifications).filter((n) => /Error:|timed out/.test(n.message));
            assert.deepEqual(errors, []);
            assert.equal(data.find((o) => o.type === 'controller').user, bot.id);
        }
        if (tick % 300 === 0) {
            const mem = JSON.parse(await bot.memory);
            phases.push({
                tick,
                road: stats.road,
                build: stats.otherBuild,
                delivered: stats.delivered,
                workers: data
                    .filter((o) => o.name?.startsWith('worker'))
                    .map((o) => {
                        const t = mem.creeps[o.name]?.colony?.task,
                            goal = ids.get(t?.target);
                        return [o.x, o.y, o.store.energy, t?.method, t?.result, goal?.x, goal?.y, t?.tick];
                    }),
                sites: data
                    .filter((o) => o.type === 'constructionSite')
                    .map((o) => [o.structureType, o.x, o.y, o.progress]),
                profile: mem.colony.rooms[room].summary.workerRoads?.lastWindow
            });
        }
        if (tick === 2100) {
            stats.roadTiles = data.filter((o) => o.type === 'road').map((o) => [o.x, o.y]);
            stats.builtRoads = stats.roadTiles.length;
            const rm = JSON.parse(await bot.memory).colony.rooms[room];
            stats.selected = rm.workerRoads?.segment;
        }
    }
    const elapsed = performance.now() - start;
    // Measure the roads each bot actually finished. Remove fixture traffic after the economic trial;
    // both road networks see the same worker, full outbound load, empty return and work range.
    const walk = {};
    for (const [kind, x, y] of [
        ['controller', 11, 26],
        ['project', 10, 22]
    ]) {
        await db['rooms.objects'].removeWhere({ room, type: 'creep', user: bot.id });
        await world.addRoomObject(room, 'creep', 26, 25, {
            user: bot.id,
            name: 'probe',
            body: ['work', 'work', 'work', 'carry', 'carry', 'move', 'move'].map((type) => ({
                type,
                hits: 100
            })),
            store: { energy: 100 },
            storeCapacity: 100,
            ageTime: 3500,
            hits: 700,
            hitsMax: 700,
            fatigue: 0
        });
        const mem = JSON.parse(await bot.memory);
        mem.roadProbe = { room, x, y };
        await env.set(env.keys.MEMORY + bot.id, JSON.stringify(mem));
        for (let i = 0; i < 300; i++) {
            await server.tick();
            const s = JSON.parse(await bot.memory).roadProbe;
            if (s.end) {
                walk[kind] = { out: s.arrival - s.start, back: s.end - s.arrival, total: s.end - s.start };
                break;
            }
        }
        assert.ok(walk[kind], 'probe must return from ' + kind);
    }
    const results = Object.fromEntries(
        Object.entries(stats.trips).map(([k, v]) => [
            k,
            { n: v.length, mean: v.reduce((a, b) => a + b, 0) / v.length }
        ])
    );
    console.log(
        JSON.stringify({
            ...stats,
            trips: results,
            walk,
            phases: process.env.COLONY_ROAD_TRACE ? phases : undefined,
            ticks: 2100,
            seconds: elapsed / 1000,
            ticksPerSecond: 2100000 / elapsed,
            engineMsPerTick: engineMs / 2100
        })
    );
};

module.exports.probe = function probe() {
    const s = Memory.roadProbe,
        c = Game.creeps.probe;
    if (!c || s.end) return;
    s.start ||= Game.time;
    const goal = new RoomPosition(s.x, s.y, s.room),
        hub = new RoomPosition(26, 25, s.room);
    if (!s.arrival) {
        if (c.pos.getRangeTo(goal) > 3) return c.moveTo(goal, { range: 3, reusePath: 20 });
        s.arrival = Game.time;
        c.drop(RESOURCE_ENERGY);
    }
    if (c.pos.isEqualTo(hub)) s.end = Game.time;
    else c.moveTo(hub, { range: 0, reusePath: 20 });
};

const fs = require('node:fs');
const assert = require('node:assert/strict');
const { performance } = require('node:perf_hooks');
const { createHash } = require('node:crypto');
const { TerrainMatrix } = require('screeps-server-mockup');

// Independent of the bot: check every previously paved hub-to-service distance, including diagonal edges.
function distances(objects) {
    const range = (a, b) => Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y));
    const result = {};
    for (const hub of objects.filter((o) => ['spawn', 'storage'].includes(o.type))) {
        const roads = new Set(objects.filter((o) => o.type === 'road'));
        const queue = [hub],
            distance = new Map([[hub, 0]]);
        for (const point of queue) {
            for (const road of roads) {
                if (range(point, road) > 1) continue;
                roads.delete(road);
                distance.set(road, distance.get(point) + 1);
                queue.push(road);
            }
        }
        for (const target of objects) {
            if (
                ![
                    'source',
                    'mineral',
                    'controller',
                    'container',
                    'spawn',
                    'storage',
                    'terminal',
                    'extension',
                    'link',
                    'tower',
                    'factory',
                    'lab'
                ].includes(target.type)
            )
                continue;
            const point = queue.find((p) => range(p, target) <= (target.type === 'controller' ? 3 : 1));
            if (point) result[hub._id + '/' + target._id] = distance.get(point);
        }
    }
    return result;
}

module.exports = async function replica(server, bundle, file, ticks, variant) {
    const snap = JSON.parse(fs.readFileSync(file, 'utf8')),
        world = server.world,
        { db, env } = server.common.storage;
    const names = Object.keys(snap.rooms),
        home = names[0];
    const lifecycle = ['lifecycle', 'lifecycle-observe', 'lifecycle-actions', 'lifecycle-feed'].includes(
        variant
    )
        ? require('./private-lifecycle.cjs')(server, snap, variant)
        : null;
    const linkReplan = variant === 'link-replan' ? require('./private-link-replan.cjs')(server, snap, home) : null;
    const linkBlueprint = ['link-blueprint', 'link-blueprint-baseline'].includes(variant)
        ? require('./private-link-blueprint.cjs')(server, snap, home, variant === 'link-blueprint') : null;
    const linkTrim = ['link-trim', 'link-auto-trim'].includes(variant)
        ? require('./private-link-trim.cjs')(server, snap, home, variant === 'link-auto-trim')
        : null;
    const cleanup = ['autonomous-cleanup', 'autonomous-cleanup-hold'].includes(variant)
        ? require('./private-autonomous-cleanup.cjs')(server, snap, home, variant.endsWith('-hold'), distances)
        : null;
    const rampartBudget = ['rampart-baseline', 'rampart-targeted', 'rampart-thick'].includes(variant)
        ? require('./private-rampart-budget.cjs')(snap, home, variant, ticks)
        : null;
    const specialists = process.env.REPLICA_SPECIALISTS
        ? require('./private-specialists.cjs')(db, snap, home, process.env.REPLICA_SPECIALISTS)
        : null;
    const procurement = ['procurement-observe', 'procurement-buy'].includes(variant)
        ? require('./private-procurement.cjs')(server, snap, home, variant)
        : null;
    const revenue = ['revenue', 'revenue-baseline'].includes(variant)
        ? require('./private-revenue.cjs')(server, snap, home, variant === 'revenue')
        : null;
    const knownCreeps = new Set(
        Object.values(snap.rooms).flatMap((r) =>
            r.objects.filter((o) => o.type === 'creep').map((o) => o._id)
        )
    );
    for (const n of names) {
        await world.addRoom(n);
        await world.setTerrain(n, TerrainMatrix.unserialize(snap.rooms[n].terrain));
    }
    const first = snap.rooms[home].objects.find((x) => x.type === 'controller');
    const owner = first.user;
    const care =
        ['care-peace', 'care-routine', 'care-income', 'care-threat', 'care-blocked'].includes(variant) &&
        require('./private-controller-care.cjs')(server, snap, home, variant.slice(5));
    let weakSource, weakMiner;
    const handover = {};
    if (variant === 'weak-miner') {
        const objects = snap.rooms[home].objects;
        weakSource = objects.find(
            (s) =>
                s.type === 'source' &&
                objects.some(
                    (l) => l.type === 'link' && Math.max(Math.abs(l.x - s.x), Math.abs(l.y - s.y)) <= 1
                )
        )._id;
        weakMiner = objects.find(
            (c) => c.type === 'creep' && snap.creeps[c.name]?.colony.source === weakSource
        );
        assert.ok(weakMiner);
        weakMiner.body = ['work', 'work', 'carry', 'move'].map((type) => ({ type, hits: 100 }));
        Object.assign(weakMiner, { hits: 400, hitsMax: 400, storeCapacity: 50, ageTime: snap.end + 1200 });
        weakMiner.store.energy = Math.min(50, weakMiner.store.energy || 0);
    } else if (variant === 'retire-roads') {
        // Avoid generating trips to repair the very roads under observation. Keep normal freight running.
        for (const road of snap.rooms.W49N42.objects.filter((o) => o.type === 'road')) {
            road.hits = road.hitsMax;
            road.nextDecayTime = snap.end + ticks + 1;
        }
    } else if (variant === 'parallel-gap' || variant === 'bridge-gap') {
        // Remove only from the isolated input copy. Retain either one or zero of the seven parallel tiles.
        const side = snap.rooms.W49N42;
        const gap = new Set(Array.from({ length: 7 }, (_, i) => 1732 + 49 * i));
        if (variant === 'parallel-gap') gap.delete(1879);
        const count = side.objects.length;
        side.objects = side.objects.filter((o) => o.type !== 'road' || !gap.has(o.x * 50 + o.y));
        assert.equal(count - side.objects.length, gap.size);
        for (const k of gap)
            side.memory.traffic[k] = { visits: 100, last: snap.end, usefulVisits: 8, usefulSince: snap.end };
    } else
        assert.ok(
            !variant ||
                variant === 'rcl3' ||
                variant === 'retire-roads' ||
                variant === 'remove-roads' ||
                lifecycle ||
                procurement ||
                revenue ||
                linkReplan ||
                rampartBudget ||
                linkTrim ||
                cleanup ||
                care,
            'Unknown replica variant'
        );
    const taskAlert =
        process.env.REPLICA_TASK_ALERT === '1'
            ? require('./private-task-alert.cjs')(db, snap, names[1])
            : null;
    const target = names[1],
        race = variant === 'rcl3';
    if (race) assert.equal(snap.rooms[target].objects.find((o) => o.type === 'controller').level, 2);
    await world.addRoomObject(home, 'controller', first.x, first.y, { level: 0 });
    const bot = await world.addBot({
        username: 'replica',
        room: home,
        x: 25,
        y: 25,
        cpu: snap.cpu,
        gcl: snap.gcl,
        modules: { main: bundle }
    });
    const rooms = {},
        metrics = {};
    for (const n of names) {
        await db['rooms.objects'].removeWhere({ room: n });
        await db.rooms.update({ _id: n }, { $set: { active: true } });
        for (const o of snap.rooms[n].objects) {
            if (o.user === owner) o.user = bot.id;
            await db['rooms.objects'].insert(o);
        }
        rooms[n] = snap.rooms[n].memory;
        const readback = await world.roomObjects(n);
        assert.equal(readback.length, snap.rooms[n].objects.length);
        assert.equal(readback.find((o) => o.type === 'controller').user, bot.id);
        metrics[n] = {
            harvest: 0,
            sent: 0,
            received: 0,
            minedToLink: 0,
            linkToStorage: 0,
            build: 0,
            upgrade: 0,
            repairEnergy: 0,
            roadBuild: 0,
            hauling: 0,
            haulMoves: 0,
            emptyMoves: 0,
            hauledToStorage: 0,
            hauledToTerminal: 0,
            carrierTicks: 0,
            loadedTicks: 0,
            loadedStalls: 0,
            loadedFatigue: 0,
            roadRepair: 0,
            spawnEnergy: 0,
            workers: {},
            sourceHarvest: {},
            sourceUnstaffed: {},
            samples: [],
            missingMiner: 0,
            missingHauler: 0,
            reserveTicks: 0,
            firstReserve: null,
            storageStart: readback.find((o) => o.type === 'storage')?.store.energy || 0
        };
    }
    // Outside rooms, account services and the official order book are outside this two-room fixture.
    for (const n of names)
        Object.assign((snap.strategy.rooms[n] ||= {}), {
            ...(variant === 'retire-roads' ? { retireRoads: true } : {}),
            ...(variant === 'remove-roads' ? { roadRemoval: 'remove' } : {}),
            ...(linkTrim || linkReplan || lifecycle || variant === 'remove-roads' ? { linkLifecycle: 'observe' } : {}),
            ...(process.env.REPLICA_LOCAL_TASKS ? { localTasks: process.env.REPLICA_LOCAL_TASKS } : {}),
            scout: false,
            raidLimit: 0,
            remoteLimit: 0,
            colonyLimit: 0,
            trade: false
        });
    if (specialists) specialists.setup();
    if (lifecycle) await lifecycle.setup(bot);
    if (procurement) await procurement.setup(bot);
    if (revenue) await revenue.setup(bot);
    const extraFile = process.env.REPLICA_MEMORY_EXTRA;
    const extra = extraFile ? JSON.parse(fs.readFileSync(extraFile, 'utf8')) : {};
    if (['colony', 'creeps'].some((key) => Object.hasOwn(extra, key)))
        throw Error('Cannot override replica state');
    const cpuCapture = process.env.REPLICA_CPU_CAPTURE === '1' ? [] : null;
    await env.set(env.keys.GAMETIME, snap.end);
    await env.set(
        env.keys.MEMORY + bot.id,
        JSON.stringify({
            ...extra,
            creeps: snap.creeps,
            colony: {
                rooms,
                strategy: snap.strategy,
                intel: {},
                operations: {},
                boosts: {},
                priceRules: procurement?.rules
            }
        })
    );
    await server.start();
    const C = server.common.configManager.config.common.constants,
        cargo = new Map(),
        start = performance.now();
    let milestone = null,
        workerTicks = 0,
        upgradeWorkerTicks = 0;
    let finalUpgraders = [];
    const roadIds = new Set(
        names.flatMap((n) => snap.rooms[n].objects.filter((o) => o.type === 'road').map((o) => o._id))
    );
    const lastHaul = new Map();
    const warehouseCargo = process.env.REPLICA_HAUL_TRACE === '1' ? new Map() : null;
    let retirement;
    if (variant === 'retire-roads') assert.ok(ticks >= 3300);
    for (let i = 1; i <= ticks; i++) {
        if (cleanup) await cleanup.before(i);
        if (care) await care.before(i);
        if (specialists) await specialists.before(i, bot);
        if (taskAlert) await taskAlert.before(i, bot);
        if (variant === 'retire-roads' && i === 3151) {
            const state = JSON.parse(await bot.memory).colony.rooms[target];
            const eligible = state.roadAudit.retiring;
            assert.ok(eligible.length, 'no quiet road: ' + JSON.stringify(state.roadAudit));
            const objects = await world.roomObjects(target);
            const probe = objects.find((o) => o.type === 'road' && eligible.includes(o.x * 50 + o.y));
            assert.ok(probe);
            retirement = {
                x: probe.x,
                y: probe.y,
                eligible: eligible.length,
                protected: state.network.protectedTiles
            };
            await db['rooms.objects'].update(
                { _id: probe._id },
                { $set: { hits: 1, nextDecayTime: snap.end + i + 35 } }
            );
        }
        await server.tick();
        if (lifecycle) await lifecycle.sample(i, bot);
        if (linkReplan) await linkReplan.sample(i, bot);
        if (linkBlueprint) await linkBlueprint.sample(i, bot);
        if (linkTrim) await linkTrim.sample(i, bot);
        if (cleanup) await cleanup.sample(i, bot);
        // Sample both rooms in two RPCs after settlement. Static structures need no per-tick reread.
        const [samples, logs, cpuRow] = await Promise.all([
            db['rooms.objects'].find({
                room: { $in: names },
                type: {
                    $in: [
                        'creep',
                        'source',
                        'controller',
                        'container',
                        'link',
                        'storage',
                        'terminal',
                        ...(procurement ? ['lab', 'factory'] : []),
                        ...(rampartBudget ? ['rampart'] : [])
                    ]
                }
            }),
            env.hmget(env.keys.ROOM_EVENT_LOG, names),
            cpuCapture && db.users.findOne({ _id: bot.id })
        ]);
        if (cpuCapture) {
            assert.ok(Number.isFinite(cpuRow.lastUsedCpu), 'no native CPU sample');
            cpuCapture.push([i, cpuRow.lastUsedCpu, cpuRow.cpuAvailable]);
        }
        for (const [roomIndex, n] of names.entries()) {
            const objects = samples.filter((o) => o.room === n),
                raw = logs[roomIndex];
            const byId = new Map(objects.map((o) => [String(o._id), o])),
                m = metrics[n],
                ctrl = objects.find((o) => o.type === 'controller');
            assert.equal(ctrl?.user, bot.id, 'lost room ' + n);
            if (revenue && n === home) await revenue.sample(i, bot, objects, JSON.parse(raw || '[]'), C);
            if (procurement && n === home) {
                procurement.events(i, JSON.parse(raw || '[]'), C, byId);
                if (i % 5 === 0) procurement.sample(i, objects, JSON.parse(await bot.memory).colony);
            }
            if (lifecycle && n === home) lifecycle.events(i, JSON.parse(raw || '[]'), C, byId);
            if (linkReplan && n === home) linkReplan.events(i, JSON.parse(raw || '[]'), C, byId);
            if (linkBlueprint && n === linkBlueprint.roomName) linkBlueprint.events(i, objects, JSON.parse(raw || '[]'), C, byId);
            if (rampartBudget && n === home) rampartBudget.events(i, JSON.parse(raw || '[]'), C, objects, byId);
            if (linkTrim && n === home) linkTrim.events(i, JSON.parse(raw || '[]'), C);
            if (cleanup && n === home) cleanup.events(JSON.parse(raw || '[]'), C);
            if (specialists && n === home) {
                specialists.events(i, JSON.parse(raw || '[]'), C, byId);
                await specialists.observeSpawn(i, objects, bot);
                if (i % 10 === 0) specialists.sample(i, objects);
            }
            if (taskAlert && n === target) taskAlert.events(i, ctrl, JSON.parse(raw || '[]'), C, byId);
            if (care && n === home) await care.sample(i, ctrl, JSON.parse(raw || '[]'), bot);
            if (race && n === target) {
                assert.ok(ctrl.level >= 2, 'controller downgraded');
                if (ctrl.level >= 3) milestone = i;
                if (milestone)
                    finalUpgraders = JSON.parse(raw || '[]')
                        .filter((e) => e.event === C.EVENT_UPGRADE_CONTROLLER)
                        .map((e) => e.objectId);
            }
            const units = objects.filter((o) => o.type === 'creep' && !o.spawning && o.user === bot.id);
            for (const u of units) {
                if (!u.name.startsWith('hauler-')) continue;
                if (warehouseCargo && !snap.creeps[u.name] && u.storeCapacity >= 500) {
                    const bulk = (m.bulkHaulers ||= {});
                    bulk[u.name] ||= { capacity: u.storeCapacity, first: i };
                }
                m.carrierTicks++;
                const old = lastHaul.get(u._id);
                if (old?.tick === i - 1 && (old.x !== u.x || old.y !== u.y)) {
                    m.haulMoves++;
                    if (!old.energy && !u.store.energy) m.emptyMoves++;
                }
                if (old && old.tick === i - 1 && old.energy > 0) {
                    m.loadedTicks++;
                    if (old.fatigue > 0) m.loadedFatigue++;
                    if (old.x === u.x && old.y === u.y && old.energy === u.store.energy) m.loadedStalls++;
                }
                lastHaul.set(u._id, { tick: i, x: u.x, y: u.y, energy: u.store.energy, fatigue: u.fatigue });
            }
            const storage = objects.find((o) => o.type === 'storage');
            if (storage) {
                const terminal = samples.find((o) => o.room === n && o.type === 'terminal');
                const reserve =
                    snap.strategy.rooms[n]?.reserveEnergy ?? snap.strategy.overrides.reserveEnergy ?? 12000;
                if ((storage.store.energy || 0) + (terminal?.store.energy || 0) >= reserve) {
                    m.reserveTicks++;
                    m.firstReserve ??= i;
                }
            }
            if (race)
                for (const u of objects) {
                    if (u.type !== 'creep' || !u.spawning || u.user !== bot.id || knownCreeps.has(u._id))
                        continue;
                    knownCreeps.add(u._id);
                    m.spawnEnergy += u.body.reduce((n, p) => n + C.BODYPART_COST[p.type], 0);
                }
            if (race && n === target) workerTicks += units.filter((u) => u.name.startsWith('worker-')).length;
            const sources = objects.filter((o) => o.type === 'source');
            const near = (a, b) => Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y)) <= 1;
            for (const src of sources)
                if (!units.some((o) => o.name.startsWith('miner-') && near(o, src)))
                    m.sourceUnstaffed[src._id] = (m.sourceUnstaffed[src._id] || 0) + 1;
            if (i % 300 === 0)
                m.samples.push({
                    i,
                    storage: objects.find((o) => o.type === 'storage')?.store.energy || 0,
                    haulers: units.filter((o) => o.name.startsWith('hauler-')).length,
                    bins: sources.map(
                        (s) => objects.find((o) => o.type === 'container' && near(o, s))?.store.energy || 0
                    )
                });
            if (!units.some((o) => o.name.startsWith('miner-'))) m.missingMiner++;
            if (!units.some((o) => o.name.startsWith('hauler-'))) m.missingHauler++;
            for (const u of units.filter((o) => o.name.startsWith('worker-'))) {
                m.workers[u.name] ||= {
                    body: u.body.reduce((a, p) => ((a[p.type] = (a[p.type] || 0) + 1), a), {}),
                    first: i,
                    build: 0,
                    upgrade: 0,
                    repair: 0,
                    born: !snap.creeps[u.name]
                };
                m.workers[u.name].last = i;
            }
            for (const e of JSON.parse(raw || '[]')) {
                const a = byId.get(String(e.objectId)),
                    b = byId.get(String(e.data?.targetId)),
                    v = e.data?.amount || 0;
                if (e.event === C.EVENT_HARVEST && b?.type === 'source') {
                    m.harvest += v;
                    m.sourceHarvest[b._id] = (m.sourceHarvest[b._id] || 0) + v;
                    if (
                        weakSource === b._id &&
                        a?.name?.startsWith('miner-') &&
                        !snap.creeps[a.name] &&
                        a.body.filter((p) => p.type === 'work' && p.hits > 0).length === 5 &&
                        byId.has(weakMiner._id)
                    ) {
                        handover.arrived ||= i;
                        handover.name = a.name;
                    }
                }
                const w = m.workers[a?.name];
                if (e.event === C.EVENT_BUILD) {
                    m.build += v;
                    if (e.data.structureType === 'road') m.roadBuild += v;
                    if (w) w.build += v;
                }
                if (e.event === C.EVENT_UPGRADE_CONTROLLER) {
                    m.upgrade += v;
                    if (race && n === target && w) upgradeWorkerTicks++;
                    if (w) w.upgrade += v;
                }
                if (e.event === C.EVENT_REPAIR) {
                    if (roadIds.has(e.data.targetId)) m.roadRepair += e.data.energySpent || 0;
                    m.repairEnergy += e.data.energySpent || 0;
                    if (w) w.repair += e.data.energySpent || 0;
                }
                if (e.event !== C.EVENT_TRANSFER || e.data.resourceType !== 'energy') continue;
                if (warehouseCargo) {
                    if (a?.type === 'storage' && b?.name?.startsWith('hauler-'))
                        warehouseCargo.set(b._id, (warehouseCargo.get(b._id) || 0) + v);
                    if (a?.type === 'creep' && warehouseCargo.has(a._id)) {
                        const tagged = Math.min(v, warehouseCargo.get(a._id));
                        if (b?.name?.startsWith('worker-') &&
                            Math.max(Math.abs(b.x - ctrl.x), Math.abs(b.y - ctrl.y)) <= 3)
                            m.warehouseToUpgraders = (m.warehouseToUpgraders || 0) + tagged;
                        warehouseCargo.set(a._id, warehouseCargo.get(a._id) - tagged);
                    }
                }
                if (a?.type === 'creep' && a.name.startsWith('hauler-')) {
                    m.hauling += v;
                    if (b?.type === 'storage') m.hauledToStorage += v;
                    if (b?.type === 'terminal') m.hauledToTerminal += v;
                }
                if (a?.type === 'creep' && a.name.startsWith('miner-') && b?.type === 'link')
                    m.minedToLink += v;
                if (handover.name && a?.name === handover.name && b?.type === 'link') handover.fed ||= i;
                if (a?.type === 'link' && b?.type === 'link') {
                    m.sent += v;
                    m.received += v - Math.ceil(v * C.LINK_LOSS_RATIO);
                }
                if (a?.type === 'link' && b?.type === 'creep') cargo.set(b._id, (cargo.get(b._id) || 0) + v);
                if (a?.type === 'creep' && cargo.has(a._id)) {
                    const tagged = Math.min(v, cargo.get(a._id));
                    if (b?.type === 'storage') m.linkToStorage += tagged;
                    cargo.set(a._id, cargo.get(a._id) - tagged);
                }
            }
            if (i === 1800)
                m.midpoint = {
                    hauling: m.hauling,
                    carrierTicks: m.carrierTicks,
                    loadedStalls: m.loadedStalls
                };
            if (i === ticks || race)
                m.storageEnd = objects.find((o) => o.type === 'storage')?.store.energy || 0;
        }
        if (i % 100 === 0 || milestone)
            assert.deepEqual(
                (await bot.newNotifications).filter((n) => /Error:|timed out/.test(n.message)),
                []
            );
        if (milestone) break;
    }
    const elapsed = (performance.now() - start) / 1000;
    if (variant === 'weak-miner') {
        if (!handover.fed) {
            const mem = JSON.parse(await bot.memory),
                base = await world.roomObjects(home);
            console.log(
                JSON.stringify({
                    handover,
                    weakSource,
                    spawn: mem.colony.rooms[home].summary.spawn,
                    miners: base
                        .filter((o) => o.type === 'creep' && o.name.startsWith('miner-'))
                        .map((c) => [c.name, c.x, c.y, c.body.map((p) => p.type), mem.creeps[c.name]?.colony])
                })
            );
        }
        assert.ok(
            handover.arrived && handover.fed,
            'stronger miner did not harvest and supply a link before retirement'
        );
        console.log(JSON.stringify(handover));
    }
    if (race) assert.ok(milestone, 'RCL3 deadline not reached within ' + ticks + ' ticks');
    const state = JSON.parse(await bot.memory).colony;
    const station = state.rooms[target].earlyUpgrade;
    for (const n of names) {
        const final = await world.roomObjects(n);
        const oldRoads = new Set(
            snap.rooms[n].objects.filter((o) => o.type === 'road').map((o) => o.x * 50 + o.y)
        );
        const roads = final.filter((o) => o.type === 'road');
        metrics[n].roadAudit = {
            initial: oldRoads.size,
            removed: [...oldRoads]
                .filter((k) => !roads.some((o) => o.x * 50 + o.y === k))
                .map((k) => [Math.floor(k / 50), k % 50]),
            end: roads.length,
            added: roads.filter((o) => !oldRoads.has(o.x * 50 + o.y)).map((o) => [o.x, o.y]),
            sites: final
                .filter((o) => o.type === 'constructionSite' && o.structureType === 'road')
                .map((o) => [o.x, o.y, o.progress]),
            network: state.rooms[n].planning?.network
        };
        if (variant === 'remove-roads') {
            const initial = distances(snap.rooms[n].objects);
            const end = distances(final);
            const audit = metrics[n].roadAudit;
            audit.checkedPairs = Object.keys(initial).length;
            for (const [pair, steps] of Object.entries(initial))
                assert.ok(end[pair] <= steps, n + ' lost or lengthened ' + pair);
            assert.equal(
                audit.removed.length,
                state.rooms[n].roadRemoval.removed,
                'removed road was rebuilt or unaccounted for'
            );
            for (const [x, y] of audit.removed)
                assert.ok(!audit.sites.some(([a, b]) => a === x && b === y), 'removed road requeued');
        }
        if (n === target && (variant === 'parallel-gap' || variant === 'bridge-gap')) {
            // Verify connectivity from settled objects, independently of the planner's own report.
            const near = (a, b) => Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y)) <= 1;
            const queue = [final.find((o) => o.type === 'storage')];
            const remaining = new Set(roads);
            for (const point of queue) {
                for (const road of remaining) {
                    if (!near(point, road)) continue;
                    remaining.delete(road);
                    queue.push(road);
                }
            }
            const bin = final.find((o) => o.type === 'container' && o.x === 28 && o.y === 23);
            assert.ok(bin && queue.some((p) => near(p, bin)), 'lost paved access to the source bin');
            const audit = metrics[n].roadAudit;
            audit.binConnected = true;
            if (state.rooms[n].network) {
                assert.equal(audit.added.length, variant === 'bridge-gap' ? 1 : 0);
                assert.deepEqual(audit.sites, [], 'an unnecessary second lane is still queued');
            }
        }
        metrics[n].links = state.rooms[n].summary.links;
        metrics[n].tasks = state.rooms[n].summary.tasks;
        if (warehouseCargo) {
            metrics[n].haulRecovery = state.rooms[n].summary.energyFlow?.recovery;
            metrics[n].lastHaulRecovery = state.rooms[n].energyFlow?.lastRecovery;
        }
    }
    if (retirement) {
        const roads = new Set(
            (await world.roomObjects(target)).filter((o) => o.type === 'road').map((o) => o.x * 50 + o.y)
        );
        assert.ok(
            retirement.protected.every((k) => roads.has(k)),
            'a protected route was lost'
        );
        assert.ok(!roads.has(retirement.x * 50 + retirement.y), 'unused road was renewed or rebuilt');
        metrics[target].roadAudit.decayed = [retirement.x, retirement.y];
    }
    const result = {
        ...(cpuCapture
            ? {
                  nativeCpu: {
                      warmup: 100,
                      samples: cpuCapture,
                      bundle: createHash('sha256').update(bundle).digest('hex')
                  }
              }
            : {}),
        from: snap.end,
        ...(care ? { controllerCare: care.records } : {}),
        ticks: milestone || ticks,
        ...(race
            ? {
                  milestone,
                  workerTicks,
                  upgradeWorkerTicks,
                  station: station?.stats && {
                      ...station.stats,
                      upgraded: station.stats.upgraded + Number(finalUpgraders.includes(station.workerId))
                  }
              }
            : {}),
        elapsed,
        tps: (milestone || ticks) / elapsed,
        metrics,
        cpu: state.cpuHistory.summary
    };
    if (specialists) result.specialists = specialists.finish(state);
    if (taskAlert) result.taskAlert = taskAlert.finish();
    if (lifecycle) result.lifecycle = await lifecycle.finish(state);
    if (linkReplan) result.linkReplan = await linkReplan.finish(state);
    if (linkBlueprint) result.linkBlueprint = await linkBlueprint.finish(state, metrics);
    if (rampartBudget) result.rampartBudget = rampartBudget.finish(state);
    if (linkTrim) result.linkTrim = await linkTrim.finish(state);
    if (cleanup) result.autonomousCleanup = await cleanup.finish(state);
    if (procurement) result.procurement = await procurement.finish(bot, state);
    if (revenue) result.revenue = await revenue.finish(bot, state);
    if (process.env.REPLICA_RESULT)
        fs.writeFileSync(process.env.REPLICA_RESULT, JSON.stringify(result, null, 2));
    console.log(
        JSON.stringify({
            ticks: result.ticks,
            ...(race ? { milestone, workerTicks, upgradeWorkerTicks } : {}),
            tps: result.tps,
            rooms: names.map((n) => [
                n,
                metrics[n].harvest,
                metrics[n].linkToStorage,
                metrics[n].build,
                metrics[n].upgrade
            ])
        })
    );
};

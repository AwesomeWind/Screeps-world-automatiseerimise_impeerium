// Optional engine acceptance. NODE_PATH must expose screeps-server-mockup.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');
if (process.env.COLONY_TEST_RPC !== 'default') {
    const preload = require.resolve('./private-rpc.cjs');
    require(preload);
    // The mockup starts storage, runner and processor with fork(), which inherits execArgv.
    process.execArgv.push('--require', preload);
}
const { ScreepsServer, TerrainMatrix } = require('screeps-server-mockup');

async function run() {
    const probe = net.createServer();
    await new Promise((resolve) => probe.listen(0, '127.0.0.1', resolve));
    const port = probe.address().port;
    await new Promise((resolve) => probe.close(resolve));
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'colony-world-'));
    const server = new ScreepsServer({ path: dir, logdir: dir, port });
    const energyTrial = ['energy-home','energy-young'].includes(process.argv[2]);
    const roadTrial = ['worker-roads','worker-road-start'].includes(process.argv[2]);
    const replica = process.argv[2] === 'replica';
    const progressionTrial=process.argv[2]?.startsWith('progress-');
    const stressTrial = process.argv[2]?.startsWith('stress-');
    const bundlePath = replica ? process.argv[4] :
        (['bootstrap','pioneer-build','peaceful-upkeep'].includes(process.argv[2]) || energyTrial || roadTrial || progressionTrial || stressTrial) && process.argv[3];
    const bundle = fs.readFileSync(bundlePath || path.join(__dirname, '../../build/colony/main.js'), 'utf8');
    const portalWorld = ['portal-source','portal-target'].includes(process.argv[2]);
    const resourceTrial = ['mineral-station', 'mineral-layout', 'remote-guard', 'road-cleanup'].includes(process.argv[2]);
    const name = resourceTrial ? 'W49N41' : process.argv[2] === 'portal-target' ? 'W2N2' : 'W1N1';
    console.log('Isolated world:', dir);
    try {
        await server.world.reset();
        // The bundled storage fixture initially queues W0N0 for processing.
        await server.world.addRoom('W0N0');
        const background = new TerrainMatrix();
        for (let x = 0; x < 50; x++) for (let y = 0; y < 50; y++) background.set(x, y, 'wall');
        await server.world.setTerrain('W0N0', background);
        if (replica) return await require('./private-replica.cjs')(
            server, bundle, process.argv[3], Number(process.argv[5] || 3200), process.argv[6]
        );
        await server.world.addRoom(name);
        const terrain = new TerrainMatrix();
        for (let i = 0; i < 50; i++) {
            terrain.set(i, 0, 'wall');
            terrain.set(i, 49, 'wall');
            terrain.set(0, i, 'wall');
            terrain.set(49, i, 'wall');
        }
        const cpuTrial = ['cpu-local', 'cpu-remote'].includes(process.argv[2]);
        if (roadTrial) {
            // A short pass on the approach that serves both controller and construction traffic.
            for (let y=1;y<49;y++) if (y!==24 && y!==25) terrain.set(20,y,'wall');
        }
        if (cpuTrial || ['remote', 'remote-ledger', 'campaign', 'outpost', 'pioneer-build'].includes(process.argv[2]))
            terrain.set(25, 0, 'plain');
        if (process.argv[2] === 'campaign') terrain.set(25, 49, 'plain');
        await server.world.setTerrain(name, terrain);
        await server.world.addRoomObject(name, 'controller', 18, 18, { level: 0 });
        await server.world.addRoomObject(name, 'source', 23, 23, {
            energy: 3000,
            energyCapacity: 3000,
            ticksToRegeneration: 300
        });
        const bot = await server.world.addBot({
            username: 'colony-test',
            room: name,
            x: 25,
            y: 25,
            ...(cpuTrial || progressionTrial || stressTrial || portalWorld || resourceTrial ? { cpu: 20 } : {}),
            // Local driver names its shard after the host. Model the designated account authority
            // for this fixture; the bot module and market settlement engine run unchanged.
            modules: portalWorld ? require('./private-portal-world.cjs').modules(bundle,process.argv[2]) : roadTrial ? {
                main: 'const bot=require("colony");exports.loop=()=>Memory.roadProbe ? ('+
                    require('./private-worker-roads.cjs').probe.toString()+')() : bot.loop();',colony:bundle
            } : ['account', 'account-raw'].includes(process.argv[2])
                ? {
                      main: 'const bot=require("colony");exports.loop=()=>{Game.shard.name="shard3";bot.loop();};',
                      colony: bundle
                  }
                : { main: bundle }
        });
        if (['perimeter-seal', 'perimeter-workarea'].includes(process.argv[2]))
            return await require('./private-perimeter.cjs')(server, bot, name, process.argv[2] === 'perimeter-workarea');
        if (process.argv[2] === 'perimeter-fortify')
            return await require('./private-perimeter-fortify.cjs')(server, bot, name);
        if (process.argv[2] === 'mineral-station')
            return await require('./private-mineral-station.cjs')(server, bot, name);
        if (process.argv[2] === 'mineral-layout')
            return await require('./private-mineral-layout.cjs')(server, bot, name);
        if (process.argv[2] === 'remote-guard')
            return await require('./private-remote-guard.cjs')(server, bot, name);
        if (process.argv[2] === 'road-cleanup')
            return await require('./private-road-cleanup.cjs')(server, bot, name);
        if (portalWorld) return await require('./private-portal-world.cjs').run(server,bot,name,process.argv[2]);
        if (stressTrial) return await require('./private-stress.cjs')(server, bot, name, terrain, process.argv[2].slice(7));
        if(progressionTrial)return await require('./private-progression.cjs')(server,bot,name,process.argv[2].slice(9));
        if (cpuTrial)
            return await require('./private-cpu.cjs')(server, bot, name, process.argv[2] === 'cpu-remote');
        if (process.argv[2] === 'tick-speed') {
            await server.start();
            const at = performance.now();
            for(let n=0;n<150;n++) await server.tick();
            const elapsed = performance.now()-at;
            const memory = JSON.parse(await bot.memory);
            assert.equal(memory.colony.rooms[name].summary.tick,150);
            console.log(JSON.stringify({ticks:150,seconds:elapsed/1000,ticksPerSecond:150000/elapsed}));
            return;
        }
        if (roadTrial) return await require('./private-worker-roads.cjs')(server,bot,name,process.argv[2]==='worker-road-start');
        if (energyTrial)
            return await require('./private-energy.cjs')(server, bot, name, process.argv[2] === 'energy-home');
        if (['construction-peace','construction-alert'].includes(process.argv[2]))
            return await require('./private-construction.cjs')(server,bot,name,process.argv[2]==='construction-alert');
        if (process.argv[2] === 'road-before-lab')
            return await require('./private-road-lab.cjs')(server, bot, name);
        if(process.argv[2]==='peaceful-upkeep') return await require('./private-upkeep.cjs')(server,bot,name);
        if (process.argv[2] === 'energy-handoff')
            return await require('./private-handoff.cjs')(server, bot, name);
        if (['account', 'account-raw'].includes(process.argv[2]))
            return await require('./private-account.cjs')(
                server,
                bot,
                name,
                process.argv[2] === 'account-raw'
            );
        if (process.argv[2] === 'industry') return await require('./private-industry.cjs')(server, bot, name);
        if (['remote', 'remote-ledger'].includes(process.argv[2]))
            return await require('./private-remote.cjs')(server, bot, name, process.argv[2] === 'remote-ledger');
        if (process.argv[2] === 'outpost') return await require('./private-outpost.cjs')(server, bot, name);
        if (process.argv[2] === 'pioneer-build') return await require('./private-outpost.cjs')(server, bot, name, true);
        if (process.argv[2] === 'storage') return await require('./private-storage.cjs')(server, bot, name);
        if (process.argv[2] === 'work') return await require('./private-work.cjs')(server, bot, name);
        if (['market-depth', 'market-reserve'].includes(process.argv[2]))
            return await require('./private-terminal.cjs')(
                server,
                bot,
                name,
                process.argv[2] === 'market-reserve'
            );
        if (process.argv[2] === 'campaign') return await require('./private-campaign.cjs')(server, bot, name);
        await server.start();
        const evidence = {};
        let cargo = {};
        let previous = 300,
            retired;
        for (let tick = 1; tick <= 1600; tick++) {
            await server.tick();
            const errors = await bot.newNotifications;
            assert.deepEqual(
                errors
                    .map((e) => e.message)
                    .filter(
                        (message) =>
                            message !== `Your Controller in room ${name} has been upgraded to level 2.`
                    ),
                [],
                'bot raised an engine notification'
            );
            const objects = await server.world.roomObjects(name);
            const spawn = objects.find((o) => o.type === 'spawn');
            const creeps = objects.filter((o) => o.type === 'creep' && !o.spawning);
            const ctrl = objects.find((o) => o.type === 'controller');
            const memory = JSON.parse(await bot.memory);
            assert.ok(memory.colony?.rooms?.[name]?.summary, 'bundle must finish the tick');
            if (creeps.some((c) => c.name.startsWith('worker-'))) evidence.worker ||= tick;
            if (creeps.some((c) => c.store?.energy > 0)) evidence.harvest ||= tick;
            if (spawn.store.energy - previous > 1) evidence.delivery ||= tick;
            if (ctrl.progress > 0 || ctrl.level > 1) evidence.upgrade ||= tick;
            if (ctrl.level >= 2) evidence.rcl2 ||= tick;
            if (objects.some((o) => o.type === 'constructionSite' && o.progress > 0)) evidence.build ||= tick;
            previous = spawn.store.energy;
            if (
                !retired &&
                evidence.delivery &&
                creeps.some((c) => c.name.startsWith('miner-')) &&
                creeps.some((c) => c.name.startsWith('hauler-'))
            ) {
                retired = creeps.find((c) => c.name.startsWith('hauler-')).name;
                await bot.console('Game.creeps[' + JSON.stringify(retired) + '].suicide()');
                await bot.console('Colony.set("remoteLimit",2)');
                evidence.lossRequested = tick;
            }
            if (retired && !creeps.some((c) => c.name === retired)) {
                if (memory.colony.rooms[name].summary.reason === 'missing_haul') evidence.detected ||= tick;
                if (creeps.some((c) => c.name.startsWith('hauler-') && c.name !== retired))
                    evidence.replacement ||= tick;
                const delivered = creeps.some((c) => {
                    const task = memory.creeps[c.name]?.colony?.task;
                    return (
                        c.name.startsWith('hauler-') &&
                        c.name !== retired &&
                        task?.method === 'transfer' &&
                        task.tick === tick &&
                        task.result === 0 &&
                        cargo[c.name] > (c.store?.energy || 0)
                    );
                });
                if (delivered) evidence.deliveryRestored ||= tick;
            }
            cargo = Object.fromEntries(creeps.map((c) => [c.name, c.store?.energy || 0]));
            if (memory.colony.strategy.overrides.remoteLimit === 2) evidence.switch ||= tick;
            if (
                evidence.replacement &&
                evidence.deliveryRestored &&
                evidence.detected &&
                evidence.build &&
                evidence.rcl2 &&
                evidence.switch &&
                evidence.delivery
            ) {
                console.log(JSON.stringify({ ticks: tick, evidence }, null, 2));
                return;
            }
            if (tick % 200 === 0)
                console.log(JSON.stringify({ tick, evidence, room: memory.colony.rooms[name].summary }));
        }
        assert.fail('Engine did not reach acceptance: ' + JSON.stringify(evidence));
    } finally {
        server.stop();
    }
}
run().then(
    () => process.exit(0),
    (err) => {
        console.error(err);
        process.exit(1);
    }
);

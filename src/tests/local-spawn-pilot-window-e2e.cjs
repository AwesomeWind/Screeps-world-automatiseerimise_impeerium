const assert = require('node:assert/strict');
const {test} = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const {pathToFileURL} = require('node:url');
const {createHash} = require('node:crypto');
const {createRemoteFixture} = require('./helpers/remote-mining-fixture.cjs');
const {version, request:makeRequest, approval} = require('./helpers/local-spawn-pilot-window-data.cjs');
const historical = require('./fixtures/native-successor-10-closed.json');
const home = 'W49N41', remote = 'W48N41', scope = home + ':' + remote;
const first = 84580000, issuedAtMs = 1796010531724;
const modules = {main:"const SERVICE_VERSION = '" + version + "';", 'main.js.map':'{}'};
const sha = data => createHash('sha256').update(data).digest('hex');

async function scene(t) {
    const f = await createRemoteFixture({roomNames:{base:home,target:remote},policyEnabled:false});
    const file = path.resolve(__dirname,'../main.js');
    const source = fs.readFileSync(file,'utf8').replaceAll('__SERVICE_VERSION__',version).replace(
        /from (['"])(\.\/[^'"]+)\1/g,
        (_all, _quote, specifier) => 'from ' + JSON.stringify(pathToFileURL(path.resolve(path.dirname(file),specifier)).href)
    );
    const {loop} = await import('data:text/javascript;base64,' +
        Buffer.from(source + '\n//# sourceURL=p14-mocked-main.js').toString('base64'));
    const {default:Phase} = await import('../services/RoomPhaseService.js');
    const {default:Pilot} = await import('../services/LocalSpawnPilotWindowService.js');
    const {default:Supply} = await import('../services/LocalSpawnSupplyEvidenceService.js');
    const {default:Metrics} = await import('../services/EmpireMetricsService.js');
    const {default:Base} = await import('../core/BaseService.js');
    const {default:Scheduler} = await import('../core/ServiceScheduler.js');
    const policy = Memory.empire.control.policy;
    policy.remoteMining.nativeTrialOps = structuredClone(historical.nativeSettings);
    policy.remoteMining.economicTrial = structuredClone(historical.economicSettings);
    f.memory.empire.market.enabled = false;
    f.memory.empire.remoteRooms = {[remote]:{...f.memory.empire.remoteRooms[remote],enabled:false,hold:true}};
    Object.assign(f.memory.empire.remoteMining ??= {}, {
        nativeEconomicOps:structuredClone(historical.native),
        economicTrials:structuredClone(historical.economic),
        operations:{[scope]:{allowRecon:false,allowEconomicDeparture:false}},
        budgets:{[home]:{grants:{},infrastructure:{pending:{}}}}
    });
    for (const spawn of Object.values(f.spawns)) spawn.spawning = null;
    Game.shard = {name:'shard3'};
    Game.cpu.tickLimit = 500;
    const request = makeRequest({activationAtTick:first,preflightTick:first-10,endsAtTick:first+10001,issuedAtMs,
        expiresAtMs:issuedAtMs+57600000,mainSha256:sha(modules.main),mapSha256:sha(modules['main.js.map'])});
    policy.spawnIntake.localSpawnPilotWindowRequest = request;
    policy.spawnIntake.localSpawnPilotWindowApproval = approval(request);
    Memory.empire.control.metrics.rooms[home] = {codeVersion:version,capturedAt:first-10,
        homePreflight:{capturedAt:first-10}};
    Object.assign(Memory.empire.control.telemetry, {codeVersion:version,updatedAt:first-9});
    let now = issuedAtMs, skip = false;
    t.mock.method(Date, 'now', () => now);
    const original = Scheduler.decision.bind(Scheduler);
    t.mock.method(Scheduler, 'decision', (name, phase) =>
        skip && name === 'Spawn' && phase === 'cleanup' ? {shouldRun:false} : original(name, phase));

    class ClosedRemote extends Base {
        analyze() {
            const op = Memory.empire.remoteMining.operations[scope];
            op.evaluatedAt = Game.time;
            global.RemoteMining = {[scope]:{operation:op,config:Memory.empire.remoteRooms[remote],
                state:{allowRecon:false,allowEconomicDeparture:false}}};
        }
    }
    function reset() {
        global.Memory = JSON.parse(JSON.stringify(Memory));
        global.EmpireServicesVersion = version;
        delete global.LocalSpawnPilotWindowAuthority;
        delete global.LocalSpawnPilotSupplyCapture;
        f.resetRuntime();
        const [, bureau, spawn] = f.services;
        global.EmpireServices = [new Phase('RoomPhase'),new ClosedRemote('RemoteMining'),
            new Pilot('LocalSpawnPilotWindow'),bureau,spawn,new Metrics('EmpireMetrics'),new Supply('LocalSpawnSupplyEvidence')];
    }
    reset();
    f.results.spawn = ERR_BUSY;
    return {request, f, reset, run(tick, wall = issuedAtMs + (tick - first) * 4000, incomplete = false) {
        Game.time = tick; now = wall; skip = incomplete; loop();
    }};
}

test('real main loop seals a 10000 tick native span with zero external requests and returns independent later closure', async t => {
    const {request:q, f, run, reset} = await scene(t);
    const observations = () => Memory.empire.observations;
    let external = 0;
    const beforeHistorical = JSON.stringify([Memory.empire.remoteMining.nativeEconomicOps,Memory.empire.remoteMining.economicTrials]);
    const retiring = ['CoreHaulerB','CoreHaulerC'].map(name=>[name,Game.creeps[name],Memory.creeps[name]]);
    for(let offset=0;offset<=10000;offset++){
        if (offset === 1) {
            for (const [name] of retiring) {
                delete Game.creeps[name];
                delete Memory.creeps[name];
            }
        }
        if (offset === 2) for (const [name, actor, memory] of retiring) {
            Game.creeps[name] = actor;
            Memory.creeps[name] = memory;
        }
        if(offset===3745)reset();
        run(first+offset);
    }
    assert.equal(external,0);
    const frozen = observations().localSpawnPilotWindow;
    assert.equal(frozen?.completedTicks,10001);
    assert.equal(frozen.terminal.reason,'complete');
    assert.equal(frozen.terminal.closureVerifiedAtTick,null);
    assert.equal(frozen.lastCompletedTick,first+10000);
    assert.ok(JSON.stringify(observations().localSpawnPilotWindowEvidence).length < 131072-4096);
    assert.ok(f.spawnCalls.some(call=>call.memory.localSpawnRequestId));
    const calledByPilot = f.spawnCalls.filter(call=>call.memory.localSpawnRequestId).length;
    reset();
    run(first+10001);
    assert.equal(f.spawnCalls.filter(call=>call.memory.localSpawnRequestId).length,calledByPilot);
    const {readNativeWindow} = await import('../../scripts/single-room-native-window-read.mjs');
    const report = await readNativeWindow({expected:q,readRoute:async()=>({node:'🇺🇲 美国A01 | IEPL | x1.5',readOnly:true}),
        async get(path){
            external++;
            if(path.startsWith('/api/game/time?'))return {ok:1,time:Game.time};
            if(path.startsWith('/api/user/code?'))return {ok:1,modules};
            if(path.startsWith('/api/user/branches'))return {ok:1,list:[{branch:'default',activeWorld:true}]};
            const target = new URL(path,'https://example.invalid').searchParams.get('path');
            const value = target.split('.').reduce((obj,key)=>obj?.[key],Memory);
            return {ok:1,data:value===undefined?null:JSON.stringify(value)};
        }});
    assert.ok(external>0);
    assert.equal(report.closed,true);
    assert.equal(report.windowComplete,true);
    assert.equal(report.business.supply.status,'missing');
    assert.equal(report.acceptancePassed,false);
    assert.equal(JSON.stringify([Memory.empire.remoteMining.nativeEconomicOps,Memory.empire.remoteMining.economicTrials]),beforeHistorical);
    assert.equal(Memory.empire.control.policy.spawnIntake.localReplacementPilotRoom,null);
});

test('a fresh foreign trial envelope revokes new local trial actions before they run', async t => {
    const a = await scene(t);
    a.run(first);
    Memory.empire.control.policy.remoteMining.reconTrial = {
        enabled:true, request:{id:'foreign',expiresAtTick:first+20,expiresAtMs:issuedAtMs+60000}
    };
    a.run(first+1);
    const state = Memory.empire.observations.localSpawnPilotWindow;
    assert.equal(state.terminal?.reason,'unsafe_scope');
    assert.equal(state.completedTicks,1);
});

test('wall expiry at final candidate wins and incomplete actual phases cannot keep a lease across reset', async t => {
    const a = await scene(t);
    a.run(first);
    const store = Memory.empire.observations.localSpawnPilotWindow;
    assert.equal(store?.completedTicks,1);
    a.run(first+1, issuedAtMs+4000, true);
    assert.equal(Memory.empire.observations.localSpawnPilotWindow?.terminal.reason,'tick_incomplete');
    a.reset();
    a.run(first+2);
    assert.equal(Memory.empire.observations.localSpawnPilotWindow.terminal.closureVerifiedAtTick,first+2);
    const b = await scene(t);
    b.run(first);
    const state = Memory.empire.observations.localSpawnPilotWindow;
    state.lastCompletedTick = first+9999; state.completedTicks = 10000;
    b.run(first+10000,b.request.expiresAtMs);
    assert.equal(Memory.empire.observations.localSpawnPilotWindow?.terminal.reason,'wall_deadline');
    assert.equal(Memory.empire.observations.localSpawnPilotWindow?.completedTicks,10000);
});

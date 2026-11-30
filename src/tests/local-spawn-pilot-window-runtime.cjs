const assert = require('node:assert/strict');
const {test} = require('node:test');
const {version, request, fact} = require('./helpers/local-spawn-pilot-window-data.cjs');

test('permit is checked in the original spawn invocation after admission and before engine call', async t => {
    const {default: Service} = await import('../services/LocalSpawnPilotWindowService.js');
    const {admitLocalSpawn, runLocalSpawn, isLocalSpawnPilotRoom} = await import('../services/LocalSpawnLifecycle.js');
    let now = request().issuedAtMs + 1;
    t.mock.method(Date, 'now', () => now);
    const room = {name:'W49N41', controller:{my:true}};
    const q = request();
    global.Game = {time:100, shard:{name:'shard3'}, rooms:{W49N41:room}};
    global.EmpireServicesVersion = version;
    const intake = {localReplacementPilotRoom:null, localSpawnPilotWindowRequest:q};
    global.Memory = {empire:{control:{policy:{spawnIntake:intake}}}};
    const service = new Service('LocalSpawnPilotWindow', {readFacts: () => fact(intake.localSpawnPilotWindowRequest)});
    assert.equal(isLocalSpawnPilotRoom(room), false);
    service.analyze();
    assert.equal(isLocalSpawnPilotRoom(room), true);
    const receipt = admitLocalSpawn({id:'REQ_SPAWN_100_0', expireAt:101, data:{role:'hauler', roomName:room.name,
        body:['carry','move'], memory:{quotaKey:'hauler:W49N41:core'}}}, 'Hauler', 'Spawn1', 100);
    now = q.expiresAtMs;
    assert.equal(runLocalSpawn(receipt, () => assert.fail('late spawnCreep')).state, 'not_called');
    assert.equal(isLocalSpawnPilotRoom(room), false);
});

test('default and a nonempty legacy selector cannot grant the new runtime', async () => {
    const {default: Service} = await import('../services/LocalSpawnPilotWindowService.js');
    const {isLocalSpawnPilotRoom} = await import('../services/LocalSpawnLifecycle.js');
    const room = {name:'W49N41', controller:{my:true}};
    global.Game = {time:100, shard:{name:'shard3'}, rooms:{W49N41:room}};
    global.EmpireServicesVersion = version;
    const intake = {localReplacementPilotRoom:'W49N41'};
    global.Memory = {empire:{control:{policy:{spawnIntake:intake}}}};
    new Service('LocalSpawnPilotWindow').analyze();
    assert.equal(isLocalSpawnPilotRoom(room), false);
    assert.equal(Memory.empire.observations, undefined);
});

test('direct receipt admission after expiry writes no new receipt', async t => {
    const {default: Service} = await import('../services/LocalSpawnPilotWindowService.js');
    const {admitLocalSpawn} = await import('../services/LocalSpawnLifecycle.js');
    const q=request(), room={name:'W49N41',controller:{my:true}};
    let now=q.issuedAtMs+1;
    t.mock.method(Date,'now',()=>now);
    global.Game={time:100,shard:{name:'shard3'},rooms:{W49N41:room}};
    global.EmpireServicesVersion=version;
    global.Memory={empire:{control:{policy:{spawnIntake:{localSpawnPilotWindowRequest:q}}}}};
    new Service('LocalSpawnPilotWindow',{readFacts:()=>fact(q)}).analyze();
    now=q.expiresAtMs;
    const event={id:'REQ_SPAWN_100_0',expireAt:101,data:{role:'hauler',roomName:room.name,
        body:['carry','move'],memory:{quotaKey:'hauler:W49N41:core'}}};
    assert.equal(admitLocalSpawn(event,'Hauler','Spawn1',100),null);
    assert.equal(Memory.empire.localSpawnReceipts,undefined);
});

test('wall expires while writing the call marker, before the engine receives an intent', async t => {
    const {default: Service} = await import('../services/LocalSpawnPilotWindowService.js');
    const {admitLocalSpawn, runLocalSpawn} = await import('../services/LocalSpawnLifecycle.js');
    const q = request();
    let now = q.issuedAtMs + 1;
    t.mock.method(Date, 'now', () => now);
    const room = {name:'W49N41',controller:{my:true}};
    global.Game = {time:100,shard:{name:'shard3'},rooms:{W49N41:room}};
    global.EmpireServicesVersion = version;
    global.Memory = {empire:{control:{policy:{spawnIntake:{localSpawnPilotWindowRequest:q}}}}};
    new Service('LocalSpawnPilotWindow',{readFacts:()=>fact(q)}).analyze();
    const receipt=admitLocalSpawn({id:'REQ_SPAWN_100_0',expireAt:101,data:{role:'hauler',roomName:room.name,
        body:['carry','move'],memory:{quotaKey:'hauler:W49N41:core'}}}, 'Hauler','Spawn1',100);
    let marker = null;
    Object.defineProperty(receipt,'callStartedAt',{get:()=>marker,set(value){marker=value;now=q.expiresAtMs;}});
    assert.equal(runLocalSpawn(receipt,()=>assert.fail('actuator after expiry')).state,'not_called');
});

test('acts on the wall clock after expensive facts and rejects a same-tick rollback', async t => {
    const {default: Service} = await import('../services/LocalSpawnPilotWindowService.js');
    const {isLocalSpawnPilotRoom} = await import('../services/LocalSpawnLifecycle.js');
    const q=request(), room={name:'W49N41',controller:{my:true}};
    let now=q.issuedAtMs+1, duringFacts=null;
    t.mock.method(Date,'now',()=>now);
    for (const mode of ['expiry','rollback']) {
        global.Game={time:100,shard:{name:'shard3'},rooms:{W49N41:room}};
        global.EmpireServicesVersion=version;
        global.Memory={empire:{control:{policy:{spawnIntake:{localSpawnPilotWindowRequest:q}}}}};
        now=q.issuedAtMs+1; duringFacts=null;
        new Service('LocalSpawnPilotWindow',{readFacts(){
            if (duringFacts!==null) now=duringFacts;
            return fact(q);
        }}).analyze();
        now=q.issuedAtMs+100;
        assert.equal(isLocalSpawnPilotRoom(room),true);
        now=mode==='expiry'?q.expiresAtMs-1:q.issuedAtMs+50;
        duringFacts=mode==='expiry'?q.expiresAtMs:null;
        assert.equal(isLocalSpawnPilotRoom(room),false,mode);
    }
});

test('pending or unproved writes are never replayed after a durable reset', async () => {
    const {commitPilotWindow} = await import('../services/LocalSpawnPilotWindowPersistence.js');
    const {admitWindow, assessPilotPermission} = await import('../services/LocalSpawnPilotWindowModel.js');
    const {clock} = require('./helpers/local-spawn-pilot-window-data.cjs');
    const q = request(), at = clock(), facts = fact(q);
    const candidate = admitWindow(undefined, q, facts, at).store;
    for (const finalApplied of [false, true]) {
        let saved, writes = 0;
        const adapter = {expected:undefined, candidate, key:'pilot_window/100/admission', readStore:() => saved,
            writeStore(value) {
                writes++;
                if (writes === 2) {
                    if (finalApplied) saved = value;
                    throw Error('lost response');
                }
                saved = value;
            }};
        assert.equal(commitPilotWindow(adapter), finalApplied ? 'committed' : 'unknown');
        saved = JSON.parse(JSON.stringify(saved));
        assert.notEqual(commitPilotWindow(adapter), 'unknown');
        assert.equal(writes, 2);
        assert.equal(assessPilotPermission(saved, facts, at).allowed, finalApplied);
    }
});

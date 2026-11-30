import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {existsSync} from 'node:fs';
import {createRequire} from 'node:module';
import * as nativeReader from '../single-room-native-window-read.mjs';
const {prepareNativeWindowArm,readNativeWindow} = nativeReader;
import {reviewNativeWindow} from '../single-room-native-window-review.mjs';
import fixture from '../../src/tests/helpers/local-spawn-pilot-window-data.cjs';

const ROUTE = '🇺🇲 美国A01 | IEPL | x1.5';
const sha = value => createHash('sha256').update(value).digest('hex');
const version = fixture.version;
const modules = {main: "const SERVICE_VERSION = '" + version + "';", 'main.js.map': '{}'};
const q = fixture.request({mainSha256:sha(modules.main), mapSha256:sha(modules['main.js.map'])});
const completed = {schemaVersion:1,status:'terminal',request:q,acceptedAtMs:1_000_000,lastClockMs:41_000_000,
    lastCompletedTick:10100,completedTicks:10001,
    terminal:{reason:'complete',closedAtTick:10100,closedAtMs:41_000_000,closureVerifiedAtTick:10101}};
const closed = {schemaVersion:1,runId:q.runId,requestId:q.requestId,version,shard:q.shard,roomName:q.roomName,
    tick:10101,closureVerifiedAtTick:10101,active:false,legacySelector:null,protectedClosed:true};
const audit = {schemaVersion:1,runId:q.runId,version,throughTick:10100,tail:null,pageSizes:{},capacityLimited:false,missingFrames:10001};

function reader({time = 10111, current = closed, index = audit, page, fail = '', code = modules, summary = completed, node = ROUTE} = {}) {
    const calls = [];
    const options = {expected:q, readRoute:async()=>({node,readOnly:true}), async get(path, {signal}) {
        signal.throwIfAborted();
        calls.push(path);
        if (fail && path.includes(fail)) throw Error('unavailable');
        if (path.includes('/api/user/code')) return {ok:1,modules:code};
        if (path.includes('/api/user/branches')) return {ok:1,list:[{branch:'default',activeWorld:true}]};
        if (path.includes('/api/game/time')) return {ok:1,time};
        let value = summary;
        if (path.includes('WindowStatus')) value = current;
        else if (path.includes('Evidence.index')) value = index;
        else if (path.includes('Evidence.pages.')) value = page;
        return {ok:1,data:JSON.stringify(value)};
    }};
    return {calls,options};
}
test('independent close reading accepts age 10, fails age 11 and preserves missing business results', async()=>{
    for (const [time,expected] of [[10111,true],[10112,false],[10100,false]]) {
        const f=reader({time});
        const proof=await readNativeWindow(f.options);
        assert.equal(proof.closed,expected);
        assert.equal(proof.acceptancePassed,false);
        if (expected) {
            assert.equal(proof.windowComplete,true);
            assert.equal(proof.business.supply.status,'missing');
            assert.equal(proof.business.rescue.status,'missing');
        }
    }
});
test('unknown window or page failure never sends Game time or an alternate write', async()=>{
    for (const settings of [{fail:'WindowStatus'},{fail:'localSpawnPilotWindow&'}, {node:'A02'},
        {index:{...audit,pageSizes:{health0:5}},page:{runId:'foreign'}},
        {summary:{...completed,pending:'unknown'}}, {code:{...modules,main:'other'}}]) {
        const f=reader(settings);
        const result=await readNativeWindow(f.options);
        assert.equal(result.closed,false);
        assert.ok(!f.calls.some(url=>url.includes('/api/game/time')));
    }
});
test('bounded GET expires at 15s and ignores late transport completion', async(t)=>{
    const f=reader();
    t.mock.timers.enable({apis:['setTimeout']});
    let pending, calls=0;
    const finishing=readNativeWindow({...f.options,get(){
        calls++;
        return new Promise(resolve=>{pending=resolve;});
    }});
    for(let i=0;i<5&&!pending;i++)await Promise.resolve();
    assert.equal(calls,1);
    t.mock.timers.tick(14999);
    assert.equal(calls,1);
    t.mock.timers.tick(1);
    assert.equal((await finishing).reason,'request_deadline');
    pending({ok:1,modules});
    assert.equal(calls,1);
});

test('arm preparation binds actual two-module hashes to the last verified game tick', async()=>{
    const permissionKeys=['localPilot','remoteMining','reconDeparture','economicDeparture','nativeTrial',
        'homeEvidence','trialEvidence','goalPlanning','market','schedulerEnforce'];
    const home={codeVersion:version,capturedAt:90,energyAvailable:3500,controllerTicksToDowngrade:200000,
        recovery:{mode:'normal',evaluatedAt:90,coreUsable:{miner:2,hauler:3},coreUpcoming:{miner:0,hauler:0}},
        homePreflight:{capturedAt:90,controllerOwned:true,roomVisible:true,hostiles:0,localReceiptCount:0,
            controllerEmergencyTicks:5000,spawns:[{active:true,busy:false}],
            permissions:{...Object.fromEntries(permissionKeys.map(key=>[key,false])),governorShadow:true}}};
    const f=reader();
    const get=path=>path.includes('metrics.rooms')?{ok:1,data:JSON.stringify(home)}:
        path.includes('control.telemetry')?{ok:1,data:JSON.stringify({codeVersion:version,updatedAt:91})}:
        path.includes('/api/game/time')?{ok:1,time:99}:f.options.get(path,{signal:new AbortController().signal});
    const prepare=release=>prepareNativeWindowArm({release,requestId:q.requestId,runId:q.runId,
        get,readRoute:f.options.readRoute,now:()=>q.issuedAtMs});
    const prepared=await prepare(q);
    assert.deepEqual(prepared.request,q);
    assert.equal(prepared.approval.referenceTick,99);
    assert.deepEqual(prepared.approval.request,q);
    await assert.rejects(prepare({...q,mainSha256:'c'.repeat(64)}),/artifact_changed/);
});

test('release still matches when the end of a read follows a branch or module change', async () => {
    for (const changed of ['code','branch']) {
        const f=reader();
        let pagesDone=false;
        const result=await readNativeWindow({...f.options,async get(path, context) {
            if (path.includes('WindowStatus')) pagesDone=true;
            if (pagesDone && changed==='code' && path.includes('/api/user/code')) return {ok:1,modules:{...modules,main:'foreign'}};
            if (pagesDone && changed==='branch' && path.includes('/api/user/branches')) return {ok:1,list:[{branch:'other',activeWorld:true}]};
            return f.options.get(path,context);
        }});
        assert.equal(result.closed,false);
        assert.equal(result.reason,changed==='code'?'artifact_changed':'branch_changed');
        assert.ok(!f.calls.some(path=>path.includes('/api/game/time')));
    }
});

test('rescue stays partial when hold is missing or belongs to another interrupted episode', () => {
    const event=(kind,tick,ratio,cycleStartTick)=>({kind,tick,ratio,cycleStartTick});
    for (const [events,result] of [
        [[event('enter',150,0.49,150),event('exit',151,0.85,150)],'partial'],
        [[event('enter',150,0.49,150),event('hold',152,0.7,150),event('exit',155,0.86,null)],'partial'],
        [[event('enter',150,0.49,150),event('hold',152,0.7,150),event('exit',155,0.86,150)],'observed']
    ]) {
        const milestones={schemaVersion:1,runId:q.runId,version,kind:'milestones',births:[],outstanding:[],rescue:events};
        const index={...audit,pageSizes:{milestones:JSON.stringify(milestones).length}};
        const report=reviewNativeWindow({summary:completed,index,pages:{milestones},current:closed,expected:q,referenceTick:10111});
        assert.equal(report.business.rescue.status,result);
    }
});

test('ScreepsHttp adapter maps branch and narrow memory paths without using the old whole-state reader', async () => {
    const f=reader(), requests=[];
    const http={
        config:{accessMode:'read-only',profiles:{official:{baseUrl:'https://screeps.com',
            httpProxy:'http://127.0.0.1:7897',deployBranches:[]}}},
        async request(scope,endpoint,params,signal){
            assert.deepEqual(scope,{profile:'official',shard:'shard3'});
            requests.push(endpoint);
            if(endpoint==='memory'){
                assert.ok(params.path.startsWith('empire.observations.localSpawnPilotWindow'));
                assert.equal(params.shard,'shard3');
                return f.options.get('/api/user/memory?path='+params.path,{signal});
            }
            const path={code:'/api/user/code?branch=default',branches:'/api/user/branches',time:'/api/game/time?shard=shard3'}[endpoint];
            assert.ok(path);
            return f.options.get(path,{signal});
        }};
    const connected=nativeReader.createNativeWindowReader({http,readRoute:f.options.readRoute});
    const result=await connected.read({expected:q});
    assert.equal(result.closed,true);
    assert.deepEqual(requests,['code','branches','memory','memory','memory','code','branches','time']);
});

const mcpRoot = new URL('file:///D:/MyCode/screeps_world/screeps-world-mcp/');
const candidate = new URL('.local/p14-memory-diagnostics-isolated-20261124/dist/',mcpRoot);
const clientModule = new URL('screeps/http.js',candidate);
test('the frozen ScreepsHttp client handles all bounded calls under disabled network', {skip:!existsSync(clientModule)}, async()=>{
    const {MockAgent}=createRequire(new URL('package.json',mcpRoot))('undici');
    const [{ScreepsHttp},{parseConfig}] = await Promise.all([
        import(clientModule),import(new URL('config.js',candidate))
    ]);
    const config = parseConfig({accessMode:'read-only',defaultProfile:'official',requestTimeoutMs:15000,codeTimeoutMs:15000,
        profiles:{official:{baseUrl:'https://screeps.com',tokenEnv:'OFFLINE_TOKEN',httpProxyEnv:'OFFLINE_PROXY',deployBranches:[]}}},
    {OFFLINE_TOKEN:'placeholder',OFFLINE_PROXY:'http://127.0.0.1:7897'});
    const http=new ScreepsHttp(config), mock=new MockAgent();
    mock.disableNetConnect();
    const upstream=mock.get('https://screeps.com');
    const response=(path,body,count=1)=>upstream.intercept({path,method:'GET'}).reply(200,body).times(count);
    const narrow=(key,value)=>response('/api/user/memory?path=empire.observations.localSpawnPilotWindow'+key+'&shard=shard3',
        {ok:1,data:JSON.stringify(value)});
    response('/api/user/code?branch=default',{ok:1,modules},2);
    response('/api/user/branches',{ok:1,list:[{branch:'default',activeWorld:true}]},2);
    narrow('',completed);
    narrow('Evidence.index',audit);
    narrow('Status',closed);
    response('/api/game/time?shard=shard3',{ok:1,time:10101});
    http.dispatchers.set('official',mock);
    try {
        const connected=nativeReader.createNativeWindowReader({http,readRoute:reader().options.readRoute});
        assert.equal((await connected.read({expected:q})).closed,true);
        mock.assertNoPendingInterceptors();
    } finally {
        await mock.close();
    }
});

const assert = require('node:assert/strict');
const {test} = require('node:test');
const {request} = require('./helpers/local-spawn-pilot-window-data.cjs');
const {supplyRecord} = require('./helpers/local-spawn-supply-data.cjs');
const load = () => import('../services/LocalSpawnPilotWindowEvidence.js');

test('deduplicates an actual numbered Spawn chain and accepts only matching next-tick transfer evidence', async () => {
    const {collectWindowMilestones} = await load();
    const proof = supplyRecord();
    const q = request({version: proof.version});
    const tick = proof.frame.tick;
    const receipts = [{...proof.birth, spawningSeenAt: 2001}];
    const good = collectWindowMilestones(undefined, {request:q, tick, receipts, supply:[proof]});
    assert.equal(good.pages.milestones.births.length, 1);
    assert.equal(good.pages.supply.records.length, 1);
    assert.equal(collectWindowMilestones(good, {request:q, tick, receipts, supply:[proof]}), good);
    const overlapping = {...proof, frame: {...proof.frame, transfers:[...proof.frame.transfers, ...proof.frame.transfers]}};
    const invalid = collectWindowMilestones(undefined, {request:q, tick, receipts, supply:[overlapping]});
    assert.equal(invalid.pages.supply, undefined);
    assert.equal(collectWindowMilestones(good, {request:{...q,runId:'foreign'},tick:tick + 1}), good);
});

test('a birth without usable same-quota replacement remains separate from capacity recovery', async () => {
    const {collectWindowMilestones} = await load();
    const proof = supplyRecord(), q = request({version:proof.version}), row={...proof.birth,spawningSeenAt:2001};
    const counts0={[row.quotaKey]:2};
    const first = collectWindowMilestones(undefined,{request:q,tick:row.bornAt-1,
        capacity:{counts:counts0, actors:{}}});
    const live = {[row.name]:{requestId:row.requestId,quotaKey:row.quotaKey}};
    const healed = collectWindowMilestones(first,{request:q,tick:row.bornAt,receipts:[row],
        capacity:{counts:{[row.quotaKey]:3},actors:live}});
    assert.deepEqual(healed.pages.milestones.births[0].capacity,
        {beforeTick:row.bornAt-1,before:2,afterTick:row.bornAt,after:3});
    const damaged = collectWindowMilestones(first,{request:q,tick:row.bornAt,receipts:[row],
        capacity:{counts:counts0,actors:{}}});
    assert.equal(damaged.pages.milestones.births[0].capacity,null);
});

test('measures rescue transitions and seals bounded health without inferring T+1 from room totals', async () => {
    const {collectWindowMilestones} = await load();
    const q = request();
    let archive;
    for (let tick = 100; tick <= 200; tick++) {
        const offset = tick - 100;
        const ratio = [0.50, 0.4999, 0.8499, 0.85][offset] ?? 0.85;
        const rescue = offset === 1 || offset === 2;
        archive = collectWindowMilestones(archive, {request:q, tick, health:{energyAvailable:300}, rescue:{ratio,active:rescue}});
    }
    assert.deepEqual(archive.pages.milestones.rescue.map(({kind,tick})=>[kind,tick]), [['enter',101],['hold',102],['exit',103]]);
    assert.equal(archive.pages.health0.blocks[0].firstTick, 100);
    assert.equal(archive.pages.health0.blocks[0].lastTick, 199);
    assert.equal(archive.index.tail.firstTick, 200);
    assert.equal(archive.pages.supply, undefined);
    assert.ok(JSON.stringify(archive).length < 131072 - 4096);
});

test('deduplicates source clocks and records the CPU spent after the existing telemetry boundary', async () => {
    const {recordPilotWindowEvidence,recordPilotWindowCost} = await load();
    const q=request(), window={request:q};
    global.Memory={empire:{observations:{},control:{
        metrics:{rooms:{W49N41:{capturedAt:100,codeVersion:q.version,energyAvailable:500}}},
        telemetry:{updatedAt:100,codeVersion:q.version,totalCpuP95:10}}}};
    global.Game={time:100,creeps:{},spawns:{},cpu:{getUsed:()=>20,bucket:10000,tickLimit:500}};
    global.EmpireTelemetry={totalCpu:12,startedAt:5};
    for(const tick of [100,101]){
        Game.time=tick;
        recordPilotWindowEvidence(window,{tick,version:q.version});
        recordPilotWindowCost(window,tick,{before:20,checkpoint:21,after:23,mainStarted:5});
    }
    const index=Memory.empire.observations.localSpawnPilotWindowEvidence.index;
    assert.equal(index.tail.values.energyAvailable.count,1);
    assert.equal(index.tail.values.cpuP95.count,1);
    assert.equal(index.tail.values.cpu.count,2);
    assert.deepEqual(index.cost.checkpoint,{count:2,min:1,max:1});
    assert.deepEqual(index.cost.evidence,{count:2,min:2,max:2});
    assert.deepEqual(index.cost.total,{count:2,min:18,max:18});
});

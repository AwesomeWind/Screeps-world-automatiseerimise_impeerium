import {PILOT_ROOM, record, uint, validPilotRequest} from './LocalSpawnPilotWindowModel.js';
import {LOCAL_SUPPLY_LIMITS, validateLocalSpawnSupplyRecord} from './LocalSpawnSupplyProof.js';
import {currentCreepPopulation} from '../core/CreepPopulation.js';

export const PILOT_EVIDENCE_PAGE_CHARS = 16384;
const MAX_PAGE_TOTAL = 131072 - 4096 - 4096;
const MAX_MILESTONES = 96;
const BLOCK_TICKS = 100;
const HEALTH_PAGE_BLOCKS = 10;
export const PILOT_HEALTH_KEYS = ['cpu','cpuP95','bucket','memoryChars','controllerTicks','controllerProgress',
    'constructionProgress','energyAvailable','confirmed','unknown','metricsAge'];

function accumulate(prior, value) {
    return prior ? {count:prior.count + 1, min:Math.min(prior.min,value), max:Math.max(prior.max,value)} :
        {count:1,min:value,max:value};
}

function withPage(archive, key, page) {
    const length = JSON.stringify(page).length;
    const nextSizes = {...archive.index.pageSizes, [key]: length};
    const total = Object.values(nextSizes).reduce((sum, value) => sum + value, 0);
    if (length > PILOT_EVIDENCE_PAGE_CHARS || total > MAX_PAGE_TOTAL) {
        return {...archive, index:{...archive.index, capacityLimited:true}};
    }
    return {...archive, pages:{...archive.pages, [key]:page},
        index:{...archive.index, pageSizes:nextSizes}};
}

function basePage(index, kind) {
    return {schemaVersion:1, runId:index.runId, version:index.version, kind};
}

function healthBlock(prior, tick, start, health) {
    const slot = Math.floor((tick - start) / BLOCK_TICKS);
    const block = prior?.slot === slot ? prior : {slot, firstTick:tick, lastTick:tick, frames:0, values:{}};
    const values = {...block.values};
    for (const key of PILOT_HEALTH_KEYS) {
        const value = health?.[key];
        if (!Number.isFinite(value) || value < 0) continue;
        values[key] = accumulate(values[key],value);
    }
    return {...block, lastTick:tick, frames:block.frames + 1, values};
}

function receiptProjection(row, q, tick) {
    const match = typeof row?.requestId === 'string' && /^REQ_SPAWN_(\d+)_\d+$/.exec(row.requestId);
    if (!match || row.roomName !== PILOT_ROOM || !['miner','hauler'].includes(row.role) ||
        !uint(row.admittedAt) || row.admittedAt < q.activationAtTick || row.admittedAt > tick ||
        Number(match[1]) > row.admittedAt || Number(match[1]) + 1 !== row.expireAt || row.admittedAt > row.expireAt ||
        !uint(row.observeUntil) || row.observeUntil < row.admittedAt ||
        !['spawn_accepted','spawning','born','unknown'].includes(row.state)) return null;
    if (typeof row.name !== 'string' || row.name.length > 100 || typeof row.quotaKey !== 'string' ||
        row.quotaKey.length > 100 || typeof row.spawnName !== 'string' || row.spawnName.length > 100) return null;
    const {requestId, roomName, role, state, admittedAt, expireAt, observeUntil, name, quotaKey, spawnName} = row;
    const spawningSeenAt = uint(row.spawningSeenAt) && row.spawningSeenAt >= admittedAt &&
        row.spawningSeenAt <= Math.min(tick, observeUntil) ? row.spawningSeenAt : null;
    const bornAt = state === 'born' && uint(row.bornAt) && row.bornAt >= admittedAt &&
        row.bornAt <= Math.min(tick, observeUntil) && (spawningSeenAt === null || spawningSeenAt <= row.bornAt)
        ? row.bornAt : null;
    if (state === 'born' && bornAt === null) return null;
    return {requestId, roomName, role, state, admittedAt, expireAt, observeUntil, spawningSeenAt, bornAt, name, quotaKey, spawnName};
}

function rescueTransition(previous, current, tick) {
    if (!previous || previous.tick + 1 !== tick || typeof current?.active !== 'boolean' ||
        !Number.isFinite(current.ratio) || current.ratio < 0 || current.ratio > 1) return null;
    if (!previous.active && current.active && current.ratio < 0.5) return {kind:'enter', tick, ratio:current.ratio};
    if (previous.active && current.active && !previous.holdRecorded && current.ratio >= 0.5 && current.ratio < 0.85)
        return {kind:'hold', tick, ratio:current.ratio};
    if (previous.active && !current.active && current.ratio >= 0.85) return {kind:'exit', tick, ratio:current.ratio};
    return null;
}

function capacityRecovered(previous, observed, row, tick) {
    if (previous?.tick !== tick - 1 || row.bornAt !== tick) return null;
    const actor = observed?.actors?.[row.name];
    const before = previous.counts[row.quotaKey] ?? 0;
    const after = observed?.counts?.[row.quotaKey];
    if (actor?.requestId !== row.requestId || actor.quotaKey !== row.quotaKey ||
        !uint(before) || !uint(after) || after <= before) return null;
    return {beforeTick:previous.tick,before,afterTick:tick,after};
}

export function collectWindowMilestones(store, facts) {
    const {request, tick, health, receipts, supply, rescue, capacity, sourceTicks} = facts;
    if (!validPilotRequest(request) || !uint(tick) || tick < request.activationAtTick || tick >= request.endsAtTick ||
        (store && (store.index.runId !== request.runId || store.index.version !== request.version ||
            store.index.throughTick >= tick))) return store;
    const initial = store ?? {index:{schemaVersion:1, runId:request.runId, version:request.version, throughTick:null,
        pageSizes:{}, tail:null, rescueState:null, capacity:null, capacityLimited:false, missingFrames:0}, pages:{}};
    let archive = {...initial, index:{...initial.index, throughTick:tick,
        missingFrames: initial.index.missingFrames + tick - (initial.index.throughTick ?? request.activationAtTick - 1) - 1}};
    if (sourceTicks) archive.index.sourceTicks = sourceTicks;
    const nextBlock = healthBlock(initial.index.tail, tick, request.activationAtTick, health);
    const flushBlock = block => {
        const key = 'health' + Math.floor(block.slot / HEALTH_PAGE_BLOCKS);
        const page = archive.pages[key] ?? {...basePage(archive.index, 'health'), blocks:[]};
        archive = withPage(archive, key, {...page, blocks:[...page.blocks, block]});
    };
    if (initial.index.tail && initial.index.tail.slot !== nextBlock.slot) flushBlock(initial.index.tail);
    if ((tick - request.activationAtTick + 1) % BLOCK_TICKS === 0 || tick === request.endsAtTick - 1) {
        flushBlock(nextBlock);
        archive.index.tail = null;
    } else archive.index.tail = nextBlock;

    const previousRescue = initial.index.rescueState;
    const transition = rescueTransition(previousRescue, rescue, tick);
    const cycleStartTick = transition?.kind === 'enter' ? tick :
        previousRescue?.active && previousRescue.tick + 1 === tick ? previousRescue.cycleStartTick : null;
    const holdRecorded = transition?.kind === 'hold' ||
        previousRescue?.holdRecorded === true && previousRescue.tick + 1 === tick;
    archive.index.rescueState = typeof rescue?.active === 'boolean' && Number.isFinite(rescue.ratio) &&
        rescue.ratio >= 0 && rescue.ratio <= 1 ?
        {tick, active:rescue.active, holdRecorded:rescue.active && holdRecorded,
            cycleStartTick:rescue.active ? cycleStartTick : null} : null;
    const current = archive.pages.milestones;
    archive.index.capacity = record(capacity?.counts) && Object.keys(capacity.counts).length <= 32 ?
        {tick,counts:{...capacity.counts}} : null;
    let births = current?.births ?? [], outstanding = current?.outstanding ?? [];
    for (const source of receipts ?? []) {
        const row = receiptProjection(source, request, tick);
        if (!row || births.some(entry => entry.requestId === row.requestId)) continue;
        const index = outstanding.findIndex(entry => entry.requestId === row.requestId);
        const previous = outstanding[index];
        if (previous && ['role','admittedAt','expireAt','observeUntil','name','quotaKey','spawnName']
            .some(key => previous[key] !== row[key])) continue;
        if (row.bornAt !== null) {
            if (births.length < MAX_MILESTONES) {
                births = [...births,{...row,capacity:capacityRecovered(initial.index.capacity,capacity,row,tick)}];
            } else archive.index.capacityLimited = true;
            if (index >= 0) outstanding = outstanding.filter((_, position) => position !== index);
        } else if (row.state !== 'born') {
            if (index >= 0) {
                if (JSON.stringify(previous) !== JSON.stringify(row)) {
                    outstanding = outstanding.slice();
                    outstanding[index] = row;
                }
            } else if (outstanding.length < MAX_MILESTONES) outstanding = [...outstanding,row];
            else archive.index.capacityLimited = true;
        }
    }
    let transitions = current?.rescue ?? [];
    if (transition) {
        if (transitions.length < MAX_MILESTONES) transitions = [...transitions,{...transition,cycleStartTick}];
        else archive.index.capacityLimited = true;
    }
    if ((births.length || outstanding.length || transitions.length) &&
        (births !== current?.births || outstanding !== current?.outstanding || transitions !== current?.rescue)) {
        const page = {...basePage(archive.index,'milestones'), births, outstanding, rescue:transitions};
        archive = withPage(archive,'milestones',page);
    }
    if (supply?.length) {
        const records = [...(archive.pages.supply?.records ?? [])];
        const prior = records.length;
        for (const item of supply) {
            if (!validateLocalSpawnSupplyRecord(item) || item.version !== request.version ||
                item.frame.tick !== tick || item.birth.admittedAt < request.activationAtTick ||
                !archive.pages.milestones?.births.some(row =>
                    ['requestId','role','admittedAt','bornAt','expireAt','observeUntil','name','quotaKey','spawnName']
                        .every(key => row[key] === item.birth[key])) ||
                records.some(row => row.birth.requestId === item.birth.requestId)) continue;
            if (records.length < LOCAL_SUPPLY_LIMITS.records) records.push(item);
            else archive.index.capacityLimited = true;
        }
        if (records.length > prior) archive = withPage(archive,'supply',{...basePage(archive.index,'supply'),records});
    }
    return archive;
}

function readCapacity() {
    const actors = {}, counts = {};
    for (const entry of currentCreepPopulation()) {
        if (!entry.usableForRole || entry.roomName !== PILOT_ROOM ||
            Game.creeps[entry.name]?.room?.name !== PILOT_ROOM) continue;
        const memory = entry.memory;
        const quota = memory.role === 'hauler' ? 'hauler:' + PILOT_ROOM + ':core' :
            memory.role === 'miner' && /^[0-9a-f]{24}$/.test(memory.sourceId ?? '') ? 'miner:' + PILOT_ROOM + ':' + memory.sourceId : null;
        if (!quota) continue;
        counts[quota] = (counts[quota] ?? 0) + 1;
        if (memory.localSpawnRequestId && memory.quotaKey === quota)
            actors[entry.name] = {requestId:memory.localSpawnRequestId,quotaKey:quota};
    }
    return {actors, counts};
}

function readHealth(room, telemetry, tick, request, previous = {}) {
    const metricAge = tick - (room?.capturedAt ?? -Infinity);
    const roomIsFresh = metricAge >= 0 && metricAge <= 10 && room.codeVersion === request.version &&
        room.capturedAt >= request.activationAtTick;
    const health = {cpu:global.EmpireTelemetry?.totalCpu, bucket:Game.cpu?.bucket};
    const sourceTicks = {...previous};
    const cpuAge = tick - (telemetry?.updatedAt ?? -Infinity);
    if (cpuAge >= 0 && cpuAge <= 10 && telemetry.codeVersion === request.version &&
        telemetry.updatedAt >= request.activationAtTick && telemetry.updatedAt > (previous.telemetry ?? -1)) {
        health.cpuP95 = telemetry.totalCpuP95;
        sourceTicks.telemetry = telemetry.updatedAt;
    }
    if (roomIsFresh) health.metricsAge = metricAge;
    if (roomIsFresh && room.capturedAt > (previous.room ?? -1)) {
        Object.assign(health, {controllerTicks:room.controllerTicksToDowngrade, controllerProgress:room.controllerProgress,
            constructionProgress:room.constructionProgressSum, energyAvailable:room.energyAvailable,
            confirmed:room.resourceFeedbackTotals?.confirmedDeliveryAmount, unknown:room.resourceFeedbackTotals?.confirmationUnknown});
        sourceTicks.room = room.capturedAt;
        if (metricAge === 0 && typeof global.RawMemory?.get === 'function') health.memoryChars = RawMemory.get().length;
    }
    return {health,sourceTicks};
}

export function recordPilotWindowEvidence(window, now) {
    const start = Game.cpu?.getUsed?.(), limit = Game.cpu?.tickLimit;
    if (!Number.isFinite(start) || !Number.isFinite(limit) || !(Game.cpu.bucket >= 5000) || limit - start < 7) return;
    const observations = Memory.empire.observations;
    const before = observations.localSpawnPilotWindowEvidence;
    const control = Memory.empire.control;
    const phase = global.RoomPhase?.[PILOT_ROOM];
    const stage = global.LocalSpawnPilotSupplyCapture;
    const supply = stage?.runId === window.request.runId && stage.tick === now.tick ? stage.records : undefined;
    const rescue = phase?.recovery?.evaluatedAt === now.tick ?
        {active:Memory.rooms?.[PILOT_ROOM]?.recoverySpawnRescue, ratio:phase.spawnEnergyRatio} : undefined;
    const receipts = Object.values(Memory.empire.localSpawnReceipts ?? {}).slice(0, LOCAL_SUPPLY_LIMITS.receipts);
    const next = collectWindowMilestones(before, {request:window.request, tick:now.tick, receipts, supply, rescue,capacity:readCapacity(),
        ...readHealth(control.metrics?.rooms?.[PILOT_ROOM], control.telemetry, now.tick, window.request,before?.index?.sourceTicks)});
    const end = Game.cpu.getUsed();
    if (Number.isFinite(end) && end >= start && end - start < 2 && limit - end >= 5 &&
        next !== before && observations.localSpawnPilotWindowEvidence === before)
        observations.localSpawnPilotWindowEvidence = next;
}

export function recordPilotWindowCost(window, tick, {before, checkpoint, after, mainStarted}) {
    const archive = Memory.empire.observations?.localSpawnPilotWindowEvidence;
    if (archive?.index?.runId !== window.request.runId || archive.index.cost?.tick >= tick ||
        ![before,checkpoint,after,mainStarted].every(Number.isFinite) || mainStarted < 0 ||
        before < mainStarted || checkpoint < before || after < checkpoint || Game.cpu.tickLimit - after < 5) return;
    const previous = archive.index.cost;
    archive.index.cost = {tick,checkpoint:accumulate(previous?.checkpoint,checkpoint-before),
        evidence:accumulate(previous?.evidence,after-checkpoint),total:accumulate(previous?.total,after-mainStarted)};
}

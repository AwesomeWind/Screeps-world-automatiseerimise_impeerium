import {PILOT_SPAN, PILOT_FRESH_TICKS, record, samePilotRequest, uint, validPilotCheckpoint} from '../src/services/LocalSpawnPilotWindowModel.js';
import {PILOT_EVIDENCE_PAGE_CHARS, PILOT_HEALTH_KEYS} from '../src/services/LocalSpawnPilotWindowEvidence.js';
import {LOCAL_SUPPLY_LIMITS, validateLocalSpawnSupplyRecord} from '../src/services/LocalSpawnSupplyProof.js';

export function matchesWindow(value, request) {
    return record(value) && value.schemaVersion === 1 && value.runId === request.runId &&
        value.version === request.version;
}

export function validTerminalSummary(summary, expected) {
    const {terminal, request} = summary ?? {};
    return validPilotCheckpoint(summary) && samePilotRequest(request, expected) &&
        summary.status === 'terminal' && summary.pending === undefined && record(terminal) &&
        typeof terminal.reason === 'string' && uint(terminal.closedAtTick) && uint(terminal.closedAtMs) &&
        (terminal.closureVerifiedAtTick === null || uint(terminal.closureVerifiedAtTick) &&
            terminal.closureVerifiedAtTick > Math.max(terminal.closedAtTick, summary.lastCompletedTick ?? 0));
}

const allowedPage = /^health(?:[0-9]|10)$|^(?:milestones|supply)$/;
export function validEvidenceIndex(index, summary) {
    if (!matchesWindow(index, summary.request) || !uint(index.throughTick) ||
        index.throughTick < summary.request.activationAtTick || index.throughTick > summary.lastCompletedTick ||
        !record(index.pageSizes) || typeof index.capacityLimited !== 'boolean' || !uint(index.missingFrames)) return false;
    const rows = Object.entries(index.pageSizes);
    return rows.length <= 13 && rows.every(([key, size]) => allowedPage.test(key) && uint(size) &&
        size > 0 && size <= PILOT_EVIDENCE_PAGE_CHARS) &&
        rows.reduce((total, [,size]) => total + size, 0) <= 131072 - 8192;
}

function validBlock(block, from, to) {
    return record(block) && uint(block.slot) && uint(block.firstTick) && uint(block.lastTick) &&
        block.firstTick >= from + block.slot * 100 && block.lastTick < from + (block.slot + 1) * 100 &&
        block.firstTick <= block.lastTick && block.lastTick <= to &&
        uint(block.frames) && block.frames > 0 && block.frames <= block.lastTick - block.firstTick + 1 &&
        record(block.values) && Object.entries(block.values).every(([key, value]) =>
            PILOT_HEALTH_KEYS.includes(key) && uint(value?.count) && value.count > 0 && value.count <= block.frames &&
            Number.isFinite(value.min) && Number.isFinite(value.max) && value.min >= 0 && value.min <= value.max);
}

export function validWindowPage(key, page, index, summary) {
    if (!matchesWindow(page, summary.request) || JSON.stringify(page).length !== index.pageSizes[key]) return false;
    if (key.startsWith('health')) {
        const pageNumber = Number(key.slice(6));
        return page.kind === 'health' && Array.isArray(page.blocks) && page.blocks.length > 0 && page.blocks.length <= 10 &&
            page.blocks.every((block, position) => validBlock(block, summary.request.activationAtTick, index.throughTick) &&
                Math.floor(block.slot / 10) === pageNumber && (position === 0 || block.slot > page.blocks[position - 1].slot));
    }
    if (key === 'milestones') return page.kind === key &&
        [page.births, page.outstanding, page.rescue].every(rows => Array.isArray(rows) && rows.length <= 96);
    return key === 'supply' && page.kind === key && Array.isArray(page.records) && page.records.length <= LOCAL_SUPPLY_LIMITS.records;
}

export function matchesCurrentClose(current, summary) {
    const q = summary.request;
    return matchesWindow(current, q) && current.requestId === q.requestId && current.shard === q.shard &&
        current.roomName === q.roomName && current.active === false && current.legacySelector === null &&
        current.protectedClosed === true && uint(current.tick) &&
        uint(summary.terminal.closureVerifiedAtTick) &&
        current.closureVerifiedAtTick === summary.terminal.closureVerifiedAtTick && current.tick >= current.closureVerifiedAtTick;
}

export function reviewNativeWindow({summary, pages, index, current, expected, referenceTick}) {
    const valid = validTerminalSummary(summary, expected);
    const closed = valid && matchesCurrentClose(current, summary) && uint(referenceTick) &&
        referenceTick >= current.tick && referenceTick - current.tick <= PILOT_FRESH_TICKS;
    const windowComplete = valid && summary.terminal.reason === 'complete' &&
        summary.completedTicks === PILOT_SPAN + 1 && summary.lastCompletedTick === expected.endsAtTick - 1 &&
        summary.terminal.closedAtTick === summary.lastCompletedTick && summary.terminal.closedAtMs === summary.lastClockMs;
    const report = {closed, windowComplete, acceptancePassed:false,
        reason:closed ? null : 'close_unconfirmed', business:{births:[], outstanding:[],
            capacityRecovery:{status:'missing',records:[]},supply:{status:'missing',records:[]},
            rescue:{status:'missing',transitions:[]}}, health:[]};
    if (!valid || index == null) return report;
    if (!validEvidenceIndex(index, summary) ||
        Object.keys(pages).length !== Object.keys(index.pageSizes).length ||
        Object.entries(pages).some(([key, page]) => !validWindowPage(key, page, index, summary)) ||
        index.tail && !validBlock(index.tail, expected.activationAtTick, index.throughTick)) {
        return {...report, reason:'evidence_mismatch'};
    }
    const inWindow = tick => uint(tick) && tick >= expected.activationAtTick && tick <= index.throughTick;
    const milestones = pages.milestones;
    const births = (milestones?.births ?? []).filter(row => row?.roomName === expected.roomName &&
        /^REQ_SPAWN_\d+_\d+$/.test(row.requestId) && row.state === 'born' && ['miner','hauler'].includes(row.role) &&
        inWindow(row.admittedAt) && inWindow(row.bornAt) && row.bornAt >= row.admittedAt);
    const records = (pages.supply?.records ?? []).filter(row => validateLocalSpawnSupplyRecord(row) &&
        row.version === expected.version && inWindow(row.frame.tick) && inWindow(row.frame.action.tick) &&
        births.some(birth => ['requestId','role','admittedAt','bornAt','expireAt','observeUntil','name','quotaKey','spawnName']
            .every(key => birth[key] === row.birth[key])));
    const capacity = births.filter(row => {
        const change = row.capacity;
        return change?.afterTick === row.bornAt && change.beforeTick === row.bornAt - 1 && inWindow(change.beforeTick) &&
            uint(change.before) && uint(change.after) && change.after > change.before;
    }).map(row=>({requestId:row.requestId,quotaKey:row.quotaKey,...row.capacity}));
    const transitions = (milestones?.rescue ?? []).filter(row => inWindow(row?.tick) &&
        (row.kind === 'enter' && row.ratio >= 0 && row.ratio < 0.5 ||
         row.kind === 'hold' && row.ratio >= 0.5 && row.ratio < 0.85 ||
         row.kind === 'exit' && row.ratio >= 0.85 && row.ratio <= 1));
    const hasRescue = transitions.some(enter => enter.kind === 'enter' && enter.cycleStartTick === enter.tick &&
        transitions.some(hold => hold.kind === 'hold' && hold.cycleStartTick === enter.tick && hold.tick > enter.tick &&
            transitions.some(exit => exit.kind === 'exit' && exit.cycleStartTick === enter.tick && exit.tick > hold.tick)));
    report.business = {births, outstanding:milestones?.outstanding ?? [],
        capacityRecovery:{status:capacity.length ? 'observed' : 'missing',records:capacity},
        supply:{status:records.length ? 'observed' : 'missing', records,
            atCapacity:(pages.supply?.records?.length ?? 0) === LOCAL_SUPPLY_LIMITS.records},
        rescue:{status:hasRescue ? 'observed' : transitions.length ? 'partial' : 'missing', transitions}};
    report.health = Object.values(pages).flatMap(page=>page.kind === 'health' ? page.blocks : []);
    if (index.tail) report.health.push(index.tail);
    report.health.sort((a,b)=>a.slot-b.slot);
    report.evidenceThroughTick = index.throughTick;
    report.missingEvidenceFrames = index.missingFrames + summary.lastCompletedTick - index.throughTick;
    report.capacityLimited = index.capacityLimited;
    if (uint(index.cost?.tick) && index.cost.tick >= expected.activationAtTick && index.cost.tick <= summary.lastCompletedTick)
        report.postTelemetryCpu = index.cost;
    return report;
}

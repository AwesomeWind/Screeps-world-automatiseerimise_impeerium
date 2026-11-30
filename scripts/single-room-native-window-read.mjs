import {createHash} from 'node:crypto';
import {gunzipSync} from 'node:zlib';
import {PILOT_FRESH_MS, PILOT_FRESH_TICKS, PILOT_SPAN, PILOT_WALL_MS, uint, validPilotApproval,
    validPilotRequest} from '../src/services/LocalSpawnPilotWindowModel.js';
import {validTerminalSummary, validEvidenceIndex, validWindowPage, matchesCurrentClose, reviewNativeWindow} from './single-room-native-window-review.mjs';

const A01 = '🇺🇲 美国A01 | IEPL | x1.5';
const root = 'empire.observations.localSpawnPilotWindow';
const memoryPath = path => '/api/user/memory?path=' + encodeURIComponent(path) + '&shard=shard3';
const hash = value => createHash('sha256').update(value).digest('hex');
const fault = code => Object.assign(Error(code), {code});

const fixedMemoryPaths = new Set([
    root, root+'Status', root+'Evidence.index', 'empire.control.metrics.rooms.W49N41', 'empire.control.telemetry'
]);

// Adapter for the existing read-only ScreepsHttp client. The older pilot
// collector's whole-Memory adapter intentionally has a different allowlist.
export function createNativeWindowReader({http, readRoute}) {
    const profile = http?.config?.profiles?.official;
    if (http?.config?.accessMode !== 'read-only' || profile?.baseUrl !== 'https://screeps.com' ||
        !['http://127.0.0.1:7897','http://127.0.0.1:7897/'].includes(profile.httpProxy) ||
        !Array.isArray(profile.deployBranches) || profile.deployBranches.length ||
        typeof http.request !== 'function' || typeof readRoute !== 'function') throw fault('invalid_binding');
    const scope = {profile:'official',shard:'shard3'};
    const get = (path, {signal}) => {
        if (path === '/api/user/code?branch=default') return http.request(scope,'code',{branch:'default'},signal);
        if (path === '/api/user/branches') return http.request(scope,'branches',{},signal);
        if (path === '/api/game/time?shard=shard3') return http.request(scope,'time',{shard:'shard3'},signal);
        const url = new URL(path,'https://screeps.com');
        const key = url.searchParams.get('path');
        const page = key?.startsWith(root+'Evidence.pages.') ? key.slice((root+'Evidence.pages.').length) : null;
        if (url.origin === 'https://screeps.com' && url.pathname === '/api/user/memory' &&
            url.searchParams.size === 2 && url.searchParams.get('shard') === 'shard3' &&
            (fixedMemoryPaths.has(key) || /^(?:health(?:[0-9]|10)|milestones|supply)$/.test(page ?? ''))) {
            return http.request(scope,'memory',{path:key,shard:'shard3'},signal);
        }
        throw fault('read_scope_changed');
    };
    return {
        prepare: options => prepareNativeWindowArm({...options,get,readRoute}),
        read: options => readNativeWindow({...options,get,readRoute})
    };
}

async function boundedRead(path, {get, readRoute, signal}) {
    const deadline = new AbortController();
    const timer = setTimeout(() => deadline.abort(fault('request_deadline')), 15000);
    const readSignal = signal ? AbortSignal.any([signal,deadline.signal]) : deadline.signal;
    let abort;
    try {
        readSignal.throwIfAborted();
        const cancelled = new Promise((_, reject) => {
            abort = () => reject(readSignal.reason);
            readSignal.addEventListener('abort', abort, {once:true});
        });
        const call = (async () => {
            const route = await readRoute({signal:readSignal, deadlineMs:Date.now()+15000});
            readSignal.throwIfAborted();
            if (route?.node !== A01 || route.readOnly !== true) throw fault('a01_selector_changed');
            const response = await get(path, {signal:readSignal});
            readSignal.throwIfAborted();
            if (response?.ok !== 1) throw fault('invalid_response');
            return response;
        })();
        return await Promise.race([cancelled, call]);
    } finally {
        clearTimeout(timer);
        if (abort) readSignal.removeEventListener('abort', abort);
    }
}

function decodeMemory(response) {
    if (response.data === null) return null;
    if (typeof response.data !== 'string' || response.data.length > 131072) throw fault('memory_invalid');
    const value = response.data.startsWith('gz:') ?
        gunzipSync(Buffer.from(response.data.slice(3), 'base64'), {maxOutputLength:65536}).toString('utf8') : response.data;
    if (value.length > 16384) throw fault('memory_read_limit');
    return JSON.parse(value);
}

async function verifyRelease(read, expected) {
    const code = await read('/api/user/code?branch=default');
    const {main, 'main.js.map':map} = code.modules ?? {};
    if (typeof main !== 'string' || typeof map !== 'string' ||
        hash(main) !== expected.mainSha256 || hash(map) !== expected.mapSha256 ||
        main.match(/\bconst SERVICE_VERSION\s*=\s*['"]([^'"]+)['"]/)?.[1] !== expected.version)
        throw fault('artifact_changed');
    const branches = await read('/api/user/branches');
    const active = branches.list?.filter(branch => branch.activeWorld === true);
    if (active?.length !== 1 || active[0].branch !== 'default') throw fault('branch_changed');
}

// Produces the two bound fields for a separately authorized future write. It cannot write Memory.
export async function prepareNativeWindowArm({get, readRoute, release, runId, requestId, signal, now = Date.now}) {
    const began = now();
    const bounded = new AbortController();
    const timer = setTimeout(() => bounded.abort(fault('preflight_deadline')), PILOT_FRESH_MS);
    try {
        const combined = signal ? AbortSignal.any([signal,bounded.signal]) : bounded.signal;
        const read = path => boundedRead(path, {get,readRoute,signal:combined});
        const memory = async path => decodeMemory(await read(memoryPath(path)));
        await verifyRelease(read, release);
        const home = await memory('empire.control.metrics.rooms.W49N41');
        const telemetry = await memory('empire.control.telemetry');
        const sample = home?.homePreflight;
        const protectedKeys = ['localPilot','remoteMining','reconDeparture','economicDeparture','nativeTrial',
            'homeEvidence','trialEvidence','goalPlanning','market','schedulerEnforce'];
        if (home?.codeVersion !== release.version || telemetry?.codeVersion !== release.version || !sample ||
            sample.capturedAt !== home.capturedAt || sample.controllerOwned !== true || sample.roomVisible !== true ||
            sample.hostiles !== 0 || sample.localReceiptCount !== 0 ||
            protectedKeys.some(key => sample.permissions?.[key] !== false) || sample.permissions?.governorShadow !== true ||
            !Number.isFinite(home.energyAvailable) || home.energyAvailable < 50 ||
            !Number.isFinite(sample.controllerEmergencyTicks) || !Number.isFinite(home.controllerTicksToDowngrade) ||
            home.controllerTicksToDowngrade < Math.max(5000,sample.controllerEmergencyTicks) ||
            home.recovery?.mode !== 'normal' || home.recovery.evaluatedAt !== home.capturedAt ||
            !['miner','hauler'].every(role => uint(home.recovery.coreUsable?.[role]) && home.recovery.coreUsable[role] > 0 &&
                home.recovery.coreUpcoming?.[role] === 0) || !Array.isArray(sample.spawns) ||
            !sample.spawns.some(spawn => spawn.active === true) || sample.spawns.some(spawn => spawn.busy !== false))
            throw fault('preflight_home_unproved');
        const {time:referenceTick} = await read('/api/game/time?shard=shard3');
        const issuedAtMs = now();
        if (!uint(referenceTick) || !uint(issuedAtMs) || issuedAtMs < began || issuedAtMs - began >= PILOT_FRESH_MS ||
            ![home.capturedAt,telemetry.updatedAt].every(tick =>
                uint(tick) && tick <= referenceTick && referenceTick - tick <= PILOT_FRESH_TICKS)) throw fault('preflight_stale');
        const activationAtTick = referenceTick + 1;
        const {branch,shard,roomName,version,mainSha256,mapSha256} = release;
        const request = {schemaVersion:1,runId,requestId,branch,shard,roomName,version,mainSha256,mapSha256,
            preflightTick:home.capturedAt,activationAtTick,endsAtTick:activationAtTick+PILOT_SPAN+1,
            issuedAtMs,expiresAtMs:issuedAtMs+PILOT_WALL_MS};
        const approval = {schemaVersion:1,request:{...request},referenceTick,telemetryTick:telemetry.updatedAt};
        if (!validPilotApproval(approval,request)) throw fault('activation_preflight_stale');
        return {request,approval};
    } finally {
        clearTimeout(timer);
    }
}

// The caller supplies the existing A01 route reader and read-only HTTP transport.
// Importing this module performs no I/O and supplies no production credentials.
export async function readNativeWindow({get, readRoute, expected, signal}) {
    try {
        if (!validPilotRequest(expected) || typeof get !== 'function' || typeof readRoute !== 'function')
            throw fault('invalid_binding');
        const read = path => boundedRead(path, {get, readRoute, signal});
        const memory = async path => decodeMemory(await read(memoryPath(path)));
        await verifyRelease(read, expected);

        const summary = await memory(root);
        if (!validTerminalSummary(summary, expected)) throw fault('terminal_unconfirmed');
        const index = await memory(root + 'Evidence.index');
        const pages = {};
        if (index !== null) {
            if (!validEvidenceIndex(index, summary)) throw fault('evidence_index_invalid');
            for (const key of Object.keys(index.pageSizes)) {
                const page = await memory(root + 'Evidence.pages.' + key);
                if (!validWindowPage(key, page, index, summary)) throw fault('evidence_page_invalid');
                pages[key] = page;
            }
        }
        const current = await memory(root + 'Status');
        if (!matchesCurrentClose(current, summary)) throw fault('close_unconfirmed');
        await verifyRelease(read, expected);
        const clock = await read('/api/game/time?shard=shard3');
        return reviewNativeWindow({summary,pages,index,current,expected,referenceTick:clock.time});
    } catch (error) {
        const reason = typeof error?.code === 'string' && /^[a-z_]{1,40}$/.test(error.code) ? error.code : 'read_failed';
        return {closed:false,windowComplete:false,acceptancePassed:false,reason};
    }
}

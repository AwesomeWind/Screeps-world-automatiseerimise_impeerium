export const PILOT_ROOM = 'W49N41';
export const PILOT_SHARD = 'shard3';
export const PILOT_SPAN = 10000;
export const PILOT_WALL_MS = 16 * 60 * 60 * 1000;
export const PILOT_FRESH_MS = 30000;
export const PILOT_FRESH_TICKS = 10;

const requestFields = ['schemaVersion', 'runId', 'requestId', 'branch', 'shard', 'roomName', 'version',
    'mainSha256', 'mapSha256', 'activationAtTick', 'endsAtTick', 'issuedAtMs', 'expiresAtMs', 'preflightTick'];
const id = value => typeof value === 'string' && /^[\w-]{1,64}$/.test(value);
const hash = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
export const uint = value => Number.isSafeInteger(value) && value >= 0;
export const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);

export function validPilotRequest(q) {
    return record(q) && Object.keys(q).length === requestFields.length && q.schemaVersion === 1 &&
        id(q.runId) && id(q.requestId) && q.branch === 'default' && q.shard === PILOT_SHARD &&
        q.roomName === PILOT_ROOM && typeof q.version === 'string' && /^\d{13}$/.test(q.version) &&
        hash(q.mainSha256) && hash(q.mapSha256) &&
        [q.activationAtTick, q.endsAtTick, q.issuedAtMs, q.expiresAtMs, q.preflightTick].every(uint) &&
        q.activationAtTick > 0 && q.endsAtTick === q.activationAtTick + PILOT_SPAN + 1 &&
        q.expiresAtMs - q.issuedAtMs === PILOT_WALL_MS &&
        q.activationAtTick >= q.preflightTick && q.activationAtTick - q.preflightTick <= PILOT_FRESH_TICKS;
}

export function samePilotRequest(a, b) {
    return validPilotRequest(a) && validPilotRequest(b) && requestFields.every(key => a[key] === b[key]);
}

export function validPilotApproval(approval, request) {
    if (approval?.schemaVersion !== 1 || !samePilotRequest(approval.request, request) ||
        !uint(approval.referenceTick) || approval.referenceTick + 1 !== request.activationAtTick ||
        !uint(approval.telemetryTick)) return false;
    return [request.preflightTick, approval.telemetryTick].every(tick =>
        tick <= approval.referenceTick && request.activationAtTick - tick <= PILOT_FRESH_TICKS);
}

function checkScope(q, facts, clock) {
    if (!clock || !uint(clock.tick) || !uint(clock.nowMs)) return 'invalid_clock';
    if (clock.version !== q.version || clock.shard !== q.shard) return 'scope_changed';
    if (clock.nowMs < q.issuedAtMs || clock.tick < q.activationAtTick) return 'invalid_clock';
    if (clock.nowMs >= q.expiresAtMs) return 'wall_deadline';
    if (clock.tick >= q.endsAtTick) return 'tick_deadline';
    if (!samePilotRequest(q, facts?.request) || facts?.legacySelector !== null) return 'request_changed';
    if (!validPilotApproval(facts.approval, q)) return 'preflight_binding_changed';
    if (facts.roomName !== PILOT_ROOM || facts.safe !== true) return 'unsafe_scope';
    return null;
}

export function admitWindow(store, request, facts, clock) {
    const reject = reason => ({status: 'rejected', reason, store});
    if (store !== undefined) return reject('slot_occupied');
    if (!validPilotRequest(request)) return reject('invalid_request');
    const reason = checkScope(request, facts, clock);
    if (reason) return reject(reason);
    if (clock.tick !== request.activationAtTick || clock.nowMs - request.issuedAtMs > PILOT_FRESH_MS)
        return reject('admission_expired');
    if (facts.admissionReady !== true) return reject('admission_unproved');
    return {status: 'active', reason: null, store: {
        schemaVersion: 1, status: 'active', request: {...request}, acceptedAtMs: clock.nowMs,
        lastClockMs: clock.nowMs, lastCompletedTick: null, completedTicks: 0
    }};
}

export function assessPilotPermission(store, facts, clock) {
    const result = reason => ({allowed: reason === null, runId: store?.request?.runId ?? null,
        tick: clock?.tick ?? null, reason});
    if (!store || store.schemaVersion !== 1 || store.status !== 'active' || store.pending !== undefined ||
        !validPilotRequest(store.request)) return result('inactive');
    const scope = checkScope(store.request, facts, clock);
    if (scope) return result(scope);
    if (!validPilotCheckpoint(store)) return result('invalid_checkpoint');
    if (clock.nowMs < store.lastClockMs || clock.tick < (store.lastCompletedTick ?? 0))
        return result('clock_rollback');
    if (clock.tick === store.lastCompletedTick) return result('tick_already_completed');
    const expected = store.lastCompletedTick === null ? store.request.activationAtTick : store.lastCompletedTick + 1;
    return result(clock.tick === expected ? null : 'tick_gap');
}

export function validPilotCheckpoint(store) {
    if (!record(store) || store.schemaVersion !== 1 || !validPilotRequest(store.request) ||
        ![store.acceptedAtMs, store.lastClockMs, store.completedTicks].every(uint) ||
        store.acceptedAtMs < store.request.issuedAtMs ||
        store.acceptedAtMs - store.request.issuedAtMs > PILOT_FRESH_MS ||
        store.lastClockMs < store.acceptedAtMs || store.lastClockMs >= store.request.expiresAtMs ||
        store.completedTicks > PILOT_SPAN + 1) return false;
    return store.completedTicks === 0 ? store.lastCompletedTick === null :
        store.lastCompletedTick === store.request.activationAtTick + store.completedTicks - 1;
}

export function closePilotWindow(store, reason, clock) {
    if (store?.status !== 'active' || store.pending !== undefined || !validPilotCheckpoint(store) ||
        !uint(clock?.tick) || !uint(clock?.nowMs)) return store;
    return {...store, status: 'terminal',
        terminal:{reason, closedAtTick:clock.tick, closedAtMs:clock.nowMs, closureVerifiedAtTick:null}};
}

export function advanceWindow(store, frame, clock) {
    const permission = assessPilotPermission(store, frame, clock);
    if (permission.reason === 'tick_already_completed' || store?.status !== 'active') return store;
    if (!permission.allowed) return closePilotWindow(store, permission.reason, clock);
    if (frame.completed !== true) return closePilotWindow(store, 'tick_incomplete', clock);
    const next = {...store, lastCompletedTick:clock.tick, lastClockMs:clock.nowMs, completedTicks:store.completedTicks + 1};
    return clock.tick === store.request.endsAtTick - 1 ? closePilotWindow(next, 'complete', clock) : next;
}

export function confirmPilotClosure(store, clock, legacySelector) {
    if (store?.status !== 'terminal' || store.pending !== undefined ||
        !validPilotCheckpoint(store) || store.terminal?.closureVerifiedAtTick !== null || legacySelector !== null ||
        clock?.version !== store.request.version || clock.shard !== store.request.shard ||
        !uint(store.terminal.closedAtTick) || !uint(store.terminal.closedAtMs) || !uint(clock.tick) || !uint(clock.nowMs) ||
        clock.tick <= Math.max(store.terminal.closedAtTick, store.lastCompletedTick ?? 0) ||
        clock.nowMs < Math.max(store.terminal.closedAtMs, store.lastClockMs)) return store;
    return {...store, terminal:{...store.terminal, closureVerifiedAtTick:clock.tick}};
}

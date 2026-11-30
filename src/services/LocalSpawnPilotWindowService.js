import BaseService from '../core/BaseService.js';
import {collectHomeObservationGate, retainedTrialEnvelopesClosed} from './HomeEvidenceWindowFacts.js';
import {retainedNativeParent} from './NativeEconomicTrialOpsSuccessorProtocol.js';
import {admitWindow, assessPilotPermission, advanceWindow, closePilotWindow, confirmPilotClosure, PILOT_ROOM,
    PILOT_FRESH_TICKS, record, validPilotApproval} from './LocalSpawnPilotWindowModel.js';
import {commitPilotWindow} from './LocalSpawnPilotWindowPersistence.js';
import {recordPilotWindowCost, recordPilotWindowEvidence} from './LocalSpawnPilotWindowEvidence.js';

const actualClock = () => ({tick: Game.time, nowMs: Date.now(), version: global.EmpireServicesVersion,
    shard: Game.shard?.name});
const intake = () => Memory.empire?.control?.policy?.spawnIntake;
const getStore = () => Memory.empire?.observations?.localSpawnPilotWindow;
function setStore(value) {
    if (Memory.empire.observations === undefined) Memory.empire.observations = {};
    Memory.empire.observations.localSpawnPilotWindow = value;
}

function remoteClosed(empire, clock) {
    const p = empire?.control?.policy;
    const r = p?.remoteMining;
    if ([r?.enabled, r?.nativeTrialOps?.enabled, r?.evidenceWindow?.enabled, p?.homeEvidence?.enabled,
        p?.goalPlanning?.enabled, empire?.market?.enabled, p?.scheduler?.enforce].some(value => value !== false) ||
        p?.roomGovernor?.shadow !== true || !retainedTrialEnvelopesClosed(r, empire.remoteMining, clock)) return false;
    const configs = empire.remoteRooms;
    const operations = empire.remoteMining?.operations;
    const scopes = global.RemoteMining;
    if (![configs, operations, scopes].every(record)) return false;
    const ids = Object.keys(operations);
    if (ids.length !== Object.keys(scopes).length) return false;
    return Object.entries(configs).every(([name, config]) => config?.enabled === false &&
        config?.hold === true && Object.hasOwn(operations, config.baseRoom + ':' + name)) &&
        ids.every(id => {
            const op = operations[id], scope = scopes[id];
            return record(op) && scope?.operation === op && op.evaluatedAt === clock.tick &&
                [op.allowRecon, op.allowEconomicDeparture, scope.state?.allowRecon,
                    scope.state?.allowEconomicDeparture].every(value => value === false);
        });
}

function admissionReady(room, clock, request, approval) {
    const empire = Memory.empire;
    if (!validPilotApproval(approval, request)) return false;
    const home = empire.control.metrics?.rooms?.[PILOT_ROOM], telemetry = empire.control.telemetry;
    const fresh = (value, oldest) => Number.isSafeInteger(value) && value >= oldest &&
        value <= clock.tick && clock.tick - value <= PILOT_FRESH_TICKS;
    if (home?.codeVersion !== clock.version || home.homePreflight?.capturedAt !== home.capturedAt ||
        !fresh(home.capturedAt, request.preflightTick) || telemetry?.codeVersion !== clock.version ||
        !fresh(telemetry.updatedAt, approval.telemetryTick)) return false;
    const gate = collectHomeObservationGate(clock);
    const recovery = global.RoomPhase?.[PILOT_ROOM]?.recovery;
    const spawns = Object.values(Game.spawns ?? {}).filter(spawn => spawn.room?.name === PILOT_ROOM);
    if (!gate.closed || !gate.homeReady || recovery?.evaluatedAt !== clock.tick ||
        !Number.isFinite(room.energyAvailable) || room.energyAvailable < 50 ||
        !['hauler','miner'].every(role => recovery.coreUsable?.[role] > 0 && recovery.coreUpcoming?.[role] === 0) ||
        !spawns.length || !spawns.some(spawn => spawn.isActive?.() === true) ||
        spawns.some(spawn => spawn.spawning !== null) ||
        Object.keys(empire.localSpawnReceipts ?? {}).length > 0) return false;
    const remote = empire.remoteMining;
    const current = remote?.economicTrials?.current;
    if (!current?.managed || current.status !== 'terminal' || current.identity?.trialId !== 'econ-w48-20261110-10' ||
        remote.economicTrials.lastSequence !== 15 || !(clock.tick > current.tailExpiresAtTick) ||
        current.evidence?.confirmedSpawnCost !== 750 || current.evidence?.confirmedInfrastructureCost !== 168 ||
        current.evidence?.unknownEvents !== 0) return false;
    const native = retainedNativeParent(remote.nativeEconomicOps).native;
    const ids = native.history.map(row => row.id);
    const expected = ['nops-w48-20261023-01', 'nops-w48-20261105-01', 'nops-w48-20261105-03', 'nops-w48-20261105-04'];
    const budget = remote.budgets?.[PILOT_ROOM];
    return ids.length === expected.length && expected.every((name, i) => ids[i] === name) &&
        record(budget?.grants) && record(budget.infrastructure?.pending) &&
        Object.keys(budget.infrastructure.pending).length === 0 &&
        !Object.values(budget.grants).some(grant => grant.executing);
}

function collectFacts(clock, admitting) {
    const room = Game.rooms?.[PILOT_ROOM], limits = intake();
    const request = limits?.localSpawnPilotWindowRequest, approval = limits?.localSpawnPilotWindowApproval;
    const emergency = Memory.empire?.control?.policy?.capabilityControl?.controllerEmergencyTicks;
    const hostiles = room?.controller?.my === true ? room.find(global.FIND_HOSTILE_CREEPS) : null;
    const safe = room?.controller?.my === true && Number.isFinite(emergency) &&
        Number.isFinite(room.controller.ticksToDowngrade) && room.controller.ticksToDowngrade >= Math.max(emergency, 5000) &&
        Array.isArray(hostiles) && hostiles.length === 0 && remoteClosed(Memory.empire, clock);
    return {request, approval, legacySelector: limits?.localReplacementPilotRoom ?? null, roomName: room?.name,
        safe, admissionReady: Boolean(admitting && safe && admissionReady(room, clock, request, approval))};
}

export function permitsLocalSpawn(room) {
    return room?.name === PILOT_ROOM && room.controller?.my === true &&
        global.LocalSpawnPilotWindowAuthority?.permits(room) === true;
}

export function supplyObservationRequest(preview) {
    const store = getStore();
    if (!store) return null;
    const now = actualClock(), limits = intake();
    if (preview) {
        const facts = {request:limits?.localSpawnPilotWindowRequest,
            approval:limits?.localSpawnPilotWindowApproval,
            legacySelector:limits?.localReplacementPilotRoom ?? null, safe:true, roomName:PILOT_ROOM};
        return assessPilotPermission(store, facts, now).allowed ? store.request : null;
    }
    return permitsLocalSpawn(Game.rooms?.[PILOT_ROOM]) ? store.request : null;
}

const terminalPhases = [['RoomPhase', 'analyze'], ['RemoteMining', 'analyze'], ['SpawnBureau', 'analyze'],
    ['EventBus', 'dispatch'], ['Spawn', 'run'], ['ActionParser', 'run'], ['Spawn', 'cleanup']];

function completedPhases(now) {
    const telemetry = global.EmpireTelemetry;
    return telemetry?.enabled === true && telemetry.tick === now.tick && telemetry.codeVersion === now.version &&
        record(telemetry.errors) && Object.keys(telemetry.errors).length === 0 &&
        terminalPhases.every(([name, phase]) => Object.hasOwn(telemetry.services?.[name] ?? {}, phase));
}

export function finishLocalSpawnPilotWindowTick() {
    global.LocalSpawnPilotWindowAuthority?.finishTick();
}

export default class LocalSpawnPilotWindowService extends BaseService {
    constructor(name, {readFacts = collectFacts} = {}) {
        super(name);
        this.readFacts = readFacts;
    }

    sampleFacts(admitting) {
        const before = actualClock();
        const facts = this.readFacts(before, admitting);
        // Read after fact collection. Collecting Game facts can cross the wall limit.
        const now = actualClock();
        const changed = before.tick !== now.tick || before.version !== now.version || before.shard !== now.shard;
        const rollback = now.nowMs < before.nowMs || before.nowMs < (this.lastWallSeen ?? 0);
        this.lastWallSeen = Math.max(this.lastWallSeen ?? 0,before.nowMs,now.nowMs);
        return {now, facts, clockFault:changed ? 'clock_changed' : rollback ? 'clock_rollback' : null};
    }

    analyze() {
        if (this.analyzedAt === Game.time) return;
        this.analyzedAt = Game.time;
        this.grantedAt = null;
        global.LocalSpawnPilotWindowAuthority = this;
        if (!getStore() && !intake()?.localSpawnPilotWindowRequest) return;
        try {
            let store = getStore();
            if (store?.status === 'terminal') {
                const verified = confirmPilotClosure(store, actualClock(), intake()?.localReplacementPilotRoom ?? null);
                if (verified !== store) this.commit(store, verified, 'closure');
                return;
            }
            const {now, facts, clockFault} = this.sampleFacts(store === undefined);
            if (clockFault) {
                const closed = closePilotWindow(store, clockFault, now);
                if (closed !== store) this.commit(store, closed, 'seal');
                return;
            }
            let admittedHere = false;
            if (store === undefined) {
                const result = admitWindow(store, facts.request, facts, now);
                if (result.status !== 'active') return;
                if (!this.commit(store, result.store, 'admission')) return;
                store = getStore();
                admittedHere = true;
            }
            const permission = assessPilotPermission(store, facts, now);
            if (permission.allowed && (admittedHere || store.lastCompletedTick !== null)) this.grantedAt = now.tick;
            else if (permission.reason !== 'tick_already_completed') {
                const closed = closePilotWindow(store, permission.reason ?? 'first_tick_unconfirmed', now);
                if (closed !== store) this.commit(store, closed, 'seal');
            }
        } catch {
            this.grantedAt = null;
        }
    }

    commit(before, after, stage) {
        const key = [after.request.runId, Game.time, stage].join('/');
        if (this.lastAttemptKey === key) return false;
        this.lastAttemptKey = key;
        return commitPilotWindow({expected:before, candidate:after, key,
            readStore:getStore, writeStore:setStore}) === 'committed';
    }

    finishTick() {
        const current = getStore();
        if (current?.status === 'terminal') {
            this.stageClosedReadback(current);
            return;
        }
        if (this.grantedAt !== Game.time) return;
        this.grantedAt = null;
        try {
            const beforeCpu = Game.cpu?.getUsed?.();
            const sampled = this.sampleFacts(false);
            const {now, clockFault} = sampled;
            const before = getStore();
            const facts = {...sampled.facts, completed:completedPhases(now)};
            const changes = clockFault ? closePilotWindow(before, clockFault, now) : advanceWindow(before, facts, now);
            if (changes !== before && this.commit(before, changes, changes.status === 'terminal' ? 'seal' : 'checkpoint') &&
                changes.lastCompletedTick === now.tick) {
                const checkpoint = Game.cpu?.getUsed?.();
                recordPilotWindowEvidence(changes, now);
                recordPilotWindowCost(changes, now.tick, {before:beforeCpu,checkpoint,after:Game.cpu?.getUsed?.(),
                    mainStarted:global.EmpireTelemetry?.startedAt});
            }
        } catch {
            // The next tick fails the previous completion check.
        }
    }

    stageClosedReadback(store) {
        const now = actualClock();
        const q = store.request, verified = store.terminal?.closureVerifiedAtTick;
        if (this.analyzedAt !== now.tick || this.lastStatusAttemptTick === now.tick || store.pending !== undefined ||
            !q || now.version !== q.version || now.shard !== q.shard || !Number.isSafeInteger(verified) ||
            verified > now.tick || !completedPhases(now)) return;
        try {
            const observations = Memory.empire.observations;
            const previous = observations.localSpawnPilotWindowStatus;
            if (previous?.runId === q.runId && now.tick - previous.tick < 10) return;
            const legacySelector = intake()?.localReplacementPilotRoom ?? null;
            const active = permitsLocalSpawn(Game.rooms?.[PILOT_ROOM]);
            this.lastStatusAttemptTick = now.tick;
            observations.localSpawnPilotWindowStatus = {
                schemaVersion:1, runId:q.runId, requestId:q.requestId, version:now.version, shard:now.shard, roomName:q.roomName,
                tick:now.tick, closureVerifiedAtTick:verified, active, legacySelector, protectedClosed:remoteClosed(Memory.empire,now)
            };
        } catch {
            // An unavailable live frame remains a readback gap.
        }
    }

    permits() {
        if (this.grantedAt !== Game.time) return false;
        try {
            const sampled = this.sampleFacts(false);
            const {now, clockFault} = sampled;
            const limits = intake();
            const facts = {...sampled.facts, request: limits?.localSpawnPilotWindowRequest,
                approval: sampled.facts.approval,
                legacySelector: limits?.localReplacementPilotRoom ?? null};
            const store = getStore();
            const permission = assessPilotPermission(store, facts, now);
            if (!clockFault && permission.allowed) return true;
            this.grantedAt = null;
            const closed = closePilotWindow(store, clockFault ?? permission.reason, now);
            if (closed !== store) this.commit(store, closed, 'seal');
            return false;
        } catch {
            this.grantedAt = null;
            return false;
        }
    }
}

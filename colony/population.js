import BodyBuilder, { pioneerBuilderParts } from '../src/core/BodyBuilder.js';
import { externalWindow } from './remote-ledger.js';

const profiles = {
    worker: 'mobile_builder',
    pioneer: 'mobile_builder',
    miner: 'link_miner',
    hauler: 'hauler',
    distributor: 'distributor',
    repairer: 'repairer',
    courier: 'hauler',
    prospector: 'link_miner',
    scout: 'scout',
    reserver: 'reserver',
    claimer: 'reserver',
    guard: 'melee_defender',
    raider: 'melee_defender',
    driller: 'link_miner',
    mineralMiner: 'mineral_miner',
    mineralHauler: 'hauler'
};

function inferRole(creep) {
    const has = (type) => creep.getActiveBodyparts(type) > 0;
    if (has(ATTACK) || has(RANGED_ATTACK) || has(HEAL)) return 'guard';
    if (has(CLAIM)) return 'reserver';
    if (has(WORK)) return !has(CARRY) || creep.memory.role === 'miner' ? 'miner' : 'worker';
    return has(CARRY) ? 'hauler' : 'scout';
}

export function canServe(creep, role) {
    const has = (part) => creep.getActiveBodyparts(part) > 0;
    if (!has(MOVE)) return false;
    switch (role) {
        case 'worker':
        case 'repairer':
        case 'pioneer':
            return has(WORK) && has(CARRY);
        case 'miner':
        case 'prospector':
        case 'driller':
            return has(WORK);
        case 'mineralMiner':
            return has(WORK) && !has(CARRY);
        case 'hauler':
        case 'distributor':
        case 'courier':
        case 'mineralHauler':
            return has(CARRY);
        case 'guard':
        case 'raider':
            return has(ATTACK) || has(RANGED_ATTACK);
        case 'claimer':
        case 'reserver':
            return has(CLAIM);
        default:
            return true;
    }
}

export function adopt(creep, owned) {
    if (owned.includes(creep.memory.colony?.home)) return creep.memory.colony;
    const candidates = [creep.memory.homeRoom, creep.memory.spawnRoom, creep.room.name];
    let home = candidates.find((name) => owned.includes(name));
    if (!home)
        home = owned
            .slice()
            .sort(
                (a, b) =>
                    Game.map.getRoomLinearDistance(creep.room.name, a) -
                    Game.map.getRoomLinearDistance(creep.room.name, b)
            )[0];
    if (home) creep.memory.colony = { role: inferRole(creep), home };
    return creep.memory.colony;
}

export class Population {
    constructor(context) {
        this.ctx = context;
        this.queue = [];
    }
    need(role, count, priority, reason, details = {}) {
        const { members, room } = this.ctx;
        const travel = details.operation ? 65 : 12;
        const successorParts =
            details.bodyProfile === 'pioneer_builder'
                ? pioneerBuilderParts
                : details.bodyProfile === 'hub_worker'
                  ? 15
                  : details.bodyProfile === 'travel_worker'
                    ? 14
                    : 0;
        const ready = members.filter((c) => {
            const m = c.memory.colony;
            return (
                m.role === role &&
                m.operation === details.operation &&
                (!details.source || m.source === details.source) &&
                (!details.minCarry ||
                    (c.spawning ? c.body.filter(p => p.type === CARRY).length : c.getActiveBodyparts(CARRY)) >= details.minCarry) &&
                (!details.minRanged || (c.getActiveBodyparts(RANGED_ATTACK) >= details.minRanged &&
                    (!c.hitsMax || c.hits * 2 >= c.hitsMax))) &&
                (c.spawning ||
                    (canServe(c, role) &&
                        (!details.minWork || c.getActiveBodyparts(WORK) >= details.minWork) &&
                        c.ticksToLive > travel + Math.max(c.body.length, successorParts) * 3))
            );
        }).length;
        const pending = (this.ctx.memory.pending || []).filter(
            (p) =>
                !Game.creeps[p.name] &&
                p.until >= Game.time &&
                p.role === role &&
                p.operation === details.operation &&
                (!details.source || p.source === details.source) &&
                (!details.minCarry || p.minCarry >= details.minCarry) &&
                (!details.minRanged || p.minRanged >= details.minRanged)
        ).length;
        const queued = this.queue.filter(
            (r) => r.role === role && r.operation === details.operation && r.source === details.source &&
                (!details.minCarry || r.minCarry >= details.minCarry)
        ).length;
        const missing = Math.min(this.ctx.spawns.length, count - ready - pending - queued);
        for (let i = 0; i < missing; i++)
            this.queue.push({ role, priority, reason, home: room.name, ...details });
    }
    spawn() {
        const { room, summary, memory } = this.ctx;
        const spawns = this.ctx.spawns.filter((s) => !s.spawning);
        let budget = room.energyAvailable;
        memory.pending = (memory.pending || []).filter((p) => {
            if (!Game.creeps[p.name]) return p.until >= Game.time;
            if (p.remoteSpawn) {
                const { origin, energy } = p.remoteSpawn;
                externalWindow(this.ctx.flow.state.window, origin).spawnEnergy += energy;
            }
            return false;
        });
        if (!this.ctx.spawns.length) {
            summary.spawn = { state: 'no_spawn' };
            return;
        }
        this.queue.sort((a, b) => b.priority - a.priority);
        summary.spawn = this.queue.length
            ? { ...this.queue[0], state: spawns.length ? 'waiting_energy' : 'waiting_spawn' }
            : { state: 'staffed' };
        for (const [index, spawn] of spawns.entries()) {
            const req = this.queue.shift();
            if (!req) break;
            const emergency = req.priority >= 95;
            const capacity =
                emergency || req.role === 'pioneer' || req.minWork ? budget : room.energyCapacityAvailable;
            let profile =
                emergency && req.role === 'hauler'
                    ? 'emergency_hauler'
                    : req.bodyProfile || profiles[req.role];
            if (profile === 'hub_worker' && this.spawnedSpecialist) profile = profiles.worker;
            const build = (bodyProfile) =>
                BodyBuilder.build(req.role, room, {
                    bodyProfile,
                    energyCapacity: capacity,
                    workTarget: req.workTarget
                });
            let kit = build(profile);
            if (profile === 'pioneer_builder') {
                if (!kit.body.length) kit = build('mobile_builder');
                const lastIdleSpawn = index === spawns.length - 1;
                const coreDue =
                    lastIdleSpawn &&
                    this.ctx.members.some(
                        (c) =>
                            !c.memory.colony.operation &&
                            ['miner', 'hauler', 'distributor', 'worker'].includes(c.memory.colony.role) &&
                            c.ticksToLive <= (kit.body.length + c.body.length) * 3 + 12
                    );
                if (coreDue) {
                    summary.spawn = {
                        role: req.role,
                        state: 'waiting_local_replacement',
                        reason: req.reason
                    };
                    break;
                }
            }
            if (
                !kit.body.length ||
                kit.cost > budget ||
                (req.minWork && kit.capacity.workParts < req.minWork) ||
                (req.minCarry && kit.capacity.carryParts < req.minCarry) ||
                (req.minRanged && kit.body.filter((p) => p === RANGED_ATTACK).length < req.minRanged)
            )
                break;
            const name = [req.role, spawn.id, Game.time].join('-');
            const { priority, reason, bodyProfile, workTarget, minWork, minCarry, minRanged, remoteRoom, ...assignment } = req;
            const code = spawn.spawnCreep(kit.body, name, { memory: { colony: assignment } });
            summary.spawn = {
                role: req.role,
                reason,
                bodyProfile: profile,
                bodyCost: kit.cost,
                result: code,
                state: code === OK ? 'spawning' : 'rejected'
            };
            if (code === OK) {
                if (profile === 'hub_worker') this.spawnedSpecialist = true;
                budget -= kit.cost;
                memory.pending.push({
                    ...assignment,
                    name,
                    until: Game.time + kit.body.length * 3 + 1,
                    ...(profile === 'bulk_hauler' ? { minCarry: kit.capacity.carryParts } : {}),
                    ...(minRanged ? { minRanged } : {}),
                    ...(remoteRoom ? { remoteSpawn: { origin: remoteRoom, energy: kit.cost } } : {})
                });
            }
        }
    }
}

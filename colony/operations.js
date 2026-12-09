import { act, amount, free, nearest, approachable } from './logistics.js';
import { canServe } from './population.js';
import { portalRules, expansionPriority } from './expansion.js';
import { confirmRemotePickup, externalWindow } from './remote-ledger.js';
import { engageThreat, guardRequirement, remoteThreat } from './remote-guard.js';

const objectives = (room) =>
    room.find(FIND_HOSTILE_STRUCTURES).filter((s) => s.hits > 0 && s.structureType !== STRUCTURE_CONTROLLER);

function travel(creep, name) {
    return creep.moveTo(new RoomPosition(25, 25, name), { reusePath: 15, range: 15, maxRooms: 2 });
}
function mark(op, status, reason) {
    if (op.status !== status || op.reason !== reason) op.changed = Game.time;
    Object.assign(op, { status, reason });
}

export class Expeditions {
    constructor(state, contexts, claims, cpu) {
        this.state = state;
        this.contexts = contexts;
        this.claims = claims;
        this.cpu = cpu;
        this.owned = new Set(contexts.map((c) => c.room.name));
        for (const op of Object.values(state.operations))
            if (!this.owned.has(op.home)) mark(op, 'paused', 'lost_home');
        this.names = new Set();
        for (const ctx of contexts)
            for (const name of Object.values(Game.map.describeExits(ctx.room.name) || {}))
                this.names.add(name);
        const guardTargets = new Set(contexts.map((c) => c.policy.remoteGuardTarget).filter(Boolean));
        this.guardContacts = new Map();
        for (const name of this.names) {
            const room = Game.rooms[name];
            if (!room) continue;
            const old = state.intel[name] || {};
            const enemies = room.find(FIND_HOSTILE_CREEPS);
            if (guardTargets.has(name)) this.guardContacts.set(name, enemies);
            state.intel[name] = {
                seen: Game.time,
                owner: room.controller?.owner?.username || null,
                my: !!room.controller?.my,
                reservation: room.controller?.reservation?.username || null,
                reservedFor: room.controller?.reservation?.ticksToEnd || 0,
                sources: room.find(FIND_SOURCES).map((s) => s.id),
                controller: !!room.controller,
                unsafe: enemies.length > 0,
                objectives:
                    enemies.length +
                    (room.controller?.owner && !room.controller.my ? objectives(room).length : 0),
                dangerUntil: enemies.length ? Game.time + 50 : old.dangerUntil || 0,
                ...(guardTargets.has(name) && enemies.length ? { threat: remoteThreat(enemies) } : {})
            };
        }
    }
    plan(ctx) {
        const { intel, operations } = this.state;
        const home = ctx.room.name;
        const cpuAvailable = this.cpu.allowNew(ctx.policy);
        ctx.summary.expansionBudget = cpuAvailable ? 'available' : 'cpu_pressure';
        const neighbors = Object.values(Game.map.describeExits(home) || {}).filter(Boolean);
        const username = ctx.room.controller.owner?.username;
        const local = () => Object.values(operations).filter((o) => o.home === home);
        const occupied = (name, kind) =>
            Object.values(operations).some(
                (o) => o.home !== home && o.target === name && o.status === 'active' && o.kind === kind
            );
        const choose = (kind, names, limit, reason) => {
            const candidates = names.filter((name) => {
                if (
                    operations[[home, kind, name].join('/')]?.status === 'active' ||
                    (kind === 'colony' && this.owned.has(name))
                )
                    return true;
                return cpuAvailable && (kind === 'scout' || ctx.canInvest);
            });
            for (const name of candidates.slice(0, limit)) {
                const id = [home, kind, name].join('/');
                if (kind === 'colony' && !this.owned.has(name)) {
                    if (!this.claims.supportAvailable(id, ctx.policy.expansionSlots)) {
                        ctx.summary.expansionBudget = 'support_limit';
                        continue;
                    }
                    if (!this.claims.authorize(id)) continue;
                }
                const op = (operations[id] ||= { id, home, kind, target: name, created: Game.time });
                mark(op, 'active', reason);
                selected.add(id);
            }
        };
        const selected = new Set();
        const safe = neighbors
            .filter((name) => {
                const i = intel[name];
                return (
                    i &&
                    Game.time - i.seen < 1000 &&
                    i.controller &&
                    !i.owner &&
                    (!i.reservation || i.reservation === username) &&
                    !i.unsafe &&
                    i.dangerUntil <= Game.time &&
                    i.sources.length
                );
            })
            .sort((a, b) => intel[b].sources.length - intel[a].sources.length || a.localeCompare(b));
        const canMaintain =
            ctx.summary.health === 'stable' &&
            ctx.energy >= ctx.policy.reserveEnergy &&
            ctx.summary.reason !== 'haul_backlog';
        const funded = ctx.canInvest || canMaintain;
        // Claiming a new room needs investment approval. Settlers in an already owned
        // room can harvest there and keep working across a dip in their sponsor's reserve.
        if (ctx.spawns.length && !ctx.hostiles.length) {
            const permitted = (name) => !ctx.policy.colonyTarget || name === ctx.policy.colonyTarget;
            for (const op of local()) {
                if (
                    op.kind === 'colony' &&
                    op.status === 'active' &&
                    !this.owned.has(op.target) &&
                    (!permitted(op.target) || !ctx.policy.colonyLimit || !ctx.policy.expansionSlots)
                )
                    mark(op, 'paused', 'claim_policy');
            }
            const colonies = this.contexts
                .filter((front) => {
                    const n = front.room.name;
                    return (
                        neighbors.includes(n) &&
                        !front.spawns.length &&
                        !occupied(n, 'colony') &&
                        !front.hostiles.length &&
                        !(intel[n]?.dangerUntil > Game.time) &&
                        ((ctx.policy.colonyLimit > 0 && ctx.policy.colonyTarget === n) ||
                            operations[[home, 'colony', n].join('/')])
                    );
                })
                .map((front) => front.room.name);
            const others = Object.values(operations).filter(
                (o) => o.home !== home && o.kind === 'colony' && o.status === 'active'
            );
            const otherClaims =
                others.filter((o) => !this.owned.has(o.target)).length +
                Number(!!this.claims.portalClaim) +
                this.claims.peerPending();
            const portal = this.state.portal?.order;
            const preferPortal =
                portal?.home === home &&
                ctx.policy.expansionFocus === 'portal' &&
                portalRules(ctx.policy, portal.shard, portal.target).claim &&
                portal.gate &&
                ['ready', 'scouting'].includes(portal.phase) &&
                this.claims.supportUsed() + 1 >= ctx.policy.expansionSlots;
            const preferredRemotes =
                ctx.policy.expansionFocus === 'remote' ? safe.slice(0, ctx.policy.remoteLimit) : [];
            const newClaims =
                !ctx.policy.colonyLimit ||
                !ctx.policy.expansionSlots ||
                !funded ||
                !ctx.controllerAccess ||
                ctx.room.energyCapacityAvailable < 650
                    ? []
                    : safe
                          .filter(
                              (n) =>
                                  n !== this.claims.portalClaim?.target &&
                                  permitted(n) &&
                                  !occupied(n, 'colony') &&
                                  !occupied(n, 'remote')
                          )
                          .filter(
                              (n) =>
                                  operations[[home, 'colony', n].join('/')]?.status === 'active' ||
                                  (!preferPortal && !preferredRemotes.includes(n))
                          )
                          .sort(
                              (a, b) =>
                                  Number(operations[[home, 'colony', b].join('/')]?.status === 'active') -
                                  Number(operations[[home, 'colony', a].join('/')]?.status === 'active')
                          )
                          .slice(
                              0,
                              Math.max(
                                  0,
                                  Game.gcl.level - this.owned.size - this.claims.remoteOwned - otherClaims
                              )
                          );
            const localLimit = Math.max(0, ctx.policy.colonyLimit - others.length);
            ctx.localClaimCandidate = localLimit > colonies.length ? newClaims[0] : null;
            if (ctx.localClaimCandidate) {
                const id = [home, 'colony', ctx.localClaimCandidate].join('/');
                ctx.localClaimUsesLastSlot = this.claims.supportUsed(id) + 1 >= ctx.policy.expansionSlots;
            }
            choose(
                'colony',
                [...colonies, ...newClaims],
                Math.max(colonies.length, localLimit),
                'colonization'
            );
        }
        if (funded) {
            const targets = new Set([...selected].map((id) => operations[id].target));
            choose(
                'remote',
                safe.filter((n) => !targets.has(n) && !occupied(n, 'remote') && !occupied(n, 'colony')),
                ctx.policy.remoteLimit,
                'remote_income'
            );
            choose(
                'raid',
                neighbors.filter(
                    (n) =>
                        intel[n]?.owner &&
                        !intel[n].my &&
                        intel[n].objectives &&
                        !occupied(n, 'raid') &&
                        Game.time - intel[n].seen < 1000
                ),
                ctx.policy.raidLimit,
                'hostile_room'
            );
        }
        if (ctx.policy.scout && ctx.summary.health === 'stable') {
            const unseen = neighbors
                .filter(
                    (n) =>
                        !this.owned.has(n) &&
                        (!intel[n] || intel[n].unsafe || Game.time - intel[n].seen > 100) &&
                        !(intel[n]?.dangerUntil > Game.time)
                )
                .sort((a, b) => (intel[a]?.seen || 0) - (intel[b]?.seen || 0));
            choose('scout', unseen, 1, 'refresh_intel');
        }
        for (const op of local()) {
            if (op.kind === 'remote_guard') continue;
            if (!selected.has(op.id)) {
                if (
                    op.kind === 'colony' &&
                    this.contexts.some((c) => c.room.name === op.target && c.spawns.length)
                ) {
                    if (this.claims.establishing.includes(op.target)) mark(op, 'active', 'local_staffing');
                    else mark(op, 'complete', 'independent');
                } else if (
                    op.kind === 'raid' &&
                    intel[op.target]?.seen === Game.time &&
                    !intel[op.target].objectives
                )
                    mark(op, 'complete', 'target_clear');
                else if (op.kind === 'scout' && intel[op.target]?.seen === Game.time)
                    mark(op, 'complete', 'observed');
                else
                    mark(
                        op,
                        'paused',
                        op.kind === 'colony' && !ctx.controllerAccess && !this.owned.has(op.target)
                            ? 'controller_access_required'
                            : !ctx.canInvest
                              ? ctx.summary.reason
                              : intel[op.target]?.unsafe || intel[op.target]?.dangerUntil > Game.time
                                ? 'route_threat'
                                : 'policy_or_target'
                    );
                continue;
            }
            const need = (role, n, p, reason, options) =>
                ctx.population.need(role, n, p, reason, {
                    operation: op.id,
                    ...(op.kind === 'remote' ? { remoteRoom: op.target } : {}),
                    ...options
                });
            if (op.kind === 'colony' && this.owned.has(op.target)) {
                const frontier = this.contexts.find((c) => c.room.name === op.target);
                const support = frontier.summary.bootstrap;
                if (support) {
                    support.sponsor = home;
                    support.enRoute = ctx.members.filter(
                        (c) =>
                            !c.spawning &&
                            c.room.name !== op.target &&
                            c.memory.colony.operation === op.id &&
                            c.memory.colony.role === 'pioneer' &&
                            canServe(c, 'pioneer')
                    ).length;
                }
                if (ctx.canInvest && ctx.policy.expansionSlots > 0 && ctx.policy.colonyLimit > 0) {
                    if (!support?.workersPresent) need('pioneer', 1, 52, 'first_settler');
                    const bodyProfile = support?.downgradeIn >= 3000 ? 'pioneer_builder' : 'mobile_builder';
                    need('pioneer', 2, 52, 'establish_spawn', { bodyProfile });
                } else if (ctx.summary.health === 'stable') need('pioneer', 1, 60, 'sustain_owned_outpost');
                continue;
            }
            if (!ctx.canInvest && op.kind !== 'scout') continue;
            if (op.kind === 'scout') need('scout', 1, 34, 'scout_route');
            if (op.kind === 'raid') need('raider', Math.max(1, ctx.policy.defenders), 60, 'raid_force');
            if (op.kind === 'colony')
                need('claimer', 1, expansionPriority(ctx.policy, 'local', 48), 'claim_controller');
            if (op.kind === 'remote') {
                for (const source of intel[op.target].sources)
                    need('prospector', 1, expansionPriority(ctx.policy, 'remote', 46), 'remote_source', {
                        source
                    });
                need(
                    'courier',
                    Math.max(1, intel[op.target].sources.length),
                    expansionPriority(ctx.policy, 'remote', 47),
                    'remote_transport'
                );
                if (
                    ctx.controllerAccess &&
                    ctx.room.energyCapacityAvailable >= 650 &&
                    intel[op.target].reservedFor < 1000
                )
                    need('reserver', 1, 38, 'reserve_remote');
            }
        }
        this.planRemoteGuard(ctx, neighbors, username, local());
        ctx.summary.operations = local().map(({ kind, target, status, reason, threat }) => ({
            kind,
            target,
            status,
            reason,
            ...(kind === 'remote_guard' && threat ? { threat } : {})
        }));
    }
    planRemoteGuard(ctx, neighbors, username, local) {
        const { operations, intel } = this.state;
        const home = ctx.room.name, target = ctx.policy.remoteGuardTarget;
        const id = [home, 'remote_guard', target].join('/');
        for (const op of local)
            if (op.kind === 'remote_guard' && op.id !== id) mark(op, 'paused', 'guard_target_changed');

        let op = operations[id];
        const observed = intel[target];
        const mine = operations[[home, 'remote', target].join('/')];
        if (!target || !ctx.policy.remoteLimit || !neighbors.includes(target) || !mine ||
            !observed?.controller || observed.owner || (observed.reservation && observed.reservation !== username)) {
            if (op) mark(op, 'paused', 'outpost_unavailable');
            return;
        }
        if (!observed.unsafe) {
            if (op) {
                delete op.engagedTarget;
                mark(op, 'complete', 'target_clear');
            }
            return;
        }
        op ||= (operations[id] = { id, home, target, kind: 'remote_guard', created: Game.time });
        if (observed.dangerUntil <= Game.time) {
            const committed = ctx.members.some((c) => c.memory.colony.operation === id) ||
                (ctx.memory.pending || []).some((p) => p.operation === id && p.until >= Game.time);
            // The mine has already recalled its observers. Let an accepted guard
            // finish crossing the adjacent rooms and classify the fresh sighting there.
            if (op.status === 'active' && committed && op.respondUntil > Game.time && !ctx.hostiles.length) return;
            return mark(op, 'paused', 'intel_expired');
        }
        op.threat = observed.threat || null;
        if (ctx.hostiles.length || !ctx.spawns.length) return mark(op, 'paused', 'home_defense');
        if (!op.threat?.armed) {
            const finishing = op.status === 'active' && op.engagedTarget &&
                this.guardContacts.get(target)?.some((enemy) => enemy.id === op.engagedTarget);
            return finishing ? mark(op, 'active', 'finishing_engagement') : mark(op, 'paused', 'unarmed_intruder');
        }
        const minRanged = guardRequirement(ctx.room, op.threat);
        if (!minRanged) return mark(op, 'paused', 'threat_exceeds_guard');
        op.minRanged = minRanged;
        op.respondUntil = observed.seen + 150;
        mark(op, 'active', 'outpost_defense');
        ctx.population.need('guard', 1, 94, 'outpost_defense', {
            operation: id, bodyProfile: 'remote_guard', minRanged, remoteRoom: target
        });
    }
    run(creep, ctx) {
        const m = creep.memory.colony,
            op = this.state.operations[m.operation];
        const atHome = creep.room.name === ctx.room.name;
        if (op?.kind === 'remote_guard') {
            const ready = creep.getActiveBodyparts(MOVE) && creep.getActiveBodyparts(RANGED_ATTACK) >= op.minRanged &&
                (!creep.hitsMax || creep.hits * 2 >= creep.hitsMax);
            if (op.status !== 'active' || !ready) return this.runOperation(creep, ctx, null, atHome);
            if (creep.room.name !== op.target) return travel(creep, op.target);
            const target = engageThreat(ctx, creep, this.guardContacts.get(op.target) || [], op.engagedTarget);
            if (target) op.engagedTarget = target;
            return;
        }
        if (op?.kind !== 'remote') return this.runOperation(creep, ctx, op, atHome);
        confirmRemotePickup(creep);
        if (op.status !== 'active' && atHome && !m.remoteCargo)
            return this.runOperation(creep, ctx, op, atHome);
        const window = externalWindow(ctx.flow.state.window, op.target);
        const before = Game.cpu.getUsed();
        const result = this.runOperation(creep, ctx, op, atHome);
        window.cpu += Game.cpu.getUsed() - before;
        window.creepTicks++;
        return result;
    }
    runOperation(creep, ctx, op, atHome) {
        const m = creep.memory.colony;
        if (
            op?.kind === 'colony' &&
            m.role === 'pioneer' &&
            creep.room.name === op.target &&
            creep.room.controller?.my
        ) {
            const front = this.contexts.find((c) => c.room.name === op.target);
            if (front && !front.hostiles.length) {
                if (front.spawns.length) creep.memory.colony = { role: 'worker', home: op.target };
                return front.worker(creep);
            }
        }
        if (!ctx.controllerAccess && (m.role === 'claimer' || m.role === 'reserver')) {
            if (!atHome) travel(creep, ctx.room.name);
            return;
        }
        if (!op || op.status !== 'active') {
            const { x, y } = creep.pos;
            const onExit = x === 0 || y === 0 || x === 49 || y === 49;
            const observing =
                op?.kind === 'scout' &&
                ctx.policy.scout &&
                ctx.summary.health === 'stable' &&
                creep.room.name === op.target &&
                !this.state.intel[op.target]?.unsafe;
            if (observing || (atHome && onExit)) {
                if (onExit)
                    creep.moveTo(new RoomPosition(25, 25, creep.room.name), {
                        range: 18,
                        reusePath: 3,
                        maxRooms: 1
                    });
                return;
            }
            if (!atHome) return travel(creep, ctx.room.name);
            if (ctx.stock.length && ['pioneer', 'prospector', 'courier'].includes(m.role))
                return ctx.recalledTransport(creep);
            if (m.role === 'pioneer' || m.role === 'prospector') return ctx.worker(creep);
            if (amount(creep)) return ctx.hauler(creep);
            if (m.role === 'raider' || m.role === 'guard') return ctx.guard(creep, nearest(creep, ctx.hostiles));
            ctx.clearStockAccess(creep);
            return;
        }
        if (m.role === 'courier') {
            if (!amount(creep)) m.returning = false;
            if (!free(creep, RESOURCE_ENERGY)) m.returning = true;
            if (m.returning) {
                if (!atHome) return travel(creep, ctx.room.name);
                const dest =
                    ctx.fillTarget(creep) ||
                    ctx.stock.find(
                        (s) => approachable(creep, s) && ctx.freight.space(s, RESOURCE_ENERGY) > 0
                    );
                if (dest) ctx.freight.deliver(creep, dest, RESOURCE_ENERGY);
                return;
            }
        }
        if (creep.room.name !== op.target) return travel(creep, op.target);
        const room = creep.room;
        switch (m.role) {
            case 'claimer':
                if (!room.controller?.my) act(creep, 'claimController', room.controller);
                break;
            case 'reserver':
                act(creep, 'reserveController', room.controller);
                break;
            case 'pioneer': {
                const colony = this.contexts.find((c) => c.room.name === room.name);
                if (colony) colony.worker(creep);
                break;
            }
            case 'raider': {
                const enemy =
                    nearest(creep, room.find(FIND_HOSTILE_CREEPS)) || nearest(creep, objectives(room));
                ctx.guard(creep, enemy);
                break;
            }
            case 'prospector':
                if (amount(creep) && !free(creep, RESOURCE_ENERGY)) creep.drop(RESOURCE_ENERGY);
                else act(creep, 'harvest', Game.getObjectById(m.source));
                break;
            case 'courier': {
                const drops = room
                    .find(FIND_DROPPED_RESOURCES)
                    .filter(
                        (d) =>
                            d.resourceType === RESOURCE_ENERGY && ctx.freight.supply(d, RESOURCE_ENERGY) > 0
                    );
                const from =
                    nearest(creep, drops) ||
                    nearest(
                        creep,
                        room
                            .find(FIND_STRUCTURES)
                            .filter(
                                (s) =>
                                    s.structureType === STRUCTURE_CONTAINER &&
                                    ctx.freight.supply(s, RESOURCE_ENERGY) > 0
                            )
                    );
                if (from) {
                    if (
                        ctx.freight.collect(creep, from, RESOURCE_ENERGY) &&
                        m.task.result === OK &&
                        op.kind === 'remote'
                    ) {
                        m.remotePickup = { origin: op.target, tick: Game.time, before: amount(creep) };
                    }
                } else if (amount(creep)) m.returning = true;
                else {
                    const source = nearest(creep, room.find(FIND_SOURCES));
                    if (source && creep.pos.getRangeTo(source) > 3)
                        creep.moveTo(source, { range: 3, reusePath: 12 });
                }
                break;
            }
        }
    }
}

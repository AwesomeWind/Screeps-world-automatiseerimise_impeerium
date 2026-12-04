import { roomName, Strategy } from './policy.js';
import { portalRules, expansionPriority } from './expansion.js';
import { canServe } from './population.js';
import { act } from './logistics.js';

const field = 'colonyPortalV1';
const fresh = (frame) =>
    frame && Number.isFinite(frame.at) && Date.now() - frame.at >= 0 && Date.now() - frame.at < 180000;
const roles = ['scout', 'claimer', 'pioneer'];
const border = (p) => p.x === 0 || p.x === 49 || p.y === 0 || p.y === 49;
function document(raw) {
    const value = JSON.parse(raw || '{}');
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error('Invalid shard document');
    return value;
}

// Move one room at a time so routes longer than one PathFinder search can be followed.
function travel(creep, room) {
    if (creep.room.name === room) return;
    const memory = creep.memory.colony;
    let step = memory.portalStep;
    if (!step || step.from !== creep.room.name || step.to !== room || Game.time >= step.until) {
        const route = Game.map.findRoute(creep.room.name, room, {
            routeCallback: (name) => {
                const seen = Game.rooms[name];
                if (
                    seen &&
                    !seen.controller?.my &&
                    (seen.controller?.owner || seen.find(FIND_HOSTILE_CREEPS).length)
                )
                    return Infinity;
                return 1;
            }
        });
        if (!Array.isArray(route) || !route.length) return ERR_NO_PATH;
        step = memory.portalStep = {
            from: creep.room.name,
            to: room,
            next: route[0].room,
            until: Game.time + 50
        };
    }
    return creep.moveTo(new RoomPosition(25, 25, step.next), { range: 20, maxRooms: 2, reusePath: 12 });
}

function crossroads(home) {
    const [, ew, x, ns, y] = /^([EW])(\d+)([NS])(\d+)$/.exec(home);
    const rooms = [];
    for (const a of [Math.floor(x / 10) * 10, Math.floor(x / 10) * 10 + 10])
        for (const b of [Math.floor(y / 10) * 10, Math.floor(y / 10) * 10 + 10]) rooms.push(ew + a + ns + b);
    return rooms.sort(
        (a, b) => Game.map.getRoomLinearDistance(home, a) - Game.map.getRoomLinearDistance(home, b)
    );
}

export class PortalExpedition {
    constructor(
        state,
        channel,
        strategy = new Strategy(state.strategy || { active: 'develop', custom: {}, rooms: {}, overrides: {} })
    ) {
        this.state = state;
        this.strategy = strategy;
        this.channel = channel;
        this.shard = Game.shard?.name;
        this.peers = {};
        this.arrivals = new Set();
        const sponsor = state.portal?.order;
        if (sponsor && !Game.rooms[sponsor.home]?.controller?.my) {
            state.portal.last = { id: sponsor.id, status: 'lost_home', tick: Game.time };
            delete state.portal.order;
        }
        if (!channel || !this.shard) return;
        const peers = Object.keys(Game.cpu.shardLimits || {}).filter((n) => n !== this.shard);
        try {
            for (const peer of peers) {
                const frame = document(channel.getRemote(peer))[field];
                if (fresh(frame)) this.peers[peer] = frame;
            }
        } catch {
            this.error = 'unreadable_channel';
        }
    }
    start(home, shard, target = null, via) {
        if (
            !this.channel ||
            !this.shard ||
            shard === this.shard ||
            typeof shard !== 'string' ||
            !/^[a-zA-Z0-9_-]{1,64}$/.test(shard)
        )
            throw Error('Specify a different destination shard');
        if (
            !roomName(home) ||
            !Game.rooms[home]?.controller?.my ||
            !Game.rooms[home].find(FIND_MY_SPAWNS).some((spawn) => !spawn.isActive || spawn.isActive()) ||
            (target !== null && !roomName(target)) ||
            (via != null && !roomName(via))
        )
            throw Error('Invalid home, destination or portal room');
        const state = (this.state.portal ||= {});
        const old = state.order;
        if (old) {
            if (old.home === home && old.shard === shard && old.target === target && old.via === via)
                return old.id;
            throw Error('Finish or cancel the active portal expedition first');
        }
        state.serial = (state.serial || 0) + 1;
        const id = [this.shard, Game.time, state.serial].join('/');
        state.order = { id, home, shard, target, via, tickets: {}, visited: {}, phase: 'discover' };
        return id;
    }
    cancel(id) {
        const state = this.state.portal;
        if (!state?.order || state.order.id !== id) throw Error('No matching portal expedition');
        state.last = {
            id,
            shard: state.order.shard,
            target: state.order.target,
            status: 'cancelled',
            tick: Game.time
        };
        delete state.order;
    }
    status() {
        return this.state.portal || null;
    }
    orderFrom(peer) {
        const order = this.peers[peer]?.order;
        if (
            !order ||
            order.shard !== this.shard ||
            typeof order.id !== 'string' ||
            !roomName(order.target) ||
            !order.tickets ||
            typeof order.tickets !== 'object'
        )
            return null;
        return order;
    }
    receive(claims) {
        const previous = this.state.portal?.inbound;
        const incoming = Object.keys(this.peers)
            .sort()
            .filter((peer) => this.orderFrom(peer));
        if (previous && (!this.peers[previous.origin] || this.error) && !incoming.length) {
            previous.phase = 'peer_unavailable';
            return;
        }
        if (this.error) return;
        if (!incoming.length) {
            if (this.state.portal) delete this.state.portal.inbound;
            return;
        }
        const state = (this.state.portal ||= {});
        const peer =
            incoming.find((origin) => this.orderFrom(origin).id === state.inbound?.id) || incoming[0];
        const order = this.orderFrom(peer);
        const target = Game.rooms[order.target],
            ctrl = target?.controller;
        const localRules = portalRules(this.strategy.policy(order.target).values, this.shard, order.target);
        const receipt =
            state.inbound?.id === order.id
                ? state.inbound
                : (state.inbound = { id: order.id, origin: peer, target: order.target });
        receipt.alive = [];
        const crew = [];
        for (const [name, ticket] of Object.entries(order.tickets)) {
            const creep = Game.creeps[name];
            if (
                !Object.prototype.hasOwnProperty.call(Game.creeps, name) ||
                !creep ||
                !roles.includes(ticket?.role)
            )
                continue;
            receipt.alive.push(name);
            crew.push([creep, ticket.role]);
            if (ticket.role === 'scout' && receipt.scout !== name) {
                receipt.scout = name;
                receipt.landed = Game.time;
            }
            if (ticket.role === 'scout' && creep.room.name === order.target && receipt.walkTicks == null)
                receipt.walkTicks = Game.time - receipt.landed;
        }
        if (ctrl?.my && receipt.claimAttempt) receipt.claimed = true;
        if (target && crew.some(([c, role]) => role === 'scout' && c.room.name === order.target)) {
            receipt.observation = {
                room: order.target,
                owner: ctrl?.owner?.username || null,
                sources: target.find(FIND_SOURCES).length,
                hostiles: target.find(FIND_HOSTILE_CREEPS).length
            };
        }
        if (ctrl?.my && !receipt.claimed && !order.survey) {
            receipt.phase = 'already_owned';
            return;
        }
        if (
            receipt.claimed &&
            target?.find(FIND_MY_SPAWNS).some((spawn) => !spawn.isActive || spawn.isActive())
        ) {
            receipt.phase = claims.establishing.includes(order.target) ? 'staffing' : 'spawn_online';
            receipt.needsWorker =
                receipt.phase === 'staffing' &&
                !target.find(FIND_MY_CREEPS).some((creep) => !creep.spawning && canServe(creep, 'worker'));
        } else if (Game.shard.access === false) receipt.phase = 'controller_access_required';
        else if (order.survey)
            receipt.phase =
                !localRules.scout || !order.policy?.scout
                    ? 'policy_paused'
                    : receipt.observation
                      ? 'survey_only'
                      : 'scouting';
        else if (
            target &&
            (!ctrl ||
                (ctrl.owner && !ctrl.my) ||
                (ctrl.reservation && ctrl.reservation.username !== crew[0]?.[0].owner?.username) ||
                !target.find(FIND_SOURCES).length)
        )
            receipt.phase = 'unsuitable_target';
        else if (target?.find(FIND_HOSTILE_CREEPS).length) receipt.phase = 'target_threat';
        else if (ctrl?.my) receipt.phase = 'building';
        else if (!localRules.scout || order.policy?.scout !== true) receipt.phase = 'policy_paused';
        else if (
            order.policy.localFirst &&
            target &&
            crew.some(([creep]) => creep.room.name === order.target)
        )
            receipt.phase = 'local_priority';
        else if (order.paused && order.policy.claim) receipt.phase = 'awaiting_sponsor';
        else if (
            !target ||
            order.hasGate === false ||
            !crew.some(([creep]) => creep.room.name === order.target)
        )
            receipt.phase = 'scouting';
        else if (!localRules.claim || order.policy.claim !== true) receipt.phase = 'survey_only';
        else {
            const localPending = Object.values(this.state.operations).filter(
                (op) => op.kind === 'colony' && op.status === 'active' && !claims.owned.has(op.target)
            );
            const free =
                Game.gcl.level -
                claims.owned.size -
                claims.remoteOwned -
                claims.peerPending() -
                localPending.length;
            if (localPending.some((op) => op.target === order.target))
                receipt.phase = 'local_claim_in_progress';
            else if (free <= 0) receipt.phase = 'no_gcl';
            else if (!claims.supportAvailable(order.id, Math.min(localRules.slots, order.policy.slots)))
                receipt.phase = 'support_limit';
            else if (!claims.authorize(order.id)) receipt.phase = claims.error || claims.reason;
            else {
                claims.portalClaim = { id: order.id, target: order.target };
                receipt.phase = 'ready';
            }
        }
        for (const [creep, role] of crew) {
            if (role === 'pioneer' && ctrl?.my && receipt.claimed && creep.room.name === order.target) {
                if (creep.memory.colony?.home !== order.target || creep.memory.colony.portalArrival)
                    creep.memory.colony = { role: 'worker', home: order.target };
                continue;
            }
            this.arrivals.add(creep.name);
            creep.memory.colony ||= { role, home: order.target, portalArrival: order.id };
            if (creep.room.name === order.target && border(creep.pos)) {
                creep.moveTo(new RoomPosition(25, 25, order.target), { range: 15, maxRooms: 1 });
                continue;
            }
            if (['scouting', 'ready', 'building', 'staffing'].includes(receipt.phase)) {
                if (creep.room.name !== order.target) travel(creep, order.target);
                else if (role === 'claimer' && receipt.phase === 'ready' && !ctrl.upgradeBlocked) {
                    if (act(creep, 'claimController', ctrl) === OK) receipt.claimAttempt = Game.time;
                }
            }
        }
    }
    plan(ctx, cpu) {
        const order = this.state.portal?.order;
        if (!order || order.home !== ctx.room.name) return;
        const inbound = this.peers[order.shard]?.inbound;
        const reply =
            inbound?.id === order.id && inbound.phase !== 'peer_unavailable' && Array.isArray(inbound.alive)
                ? inbound
                : null;
        if (reply?.phase === 'spawn_online' || reply?.phase === 'already_owned') {
            this.state.portal.last = {
                id: order.id,
                shard: order.shard,
                target: order.target,
                status: reply.phase,
                tick: Game.time
            };
            delete this.state.portal.order;
            return;
        }
        order.phase = reply?.phase || 'scouting';
        if (reply?.observation) order.observation = reply.observation;
        const policy = this.strategy.policy(order.home).values;
        const rules = portalRules(policy, order.shard, order.target);
        const supporting = order.phase === 'building' || order.phase === 'staffing';
        order.localFirst =
            !supporting &&
            policy.expansionFocus === 'local' &&
            !!ctx.localClaimCandidate &&
            ctx.localClaimUsesLastSlot &&
            reply?.phase !== 'ready' &&
            !Object.values(order.tickets).some((t) => t.role === 'claimer');
        if (!(Game.cpu.shardLimits?.[order.shard] > 0)) {
            order.phase = 'awaiting_target_cpu';
            return;
        }
        if (!supporting && !rules.scout) {
            order.phase = 'policy_paused';
            return;
        }
        if (!supporting && !rules.claim && order.phase === 'ready') order.phase = 'survey_only';
        if (
            this.error ||
            !ctx.controllerAccess ||
            (supporting ? ctx.summary.health !== 'stable' : !cpu.allowNew(ctx.policy) || !ctx.canInvest) ||
            ctx.hostiles.length
        ) {
            order.phase = this.error || 'sponsor_paused';
            return;
        }
        this.route(order);
        for (const [name, ticket] of Object.entries(order.tickets)) {
            if (reply?.alive?.includes(name)) ticket.confirmed = true;
            else if (
                reply &&
                !Game.creeps[name] &&
                (ticket.confirmed ||
                    (Game.time > ticket.until && this.peers[order.shard].at >= (ticket.sentAt || 0)))
            )
                delete order.tickets[name];
        }
        if (!reply && order.probed) {
            order.phase = 'awaiting_destination';
            return;
        }
        if (order.gate && ['ready', 'awaiting_sponsor'].includes(order.phase)) {
            if (ctx.room.energyCapacityAvailable < 650) {
                order.phase = 'needs_claim_capacity';
                return;
            }
            if (order.gate.walkTicks + (reply?.walkTicks || 0) + 15 >= CREEP_CLAIM_LIFE_TIME) {
                order.phase = 'claimer_route_too_long';
                return;
            }
        }
        const discover = !order.gate && ['scouting', 'ready', 'building', 'staffing'].includes(order.phase);
        const role =
            discover || order.phase === 'scouting'
                ? 'scout'
                : order.phase === 'ready'
                  ? 'claimer'
                  : order.phase === 'building' || (order.phase === 'staffing' && reply?.needsWorker)
                    ? 'pioneer'
                    : null;
        if (!role) return;
        const away = discover
            ? 0
            : Object.entries(order.tickets).filter(
                  ([name, ticket]) => !Game.creeps[name] && ticket.role === role
              ).length;
        const desired =
            role === 'pioneer' &&
            order.phase === 'building' &&
            rules.claim &&
            ctx.canInvest &&
            cpu.allowNew(ctx.policy)
                ? 2
                : 1;
        if (away < desired)
            ctx.population.need(
                role,
                desired - away,
                role === 'scout' ? 34 : expansionPriority(policy, 'portal', 52),
                'portal_expedition',
                {
                    operation: order.id,
                    portalMission: true,
                    ...(role === 'pioneer'
                        ? { bodyProfile: desired === 1 ? 'mobile_builder' : 'pioneer_builder' }
                        : {})
                }
            );
    }
    route(order) {
        if (
            order.gate &&
            Game.rooms[order.gate.room] &&
            (!Game.getObjectById(order.gate.id) ||
                Game.rooms[order.gate.room].find(FIND_HOSTILE_CREEPS).length)
        )
            delete order.gate;
        if (order.gate?.expires != null && order.gate.expires <= Game.time + 5) delete order.gate;
        if (order.gate) return;
        const candidates = [];
        for (const room of Object.values(Game.rooms)) {
            if (order.via && room.name !== order.via) continue;
            if (room.find(FIND_HOSTILE_CREEPS).length) continue;
            for (const portal of room.find(FIND_STRUCTURES)) {
                if (
                    portal.structureType !== 'portal' ||
                    portal.destination?.shard !== order.shard ||
                    (portal.ticksToDecay != null && portal.ticksToDecay <= 5)
                )
                    continue;
                const route = Game.map.findRoute(order.home, room.name);
                if (!Array.isArray(route)) continue;
                if (portal.ticksToDecay != null && portal.ticksToDecay < 50 * route.length + 25) continue;
                candidates.push({
                    id: portal.id,
                    room: room.name,
                    landing: portal.destination.room,
                    x: portal.pos.x,
                    y: portal.pos.y,
                    expires: portal.ticksToDecay == null ? null : Game.time + portal.ticksToDecay,
                    walkTicks: route.length * 50,
                    score:
                        route.length +
                        (order.target
                            ? Game.map.getRoomLinearDistance(portal.destination.room, order.target)
                            : 0)
                });
            }
        }
        candidates.sort((a, b) => a.score - b.score);
        if (candidates.length) order.gate = candidates[0];
    }
    outbound(creep) {
        const assignment = creep.memory.colony,
            order = this.state.portal?.order;
        if (!order || assignment.operation !== order.id) {
            if (creep.room.name !== assignment.home) travel(creep, assignment.home);
            else {
                delete assignment.operation;
                delete assignment.portalMission;
                if (assignment.role === 'pioneer') assignment.role = 'worker';
            }
            return;
        }
        const pendingProbe =
            order.phase === 'awaiting_destination' &&
            assignment.role === 'scout' &&
            order.tickets[creep.name];
        if (
            this.error ||
            (!pendingProbe && !['scouting', 'ready', 'building', 'staffing'].includes(order.phase))
        )
            return;
        if (
            (assignment.role === 'claimer' && order.phase !== 'ready') ||
            (assignment.role === 'pioneer' && !['building', 'staffing'].includes(order.phase))
        )
            return;
        if (!order.gate) {
            if (assignment.role !== 'scout') return;
            order.visited[creep.room.name] = Game.time;
            const options = order.via ? [order.via] : crossroads(order.home);
            const next = options.find(
                (name) =>
                    (!order.visited[name] || Game.time - order.visited[name] > 1000) &&
                    Array.isArray(Game.map.findRoute(creep.room.name, name))
            );
            if (next) travel(creep, next);
            return;
        }
        if (assignment.role === 'scout' && order.phase !== 'scouting' && !pendingProbe) return;
        if (creep.room.name !== order.gate.room) {
            travel(creep, order.gate.room);
            return;
        }
        const gate = Game.getObjectById(order.gate.id);
        if (!gate || gate.destination?.shard !== order.shard) return;
        if (creep.pos.getRangeTo(gate) <= 1) {
            order.tickets[creep.name] = { role: assignment.role, until: Game.time + 100, sentAt: Date.now() };
            if (!this.publish()) return;
            if (assignment.role === 'scout') order.probed = true;
        }
        creep.moveTo(gate, { range: 0, reusePath: 5, maxRooms: 1 });
    }
    publish() {
        const state = this.state.portal;
        if (!state || !this.channel || this.error) return false;
        try {
            const raw = this.channel.getLocal(),
                doc = document(raw),
                old = doc[field];
            const mission = state.order;
            const sponsorPolicy = mission && this.strategy.policy(mission.home).values;
            const policy = mission && portalRules(sponsorPolicy, mission.shard, mission.target);
            if (mission?.localFirst && policy.claim && sponsorPolicy.expansionFocus === 'local') {
                policy.claim = false;
                policy.localFirst = true;
            }
            const order = mission
                ? {
                      id: mission.id,
                      shard: mission.shard,
                      hasGate: !!mission.gate,
                      target: mission.target || mission.gate?.landing || null,
                      survey: !mission.target,
                      tickets: mission.tickets,
                      policy,
                      paused:
                          !policy.claim ||
                          [
                              'awaiting_target_cpu',
                              'sponsor_paused',
                              'claimer_route_too_long',
                              'needs_claim_capacity'
                          ].includes(mission.phase)
                  }
                : null;
            const at = old && Date.now() - old.at < 30000 ? old.at : Date.now();
            doc[field] = { at, order, inbound: state.inbound || null };
            const next = JSON.stringify(doc);
            if (next.length > 100000) throw Error('channel full');
            if (next !== raw) this.channel.setLocal(next);
            return true;
        } catch {
            this.error = 'unwritable_channel';
            return false;
        }
    }
}

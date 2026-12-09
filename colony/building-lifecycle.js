import { previewMove } from './blueprint.js';
import { manageRoadRemoval } from './road-removal.js';
import {
    authorized,
    cleanupHold,
    count,
    isLinkTrim,
    lifecycleActions,
    linkTrimEnabled,
    matches,
    position,
    protectedSource,
    same
} from './lifecycle-policy.js';

const onTile = (list, p) => list.some((o) => same(o.pos, p));
const jobFor = (obj, action) => ({
    id: obj.id,
    type: obj.structureType,
    from: position(obj.pos),
    action,
    created: Game.time,
    phase: 'review'
});
const used = (obj) => Object.keys(obj.store || {}).filter((r) => obj.store[r] > 0);
const key = (p) => p.x * 50 + p.y;

function retainedSender(ctx, obj, sourceId) {
    const source = ctx.sources.find((s) => s.id === sourceId);
    if (!obj.my || obj.structureType !== 'link' || !source || obj.pos.getRangeTo(source) > 2 ||
        ctx.memory.layout.cells.some((p) => matches(p, 'link', obj.pos)) || protectedSource(ctx, obj, { type: 'link' }))
        return;
    return ctx.links?.provenReplacement(obj, source);
}

function vacant(ctx, type, p) {
    if (!p || ![p.x, p.y].every((n) => Number.isInteger(n) && n >= 2 && n <= 47)) return false;
    const layout = ctx.memory.layout;
    return (
        !(ctx.room.getTerrain().get(p.x, p.y) & TERRAIN_MASK_WALL) &&
        !layout.labAccess?.includes(key(p)) &&
        !onTile(ctx.structures, p) &&
        !onTile(ctx.sites, p) &&
        !onTile([ctx.room.controller, ...ctx.minerals, ...ctx.sources], p) &&
        !layout.cells.some((c) => same(c, p) && c.type !== type && c.type !== 'rampart') &&
        !ctx.memory.lifecycle.excluded.some((c) => matches(c, type, p))
    );
}

// Off-plan assets may be deliberate. Only report them for review.
function reviewAssets(ctx) {
    const { layout, network } = ctx.memory;
    const items = [];
    const planned = (o) =>
        layout.cells.some((c) => matches(c, o.structureType, o.pos)) ||
        (o.structureType === 'road' && network?.tiles.includes(key(o.pos)));
    for (const site of ctx.sites) {
        if (!planned(site) && site.id !== ctx.memory.lifecycle.job?.site)
            items.push({
                id: site.id,
                type: site.structureType,
                action: 'cancel',
                reason: 'outside_layout',
                progress: site.progress
            });
    }
    for (const obj of ctx.structures) {
        if (ctx.memory.lifecycle.retired[obj.id]) continue;
        if (ctx.links?.hub && obj.my && obj.structureType === 'link' && !planned(obj)) {
            items.push({
                id: obj.id, type: 'link', action: 'remove', reason: 'outside_target_layout',
                source: ctx.links?.senders?.get(obj.id),
                hold: protectedSource(ctx, obj, { type: 'link' }) || undefined
            });
        }
        if (
            obj.my &&
            obj.structureType === 'rampart' &&
            layout.surplusRamparts?.includes(obj.id)
        )
            items.push({ id: obj.id, type: 'rampart', action: 'retire', reason: 'no_current_cover' });
        if (
            obj.structureType === 'container' &&
            ctx.sources.some((s) => s.pos.getRangeTo(obj) <= 1 && ctx.links?.proven(s))
        )
            items.push({ id: obj.id, type: 'container', action: 'retire', reason: 'link_in_service' });
    }
    return items;
}

// Autonomous migration only moves an extension when doing so opens a sealed lab.
function accessPlan(ctx) {
    const layout = ctx.memory.layout;
    for (const lab of layout.audit.services.filter((s) => s.type === 'lab' && s.steps === null)) {
        if (!ctx.byType('lab').some((o) => same(o.pos, lab))) continue;
        const blockers = ctx
            .byType('extension')
            .filter((o) => Math.max(Math.abs(o.pos.x - lab.x), Math.abs(o.pos.y - lab.y)) === 1);
        for (const obj of blockers) {
            const pads = layout.cells.filter((c) => c.type === 'extension' && vacant(ctx, 'extension', c));
            for (const p of pads.slice(0, 4)) {
                const to = position(p);
                if (previewMove(ctx, obj, to, lab))
                    return {
                        ...jobFor(obj, 'migrate'),
                        reason: 'lab_access',
                        lab: position(lab),
                        to
                    };
            }
        }
    }
}

export function lifecycleCommand(ctx, command) {
    const state = (ctx.memory.lifecycle ||= { excluded: [], retired: {} });
    if (!command) return state;
    if (command.action === 'abort') {
        if (
            !state.job ||
            state.job.id !== command.id ||
            state.job.sent ||
            state.job.site ||
            state.job.cleared
        )
            throw Error('Cannot abort after a lifecycle write');
        state.last = { ...state.job, outcome: 'aborted', tick: Game.time };
        delete state.job;
        delete state.proposal;
        state.pauseAutomatic = true;
        return state.last;
    }
    if (command.action === 'retrySite') {
        const job = state.job;
        if (
            !job ||
            !job.to ||
            job.id !== command.id ||
            job.id !== command.confirm ||
            !['site_unconfirmed', 'site_rejected'].includes(job.hold) ||
            !authorized(ctx.policy, job)
        )
            throw Error('No matching blocked placement');
        delete job.site;
        delete job.hold;
        delete job.failed;
        return job;
    }
    if (state.job) throw Error('A lifecycle operation is in progress');
    if (command.action === 'resume') {
        state.pauseAutomatic = false;
        delete state.audit;
        return state;
    }
    if (command.action === 'restore') {
        const old = state.excluded.find((c) => c.id === command.id);
        if (!old) throw Error('Unknown lifecycle reservation');
        state.excluded = state.excluded.filter((c) => c.id !== old.id);
        delete state.retired[old.id];
        return old;
    }
    const action = command.action;
    const obj = (action === 'cancel' ? ctx.sites : ctx.structures).find((o) => o.id === command.id);
    if (!obj || command.confirm !== obj.id) throw Error('Confirm the exact object in this room');
    const kind = action === 'cancel' ? 'site' : obj.structureType;
    if (!lifecycleActions[kind]?.includes(action)) throw Error('Unsupported lifecycle operation');
    const job = { ...jobFor(obj, action), approved: obj.id };
    if (!authorized(ctx.policy, job)) throw Error('Operation not enabled');
    if (action === 'migrate') {
        if (!ctx.memory.layout?.audit || !vacant(ctx, job.type, command.to))
            throw Error('Invalid destination');
        job.to = position(command.to);
        if (!previewMove(ctx, obj, job.to)) throw Error('Unsafe service layout');
    }
    state.job = job;
    return job;
}

// Applied before freight and production. No ordinary refill may race an authorised drain.
export function offline(ctx, obj) {
    const state = ctx.memory.lifecycle;
    if (!state || ctx.hostiles.length || !ctx.controllerAccess || ctx.room.controller.ticksToDowngrade < 3000)
        return false;
    if (state.retired[obj.id]) return true;
    const job = state.job;
    return job?.id === obj.id && job.phase === 'drain' && !isLinkTrim(job) && authorized(ctx.policy, job);
}

export function drainBuilding(ctx) {
    const job = ctx.memory.lifecycle?.job;
    if (job?.phase !== 'drain' || !authorized(ctx.policy, job)) return;
    const trim = isLinkTrim(job);
    if (cleanupHold(ctx, trim && ctx.policy.linkLifecycle === 'auto')) return;
    const source = ctx.structures.find((o) => o.id === job.id);
    if (!source || (trim && !retainedSender(ctx, source, job.source))) return;
    for (const res of used(source)) {
        const sink = ctx.stock.find((s) => s.id !== job.id && ctx.freight.space(s, res));
        if (!sink) continue;
        ctx.freight.order(source, sink, res, source.store[res]);
        if (trim) ctx.linkTrimDrain = true;
    }
}

export class BuildingLifecycle {
    constructor(ctx) {
        this.ctx = ctx;
        this.state = ctx.memory.lifecycle ||= { excluded: [], retired: {} };
    }
    finish(outcome) {
        const s = this.state;
        const trim = isLinkTrim(s.job);
        s.last = { ...s.job, outcome, tick: Game.time };
        if (trim && outcome === 'completed') s.lastLinkTrim = Game.time;
        delete s.job;
        delete s.proposal;
        if (outcome !== 'completed' && !(trim && outcome === 'obsolete')) s.pauseAutomatic = true;
    }
    planLinkTrim() {
        const { ctx, state } = this;
        const mode = ctx.policy.linkLifecycle;
        if (!linkTrimEnabled(ctx.policy)) return { mode };
        if (state.job) return { mode, hold: 'lifecycle_in_progress' };
        if (state.pauseAutomatic) return { mode, hold: 'paused' };
        const hold = cleanupHold(ctx, mode === 'auto');
        if (hold) return { mode, hold };
        if (ctx.memory.roadRemoval?.last?.outcome === 'pending') return { mode, hold: 'road_pending' };
        if (state.lastLinkTrim && !(ctx.flow.state.lastWindow?.start >= state.lastLinkTrim))
            return { mode, hold: 'verify_delivery' };
        for (const link of ctx.byType('link')) {
            const source = ctx.links?.senders?.get(link.id);
            const retained = source && retainedSender(ctx, link, source);
            if (!retained) continue;
            state.job = { ...jobFor(link, 'remove'), source, retained: retained.id, reason: 'redundant_source_link' };
            return { mode, candidate: link.id };
        }
        return { mode, hold: 'no_verified_redundant_link' };
    }
    exclude(job) {
        const { state, ctx } = this;
        if (!state.excluded.some((c) => matches(c, job.type, job.from)))
            state.excluded.push({ type: job.type, ...job.from, id: job.id });
        const layout = ctx.memory.layout;
        if (job.action !== 'migrate') {
            if (job.type === 'link') delete layout.topology;
            return;
        }
        layout.cells = layout.cells.filter((c) => !matches(c, job.type, job.from));
        if (!layout.cells.some((c) => matches(c, job.type, job.to)))
            layout.cells.push({ type: job.type, ...job.to });
        if (job.reason === 'lab_access') {
            const lanes = (layout.labAccess ||= []);
            if (!lanes.includes(key(job.from))) lanes.push(key(job.from));
        }
        delete layout.topology;
    }
    run(report) {
        const { ctx, state } = this;
        const { layout } = ctx.memory;
        for (const id of Object.keys(state.retired)) {
            if (!ctx.structures.some((o) => o.id === id)) delete state.retired[id];
        }
        if (state.reviewTick !== layout.audit.tick || Game.time - (state.reviewed || 0) >= 300) {
            state.review = reviewAssets(ctx);
            state.reviewTick = layout.audit.tick;
            state.reviewed = Game.time;
        }
        if (
            !state.job &&
            ctx.policy.extensionLifecycle !== 'disabled' &&
            !state.pauseAutomatic &&
            (state.audit !== layout.audit.tick || state.mode !== ctx.policy.extensionLifecycle)
        ) {
            state.audit = layout.audit.tick;
            state.mode = ctx.policy.extensionLifecycle;
            state.proposal = accessPlan(ctx);
        }
        if (
            !state.job && state.proposal && authorized(ctx.policy, state.proposal) && !state.pauseAutomatic &&
            ctx.memory.roadRemoval?.last?.outcome !== 'pending'
        )
            state.job = { ...state.proposal };
        const linkCleanup = this.planLinkTrim();
        if (state.job) this.step(state.job);
        if (state.job?.placed === Game.time) report.placed++;
        report.lifecycle = {
            linkCleanup,
            proposal: state.proposal,
            job: state.job,
            last: state.last,
            retired: state.retired
        };
    }
    step(job) {
        const { ctx } = this;
        const { structures, sites, policy, room } = ctx;
        const cancel = job.action === 'cancel';
        const obj = (cancel ? sites : structures).find((o) => o.id === job.id);
        const installed =
            job.to &&
            structures.find(
                (o) =>
                    o.structureType === job.type && same(o.pos, job.to) && (o.my || job.type === 'container')
            );
        delete job.hold;
        if (job.sent) {
            if (
                obj ||
                onTile(
                    [...sites, ...structures].filter((o) => o.structureType === job.type),
                    job.from
                )
            )
                return this.finish('unconfirmed');
            this.exclude(job);
            job.cleared = Game.time;
            delete job.sent;
            if (!job.to) return this.finish('completed');
        }
        if (job.cleared && installed) {
            job.replacement = installed.id;
            return this.finish('completed');
        }
        if (
            !job.cleared &&
            !job.site &&
            job.reason === 'lab_access' &&
            !ctx.memory.layout.audit.services.some(
                (s) => s.type === 'lab' && same(s, job.lab) && s.steps === null
            )
        )
            return this.finish('obsolete');
        if (!job.cleared && (!obj || !same(obj.pos, job.from) || obj.structureType !== job.type))
            return this.finish('stale');
        if (!authorized(policy, job) && !job.cleared) {
            job.phase = 'review';
            job.hold = 'permission';
            return;
        }
        const hold = cleanupHold(ctx, isLinkTrim(job) && policy.linkLifecycle === 'auto');
        if (hold) {
            job.hold = hold;
            return;
        }
        if (!job.cleared && isLinkTrim(job)) {
            const retained = retainedSender(ctx, obj, job.source);
            if (!retained) return this.finish('obsolete');
            job.retained = retained.id;
        }
        if (cancel) {
            if (!obj.my || (job.type === 'spawn' && !ctx.spawns.length)) {
                job.hold = 'protected';
                return;
            }
            return this.send(job, obj.remove());
        }
        if (!job.cleared) {
            const hold = protectedSource(ctx, obj, job);
            if (hold) {
                job.hold = hold;
                return;
            }
        }
        if (job.to && !installed) {
            const limit = CONTROLLER_STRUCTURES[job.type]?.[room.controller.level] || 0;
            const pending = sites.find((s) => same(s.pos, job.to) && s.structureType === job.type);
            if (pending) {
                job.site = pending.id;
                job.phase = 'building';
                return;
            }
            if (job.site || job.failed) {
                job.hold = job.site ? 'site_unconfirmed' : 'site_rejected';
                return;
            }
            if (Object.keys(Game.constructionSites || {}).length >= 100) {
                job.hold = 'site_limit';
                return;
            }
            if (
                !limit ||
                !policy.buildSites ||
                sites.length >= policy.buildSites ||
                !ctx.residents('worker').length ||
                !vacant(ctx, job.type, job.to)
            ) {
                job.hold = 'destination';
                return;
            }
            if (!job.cleared && !previewMove(ctx, obj, job.to, job.lab)) {
                job.hold = 'access';
                return;
            }
            const total = count(ctx, job.type) + sites.filter((s) => s.structureType === job.type).length;
            if (total < limit) {
                job.code = room.createConstructionSite(job.to.x, job.to.y, job.type);
                if (job.code === OK) {
                    job.placed = Game.time;
                    job.site = true;
                    job.phase = 'building';
                } else if (job.code !== ERR_FULL && job.code !== ERR_RCL_NOT_ENOUGH) {
                    job.failed = true;
                    job.hold = 'site_rejected';
                }
                return;
            }
            if (job.cleared || total > limit || sites.some((s) => s.structureType === job.type)) {
                job.hold = 'quota';
                return;
            }
        }
        if (
            job.action === 'migrate' &&
            !installed &&
            !job.cleared &&
            ['storage', 'terminal', 'factory', 'spawn', 'lab', 'tower'].includes(job.type) &&
            ctx.energy <
                policy.reserveEnergy +
                    (typeof CONSTRUCTION_COST === 'undefined' ? 0 : CONSTRUCTION_COST[job.type])
        ) {
            job.hold = 'rebuild_reserve';
            return;
        }
        if (used(obj).length) {
            job.phase = 'drain';
            if (!ctx.stock.some((s) => s.id !== obj.id && used(obj).some((res) => ctx.freight.space(s, res))))
                job.hold = 'no_depot';
            return;
        }
        if (job.action === 'retire') {
            this.state.retired[job.id] = true;
            this.exclude(job);
            return this.finish('completed');
        }
        this.send(job, obj.destroy());
    }
    send(job, code) {
        job.code = code;
        if (code !== OK) return this.finish('rejected');
        job.sent = Game.time;
        job.phase = 'verify';
    }
    allow(c) {
        const { job, excluded } = this.state;
        if (excluded.some((p) => matches(c, p.type, p))) return false;
        if (!job) return true;
        if (job.to && (same(c, job.to) || c.type === job.type)) return false;
        return !matches(c, job.type, job.from);
    }
    roads(report) {
        if (!this.state.job && this.state.last?.tick !== Game.time) manageRoadRemoval(this.ctx, report);
    }
}

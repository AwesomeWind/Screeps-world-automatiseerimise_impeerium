// A mode grants one operation on one class. Core facilities also require an exact-ID order.
export const lifecycleActions = {
    site: ['cancel'],
    rampart: ['retire', 'remove', 'migrate'],
    container: ['retire', 'remove', 'migrate'],
    extension: ['remove', 'migrate'],
    link: ['remove', 'migrate'],
    lab: ['remove', 'migrate'],
    factory: ['remove', 'migrate'],
    tower: ['remove', 'migrate'],
    spawn: ['migrate'],
    storage: ['migrate'],
    terminal: ['migrate']
};
export const lifecycleDefaults = Object.fromEntries(
    Object.keys(lifecycleActions).map((type) => [type + 'Lifecycle', type === 'link' ? 'auto' : 'observe'])
);

export function checkLifecycleMode(key, value) {
    if (!Object.prototype.hasOwnProperty.call(lifecycleDefaults, key)) return;
    const type = key.slice(0, -'Lifecycle'.length);
    if (type === 'link' && (value === 'auto' || value === 'trim')) return;
    if (!['disabled', 'observe', ...lifecycleActions[type]].includes(value))
        throw Error('Invalid lifecycle operation for ' + type);
}

export const same = (a, b) => a.x === b.x && a.y === b.y;
export const position = (p) => ({ x: p.x, y: p.y });
export const matches = (cell, type, pos) => cell.type === type && same(cell, pos);
export const count = (ctx, type) =>
    ctx.structures.filter((o) => o.structureType === type && (o.my || type === 'container')).length;

export const isLinkTrim = (job) => job?.type === 'link' && job.action === 'remove' && job.reason === 'redundant_source_link';
export const linkTrimEnabled = (policy) => policy.linkLifecycle === 'auto' || policy.linkLifecycle === 'trim';

export function authorized(policy, job) {
    if (isLinkTrim(job)) return linkTrimEnabled(policy);
    return (
        policy[(job.action === 'cancel' ? 'site' : job.type) + 'Lifecycle'] === job.action &&
        (job.approved === job.id ||
            (job.reason === 'lab_access' && job.type === 'extension' && job.action === 'migrate'))
    );
}

export function safeRoom(ctx) {
    return (
        ctx.room.controller?.my &&
        ctx.controllerAccess &&
        !ctx.construction.alert &&
        ctx.summary.health === 'stable' &&
        ctx.room.controller.ticksToDowngrade >= 3000 &&
        ctx.spawns.length &&
        !(typeof FIND_HOSTILE_POWER_CREEPS !== 'undefined' && ctx.room.find(FIND_HOSTILE_POWER_CREEPS).length)
    );
}

export function cleanupHold(ctx, automatic) {
    if (automatic && ctx.memory.lifecycle?.pauseAutomatic) return 'paused';
    if (!safeRoom(ctx)) return 'safety';
    if (automatic && !ctx.canInvest) return ctx.summary.reason || 'confirming_surplus';
}

export function protectedSource(ctx, obj, job) {
    const type = job.type;
    if (obj.structureType !== type || (!obj.my && type !== 'container')) return 'ownership';
    if (obj.spawning || obj.cooldown > 0 || obj.effects?.length) return 'busy';
    if (type === 'spawn' && !ctx.spawns.some((s) => s.id !== obj.id && !s.spawning)) return 'last_spawn';
    if (type === 'tower' && count(ctx, type) < 2) return 'last_tower';
    if (type === 'extension' && count(ctx, type) < 2) return 'last_extension';
    if (
        type === 'rampart' &&
        (
            ctx.memory.layout?.perimeterRamparts?.includes(obj.id) ||
            ctx.structures.some(
                (o) => o !== obj && !['road', 'container'].includes(o.structureType) && same(o.pos, obj.pos)
            )
        )
    )
        return 'active_cover';
    if (
        type === 'container' &&
        [...ctx.sources, ...ctx.minerals].some(
            (s) =>
                s.pos.getRangeTo(obj) <= 1 &&
                !ctx.bins.some((b) => b.id !== obj.id && s.pos.getRangeTo(b) <= 1) &&
                !ctx.links?.proven(s)
        )
    )
        return 'active_mine';
    if (
        ['storage', 'terminal'].includes(type) &&
        ![ctx.room.storage, ctx.room.terminal].some(
            (o) => o?.my && o.id !== obj.id && (!o.isActive || o.isActive())
        )
    )
        return 'last_depot';
    if (type === 'lab' && (ctx.memory.labBatch || Object.keys(Memory.colony?.boosts || {}).length))
        return 'production_busy';
    if (type === 'link') {
        const links = ctx.links;
        if (
            links?.hub?.id === obj.id || links?.controller?.id === obj.id ||
            (links?.senders?.has(obj.id) && ctx.memory.layout?.cells.some((p) => matches(p, type, obj.pos)))
        ) return 'active_link';
        if (ctx.sources.some((s) =>
            s.pos.getRangeTo(obj) <= 2 &&
            (links?.senders?.get(obj.id) === s.id || links?.proven(s)) &&
            !links?.provenReplacement?.(obj, s)
        )) return 'active_link';
    }
    return null;
}

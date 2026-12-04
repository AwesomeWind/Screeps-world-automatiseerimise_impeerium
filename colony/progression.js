// Select the limiting milestone from room capabilities on every tick. Stock policy is room-specific.
export class RoomProgression {
    constructor(ctx) {
        this.ctx = ctx;
        const { room, memory, policy } = ctx,
            level = room.controller.level;
        const stored = ctx.stock.includes(room.storage),
            target = policy.reserveEnergy;
        const release = target + Math.min(1000, Math.ceil(target / 10));
        if (!stored || !target || ctx.energy >= release) delete memory.savingEnergy;
        else if (ctx.energy < target) memory.savingEnergy = true;
        this.saving = !!memory.savingEnergy;
        if (!ctx.spawns.length) this.goal = 'first_spawn';
        else if (ctx.hostiles.length) this.goal = 'defend';
        else if (ctx.summary.health !== 'stable') this.goal = 'restore_income';
        else if (level === 1) this.goal = 'unlock_extensions';
        else if (level >= 3 && this.needsStructure(STRUCTURE_TOWER)) this.goal = 'build_tower';
        else if (level >= 4 && this.needsStructure(STRUCTURE_STORAGE)) this.goal = 'build_storage';
        else if (this.saving) this.goal = 'rebuild_reserve';
        else if (level >= 6 && (policy.trade || policy.industry) && this.needsStructure(STRUCTURE_TERMINAL))
            this.goal = 'build_terminal';
        else if (level >= 6 && policy.industry && policy.stockTarget > 0 && this.productionDemand())
            this.goal = 'produce';
        else this.goal = level < 8 ? 'advance_controller' : 'gain_gcl';
        ctx.summary.objective = {
            goal: this.goal,
            rcl: level,
            nextRcl: level < 8 ? level + 1 : null,
            ...(stored ? { reserve: target, releaseAt: release, energy: ctx.energy } : {})
        };
        if (this.saving && ctx.canInvest) {
            ctx.canInvest = ctx.summary.canInvest = false;
            ctx.summary.reason = 'rebuilding_reserve';
        }
    }
    needsStructure(type) {
        const ctx = this.ctx;
        return (
            !ctx.byType(type).length &&
            (ctx.sites.some((s) => s.structureType === type) ||
                (ctx.policy.buildSites > 0 &&
                    (!Array.isArray(ctx.memory.layout?.cells) ||
                        ctx.memory.layout.cells.some((c) => c.type === type))))
        );
    }
    productionDemand() {
        const ctx = this.ctx,
            labs = ctx.byType(STRUCTURE_LAB),
            factories = ctx.byType(STRUCTURE_FACTORY);
        const short = (res) => ctx.industrialStock(res) < ctx.policy.stockTarget;
        return (
            (labs.length >= 3 && short(ctx.policy.reaction)) ||
            (factories.length && short(ctx.policy.commodity))
        );
    }
    // Retain one builder/upgrader while the rest of the worker budget helps refill the warehouse.
    divertToStorage(creep) {
        const ctx = this.ctx;
        if (
            this.goal !== 'rebuild_reserve' ||
            ctx.construction.alert ||
            creep.memory.colony.operation ||
            creep.memory.colony.role !== 'worker' ||
            !ctx.controllerAccess ||
            ctx.room.controller.ticksToDowngrade < 3000 ||
            ctx.urgentRepair(creep)
        )
            return false;
        if (
            ctx.sites.some(
                (s) =>
                    [STRUCTURE_SPAWN, STRUCTURE_EXTENSION, STRUCTURE_TOWER].includes(s.structureType) ||
                    (s.structureType === STRUCTURE_LINK &&
                        ctx.room.controller.level >= 5 &&
                        !ctx.links?.routes.size) ||
                    (s.structureType === STRUCTURE_CONTAINER &&
                        ctx.sources.some((source) => s.pos.getRangeTo(source) <= 1))
            )
        )
            return false;
        const workers = ctx.residents('worker').filter((c) => c.room.name === ctx.room.name);
        const retained = workers.find((c) => c.name === ctx.memory.reserveWorker) || workers[0];
        if (!retained) return false;
        ctx.memory.reserveWorker = retained.name;
        if (retained === creep) return false;
        ctx.recalledTransport(creep);
        return true;
    }
}

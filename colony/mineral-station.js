import { act, amount, free, moveLocal, nearest } from './logistics.js';
import { chooseMineralStand } from './blueprint.js';

const same = (a, b) => a.x === b.x && a.y === b.y;
const adjacent = (a, b) => Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y)) === 1;

function harvestSize(creep) {
    const boosts = globalThis.BOOSTS?.[WORK];
    const work = creep.body.reduce((n, p) =>
        n + (p.type === WORK && p.hits > 0 ? boosts?.[p.boost]?.harvest || 1 : 0), 0);
    return Math.floor(work * (globalThis.HARVEST_MINERAL_POWER || 1));
}

export class MineralStation {
    constructor(ctx, mineral) {
        this.ctx = ctx;
        this.mineral = mineral;
        this.res = mineral.mineralType;
        this.extractor = ctx.byType(STRUCTURE_EXTRACTOR).find((e) => same(e.pos, mineral.pos));
        this.status = ctx.summary.mineral = { resource: this.res };
        const saved = ctx.memory.mineralSites?.[mineral.id];
        this.setStand(saved && adjacent(saved, mineral.pos) ? saved : null);
    }
    setStand(pos) {
        this.pos = pos;
        this.container = pos ? this.ctx.bins.find((b) => same(b.pos, pos)) : undefined;
        this.status.stand = pos ? pos.x + ',' + pos.y : null;
        this.status.container = this.container?.id || null;
        this.status.amount = amount(this.container, this.res);
        this.status.covered = !!this.container && this.ctx.byType(STRUCTURE_RAMPART)
            .some((r) => !r.isPublic && r.hits !== 0 && same(r.pos, pos));
        this.status.state = pos ? 'waiting_container' : 'waiting_stand';
    }
    planningKey() {
        if (!this.ctx.policy.industry) return '';
        const { ctx, mineral, pos } = this;
        const boxes = ctx.bins.filter((b) => adjacent(b.pos, mineral.pos)).map((b) => b.id).sort();
        const excluded = (ctx.memory.lifecycle?.excluded || [])
            .filter((p) => p.type === 'container' && adjacent(p, mineral.pos)).map((p) => p.x + ',' + p.y).sort();
        return [mineral.id, pos ? pos.x + ',' + pos.y : '', ctx.stock.map((s) => s.id).join(','),
            boxes.join(','), excluded.join(',')].join('/');
    }
    planLayout(cells, origin) {
        const { ctx, mineral } = this;
        if (!ctx.policy.industry) return;
        const stand = chooseMineralStand(ctx, cells, mineral, this.pos, origin);
        if (!stand) {
            if (ctx.memory.mineralSites) delete ctx.memory.mineralSites[mineral.id];
            if (this.pos) this.setStand(null);
            return;
        }

        const real = [...ctx.structures, ...ctx.sites].filter((o) => o.structureType === 'container');
        // Retire only obsolete blueprint pads. A finished box or an existing
        // construction site remains subject to its own structure lifecycle.
        for (let i = cells.length - 1; i >= 0; i--) {
            const cell = cells[i];
            if (cell.type === 'container' && adjacent(cell, mineral.pos) && !same(cell, stand) &&
                !ctx.sources.some((s) => adjacent(cell, s.pos)) && !real.some((o) => same(o.pos, cell)))
                cells.splice(i, 1);
        }
        if (!cells.some((c) => c.type === 'container' && same(c, stand)))
            cells.push({ type: 'container', x: stand.x, y: stand.y });
        if (!cells.some((c) => c.type === 'extractor' && same(c, mineral.pos)))
            cells.push({ type: 'extractor', x: mineral.pos.x, y: mineral.pos.y });
        (ctx.memory.mineralSites ||= {})[mineral.id] = stand;
        if (!this.pos || !same(this.pos, stand)) this.setStand(stand);
    }
    sink(res) {
        return this.ctx.stock.some((s) => this.ctx.freight.space(s, res) > 0);
    }
    usesFixedStand() {
        // A portable driller can keep working while a new stand is being
        // built. Give an existing box to the fixed miner on first adoption.
        return !!this.container || (!this.ctx.memory.layout?.mineralSiteKey &&
            this.ctx.bins.some((b) => adjacent(b.pos, this.mineral.pos)));
    }
    miner() {
        const residents = this.ctx.residents('mineralMiner').filter((c) => c.room.name === this.ctx.room.name);
        return residents.find((c) => same(c.pos, this.pos)) ||
            (this.container && nearest(this.container, residents));
    }
    plan() {
        if (!this.container) return;
        const { ctx, res, mineral, status } = this;
        const remaining = mineral.mineralAmount;
        const hasDestination = this.sink(res);
        const dropped = ctx.loose.some((o) => o.resourceType === res && o.pos.getRangeTo(this.container) <= 1);
        if (!ctx.policy.industry) status.state = 'industry_off';
        else if (!hasDestination) status.state = 'waiting_warehouse';
        else {
            if (remaining || status.amount || dropped)
                ctx.population.need('mineralHauler', 1, 44, 'mineral_transport');
            if (!remaining) status.state = 'depleted';
            else if (!this.extractor) status.state = 'waiting_extractor';
            else if (!ctx.canInvest) status.state = 'waiting_surplus';
            else {
                ctx.population.need('mineralMiner', 1, 40, 'stationary_mineral');
                status.state = free(this.container, res) ? 'waiting_miner' : 'container_full';
            }
        }
        this.assigned = this.miner();
        this.active = ctx.policy.industry && ctx.canInvest && !!this.extractor && remaining > 0 && hasDestination;
        if (this.assigned) status.miner = this.assigned.name;
    }
    runMiner(creep) {
        if (!this.container || !this.active) return;
        if (creep !== this.assigned) {
            if (creep.pos.getRangeTo(this.container) > 1) moveLocal(creep, this.container, 1, 15);
            return;
        }
        if (!same(creep.pos, this.pos)) {
            this.status.state = 'moving_to_stand';
            return moveLocal(creep, this.container, 0, 15);
        }
        const yieldSize = Math.min(this.mineral.mineralAmount, harvestSize(creep));
        if (this.ctx.freight.space(this.container, this.res) < yieldSize) {
            this.status.state = 'container_full';
            return;
        }
        this.status.state = this.extractor.cooldown ? 'extractor_cooldown' : 'harvesting';
        if (!this.extractor.cooldown && yieldSize) return act(creep, 'harvest', this.mineral);
    }
    unload(creep, res) {
        return this.ctx.stock.some((s) => this.ctx.freight.deliver(creep, s, res));
    }
    runHauler(creep) {
        this.status.hauler = creep.name;
        const cargo = Object.keys(creep.store).find((res) => amount(creep, res) > 0);
        if (cargo) return this.unload(creep, cargo);
        const { container, res, ctx } = this;
        if (!container || !ctx.policy.industry || !this.sink(res)) return;
        const available = ctx.freight.supply(container, res);
        const space = ctx.freight.space(container, res);
        const filling = this.assigned ? Math.min(this.mineral.mineralAmount, harvestSize(this.assigned)) : 0;
        const blocked = space === 0 || space < filling;
        if (available && (blocked || !this.active || !this.assigned || available >= free(creep, res)))
            return ctx.freight.collect(creep, container, res);
        if (blocked) {
            const residue = Object.keys(container.store).find((r) => r !== res && ctx.freight.supply(container, r) > 0);
            if (residue) return ctx.freight.collect(creep, container, residue);
        }
        const spill = nearest(creep, ctx.loose.filter((o) => o.resourceType === res &&
            o.pos.getRangeTo(container) <= 1 && ctx.freight.supply(o, res) > 0));
        if (spill) return ctx.freight.collect(creep, spill, res);
    }
    releaseDriller(creep) {
        const cargo = Object.keys(creep.store).find((res) => amount(creep, res) > 0);
        if (cargo && cargo !== RESOURCE_ENERGY && this.unload(creep, cargo)) return;
        if (this.container && same(creep.pos, this.pos)) {
            const exit = this.ctx.spawns.find((s) => creep.pos.getRangeTo(s) > 1) || this.ctx.room.controller;
            return moveLocal(creep, exit, 1);
        }
        return this.ctx.worker(creep);
    }
}

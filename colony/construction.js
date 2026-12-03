import { fits } from './city.js';
import { amount, approachable, nearest } from './logistics.js';

const tile = (x, y) => x * 50 + y;
const core = new Set(['spawn', 'tower', 'storage', 'terminal']);
const order = [
    'tower',
    'storage',
    'container',
    'terminal',
    'extractor',
    'lab',
    'factory',
    'link',
    'rampart',
    'road',
    'constructedWall'
];

export class Construction {
    constructor(ctx) {
        this.ctx = ctx;
        this.young = ctx.room.controller.level <= 3;
        this.alert = !!ctx.hostiles.length || !!ctx.policy.fortifyEarly;
    }
    controllerRoadReady() {
        if (this.connected !== undefined) return this.connected;
        const { room, spawns, structures } = this.ctx;
        const remaining = new Map(
            structures.filter((s) => s.structureType === 'road').map((s) => [tile(s.pos.x, s.pos.y), s.pos])
        );
        for (const s of structures) {
            if (
                !['road', 'container', 'rampart'].includes(s.structureType) ||
                (s.structureType === 'rampart' && !s.my && !s.isPublic)
            )
                remaining.delete(tile(s.pos.x, s.pos.y));
        }
        const queue = spawns.map((s) => s.pos);
        this.connected = false;
        for (const p of queue) {
            if (room.controller.pos.getRangeTo(p) <= 3) {
                this.connected = true;
                break;
            }
            for (let x = Math.max(0, p.x - 1); x <= Math.min(49, p.x + 1); x++)
                for (let y = Math.max(0, p.y - 1); y <= Math.min(49, p.y + 1); y++) {
                    const k = tile(x, y),
                        road = remaining.get(k);
                    if (road) {
                        remaining.delete(k);
                        queue.push(road);
                    }
                }
        }
        return this.connected;
    }
    coverDependency(pos) {
        const { structures, memory } = this.ctx;
        this.builtCore ||= new Set(
            structures.filter((s) => s.my && core.has(s.structureType)).map((s) => tile(s.pos.x, s.pos.y))
        );
        if (this.builtCore.has(tile(pos.x, pos.y))) return 'present';
        // Legacy layouts may have been repaired since worker dispatch earlier in this tick.
        this.plannedCore ||= new Set(
            (memory.layout?.cells || []).filter((c) => core.has(c.type)).map((c) => tile(c.x, c.y))
        );
        if (this.plannedCore.has(tile(pos.x, pos.y))) return 'future';
        return 'perimeter';
    }
    rank(type, pos) {
        const ctx = this.ctx;
        if (type === 'spawn') return !ctx.spawns.length || (!this.young && !this.alert) ? 0 : 6;
        if (type === 'tower' && !ctx.byType('tower').length) return this.alert ? 1 : 6;
        if (type === 'rampart' || type === 'constructedWall') {
            const dependency = type === 'rampart' ? this.coverDependency(pos) : 'perimeter';
            if (dependency === 'future') return Infinity;
            if (this.alert) return dependency === 'present' ? 2 : 8;
            if (this.young && !this.controllerRoadReady()) return Infinity;
        }
        if (
            type === 'container' &&
            ctx.sources.some(
                (s) =>
                    Math.max(Math.abs(s.pos.x - pos.x), Math.abs(s.pos.y - pos.y)) <= 1 &&
                    !ctx.bins.some((b) => b.pos.getRangeTo(s) <= 1)
            )
        )
            return 3;
        if (type === 'extension') return 4;
        if (type === 'road' && ctx.roads?.enabled && ctx.roads.state.segment.includes(tile(pos.x, pos.y)))
            return 5;
        const index = order.indexOf(type);
        return index < 0 ? 30 : 10 + index;
    }
    maintain(s) {
        return (
            s.structureType !== 'rampart' ||
            !this.young ||
            this.alert ||
            this.coverDependency(s.pos) !== 'future'
        );
    }
    assignedRoad(c) {
        const ctx = this.ctx,
            s = ctx.roads.state;
        if (
            !ctx.roads.enabled ||
            !ctx.policy.buildSites ||
            ctx.hostiles.length ||
            ctx.summary.health !== 'stable'
        )
            return null;
        const workers = ctx.residents('worker').filter((w) => w.room.name === ctx.room.name);
        if (workers.length < 2) return null;
        const sites = ctx.sites.filter((x) => x.structureType === STRUCTURE_ROAD);
        // Finish one inherited site if it occupies the last construction slot.
        const site =
            s.segment.map((k) => sites.find((x) => tile(x.pos.x, x.pos.y) === k)).find(Boolean) ||
            (ctx.sites.length >= ctx.policy.buildSites ? nearest(ctx.spawns[0], sites) : null);
        if (!site) return null;
        if (s.committed !== site.id) {
            if ((s.allowance || 0) < site.progressTotal - site.progress) return null;
            s.committed = site.id;
        }
        if (s.site !== site.id || !workers.some((w) => w.name === s.builder)) {
            s.builder =
                nearest(
                    site,
                    workers.filter((w) => amount(w) > 0)
                )?.name || nearest(site, workers)?.name;
            s.site = site.id;
        }
        ctx.summary.workerRoads.builder = s.builder;
        return s.builder === c.name ? site : null;
    }
    siteFor(creep) {
        const ctx = this.ctx,
            managed = ctx.roads?.enabled && ctx.residents('worker').length >= 2;
        let best = null,
            bestRank = Infinity,
            bestDistance = Infinity;
        for (const site of ctx.sites) {
            if (!approachable(creep, site)) continue;
            if (managed && site.structureType === 'road') continue;
            const score = this.rank(site.structureType, site.pos);
            if (!Number.isFinite(score)) continue;
            const distance = creep.pos.getRangeTo(site);
            if (score < bestRank || (score === bestRank && distance < bestDistance)) {
                best = site;
                bestRank = score;
                bestDistance = distance;
            }
        }
        if (managed && bestRank >= 5) {
            const road = this.assignedRoad(creep);
            if (road && approachable(creep, road)) {
                // One paver can clear an inherited site when all slots block the selected corridor.
                const freesSlot = ctx.roads.state.segment.length && ctx.sites.length >= ctx.policy.buildSites;
                if ((freesSlot ? 5 : this.rank('road', road.pos)) <= bestRank) best = road;
            }
        }
        if (best) (ctx.summary.constructionWorkers ||= {})[creep.name] = best.id;
        return best;
    }
    open(candidates, occupied, report) {
        const ctx = this.ctx,
            { room, policy } = ctx;
        const limit = Math.max(ctx.spawns.length ? 0 : 1, policy.buildSites);
        const counts = {};
        for (const o of [...ctx.structures, ...ctx.sites])
            if (o.my || ['road', 'container'].includes(o.structureType))
                counts[o.structureType] = (counts[o.structureType] || 0) + 1;
        const siteTiles = new Set(ctx.sites.map((s) => tile(s.pos.x, s.pos.y)));
        const managed = ctx.roads?.enabled && policy.buildSites > 0;
        let ordinaryRoadOpen = ctx.sites.some((s) => s.structureType === 'road');
        const segment = new Set(ctx.roads?.state.segment || []);
        let openRoad = ctx.sites.some(
            (s) => s.structureType === 'road' && segment.has(tile(s.pos.x, s.pos.y))
        );
        this.plannedCore = null;
        report.construction = {
            alert: this.alert,
            controllerRoadReady: this.young ? this.controllerRoadReady() : null,
            emptyPadRamparts: ctx.structures.filter(
                (s) => s.my && s.structureType === 'rampart' && this.coverDependency(s.pos) === 'future'
            ).length,
            opened: []
        };
        const ranked = candidates
            .map((c) => ({ c, rank: this.rank(c.type, c) }))
            .filter((p) => Number.isFinite(p.rank))
            .sort((a, b) => a.rank - b.rank);
        for (const { c, rank } of ranked) {
            const allowed = CONTROLLER_STRUCTURES[c.type]?.[room.controller.level] || 0;
            if ((counts[c.type] || 0) >= allowed) continue;
            const k = tile(c.x, c.y);
            if (this.young && !managed && c.type === 'road' && ordinaryRoadOpen) continue;
            if (managed && c.type === 'road') {
                const cost = room.getTerrain().get(c.x, c.y) & TERRAIN_MASK_SWAMP ? 1500 : 300;
                if (
                    !segment.has(k) ||
                    openRoad ||
                    ctx.summary.health !== 'stable' ||
                    ctx.hostiles.length ||
                    ctx.residents('worker').filter((w) => w.room.name === room.name).length < 2 ||
                    (ctx.roads.state.allowance || 0) < cost ||
                    room.controller.ticksToDowngrade < 3000
                )
                    continue;
            }
            const occupants = occupied.get(k);
            if (occupants?.includes(c.type)) continue;
            if (!fits(c.type, occupants)) {
                if (report.conflicts.length < 12) report.conflicts.push(c);
                continue;
            }
            if (report.placed + ctx.sites.length >= limit || siteTiles.has(k)) continue;
            const code = room.createConstructionSite(c.x, c.y, c.type);
            if (code === OK) {
                if (c.type === 'road') {
                    openRoad = true;
                    ordinaryRoadOpen = true;
                }
                report.construction.opened.push({ type: c.type, x: c.x, y: c.y, rank });
                siteTiles.add(k);
                counts[c.type] = (counts[c.type] || 0) + 1;
                report.placed++;
            } else if (code === -8) break;
        }
    }
}

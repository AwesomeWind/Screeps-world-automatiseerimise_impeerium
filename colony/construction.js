import { fits } from './city.js';
import { amount, approachable, nearest } from './logistics.js';
import { reagents } from './industry.js';
import { CORE_COVER_TYPES as core } from './rampart-plan.js';

const tile = (x, y) => x * 50 + y;
const order = [
    'tower',
    'storage',
    'container',
    'link',
    'terminal',
    'extractor',
    'reactionLab',
    'trafficRoad',
    'lab',
    'factory',
    'rampart',
    'road',
    'constructedWall'
];
const defaultRank = (name) => 10 + order.indexOf(name);
const reactionLabRank = defaultRank('reactionLab'),
    trafficRoadRank = defaultRank('trafficRoad');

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
    coveredAsset(pos) {
        const mineralStand = this.ctx.mineralStation?.container?.pos;
        if (mineralStand?.x === pos.x && mineralStand?.y === pos.y) return 'container';
        this.builtCore ||= new Map(
            this.ctx.structures.filter((s) => s.my && core.has(s.structureType))
                .map((s) => [tile(s.pos.x, s.pos.y), s.structureType])
        );
        return this.builtCore.get(tile(pos.x, pos.y));
    }
    coverDependency(pos) {
        const { memory } = this.ctx;
        if (this.coveredAsset(pos)) return 'present';
        // Legacy layouts may have been repaired since worker dispatch earlier in this tick.
        this.plannedCore ||= new Set(
            (memory.layout?.cells || []).filter((c) => core.has(c.type)).map((c) => tile(c.x, c.y))
        );
        if (this.plannedCore.has(tile(pos.x, pos.y))) return 'future';
        return 'perimeter';
    }
    reactionNeedsFirstCluster() {
        const ctx = this.ctx;
        if (!ctx.policy.industry || !ctx.canInvest) return false;
        const labs = ctx.byType('lab');
        if (labs.length < 2) return false;
        const product = ctx.policy.reaction,
            inputs = reagents(product);
        const stores = [...ctx.stock, ...labs, ...ctx.byType('factory')];
        if (
            inputs.length !== 2 ||
            stores.reduce((sum, s) => sum + amount(s, product), 0) >= ctx.policy.stockTarget
        )
            return false;
        this.inputStock = inputs.map((res) => ctx.stock.reduce((n, s) => n + amount(s, res), 0));
        this.inputs = inputs;
        // An existing reaction triangle makes the next lab an expansion, even if a lab is temporarily busy.
        return !labs.some((out) => labs.filter((l) => l !== out && l.pos.getRangeTo(out) <= 2).length >= 2);
    }
    unlocksReaction(pos) {
        this.needsCluster ??= this.reactionNeedsFirstCluster();
        if (!this.needsCluster) return false;
        const labs = this.ctx.byType('lab');
        const candidate = { pos };
        const group = [...labs, candidate];
        const inRange = (a, b) => Math.max(Math.abs(a.pos.x - b.pos.x), Math.abs(a.pos.y - b.pos.y)) <= 2;
        return group.some((out) => {
            const sources = group.filter((l) => l !== out && inRange(out, l));
            return sources.some((a) =>
                sources.some(
                    (b) =>
                        a !== b &&
                        this.inputStock[0] + amount(a, this.inputs[0]) >= 5 &&
                        this.inputStock[1] + amount(b, this.inputs[1]) >= 5
                )
            );
        });
    }
    rank(type, pos) {
        const job = this.ctx.memory.lifecycle?.job;
        if (job?.to && job.type === type && job.to.x === pos.x && job.to.y === pos.y && !this.alert) return 3;
        const ctx = this.ctx;
        let perimeterDelay = 0;
        if (type === 'spawn') return !ctx.spawns.length || (!this.young && !this.alert) ? 0 : 6;
        if (type === 'tower' && !ctx.byType('tower').length) return this.alert ? 1 : 6;
        if (
            (type === 'storage' && ctx.progress?.goal === 'build_storage') ||
            (type === 'terminal' && ctx.progress?.goal === 'build_terminal')
        )
            return 5;
        if (type === 'rampart' || type === 'constructedWall') {
            const dependency = type === 'rampart' ? this.coverDependency(pos) : 'perimeter';
            if (dependency === 'future') return Infinity;
            const plan = ctx.memory.layout?.perimeterPlan;
            if (type === 'rampart' && plan?.summary.coreMissing && plan.screens?.includes(pos.y * 50 + pos.x))
                perimeterDelay = 0.5;
            if (this.alert) return dependency === 'present' ? 2 : 8 + perimeterDelay;
            if (this.young && !this.controllerRoadReady()) return Infinity;
            if (type === 'rampart' && this.coveredAsset(pos) === 'container') return 8;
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
        if (type === 'road' && ctx.roads?.state.freightTile === tile(pos.x, pos.y)) return 3.5;
        if (type === 'road' && ctx.roads?.enabled && ctx.roads.state.segment.includes(tile(pos.x, pos.y)))
            return 5;
        const k = tile(pos.x, pos.y);
        const use = this.ctx.memory.traffic?.[k];
        if (
            !this.young &&
            type === 'road' &&
            (ctx.memory.trafficRoadSites?.includes(k) ||
                (use?.usefulVisits >= 8 && Game.time - use.usefulSince < 300))
        )
            type = 'trafficRoad';
        if (!this.young && type === 'lab' && this.unlocksReaction(pos)) type = 'reactionLab';
        const index = order.indexOf(type);
        return index < 0 ? 30 : 10 + index + perimeterDelay;
    }
    skipRampartMaintenance(s) {
        if (this.alert || this.ctx.policy.rampartMaintenance !== 'targeted') return false;
        const list = this.ctx.memory.layout?.surplusRamparts;
        if (!list?.length) return false;
        if (this.surplusList !== list) {
            this.surplusList = list;
            this.surplusRamparts = new Set(list);
        }
        return this.surplusRamparts.has(s.id) && !this.coveredAsset(s.pos);
    }
    maintain(s) {
        return (
            s.structureType !== 'rampart' ||
            !this.young ||
            this.alert ||
            this.coverDependency(s.pos) !== 'future'
        ) && (s.structureType !== 'rampart' || !this.skipRampartMaintenance(s));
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
        const builders = workers.filter((w) => w !== ctx.early?.worker);
        if (!builders.length) return null;
        const sites = ctx.sites.filter((x) => x.structureType === STRUCTURE_ROAD);
        // Finish one inherited site if it occupies the last construction slot.
        const site =
            s.segment.map((k) => sites.find((x) => tile(x.pos.x, x.pos.y) === k)).find(Boolean) ||
            (ctx.sites.length >= ctx.policy.buildSites ? nearest(ctx.spawns[0], sites) : null);
        if (!site) return null;
        if (s.committed !== site.id) {
            if ((s.allowance || 0) < site.progressTotal - site.progress) return null;
            s.committed = site.id;
            if (s.freightTile === tile(site.pos.x, site.pos.y) && s.fundedFreightSite !== site.id) {
                s.freightCredit = Math.max(
                    0,
                    (s.freightCredit ?? 1500) - (site.progressTotal - site.progress)
                );
                s.fundedFreightSite = site.id;
            }
        }
        if (s.site !== site.id || !builders.some((w) => w.name === s.builder)) {
            s.builder =
                nearest(
                    site,
                    builders.filter((w) => amount(w) > 0)
                )?.name || nearest(site, builders)?.name;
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
            const comparingLabs =
                site.structureType === 'lab' &&
                best?.structureType === 'lab' &&
                site.progress !== best.progress;
            if (
                score < bestRank ||
                (score === bestRank &&
                    (comparingLabs ? site.progress > best.progress : distance < bestDistance))
            ) {
                best = site;
                bestRank = score;
                bestDistance = distance;
            }
        }
        if (managed && (bestRank >= 5 || ctx.roads.state.freightTile != null)) {
            const road = this.assignedRoad(creep);
            if (road && approachable(creep, road)) {
                // One paver can clear an inherited site when all slots block the selected corridor.
                const freesSlot = ctx.roads.state.segment.length && ctx.sites.length >= ctx.policy.buildSites;
                if (Math.min(freesSlot ? 5 : Infinity, this.rank('road', road.pos)) <= bestRank) best = road;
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
        if (ctx.memory.trafficRoadSites)
            ctx.memory.trafficRoadSites = ctx.memory.trafficRoadSites.filter((k) =>
                ctx.sites.some((s) => s.structureType === 'road' && tile(s.pos.x, s.pos.y) === k)
            );
        const labSites = ctx.sites.filter((s) => s.structureType === 'lab');
        let labOpen = labSites.length > 0;
        let unlockOpen = labSites.some((s) => this.unlocksReaction(s.pos));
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
            const k = tile(c.x, c.y);
            if ((counts[c.type] || 0) >= allowed) {
                if (c.type === 'link' && allowed && !occupied.get(k)?.includes(c.type))
                    report.construction.linkHold ||= 'link_quota';
                continue;
            }
            const unlock = c.type === 'lab' && rank === reactionLabRank;
            if (c.type === 'lab' && labOpen && (!unlock || unlockOpen)) continue;
            if (c.type === 'road' && (!ctx.residents('worker').length || (!managed && ordinaryRoadOpen)))
                continue;
            if (
                this.young &&
                !managed &&
                c.type === 'road' &&
                limit > 1 &&
                report.placed + ctx.sites.length >= limit - 1
            )
                continue;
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
            if (siteTiles.has(k)) continue;
            const reason = unlock
                ? 'reaction_unlock'
                : rank === trafficRoadRank
                  ? 'movement_saving'
                  : c.type === 'lab'
                    ? 'lab_expansion'
                    : undefined;
            if (report.placed + ctx.sites.length >= limit) {
                report.construction.waitingForSlot ||= { type: c.type, x: c.x, y: c.y, rank, reason };
                if (c.type === 'link') report.construction.linkHold ||= 'site_limit';
                continue;
            }
            const code = room.createConstructionSite(c.x, c.y, c.type);
            if (code === OK) {
                if (c.type === 'road') {
                    openRoad = true;
                    ordinaryRoadOpen = true;
                    if (rank === trafficRoadRank) (ctx.memory.trafficRoadSites ||= []).push(k);
                }
                if (c.type === 'lab') {
                    labOpen = true;
                    if (unlock) unlockOpen = true;
                }
                report.construction.opened.push({ type: c.type, x: c.x, y: c.y, rank, reason });
                siteTiles.add(k);
                counts[c.type] = (counts[c.type] || 0) + 1;
                report.placed++;
            } else if (code === -8) {
                if (c.type === 'link') report.construction.linkHold ||= 'site_limit';
                break;
            }
        }
    }
}

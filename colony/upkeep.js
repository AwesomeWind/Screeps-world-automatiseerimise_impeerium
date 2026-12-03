import { act, amount, approachable } from './logistics.js';

// Only local workers who reached the routine-maintenance fallback participate.
export class NewRoomUpkeep {
    constructor(ctx) {
        this.ctx = ctx;
        this.available = new Set();
        this.batches = ctx.memory.rampartUpkeep ||= {};
        for (const id of Object.keys(this.batches)) {
            const s = Game.getObjectById(id);
            if (!s || !ctx.construction.maintain(s) || s.hits >= ctx.repairGoal(s)) delete this.batches[id];
        }
    }
    repair(creeps) {
        const ctx = this.ctx,
            assigned = new Set();
        const claimed = new Set(
            ctx.members
                .map((c) => c.memory.colony?.task)
                .filter(
                    (t) =>
                        t?.tick === Game.time &&
                        t.method === 'repair' &&
                        (t.result === OK || t.result === ERR_NOT_IN_RANGE)
                )
                .map((t) => t.target)
        );
        const choices = [];
        for (const s of ctx.repairTargets()) {
            if (!ctx.construction.maintain(s) || claimed.has(s.id)) continue;
            if (s.structureType === STRUCTURE_RAMPART) {
                if (s.hits <= ctx.repairGoal(s) * 0.6) this.batches[s.id] = true;
                if (!this.batches[s.id]) continue;
            }
            for (const c of creeps)
                if (approachable(c, s)) {
                    const last = c.memory.colony.task;
                    choices.push({
                        c,
                        s,
                        steps: Math.max(0, c.pos.getRangeTo(s) - 3),
                        continuing:
                            last?.tick === Game.time - 1 && last.method === 'repair' && last.target === s.id
                    });
                }
        }
        choices.sort(
            (a, b) =>
                a.steps - b.steps ||
                Number(b.continuing) - Number(a.continuing) ||
                a.c.name.localeCompare(b.c.name)
        );
        for (const { c, s } of choices) {
            if (assigned.has(c) || claimed.has(s.id)) continue;
            act(c, 'repair', s);
            assigned.add(c);
            claimed.add(s.id);
            (ctx.summary.upkeepWorkers ||= {})[c.name] = s.id;
        }
        return creeps.filter((c) => !assigned.has(c));
    }
    roadHelper(spares) {
        const { ctx } = this,
            roads = ctx.roads;
        if (!roads?.enabled || ctx.summary.health !== 'stable' || !ctx.policy.buildSites) return;
        const { site, builder, segment } = roads.state;
        const primary = Game.creeps[builder],
            t = primary?.memory.colony?.task;
        if (
            !site ||
            ctx.summary.constructionWorkers?.[builder] !== site ||
            t?.method !== 'build' ||
            t.tick !== Game.time ||
            t.target !== site ||
            !(t.result === OK || (t.result === ERR_NOT_IN_RANGE && [OK, ERR_TIRED].includes(t.moveResult)))
        )
            return;
        const road = ctx.sites.find((s) => s.id === site);
        if (!road || !segment.includes(road.pos.x * 50 + road.pos.y)) return;
        // Compare against an optimistic solo finish (full energy, no traffic). Boosted primaries
        // can outbuild the unboosted estimate, so leave their assignment intact.
        if (primary.body.some((p) => p.type === WORK && p.boost && p.hits > 0)) return;
        const power = primary.getActiveBodyparts(WORK) * BUILD_POWER;
        if (!power) return;
        const remaining = road.progressTotal - road.progress;
        const travel = Math.max(0, primary.pos.getRangeTo(road) - 3);
        const horizon = travel + Math.ceil(remaining / power) - 1;
        if (horizon < 1) return;
        const needed = remaining - Math.max(0, horizon - travel) * power;
        const helpers = spares.filter(
            (c) =>
                c.pos.getRangeTo(road) <= 3 &&
                approachable(c, road) &&
                Math.min(amount(c), c.getActiveBodyparts(WORK) * BUILD_POWER * horizon) >= needed
        );
        helpers.sort(
            (a, b) =>
                Math.min(amount(b), b.getActiveBodyparts(WORK) * BUILD_POWER) -
                    Math.min(amount(a), a.getActiveBodyparts(WORK) * BUILD_POWER) ||
                a.name.localeCompare(b.name)
        );
        const helper = helpers[0];
        if (helper && act(helper, 'build', road) === OK) {
            ctx.summary.workerRoads.helper = helper.name;
            ctx.summary.constructionWorkers[helper.name] = road.id;
            return helper;
        }
    }
    finish() {
        if (!this.available.size) return;
        const spares = this.repair([...this.available]);
        const helper = this.roadHelper(spares);
        for (const c of spares)
            if (c !== helper && this.ctx.controllerAccess)
                act(c, 'upgradeController', this.ctx.room.controller);
        for (const c of this.available) this.ctx.roads.observe(c);
        this.available.clear();
    }
}

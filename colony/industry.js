import { amount, free } from './logistics.js';
import { available } from './account-market.js';

export function reagents(product) {
    for (const [a, row] of Object.entries(REACTIONS)) {
        for (const [b, result] of Object.entries(row)) if (result === product) return [a, b];
    }
    return [];
}
export function requestBoost(state, name, res) {
    const creep = Game.creeps[name];
    if (!creep || !creep.body.some((p) => !p.boost && BOOSTS[p.type]?.[res]))
        throw Error('No eligible creep parts');
    state.boosts[name] = { res, requested: Game.time };
    return state.boosts[name];
}

class Industry {
    constructor(ctx, boosts) {
        this.ctx = ctx;
        this.boosts = boosts;
        this.labs = ctx.byType(STRUCTURE_LAB);
        this.used = new Set();
        this.waiting = new Set();
        this.protected = {};
        this.report = ctx.summary.industry = {};
    }
    total(res) {
        return [...this.ctx.stock, ...this.labs, ...this.ctx.byType(STRUCTURE_FACTORY)].reduce(
            (sum, s) => sum + amount(s, res),
            0
        );
    }
    protect(res, n) {
        this.protected[res] = (this.protected[res] || 0) + n;
    }
    load(to, res, target) {
        let left = Math.min(free(to, res), target - amount(to, res));
        for (const from of this.ctx.stock) {
            const available =
                res === RESOURCE_ENERGY
                    ? Math.min(
                          amount(from, res),
                          Math.max(0, this.ctx.energy - this.ctx.policy.reserveEnergy)
                      )
                    : amount(from, res);
            const qty = Math.min(left, available);
            if (qty > 0) {
                this.ctx.freight.order(from, to, res, qty);
                left -= qty;
            }
        }
    }
    empty(from, res) {
        const dest = this.ctx.stock.find((s) => free(s, res) > 0 && s.id !== from.id);
        this.ctx.freight.order(from, dest, res, amount(from, res));
    }
    prepareLab(lab, res, n) {
        if (lab.mineralType && lab.mineralType !== res) {
            this.empty(lab, lab.mineralType);
            return false;
        }
        this.load(lab, res, Math.min(3000, n));
        return true;
    }
    boost() {
        for (const creep of this.ctx.members) {
            const order = this.boosts[creep.name];
            if (!order) continue;
            const { res } = order;
            const parts = creep.body.filter((p) => !p.boost && p.hits > 0 && BOOSTS[p.type]?.[res]).length;
            if (!parts) {
                delete this.boosts[creep.name];
                continue;
            }
            this.protect(res, parts * 30);
            const available = this.labs.filter((l) => !this.used.has(l));
            const lab =
                available.find((l) => l.mineralType === res) ||
                available.find((l) => !l.mineralType) ||
                available[0];
            if (!lab || creep.room.name !== this.ctx.room.name || creep.spawning) continue;
            this.used.add(lab);
            this.load(lab, RESOURCE_ENERGY, parts * 20);
            if (!this.prepareLab(lab, res, parts * 30) || amount(lab, res) < 30 || amount(lab) < 20) continue;
            this.waiting.add(creep.name);
            if (creep.pos.getRangeTo(lab) > 1) creep.moveTo(lab, { range: 1, reusePath: 5 });
            else
                this.report.boost = lab.boostCreep(
                    creep,
                    Math.min(parts, Math.floor(amount(lab, res) / 30), Math.floor(amount(lab) / 20))
                );
        }
    }
    reaction() {
        const { reaction, stockTarget } = this.ctx.policy;
        const inputs = reagents(reaction);
        if (inputs.length < 2) return;
        const remaining = Math.max(0, stockTarget - this.total(reaction));
        const labs = this.labs.filter((l) => !this.used.has(l));
        for (const l of labs) if (l.mineralType === reaction) this.empty(l, reaction);
        if (!remaining || labs.length < 3) return;
        for (const res of inputs) this.protect(res, remaining);
        let best,
            score = -Infinity;
        for (const a of labs)
            for (const b of labs) {
                if (a === b) continue;
                const outputs = labs.filter(
                    (o) => o !== a && o !== b && o.pos.getRangeTo(a) <= 2 && o.pos.getRangeTo(b) <= 2
                );
                const rank =
                    outputs.length * 10 +
                    [a, b].reduce(
                        (v, l, i) => v + (l.mineralType === inputs[i] ? 2 : l.mineralType ? 0 : 1),
                        0
                    );
                if (outputs.length && rank > score) {
                    score = rank;
                    best = { a, b, outputs };
                }
            }
        if (!best) {
            this.report.lab = 'layout_out_of_range';
            return;
        }
        const { a, b, outputs } = best;
        const readyA = this.prepareLab(a, inputs[0], Math.max(5, remaining));
        const readyB = this.prepareLab(b, inputs[1], Math.max(5, remaining));
        let batches = Math.min(
            Math.floor(amount(a, inputs[0]) / 5),
            Math.floor(amount(b, inputs[1]) / 5),
            Math.ceil(remaining / 5)
        );
        for (const lab of outputs) {
            if (lab.mineralType && lab.mineralType !== reaction) {
                this.empty(lab, lab.mineralType);
                continue;
            }
            if (readyA && readyB && !lab.cooldown && batches > 0 && free(lab, reaction) >= 5) {
                const code = lab.runReaction(a, b);
                this.report.lab = { reaction, code };
                if (code === OK) batches--;
            }
        }
    }
    factory() {
        const f = this.ctx.byType(STRUCTURE_FACTORY)[0];
        const { commodity, stockTarget } = this.ctx.policy;
        const recipe = COMMODITIES[commodity];
        if (!f || !recipe) return;
        if (
            recipe.level &&
            (f.level !== recipe.level ||
                !f.effects?.some((e) => e.effect === PWR_OPERATE_FACTORY && e.ticksRemaining > 0))
        ) {
            this.report.factory = 'requires_operated_factory';
            return;
        }
        for (const res of Object.keys(f.store)) if (!recipe.components[res]) this.empty(f, res);
        const batches = Math.ceil((stockTarget - this.total(commodity)) / recipe.amount);
        if (batches <= 0) return;
        let ready = true;
        for (const [res, n] of Object.entries(recipe.components)) {
            this.protect(res, n * batches);
            this.load(f, res, n);
            if (amount(f, res) < n) ready = false;
        }
        if (ready && !f.cooldown) this.report.factory = { commodity, code: f.produce(commodity) };
    }
    plan() {
        if (this.ctx.policy.industry && this.ctx.canInvest) {
            this.boost();
            this.reaction();
            this.factory();
        }
        const { room, policy, freight, canInvest, energy } = this.ctx;
        if (canInvest && room.storage && room.terminal) {
            const fuel = Math.min(
                5000 - amount(room.terminal),
                energy - policy.reserveEnergy,
                amount(room.storage)
            );
            freight.order(room.storage, room.terminal, RESOURCE_ENERGY, fuel);
            if (policy.trade)
                for (const res of Object.keys(room.storage.store)) {
                    if (res === RESOURCE_ENERGY) continue;
                    const target = [policy.commodity, policy.reaction].includes(res) ? policy.stockTarget : 0;
                    const surplus =
                        amount(room.storage, res) - policy.saleReserve - (this.protected[res] || 0) - target;
                    freight.order(
                        room.storage,
                        room.terminal,
                        res,
                        Math.min(surplus, 5000 - amount(room.terminal, res))
                    );
                }
        }
        return this;
    }
}

export function affordable(max, energy, res, from, to) {
    let lo = 0,
        hi = Math.floor(max);
    while (lo < hi) {
        const mid = Math.ceil((lo + hi) / 2);
        if (Game.market.calcTransactionCost(mid, from, to) + (res === RESOURCE_ENERGY ? mid : 0) <= energy)
            lo = mid;
        else hi = mid - 1;
    }
    return lo;
}

export class Production {
    constructor(state, contexts) {
        this.contexts = contexts;
        this.boosts = state.boosts;
        this.incoming = new Map();
        this.received = new Map();
        this.plans = new Map();
        this.sold = new Map();
        for (const name of Object.keys(this.boosts)) if (!Game.creeps[name]) delete this.boosts[name];
    }
    plan(ctx) {
        const industry = new Industry(ctx, this.boosts).plan();
        this.plans.set(ctx, industry);
        return industry.waiting;
    }
    trade(ctx) {
        const industry = this.plans.get(ctx);
        if (
            industry &&
            ctx.stock.includes(ctx.room.terminal) &&
            ctx.canInvest &&
            !ctx.room.terminal.cooldown &&
            Game.time >= (ctx.memory.nextTrade || 0)
        ) {
            ctx.memory.nextTrade = Game.time + 20;
            this.terminal(ctx, industry);
        }
    }
    terminal(ctx, industry) {
        const t = ctx.room.terminal;
        const energy = this.shippingEnergy(ctx, industry);
        if (!energy) return;
        for (const other of this.contexts) {
            const dest = other.room.terminal;
            if (!dest || dest === t || !other.stock.includes(dest)) continue;
            const demand = this.plans.get(other)?.protected || {};
            const needs = { ...demand, energy: other.policy.reserveEnergy };
            for (const res of [
                RESOURCE_ENERGY,
                ...Object.keys(needs).filter((key) => key !== RESOURCE_ENERGY)
            ]) {
                const key = dest.id + res;
                const local = other.stock.reduce((sum, s) => sum + amount(s, res), 0);
                const gap = needs[res] - local - (this.received.get(key) || 0);
                if (gap <= 0) continue;
                const spare =
                    ctx.stock.reduce((sum, s) => sum + amount(s, res), 0) - (industry.protected[res] || 0);
                if (res !== RESOURCE_ENERGY && ctx.room.storage && spare > 0 && amount(t, res) < gap) {
                    ctx.freight.order(
                        ctx.room.storage,
                        t,
                        res,
                        Math.min(spare, gap - amount(t, res), amount(ctx.room.storage, res))
                    );
                }
                const n = affordable(
                    Math.min(
                        gap,
                        spare,
                        amount(t, res),
                        free(dest, res) - (this.incoming.get(dest.id) || 0),
                        5000
                    ),
                    energy,
                    res,
                    ctx.room.name,
                    other.room.name
                );
                if (n <= 0) continue;
                const code = t.send(res, n, other.room.name);
                ctx.summary.terminal = { action: 'support', res, target: other.room.name, n, code };
                if (code === OK) {
                    this.incoming.set(dest.id, (this.incoming.get(dest.id) || 0) + n);
                    this.received.set(key, (this.received.get(key) || 0) + n);
                }
                return;
            }
        }
        if (!ctx.policy.trade) return;
        let best;
        for (const res of Object.keys(t.store)) {
            const surplus = this.saleStock(ctx, industry, res).surplus;
            if (surplus <= 0) continue;
            const orders = Game.market.getAllOrders({ type: ORDER_BUY, resourceType: res }) || [];
            for (const order of orders) {
                if (!order.roomName || Game.market.orders[order.id]) continue;
                const n = affordable(
                    Math.min(surplus, available(order) - (this.sold.get(order.id) || 0), 5000),
                    res === RESOURCE_ENERGY ? Math.min(energy, surplus) : energy,
                    res,
                    ctx.room.name,
                    order.roomName
                );
                if (n <= 0) continue;
                const net =
                    order.price -
                    (ctx.policy.energyPrice *
                        Game.market.calcTransactionCost(n, ctx.room.name, order.roomName)) /
                        n;
                if (net > 0 && (!best || net * n > best.proceeds))
                    best = { id: order.id, res, n, proceeds: net * n };
            }
        }
        if (best) {
            const code = Game.market.deal(best.id, best.n, ctx.room.name);
            ctx.summary.terminal = { action: 'sell', ...best, code };
            if (code === OK) this.sold.set(best.id, (this.sold.get(best.id) || 0) + best.n);
        }
    }
    shippingEnergy(ctx, industry) {
        return Math.max(
            0,
            Math.min(
                amount(ctx.room.terminal),
                ctx.energy - ctx.policy.reserveEnergy - (industry.protected.energy || 0)
            )
        );
    }
    saleStock(ctx, industry, res) {
        const reserve =
            ctx.policy.saleReserve +
            (industry.protected[res] || 0) +
            (res === RESOURCE_ENERGY ? ctx.policy.reserveEnergy : 0) +
            ([ctx.policy.reaction, ctx.policy.commodity].includes(res) ? ctx.policy.stockTarget : 0);
        const stored = ctx.stock.reduce((n, s) => n + amount(s, res), 0);
        return {
            stored,
            reserve,
            surplus: Math.max(0, Math.min(amount(ctx.room.terminal, res), stored - reserve))
        };
    }
}

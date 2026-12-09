import { amount, free } from './logistics.js';
import { Procurement } from './procurement.js';
import { energyBudget, settleCash } from './revenue.js';
import { affordable } from './terminal-market.js';
import { available } from './account-market.js';

export { affordable } from './terminal-market.js';

let reactionTable, recipes;
export function reagents(product) {
    if (reactionTable !== REACTIONS) {
        reactionTable = REACTIONS;
        recipes = new Map();
        for (const [a, row] of Object.entries(REACTIONS))
            for (const [b, result] of Object.entries(row))
                if (!recipes.has(result)) recipes.set(result, [a, b]);
    }
    return recipes.get(product) || [];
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
        this.inputs = {};
        this.report = ctx.summary.industry = {};
    }
    total(res) {
        return this.ctx.industrialStock(res);
    }
    protect(res, n) {
        this.protected[res] = (this.protected[res] || 0) + n;
    }
    fieldStock(res) {
        return this.ctx.bins.reduce((n, b) => n + amount(b, res), 0);
    }
    requestInput(res, quantity) {
        if (res !== RESOURCE_ENERGY) this.inputs[res] = (this.inputs[res] || 0) + quantity;
    }
    load(to, res, target, includeBins = false) {
        let left = Math.min(free(to, res), target - amount(to, res));
        for (const from of includeBins ? [...this.ctx.stock, ...this.ctx.bins] : this.ctx.stock) {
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
    prepareLab(lab, res, n, reorderAt = n, includeBins = false) {
        if (lab.mineralType && lab.mineralType !== res) {
            this.empty(lab, lab.mineralType);
            return false;
        }
        if (amount(lab, res) < reorderAt) this.load(lab, res, Math.min(3000, n), includeBins);
        return true;
    }
    labBatch(goal, target, lot) {
        const memory = this.ctx.memory;
        const pending = memory.labBatch;
        const stores = [
            ...this.ctx.stock,
            ...this.labs.filter((l) => !this.used.has(l)),
            ...this.ctx.residents('hauler').filter((c) => c.room.name === this.ctx.room.name)
        ];
        const available = (res) => stores.reduce((n, s) => n + amount(s, res), 0);
        const remaining = target - this.total(goal);
        if (remaining <= 0) {
            delete memory.labBatch;
            return { product: goal, target };
        }
        const finalInputs = reagents(goal);
        const ready = finalInputs.length === 2 ? Math.min(...finalInputs.map(available)) : 0;
        // Finish a usable lot before staging more intermediates. Keep the selection during delivery.
        if (
            ready >= Math.min(lot, Math.ceil(remaining / 5) * 5) ||
            (pending?.product === goal && pending.goalTarget === target && ready >= 5)
        ) {
            memory.labBatch = { goal, goalTarget: target, product: goal, target };
            return memory.labBatch;
        }
        if (
            pending?.goal === goal &&
            pending.goalTarget === target &&
            this.total(pending.product) < pending.target &&
            reagents(pending.product).every((r) => available(r) >= 5)
        )
            return pending;
        delete memory.labBatch;
        const find = (product, need) => {
            const inputs = reagents(product);
            if (!inputs.length) return null;
            if (inputs.every((r) => available(r) >= 5))
                return {
                    goal,
                    goalTarget: target,
                    product,
                    target:
                        product === goal
                            ? target
                            : this.total(product) + Math.min(lot, Math.ceil(need / 5) * 5)
                };
            for (const r of inputs) {
                if (available(r) >= 5) continue;
                const batch = find(r, Math.max(5, need - available(r)));
                if (batch) return batch;
            }
            return null;
        };
        const batch = find(goal, remaining);
        if (batch && batch.product !== goal) memory.labBatch = batch;
        return batch || { product: goal, target };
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
        const { reaction: goal, stockTarget } = this.ctx.policy;
        const lot = Math.max(
            50,
            ...this.ctx.residents('hauler').map((c) => c.getActiveBodyparts(CARRY) * 50)
        );
        const batch = this.labBatch(goal, stockTarget, lot);
        const reaction = batch.product;
        this.report.labProduct = reaction;
        const inputs = reagents(reaction);
        if (inputs.length < 2) return;
        const remaining = Math.max(0, batch.target - this.total(reaction));
        const labs = this.labs.filter((l) => !this.used.has(l));
        if (!remaining || labs.length < 3) {
            if (!remaining) for (const lab of labs) if (amount(lab, reaction)) this.empty(lab, reaction);
            this.report.labState = !remaining ? 'target_met' : 'needs_three_labs';
            return;
        }
        if (goal !== reaction)
            for (const r of reagents(goal)) this.protect(r, Math.max(0, stockTarget - this.total(goal)));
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
        // Serve the emptier input first. Bound the replenishment order to about two carrier loads.
        const refill = Math.max(5, Math.min(remaining, lot * 2));
        for (const res of inputs) this.requestInput(res, refill);
        const pair = [
            [a, inputs[0]],
            [b, inputs[1]]
        ].sort(([l, r], [k, s]) => amount(l, r) - amount(k, s));
        const ready = pair
            .map(([l, r]) => this.prepareLab(l, r, refill, Math.max(5, refill / 2), true))
            .every(Boolean);
        let batches = Math.min(
            Math.floor(amount(a, inputs[0]) / 5),
            Math.floor(amount(b, inputs[1]) / 5),
            Math.ceil(remaining / 5)
        );
        let ran = 0;
        const component = COMMODITIES[this.ctx.policy.commodity]?.components?.[reaction] || 0;
        const downstream =
            component > 0 && this.ctx.stock.reduce((n, s) => n + amount(s, reaction), 0) < component;
        for (const lab of outputs) {
            if (lab.mineralType && lab.mineralType !== reaction) {
                this.empty(lab, lab.mineralType);
                continue;
            }
            if (
                amount(lab, reaction) >= lot ||
                (amount(lab, reaction) > 0 && (free(lab, reaction) < 5 || downstream))
            )
                this.empty(lab, reaction);
            if (ready && !lab.cooldown && batches > 0 && free(lab, reaction) >= 5) {
                const code = lab.runReaction(a, b);
                this.report.lab = { reaction, code };
                if (code === OK) {
                    batches--;
                    ran++;
                }
            }
        }
        this.report.labState = ran
            ? 'reacting'
            : !ready
              ? 'cleaning_inputs'
              : inputs.some((r, i) => amount([a, b][i], r) < 5)
                ? 'waiting_inputs'
                : outputs.every((l) => l.cooldown)
                  ? 'cooldown'
                  : 'waiting_output';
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
        const batches = Math.ceil((stockTarget - this.total(commodity)) / recipe.amount);
        const lot = Math.max(
            recipe.amount,
            Math.min(
                250,
                Math.max(50, ...this.ctx.residents('hauler').map((c) => c.getActiveBodyparts(CARRY) * 50))
            )
        );
        for (const res of Object.keys(f.store))
            if (
                !recipe.components[res] &&
                (res !== commodity ||
                    batches <= 0 ||
                    amount(f, res) >= lot ||
                    free(f) < Object.values(recipe.components).reduce((a, b) => a + b, 0))
            )
                this.empty(f, res);
        if (batches <= 0) {
            this.report.factoryState = 'target_met';
            return;
        }
        let preload = Math.min(batches, 4);
        const components = Object.entries(recipe.components);
        while (
            preload > 1 &&
            components.reduce((sum, [r, n]) => sum + Math.max(0, n * preload - amount(f, r)), 0) > free(f)
        )
            preload--;
        let ready = true;
        for (const [res, n] of Object.entries(recipe.components)) {
            this.protect(res, n * batches);
            this.requestInput(res, n * preload);
            if (amount(f, res) < n * Math.max(1, Math.floor(preload / 2)))
                this.load(f, res, n * preload, res !== RESOURCE_ENERGY);
            if (amount(f, res) < n) ready = false;
        }
        this.report.factoryState = !ready ? 'waiting_inputs' : f.cooldown ? 'cooldown' : 'ready';
        if (ready && !f.cooldown) this.report.factory = { commodity, code: f.produce(commodity) };
    }
    plan() {
        if (
            this.ctx.policy.industry &&
            (this.ctx.canInvest ||
                (this.ctx.progress?.goal === 'produce' &&
                    this.ctx.energy >= this.ctx.policy.reserveEnergy &&
                    this.ctx.summary.health === 'stable'))
        ) {
            if (this.ctx.canInvest) this.boost();
            this.reaction();
            this.factory();
        }
        const { room, policy, freight, canInvest, energy } = this.ctx;
        this.energyExport = energyBudget(this.ctx, this.protected.energy || 0);
        this.ctx.summary.economy = { energyExport: this.energyExport, cash: this.ctx.memory.roomCash };
        if (!canInvest && this.energyExport.reason === 'ready') this.ctx.fieldExportTerminal = room.terminal;
        if (
            canInvest &&
            room.storage &&
            room.terminal &&
            this.ctx.stock.includes(room.storage) &&
            this.ctx.stock.includes(room.terminal)
        ) {
            const fuel = Math.min(
                5000 - amount(room.terminal),
                energy - policy.reserveEnergy,
                amount(room.storage),
                freight.space(room.terminal, RESOURCE_ENERGY)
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

export class Production {
    constructor(state, contexts) {
        this.contexts = contexts;
        if (!state.cashLedger || Game.time % 10 === 0) settleCash(state, contexts);
        this.procurement = new Procurement(state, contexts);
        this.priceRules = state.priceRules || {};
        this.boosts = state.boosts;
        this.incoming = new Map();
        this.received = new Map();
        this.plans = new Map();
        this.sold = new Map();
        this.bids = new Map();
        for (const name of Object.keys(this.boosts)) if (!Game.creeps[name]) delete this.boosts[name];
    }
    plan(ctx) {
        const industry = new Industry(ctx, this.boosts).plan();
        this.plans.set(ctx, industry);
        return industry.waiting;
    }
    trade(ctx) {
        const industry = this.plans.get(ctx);
        if (industry && this.procurement.run(ctx, industry, this.received, this.incoming)) {
            const receipt = ctx.summary.procurement.receipt;
            if (receipt?.tick === Game.time && receipt.status !== 'rejected') {
                const id = ctx.room.terminal.id;
                this.incoming.set(id, (this.incoming.get(id) || 0) + receipt.quantity);
                this.received.set(
                    id + receipt.resource,
                    (this.received.get(id + receipt.resource) || 0) + receipt.quantity
                );
            }
            return;
        }
        if (
            industry &&
            ctx.stock.includes(ctx.room.terminal) &&
            (ctx.canInvest || (industry.energyExport.reason === 'ready' && industry.energyExport.terminalEnergy > 0)) &&
            !ctx.room.terminal.cooldown &&
            Game.time >= (ctx.memory.nextTrade || 0)
        ) {
            ctx.memory.nextTrade = Game.time + 20;
            this.terminal(ctx, industry);
        }
    }
    buyOrders(resource) {
        if (!this.bids.has(resource))
            this.bids.set(resource, Game.market.getAllOrders({ type: ORDER_BUY, resourceType: resource }) || []);
        return this.bids.get(resource);
    }
    terminal(ctx, industry) {
        const t = ctx.room.terminal;
        const energy = this.shippingEnergy(ctx, industry);
        if (!energy) return;
        const recipients = (ctx.canInvest ? this.contexts : [])
            .filter(
                (other) => other !== ctx && other.room.terminal && other.stock.includes(other.room.terminal)
            )
            .map((other) => {
                const target = other.policy.reserveEnergy;
                const incoming = this.received.get(other.room.terminal.id + RESOURCE_ENERGY) || 0;
                const deficit = target ? Math.max(0, target - other.energy - incoming) / target : 0;
                return { other, deficit };
            });
        recipients.sort((a, b) => b.deficit - a.deficit);
        for (const { other } of recipients) {
            const dest = other.room.terminal;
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
        const energyFloor = Math.max(ctx.policy.energyPrice, this.priceRules[RESOURCE_ENERGY]?.manual || 0);
        let best, bestEnergy;
        for (const res of Object.keys(t.store)) {
            const exportingEnergy = res === RESOURCE_ENERGY;
            if (exportingEnergy ? industry.energyExport.reason !== 'ready' : !ctx.canInvest) continue;
            const surplus = this.saleStock(ctx, industry, res).surplus;
            if (surplus <= 0) continue;
            for (const order of this.buyOrders(res)) {
                if (!order.roomName || Game.market.orders[order.id]) continue;
                if (exportingEnergy && order.price < Math.max(energyFloor, bestEnergy?.effective || 0))
                    continue;
                const n = affordable(
                    Math.min(surplus, available(order) - (this.sold.get(order.id) || 0), 5000),
                    exportingEnergy ? Math.min(energy, industry.energyExport.available) : energy,
                    res,
                    ctx.room.name,
                    order.roomName
                );
                if (n <= 0) continue;
                const fee = Game.market.calcTransactionCost(n, ctx.room.name, order.roomName);
                const net = order.price - ctx.policy.energyPrice * fee / n;
                const effective = exportingEnergy ? order.price * n / (n + fee) : net;
                if (net <= 0 || (exportingEnergy && effective < energyFloor)) continue;
                const quote = { id: order.id, res, n, fee, proceeds: net * n, effective };
                if (exportingEnergy) {
                    if (!bestEnergy || effective > bestEnergy.effective ||
                        (effective === bestEnergy.effective && n > bestEnergy.n)) bestEnergy = quote;
                } else if (!best || quote.proceeds > best.proceeds) best = quote;
            }
        }
        if (bestEnergy && (!best || bestEnergy.proceeds > best.proceeds)) best = bestEnergy;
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
                ctx.energy - ctx.policy.reserveEnergy - (industry.protected.energy || 0) -
                    industry.energyExport.upgradeHold - industry.energyExport.constructionHold
            )
        );
    }
    saleStock(ctx, industry, res) {
        const reserve = res === RESOURCE_ENERGY ? industry.energyExport.floor :
            ctx.policy.saleReserve +
            (industry.protected[res] || 0) +
            ([ctx.policy.reaction, ctx.policy.commodity].includes(res) ? ctx.policy.stockTarget : 0);
        const stored = ctx.stock.reduce((n, s) => n + amount(s, res), 0);
        return {
            stored,
            reserve,
            surplus: Math.max(0, Math.min(amount(ctx.room.terminal, res), stored - reserve))
        };
    }
}

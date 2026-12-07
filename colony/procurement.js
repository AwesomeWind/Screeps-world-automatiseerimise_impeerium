import { amount, free } from './logistics.js';
import { available } from './account-market.js';
import { affordable } from './terminal-market.js';

const interval = 25;
const maxLot = 5000;

function offer(orders, ctx, need, credits, energy, ceiling, reserved) {
    const to = ctx.room.name;
    let best;
    for (const order of orders) {
        if (
            !order.roomName ||
            order.type !== ORDER_SELL ||
            order.resourceType !== need.resource ||
            Game.market.orders?.[order.id] ||
            !Number.isFinite(order.price) ||
            order.price <= 0
        )
            continue;
        const limit = Math.min(
            need.gap,
            Math.min(maxLot, ctx.policy.purchaseLot ?? maxLot),
            need.space,
            available(order) - (reserved.get(order.id) || 0),
            Math.floor((credits + 1e-9) / order.price)
        );
        if (!(limit > 0)) continue;
        const cost = (n) => Game.market.calcTransactionCost(n, order.roomName, to);
        const quantity = affordable(limit, energy, null, order.roomName, to);
        if (!quantity) continue;
        const fee = cost(quantity);
        const unitCost = order.price + (fee * ctx.policy.energyPrice) / quantity;
        if (!(unitCost <= ceiling + 1e-9)) continue;
        if (!best || unitCost < best.unitCost || (unitCost === best.unitCost && quantity > best.quantity)) {
            best = {
                resource: need.resource,
                order: order.id,
                from: order.roomName,
                quantity,
                price: order.price,
                credits: quantity * order.price,
                fee,
                unitCost
            };
        }
    }
    return best;
}

function settle(state, room) {
    const r = state.receipt;
    if (!r || !['submitted', 'unconfirmed'].includes(r.status) || Game.time <= r.tick) return;
    const entry = (Game.market.incomingTransactions || []).find(
        (t) =>
            t.time >= r.tick &&
            t.time <= r.tick + 1 &&
            t.transactionId &&
            t.to === room &&
            t.from === r.from &&
            t.resourceType === r.resource &&
            t.order?.id === r.order &&
            Number.isSafeInteger(t.amount) &&
            t.amount > 0 &&
            t.amount <= r.quantity &&
            Math.abs(t.order.price - r.price) < 1e-9
    );
    if (entry) {
        r.status = 'confirmed';
        r.transaction = entry.transactionId;
        r.settled = entry.time;
        r.filled = entry.amount;
        r.paid = Math.round(entry.amount * r.price * 1000) / 1000;
        state.spent = Math.round((state.spent + r.paid) * 1000) / 1000;
    } else if (Game.time - r.tick >= interval) {
        r.status = 'unconfirmed';
    }
}

export class Procurement {
    constructor(state, contexts) {
        this.rules = state.priceRules || {};
        this.placed = new Map();
        this.books = new Map();
        this.committed = contexts.reduce((n, ctx) => {
            const state = ctx.memory.procurement;
            if (!state) return n;
            settle(state, ctx.room.name);
            const r = state.receipt;
            return n + (r && ['submitted', 'unconfirmed'].includes(r.status) ? r.credits : 0);
        }, 0);
    }

    orders(resource) {
        if (!this.books.has(resource))
            this.books.set(
                resource,
                Game.market.getAllOrders({ type: ORDER_SELL, resourceType: resource }) || []
            );
        return this.books.get(resource);
    }

    run(ctx, industry, received, incoming) {
        const mode = ctx.policy.purchaseMode;
        const terminal = ctx.room.terminal;
        const state = (ctx.memory.procurement ||= { spent: 0 });
        const needs = Object.entries(industry.inputs)
            .map(([resource, target]) => ({
                resource,
                target,
                maxUnitPrice: this.rules[resource]?.maxBuy ?? null,
                gap: Math.max(
                    0,
                    Math.ceil(
                        target -
                            industry.total(resource) -
                            industry.fieldStock(resource) -
                            (received.get(terminal?.id + resource) || 0)
                    )
                ),
                space: terminal ? free(terminal, resource) - (incoming.get(terminal.id) || 0) : 0
            }))
            .filter((n) => n.gap > 0)
            .sort((a, b) => b.gap - a.gap);
        const view = (ctx.summary.procurement = { mode, needs, spent: state.spent, receipt: state.receipt });
        if (mode === 'disabled' || !needs.length) {
            view.reason = mode === 'disabled' ? 'disabled' : 'no_shortage';
            return false;
        }
        if (!terminal || !ctx.stock.includes(terminal)) {
            view.reason = 'no_terminal';
            return false;
        }
        if (needs.every((n) => n.space <= 0)) {
            view.reason = 'terminal_full';
            return false;
        }
        if (state.receipt && ['submitted', 'unconfirmed'].includes(state.receipt.status)) {
            view.reason = state.receipt.status;
            return false;
        }
        const limitReached =
            ctx.policy.purchaseDealLimit > 0 && (state.submissions || 0) >= ctx.policy.purchaseDealLimit;
        if (mode === 'buy' && limitReached) {
            view.reason = 'deal_limit';
            return false;
        }
        const budget = Math.max(0, ctx.policy.purchaseBudget - state.spent);
        const cash = Math.max(
            0,
            (Game.market.credits || 0) - this.committed - ctx.policy.purchaseCreditReserve
        );
        view.budgetRemaining = budget;
        const surplus = Math.max(0, ctx.energy - ctx.policy.reserveEnergy - (industry.protected.energy || 0));
        const fuel = Math.min(amount(terminal), surplus);
        if (Game.time < (state.nextQuote || 0)) {
            Object.assign(view, state.quote);
            return this.fuel(ctx, industry, needs, view, fuel, budget, cash);
        }
        state.nextQuote = Game.time + interval;
        const result = { evaluatedAt: Game.time, reason: 'no_sell_order' };
        try {
            for (const need of needs) {
                const orders = this.orders(need.resource);
                const indicative = offer(orders, ctx, need, Infinity, Infinity, Infinity, this.placed);
                if (!indicative) continue;
                result.indicative ||= indicative;
                const limit = need.maxUnitPrice;
                if (!(limit > 0)) {
                    result.reason = 'price_limit_required';
                    continue;
                }
                if (!budget || !cash) {
                    result.reason = budget ? 'credits_reserved' : 'budget_exhausted';
                    continue;
                }
                const quote = offer(orders, ctx, need, Math.min(budget, cash), surplus, limit, this.placed);
                if (!quote) {
                    result.reason = offer(
                        orders,
                        ctx,
                        need,
                        Math.min(budget, cash),
                        surplus,
                        Infinity,
                        this.placed
                    )
                        ? 'price_ceiling'
                        : 'funds_or_capacity';
                    continue;
                }
                const immediate = offer(orders, ctx, need, Math.min(budget, cash), fuel, limit, this.placed);
                result.plan = immediate || quote;
                result.reason = !immediate
                    ? 'needs_terminal_energy'
                    : mode === 'observe'
                      ? 'observe'
                      : 'ready';
                break;
            }
        } catch {
            result.reason = 'order_book_unavailable';
        }
        Object.assign(view, (state.quote = result));
        if (mode !== 'buy' || !this.ready(ctx, industry)) return false;
        if (this.fuel(ctx, industry, needs, view, fuel, budget, cash)) return true;
        if (view.reason !== 'ready' || terminal.cooldown) return false;
        const p = view.plan;
        const receipt = (state.receipt = { ...p, status: 'submitted', tick: Game.time });
        view.receipt = receipt;
        state.submissions = (state.submissions || 0) + 1;
        try {
            receipt.code = Game.market.deal(p.order, p.quantity, ctx.room.name);
            if (receipt.code !== OK) {
                receipt.status = 'rejected';
                view.reason = 'rejected';
                return false;
            }
        } catch {
            receipt.status = 'unconfirmed';
        }
        this.committed += p.credits;
        this.placed.set(p.order, (this.placed.get(p.order) || 0) + p.quantity);
        view.reason = receipt.status;
        return true;
    }

    ready(ctx, industry) {
        return (
            ctx.controllerAccess &&
            ctx.room.controller?.my &&
            ctx.summary.health === 'stable' &&
            !ctx.construction.alert &&
            ctx.energy >= ctx.policy.reserveEnergy + (industry.protected.energy || 0)
        );
    }

    fuel(ctx, industry, needs, view, fuel, budget, cash) {
        const p = view.plan;
        const { room } = ctx;
        if (
            view.mode !== 'buy' ||
            !p ||
            p.fee <= fuel ||
            !needs.some((n) => n.resource === p.resource && n.gap > 0) ||
            p.credits > Math.min(budget, cash) + 1e-9 ||
            !(this.rules[p.resource]?.maxBuy >= p.unitCost) ||
            !this.ready(ctx, industry) ||
            !ctx.stock.includes(room.storage)
        )
            return false;
        const n = Math.min(
            p.fee - fuel,
            free(room.terminal, RESOURCE_ENERGY),
            ctx.energy - ctx.policy.reserveEnergy - fuel - (industry.protected.energy || 0),
            amount(room.storage)
        );
        if (n > 0) ctx.freight.order(room.storage, room.terminal, RESOURCE_ENERGY, n);
        return n > 0;
    }
}

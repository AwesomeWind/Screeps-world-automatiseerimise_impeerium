import { accountItems } from './account-policy.js';
import { available, quoteSide, ACCOUNT_QUOTE_INTERVAL } from './account-market.js';
import { reagents } from './industry.js';
import { affordable } from './terminal-market.js';
import { amount } from './logistics.js';

const raw = new Set([
    'energy',
    'H',
    'O',
    'U',
    'L',
    'K',
    'Z',
    'X',
    'metal',
    'biomass',
    'silicon',
    'mist',
    'power',
    'ops'
]);
const categories = new Set(['raw', 'manufactured', 'account', 'other']);
const DAY = 86400000;
const historyCache = new Map();

function describe(resource) {
    if (accountItems.includes(resource)) return { category: 'account' };
    if (raw.has(resource)) return { category: 'raw' };
    const inputs = reagents(resource);
    if (inputs.length)
        return {
            category: 'manufactured',
            recipe: { output: 1, inputs: Object.fromEntries(inputs.map((r) => [r, 1])) }
        };
    const recipe = Object.prototype.hasOwnProperty.call(COMMODITIES, resource) && COMMODITIES[resource];
    if (recipe)
        return { category: 'manufactured', recipe: { output: recipe.amount, inputs: recipe.components } };
    return { category: 'other' };
}
function requireResource(resource) {
    const descriptor = typeof resource === 'string' && describe(resource);
    if (
        typeof resource !== 'string' ||
        !resource ||
        resource in Object.prototype ||
        (descriptor.category === 'other' &&
            !(typeof RESOURCES_ALL !== 'undefined' && RESOURCES_ALL.includes(resource)))
    )
        throw Error('Unknown market resource');
    return descriptor;
}
const median = (values) => {
    const sorted = values.slice().sort((a, b) => a - b),
        mid = Math.floor(sorted.length / 2);
    return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
};
function historyFor(resource) {
    // Date.now() is the wall clock in the game; tick length varies by shard.
    const today = new Date(Date.now()).toISOString().slice(0, 10);
    const shard = Game.shard?.name || 'local',
        key = shard + '/' + resource;
    const cached = historyCache.get(key);
    if (cached && cached.date === today && Game.time >= cached.tick && Game.time - cached.tick < 250)
        return {
            ...cached,
            today: cached.today && { ...cached.today },
            ambiguousDates: cached.ambiguousDates?.slice()
        };
    const result = {
        date: today,
        tick: Game.time,
        scope: 'Game.market.getHistory@' + shard,
        days: 0,
        transactions: 0,
        volume: 0,
        median: null,
        today: null,
        reason: null
    };
    try {
        const rows = Game.market.getHistory(resource);
        if (!Array.isArray(rows)) throw Error('No history');
        const minDate = new Date(Date.parse(today) - 14 * DAY).toISOString().slice(0, 10);
        const days = new Map(),
            duplicates = new Set();
        for (const row of rows) {
            if (
                row.resourceType !== resource ||
                !/^\d{4}-\d{2}-\d{2}$/.test(row.date) ||
                row.date < minDate ||
                row.date > today
            )
                continue;
            if (days.has(row.date)) duplicates.add(row.date);
            days.set(row.date, row);
        }
        if (duplicates.size) {
            result.reason = 'ambiguous_dates';
            result.ambiguousDates = [...duplicates].sort();
        } else {
            const valid = (r) =>
                Number.isFinite(r.avgPrice) &&
                r.avgPrice > 0 &&
                Number.isSafeInteger(r.transactions) &&
                r.transactions > 0 &&
                Number.isFinite(r.volume) &&
                r.volume > 0;
            const daily = Array.from(days.values())
                .filter(
                    (r) =>
                        r.date < today &&
                        valid(r) &&
                        Number.isFinite(r.stddevPrice) &&
                        r.stddevPrice >= 0 &&
                        r.stddevPrice <= r.avgPrice * 0.5
                )
                .sort((a, b) => b.date.localeCompare(a.date))
                .slice(0, 7);
            const now = days.get(today);
            if (now && valid(now))
                result.today = {
                    date: today,
                    avgPrice: now.avgPrice,
                    volume: now.volume,
                    transactions: now.transactions,
                    stddevPrice: now.stddevPrice
                };
            result.days = daily.length;
            result.from = daily[daily.length - 1]?.date ?? null;
            result.to = daily[0]?.date ?? null;
            result.transactions = daily.reduce((n, r) => n + r.transactions, 0);
            result.volume = daily.reduce((n, r) => n + r.volume, 0);
            if (daily.length < 3 || result.transactions < 20) result.reason = 'thin_history';
            else if (Date.parse(today) - Date.parse(daily[0].date) > 3 * DAY) result.reason = 'stale_history';
            else result.median = median(daily.map((r) => r.avgPrice));
            if (result.today)
                result.todayWarning =
                    now.transactions < 3 ||
                    now.stddevPrice > now.avgPrice * 0.5 ||
                    (result.median !== null && Math.abs(now.avgPrice / result.median - 1) >= 0.3);
        }
    } catch {
        result.reason = 'history_unavailable';
    }
    historyCache.set(key, {
        ...result,
        today: result.today && { ...result.today },
        ambiguousDates: result.ambiguousDates?.slice()
    });
    return result;
}

function roomBook(resource, lot, ctx, fuel) {
    let orders;
    try {
        orders = Game.market.getAllOrders({ type: ORDER_BUY, resourceType: resource });
    } catch {
        return null;
    }
    if (!Array.isArray(orders)) return null;
    const home = ctx.room.name;
    const bids = orders.filter(
        (o) =>
            o.type === ORDER_BUY &&
            o.resourceType === resource &&
            o.roomName &&
            !Game.market.orders?.[o.id] &&
            Number.isFinite(o.price) &&
            o.price > 0 &&
            available(o) > 0
    );
    const fee = (n, o) => Game.market.calcTransactionCost(n, home, o.roomName);
    const netUnit = (o) => {
        const n = Math.min(lot, available(o));
        return o.price - (ctx.policy.energyPrice * fee(n, o)) / n;
    };
    const ranked = bids
        .map((order) => ({ order, netUnit: netUnit(order) }))
        .sort((a, b) => b.netUnit - a.netUnit);
    const quote = { quantity: 0, gross: 0, fee: 0, net: 0, ordersUsed: 0 };
    for (const { order } of ranked) {
        const n = affordable(
            Math.min(lot - quote.quantity, available(order)),
            fuel,
            resource,
            home,
            order.roomName
        );
        if (n <= 0) continue;
        const cost = fee(n, order),
            gross = order.price * n,
            net = gross - cost * ctx.policy.energyPrice;
        if (net <= 0) continue;
        quote.quantity += n;
        quote.gross += gross;
        quote.fee += cost;
        quote.net += net;
        quote.ordersUsed++;
        fuel -= cost + (resource === RESOURCE_ENERGY ? n : 0);
        if (quote.quantity === lot) break;
    }
    return quote;
}

export class MarketPricing {
    constructor(state, production, contexts, account) {
        Object.assign(this, { state, production, contexts, account });
    }
    configure(scope, patch) {
        if (!categories.has(scope)) requireResource(scope);
        const rules = (this.state.priceRules ||= {});
        if (patch === null) {
            delete rules[scope];
            return null;
        }
        if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw Error('Expected a price rule');
        const next = { ...rules[scope] };
        for (const [key, value] of Object.entries(patch)) {
            if (!Number.isFinite(value) || value < 0 || value > Number.MAX_SAFE_INTEGER)
                throw Error('Invalid price rule value');
            if (key === 'discount' && value > 0 && value <= 1) next.discount = value;
            else if (key === 'manual' && !categories.has(scope) && !accountItems.includes(scope))
                next.manual = value;
            else if (key === 'maxBuy' && !categories.has(scope) && !accountItems.includes(scope))
                next.maxBuy = value;
            else throw Error('Use discount for categories; account item rules use configureAccount');
        }
        rules[scope] = next;
        return { ...next };
    }
    evaluate(resource, { room, lot } = {}, accountView) {
        const { category, recipe } = requireResource(resource),
            isAccount = category === 'account';
        const ctx = isAccount ? null : this.contexts.find((c) => c.room.name === room);
        if (!isAccount && !ctx) throw Error('Pricing room must be an owned room');
        const view = isAccount ? accountView || this.account.view() : null;
        const rule = view?.policy.rules[resource];
        const n = lot ?? rule?.lot ?? 100;
        if (!Number.isSafeInteger(n) || n <= 0) throw Error('Lot must be a positive integer');
        const settings = this.state.priceRules || {},
            item = settings[resource] || {};
        const discount = item.discount ?? settings[category]?.discount ?? 0.95;
        const manual = rule?.minSell ?? item.manual ?? 0;
        const report = {
            mode: 'shadow',
            resource,
            category,
            room: ctx?.room.name,
            lot: n,
            tick: Game.time,
            permission: isAccount ? view.policy.permissions.sell : ctx.policy.trade,
            manual,
            discount,
            history: null,
            floor: null,
            quote: null,
            verdict: 'observe',
            reason: null
        };
        const stop = (reason) => {
            report.reason = reason;
            return report;
        };
        if (isAccount && !this.account.manager) return stop('use_account_authority');
        const h = (report.history = historyFor(resource));
        const bases = [];
        const addFloor = (source, total) => {
            bases.push({ source, total });
            if (!report.floor || total > report.floor.total)
                report.floor = { source, total, unit: total / n, bases };
        };
        if (manual > 0) addFloor('manual', n * manual);
        if (h.median && category !== 'other') addFloor('history', n * h.median * discount);
        let stock,
            fuel,
            missingCost = false;
        if (isAccount) {
            stock = view.inventory ? Math.max(0, view.inventory[resource] - rule.stock) : null;
            let bid = null;
            const cached = view.quotes[resource]?.bid;
            if (n === rule.lot && view.quotes[resource] && (!cached || cached.lot === n)) {
                if (view.quotedAt !== null && Game.time - view.quotedAt < ACCOUNT_QUOTE_INTERVAL)
                    bid = view.quotes[resource]?.bid;
            } else {
                try {
                    bid = quoteSide(Game.market.getAllOrders({ resourceType: resource }), resource, 'buy', n);
                } catch {}
            }
            if (bid) report.quote = { quantity: bid.quantity, net: bid.credits, gross: bid.credits, fee: 0 };
        } else {
            if (!ctx.stock.includes(ctx.room.terminal)) return stop('terminal_unavailable');
            const industry = this.production.plans.get(ctx);
            if (!industry) return stop('reserve_not_assessed');
            report.stock = this.production.saleStock(ctx, industry, resource);
            stock = report.stock.surplus;
            fuel = this.production.shippingEnergy(ctx, industry);
            report.energyPrice = ctx.policy.energyPrice;
            report.quote = roomBook(
                resource,
                n,
                ctx,
                resource === RESOURCE_ENERGY ? Math.min(fuel, industry.energyExport.available) : fuel
            );
            if (recipe) {
                let feesLeft = fuel,
                    total = 0;
                report.ingredients = [];
                for (const [type, perBatch] of Object.entries(recipe.inputs)) {
                    const batches = Math.ceil(n / recipe.output),
                        required = batches * perBatch;
                    const q = roomBook(type, required, ctx, feesLeft);
                    const warehouse = ctx.stock.reduce((sum, s) => sum + amount(s, type), 0);
                    const recent = ctx.flow.state.lastWindow;
                    const external = type === RESOURCE_ENERGY && recent?.external
                        ? { from: recent.start, to: recent.end, routes: recent.external }
                        : undefined;
                    report.ingredients.push({ type, required, quote: q, warehouse, external });
                    if (!q || q.quantity !== required) {
                        missingCost = true;
                        break;
                    }
                    feesLeft -= q.fee + (type === RESOURCE_ENERGY ? required : 0);
                    total += (q.net * n) / (batches * recipe.output);
                }
                report.costStatus = missingCost ? 'unknown' : 'direct_inputs_valued';
                if (!missingCost) {
                    addFloor('ingredients', total);
                    if (report.quote?.quantity === n) report.directMargin = report.quote.net - total;
                }
            }
        }
        report.available = stock;
        if (isAccount && !manual) return stop('account_manual_floor_required');
        if (missingCost && !manual) return stop('ingredient_value_unknown');
        if (!h.median && !manual) return stop(h.reason);
        if (!report.floor) return stop(h.reason || 'manual_floor_required');
        if (!report.quote || report.quote.quantity < n) return stop('insufficient_bid_depth');
        if (stock === null || stock < n) return stop('inventory_reserved');
        if (ctx) {
            const energy = this.production.plans.get(ctx).energyExport;
            const ready = resource === RESOURCE_ENERGY ? energy.reason === 'ready' : ctx.canInvest;
            if (!ready || ctx.room.terminal.cooldown) return stop(ready ? 'terminal_cooldown' : 'room_not_ready');
            if (resource === RESOURCE_ENERGY &&
                report.quote.gross / (report.quote.quantity + report.quote.fee) < Math.max(manual, ctx.policy.energyPrice))
                return stop('energy_value_below_floor');
        }
        report.verdict = report.quote.net >= report.floor.total ? 'sell' : 'wait';
        report.reason = report.verdict === 'sell' ? 'net_meets_floor' : 'net_below_floor';
        return report;
    }
}

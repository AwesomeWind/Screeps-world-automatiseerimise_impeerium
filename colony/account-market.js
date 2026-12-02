import { accountItems } from './account-policy.js';
export const ACCOUNT_QUOTE_INTERVAL = 50;

export function available(order) {
    return Math.floor(Math.min(order.amount, order.remainingAmount));
}
function eligible(order, resource, side) {
    return (
        order &&
        order.resourceType === resource &&
        order.type === side &&
        !Game.market.orders?.[order.id] &&
        Number.isFinite(order.price) &&
        order.price > 0 &&
        available(order) > 0
    );
}
export function qualifyingPixelBid(id, minBid) {
    if (minBid === 0) return true;
    const order = id && Game.market.getOrderById(id);
    return eligible(order, 'pixel', 'buy') && order.price >= minBid;
}
export function quoteSide(orders, resource, side, lot) {
    const selling = side === 'sell';
    const sorted = orders
        .filter((o) => eligible(o, resource, side))
        .sort((a, b) => (selling ? a.price - b.price : b.price - a.price));
    if (!sorted.length) return null;
    let quantity = 0,
        credits = 0;
    for (const o of sorted) {
        const n = Math.min(lot - quantity, available(o));
        quantity += n;
        credits += n * o.price;
        if (quantity === lot) break;
    }
    const best = sorted[0];
    return {
        id: best.id,
        price: best.price,
        available: available(best),
        lot,
        quantity,
        credits,
        average: credits / quantity
    };
}
export function readAccountQuotes(policy) {
    const quotes = {};
    for (const resource of accountItems) {
        const orders = Game.market.getAllOrders({ resourceType: resource });
        if (!Array.isArray(orders)) throw Error('Account order book unavailable');
        const { lot } = policy.rules[resource];
        quotes[resource] = {
            bid: quoteSide(orders, resource, 'buy', lot),
            ask: quoteSide(orders, resource, 'sell', lot)
        };
    }
    return quotes;
}
export function tradeDecision(resource, policy, inventory, credits, quote) {
    const rule = policy.rules[resource],
        balance = inventory[resource];
    if (balance === rule.stock) return { reason: 'stock_target_met' };
    if (balance > rule.stock) {
        if (!policy.permissions.sell) return { reason: 'sell_disabled' };
        if (!(rule.minSell > 0)) return { reason: 'sell_floor_unset' };
        if (!quote?.bid || quote.bid.price < rule.minSell) return { reason: 'no_qualifying_bid' };
        return {
            kind: 'sell',
            resource,
            order: quote.bid.id,
            quantity: Math.min(rule.lot, balance - rule.stock, quote.bid.available)
        };
    } else {
        if (!policy.permissions.buy) return { reason: 'buy_disabled' };
        if (!quote?.ask || quote.ask.price > rule.maxBuy) return { reason: 'no_qualifying_ask' };
        const quantity = Math.min(
            rule.lot,
            rule.stock - balance,
            quote.ask.available,
            Math.floor((credits - policy.creditFloor) / quote.ask.price)
        );
        if (quantity > 0) return { kind: 'buy', resource, order: quote.ask.id, quantity };
        return { reason: 'credit_floor' };
    }
}
// Quotes are indicative; revalidate the actual order, cash and inventory before placing an intent.
export function executableTrade(command, policy, inventory) {
    const { kind, resource } = command;
    const order = Game.market.getOrderById(command.order);
    if (!eligible(order, resource, kind === 'buy' ? 'sell' : 'buy') || !policy.permissions[kind]) return null;
    const candidate = tradeDecision(resource, policy, inventory, Game.market.credits, {
        [kind === 'buy' ? 'ask' : 'bid']: { id: order.id, price: order.price, available: available(order) }
    });
    if (!candidate || candidate.kind !== kind) return null;
    return {
        quantity: Math.min(candidate.quantity, command.quantity),
        price: order.price,
        remaining: order.remainingAmount
    };
}

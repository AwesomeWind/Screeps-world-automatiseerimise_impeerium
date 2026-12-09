import { amount } from './logistics.js';

const essential = new Set(['spawn', 'extension', 'tower', 'container', 'storage', 'terminal', 'link']);

function constructionBudget(ctx) {
    let energy = 0;
    for (const site of ctx.sites) {
        if (essential.has(site.structureType))
            energy += Math.max(0, site.progressTotal - site.progress);
    }
    return energy;
}

export function energyBudget(ctx, protectedEnergy) {
    const { room, policy, summary, memory } = ctx;
    const ctrl = room.controller;
    const rcl = ctrl.level;
    const terminal = room.terminal;
    const activeTerminal = ctx.stock.includes(terminal);
    let upgradeHold = 0;
    let constructionHold = 0;
    if (activeTerminal && rcl < 8) {
        if (ctx.controllerAccess) {
            const work = ctx.residents('worker').reduce(
                (n, c) => n + (c.room.name === room.name ? c.getActiveBodyparts(WORK) : 0),
                0
            );
            const remaining = ctrl.progressTotal > 0 ? Math.max(0, ctrl.progressTotal - ctrl.progress) : Infinity;
            // Budget one source cycle at the unboosted upgrade rate of the current crew.
            upgradeHold = Math.min(remaining, Math.max(1, work) * 300);
        }
        constructionHold = constructionBudget(ctx);
    }
    const target = [policy.reaction, policy.commodity].includes(RESOURCE_ENERGY) ? policy.stockTarget : 0;
    const base = policy.reserveEnergy + policy.saleReserve + protectedEnergy + target;
    const floor = base + upgradeHold + constructionHold;
    const available = Math.max(0, ctx.energy - floor);
    let reason = 'ready';
    if (!policy.trade) reason = 'trade_disabled';
    else if (!activeTerminal) reason = 'no_terminal';
    else if (summary.health !== 'stable' || ctx.construction.alert) reason = 'room_recovery';
    else if (ctrl.ticksToDowngrade <= (summary.controllerCare?.startAt ?? 3000)) reason = 'controller_risk';
    else if (room.energyAvailable < Math.min(300, room.energyCapacityAvailable)) reason = 'spawn_refill';
    else if (Game.time < (memory.drainUntil || 0)) reason = 'reserves_falling';
    else if (!ctx.canInvest && summary.reason !== 'haul_backlog') reason = summary.reason;
    else if (!available) reason = 'protected_reserve';
    return { reason, rcl, floor, base, upgradeHold, constructionHold, available, terminalEnergy: amount(terminal) };
}

const round = (n) => Math.round(n * 1000) / 1000;

export function settleCash(state, contexts) {
    const ledger = (state.cashLedger ||= { started: Game.time, seen: {} });
    const owned = new Map(contexts.map((ctx) => [ctx.room.name, ctx]));
    const outgoing = Game.market?.outgoingTransactions;
    const incoming = Game.market?.incomingTransactions;
    const visible = new Set();
    for (const [selling, transactions] of [[true, outgoing], [false, incoming]]) {
        for (const t of transactions || []) {
            if (t.transactionId) visible.add(t.transactionId);
            const room = owned.get(selling ? t.from : t.to);
            if (
                !room || !t.transactionId || t.transactionId in ledger.seen ||
                !Number.isSafeInteger(t.time) || t.time < ledger.started ||
                !Number.isFinite(t.order?.price) || t.order.price <= 0 ||
                !Number.isSafeInteger(t.amount) || t.amount <= 0 ||
                (t.sender && t.sender.username === t.recipient?.username)
            )
                continue;
            const cash = (room.memory.roomCash ||= {
                since: ledger.started, sales: 0, purchases: 0, net: 0, soldEnergy: 0, count: 0
            });
            const field = selling ? 'sales' : 'purchases';
            const credits = round(t.amount * t.order.price);
            cash[field] = round(cash[field] + credits);
            cash.net = round(cash.sales - cash.purchases);
            cash.count++;
            if (selling && t.resourceType === RESOURCE_ENERGY) cash.soldEnergy += t.amount;
            if (!cash.last || t.time >= cash.last.tick)
                cash.last = { tick: t.time, selling, resource: t.resourceType, quantity: t.amount, credits };
            ledger.seen[t.transactionId] = t.time;
        }
    }
    // A quiet side of the market can retain old receipts while the other side rolls forward.
    if (Array.isArray(outgoing) && Array.isArray(incoming))
        for (const id of Object.keys(ledger.seen)) if (!visible.has(id)) delete ledger.seen[id];
}

import {
    ACCOUNT_AUTHORITY,
    accountItems,
    copy,
    defaultAccountPolicy,
    updateAccountPolicy
} from './account-policy.js';
import {
    readAccountQuotes,
    tradeDecision,
    executableTrade,
    qualifyingPixelBid,
    ACCOUNT_QUOTE_INTERVAL
} from './account-market.js';
import { accountFrame, publishAccountFrame } from './shard-channel.js';

const REPORT_INTERVAL = 20,
    FRESH_MS = 180000,
    GRANT_MS = 90000,
    REVIEW_MS = 600000;
const isTrade = (kind) => kind === 'buy' || kind === 'sell';
const fresh = (report) => report && Date.now() - report.at >= 0 && Date.now() - report.at < FRESH_MS;
function inventory() {
    return Game.resources ? Object.fromEntries(accountItems.map((r) => [r, Game.resources[r] || 0])) : null;
}
function renewal(active, expiry, hours) {
    if (!active) return true;
    return Number.isFinite(expiry) && expiry - Date.now() <= hours * 3600000;
}
function useReason(kind, policy, report, items) {
    const cpu = kind === 'useCpuUnlock',
        resource = cpu ? 'cpuUnlock' : 'accessKey',
        rule = policy[resource];
    if (!policy.permissions[kind]) return 'permission_off';
    if (!rule.shard) return 'target_not_configured';
    if (!fresh(report) || report.shard !== rule.shard) return 'awaiting_target_report';
    if (!items[resource]) return 'no_inventory';
    if (cpu) {
        if (report.shard === 'shard3') return 'fixed_shard_quota';
        if (!report.canUnlock) return 'api_unavailable';
        if (!report.cpuDemand) return 'no_cpu_demand';
        return renewal(report.unlocked, report.unlockedTime, rule.renewBeforeHours)
            ? 'ready'
            : 'entitlement_active';
    }
    if (!report.canAccess || typeof report.access !== 'boolean') return 'api_unavailable';
    return renewal(report.access, report.accessTime, rule.renewBeforeHours) ? 'ready' : 'entitlement_active';
}
function roomCashSince(tick) {
    let net = 0;
    for (const [sign, rows] of [
        [1, Game.market.outgoingTransactions],
        [-1, Game.market.incomingTransactions]
    ]) {
        for (const t of rows || [])
            if (t.time >= tick && t.order && !accountItems.includes(t.resourceType))
                net += sign * t.amount * t.order.price;
    }
    return net;
}

export class AccountResources {
    constructor(colony, cpu, channel, contexts) {
        this.colony = colony;
        this.cpu = cpu;
        this.channel = channel;
        this.contexts = contexts;
        this.shard = Game.shard?.name || 'local';
        this.authority = Game.shard?.name ? ACCOUNT_AUTHORITY : 'local';
        this.manager = this.shard === this.authority;
        this.state = colony.accountResources ||= {
            policy: defaultAccountPolicy(),
            sequence: 0,
            quotes: {},
            shards: {}
        };
    }
    configure(patch) {
        if (!this.manager) throw Error('Configure account policy on ' + this.authority);
        const next = updateAccountPolicy(this.state.policy, patch);
        for (const resource of accountItems) {
            if (next.rules[resource].lot !== this.state.policy.rules[resource].lot)
                delete this.state.quotes[resource];
        }
        this.state.policy = next;
        this.state.nextQuote = 0;
        this.state.nextDecision = 0;
        this.state.dirty = true;
        return copy(this.state.policy);
    }
    resolve(id) {
        const s = this.state,
            c = s.pending;
        if (!this.manager || !c || c.id !== id || c.status !== 'needs_review' || s.policy.permissions[c.kind])
            throw Error('Disable the relevant permission and review this pending ID first');
        this.close('operator_closed', { evidence: 'manual_review' });
    }
    view() {
        const s = this.state;
        const data = this.manager ? s : this.leader?.dashboard || {};
        const policy = data.policy || defaultAccountPolicy();
        const credits = Game.market?.credits;
        const authorityFresh = this.manager || !!fresh(this.leader);
        return copy({
            authority: this.authority,
            authorityFresh,
            shard: this.shard,
            inventory: inventory(),
            credits,
            spendable:
                authorityFresh && Number.isFinite(credits)
                    ? Math.max(0, credits - policy.creditFloor - (data.pending?.reservedCredits || 0))
                    : null,
            policy,
            quotes: data.quotes || {},
            quotedAt: data.quotedAt ?? null,
            quoteError: data.quoteError || null,
            assessment: data.assessment || {},
            shards: { ...data.shards, [this.shard]: s.local },
            decision: this.manager
                ? s.decision
                : fresh(this.leader)
                  ? data.decision
                  : 'authority_unavailable',
            last: data.last || null,
            pending: data.pending || null,
            observedAt: data.at ?? s.local?.at ?? null
        });
    }
    localReport(policy) {
        const summary = this.colony.cpuHistory?.summary;
        const floor = this.contexts.reduce(
            (n, c) => Math.max(n, c.policy.cpuFloor),
            this.contexts.length ? 0 : 1500
        );
        const mature = summary?.samples >= 25 && summary.limit === Game.cpu.limit && !summary.missingTicks;
        const busy =
            this.contexts.some((c) => c.summary.health !== 'stable') ||
            Object.values(this.colony.operations).some(
                (o) => o.status === 'active' && ['colony', 'raid'].includes(o.kind)
            );
        return {
            at: Date.now(),
            tick: Game.time,
            shard: this.shard,
            limit: Game.cpu.limit,
            bucket: Game.cpu.bucket,
            mean: summary?.mean ?? null,
            samples: summary?.samples || 0,
            pixel: this.cpu.pixelForecast(policy.pixel, floor, busy),
            cpuDemand:
                this.shard !== 'shard3' &&
                mature &&
                this.contexts.length > 0 &&
                (summary.mean >= Game.cpu.limit * 0.85 || summary.mean > 20),
            canUnlock: typeof Game.cpu.unlock === 'function',
            unlocked: Game.cpu.unlocked === true,
            unlockedTime: Game.cpu.unlockedTime || null,
            canAccess: typeof Game.shard?.activateAccess === 'function',
            access: Game.shard?.access,
            accessTime: Game.shard?.accessTime || null
        };
    }
    select(policy, reports) {
        const u = reports[policy.cpuUnlock.shard];
        if (this.state.assessment.useCpuUnlock.reason === 'ready')
            return { kind: 'useCpuUnlock', resource: 'cpuUnlock', shard: u.shard, quantity: 1 };
        const k = reports[policy.accessKey.shard];
        if (this.state.assessment.useAccessKey.reason === 'ready')
            return { kind: 'useAccessKey', resource: 'accessKey', shard: k.shard, quantity: 1 };
        if (this.state.assessment.producePixel.reason === 'ready') {
            const candidate = Object.values(reports)
                .filter(
                    (s) =>
                        fresh(s) &&
                        s.pixel?.reason === 'ready' &&
                        (!policy.pixel.shard || policy.pixel.shard === s.shard)
                )
                .sort((a, b) => a.pixel.refillTicks - b.pixel.refillTicks)[0];
            if (candidate)
                return {
                    kind: 'producePixel',
                    resource: 'pixel',
                    shard: candidate.shard,
                    quantity: 1,
                    bid: this.state.quotes.pixel?.bid?.id
                };
        }
        for (const resource of accountItems) {
            const decision = this.state.assessment[resource];
            if (decision?.order)
                return {
                    ...decision,
                    shard: this.shard,
                    reservedCredits:
                        decision.kind === 'buy' ? decision.quantity * policy.rules[resource].maxBuy : 0
                };
        }
        return null;
    }
    execute(c, policy, report) {
        const s = this.state,
            items = inventory();
        if (!items || c.shard !== this.shard || Date.now() > c.expires) return;
        // A previously persisted ticket may spend only on one exact LOCAL tick. If
        // an accepted tick loses its Memory write, a later tick cannot submit again.
        if (c.id !== s.receipt?.id) {
            if (!Number.isSafeInteger(c.sequence) || c.sequence <= (s.acceptedSequence || 0)) return;
            s.acceptedSequence = c.sequence;
            s.receipt = {
                id: c.id,
                kind: c.kind,
                resource: c.resource,
                status: 'armed',
                executeTick: Game.time + 1,
                tick: Game.time
            };
            return;
        }
        if (s.receipt.status !== 'armed' || s.receipt.executeTick !== Game.time) return;
        const r = (s.receipt = {
            id: c.id,
            kind: c.kind,
            resource: c.resource,
            shard: this.shard,
            tick: Game.time,
            at: Date.now(),
            status: 'refused',
            before: items[c.resource],
            credits: Game.market.credits,
            bucket: Game.cpu.bucket,
            expiry: c.kind === 'useAccessKey' ? report.accessTime || 0 : report.unlockedTime || 0,
            quantity: c.quantity
        });
        if (!policy.permissions[c.kind]) return;
        let action;
        if (isTrade(c.kind)) {
            if (!this.manager) return;
            const t = executableTrade(c, policy, items);
            if (!t) return;
            Object.assign(r, t, { order: c.order });
            action = () => Game.market.deal(c.order, t.quantity);
        } else if (
            c.kind === 'producePixel' &&
            items.pixel < policy.pixel.maxStock &&
            qualifyingPixelBid(c.bid, policy.pixel.minBid) &&
            report.pixel.reason === 'ready' &&
            (!policy.pixel.shard || policy.pixel.shard === this.shard)
        ) {
            action = () => Game.cpu.generatePixel();
        } else if (c.kind === 'useCpuUnlock' && useReason(c.kind, policy, report, items) === 'ready') {
            action = () => Game.cpu.unlock();
        } else if (c.kind === 'useAccessKey' && useReason(c.kind, policy, report, items) === 'ready') {
            action = () => Game.shard.activateAccess();
        }
        if (!action) return;
        r.status = 'submitted';
        try {
            r.code = action();
            if (r.code !== OK) r.status = 'rejected';
        } catch {
            r.status = 'unknown';
        }
    }
    reconcile(report) {
        const r = this.state.receipt,
            items = inventory();
        if (!items || !r || !['submitted', 'unknown'].includes(r.status) || Game.time === r.tick) return;
        const delta = items[r.resource] - r.before;
        let evidence;
        if (isTrade(r.kind)) {
            const sign = r.kind === 'buy' ? 1 : -1,
                n = sign * delta;
            const o = Game.market.getOrderById(r.order);
            const cash = Game.market.credits - r.credits - roomCashSince(r.tick);
            const history =
                (r.kind === 'buy' ? Game.market.incomingTransactions : Game.market.outgoingTransactions) ||
                [];
            const receipts = history.filter(
                (t) =>
                    t.time >= r.tick &&
                    t.resourceType === r.resource &&
                    t.order?.id === r.order &&
                    t.order.price === r.price &&
                    t.transactionId
            );
            const matched = receipts.length > 0 && receipts.reduce((sum, t) => sum + t.amount, 0) === n;
            if (
                n > 0 &&
                n <= r.quantity &&
                (receipts.length ? matched : !o || r.remaining - o.remainingAmount >= n) &&
                Math.abs(cash + sign * n * r.price) < 0.001
            ) {
                r.quantity = n;
                evidence = matched ? 'transaction_inventory_credits' : 'inventory_credits_and_order';
                if (matched) r.transactions = receipts.map((t) => t.transactionId);
            }
        } else if (r.kind === 'producePixel' && delta === 1 && Game.cpu.bucket < r.bucket)
            evidence = 'pixel_and_bucket';
        else if (
            r.kind === 'useCpuUnlock' &&
            delta === -1 &&
            report.unlocked &&
            report.unlockedTime > r.expiry
        )
            evidence = 'unlock_and_expiry';
        else if (r.kind === 'useAccessKey' && delta === -1 && report.access && report.accessTime > r.expiry)
            evidence = 'access_and_expiry';
        if (evidence) Object.assign(r, { status: 'confirmed', evidence, settled: Game.time });
    }
    close(status, r) {
        const s = this.state;
        s.last = { ...s.pending, ...r, status };
        delete s.pending;
        s.decision = status;
        s.nextDecision = Game.time + 25;
        s.dirty = true;
    }
    dashboard() {
        const { policy, quotes, quotedAt, quoteError, assessment, shards, decision, last, pending, at } =
            this.state;
        return { policy, quotes, quotedAt, quoteError, assessment, shards, decision, last, pending, at };
    }
    run() {
        const s = this.state,
            now = Date.now();
        if (!this.manager) this.leader = accountFrame(this.channel, this.authority);
        const policy = this.manager ? s.policy : this.leader?.dashboard?.policy || defaultAccountPolicy();
        const report = this.localReport(policy);
        s.local = report;
        const prevReceipt = s.receipt?.status;
        this.reconcile(report);
        if (this.manager) {
            s.shards[this.shard] = report;
            const peers = new Set([
                ...Object.keys(Game.cpu.shardLimits || {}),
                policy.pixel.shard,
                policy.cpuUnlock.shard,
                policy.accessKey.shard,
                s.pending?.shard
            ]);
            for (const peer of peers)
                if (peer && peer !== this.shard) {
                    const frame = accountFrame(this.channel, peer);
                    if (frame?.report) s.shards[peer] = frame.report;
                    if (frame?.receipt?.id === s.pending?.id && frame?.receipt && peer === s.pending?.shard)
                        this.remoteReceipt = frame.receipt;
                }
            const floor = this.contexts.reduce((n, c) => Math.max(n, c.policy.cpuFloor), 0);
            if (Game.time >= (s.nextQuote || 0) && this.cpu.optional({ cpuFloor: floor })) {
                s.nextQuote = Game.time + ACCOUNT_QUOTE_INTERVAL;
                try {
                    s.quotes = readAccountQuotes(policy);
                    s.quotedAt = Game.time;
                    s.quoteError = null;
                } catch {
                    s.quoteError = 'order_book_unavailable';
                    s.quotedAt = null;
                }
            }
            if (s.pending) {
                const c = s.pending,
                    receipt = c.shard === this.shard ? s.receipt : this.remoteReceipt;
                if (receipt?.id === c.id && ['confirmed', 'refused', 'rejected'].includes(receipt.status))
                    this.close(receipt.status, receipt);
                else if (now - c.at >= REVIEW_MS) {
                    c.status = 'needs_review';
                    s.decision = 'needs_review';
                } else if (receipt?.id === c.id) {
                    c.execution = receipt.status;
                    s.decision = receipt.status === 'armed' ? 'armed' : 'awaiting_settlement';
                }
            }
            if (!s.pending && Game.time >= (s.nextDecision || 0)) {
                const enabled = Object.values(policy.permissions).some(Boolean);
                const items = inventory();
                const freshQuote = s.quotedAt != null && Game.time - s.quotedAt < ACCOUNT_QUOTE_INTERVAL;
                const bid = freshQuote ? s.quotes.pixel?.bid : null;
                let pixelReason = 'ready';
                if (!policy.permissions.producePixel) pixelReason = 'permission_off';
                else if (!items) pixelReason = 'inventory_unavailable';
                else if (items.pixel >= policy.pixel.maxStock) pixelReason = 'stock_ceiling';
                else if (policy.pixel.minBid > 0 && !(bid?.price >= policy.pixel.minBid))
                    pixelReason = 'bid_below_production_floor';
                else if (
                    !Object.values(s.shards).some(
                        (r) =>
                            fresh(r) &&
                            r.pixel.reason === 'ready' &&
                            (!policy.pixel.shard || policy.pixel.shard === r.shard)
                    )
                )
                    pixelReason = 'no_eligible_shard';
                s.assessment = Object.fromEntries(
                    accountItems.map((resource) => [
                        resource,
                        !items
                            ? { reason: 'inventory_unavailable' }
                            : !freshQuote
                              ? { reason: 'quote_unavailable_or_stale' }
                              : tradeDecision(
                                    resource,
                                    policy,
                                    items,
                                    Game.market.credits,
                                    s.quotes[resource]
                                )
                    ])
                );
                s.assessment.producePixel = { reason: pixelReason, bidPerPixel: bid?.price ?? null };
                for (const [kind, resource] of [
                    ['useCpuUnlock', 'cpuUnlock'],
                    ['useAccessKey', 'accessKey']
                ]) {
                    s.assessment[kind] = {
                        reason: items
                            ? useReason(kind, policy, s.shards[policy[resource].shard], items)
                            : 'inventory_unavailable'
                    };
                }
                const c = items && enabled ? this.select(policy, s.shards) : null;
                s.decision = !enabled
                    ? 'observe_only'
                    : !items
                      ? 'inventory_unavailable'
                      : c
                        ? 'authorized'
                        : 'conditions_not_met';
                if (c) {
                    const sequence = ++s.sequence;
                    s.pending = {
                        ...c,
                        sequence,
                        id: [this.shard, Game.time, sequence].join('/'),
                        at: now,
                        expires: now + GRANT_MS,
                        status: 'authorized'
                    };
                    s.dirty = true;
                } else s.nextDecision = Game.time + (enabled ? 5 : 10);
            }
        }
        const grant = this.manager ? s.pending : fresh(this.leader) ? this.leader.command : null;
        if (grant && grant.status === 'authorized' && grant.shard === this.shard)
            this.execute(grant, policy, report);
        if (
            this.channel &&
            (s.dirty ||
                !s.published ||
                Game.time - s.published >= REPORT_INTERVAL ||
                prevReceipt !== s.receipt?.status ||
                (s.receipt && s.receipt.tick === Game.time))
        ) {
            s.at = now;
            const frame = { at: now, report, receipt: s.receipt || null };
            if (this.manager)
                Object.assign(frame, { dashboard: this.dashboard(), command: s.pending || null });
            publishAccountFrame(this.channel, frame);
            s.published = Game.time;
        }
        s.dirty = false;
    }
}

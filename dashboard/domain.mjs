import { Strategy } from '../colony/policy.js';
import { haulObservation, incidentObservation } from './room-events.mjs';

const hour = 3_600_000;
const day = 24 * hour;
const shanghai = 8 * hour;
const round = (n) => Math.round(n * 1000) / 1000;

export function productionComparison(direct, processed, { sourceCost, sourceLabTicks, tickMs }) {
    const quantity = direct?.sold;
    if (!Number.isSafeInteger(quantity) || quantity <= 0 || processed?.sold !== quantity ||
        ![sourceCost, sourceLabTicks, tickMs].every(Number.isFinite) || sourceCost < 0 || sourceLabTicks <= 0 || tickMs <= 0)
        return null;
    const calculate = ({ economics }) => {
        if (!economics || ![economics.sales, economics.newMaterials, economics.freight, economics.addedLabTicks]
            .every(n => Number.isFinite(n) && n >= 0)) return null;
        const netProfit = economics.sales - economics.newMaterials - economics.freight - sourceCost;
        const labHours = (sourceLabTicks + economics.addedLabTicks) * tickMs / hour;
        return { netProfit: round(netProfit), labHours: round(labHours), perLabHour: round(netProfit / labHours) };
    };
    const plain = calculate(direct);
    const chain = calculate(processed);
    return plain && chain ? { quantity, sourceCost, tickMs, direct: plain, processed: chain } : null;
}

const fields = Object.freeze([
    { key: 'reserveEnergy', label: '能源储备线', unit: '能量', description: '稳定运营、升级与工业优先保留的房间能源。' },
    { key: 'remoteLimit', label: '外矿上限', unit: '线路', description: '每个有余力的母房最多分配多少条外矿线路。' },
    { key: 'colonyLimit', label: '殖民上限', unit: '房间', description: '每个母房可同时资助的新殖民房间数。' },
    { key: 'expansionSlots', label: '共享支援名额', unit: '名额', description: '帝国同时用于新房和跨分片殖民的支援名额。' },
    { key: 'cpuFloor', label: 'CPU Bucket 底线', unit: 'Bucket', description: '低于该储备时，Bot 为常规运行保留 CPU。' },
    { key: 'trade', label: '市场销售', unit: '', description: '是否允许市场模块按当前储备和价格策略成交。' }
]);

export function strategyView(raw, uniqueRooms) {
    const policy = new Strategy(structuredClone(raw));
    const empire = policy.policy();
    const rooms = uniqueRooms.map((room) => [room, policy.policy(room)]);
    return {
        active: empire.active,
        fields: fields.map((field) => ({
            ...field,
            value: empire.values[field.key],
            source: empire.sources[field.key],
            rooms: rooms.map(([room, local]) => ({
                room, value: local.values[field.key], source: local.sources[field.key]
            }))
        }))
    };
}

export function previewPolicy(raw, rooms, key, value) {
    const field = fields.find((item) => item.key === key);
    if (!field || (key === 'cpuFloor' && value > 10_000)) throw Error('请选择可编辑的策略参数。');
    const before = strategyView(raw, rooms).fields.find((item) => item.key === key);
    const next = structuredClone(raw);
    const policy = new Strategy(next);
    policy.set(key, value);
    const after = strategyView(next, rooms).fields.find((item) => item.key === key);
    return {
        key, label: field.label, unit: field.unit, before: before.value, after: after.value,
        source: before.source,
        rooms: after.rooms.map((room, i) => ({
            room: room.room, before: before.rooms[i].value, after: room.value, source: room.source
        }))
    };
}

export function normalizeLedgerEntry(entry) {
    const at = Date.parse(entry.date);
    if (!entry._id || !Number.isFinite(at) || !Number.isFinite(entry.change)) return null;
    return {
        id: String(entry._id), at, change: entry.change, type: entry.type,
        resource: entry.market?.resourceType || entry.market?.order?.resourceType || null,
        quantity: entry.market?.amount ?? null,
        shard: entry.shard || null
    };
}

function totals(entries) {
    let income = 0;
    let expense = 0;
    for (const entry of entries) {
        if (entry.change > 0) income += entry.change;
        else expense -= entry.change;
    }
    return { income: round(income), expense: round(expense), net: round(income - expense), count: entries.length };
}

function breakdown(entries) {
    const income = new Map();
    const expenses = new Map();
    const saleQuantities = new Map();
    for (const entry of entries) {
        if (entry.change > 0) {
            const key = entry.type === 'market.sell' ? entry.resource || 'market' : 'other';
            income.set(key, (income.get(key) || 0) + entry.change);
            if (entry.type === 'market.sell' && entry.resource) {
                const quantity = saleQuantities.has(key) ? saleQuantities.get(key) : 0;
                const known = Number.isFinite(quantity) && Number.isFinite(entry.quantity) && entry.quantity > 0;
                saleQuantities.set(key, known ? quantity + entry.quantity : null);
            }
        } else if (entry.change < 0) {
            const key = entry.type === 'market.buy' ? 'purchase' : entry.type?.startsWith('market.') ? 'fees' : 'other';
            expenses.set(key, (expenses.get(key) || 0) - entry.change);
        }
    }
    const ordered = (group) => [...group].map(([key, amount]) => ({ key, amount: round(amount) }))
        .sort((a, b) => b.amount - a.amount);
    return { income: ordered(income).map((row) => saleQuantities.has(row.key)
        ? { ...row, quantity: saleQuantities.get(row.key) } : row), expenses: ordered(expenses) };
}

function salesChange(previous, current, netChange) {
    const previousQuantity = previous ? previous.quantity ?? null : 0;
    const currentQuantity = current ? current.quantity ?? null : 0;
    const previousPrice = previousQuantity > 0 ? previous.amount / previousQuantity : null;
    const currentPrice = currentQuantity > 0 ? current.amount / currentQuantity : null;
    const quantityImpact = previousPrice !== null && currentPrice !== null
        ? round((currentQuantity - previousQuantity) * previousPrice) : null;
    return { previousQuantity, currentQuantity, previousPrice, currentPrice, quantityImpact,
        priceImpact: quantityImpact === null ? null : round(netChange - quantityImpact) };
}

function earningsDrivers(previousEntries, currentEntries) {
    const previous = breakdown(previousEntries);
    const current = breakdown(currentEntries);
    const rows = [];
    for (const kind of ['income', 'expenses']) {
        const before = new Map(previous[kind].map((row) => [row.key, row]));
        const after = new Map(current[kind].map((row) => [row.key, row]));
        for (const key of new Set([...before.keys(), ...after.keys()])) {
            const previousRow = before.get(key);
            const currentRow = after.get(key);
            const previousAmount = previousRow?.amount ?? 0;
            const currentAmount = currentRow?.amount ?? 0;
            const netChange = round(kind === 'income' ? currentAmount - previousAmount : previousAmount - currentAmount);
            const hasSales = Object.hasOwn(previousRow ?? {}, 'quantity') || Object.hasOwn(currentRow ?? {}, 'quantity');
            rows.push({ kind, key, previous: previousAmount, current: currentAmount, netChange,
                sales: hasSales ? salesChange(previousRow, currentRow, netChange) : null });
        }
    }
    return rows.sort((a, b) => Math.abs(b.netChange) - Math.abs(a.netChange) || a.key.localeCompare(b.key));
}

export function mergeLedgerCoverage(ranges) {
    const ordered = ranges.filter(({ from, to }) => Number.isFinite(from) && Number.isFinite(to) && from <= to)
        .sort((a, b) => a.from - b.from);
    const merged = [];
    for (const { from, to } of ordered) {
        const previous = merged.at(-1);
        if (previous && from <= previous.to) previous.to = Math.max(previous.to, to);
        else merged.push({ from, to });
    }
    return merged;
}

export function ledgerCoverage(ledger) {
    return mergeLedgerCoverage(ledger?.coverageRanges ?? [{ from: ledger?.coveredFrom, to: ledger?.syncedAt }]);
}

export function aggregateLedger(ledger, now = Date.now()) {
    const { entries, syncedAt } = ledger;
    const ranges = ledgerCoverage(ledger);
    const observedUntil = Math.min(now, syncedAt ?? now);
    const ordered = [...new Map(entries.filter(Boolean).map((row) => [row.id, row])).values()]
        .filter((row) => row.at <= now).sort((a, b) => b.at - a.at);
    const coverage = (start, end) => {
        if (end < start) return 'unknown';
        if (ranges.some(({ from, to }) => start >= from && end <= to)) return 'complete';
        if (ranges.some(({ from, to }) => start <= to && end > from)) return 'partial';
        return 'unknown';
    };
    const inRange = (start, end) => ordered.filter((row) => row.at >= start && row.at < end);
    const midnight = Math.floor((now + shanghai) / day) * day - shanghai;
    const thisHour = Math.floor(now / hour) * hour;
    const comparison = (start, end, previousStart, previousEnd) => {
        const currentEntries = inRange(start, end);
        const previousEntries = inRange(previousStart, previousEnd);
        const current = { from: start, to: end - 1, coverage: coverage(start, end - 1), ...totals(currentEntries) };
        const previous = { from: previousStart, to: previousEnd - 1,
            coverage: coverage(previousStart, previousEnd - 1), ...totals(previousEntries) };
        if (current.coverage !== 'complete' || previous.coverage !== 'complete') {
            return { current, previous, delta: null, drivers: [] };
        }
        const net = round(current.net - previous.net);
        return { current, previous, delta: { net, percent: previous.net > 0 ? round(100 * net / previous.net) : null },
            drivers: earningsDrivers(previousEntries, currentEntries) };
    };
    const group = (step, length, last) => {
        const first = last - (length - 1) * step;
        const span = inRange(first, observedUntil + 1);
        let cumulative = 0;
        const buckets = Array.from({ length }, (_, i) => {
            const start = first + i * step;
            const boundary = start + step;
            const end = Math.min(now + 1, boundary);
            const open = boundary > now;
            const through = open ? observedUntil : boundary;
            const status = coverage(start, through);
            const rows = inRange(start, Math.min(end, observedUntil + 1));
            // A missing part of an interval makes the running balance on the other side incomparable.
            cumulative = status === 'complete' ? cumulative + rows.reduce((net, row) => net + row.change, 0) : 0;
            return { start, end, open, coverage: status, ...totals(rows),
                cumulativeNet: status === 'complete' ? round(cumulative) : null };
        });
        return { buckets, totals: totals(span), breakdown: breakdown(span), coverage: coverage(first, observedUntil) };
    };
    const end = observedUntil + 1;
    const sampled = Number.isFinite(syncedAt);
    return {
        coveredFrom: ranges[0]?.from ?? null, syncedAt, coverageRanges: ranges,
        retryAt: ledger.retryAt > now ? ledger.retryAt : null,
        today: { ...totals(inRange(midnight, observedUntil + 1)), coverage: coverage(midnight, observedUntil) },
        comparisons: {
            today: sampled && observedUntil >= midnight ? comparison(midnight, end, midnight - day, end - day) : null,
            rolling24: sampled ? comparison(end - day, end, end - 2 * day, end - day) : null
        },
        hours: group(hour, 24, thisHour),
        hours72: group(hour, 72, thisHour),
        days: group(day, 7, midnight),
        recent: ordered.slice(0, 14)
    };
}

const controllerThresholds = [null, 200, 45000, 135000, 405000, 1215000, 3645000, 10935000];
const actorTypes = new Set(['creep', 'powerCreep', 'invaderCore']);
const inspectionNumbers = [
    'storeCapacity', 'ageTime', 'ticksToLive', 'fatigue', 'cooldown', 'cooldownTime',
    'nextDecayTime', 'nextRegenerationTime', 'energyCapacity', 'mineralAmount', 'density',
    'amount', 'level', 'downgradeTime'
];
const inspectionActions = [
    'harvest', 'build', 'repair', 'upgradeController', 'reserveController', 'attack', 'rangedAttack',
    'rangedMassAttack', 'heal', 'rangedHeal', 'dismantle', 'transferEnergy', 'runReaction', 'reverseReaction'
];

function inspectBody(parts) {
    const groups = new Map();
    for (const part of parts) {
        if (!part?.type) continue;
        let group = groups.get(part.type);
        if (!group) groups.set(part.type, group = { parts: 0, active: 0, boosts: new Map() });
        group.parts++;
        if (!Number.isFinite(part.hits)) group.active = null;
        else if (part.hits > 0 && group.active !== null) group.active++;
        if (part.boost) group.boosts.set(part.boost, (group.boosts.get(part.boost) || 0) + 1);
    }
    return [...groups].map(([type, { parts, active, boosts }]) => ({
        type, parts, active, ...(boosts.size > 0 && { boosts: Object.fromEntries(boosts) })
    }));
}

function controllerProgressTotal(controller) {
    return controller?.progressTotal > 0 ? controller.progressTotal : controllerThresholds[controller?.level] ?? null;
}

function inspectObject(object, owner) {
    const details = {};
    for (const key of inspectionNumbers)
        if (Number.isFinite(object[key])) details[key] = object[key];
    if (object.hitsMax > 0) {
        details.hitsMax = object.hitsMax;
        if (Number.isFinite(object.hits)) details.hits = object.hits;
    }
    if (owner && object.user) details.allegiance = owner === object.user ? 'owned' : 'foreign';
    if (object.type === 'creep' && details.allegiance === 'owned') {
        const role = object.name?.match(/^([a-z]+)-[a-f0-9]{24}-\d+$/i)?.[1];
        if (role) details.role = role;
    }
    if (object.store && typeof object.store === 'object')
        details.store = Object.fromEntries(Object.entries(object.store).filter(([, quantity]) =>
            Number.isFinite(quantity) && quantity > 0));
    if (object.storeCapacityResource) {
        const capacities = Object.entries(object.storeCapacityResource).filter(([, capacity]) =>
            Number.isFinite(capacity) && capacity > 0);
        if (capacities.length) details.capacityByResource = Object.fromEntries(capacities);
    }
    if (Array.isArray(object.body) && object.body.length) details.body = inspectBody(object.body);
    const actions = object.actionLog && inspectionActions.filter((key) => object.actionLog[key]);
    if (actions?.length) details.actions = actions;
    if (typeof object.mineralType === 'string') details.mineralType = object.mineralType;
    if (typeof object.resourceType === 'string') details.resourceType = object.resourceType;
    if (typeof object.isPublic === 'boolean') details.isPublic = object.isPublic;
    if (object.off === true) details.off = true;
    if (object.spawning === true) details.spawning = true;
    else if (object.spawning?.name && typeof object.spawning.name === 'string') {
        details.spawning = { name: object.spawning.name };
        for (const key of ['needTime', 'remainingTime', 'spawnTime'])
            if (Number.isFinite(object.spawning[key])) details.spawning[key] = object.spawning[key];
    }
    if (object.type === 'controller') {
        if (Number.isFinite(object.progress)) details.progress = object.progress;
        const total = controllerProgressTotal(object);
        if (total != null) details.progressTotal = total;
    }
    return Object.keys(details).length ? details : null;
}

export function roomEntities(objects, activeSites) {
    const controller = objects.find((o) => o.type === 'controller');
    const warehouse = objects.find((o) => o.type === 'storage');
    const terminal = objects.find((o) => o.type === 'terminal');
    const owner = controller?.user;
    const tiles = objects.filter((o) => Number.isInteger(o.x) && Number.isInteger(o.y)).map((o) => {
        const details = inspectObject(o, owner);
        return {
            id: o._id || null, type: o.type, x: o.x, y: o.y, name: o.name || null,
            energy: o.store?.energy ?? o.energy ?? null,
            ...(details && { details }),
            ...(actorTypes.has(o.type) && {
                hostile: !!(owner && o.user && owner !== o.user),
                ...(o.user === 'Invader' && { invader: true })
            }),
            ...(o.type === 'constructionSite' && {
                structureType: o.structureType || null, progress: o.progress ?? null, progressTotal: o.progressTotal ?? null,
                building: activeSites?.has(o._id) || false
            })
        };
    });
    const haulers = objects.filter((o) => o.type === 'creep' && o.name?.startsWith('hauler-') &&
        (!controller?.user || o.user === controller.user)).map((o) => ({
            name: o.name, capacity: o.storeCapacity ?? null, spawning: Boolean(o.spawning)
        }));
    const sources = objects.filter((o) => o.type === 'source');
    const fieldWaiting = sources.map((o) => ({ id: o._id, waiting: 0 }));
    for (const object of objects) {
        const energy = object.type === 'container' ? object.store?.energy ?? object.energy
            : object.type === 'energy' ? object.energy ?? object.amount
            : object.type === 'resource' && object.resourceType === 'energy' ? object.amount : 0;
        if (!Number.isFinite(energy) || energy <= 0) continue;
        const near = sources.findIndex((s) => Math.max(Math.abs(s.x - object.x), Math.abs(s.y - object.y)) <= 2);
        if (near >= 0) fieldWaiting[near].waiting += energy;
    }
    return {
        tiles, fieldWaiting, haulers,
        rcl: controller?.level ?? null, progress: controller?.progress ?? null,
        progressTotal: controllerProgressTotal(controller),
        energy: warehouse || terminal ? (warehouse?.store?.energy || 0) + (terminal?.store?.energy || 0) : null,
        storage: warehouse?.store || null, terminal: terminal?.store || null,
        units: tiles.filter((o) => o.type === 'creep').length,
        hostiles: owner ? tiles.filter((o) => o.hostile).length : null
    };
}

function roomRetirements(planning) {
    const entries = [];
    const job = planning?.lifecycle?.job;
    if (job?.id && job.from && ['remove', 'migrate'].includes(job.action)) {
        entries.push({ id: job.id, type: job.type, ...job.from, phase: job.phase,
            reason: job.reason, hold: job.hold, tick: planning.tick });
    }
    const road = planning?.network?.removal?.last;
    if (road?.id && Number.isInteger(road.tile) && road.outcome === 'pending') {
        entries.push({ id: road.id, type: 'road', x: Math.floor(road.tile / 50), y: road.tile % 50,
            phase: 'verify', tick: road.tick });
    }
    return entries;
}

export function roomView(name, terrain, objects, summary) {
    const history = incidentObservation(summary);
    const linkPlan = summary?.planning?.blueprint?.linkPlan;
    return {
        ...roomEntities(objects), name, terrain, tick: summary?.tick ?? null,
        health: summary?.health || null, goal: summary?.objective?.goal || summary?.progression?.goal || null,
        productionBatch: summary?.productionBatch ?? null,
        reason: summary?.reason || null, phase: summary?.phase ?? null,
        incidentFeed: !!history, latestThreat: history?.events.findLast(event => event.kind === 'threat') ?? null,
        controllerCare: summary?.controllerCare ?? null,
        perimeter: summary?.planning?.perimeter ?? null,
        linkPlan: linkPlan ? { ...linkPlan, constructionHold: summary.planning.construction?.linkHold ?? null,
            provenSources: summary.links?.proven || [] } : null,
        retirements: roomRetirements(summary?.planning),
        fields: summary?.energyFlow?.fields || [],
        haul: haulObservation(summary),
        recovery: summary?.energyFlow?.recovery || null,
        road: summary?.planning?.network?.removal || null
    };
}

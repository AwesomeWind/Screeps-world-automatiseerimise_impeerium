export const ACCOUNT_AUTHORITY = 'shard3';
export const accountItems = ['pixel', 'cpuUnlock', 'accessKey'];
export function defaultAccountPolicy() {
    return {
        permissions: {
            producePixel: false,
            buy: false,
            sell: false,
            useCpuUnlock: false,
            useAccessKey: false
        },
        creditFloor: 0,
        rules: Object.fromEntries(
            accountItems.map((type) => [type, { stock: 0, lot: 1, minSell: 0, maxBuy: 0 }])
        ),
        pixel: { shard: '', cost: 10000, maxRecoveryTicks: 200, maxStock: 1, minBid: 0 },
        cpuUnlock: { shard: '', renewBeforeHours: 2 },
        accessKey: { shard: '', renewBeforeHours: 24 }
    };
}
export const copy = (value) => JSON.parse(JSON.stringify(value));

function merge(target, patch) {
    if (!patch || typeof patch !== 'object' || Array.isArray(patch))
        throw Error('Expected an account policy object');
    for (const [key, value] of Object.entries(patch)) {
        if (!Object.prototype.hasOwnProperty.call(target, key))
            throw Error('Unknown account setting: ' + key);
        if (typeof target[key] === 'object') {
            merge(target[key], value);
            continue;
        }
        if (typeof value !== typeof target[key]) throw Error('Invalid account setting: ' + key);
        if (
            typeof value === 'number' &&
            (!Number.isFinite(value) || value < 0 || value > Number.MAX_SAFE_INTEGER)
        )
            throw Error('Invalid number: ' + key);
        if (key === 'shard' && value && (!/^[\w-]{1,64}$/.test(value) || value in Object.prototype))
            throw Error('Invalid shard name');
        target[key] = value;
    }
}
export function updateAccountPolicy(current, patch) {
    const next = copy(current);
    merge(next, patch);
    for (const rule of Object.values(next.rules)) {
        if (!Number.isSafeInteger(rule.lot) || rule.lot < 1 || !Number.isSafeInteger(rule.stock))
            throw Error('Invalid stock or lot size');
        if (rule.maxBuy && rule.minSell && rule.maxBuy > rule.minSell)
            throw Error('Buy ceiling exceeds sell floor');
    }
    if (![9000, 10000].includes(next.pixel.cost)) throw Error('Pixel cost must be 10000 or 9000 (Deluxe)');
    if (!Number.isSafeInteger(next.pixel.maxStock)) throw Error('Invalid Pixel stock ceiling');
    if (next.cpuUnlock.renewBeforeHours >= 24 || next.accessKey.renewBeforeHours >= 720)
        throw Error('Renewal window must be shorter than the entitlement');
    return next;
}

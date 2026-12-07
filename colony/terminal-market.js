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

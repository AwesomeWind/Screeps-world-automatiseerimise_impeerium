export function affordable(max, energy, res, from, to) {
    const energyShipment = res === RESOURCE_ENERGY;
    const fits = (n) => Game.market.calcTransactionCost(n, from, to) + (energyShipment ? n : 0) <= energy;
    let lo = 0;
    let hi = Math.floor(energyShipment ? Math.min(max, energy) : max);
    if (hi <= 0) return 0;
    if (fits(hi)) return hi;
    hi--;
    while (lo < hi) {
        const mid = Math.ceil((lo + hi) / 2);
        if (fits(mid)) lo = mid;
        else hi = mid - 1;
    }
    return lo;
}

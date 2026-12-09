import { neighbors } from './rampart-plan.js';

const size = 50;
const tileCount = size * size;
const shotRange = 3;
const sumWidth = size + 1;
const towerOptimalRange = 5;
const towerFalloffRange = 20;
const xOf = (i) => i % size;
const yOf = (i) => Math.floor(i / size);
const range = (a, b) => Math.max(Math.abs(xOf(a) - xOf(b)), Math.abs(yOf(a) - yOf(b)));

function exterior({ walkable, blocked, edge }, barriers) {
    const solid = new Set([...blocked, ...barriers]);
    const seen = new Uint8Array(tileCount);
    const queue = [];
    function offer(i) {
        if (!walkable[i] || seen[i] || solid.has(i)) return;
        seen[i] = 1;
        queue.push(i);
    }
    for (let i = 0; i < size; i++) {
        offer(i);
        offer((size - 1) * size + i);
        offer(i * size);
        offer(i * size + size - 1);
    }
    for (const i of queue) neighbors(i, offer);
    // Exit tiles do not provide sustained combat positions.
    for (const i of queue) if (!edge[i]) seen[i] = 0;
    return seen;
}

function countInBox(standing) {
    const sums = new Uint16Array(sumWidth * sumWidth);
    for (let y = 0; y < size; y++) {
        let row = 0;
        for (let x = 0; x < size; x++) {
            row += standing[y * size + x];
            sums[(y + 1) * sumWidth + x + 1] = row + sums[y * sumWidth + x + 1];
        }
    }
    return (left, top, right, bottom) => {
        left = Math.max(0, left);
        top = Math.max(0, top);
        right = Math.min(size - 1, right) + 1;
        bottom = Math.min(size - 1, bottom) + 1;
        return sums[bottom * sumWidth + right] - sums[top * sumWidth + right] -
            sums[bottom * sumWidth + left] + sums[top * sumWidth + left];
    };
}

function nearby(i, distance, visit) {
    const x = xOf(i), y = yOf(i);
    for (let yy = Math.max(0, y - distance); yy <= Math.min(size - 1, y + distance); yy++) {
        for (let xx = Math.max(0, x - distance); xx <= Math.min(size - 1, x + distance); xx++)
            visit(yy * size + xx, xx, yy);
    }
}

function evaluate(geometry, settings, primary, screens = []) {
    const cut = [...primary, ...screens];
    const standing = exterior(geometry, cut);
    const count = countInBox(standing);
    const hot = new Set();
    const shooters = new Set();
    const { assets, reusable, towers } = geometry;
    const { attackLimit, healLimit } = settings;
    const threat = { attackSlots: 0, healSlots: 0, assetAttackSlots: 0, maxRampartAttackSlots: 0 };
    let mostAttacked;
    function inRange(i) {
        const x = xOf(i), y = yOf(i);
        return count(x - shotRange, y - shotRange, x + shotRange, y + shotRange);
    }
    function measure(i, asset) {
        const attacks = inRange(i);
        if (!attacks) return;
        if (asset) threat.assetAttackSlots = Math.max(threat.assetAttackSlots, attacks);
        else if (attacks > threat.attackSlots) {
            threat.attackSlots = attacks;
            mostAttacked = i;
        }
        if (asset || attacks > attackLimit) {
            nearby(i, shotRange, (j) => {
                if (!standing[j]) return;
                hot.add(j);
                if (asset && towers.length) shooters.add(j);
            });
        }

        // A distinct healer can support the firing area if the two range squares overlap
        // at an exterior firing tile. A tile reserved for firing is counted only once.
        const helpers = [];
        const x = xOf(i), y = yOf(i);
        nearby(i, 2 * shotRange, (j, xx, yy) => {
            if (!standing[j] || range(i, j) <= shotRange) return;
            if (count(Math.max(x, xx) - shotRange, Math.max(y, yy) - shotRange,
                Math.min(x, xx) + shotRange, Math.min(y, yy) + shotRange)) helpers.push(j);
        });
        threat.healSlots = Math.max(threat.healSlots, helpers.length);
        if (helpers.length > healLimit) for (const j of helpers) hot.add(j);
    }
    for (const i of primary) measure(i, false);
    for (const i of assets) measure(i, true);

    let repairRange = 0;
    let attackerRange = 0;
    const towerRange = (i) => Math.min(...towers.map((t) => range(i, t)));
    for (const i of cut) {
        const attacks = inRange(i);
        threat.maxRampartAttackSlots = Math.max(threat.maxRampartAttackSlots, attacks);
        if (attacks && towers.length) {
            repairRange = Math.max(repairRange, towerRange(i));
            nearby(i, shotRange, (j) => { if (standing[j]) shooters.add(j); });
        }
    }
    for (const i of shooters) attackerRange = Math.max(attackerRange, towerRange(i));
    if (towers.length) {
        threat.towerRepairRange = repairRange;
        threat.towerAttackRange = attackerRange;
    }
    const pressure = [threat.assetAttackSlots, Math.max(0, threat.attackSlots - attackLimit),
        Math.max(0, threat.healSlots - healLimit)];
    threat.withinLimits = pressure.every((n) => n === 0);
    const falloff = (distance) => Math.min(towerFalloffRange, Math.max(towerOptimalRange, distance));
    const rank = [...pressure, cut.length, cut.filter((i) => !reusable.has(i)).length,
        threat.maxRampartAttackSlots, falloff(repairRange), falloff(attackerRange),
        threat.attackSlots, threat.healSlots];
    return { cut, primary, threat, rank, standing, hot, mostAttacked };
}

function compare(a, b) {
    for (let i = 0; i < a.rank.length; i++) {
        const difference = a.rank[i] - b.rank[i];
        if (difference) return difference;
    }
    return 0;
}

function flankCuts(candidate, geometry, solve, capacity) {
    const { standing, hot, primary } = candidate;
    const { edge, available, blocked } = geometry;
    if (![...hot].some((i) => edge[i] >= 2)) return [];
    const labels = new Uint16Array(tileCount);
    const groups = [null];
    for (let i = 0; i < tileCount; i++) {
        if (!standing[i] || labels[i]) continue;
        const id = groups.length;
        const cells = [i];
        labels[i] = id;
        for (const j of cells) neighbors(j, (next) => {
            if (!standing[next] || labels[next]) return;
            labels[next] = id;
            cells.push(next);
        });
        groups.push({ id, cells, pressure: 0, leadsToGate: false });
    }
    for (const i of primary) neighbors(i, (j) => {
        if (labels[j]) groups[labels[j]].leadsToGate = true;
    });
    for (const i of hot) {
        if (labels[i] && edge[i] >= 2) groups[labels[i]].pressure++;
    }
    const flanks = groups.slice(1).filter((g) => g.pressure && !g.leadsToGate)
        .sort((a, b) => b.pressure - a.pressure).slice(0, 2);
    const fixed = new Set([...blocked, ...primary]);
    const choices = [];
    for (const g of flanks) {
        const inside = g.cells.filter((i) => edge[i] >= 3);
        const targets = new Set(inside.length ? inside : g.cells.filter((i) => edge[i] >= 2));
        const screen = solve((i) => available(i) && labels[i] === g.id, targets, fixed);
        if (screen?.length && screen.length <= capacity) choices.push(screen);
    }
    if (choices.length === 2 && choices[0].length + choices[1].length <= capacity)
        choices.push([...choices[0], ...choices[1]]);
    return choices;
}

export function fortifyPerimeter(geometry, minimum, settings, solve) {
    const baseline = evaluate(geometry, settings, minimum);
    const { edge, available } = geometry;
    const budget = Math.min(minimum.length + settings.extra, settings.limit || tileCount);
    let best = baseline;
    const attempted = new Set();
    const admit = (primary, screens = []) => {
        if (!primary || primary.length + screens.length > budget) return;
        const signature = primary.join(',') + '/' + screens.join(',');
        if (attempted.has(signature)) return;
        attempted.add(signature);
        const next = evaluate(geometry, settings, primary, screens);
        if (compare(next, best) < 0) best = next;
    };

    if (!baseline.threat.withinLimits && minimum.length <= budget) {
        attempted.add(minimum.join(',') + '/');
        // Keep the work-area min cut exact. Try several legal frontiers and one local relocation.
        for (const band of [
            (i) => edge[i] <= 2,
            (i) => edge[i] >= 3,
            (i) => edge[i] >= 4,
            (i) => i !== baseline.mostAttacked
        ]) admit(solve((i) => available(i) && band(i)));

        for (const candidate of new Set([baseline, best])) {
            if (candidate.threat.withinLimits || candidate.cut.length >= budget) continue;
            for (const screen of flankCuts(candidate, geometry, solve, budget - candidate.cut.length))
                admit(candidate.primary, screen);
        }
    }
    return {
        cut: best.cut,
        screens: best.cut.slice(best.primary.length),
        threat: {
            ...best.threat,
            minimumRamparts: minimum.length,
            supplementalRamparts: best.cut.length - best.primary.length,
            minimumAttackSlots: baseline.threat.attackSlots,
            minimumHealSlots: baseline.threat.healSlots
        }
    };
}

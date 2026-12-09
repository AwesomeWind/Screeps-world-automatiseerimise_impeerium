const assert = require('node:assert/strict');
const core = new Set(['spawn', 'tower', 'storage', 'terminal']);
const critical = new Set(['spawn', 'storage']);
const key = (o) => o.x * 50 + o.y;
const phase = () => ({ critical: 0, core: 0, attached: 0, perimeter: 0 });

module.exports = function rampartBudget(snapshot, home, mode, ticks) {
    const initial = snapshot.rooms[home].objects;
    const owner = initial.find((o) => o.type === 'controller').user;
    const corePositions = new Map(initial.filter((o) => o.user === owner && core.has(o.type)).map((o) => [key(o), o.type]));
    const attached = new Set(initial.filter((o) =>
        (o.user === owner || o.type === 'container') && !['creep', 'rampart', 'road', 'constructedWall'].includes(o.type)
    ).map(key));
    const data = { mode, early: phase(), late: phase() };
    const split = Math.floor(ticks / 2);
    if (mode !== 'rampart-baseline') {
        const policy = (snapshot.strategy.rooms[home] ||= {});
        policy.rampartMaintenance = 'targeted';
        policy.criticalRampartHits = mode === 'rampart-thick' ? 100000 : 50000;
    }
    return {
        events(i, events, constants, objects, byId) {
            const totals = i <= split ? data.early : data.late;
            for (const e of events) {
                if (e.event !== constants.EVENT_REPAIR) continue;
                const target = byId.get(e.data.targetId);
                if (target?.type !== 'rampart') continue;
                assert.ok(Number.isFinite(e.data.energySpent), 'missing repair energy receipt');
                const tile = key(target);
                const role = corePositions.get(tile);
                const bucket = role ? (critical.has(role) ? 'critical' : 'core') :
                    attached.has(tile) ? 'attached' : 'perimeter';
                totals[bucket] += e.data.energySpent;
            }
            if (i !== split && i !== ticks) return;
            const ramps = objects.filter((o) => o.type === 'rampart');
            const criticalHits = ramps.filter((o) => critical.has(corePositions.get(key(o)))).map((o) => o.hits);
            data[i === split ? 'midpoint' : 'end'] = {
                ramps: ramps.length,
                criticalCovers: criticalHits.length,
                criticalLowest: Math.min(...criticalHits),
                criticalTotal: criticalHits.reduce((sum, hits) => sum + hits, 0)
            };
        },
        finish(state) {
            const room = state.rooms[home];
            const plan = room.layout;
            data.targeted = plan.cells.filter((p) => p.type === 'rampart').map((p) => [p.x, p.y]);
            data.barriers = plan.perimeterRamparts || [];
            data.surplus = plan.surplusRamparts || [];
            data.health = room.summary.health;
            console.log(JSON.stringify(data));
            if (mode !== 'rampart-baseline') {
                assert.ok(data.targeted.length < initial.filter((o) => o.type === 'rampart').length);
                for (const [tile] of corePositions) assert.ok(plan.cells.some((p) => p.type === 'rampart' && key(p) === tile));
                assert.equal(data.end.criticalCovers, data.midpoint.criticalCovers);
                assert.equal(data.health, 'stable');
            }
            return data;
        }
    };
};

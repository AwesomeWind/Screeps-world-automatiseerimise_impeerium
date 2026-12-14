import { previewPolicy, roomView } from './domain.mjs';
import { Strategy } from '../colony/policy.js';
import { createRoomJournal, incidentObservation } from './room-events.mjs';
import { updateControllerForecast } from './room-progress.mjs';

function layout(main) {
    const terrain = Array.from({ length: 2500 }, (_, k) => {
        const x = k % 50;
        const y = Math.floor(k / 50);
        const wave = Math.sin(x / 4.6) * 2;
        if ((x < 5 + wave && y < 34) || (y < 5 + wave && x > 17) ||
            (x > 44 + wave && y > 15) || (y > 43 + wave && x < 28)) return '1';
        return (x * 5 + y * 7 + x * y) % 23 < 2 ? '2' : '0';
    });
    const objects = [];
    function tile(type, x, y, extra = {}) {
        terrain[y * 50 + x] = '0';
        objects.push({ _id: type + '/' + x + '/' + y, type, x, y, ...extra });
    }
    for (let x = 8; x < 43; x++) tile('road', x, 28 + Math.round(Math.sin(x / 7) * 2));
    for (let y = 12; y < 42; y++) tile('road', 27 + Math.round(Math.cos(y / 6) * 2), y);
    for (let y = 20; y <= 33; y += 2) for (let x = 18; x <= 35; x += 2) {
        if ((x + y) % 10 < 3) continue;
        tile('extension', x, y, { store: { energy: 50 } });
    }
    tile('spawn', 27, 25, { name: main ? 'Spawn1' : 'Spawn4', store: { energy: 300 } });
    tile('storage', 28, 29, { store: { energy: main ? 319149 : 155176, O: main ? 2479 : 0 } });
    tile('source', 11, 22, { energy: 2014 });
    tile('container', 12, 22, { store: { energy: main ? 240 : 1650 } });
    tile('controller', 36, 36, { user: 'demo', level: main ? 8 : 4, progress: main ? 0 : 175780, progressTotal: main ? 0 : 405000 });
    tile('tower', 20, 28, { store: { energy: 800 } });
    if (main) {
        tile('link', 12, 23);
        tile('link', 29, 28);
        tile('terminal', 30, 29, { store: { energy: 9050, OH: 495 } });
        tile('source', 37, 14, { energy: 1100 });
        tile('link', 36, 14);
        tile('link', 35, 36, { store: { energy: 80 } });
        tile('lab', 31, 22);
        tile('lab', 33, 22);
        tile('creep', 40, 18, { name: 'Invader', user: 'Invader' });
    } else {
        tile('constructionSite', 32, 35, { structureType: 'extension', progress: 478, progressTotal: 3000 });
        tile('constructionSite', 29, 35, { structureType: 'road', progress: 0, progressTotal: 300 });
    }
    for (const [i, x, y] of [[1, 12, 21], [2, 21, 30], [3, 28, 28], [4, 35, 34], [5, 37, 33]])
        tile('creep', x, y, { user: 'demo', name: (i === 1 ? 'miner-' : 'hauler-') + i, store: { energy: 25 * i },
            storeCapacity: i === 5 ? 500 : 250 });
    return { terrain: terrain.join(''), objects };
}

async function haulReplay(when) {
    const journal = createRoomJournal();
    const scope = ['demo', 'shard3', 'W49N42'];
    const source = 'source/11/22';
    const start = 84759347;
    const checked = 84759959;
    const report = (tick, waiting, pressure, extra = {}) => ({
        tick, reason: pressure ? 'haul_backlog' : 'sustained_surplus',
        energyFlow: { fields: [{ id: source, waiting, pressure }], ...extra }
    });
    await journal.observe(scope, { observedAt: when, entityTick: start, haulers: [],
        summary: report(start, 1800, true, { recovery: { state: 'draining', reason: 'capacity_shortfall' } }) });
    await journal.observe(scope, { observedAt: when, entityTick: start + 60,
        haulers: [{ name: 'hauler-5', capacity: 500 }] });
    await journal.observe(scope, { observedAt: when, summary: report(checked, 0, false, {
        lastWindow: { start: checked - 300, end: checked, delivered: { [source]: 3000 }, waiting: { [source]: 0 } },
        lastRecovery: { verifiedAt: checked, initialWaiting: 1800, waiting: 0, delivered: 3000 }
    }) });
    return { ...await journal.history(scope), replay: true,
        comparison: { ticks: 2100, baselineUpgrade: 6625, verifiedUpgrade: 6970 } };
}

export function createDemoProvider(clock = Date.now) {
    const started = clock();
    const tick = 84760085;
    const rooms = ['W49N41', 'W49N42'];
    const draft = { active: 'empire', version: 1, custom: {}, overrides: {},
        rooms: { W49N41: { trade: true, remoteLimit: 1, colonyLimit: 1 } } };
    const state = new Strategy(draft);
    let replay;
    const incidentHistory = new Map();
    const maps = rooms.map((room, i) => {
        const main = i === 0;
        const { terrain, objects } = layout(main);
        const night = started - 8 * 3_600_000;
        const past = { id: 'threat/' + (tick - 900), kind: 'threat', tick: tick - 900, at: night,
            players: ['OutpostScout', 'EdgeRaider'], attackers: ['EdgeRaider'], hits: 4, damage: 1200,
            controllerHits: 0, unknownHits: 0, peakHostiles: 2, targetTypes: ['spawn'],
            lossCount: 0, losses: [], firstHitTick: tick - 894, firstHitAt: night + 27_000,
            lastHitTick: tick - 881, lastHitAt: night + 85_500, endedTick: tick - 865, endedAt: night + 150_000 };
        const summary = {
            tick, phase: main ? 'industrial' : 'storage', health: main ? 'threatened' : 'stable',
            reason: main ? 'hostiles' : 'haul_backlog', objective: { goal: main ? 'defend' : 'advance_controller' },
            controllerCare: main ? {state: 'standby', reason: 'recent_attack', remaining: 129200} : null,
            roomIncidents: { sinceAt: night - 3_600_000, active: null,
                records: main ? [past] : [{ id: 'rcl/' + (tick - 1000), kind: 'rcl', tick: tick - 1000,
                    at: night - 300_000, from: 3, to: 4 }] },
            energyFlow: { fields: [{ id: 'source/11/22', waiting: main ? 240 : 1650, pressure: !main }] },
            planning: { tick, perimeter: { state: main ? 'sealed' : 'off' },
                lifecycle: { job: main ? { id: 'link/35/36', type: 'link', from: { x: 35, y: 36 }, action: 'remove',
                    phase: 'drain', hold: 'safety', reason: 'controller_link_idle' } : null },
                network: { removal: { mode: 'auto', removed: main ? 1 : 0, hold: main ? 'safety' : 'haul_backlog' } } }
        };
        const observation = incidentObservation(summary);
        incidentHistory.set(room, { incidentSinceAt: observation.sinceAt, incidents: observation.events.slice().reverse() });
        const sampled = roomView(room, terrain, objects, summary);
        if (main) return sampled;
        const samples = [];
        updateControllerForecast(samples, { ...sampled, progress: 175100 }, tick - 120, started - 500000);
        updateControllerForecast(samples, { ...sampled, progress: 175360 }, tick - 60, started - 250000);
        const tiles = sampled.tiles.map((tile) => tile.type === 'constructionSite' && tile.progress > 0
            ? { ...tile, building: true } : tile);
        return { ...sampled, tiles, forecast: updateControllerForecast(samples, sampled, tick, started) };
    });
    return {
        writable: true,
        async dashboard() {
            return { mode: 'demo', shard: 'shard3', shards: { shard3: rooms }, rooms: maps, tick,
                sampledAt: started, account: { credits: 19108063.764, cpu: 20 }, rawPolicy: structuredClone(draft) };
        },
        async ledger() {
            const entries = Array.from({ length: 216 }, (_, i) => {
                const sale = i % 13 !== 0 && i % 17 !== 0;
                return {
                    id: 'demo-' + i, at: started - (i * 47 + 4) * 60000,
                    type: sale ? 'market.sell' : i % 13 === 0 ? 'market.buy' : 'market.createOrder',
                    change: sale ? 3200 + ((i * 7387) % 16800) : -(315 + i * 37),
                    resource: sale ? (i % 11 === 0 ? 'pixel' : i % 5 === 0 ? 'OH' : 'energy') : 'H',
                    quantity: sale ? (i % 11 === 0 ? 1 : 80 + (i * 17) % 520) : null,
                    shard: 'shard3'
                };
            });
            return { entries, coveredFrom: started - 7 * 86_400_000, syncedAt: started };
        },
        async policyState() {
            return { rawPolicy: structuredClone(draft), rooms };
        },
        async roomHistory(shard, room) {
            if (shard !== 'shard3' || !rooms.includes(room)) return null;
            const haul = room === 'W49N42' ? await (replay ||= haulReplay(started)) : { startedAt: null, events: [], replay: true };
            return { ...haul, ...incidentHistory.get(room) };
        },
        async apply(shard, change) {
            previewPolicy(draft, rooms, change.key, change.after);
            const p = state.policy();
            if (p.values[change.key] !== change.before || p.sources[change.key] !== change.source)
                return { outcome: 'changed' };
            state.set(change.key, change.after);
            return { outcome: 'confirmed', value: state.policy().values[change.key] };
        }
    };
}

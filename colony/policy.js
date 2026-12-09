import { lifecycleDefaults, checkLifecycleMode } from './lifecycle-policy.js';

const perimeterDefaults = {
    perimeterDefense: 'off',
    perimeterRampartLimit: 0,
    perimeterExtraRamparts: 3,
    perimeterAttackLimit: 2,
    perimeterHealLimit: 2
};

const defaults = {
    ...lifecycleDefaults,
    ...perimeterDefaults,
    remoteLimit: 0,
    remoteGuardTarget: '',
    colonyLimit: 0,
    colonyTarget: '',
    expansionSlots: 1,
    expansionFocus: 'local',
    portalMode: 'named',
    portalShard: '',
    portalRoom: '',
    raidLimit: 0,
    scout: true,
    reserveEnergy: 12000,
    workers: 3,
    defenders: 1,
    buildSites: 3,
    fortifyEarly: false,
    rampartMaintenance: 'all',
    criticalRampartHits: 50000,
    retireRoads: false,
    roadRemoval: 'auto',
    protectLastSpawn: true,
    industry: true,
    trade: true,
    localTasks: 'observe',
    specialists: 'auto',
    purchaseMode: 'observe',
    purchaseBudget: 0,
    purchaseDealLimit: 0,
    purchaseLot: 5000,
    purchaseCreditReserve: 0,
    reaction: 'OH',
    commodity: 'battery',
    stockTarget: 1000,
    saleReserve: 3000,
    energyPrice: 0.05,
    cpuFloor: 1500
};
const defensiveEconomy = { defenders: 3, buildSites: 1, industry: false, trade: false, fortifyEarly: true };
const defensiveExpansion = { expansionSlots: 0, portalMode: 'off' };
const empireStrategy = 'empire';
const strategyVersion = 1;
// Preserve the last selected configuration as constraints on the single strategy.
const legacyPresets = {
    expand: { remoteLimit: 2, colonyLimit: 1, workers: 4 },
    invade: { raidLimit: 1, defenders: 2, reserveEnergy: 20000, specialists: false },
    defense: { ...defensiveEconomy, ...defensiveExpansion, specialists: false }
};
const has = (object, key) => Object.prototype.hasOwnProperty.call(object, key);
const roomName = (name) => typeof name === 'string' && /^[WE]\d+[NS]\d+$/.test(name);

function check(key, value) {
    const validType = key === 'specialists'
        ? typeof value === 'boolean' || value === 'auto'
        : typeof value === typeof defaults[key];
    if (!has(defaults, key) || !validType) throw Error('Invalid policy key or type: ' + key);
    if (
        typeof value === 'number' &&
        (!Number.isFinite(value) || value < 0 || (key !== 'energyPrice' && !Number.isSafeInteger(value)))
    )
        throw Error('Invalid quantity: ' + key);
    checkLifecycleMode(key, value);
    if (key === 'reaction' && !Object.values(REACTIONS).some((row) => Object.values(row).includes(value)))
        throw Error('Unknown reaction');
    if (key === 'commodity' && !has(COMMODITIES, value)) throw Error('Unknown commodity');
    if (key === 'colonyTarget' && value && !roomName(value)) throw Error('Invalid colony target');
    if (key === 'remoteGuardTarget' && value && !roomName(value)) throw Error('Invalid remote guard target');
    if (key === 'portalRoom' && value && !roomName(value)) throw Error('Invalid portal destination room');
    if (key === 'portalShard' && value && !/^[a-zA-Z0-9_-]{1,64}$/.test(value))
        throw Error('Invalid portal shard');
    if (key === 'localTasks' && !['observe', 'active'].includes(value)) throw Error('Invalid task mode');
    if (key === 'purchaseMode' && !['observe', 'buy', 'disabled'].includes(value))
        throw Error('Invalid purchase mode');
    if (key === 'perimeterDefense' && !['off', 'seal', 'fortify'].includes(value))
        throw Error('Invalid perimeter defense mode');
    if (key === 'rampartMaintenance' && !['all', 'targeted'].includes(value))
        throw Error('Invalid rampart maintenance mode');
    if (key === 'roadRemoval' && !['auto', 'disabled', 'observe', 'decay', 'remove'].includes(value))
        throw Error('Invalid road removal mode');
    if (key === 'portalMode' && !['off', 'survey', 'named'].includes(value))
        throw Error('Invalid portal mode');
    if (key === 'expansionFocus' && !['local', 'remote', 'portal'].includes(value))
        throw Error('Invalid expansion focus');
}

export function perimeterSettings(policy) {
    const mode = policy.perimeterDefense ?? perimeterDefaults.perimeterDefense;
    const limit = policy.perimeterRampartLimit ?? perimeterDefaults.perimeterRampartLimit;
    const extra = policy.perimeterExtraRamparts ?? perimeterDefaults.perimeterExtraRamparts;
    const attackLimit = policy.perimeterAttackLimit ?? perimeterDefaults.perimeterAttackLimit;
    const healLimit = policy.perimeterHealLimit ?? perimeterDefaults.perimeterHealLimit;
    const key = mode === 'fortify' ? [mode, limit, extra, attackLimit, healLimit].join('/') : mode + '/' + limit;
    return { mode, limit, extra, attackLimit, healLimit, key };
}

function specialistStage(name, setting) {
    if (setting !== 'auto') return { setting, enabled: setting === true, reason: 'explicit' };
    const room = typeof Game === 'undefined' ? undefined : Game.rooms?.[name];
    if (!room?.controller?.my) return { setting, enabled: false, reason: 'room_unavailable' };
    const rcl = room.controller.level;
    if (rcl < 5) return { setting, enabled: false, rcl, reason: 'rcl_below_5' };
    const storage = room.storage;
    if (!storage?.my || (storage.isActive && !storage.isActive()))
        return { setting, enabled: false, rcl, reason: 'storage_unavailable' };
    return { setting, enabled: true, rcl, reason: 'link_stage' };
}

export class Strategy {
    constructor(state) {
        this.state = state;
        const { active, custom, overrides, rooms } = this.state;
        if (state.version === undefined) {
            const saved = custom && has(custom, active) ? custom[active] : undefined;
            const legacy = saved || (has(legacyPresets, active) ? legacyPresets[active] : undefined);
            const legacyDefense = saved && !has(saved, 'portalMode') &&
                Object.entries(defensiveEconomy).every(([key, value]) => saved[key] === value);
            state.overrides = { ...(legacyDefense ? defensiveExpansion : {}), ...legacy, ...overrides };
            state.version = strategyVersion;
        }
        state.active = empireStrategy;
        state.overrides ||= {};
        if (!rooms) state.rooms = {};
    }
    policy(room) {
        const { active, overrides, rooms } = this.state;
        const layers = [
            ['default', defaults],
            ['empire', overrides],
            ['room', rooms[room]]
        ];
        const values = {},
            sources = {};
        for (const [source, layer] of layers) {
            for (const [key, value] of Object.entries(layer || {})) {
                if (key === 'mineralStand') {
                    delete layer[key];
                    continue;
                }
                values[key] = value;
                sources[key] = source;
            }
        }
        if (values.retireRoads && sources.roadRemoval === 'default') {
            values.roadRemoval = 'decay';
            sources.roadRemoval = sources.retireRoads;
        }
        if (room === undefined) return { active, values, sources };
        const specialistsStage = specialistStage(room, values.specialists);
        values.specialists = specialistsStage.enabled;
        return { active, values, sources, specialistsStage };
    }
    set(key, value, room) {
        check(key, value);
        if (room !== undefined && !roomName(room)) throw Error('Invalid room');
        const dst = room ? (this.state.rooms[room] ||= {}) : this.state.overrides;
        dst[key] = value;
        return this.policy(room);
    }
    clear(key, room) {
        if (!has(defaults, key) || (room !== undefined && !roomName(room))) throw Error('Invalid override');
        delete (room ? this.state.rooms[room] || {} : this.state.overrides)[key];
        return this.policy(room);
    }
}

export function colonyMemory() {
    return (Memory.colony ||= {
        strategy: { active: empireStrategy, version: strategyVersion, custom: {}, overrides: {}, rooms: {} },
        rooms: {},
        intel: {},
        operations: {},
        boosts: {}
    });
}
export { roomName };

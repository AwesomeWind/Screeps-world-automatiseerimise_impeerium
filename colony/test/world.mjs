// Minimal Screeps-shaped world used by the integration scenarios.
export function reset() {
    const names = [
        'FIND_SOURCES',
        'FIND_MINERALS',
        'FIND_STRUCTURES',
        'FIND_MY_STRUCTURES',
        'FIND_HOSTILE_CREEPS',
        'FIND_MY_CREEPS',
        'FIND_MY_SPAWNS',
        'FIND_MY_CONSTRUCTION_SITES',
        'FIND_DROPPED_RESOURCES',
        'FIND_TOMBSTONES',
        'FIND_RUINS',
        'FIND_HOSTILE_STRUCTURES',
        'LOOK_STRUCTURES',
        'LOOK_CONSTRUCTION_SITES',
        'LOOK_TERRAIN'
    ];
    for (const name of names) global[name] = name;
    for (const type of [
        'spawn',
        'extension',
        'road',
        'tower',
        'storage',
        'terminal',
        'lab',
        'factory',
        'container',
        'extractor',
        'rampart',
        'constructedWall',
        'link',
        'observer',
        'powerSpawn',
        'nuker'
    ]) {
        global['STRUCTURE_' + type.replace(/([a-z])([A-Z])/g, '$1_$2').toUpperCase()] = type;
    }
    Object.assign(global, {
        STRUCTURE_CONTROLLER: 'controller',
        STRUCTURE_WALL: 'constructedWall',
        OK: 0,
        ERR_NOT_IN_RANGE: -9,
        ERR_NO_PATH: -2,
        ERR_TIRED: -11,
        TERRAIN_MASK_SWAMP: 2,
        CONTAINER_DECAY: 5000,
        RAMPART_DECAY_AMOUNT: 300,
        ROAD_DECAY_AMOUNT: 100,
        TOWER_CAPACITY: 1000,
        TOWER_ENERGY_COST: 10,
        ATTACK_POWER: 30,
        RANGED_ATTACK_POWER: 10,
        DISMANTLE_POWER: 50,
        CONSTRUCTION_COST_ROAD_SWAMP_RATIO: 5,
        CONSTRUCTION_COST_ROAD_WALL_RATIO: 150,
        TERRAIN_MASK_WALL: 1,
        ORDER_BUY: 'buy',
        ORDER_SELL: 'sell',
        RESOURCE_ENERGY: 'energy',
        BUILD_POWER: 5,
        WORK: 'work',
        MOVE: 'move',
        CARRY: 'carry',
        CLAIM: 'claim',
        CREEP_LIFE_TIME: 1500,
        EVENT_HARVEST: 5,
        CONTROLLER_DOWNGRADE: { 8: 200000 },
        CONTROLLER_DOWNGRADE_SAFEMODE_THRESHOLD: 5000,
        ATTACK: 'attack',
        RANGED_ATTACK: 'ranged_attack',
        HEAL: 'heal',
        TOUGH: 'tough',
        BODYPART_COST: {
            work: 100,
            move: 50,
            carry: 50,
            claim: 600,
            attack: 80,
            heal: 250,
            tough: 10,
            ranged_attack: 150
        },
        CONTROLLER_STRUCTURES: {
            spawn: { 1: 1, 2: 1, 8: 3 },
            extension: { 2: 5, 8: 60 },
            road: { 2: 2500, 8: 2500 }
        },
        COMMODITIES: { battery: { amount: 50, components: { energy: 600 } } },
        REACTIONS: { O: { H: 'OH' } },
        BOOSTS: { work: { LH: { build: 1.5 } } },
        Memory: {},
        RoomPosition: Position
    });
    global.Game = {
        time: 1,
        rooms: {},
        creeps: {},
        spawns: {},
        constructionSites: {},
        gcl: { level: 3 },
        cpu: { bucket: 9000, limit: 50, tickLimit: 500, getUsed: () => 0 },
        map: { describeExits: () => ({}), getRoomLinearDistance: () => 1 },
        market: { orders: {}, getAllOrders: () => [], calcTransactionCost: () => 10, deal: () => 0 },
        getObjectById: (id) =>
            Object.values(Game.rooms)
                .flatMap((r) => Object.values(r.objects).flat())
                .find((o) => o.id === id)
    };
}
export class Position {
    constructor(x, y, roomName) {
        Object.assign(this, { x, y, roomName });
    }
    getRangeTo(o) {
        const p = o.pos || o;
        return p.roomName === this.roomName
            ? Math.max(Math.abs(p.x - this.x), Math.abs(p.y - this.y))
            : Infinity;
    }
    isNearTo(o) {
        return this.getRangeTo(o) <= 1;
    }
    findPathTo(o) {
        const path = [];
        let x = this.x,
            y = this.y;
        const p = o.pos || o;
        while (Math.max(Math.abs(p.x - x), Math.abs(p.y - y)) > 1) {
            x += Math.sign(p.x - x);
            y += Math.sign(p.y - y);
            path.push({ x, y });
        }
        return path;
    }
}
export function store(values = {}, capacity = 1000) {
    return Object.defineProperties(
        { ...values },
        {
            getUsedCapacity: {
                value: function (r) {
                    return r ? this[r] || 0 : Object.values(this).reduce((a, b) => a + b, 0);
                }
            },
            getFreeCapacity: {
                value: function () {
                    return Math.max(0, capacity - this.getUsedCapacity());
                }
            }
        }
    );
}
export function room(name = 'W1N1', level = 1, owned = true) {
    const r = {
        name,
        energyAvailable: 300,
        energyCapacityAvailable: 300,
        objects: {},
        sites: [],
        find(k) {
            return this.objects[k] || [];
        },
        getTerrain() {
            return { get: () => 0 };
        },
        lookForAt(k, x, y) {
            return this.find(k === LOOK_STRUCTURES ? FIND_STRUCTURES : FIND_MY_CONSTRUCTION_SITES).filter(
                (o) => o.pos.x === x && o.pos.y === y
            );
        },
        createConstructionSite(x, y, t) {
            this.sites.push({ x, y, t });
            return OK;
        }
    };
    r.controller = {
        my: owned,
        owner: owned ? { username: 'me' } : undefined,
        level,
        pos: new Position(15, 15, name),
        ticksToDowngrade: level === 8 ? CONTROLLER_DOWNGRADE[8] : 10000
    };
    r.objects[FIND_SOURCES] = [{ id: name + '-source', energy: 3000, pos: new Position(20, 20, name) }];
    Game.rooms[name] = r;
    return r;
}
export function structure(r, type, values = {}, x = 25, y = 25) {
    const s = {
        id: r.name + type + (r.objects[FIND_STRUCTURES] || []).length,
        my: true,
        structureType: type,
        pos: new Position(x, y, r.name),
        room: r,
        store: store(values, type === 'spawn' ? 300 : 100000),
        cooldown: 0,
        isActive: () => true
    };
    (r.objects[FIND_STRUCTURES] ||= []).push(s);
    (r.objects[FIND_MY_STRUCTURES] ||= []).push(s);
    if (type === 'spawn') {
        Game.spawns[s.id] = s;
        (r.objects[FIND_MY_SPAWNS] ||= []).push(s);
        s.spawnCreep = (body, name, opts) => {
            s.request = { body, name, ...opts };
            return OK;
        };
    }
    if (type === 'storage' || type === 'terminal') r[type] = s;
    return s;
}
export function creep(r, name, parts, memory = {}) {
    const c = {
        name,
        id: name,
        body: parts.map((type) => ({ type, hits: 100 })),
        memory,
        room: r,
        pos: new Position(24, 24, r.name),
        store: store({}, parts.filter((p) => p === 'carry').length * 50),
        ticksToLive: 1400,
        getActiveBodyparts(t) {
            return this.body.filter((p) => p.type === t && p.hits > 0).length;
        },
        moveTo(target, opts) {
            this.move = { target, opts };
            return OK;
        }
    };
    for (const action of [
        'harvest',
        'transfer',
        'withdraw',
        'pickup',
        'build',
        'upgradeController',
        'repair',
        'attack',
        'rangedAttack',
        'heal',
        'reserveController',
        'claimController',
        'drop'
    ]) {
        c[action] = (...args) => {
            c.intent = { action, args };
            return OK;
        };
    }
    Game.creeps[name] = c;
    (r.objects[FIND_MY_CREEPS] ||= []).push(c);
    return c;
}

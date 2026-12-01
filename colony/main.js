import { Strategy, colonyMemory } from './policy.js';
import { RoomEconomy } from './room.js';
import { adopt } from './population.js';
import { planCity } from './city.js';
import { Expeditions } from './operations.js';
import { Production, requestBoost } from './industry.js';

export function loop() {
    const state = colonyMemory();
    const strategy = new Strategy(state.strategy);
    global.Colony = {
        policy: (room) => strategy.policy(room),
        set: (key, value, room) => strategy.set(key, value, room),
        clear: (key, room) => strategy.clear(key, room),
        save: (name) => strategy.save(name),
        use: (name) => strategy.use(name),
        status: (room) => state.rooms[room]?.summary,
        boost: (name, resource) => requestBoost(state, name, resource)
    };
    const rooms = Object.values(Game.rooms).filter((room) => room.controller?.my);
    const names = rooms.map((room) => room.name);
    const groups = new Map(names.map((name) => [name, []]));
    for (const creep of Object.values(Game.creeps)) {
        const assignment = adopt(creep, names);
        if (assignment) groups.get(assignment.home)?.push(creep);
    }
    const contexts = rooms.map((room) => {
        const memory = (state.rooms[room.name] ||= {});
        return new RoomEconomy(room, groups.get(room.name), strategy.policy(room.name).values, memory);
    });
    const expeditions = new Expeditions(state, contexts);
    const production = new Production(state, contexts);
    for (const ctx of contexts) {
        ctx.defend();
        ctx.planPopulation();
        expeditions.plan(ctx);
        ctx.population.spawn();
    }
    const boostTargets = new Set();
    for (const ctx of contexts) {
        const available =
            Game.cpu.bucket >= ctx.policy.cpuFloor && Game.cpu.getUsed() < Game.cpu.tickLimit * 0.6;
        if (available) for (const name of production.plan(ctx)) boostTargets.add(name);
    }
    for (const ctx of contexts) {
        if (Game.cpu.getUsed() < Game.cpu.tickLimit * 0.65) production.trade(ctx);
        for (const creep of ctx.members) {
            if (creep.spawning || boostTargets.has(creep.name)) continue;
            if (creep.memory.colony.operation) expeditions.run(creep, ctx);
            else ctx.runResident(creep);
        }
        ctx.memory.summary = ctx.summary;
    }
    for (const ctx of contexts) {
        if (Game.cpu.bucket >= ctx.policy.cpuFloor && Game.cpu.getUsed() < Game.cpu.tickLimit * 0.75)
            planCity(ctx);
    }
    if (Game.time % 100 === 0) {
        const pending = new Set(contexts.flatMap((ctx) => ctx.memory.pending.map((req) => req.name)));
        for (const [name, entry] of Object.entries(Memory.creeps || {})) {
            if (!entry?.colony || Game.creeps[name] || pending.has(name)) continue;
            delete entry.colony;
            if (Object.keys(entry).every((key) => key === '_move')) delete Memory.creeps[name];
        }
    }
}

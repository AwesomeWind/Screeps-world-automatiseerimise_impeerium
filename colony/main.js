import { Strategy, colonyMemory } from './policy.js';
import { RoomEconomy } from './room.js';
import { adopt } from './population.js';
import { planCity } from './city.js';
import { Expeditions } from './operations.js';
import { Production, requestBoost } from './industry.js';
import { CpuBudget } from './cpu.js';
import { ClaimLedger } from './claims.js';
import { ShardChannel } from './shard-channel.js';
import { AccountResources } from './account.js';
import { MarketPricing } from './pricing.js';
import { accountItems } from './account-policy.js';

export function loop() {
    const state = colonyMemory();
    const cpu = new CpuBudget(state);
    const controllerAccess = Game.shard?.access !== false;
    const strategy = new Strategy(state.strategy);
    global.Colony = {
        policy: (room) => strategy.policy(room),
        set: (key, value, room) => strategy.set(key, value, room),
        clear: (key, room) => strategy.clear(key, room),
        save: (name) => strategy.save(name),
        use: (name) => strategy.use(name),
        status: (room) => state.rooms[room]?.summary,
        runtime: () => ({
            shard: Game.shard?.name,
            controllerAccess,
            cpu: state.cpuHistory.summary,
            claims: state.claimStatus
        }),
        boost: (name, resource) => requestBoost(state, name, resource)
    };
    const rooms = Object.values(Game.rooms).filter((room) => room.controller?.my);
    const names = rooms.map((room) => room.name);
    const groups = new Map(names.map((name) => [name, []]));
    for (const creep of Object.values(Game.creeps)) {
        const assignment = adopt(creep, names);
        if (assignment) groups.get(assignment.home)?.push(creep);
    }
    const contexts = rooms.map((room) =>
        cpu.measure(
            'rooms',
            () => {
                const memory = (state.rooms[room.name] ||= {});
                return new RoomEconomy(
                    room,
                    groups.get(room.name),
                    strategy.policy(room.name).values,
                    memory,
                    controllerAccess
                );
            },
            room.name
        )
    );
    const channel = typeof InterShardMemory === 'undefined' ? null : new ShardChannel(InterShardMemory);
    const account = new AccountResources(state, cpu, channel, contexts);
    global.Colony.configureAccount = (patch) => account.configure(patch);
    global.Colony.resolveAccount = (id) => account.resolve(id);
    const claims = cpu.measure('claims', () => new ClaimLedger(state, new Set(names), channel));
    const expeditions = cpu.measure('expeditions', () => new Expeditions(state, contexts, claims, cpu));
    const production = new Production(state, contexts);
    const pricing = new MarketPricing(state, production, contexts, account);
    global.Colony.pricing = (resource, options) => pricing.evaluate(resource, options);
    global.Colony.priceRule = (scope, patch) => pricing.configure(scope, patch);
    global.Colony.account = () => {
        const view = account.view();
        view.pricing = Object.fromEntries(accountItems.map((r) => [r, pricing.evaluate(r, {}, view)]));
        return view;
    };
    for (const ctx of contexts) {
        cpu.measure('defense', () => ctx.defend(), ctx.room.name);
        if (ctx.links) cpu.measure('links', () => ctx.links.run(), ctx.room.name);
        cpu.measure('population', () => ctx.planPopulation(), ctx.room.name);
        cpu.measure('expeditions', () => expeditions.plan(ctx), ctx.room.name);
        cpu.measure('population', () => ctx.population.spawn(), ctx.room.name);
    }
    cpu.measure('claims', () => claims.finish(state.operations));
    state.claimStatus = claims.status();
    const boostTargets = new Set();
    for (const ctx of contexts) {
        if (cpu.optional(ctx.policy))
            for (const name of cpu.measure('industry', () => production.plan(ctx), ctx.room.name))
                boostTargets.add(name);
    }
    for (const ctx of contexts) {
        if (cpu.optional(ctx.policy)) cpu.measure('market', () => production.trade(ctx), ctx.room.name);
        cpu.measure(
            'creeps',
            () => {
                for (const creep of ctx.members) {
                    if (creep.spawning || boostTargets.has(creep.name)) continue;
                    if (creep.memory.colony.operation) expeditions.run(creep, ctx);
                    else ctx.runResident(creep);
                }
                ctx.upkeep?.finish();
            },
            ctx.room.name
        );
        ctx.memory.summary = ctx.summary;
    }
    for (const ctx of contexts) {
        if (cpu.optional(ctx.policy, true)) cpu.measure('planning', () => planCity(ctx), ctx.room.name);
    }
    if (Game.time % 100 === 0) {
        const pending = new Set(contexts.flatMap((ctx) => ctx.memory.pending.map((req) => req.name)));
        for (const [name, entry] of Object.entries(Memory.creeps || {})) {
            if (!entry?.colony || Game.creeps[name] || pending.has(name)) continue;
            delete entry.colony;
            if (Object.keys(entry).every((key) => key === '_move')) delete Memory.creeps[name];
        }
    }
    cpu.measure('account', () => {
        try {
            account.run();
        } catch (e) {
            state.accountResources.decision = 'account_error: ' + e.message;
        }
    });
    cpu.finish(rooms.length, state.operations);
}

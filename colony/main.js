import { lifecycleCommand, drainBuilding } from './building-lifecycle.js';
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
import { PortalExpedition } from './portal.js';

export function loop() {
    const state = colonyMemory();
    const cpu = new CpuBudget(state);
    const controllerAccess = Game.shard?.access !== false;
    const strategy = new Strategy(state.strategy);
    global.Colony = {
        policy: (room) => strategy.policy(room),
        save: (name) => strategy.save(name),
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
    const channel = typeof InterShardMemory === 'undefined' ? null : new ShardChannel(InterShardMemory);
    const claims = cpu.measure('claims', () => new ClaimLedger(state, new Set(names), channel));
    const portal = new PortalExpedition(state, channel, strategy);
    // Console changes may arrive after the normal loop has published this tick's order.
    for (const action of ['set', 'clear', 'use']) {
        global.Colony[action] = (...args) => {
            const result = strategy[action](...args);
            if (state.portal?.order) portal.publish();
            return result;
        };
    }
    global.Colony.expansion = (room) => {
        const { values } = strategy.policy(room);
        return {
            focus: values.expansionFocus,
            slots: values.expansionSlots,
            used: claims.supportUsed(),
            establishing: claims.establishing,
            localLimit: values.colonyLimit,
            remoteLimit: values.remoteLimit,
            portalMode: values.portalMode,
            portalShard: values.portalShard,
            portalRoom: values.portalRoom
        };
    };
    global.Colony.crossShard = () => portal.status();
    global.Colony.startCrossShard = (...args) => portal.start(...args);
    global.Colony.cancelCrossShard = (id) => {
        portal.cancel(id);
        portal.publish();
        return portal.status().last;
    };
    portal.receive(claims);
    const groups = new Map(names.map((name) => [name, []]));
    for (const creep of Object.values(Game.creeps)) {
        if (portal.arrivals.has(creep.name) || creep.memory.colony?.portalArrival) continue;
        const assignment = adopt(creep, names);
        if (assignment) groups.get(assignment.home)?.push(creep);
    }
    const contexts = rooms.map((room) =>
        cpu.measure(
            'rooms',
            () => {
                const memory = (state.rooms[room.name] ||= {});
                const { values, specialistsStage } = strategy.policy(room.name);
                const ctx = new RoomEconomy(room, groups.get(room.name), values, memory, controllerAccess);
                ctx.summary.specialistsStage = specialistsStage;
                return ctx;
            },
            room.name
        )
    );
    global.Colony.lifecycle = (name, command) => {
        const ctx = contexts.find((c) => c.room.name === name);
        if (!ctx) throw Error('Owned room required');
        ctx.policy = strategy.policy(name).values;
        return lifecycleCommand(ctx, command);
    };
    const account = new AccountResources(state, cpu, channel, contexts);
    global.Colony.configureAccount = (patch) => account.configure(patch);
    global.Colony.resolveAccount = (id) => account.resolve(id);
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
        drainBuilding(ctx);
        cpu.measure('defense', () => ctx.defend(), ctx.room.name);
        if (ctx.links) cpu.measure('links', () => ctx.links.run(), ctx.room.name);
        cpu.measure('population', () => ctx.planPopulation(), ctx.room.name);
        cpu.measure('expeditions', () => expeditions.plan(ctx), ctx.room.name);
        portal.plan(ctx, cpu);
        cpu.measure('population', () => ctx.population.spawn(), ctx.room.name);
    }
    cpu.measure('claims', () => claims.finish(state.operations));
    state.claimStatus = claims.status();
    portal.publish();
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
                    if (creep.memory.colony.portalMission) portal.outbound(creep);
                    else if (creep.memory.colony.operation) expeditions.run(creep, ctx);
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

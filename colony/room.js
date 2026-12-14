import { RoomTasks } from './room-tasks.js';
import { Freight, act, amount, free, nearest, approachable } from './logistics.js';
import { Population, canServe } from './population.js';
import { EnergyFlow } from './energy-flow.js';
import { WorkerRoads } from './worker-roads.js';
import { offline } from './building-lifecycle.js';
import { roadMode } from './road-removal.js';
import { observeRoadUse } from './road-network.js';
import { Construction } from './construction.js';
import { NewRoomUpkeep } from './upkeep.js';
import { EnergyLinks } from './links.js';
import { repairQuota, runRepairer, runDistributor } from './specialists.js';
import { earlyUpgrade, controllerFeedDepot } from './early-upgrade.js';
import { RoomProgression } from './progression.js';
import { controllerCaretaker } from './controller-care.js';
import { MineralStation } from './mineral-station.js';

// When all owned buildings of a type fit, the controller cannot disable any of them.
function activeBuildings(room, structures) {
    const owned = structures.filter((s) => s.my);
    const totals = new Map();
    for (const { structureType } of owned) totals.set(structureType, (totals.get(structureType) || 0) + 1);
    const level = room.controller.my ? room.controller.level : 0;
    return owned.filter(
        (s) =>
            !s.isActive ||
            totals.get(s.structureType) <= (CONTROLLER_STRUCTURES[s.structureType]?.[level] || 0) ||
            s.isActive()
    );
}

export class RoomEconomy {
    constructor(room, members, policy, memory, controllerAccess) {
        Object.assign(this, { room, members, policy, memory, controllerAccess });
        this.hostiles = room.find(FIND_HOSTILE_CREEPS);
        this.structures = room.find(FIND_STRUCTURES);
        this.owned = activeBuildings(room, this.structures);
        this.ownedByType = new Map();
        for (const s of this.owned) {
            if (!this.ownedByType.has(s.structureType)) this.ownedByType.set(s.structureType, []);
            this.ownedByType.get(s.structureType).push(s);
        }
        this.spawns = this.byType(STRUCTURE_SPAWN);
        this.sources = room.find(FIND_SOURCES);
        this.minerals = room.find(FIND_MINERALS);
        this.sites = room.find(FIND_MY_CONSTRUCTION_SITES);
        this.bins = this.structures.filter(
            (s) => s.structureType === STRUCTURE_CONTAINER && !offline(this, s)
        );
        this.loose = [
            ...room.find(FIND_DROPPED_RESOURCES),
            ...room.find(FIND_TOMBSTONES),
            ...room.find(FIND_RUINS)
        ];
        this.stock = [room.storage, room.terminal].filter((s) => this.owned.includes(s) && !offline(this, s));
        this.energy = this.stock.reduce((n, s) => n + amount(s), 0);
        this.freight = new Freight(room, members);
        this.population = new Population(this);
        this.summary = { tick: Game.time, energy: this.energy, controllerAccess };
        this.construction = new Construction(this);
        observeRoadUse(this);
        if (this.spawns.length && !room.storage && room.controller.level >= 2 && room.controller.level <= 3)
            this.roads = new WorkerRoads(this);
        if (this.roads && !this.construction.alert) this.upkeep = new NewRoomUpkeep(this);
        if (room.controller.level >= 5 && this.stock.includes(room.storage))
            this.links = new EnergyLinks(this);
        this.flow = new EnergyFlow(this);
        this.roads?.closeWindow();
        if (!controllerAccess) this.summary.controllerBlock = 'controller_access_required';
        this.assess();
        if (room.controller.level >= 6 && this.minerals.length)
            this.mineralStation = new MineralStation(this, this.minerals[0]);
        this.progress = new RoomProgression(this);
        this.flow.planRecovery();
        this.controllerDepot = controllerFeedDepot(this);
        this.early = earlyUpgrade(this);
        this.caretaker = controllerCaretaker(this);
        if (policy.localTasks === 'active') new RoomTasks(this);
        else if (
            this.memory.localTasks?.claims &&
            (Object.keys(this.memory.localTasks.claims).length ||
                Object.keys(this.memory.localTasks.work).length)
        ) {
            this.memory.localTasks.claims = {};
            this.memory.localTasks.work = {};
        }
        if (!this.spawns.length) {
            const site = this.sites.find((s) => s.structureType === STRUCTURE_SPAWN);
            const present = room
                .find(FIND_MY_CREEPS)
                .filter((c) => !c.spawning && canServe(c, 'pioneer')).length;
            this.summary.bootstrap = {
                workersPresent: present,
                enRoute: 0,
                sponsor: null,
                downgradeIn: room.controller.ticksToDowngrade,
                spawnProgress: site?.progress ?? null,
                spawnTotal: site?.progressTotal ?? null
            };
            if (!this.hostiles.length)
                this.summary.reason = present ? 'bootstrap_workers_present' : 'awaiting_bootstrap_worker';
        }
    }
    byType(type) {
        return (this.ownedByType.get(type) || []).filter((s) => !offline(this, s));
    }
    industrialStock(res) {
        // Game stores are a tick snapshot, including material in transit between production buildings.
        this.stockTotals ||= new Map();
        if (!this.stockTotals.has(res)) {
            this.industryStores ||= [
                ...this.stock,
                ...this.byType(STRUCTURE_LAB),
                ...this.byType(STRUCTURE_FACTORY),
                ...this.members.filter((c) => c.room.name === this.room.name && !c.memory.colony.operation)
            ];
            this.stockTotals.set(
                res,
                this.industryStores.reduce((sum, s) => sum + amount(s, res), 0)
            );
        }
        return this.stockTotals.get(res);
    }
    residents(role) {
        return this.members.filter(
            (c) =>
                !c.spawning &&
                !c.memory.colony.operation &&
                c.memory.colony.role === role &&
                canServe(c, role)
        );
    }
    assess() {
        const { room, memory, summary } = this;
        const miners = this.residents('miner');
        const workers = this.residents('worker');
        const carriers = this.residents('hauler');
        const harvest = [...miners, ...workers].some((c) => c.getActiveBodyparts(WORK) > 0);
        const transport =
            carriers.some((c) => c.getActiveBodyparts(CARRY) > 0) || !!this.links?.distributor();
        const short = !harvest || !transport || !this.spawns.length;
        const stocked = this.energy >= this.policy.reserveEnergy;
        if (this.spawns.some((s) => !s.spawning)) memory.busySince = null;
        else if (memory.busySince == null) memory.busySince = Game.time;
        const congested = memory.busySince != null && Game.time - memory.busySince >= 30;
        const backlog = this.loose.reduce(
            (n, o) => n + (o.resourceType === RESOURCE_ENERGY ? o.amount : 0),
            0
        );
        const carry = carriers.reduce((n, c) => n + c.getActiveBodyparts(CARRY) * 50, 0);
        const haulShort =
            this.flow.fields.some((f) => f.stats.pressure) ||
            (room.energyAvailable < room.energyCapacityAvailable * 0.5 && backlog > Math.max(200, carry * 3));
        const last = memory.energySample;
        if (last && last.energy - this.energy > Math.max(500, this.policy.reserveEnergy * 0.1))
            memory.drainUntil = Game.time + 25;
        if (!last || Game.time - last.tick >= 25)
            memory.energySample = { tick: Game.time, energy: this.energy };
        const draining = Game.time < (memory.drainUntil || 0);
        if (short || this.hostiles.length || !stocked || congested || haulShort || draining)
            memory.surplusSince = null;
        else if (memory.surplusSince == null) memory.surplusSince = Game.time;
        if (short) memory.healthySince = null;
        else if (memory.healthySince == null) memory.healthySince = Game.time;
        summary.health = this.hostiles.length
            ? 'threatened'
            : short || Game.time - memory.healthySince < 10
              ? 'recovering'
              : 'stable';
        summary.phase = !this.spawns.length
            ? 'outpost'
            : !room.storage
              ? 'bootstrap'
              : !room.terminal
                ? 'storage'
                : 'industrial';
        this.canInvest =
            summary.health === 'stable' &&
            memory.surplusSince != null &&
            Game.time - memory.surplusSince >= 25;
        summary.canInvest = this.canInvest;
        if (this.hostiles.length) summary.reason = 'hostiles';
        else if (!harvest) summary.reason = 'missing_harvest';
        else if (!transport) summary.reason = 'missing_haul';
        else if (!this.spawns.length) summary.reason = 'missing_spawn';
        else if (!stocked) summary.reason = 'below_reserve';
        else if (congested) summary.reason = 'spawn_saturated';
        else if (haulShort) summary.reason = 'haul_backlog';
        else if (draining) summary.reason = 'reserves_falling';
        else summary.reason = this.canInvest ? 'sustained_surplus' : 'confirming_surplus';
    }
    planPopulation() {
        const { population: p, policy } = this;
        const noWork = !this.residents('worker').length && !this.residents('miner').length;
        const workerOptions = this.workerBody();
        const localBootstrap =
            noWork &&
            this.progress.goal !== 'defend' &&
            this.room.controller.level === 1 &&
            this.room.energyAvailable >= 300 &&
            this.spawns.some(
                (sp) =>
                    sp.pos.getRangeTo(this.room.controller) <= 8 &&
                    this.sources.some((s) => s.pos.getRangeTo(sp) <= 4)
            );
        p.need(
            'worker',
            1,
            noWork ? 110 : 91,
            'bootstrap_and_controller',
            localBootstrap ? { bodyProfile: 'local_starter' } : noWork ? {} : workerOptions
        );
        const provenSources = this.sources.filter((s) => this.links?.proven(s));
        const linked = provenSources.length;
        if (this.summary.links) this.summary.links.proven = provenSources.map(source => source.id);
        const staffedHub = !!this.links?.distributorProven();
        const selfSupplied =
            staffedHub &&
            linked > 0 &&
            linked === this.sources.length &&
            this.room.energyAvailable >= 300 &&
            !this.construction.alert;
        if (!selfSupplied) p.need('hauler', 1, 100, 'restore_delivery');
        if (
            this.links?.station &&
            this.links.routes.size &&
            this.summary.health === 'stable' &&
            !this.construction.alert &&
            this.energy >= policy.reserveEnergy
        )
            p.need('distributor', 1, 72, 'link_distribution');
        if (this.hostiles.length || policy.defenders > 1)
            p.need('guard', policy.defenders, this.hostiles.length ? 98 : 55, 'room_defense');
        for (const field of this.flow.fields) {
            const { source, stats } = field;
            const old = this.residents('miner').find((c) => !c.memory.colony.source);
            if (old) old.memory.colony.source = source.id;
            const clearsField =
                stats.lastTrip &&
                Game.time - stats.lastTrip.tick <= 300 &&
                !stats.pressure &&
                field.available < 500;
            const underMined =
                stats.beforeRefill &&
                Game.time - stats.beforeRefill.tick <= 300 &&
                stats.beforeRefill.energy > source.energyCapacity / 5;
            const assignment = { source: source.id };
            if (underMined && clearsField) assignment.bodyProfile = 'source_miner';
            const linkedSource = this.links?.routes.has(source.id);
            if (linkedSource) {
                assignment.bodyProfile = 'source_miner';
                assignment.workTarget = Math.min(5, Math.ceil((source.energyCapacity || 3000) / 600));
                const miners = this.residents('miner').filter((c) => c.memory.colony.source === source.id);
                if (
                    this.room.energyAvailable >= 100 + 100 * assignment.workTarget &&
                    miners.length &&
                    miners.reduce((n, c) => n + c.getActiveBodyparts(WORK), 0) < assignment.workTarget &&
                    miners.length === 1 &&
                    miners[0].getActiveBodyparts(CARRY) > 0 &&
                    free(this.room.storage, RESOURCE_ENERGY) > 0
                ) {
                    assignment.minWork = assignment.workTarget;
                    assignment.relieves = miners[0].name;
                }
            }
            p.need(
                'miner',
                1,
                linkedSource ? 92 : 85,
                linkedSource ? 'link_source_income' : 'source_income',
                assignment
            );
            if (!linkedSource && assignment.bodyProfile && this.flow.hasTwoMiningPositions(field)) {
                const assigned = this.residents('miner').filter((c) => c.memory.colony.source === source.id);
                const work = assigned.reduce((sum, c) => sum + c.getActiveBodyparts(WORK), 0);
                const gap = Math.ceil(source.energyCapacity / 300 / 2) - work;
                if (assigned.length === 1 && gap > 0)
                    p.need('miner', 2, 61, 'unused_source_energy', { ...assignment, workTarget: gap });
            }
        }
        const repair = repairQuota(this);
        const workerTarget = Math.max(1, policy.workers - Number(repair));
        if (this.controllerAccess || this.sites.length || this.repairTargets().length)
            p.need('worker', workerTarget, 65, 'construction_and_upgrade', workerOptions);
        if (repair && this.residents('worker').filter((c) => c.ticksToLive > 60).length <= workerTarget)
            p.need('repairer', 1, 64, 'maintenance_backlog');
        const carriers = Math.max(
            Number(!selfSupplied),
            this.sources.length - linked + Number(!!linked && !staffedHub)
        );
        p.need('hauler', carriers, 68, 'carry_capacity');
        const recovery = this.flow.recovery;
        const extras = recovery?.detouring ? 0 : this.flow.extraHaulers();
        const throughput = this.links?.carrierFloor() || 0;
        const steadyHaulers = recovery?.ground ? recovery.ground + Number(!!this.early?.feeder) : 0;
        const groundForEnergy = Math.max(throughput, carriers + extras, steadyHaulers);
        const energyHaulers = Math.max(groundForEnergy, Number(!!this.controllerDepot));
        const batchTransport = this.memory.productionBatch?.active && this.canInvest &&
            this.stock.includes(this.room.terminal) && policy.industry && policy.trade &&
            (policy.productionMode === 'active' || policy.productionMode === 'once');
        const dedicatedHaulers = Number(!!this.controllerDepot) + Number(!!batchTransport);
        const groundHaulers = Math.max(energyHaulers, dedicatedHaulers);
        if (policy.specialists)
            this.summary.specialists = {
                provenSources: linked,
                distributor: this.links?.distributor()?.name,
                handoff: selfSupplied,
                warehouseProven: staffedHub,
                spawnEnergy: this.room.energyAvailable,
                controllerLink: this.links?.controller?.id,
                workers: workerTarget,
                repairers: Number(repair),
                groundHaulers
            };
        if (recovery?.bulk || recovery?.ground)
            p.need('hauler', 1, 67, recovery.bulk ? 'recover_field_transport' : 'maintain_field_transport', {
                bodyProfile: 'bulk_hauler', minCarry: 10
            });
        if (groundHaulers > carriers)
            p.need(
                'hauler',
                groundHaulers,
                67,
                groundHaulers > energyHaulers ? 'production_batch_transport' : !groundForEnergy ? 'controller_supply' :
                    extras ? 'field_backlog' : 'ground_round_trip',
                recovery?.bulk ? { bodyProfile: 'bulk_hauler' } : undefined
            );
        if (this.linkTrimDrain) p.need('hauler', 1, 46, 'drain_surplus_link', { bodyProfile: 'emergency_hauler' });
        const mineral = this.minerals[0];
        if (this.mineralStation) this.mineralStation.plan();
        else if (
            policy.industry &&
            this.canInvest &&
            mineral?.mineralAmount &&
            this.byType(STRUCTURE_EXTRACTOR).length &&
            this.stock.some((s) => free(s, mineral.mineralType) > 1000)
        ) {
            p.need('driller', 1, 40, 'mineral_extraction');
        }
    }
    workerBody() {
        if (this.summary.health !== 'stable' || !this.residents('hauler').length) return {};
        const supply = this.flow.state.lastWindow;
        const hasSpecialist = this.members.some(
            (c) =>
                c.memory.colony.role === 'worker' &&
                !c.memory.colony.operation &&
                (c.spawning || c.ticksToLive > 65) &&
                c.getActiveBodyparts(WORK) > 3
        );
        if (
            !hasSpecialist &&
            this.stock.includes(this.room.storage) &&
            this.room.energyAvailable >= 1050 &&
            this.sites.some((s) => s.structureType !== STRUCTURE_ROAD) &&
            supply?.stockIn > 0 &&
            this.sources.every((s) => this.residents('miner').some((c) => c.memory.colony.source === s.id)) &&
            (this.energy >= this.policy.reserveEnergy ||
                (this.energy >= this.policy.reserveEnergy * 0.75 && supply.netStock > 0))
        )
            return { bodyProfile: 'hub_worker' };
        if (
            !this.room.storage &&
            this.room.energyCapacityAvailable >= 500 &&
            this.sources.some(
                (s) =>
                    s.pos.getRangeTo(this.room.controller) > 8 ||
                    this.sites.some((t) => s.pos.getRangeTo(t) > 8)
            )
        )
            return { bodyProfile: 'travel_worker' };
        return {};
    }
    defend() {
        const towers = this.byType(STRUCTURE_TOWER);
        this.protectLastSpawn(towers);
        for (const tower of towers) {
            const enemy = nearest(tower, this.hostiles);
            if (enemy) tower.attack(enemy);
            else {
                const injured = nearest(
                    tower,
                    this.members.filter((c) => c.room.name === this.room.name && c.hits < c.hitsMax)
                );
                if (injured) tower.heal(injured);
                else if (amount(tower) >= TOWER_CAPACITY / 2) {
                    const target = this.urgentRepair(tower);
                    if (target) tower.repair(target);
                }
            }
        }
    }
    protectLastSpawn(towers) {
        const ctrl = this.room.controller;
        if (
            this.spawns.length !== 1 ||
            !this.hostiles.length ||
            !ctrl.safeModeAvailable ||
            ctrl.safeMode ||
            ctrl.safeModeCooldown ||
            ctrl.upgradeBlocked ||
            this.policy.protectLastSpawn === false
        ) {
            delete this.memory.spawnDefense;
            return;
        }
        const spawn = this.spawns[0];
        const previous = this.memory.spawnDefense;
        this.memory.spawnDefense = { id: spawn.id, hits: spawn.hits, tick: Game.time };
        const damage =
            previous?.id === spawn.id && previous.tick === Game.time - 1
                ? Math.max(0, previous.hits - spawn.hits)
                : 0;
        let incoming = 0;
        for (const hostile of this.hostiles) {
            const range = spawn.pos.getRangeTo(hostile);
            if (range > 3) continue;
            let melee = 0,
                ranged = 0,
                dismantle = 0;
            for (const p of hostile.body || []) {
                if (!p.hits) continue;
                const boost = p.boost && BOOSTS[p.type]?.[p.boost];
                if (p.type === ATTACK && range <= 1) melee += ATTACK_POWER * (boost?.attack || 1);
                if (p.type === WORK && range <= 1) dismantle += DISMANTLE_POWER * (boost?.dismantle || 1);
                if (p.type === RANGED_ATTACK) ranged += RANGED_ATTACK_POWER * (boost?.rangedAttack || 1);
            }
            incoming += Math.max(melee, dismantle) + ranged;
        }
        if (!incoming) return;
        const cover = this.byType(STRUCTURE_RAMPART).find((r) => spawn.pos.getRangeTo(r) === 0);
        const exposedHits = spawn.hits + (cover?.hits || 0);
        if (
            exposedHits <= incoming ||
            (damage && (!towers.some((t) => amount(t) >= TOWER_ENERGY_COST) || exposedHits <= damage * 3))
        ) {
            this.summary.spawnDefense = { spawn: spawn.id, damage, incoming, code: ctrl.activateSafeMode() };
        }
    }
    emergencyUpgrader() {
        const ctrl = this.room.controller;
        if (!this.controllerAccess || ctrl.level >= 8 || ctrl.upgradeBlocked || ctrl.ticksToDowngrade > 250)
            return;
        const local = this.members.filter(
            (c) =>
                c.room.name === this.room.name &&
                !c.spawning &&
                !c.memory.colony.operation &&
                c.getActiveBodyparts(WORK) &&
                c.getActiveBodyparts(CARRY) &&
                c.getActiveBodyparts(MOVE) &&
                approachable(c, ctrl)
        );
        if (local.some((c) => ['worker', 'pioneer'].includes(c.memory.colony.role))) return;
        const candidates = local.filter(
            (c) =>
                ['miner', 'driller'].includes(c.memory.colony.role) &&
                (amount(c) || free(c)) &&
                c.ticksToLive > c.pos.getRangeTo(ctrl) &&
                (!this.hostiles.length ||
                    (amount(c) &&
                        c.pos.getRangeTo(ctrl) <= 3 &&
                        this.hostiles.every((h) => c.pos.getRangeTo(h) > 4)))
        );
        return (
            nearest(
                ctrl,
                candidates.filter((c) => amount(c))
            ) || nearest(ctrl, candidates)
        );
    }
    supplies(res) {
        return [
            ...this.loose.filter((o) => o.resourceType === res || amount(o, res) > 0),
            ...this.bins,
            ...this.stock
        ].filter((o) => this.freight.supply(o, res) > 0);
    }
    fillTarget(creep, res = RESOURCE_ENERGY) {
        // Candidate membership is immutable for the tick. Capacity reservations are not.
        this.spawningSinks ||= this.owned.filter(
            (s) => s.structureType === STRUCTURE_SPAWN || s.structureType === STRUCTURE_EXTENSION
        );
        const towers = this.ownedByType.get(STRUCTURE_TOWER) || [];
        const candidates = (this.refillCandidates ||= new Map());
        if (!candidates.has(res))
            candidates.set(res, {
                spawns: this.spawningSinks.filter((s) => free(s, res) > 0),
                towers: towers.filter((s) => free(s, res) > 0)
            });
        const group = candidates.get(res);
        const fill = (objects) =>
            nearest(creep, objects, (s) => !offline(this, s) && this.freight.space(s, res) > 0);
        return (this.hostiles.length && fill(group.towers)) || fill(group.spawns) || fill(group.towers);
    }
    gather(creep, canMine = true) {
        const from = nearest(creep, this.supplies(RESOURCE_ENERGY));
        if (from) return this.freight.collect(creep, from, RESOURCE_ENERGY);
        if (canMine)
            act(
                creep,
                'harvest',
                nearest(
                    creep,
                    this.sources.filter((s) => s.energy > 0)
                )
            );
    }
    worker(creep) {
        const mem = creep.memory.colony;
        const mineral = Object.keys(creep.store).find(
            (res) => res !== RESOURCE_ENERGY && amount(creep, res) > 0
        );
        if (mineral) {
            const stores = [...this.stock, ...this.bins].filter((s) => free(s, mineral) > 0);
            const sink = nearest(
                creep,
                stores.filter((s) => this.freight.space(s, mineral) > 0)
            );
            if (sink) return this.freight.deliver(creep, sink, mineral);
            if (!stores.length && !amount(creep) && !free(creep, RESOURCE_ENERGY)) return creep.drop(mineral);
            if (!amount(creep) && !free(creep, RESOURCE_ENERGY)) return;
        }
        if (this.caretaker === creep) {
            if (amount(creep)) return act(creep, 'upgradeController', this.room.controller);
            return this.links?.supplyController(creep) || this.gather(creep);
        }
        const stationed = this.early?.worker === creep;
        if (this.progress.divertToStorage(creep)) return;
        if (this.early?.canWorkHere(creep) && amount(creep)) {
            mem.working = true;
            delete mem.upgradeWait;
        }
        if (!amount(creep)) {
            mem.working = false;
            if (this.early?.waitForFuel(creep)) return;
        }
        if (
            !free(creep, RESOURCE_ENERGY) ||
            (amount(creep) && !this.sources.some((s) => s.energy) && !this.supplies(RESOURCE_ENERGY).length)
        )
            mem.working = true;
        if (!mem.working) return this.gather(creep);
        const ctrl = this.room.controller;
        const maintaining = this.roads?.keepController(creep);
        const rescue =
            ctrl.ticksToDowngrade < 3000 && (ctrl.level < 8 || (!this.caretaker && !this.hostiles.length));
        if (this.controllerAccess && !ctrl.upgradeBlocked && (rescue || maintaining))
            return act(creep, 'upgradeController', ctrl);
        const hasEnergy = () =>
            this.stock.some((s) => this.freight.supply(s, RESOURCE_ENERGY) > 0) ||
            this.supplies(RESOURCE_ENERGY).length > 0;
        if (
            this.summary.health !== 'stable' ||
            (!this.residents('hauler').length && !this.links?.distributor()) ||
            !hasEnergy()
        ) {
            const target = this.fillTarget(creep);
            if (target && this.freight.deliver(creep, target, RESOURCE_ENERGY)) return;
        }
        const urgentRepair =
            this.roads?.enabled && mem.role === 'worker'
                ? this.roads.urgentRepair(creep)
                : this.urgentRepair(creep);
        if (urgentRepair) return act(creep, 'repair', urgentRepair);
        const spawnSite = nearest(
            creep,
            this.sites.filter((s) => s.structureType === STRUCTURE_SPAWN)
        );
        if (spawnSite && !this.spawns.length) return act(creep, 'build', spawnSite);
        if (stationed && !ctrl.upgradeBlocked) return act(creep, 'upgradeController', ctrl);
        if (this.controllerAccess && ctrl.level === 1 && this.spawns.length)
            return act(creep, 'upgradeController', ctrl);
        if (this.tasks?.work(creep)) return;
        const site = this.construction.siteFor(creep);
        if (site) return act(creep, 'build', site);
        if (this.upkeep && mem.role === 'worker' && !mem.operation && mem.home === this.room.name) {
            this.upkeep.available.add(creep);
            return;
        }
        const broken = nearest(
            creep,
            this.repairTargets().filter((s) => this.construction.maintain(s))
        );
        if (broken) return act(creep, 'repair', broken);
        if (this.controllerAccess && !ctrl.upgradeBlocked && (ctrl.level < 8 || !this.hostiles.length))
            return act(creep, 'upgradeController', ctrl);
    }
    repairTargets() {
        return (this.repairs ||= this.structures.filter(
            (s) =>
                (s.my || [STRUCTURE_CONTAINER, STRUCTURE_ROAD].includes(s.structureType)) &&
                s.hits < this.repairGoal(s)
        ));
    }
    repairGoal(s) {
        if (
            this.memory.lifecycle?.retired[s.id] &&
            !this.construction.alert &&
            !(
                s.structureType === STRUCTURE_RAMPART &&
                this.structures.some((o) => o !== s && o.my && o.pos.x === s.pos.x && o.pos.y === s.pos.y)
            )
        )
            return 0;
        if (
            s.structureType === STRUCTURE_ROAD &&
            roadMode(this.policy) === 'decay' &&
            !this.construction.alert
        ) {
            const k = s.pos.x * 50 + s.pos.y,
                audit = this.memory.roadAudit;
            if (
                audit?.lastTick === Game.time &&
                audit.retiring?.includes(k) &&
                Game.time - audit.lastUse[k] >= 3000 &&
                !this.room.find(FIND_MY_CREEPS).some((c) => c.pos.getRangeTo(s) === 0)
            ) {
                if (this.intactNetwork == null) {
                    const roads = new Set(
                        this.structures
                            .filter((o) => o.structureType === STRUCTURE_ROAD)
                            .map((o) => o.pos.x * 50 + o.pos.y)
                    );
                    this.intactNetwork = this.memory.network.protectedTiles.every((n) => roads.has(n));
                }
                if (this.intactNetwork) return 0;
            }
        }
        if (s.structureType === STRUCTURE_RAMPART) {
            if (this.construction.skipRampartMaintenance(s)) return 0;
            let target = 50000;
            if (this.policy.criticalRampartHits > target && this.energy >= this.policy.reserveEnergy) {
                const covered = this.construction.coveredAsset(s.pos);
                if (covered === STRUCTURE_SPAWN || covered === STRUCTURE_STORAGE)
                    target = this.policy.criticalRampartHits;
            }
            return Math.min(s.hitsMax * 0.65, target);
        }
        return Math.min(s.hitsMax * 0.65, s.structureType === STRUCTURE_WALL ? 50000 : Infinity);
    }
    urgentRepair(creep) {
        const candidates = (this.decaying ||= this.repairTargets().filter((s) => {
            if (!Number.isFinite(s.ticksToDecay)) return false;
            let loss;
            switch (s.structureType) {
                case STRUCTURE_CONTAINER:
                    loss = CONTAINER_DECAY;
                    break;
                case STRUCTURE_RAMPART:
                    loss = RAMPART_DECAY_AMOUNT;
                    break;
                case STRUCTURE_ROAD: {
                    const terrain = this.room.getTerrain().get(s.pos.x, s.pos.y);
                    loss =
                        ROAD_DECAY_AMOUNT *
                        (terrain & TERRAIN_MASK_SWAMP
                            ? CONSTRUCTION_COST_ROAD_SWAMP_RATIO
                            : terrain & TERRAIN_MASK_WALL
                              ? CONSTRUCTION_COST_ROAD_WALL_RATIO
                              : 1);
                    break;
                }
                default:
                    return false;
            }
            return s.hits <= loss;
        }));
        return nearest(
            creep,
            candidates.filter((s) => s.ticksToDecay <= 50 + 2 * creep.pos.getRangeTo(s))
        );
    }
    hauler(creep) {
        const res = Object.keys(creep.store).find((k) => amount(creep, k) > 0);
        if (!res) delete creep.memory.colony.fieldTrip;
        if (this.links?.unload(creep)) {
            this.tasks?.release(creep.name);
            return;
        }
        if (
            this.tasks?.state.claims[creep.name] &&
            res === RESOURCE_ENERGY &&
            this.early &&
            creep.pos.getRangeTo(this.room.controller) <= 4 &&
            this.early.supply(creep)
        ) {
            this.tasks.release(creep.name);
            return;
        }
        if (this.tasks?.resumeHaul(creep)) return;
        const urgent = this.fillTarget(creep);
        if (res === RESOURCE_ENERGY && urgent && this.flow.deliver(creep, urgent)) return;
        if (!res && urgent) {
            // An adjacent warehouse can refill the spawn immediately. Otherwise drain field supply.
            const from = nearest(creep, this.supplies(RESOURCE_ENERGY));
            if ((!from || this.flow.nearField(from, 2)) && this.flow.collect(creep)) return;
            if (from && this.freight.collect(creep, from, RESOURCE_ENERGY)) return;
        }
        if (this.early?.supply(creep)) return;
        if (res === RESOURCE_ENERGY && creep.memory.colony.fieldTrip) {
            const sink =
                this.stock.find((s) => this.freight.space(s, res) > 0 && approachable(creep, s)) ||
                this.flow.workSink(creep);
            if (this.flow.deliver(creep, sink)) return;
            if (!this.stock.length) return this.flow.stageCargo(creep);
        }
        if (this.freight.industrialJob(creep)) return;
        if (!res && this.tasks?.startHaul(creep)) return;
        if (res) {
            const dest =
                this.stock.find((s) => approachable(creep, s) && this.freight.space(s, res) > 0) ||
                (res === RESOURCE_ENERGY
                    ? this.flow.workSink(creep)
                    : nearest(
                          creep,
                          this.bins.filter((s) => this.freight.space(s, res) > 0)
                      ));
            if (dest) this.freight.deliver(creep, dest, res);
        } else {
            if (
                (this.stock.some((s) => this.freight.space(s, RESOURCE_ENERGY) > 0) ||
                    this.flow.workSink(creep) ||
                    (!this.stock.length &&
                        this.residents('worker').length &&
                        this.flow.fields.some((f) => f.stats.pressure))) &&
                this.flow.collect(creep)
            )
                return;
            const source = nearest(
                creep,
                [...this.loose, ...this.bins].filter((s) => {
                    const r = s.resourceType || Object.keys(s.store || {}).find((k) => amount(s, k) > 0);
                    return r && this.freight.supply(s, r) > 0 && (this.stock.length || urgent);
                })
            );
            if (source)
                this.freight.collect(
                    creep,
                    source,
                    source.resourceType || Object.keys(source.store).find((k) => amount(source, k) > 0)
                );
        }
    }
    // Keep one home duty for the entire recall: collect from the field and deliver to the warehouse.
    recalledTransport(creep) {
        const cargo = Object.keys(creep.store).find((res) => amount(creep, res) > 0);
        if (cargo) {
            const sink =
                (cargo === RESOURCE_ENERGY && this.fillTarget(creep)) ||
                this.stock.find((s) => approachable(creep, s) && this.freight.space(s, cargo) > 0);
            if (sink && this.freight.deliver(creep, sink, cargo)) return;
        } else if (free(creep, RESOURCE_ENERGY) > 0) {
            const from = nearest(
                creep,
                [...this.loose, ...this.bins].filter(
                    (o) =>
                        (o.resourceType === RESOURCE_ENERGY || amount(o) > 0) &&
                        this.freight.supply(o, RESOURCE_ENERGY) > 0
                )
            );
            if (from && this.freight.collect(creep, from, RESOURCE_ENERGY)) return;
        }
        this.clearStockAccess(creep);
    }
    clearStockAccess(creep) {
        if (!this.stock.some((s) => creep.pos.getRangeTo(s) <= 1)) return;
        const candidates = [];
        for (let x = Math.max(1, creep.pos.x - 3); x <= Math.min(48, creep.pos.x + 3); x++) {
            for (let y = Math.max(1, creep.pos.y - 3); y <= Math.min(48, creep.pos.y + 3); y++) {
                const p = new RoomPosition(x, y, this.room.name);
                if (this.stock.every((s) => p.getRangeTo(s) > 1)) candidates.push(p);
            }
        }
        const park = creep.pos.findClosestByPath(candidates, { range: 0, ignoreCreeps: false });
        if (park) creep.moveTo(park, { range: 0, maxRooms: 1, reusePath: 3 });
    }
    miner(creep, mineral = false) {
        const source = mineral
            ? this.minerals[0]
            : Game.getObjectById(creep.memory.colony.source) || this.sources[0];
        if (!source) return;
        if (!mineral && (creep.memory.colony.yieldTick === Game.time || this.links?.handover(creep, source)))
            return;
        const res = mineral ? source.mineralType : RESOURCE_ENERGY;
        const extractor = mineral && this.byType(STRUCTURE_EXTRACTOR)[0];
        if (mineral && (!extractor || !this.policy.industry || !this.canInvest || !source.mineralAmount)) {
            if (amount(creep, res)) this.hauler(creep);
            return;
        }
        if (amount(creep, res) > 0 && free(creep, res) < creep.getActiveBodyparts(WORK) * (mineral ? 1 : 2)) {
            if (!mineral && this.links?.feed(creep, source)) return;
            const nearby = this.bins.filter((b) => b.pos.getRangeTo(source) <= 2);
            const bin = nearest(
                creep,
                nearby.filter((b) => this.freight.space(b, res) > 0)
            );
            if (!mineral && !bin && nearby.length) return;
            if (bin) this.freight.deliver(creep, bin, res);
            else creep.drop(res);
            if (
                !mineral &&
                source.energy > 0 &&
                creep.pos.getRangeTo(source) <= 1 &&
                (!bin || (creep.memory.colony.task?.result === OK && creep.pos.getRangeTo(bin) <= 1))
            )
                creep.harvest(source);
        } else if (!mineral || !extractor.cooldown) act(creep, 'harvest', source);
    }
    guard(creep, enemy) {
        if (creep.getActiveBodyparts(HEAL) && creep.hits < creep.hitsMax) creep.heal(creep);
        if (enemy) act(creep, creep.getActiveBodyparts(RANGED_ATTACK) ? 'rangedAttack' : 'attack', enemy);
    }
    runResident(creep) {
        if (creep.room.name !== this.room.name)
            return creep.moveTo(new RoomPosition(25, 25, this.room.name), { reusePath: 15, range: 15 });
        if (this.rescueWorker === undefined) this.rescueWorker = this.emergencyUpgrader() || null;
        if (creep === this.rescueWorker) {
            this.summary.emergencyUpgrader = creep.name;
            return amount(creep)
                ? act(creep, 'upgradeController', this.room.controller)
                : this.links?.supplyController(creep) || this.gather(creep);
        }
        switch (creep.memory.colony.role) {
            case 'worker':
                if (this.roads) {
                    this.worker(creep);
                    if (!this.upkeep?.available.has(creep)) this.roads.observe(creep);
                    return;
                }
                return this.worker(creep);
            case 'pioneer':
                return this.worker(creep);
            case 'miner':
                return this.miner(creep);
            case 'driller':
                return this.mineralStation?.usesFixedStand()
                    ? this.mineralStation.releaseDriller(creep)
                    : this.miner(creep, true);
            case 'mineralMiner':
                return this.mineralStation?.runMiner(creep);
            case 'mineralHauler':
                return this.mineralStation ? this.mineralStation.runHauler(creep) : this.hauler(creep);
            case 'distributor':
                return runDistributor(this, creep);
            case 'repairer':
                return runRepairer(this, creep);
            case 'hauler':
            case 'courier':
                return this.hauler(creep);
            case 'guard':
            case 'raider':
                return this.guard(creep, nearest(creep, this.hostiles));
        }
    }
}

import { amount, approachable } from './logistics.js';

// One successful upgrade tick restores the same downgrade time regardless of how many workers upgrade.
export function controllerCaretaker(ctx) {
    const ctrl = ctx.room.controller;
    const memory = ctx.memory;
    if (ctrl.level !== 8) {
        delete memory.controllerCare;
        return;
    }
    const saved = (memory.controllerCare ||= {});
    const left = ctrl.ticksToDowngrade;
    const safeFloor = CONTROLLER_DOWNGRADE[8] / 2 - CONTROLLER_DOWNGRADE_SAFEMODE_THRESHOLD;
    if (ctx.hostiles.length) saved.lastThreat = Game.time;
    const recentThreat = Game.time - saved.lastThreat <= CREEP_LIFE_TIME;
    const window = ctx.flow.state.lastWindow;
    const fresh = window && Game.time - window.end < 300 && window.end - window.start === 300;
    const fallingIncome =
        fresh &&
        (ctx.energy < ctx.policy.reserveEnergy || window.netStock < 0) &&
        (window.harvested < window.previousHarvested / 2 ||
            window.stockIn < window.previousStockIn / 2 ||
            (window.netStock < 0 && window.stockIn < window.stockOut / 2));
    const local = (c) => c.room.name === ctx.room.name;
    const missingSupply =
        !ctx.residents('miner').some(local) ||
        (!ctx.residents('hauler').some(local) && !ctx.links?.distributor());
    const reason = recentThreat
        ? 'recent_attack'
        : fallingIncome
          ? 'income_loss'
          : missingSupply
            ? 'missing_supply_role'
            : 'routine';
    const startAt = safeFloor + (reason === 'routine' ? 10000 : 30000);
    if (left <= startAt) saved.target = Math.max(saved.target || 0, startAt + 5000);
    if (left >= saved.target) delete saved.target;
    const report = (ctx.summary.controllerCare = {
        remaining: left,
        startAt,
        target: saved.target ?? startAt + 5000,
        reason,
        state: 'standby'
    });
    if (!saved.target) {
        delete saved.worker;
        delete saved.checkAt;
        delete saved.deadline;
        return;
    }
    const underAttack = ctx.hostiles.length > 0;
    if (!ctx.controllerAccess || ctrl.upgradeBlocked || (underAttack && left > 3000)) {
        report.state = !ctx.controllerAccess
            ? 'no_access'
            : ctrl.upgradeBlocked
              ? 'upgrade_blocked'
              : 'under_attack';
        return;
    }
    const workers = ctx.residents('worker').filter(local);
    if (
        workers.length === 1 &&
        missingSupply &&
        ctx.room.energyAvailable < 300 &&
        ctx.energy < 300 &&
        left > 3000
    ) {
        report.state = 'restoring_spawn';
        return;
    }
    const available = workers.filter(
        (c) =>
            approachable(c, ctrl) &&
            c.ticksToLive > c.pos.getRangeTo(ctrl) &&
            (!underAttack ||
                (amount(c) &&
                    c.pos.getRangeTo(ctrl) <= 3 &&
                    ctx.hostiles.every((enemy) => c.pos.getRangeTo(enemy) > 4))) &&
            (amount(c) || c.store.getFreeCapacity() > 0)
    );
    const deadline = Game.time + left;
    const stalled = Game.time >= saved.checkAt && deadline <= saved.deadline;
    const alternatives = available.filter((c) => c.name !== saved.worker);
    const pool = stalled && alternatives.length ? alternatives : available;
    const worker =
        pool.find((c) => c.name === saved.worker) ||
        pool.find((c) => c === ctx.early?.worker) ||
        pool.sort(
            (a, b) =>
                Number(!!amount(b)) - Number(!!amount(a)) || a.pos.getRangeTo(ctrl) - b.pos.getRangeTo(ctrl)
        )[0];
    if (!worker) {
        report.state = underAttack ? 'under_attack' : 'waiting_worker';
        return;
    }
    // Action intents can succeed even when travel or refuelling stalls. Check the actual game deadline.
    if (worker.name !== saved.worker || !saved.checkAt || Game.time >= saved.checkAt) {
        saved.deadline = deadline;
        saved.checkAt = Game.time + Math.max(40, 3 * worker.pos.getRangeTo(ctrl));
    }
    report.state = 'maintaining';
    report.worker = saved.worker = worker.name;
    return worker;
}

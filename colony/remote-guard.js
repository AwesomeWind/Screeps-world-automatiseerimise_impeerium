import BodyBuilder from '../src/core/BodyBuilder.js';
import { moveLocal, nearest } from './logistics.js';

const active = (p) => p.hits > 0;
const armed = (c) => c.body?.some((p) => active(p) && (p.type === ATTACK || p.type === RANGED_ATTACK));

export function remoteThreat(enemies) {
    const threat = { count: enemies.length, armed: 0, melee: 0, ranged: 0, healing: 0, boosted: false };
    for (const creep of enemies) {
        if (armed(creep)) threat.armed++;
        for (const part of creep.body || []) {
            if (!active(part)) continue;
            if (part.type === ATTACK) threat.melee += ATTACK_POWER;
            if (part.type === RANGED_ATTACK) threat.ranged += RANGED_ATTACK_POWER;
            if (part.type === HEAL) threat.healing += globalThis.HEAL_POWER || 12;
            if (part.boost && [TOUGH, ATTACK, RANGED_ATTACK, HEAL].includes(part.type)) threat.boosted = true;
        }
    }
    return threat;
}

export function guardRequirement(room, threat) {
    if (!threat || threat.armed !== 1 || threat.boosted) return 0;
    // Keep a strict damage margin over ranged fire and healing. High melee
    // part counts also raise the minimum even though the guard fights at range.
    const minimum = 1 + Math.floor(Math.max(threat.melee / ATTACK_POWER, threat.ranged / RANGED_ATTACK_POWER) +
        threat.healing / RANGED_ATTACK_POWER);
    const kit = BodyBuilder.build('guard', room, { bodyProfile: 'remote_guard' });
    return kit.body.filter((p) => p === RANGED_ATTACK).length >= minimum ? minimum : 0;
}

export function engageThreat(ctx, creep, enemies, engagedTarget) {
    const enemy = nearest(creep, enemies.filter(armed)) || enemies.find((c) => c.id === engagedTarget);
    if (!enemy) return;
    ctx.guard(creep, enemy);
    if (!creep.fatigue && creep.pos.getRangeTo(enemy) < 3 &&
        enemy.body.some((p) => p.type === ATTACK && active(p))) {
        const { path } = PathFinder.search(creep.pos, { pos: enemy.pos, range: 3 },
            { flee: true, maxRooms: 1, maxOps: 250 });
        const next = path[0];
        if (next && next.x > 0 && next.x < 49 && next.y > 0 && next.y < 49) moveLocal(creep, next, 0, 0);
    }
    const task = creep.memory.colony.task;
    if (task?.tick === Game.time && task.target === enemy.id && task.result === OK) return enemy.id;
}

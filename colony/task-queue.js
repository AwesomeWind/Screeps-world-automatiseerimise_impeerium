const ranks = { urgent: 2, timed: 1, normal: 0 };

export class TaskQueue {
    constructor(tick) {
        this.tick = tick;
        this.jobs = new Map();
        this.byRole = new Map();
    }
    add(job) {
        const saved = this.jobs.get(job.id);
        if (!saved) {
            if (!this.byRole.has(job.role)) this.byRole.set(job.role, new Set());
            this.byRole.get(job.role).add(job.id);
        } else if (saved.role !== job.role) {
            this.byRole.get(saved.role).delete(job.id);
            if (!this.byRole.has(job.role)) this.byRole.set(job.role, new Set());
            this.byRole.get(job.role).add(job.id);
        }
        this.jobs.set(job.id, { ...job, since: saved?.since ?? job.since ?? this.tick });
    }
    // Selection does not consume a shared shipment. Committing its reservation does.
    select(role, allowed = () => true, duration = () => 0) {
        let best, bestRank, bestSlack, bestScore;
        for (const id of this.byRole.get(role) || []) {
            const job = this.jobs.get(id);
            if (!allowed(job)) continue;
            const slack = (job.deadline ?? Infinity) - this.tick - duration(job);
            const rank =
                slack <= 5 ? 2 : Math.max(ranks[job.level] ?? 0, this.tick - job.since >= 150 ? 1 : 0);
            const score = job.score || 0;
            if (
                !best ||
                rank > bestRank ||
                (rank === bestRank &&
                    (slack < bestSlack ||
                        (slack === bestSlack &&
                            (score > bestScore || (score === bestScore && job.since < best.since)))))
            ) {
                best = job;
                bestRank = rank;
                bestSlack = slack;
                bestScore = score;
            }
        }
        return best;
    }
}

export function shipmentReceipt(job, creep, events) {
    const collecting = (job.phase || job.stage) === 'collect';
    const from = collecting ? job.from : creep.id;
    const to = collecting ? creep.id : job.pending.to || job.to;
    return Math.min(
        job.pending.amount,
        events.reduce(
            (n, e) =>
                e.event === EVENT_TRANSFER &&
                e.objectId === from &&
                e.data.targetId === to &&
                e.data.resourceType === job.resource
                    ? n + e.data.amount
                    : n,
            0
        )
    );
}

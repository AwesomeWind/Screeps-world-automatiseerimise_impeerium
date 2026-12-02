// Twenty 50-sample blocks bound both Memory and percentile calculation.
const BLOCK = 50;
const BLOCKS = 20;
const round = (value) => Math.round(value * 100) / 100;

export class CpuBudget {
    constructor(state) {
        this.history = state.cpuHistory ||= { blocks: [] };
        this.cpu = Game.cpu;
        this.cost = {};
        this.roomCost = {};
        const summary = this.history.summary;
        const limit = this.cpu.limit;
        this.pressure =
            summary?.samples >= 25 &&
            (summary.mean >= limit * 0.9 ||
                (summary.bucketPerTick < -limit * 0.1 && this.cpu.bucket < summary.bucketStart));
    }
    allowNew(policy) {
        return (
            !this.pressure &&
            this.cpu.limit > 0 &&
            this.cpu.bucket >= policy.cpuFloor &&
            this.cpu.getUsed() < Math.min(this.cpu.limit * 0.9, this.cpu.tickLimit * 0.8)
        );
    }
    optional(policy, burst = false) {
        if (this.cpu.bucket < policy.cpuFloor || this.pressure) return false;
        const extra = burst ? Math.min(this.cpu.limit, Math.max(0, this.cpu.bucket - policy.cpuFloor)) : 0;
        const residents = burst ? 0 : this.history.summary?.modules.creeps || 0;
        return (
            this.cpu.getUsed() <
            Math.min(this.cpu.limit * 0.85 + extra - residents, this.cpu.tickLimit * 0.75)
        );
    }
    pixelForecast(policy, floor, busy) {
        const summary = this.history.summary;
        const mature = summary?.samples >= 25 && summary.limit === this.cpu.limit && !summary.missingTicks;
        const headroom = mature ? this.cpu.limit - summary.mean : null;
        const after = Math.max(0, this.cpu.bucket - policy.cost);
        const recovery = headroom > 0 ? Math.ceil(Math.max(0, floor - after) / headroom) : null;
        let reason = 'ready';
        if (typeof this.cpu.generatePixel !== 'function') reason = 'api_unavailable';
        else if (!mature) reason = 'insufficient_cpu_samples';
        else if (busy) reason = 'room_or_expedition_needs_reserve';
        else if (this.pressure || !(headroom > 0)) reason = 'cpu_pressure';
        else if (this.cpu.bucket < policy.cost) reason = 'bucket_not_ready';
        else if (recovery > policy.maxRecoveryTicks) reason = 'recovery_too_long';
        return {
            reason,
            cost: policy.cost,
            recoveryTicks: recovery,
            refillTicks: headroom > 0 ? Math.ceil((10000 - after) / headroom) : null
        };
    }
    measure(name, work, room) {
        const start = this.cpu.getUsed();
        const value = work();
        const elapsed = this.cpu.getUsed() - start;
        this.cost[name] = (this.cost[name] || 0) + elapsed;
        if (room) this.roomCost[room] = (this.roomCost[room] || 0) + elapsed;
        return value;
    }
    finish(rooms, operations) {
        const h = this.history;
        let b = h.blocks[h.blocks.length - 1];
        if (!b || b.values.length === BLOCK) {
            b = { start: Game.time, bucketStart: this.cpu.bucket, values: [], modules: {}, byRoom: {} };
            h.blocks.push(b);
            if (h.blocks.length > BLOCKS) h.blocks.shift();
        }
        for (const [k, v] of Object.entries(this.cost)) b.modules[k] = round((b.modules[k] || 0) + v);
        for (const [k, v] of Object.entries(this.roomCost)) b.byRoom[k] = round((b.byRoom[k] || 0) + v);
        const activeRemotes = Object.values(operations).filter(
            (o) => o.kind === 'remote' && o.status === 'active'
        ).length;
        b.minRooms = Math.min(b.minRooms ?? rooms, rooms);
        b.maxRooms = Math.max(b.maxRooms ?? rooms, rooms);
        b.minRemotes = Math.min(b.minRemotes ?? activeRemotes, activeRemotes);
        b.maxRemotes = Math.max(b.maxRemotes ?? activeRemotes, activeRemotes);
        b.values.push(round(this.cpu.getUsed()));
        if (!h.summary || b.values.length % 25 === 0 || h.summary.limit !== this.cpu.limit) {
            const values = h.blocks.flatMap((block) => block.values).sort((a, b) => a - b);
            const n = values.length,
                first = h.blocks[0],
                modules = {},
                byRoom = {};
            for (const block of h.blocks)
                for (const [k, v] of Object.entries(block.modules)) modules[k] = (modules[k] || 0) + v;
            for (const k of Object.keys(modules)) modules[k] = round(modules[k] / n);
            for (const block of h.blocks)
                for (const [k, v] of Object.entries(block.byRoom)) byRoom[k] = (byRoom[k] || 0) + v;
            for (const k of Object.keys(byRoom)) byRoom[k] = round(byRoom[k] / n);
            h.summary = {
                from: first.start,
                to: Game.time,
                samples: n,
                missingTicks: Math.max(0, Game.time - first.start + 1 - n),
                mean: round(values.reduce((a, b) => a + b, 0) / n),
                p95: values[Math.ceil(n * 0.95) - 1],
                limit: this.cpu.limit,
                bucket: this.cpu.bucket,
                bucketStart: first.bucketStart,
                bucketPerTick: round(
                    (this.cpu.bucket - first.bucketStart) / Math.max(1, Game.time - first.start)
                ),
                rooms,
                activeRemotes,
                roomRange: [
                    Math.min(...h.blocks.map((b) => b.minRooms)),
                    Math.max(...h.blocks.map((b) => b.maxRooms))
                ],
                remoteRange: [
                    Math.min(...h.blocks.map((b) => b.minRemotes)),
                    Math.max(...h.blocks.map((b) => b.maxRemotes))
                ],
                modules,
                byRoom
            };
        }
    }
}

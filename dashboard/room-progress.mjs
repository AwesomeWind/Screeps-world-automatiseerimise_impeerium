const lookbackTicks = 300;
const firstEstimateTicks = 12;
const stableEstimateTicks = 60;
const samplingTicks = 10;

export function updateControllerForecast(samples, controller, tick, at) {
    const { rcl, progress, progressTotal } = controller;
    if (rcl === 8) {
        samples.length = 0;
        return { state: 'max', nextRcl: null };
    }
    if (!Number.isSafeInteger(tick) || !Number.isSafeInteger(rcl) || rcl < 1 || rcl > 7 ||
        !Number.isFinite(progress) || !Number.isFinite(progressTotal) || progress < 0 || progress >= progressTotal)
        return null;
    const nextRcl = rcl + 1;
    const last = samples.at(-1);
    if (last && (last.rcl !== rcl || progress < last.progress || tick < last.tick || at < last.at))
        samples.length = 0;
    while (samples.length && tick - samples[0].tick > lookbackTicks) samples.shift();
    if (!samples.length || tick - samples.at(-1).tick >= samplingTicks) samples.push({ rcl, progress, tick, at });
    const start = samples[0];
    const elapsed = tick - start.tick;
    if (elapsed < firstEstimateTicks || at <= start.at)
        return { state: 'collecting', nextRcl, elapsed, requiredTicks: firstEstimateTicks };

    const recent = samples.findLast((sample) => tick - sample.tick >= stableEstimateTicks);
    if (recent?.progress === progress) return { state: 'stalled', nextRcl, elapsed: tick - recent.tick, estimatedAt: null };

    const rate = (progress - start.progress) / elapsed;
    if (rate <= 0)
        return { state: 'collecting', nextRcl, elapsed, requiredTicks: stableEstimateTicks, awaitingProgress: true };
    const provisional = elapsed < stableEstimateTicks;
    const midpoint = samples.find((sample) => sample.tick - start.tick >= elapsed / 2 && tick - sample.tick >= 20);
    let trend = 'steady';
    if (midpoint) {
        const earlier = (midpoint.progress - start.progress) / (midpoint.tick - start.tick);
        const later = (progress - midpoint.progress) / (tick - midpoint.tick);
        if (later > earlier * 1.25) trend = 'accelerating';
        else if (later < earlier * .75) trend = 'slowing';
    }
    const remainingTicks = Math.ceil((progressTotal - progress) / rate);
    const endAt = at + remainingTicks * ((at - start.at) / elapsed);
    const estimatedAt = Number.isFinite(endAt) && endAt <= 8.64e15 ? endAt : null;
    return { state: 'advancing', nextRcl, elapsed, rate, trend, remainingTicks, estimatedAt, provisional };
}

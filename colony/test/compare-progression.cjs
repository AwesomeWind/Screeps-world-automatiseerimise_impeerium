const assert = require('node:assert/strict');
const { execFile } = require('node:child_process');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { promisify } = require('node:util');
const run = promisify(execFile);

async function trial(mode, bundle) {
    const { stdout } = await run(
        process.execPath,
        ['--no-node-snapshot', path.join(__dirname, 'private-server.cjs'), mode, bundle],
        { maxBuffer: 8 * 1024 * 1024 }
    );
    const json =
        mode === 'bootstrap' ? stdout.slice(stdout.lastIndexOf('\n{\n')) : stdout.trim().split('\n').pop();
    return JSON.parse(json);
}

async function main() {
    const [
        baseline,
        candidate = 'build/colony/main.js',
        output = 'build/colony/progression-comparison.json'
    ] = process.argv.slice(2);
    assert.ok(baseline, 'Pass a baseline bundle, optionally followed by the candidate and output paths');
    const hash = (file) => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
    const report = { baseline: hash(baseline), candidate: hash(candidate), cases: {} };
    const modes = [
        'bootstrap',
        ...['1', '2', '3', '4', '5', '6', '7', 'reserve', 'industry', 'chain', 'gcl'].map(
            (s) => 'progress-' + s
        )
    ];
    const queue = modes.flatMap((mode) => [
        [mode, 'baseline', baseline],
        [mode, 'candidate', candidate]
    ]);
    // Each child owns a fresh game world. Bound concurrency to avoid distorting the CPU sample.
    await Promise.all(
        Array.from({ length: 3 }, async () => {
            while (queue.length) {
                const [mode, version, bundle] = queue.shift();
                const result = await trial(mode, bundle);
                (report.cases[mode] ||= {})[version] = result;
            }
        })
    );
    fs.writeFileSync(output, JSON.stringify(report, null, 2));
    for (const mode of modes) {
        const { baseline: before, candidate: after } = report.cases[mode];
        if (mode === 'bootstrap') {
            assert.ok(after.evidence.rcl2 <= before.evidence.rcl2);
            assert.ok(after.evidence.deliveryRestored);
            continue;
        }
        assert.equal(after.missingHauler, 0, mode);
        assert.equal(after.missingMiner, 0, mode);
        if (/^progress-[1-7]$/.test(mode)) {
            assert.equal(after.endLevel, after.level + 1, mode);
            assert.equal(before.endLevel, after.endLevel, mode);
            assert.ok(after.ticks <= before.ticks, mode);
        } else if (mode === 'progress-reserve') {
            assert.ok(after.firstReserve && after.firstReserve < (before.firstReserve ?? Infinity));
            assert.ok(after.reserveTicks > before.reserveTicks && after.stock > before.stock);
            assert.equal(after.build, 5000);
        } else if (mode === 'progress-gcl') {
            assert.ok(after.gclGain > before.gclGain && after.reserveTicks === after.ticks);
        } else {
            assert.ok(after.labProduct > before.labProduct && after.commodity > before.commodity, mode);
            assert.equal(after.reserveTicks, after.ticks, mode);
        }
    }
    console.log('PASS', modes.length, 'paired scenarios;', output);
}

main().catch((error) => {
    console.error(error);
    process.exitCode = 1;
});

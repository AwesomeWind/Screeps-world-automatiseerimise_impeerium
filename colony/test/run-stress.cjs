const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const run = promisify(execFile);

const scenarios = [
    'stress-near',
    'stress-far',
    'stress-swamp',
    'stress-pass',
    'stress-tower-full',
    'stress-tower-empty',
    'stress-shield-control',
    'stress-last-miner',
    'stress-last-worker',
    'stress-miner-headroom',
    'progress-3',
    'progress-7',
    'progress-reserve',
    'progress-chain',
    'progress-feed-gap',
    'market-depth',
    'market-reserve',
    'remote',
    'outpost',
    'campaign',
    'cpu-remote'
];
const repeats = ['stress-tower-empty', 'stress-last-miner', 'stress-swamp', 'progress-feed-gap'];

async function main() {
    const root = path.resolve(__dirname, '../..');
    const bundle = path.join(root, 'build/colony/main.js');
    const digest = () => createHash('sha256').update(fs.readFileSync(bundle)).digest('hex');
    const hash = digest();
    const output = fs.mkdtempSync(path.join(path.dirname(bundle), 'stress-' + hash.slice(0, 8) + '-'));
    const report = { bundle: hash, cases: {}, findings: [] };
    console.log('Output:', output);
    async function observe(mode, label = mode) {
        let stdout = '',
            stderr = '';
        try {
            const start = performance.now();
            ({ stdout, stderr } = await run(
                process.execPath,
                ['--no-node-snapshot', path.join(__dirname, 'private-server.cjs'), mode],
                { cwd: root, maxBuffer: 8 * 1024 * 1024 }
            ));
            // Each fixture emits a final JSON object, possibly following diagnostic JSON lines.
            const last = [...stdout.matchAll(/^\{/gm)].at(-1);
            const data = JSON.parse(stdout.slice(last.index));
            report.cases[label] = { mode, secondsIncludingSetup: (performance.now() - start) / 1000, data };
        } catch (err) {
            stdout = err.stdout || stdout;
            stderr = err.stderr || stderr;
            report.cases[label] = { mode, fixtureError: err.code || err.name };
        } finally {
            fs.writeFileSync(path.join(output, label + '.log'), stdout + stderr);
        }
    }
    // Measure an isolated speed reference first. Other worlds run two at a time, without a tick timer.
    await observe('tick-speed');
    const jobs = [...scenarios.map((m) => [m, m]), ...repeats.map((m) => [m, m + '-repeat'])];
    await Promise.all(
        Array.from({ length: 2 }, async () => {
            while (jobs.length) await observe(...jobs.shift());
        })
    );
    if (digest() !== hash) throw Error('The game bundle changed during this experiment');
    const data = (name) => report.cases[name].data;
    const broken = Object.entries(report.cases)
        .filter(([, r]) => r.fixtureError)
        .map(([name]) => name);
    for (const [label, trial] of Object.entries(report.cases)) {
        const r = trial.data;
        if (!r) continue;
        if (r.milestones?.spawnLost)
            report.findings.push({ label, outcome: 'original_spawn_lost', tick: r.milestones.spawnLost });
        if (r.milestones?.downgrade)
            report.findings.push({ label, outcome: 'controller_downgraded', tick: r.milestones.downgrade });
        if (trial.mode === 'progress-feed-gap' && r.supplied === 2000 && !r.labProduct)
            report.findings.push({ label, outcome: 'no_final_product_after_resupply', observedTicks: 600 });
    }
    if (data('stress-tower-empty') && !data('stress-tower-empty').milestones.spawnAttacked)
        broken.push('no hostile damage in siege');
    if (data('stress-shield-control') && !data('stress-shield-control').milestones.safeMode)
        broken.push('missing safe mode control');
    report.fixtureErrors = broken;
    fs.writeFileSync(path.join(output, 'report.json'), JSON.stringify(report, null, 2));
    console.log(
        JSON.stringify({
            runs: Object.keys(report.cases).length,
            findings: report.findings,
            fixtureErrors: broken
        })
    );
    if (broken.length) process.exitCode = 1;
}
main().catch((e) => {
    console.error(e);
    process.exitCode = 1;
});

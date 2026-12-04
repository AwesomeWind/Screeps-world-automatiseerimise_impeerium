// Both worlds replay the same RCL2 colony. The engine controller's level ends the trial.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { promisify } = require('node:util');
const run = promisify(require('node:child_process').execFile);
const hash = (p) => createHash('sha256').update(fs.readFileSync(p)).digest('hex');
async function main() {
    const [snapshot, baseline] = process.argv.slice(2);
    assert.ok(snapshot && baseline, 'pass the room snapshot and baseline bundle paths');
    const file = path.resolve(snapshot),
        fixture = JSON.parse(fs.readFileSync(file)),
        rooms = Object.keys(fixture.rooms),
        snapshotHash = hash(file);
    const trial = async (tag, bundle) => {
        const dest = path.join(path.dirname(file), 'rcl3-' + tag + '-report.json');
        const bundleHash = hash(bundle);
        await run(
            process.execPath,
            [
                '--no-node-snapshot',
                require.resolve('./private-server.cjs'),
                'replica',
                file,
                bundle,
                '14000',
                'rcl3'
            ],
            { env: { ...process.env, REPLICA_RESULT: dest } }
        );
        const report = JSON.parse(fs.readFileSync(dest));
        assert.equal(hash(file), snapshotHash, 'snapshot changed during trial');
        assert.equal(hash(bundle), bundleHash, 'bundle changed during trial');
        report.snapshotHash = snapshotHash;
        report.bundleHash = bundleHash;
        fs.writeFileSync(dest, JSON.stringify(report, null, 2));
        return report;
    };
    const [a, b] = await Promise.all([
        trial('baseline', path.resolve(baseline)),
        trial('candidate', path.resolve('build/colony/main.js'))
    ]);
    const x = a.metrics[rooms[1]],
        y = b.metrics[rooms[1]];
    assert.equal(a.from, b.from);
    assert.equal(b.cpu.limit, fixture.cpu);
    console.log(
        JSON.stringify({
            from: a.from,
            ticks: [a.milestone, b.milestone],
            upgradeWorkerTicks: [a.upgradeWorkerTicks, b.upgradeWorkerTicks],
            coreVacancies: [
                [x.missingMiner, x.missingHauler],
                [y.missingMiner, y.missingHauler]
            ],
            station: b.station
        })
    );
    assert.ok(b.milestone < a.milestone, 'room must reach RCL3 sooner');
    assert.ok(
        y.missingMiner <= x.missingMiner && y.missingHauler <= x.missingHauler,
        'core staffing regressed'
    );
    assert.ok(
        b.station?.upgraded > 0 && b.station.upgraded <= b.station.assigned,
        'station must actually upgrade'
    );
    assert.ok(b.cpu.mean < b.cpu.limit && !b.cpu.missingTicks, 'CPU budget or sample gap');
}
main().catch((e) => {
    console.error(e.message);
    process.exitCode = 1;
});

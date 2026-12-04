const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const run = promisify(execFile);
const hash = (p) => createHash('sha256').update(fs.readFileSync(p)).digest('hex');

async function main() {
    const file = path.resolve(process.argv[2]),
        dir = path.dirname(file),
        snapshot = JSON.parse(fs.readFileSync(file));
    const baseline = path.join(dir, 'baseline.js'),
        candidate = path.resolve('build/colony/main.js');
    assert.equal(hash(baseline), snapshot.digest);
    const ticks = Number(process.argv[3] || 3200);
    assert.ok(Number.isSafeInteger(ticks) && ticks >= 1500);
    const trial = async (tag, bundle) => {
        const dest = path.join(dir, tag + '-report.json');
        await run(
            process.execPath,
            [
                '--no-node-snapshot',
                require.resolve('./private-server.cjs'),
                'replica',
                file,
                bundle,
                String(ticks)
            ],
            {
                env: { ...process.env, REPLICA_RESULT: dest }
            }
        );
        const report = JSON.parse(fs.readFileSync(dest));
        report.snapshotHash = hash(file);
        report.bundleHash = hash(bundle);
        fs.writeFileSync(dest, JSON.stringify(report, null, 2));
        return report;
    };
    const [old, next] = await Promise.all([trial('baseline', baseline), trial('candidate', candidate)]);
    for (const n of Object.keys(snapshot.rooms)) {
        const prev = old.metrics[n],
            current = next.metrics[n];
        assert.equal(current.storageStart, prev.storageStart);
        assert.ok(
            current.missingMiner <= prev.missingMiner && current.missingHauler <= prev.missingHauler,
            'core role vacancy ' + n
        );
        for (const [source, harvest] of Object.entries(prev.sourceHarvest))
            assert.ok((current.sourceHarvest[source] || 0) >= harvest * 0.9, 'field shortfall ' + source);
        if (n === 'W49N41') {
            const initialBuffer = snapshot.rooms[n].objects
                .filter((o) => o.type === 'link')
                .reduce((sum, o) => sum + (o.store.energy || 0), 0);
            assert.ok(
                current.linkToStorage > initialBuffer && current.minedToLink > initialBuffer,
                'fresh mine energy must reach storage'
            );
            assert.ok(current.sent > current.received && !prev.sent, 'baseline and loss accounting');
        } else assert.equal(current.sent, 0);
        console.log(
            JSON.stringify({
                room: n,
                storage: [prev.storageEnd, current.storageEnd],
                harvest: [prev.harvest, current.harvest],
                linkToStorage: current.linkToStorage,
                build: [prev.build, current.build],
                upgrade: [prev.upgrade, current.upgrade]
            })
        );
    }
    assert.ok(
        next.cpu.p95 <= next.cpu.limit && next.cpu.limit === snapshot.cpu && !next.cpu.missingTicks,
        'CPU window or quota mismatch'
    );
    console.log(
        JSON.stringify({ snapshot: snapshot.start, ticks, baselineTPS: old.tps, candidateTPS: next.tps })
    );
}
main().catch((e) => {
    console.error(e.message);
    process.exitCode = 1;
});

// Run from the repo root in Linux/WSL with the private engine on NODE_PATH.
const assert = require('node:assert/strict');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const run = promisify(execFile);

async function trial(bundle) {
    const args = ['--no-node-snapshot', require.resolve('./private-server.cjs'), 'worker-roads'];
    if (bundle) args.push(bundle);
    const { stdout } = await run(process.execPath, args);
    return JSON.parse(stdout.trim().split('\n').at(-1));
}
async function compare() {
    const before = process.argv[2];
    assert.ok(before, 'pass the previous build path');
    const [baseline, candidate] = await Promise.all([trial(before), trial()]);
    console.log(JSON.stringify({ baseline, candidate }));
    for (const goal of ['controller', 'project'])
        assert.ok(candidate.walk[goal].total < baseline.walk[goal].total, goal + ' round trip must improve');
    assert.ok(
        candidate.otherBuild >= baseline.otherBuild,
        'ordinary construction must cover the cost of paving'
    );
    assert.ok(candidate.delivered >= baseline.delivered, 'hauler deliveries must hold up');
    assert.ok(candidate.upgrade >= baseline.upgrade, 'controller work must hold up');
}
compare().catch((e) => {
    console.error(e);
    process.exitCode = 1;
});

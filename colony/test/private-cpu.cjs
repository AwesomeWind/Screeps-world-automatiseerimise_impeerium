const assert = require('node:assert/strict');
const { prepareRemote } = require('./private-remote.cjs');

module.exports = async function compareCpu(server, bot, home, remote) {
    await prepareRemote(server, bot, home);
    for (let tick = 1; tick <= 1300; tick++) {
        await server.tick();
        assert.deepEqual(
            (await bot.newNotifications).map((n) => n.message),
            []
        );
        if (tick === 1 && remote) await bot.console('Colony.set("remoteLimit",1)');
    }
    const { colony } = JSON.parse(await bot.memory);
    const { summary } = colony.cpuHistory;
    assert.equal(summary.samples, 1000);
    assert.equal(summary.missingTicks, 0);
    assert.deepEqual(summary.roomRange, [1, 1]);
    assert.deepEqual(summary.remoteRange, remote ? [1, 1] : [0, 0]);
    assert.equal(colony.rooms[home].summary.health, 'stable');
    console.log(JSON.stringify({ mode: remote ? 'one remote' : 'local only', ...summary }));
};

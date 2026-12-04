// Read-only capture. Save game data separately from the credentials and from the game bundle.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { gunzipSync } = require('node:zlib');
const names = ['W49N41', 'W49N42'];
const fields =
    '_id room type x y user name body store storeCapacity storeCapacityResource hits hitsMax fatigue ageTime spawning cooldown cooldownTime level progress progressTotal structureType mineralType mineralAmount density energy energyCapacity nextRegenerationTime nextDecayTime decayTime downgradeTime safeMode safeModeAvailable safeModeCooldown upgradeBlocked isPublic effects off'.split(
        ' '
    );
async function main() {
    const { hostname, token } = JSON.parse(fs.readFileSync('.secret.json', 'utf8')).main;
    if (hostname !== 'screeps.com' || !token) throw Error('Expected official read credentials');
    async function get(route) {
        for (let i = 0; i < 3; i++)
            try {
                const res = await fetch('https://screeps.com/api/' + route, {
                    headers: { 'X-Token': token },
                    redirect: 'error',
                    signal: AbortSignal.timeout(18000)
                });
                if (!res.ok) throw Error('HTTP ' + res.status);
                const j = await res.json();
                if (j.ok !== 1) throw Error('Read failed: ' + route.split('?')[0]);
                return j;
            } catch (err) {
                if (i === 2) throw err;
            }
    }
    async function memory(p) {
        let { data } = await get('user/memory?shard=shard3&path=' + encodeURIComponent(p));
        if (typeof data === 'string' && data.startsWith('gz:'))
            data = JSON.parse(gunzipSync(Buffer.from(data.slice(3), 'base64')));
        return data;
    }
    const branch = (await get('user/branches')).list.find((b) => b.activeWorld).branch;
    const bundle = (await get('user/code?branch=' + encodeURIComponent(branch))).modules.main;
    const digest = crypto.createHash('sha256').update(bundle).digest('hex');
    const account = await get('auth/me');
    const terrain = await Promise.all(
        names.map(
            async (n) => (await get('game/room-terrain?shard=shard3&encoded=1&room=' + n)).terrain[0].terrain
        )
    );
    const start = (await get('game/time?shard=shard3')).time;
    const [objects, rooms, roster, strategy] = await Promise.all([
        Promise.all(names.map(async (n) => (await get('game/room-objects?shard=shard3&room=' + n)).objects)),
        Promise.all(names.map((n) => memory('colony.rooms.' + n))),
        memory('creeps'),
        memory('colony.strategy')
    ]);
    const end = (await get('game/time?shard=shard3')).time;
    const snap = {
        start,
        end,
        branch,
        digest,
        gcl: account.gcl,
        cpu: account.cpuShard?.shard3 ?? 20,
        rooms: {},
        creeps: {},
        strategy
    };
    names.forEach((n, i) => {
        if (
            terrain[i].length !== 2500 ||
            !rooms[i]?.layout ||
            !objects[i].some((o) => o.type === 'controller' && o.user)
        )
            throw Error('Incomplete capture ' + n);
        const entities = objects[i].map((o) =>
            Object.fromEntries(fields.filter((f) => o[f] != null).map((f) => [f, o[f]]))
        );
        snap.rooms[n] = { terrain: terrain[i], objects: entities, memory: rooms[i] };
        for (const o of entities)
            if (o.type === 'creep' && roster[o.name]?.colony)
                snap.creeps[o.name] = { colony: roster[o.name].colony };
    });
    const dir = path.resolve('build/colony/replica-' + start);
    if ((await get('user/branches')).list.find((b) => b.activeWorld)?.branch !== branch)
        throw Error('Active branch changed during capture');
    fs.mkdirSync(path.dirname(dir), { recursive: true });
    fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir, 'snapshot.json'), JSON.stringify(snap));
    fs.writeFileSync(path.join(dir, 'baseline.js'), bundle);
    console.log(JSON.stringify({ dir, start, end, branch, digest, counts: objects.map((x) => x.length) }));
}
main().catch((e) => {
    console.error(e.message);
    process.exitCode = 1;
});

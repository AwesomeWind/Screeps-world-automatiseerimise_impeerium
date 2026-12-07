// Clone a two-room acceptance snapshot into new names for a four-room CPU comparison.
const fs = require('node:fs');
const { createHash } = require('node:crypto');

const [, , input, output] = process.argv;
if (!input || !output) throw Error('Usage: node colony/test/expand-task-replica.cjs input.json output.json');
const snap = JSON.parse(fs.readFileSync(input, 'utf8'));
const originals = Object.keys(snap.rooms);
if (originals.length !== 2) throw Error('Expected a two-room snapshot');
const aliases = ['W51N41', 'W51N42'];
const mapping = Object.fromEntries(originals.map((n, i) => [n, aliases[i]]));
for (const name of originals) {
    for (const o of snap.rooms[name].objects) {
        mapping[o._id] = createHash('sha256')
            .update('replica/' + o._id)
            .digest('hex')
            .slice(0, 24);
    }
}
const choices = new RegExp(Object.keys(mapping).join('|'), 'g');
const rewrite = (o) => JSON.parse(JSON.stringify(o).replace(choices, (token) => mapping[token]));
const records = Object.entries(snap.creeps);
for (const name of originals) {
    const alias = mapping[name];
    const replica = rewrite(snap.rooms[name]);
    for (const spawn of replica.objects.filter((o) => o.type === 'spawn'))
        spawn.name = 'replica-' + alias + '-' + spawn.name;
    snap.rooms[alias] = replica;
    snap.strategy.rooms[alias] = rewrite(snap.strategy.rooms[name] || {});
}
for (const [name, data] of records) {
    if (mapping[data.colony?.home])
        snap.creeps[name.replace(choices, (token) => mapping[token])] = rewrite(data);
}
fs.writeFileSync(output, JSON.stringify(snap));

import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

// These top-level keys belonged to the previous Bot. Room data under colony.rooms
// and the engine's creep and spawn memory belong to the running instance.
const legacyKeys = new Set(['empire', 'rooms', 'constructionTasks', 'generateIndex']);

export function splitLegacyMemory(memory) {
    if (!memory || Array.isArray(memory) || typeof memory !== 'object')
        throw new TypeError('Expected a raw Memory object');
    const entries = Object.entries(memory);
    return {
        legacy: Object.fromEntries(entries.filter(([key]) => legacyKeys.has(key))),
        retained: Object.fromEntries(entries.filter(([key]) => !legacyKeys.has(key)))
    };
}

function archive(input, backup, clean) {
    if (!input || !backup || !clean || new Set([input, backup, clean].map((p) => resolve(p))).size !== 3)
        throw new Error('Usage: node scripts/colony-memory-archive.mjs <input.json> <backup.json> <clean.json>');
    const snapshot = JSON.parse(readFileSync(input, 'utf8'));
    const { legacy, retained } = splitLegacyMemory(snapshot);
    const bytes = Buffer.from(JSON.stringify(legacy));
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    writeFileSync(backup, bytes, { flag: 'wx' });
    const saved = readFileSync(backup);
    if (!saved.equals(bytes)) throw new Error('Backup verification failed');
    writeFileSync(clean, JSON.stringify(retained), { flag: 'wx' });
    console.log(JSON.stringify({ archived: Object.keys(legacy), bytes: saved.length, sha256 }));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    archive(...process.argv.slice(2));
}

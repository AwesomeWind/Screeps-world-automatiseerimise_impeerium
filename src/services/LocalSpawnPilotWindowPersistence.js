// Checkpoint data stays small. Audit pages live outside this write path.
export function commitPilotWindow({expected, candidate, key, readStore, writeStore}) {
    const same = (a, b) => a === b || JSON.stringify(a) === JSON.stringify(b);
    let attempted = false;
    try {
        const actual = readStore();
        if (same(actual, candidate)) return 'committed';
        if (!same(actual, expected) || actual?.pending !== undefined) return 'conflict';
        const pending = {...candidate, pending: key};
        attempted = true;
        try {
            writeStore(pending);
        } catch {
            if (!same(readStore(), pending)) return 'unknown';
        }
        if (!same(readStore(), pending)) return 'unknown';
        try {
            writeStore(candidate);
        } catch {
            // The same exact readback also resolves a thrown success.
        }
        return same(readStore(), candidate) ? 'committed' : 'unknown';
    } catch {
        return attempted ? 'unknown' : 'conflict';
    }
}

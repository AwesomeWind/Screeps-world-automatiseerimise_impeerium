// Both protocols must see the last local write, including writes made earlier in this tick.
export class ShardChannel {
    constructor(api) {
        this.api = api;
        this.remote = new Map();
    }
    getLocal() {
        return (this.local ??= this.api.getLocal() || '');
    }
    getRemote(shard) {
        if (!this.remote.has(shard)) this.remote.set(shard, this.api.getRemote(shard) || '');
        return this.remote.get(shard);
    }
    setLocal(raw) {
        this.api.setLocal(raw);
        this.local = raw;
    }
}
export function accountFrame(channel, peer) {
    if (!channel) return null;
    const raw = peer ? channel.getRemote(peer) : channel.getLocal();
    const doc = raw ? JSON.parse(raw) : {};
    if (!doc || typeof doc !== 'object' || Array.isArray(doc)) throw Error('Unusable shard channel');
    return doc.colonyAccountV1 || null;
}
export function publishAccountFrame(channel, frame) {
    if (!channel) return;
    const raw = channel.getLocal(),
        doc = raw ? JSON.parse(raw) : {};
    if (!doc || typeof doc !== 'object' || Array.isArray(doc)) throw Error('Unusable shard channel');
    doc.colonyAccountV1 = frame;
    const next = JSON.stringify(doc);
    if (next.length > 100000) throw Error('Shard channel full');
    if (next !== raw) channel.setLocal(next);
}

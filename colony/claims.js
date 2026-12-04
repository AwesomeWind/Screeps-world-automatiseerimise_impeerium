// Each shard writes only its own InterShardMemory. A request needs a matching reply
// from every running peer. Lamport order breaks simultaneous requests without relying
// on Game.time (different shard clocks). Holding the grant spans spawn and travel.
import { establishingRooms } from './expansion.js';
const FIELD = 'colonyClaimsV1';
const validCount = (n) => Number.isSafeInteger(n) && n >= 0;
const plain = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const strings = (value) => Array.isArray(value) && value.every((n) => typeof n === 'string');
const validCensus = (value) => plain(value) && Object.values(value).every(strings);
function unpack(raw) {
    const document = raw ? JSON.parse(raw) : {};
    if (!plain(document)) throw Error('foreign_format');
    const v = document[FIELD];
    if (
        v !== undefined &&
        (!plain(v) ||
            !validCount(v.clock) ||
            !strings(v.owned) ||
            !strings(v.pending) ||
            (v.establishing !== undefined && !strings(v.establishing)) ||
            !plain(v.replies) ||
            !strings(v.members) ||
            (v.census !== null && !validCensus(v.census)) ||
            !Number.isFinite(v.seenAt) ||
            (v.request &&
                (!validCount(v.request.seq) ||
                    typeof v.request.id !== 'string' ||
                    typeof v.request.held !== 'boolean')))
    )
        throw Error('invalid_claim_record');
    return { document, v };
}
function precedes(a, an, b, bn) {
    return a.seq < b.seq || (a.seq === b.seq && an < bn);
}
export class ClaimLedger {
    constructor(state, owned, channel) {
        this.channel = channel;
        this.owned = owned;
        this.operations = state.operations || {};
        this.establishing = establishingRooms(state, owned);
        this.remoteOwned = 0;
        this.peers = {};
        this.voters = [];
        this.requested = false;
        this.portalClaim = null;
        this.reason = 'available';
        this.name = Game.shard?.name;
        const limits = Game.cpu.shardLimits || {};
        const known = (state.knownShards ||= {});
        const seed = state.initialShardRooms;
        const names = new Set([...Object.keys(limits), ...Object.keys(known), ...Object.keys(seed || {})]);
        names.delete(this.name);
        if (!channel || !this.name) {
            if (names.size || (this.name && Object.keys(limits).length))
                this.error = 'intershard_unavailable';
            return;
        }
        try {
            const raw = channel.getLocal();
            const { document, v } = unpack(raw);
            this.document = document;
            this.lastRaw = raw;
            this.local = v || { clock: 0, replies: {}, pending: [], request: null, seenAt: 0 };
            this.local.owned = [...owned].sort();
            this.local.establishing = this.establishing;
            this.local.census = validCensus(seed) ? seed : null;
            const censuses = this.local.census ? [this.local.census] : [];
            const missing = [];
            for (const n of this.local.members || []) if (n !== this.name) names.add(n);
            for (const n of names) {
                known[n] ||= 1;
                const peer = unpack(channel.getRemote(n)).v;
                if (peer) {
                    known[n] = 2;
                    this.peers[n] = peer;
                    this.remoteOwned += peer.owned.length;
                    this.local.clock = Math.max(this.local.clock, peer.clock);
                    for (const member of peer.members) if (member !== this.name) names.add(member);
                    if (peer.census) censuses.push(peer.census);
                } else missing.push(n);
                if (limits[n] > 0 || peer?.request || peer?.pending.length) this.voters.push(n);
            }
            this.local.members = [this.name, ...names].sort();
            for (const n of missing) {
                const counts = censuses.filter((c) => Array.isArray(c[n])).map((c) => c[n].length);
                if (limits[n] > 0 || known[n] === 2) this.error = 'waiting_for_shard:' + n;
                else if (counts.length) this.remoteOwned += Math.max(...counts);
                else this.error = 'missing_shard_census:' + n;
            }
            // shardLimits may omit EVERY zero-CPU shard. A verified initial roster
            // includes offline rooms that the game runtime cannot enumerate locally.
            if (Object.keys(limits).length && !censuses.length) this.error = 'initial_census_required';
            this.publish();
        } catch {
            // Keep the last complete record when any peer cannot be decoded.
            this.local = null;
            this.error = 'intershard_unreadable';
        }
    }
    publish() {
        if (!this.local) return;
        try {
            const latest = this.channel.getLocal();
            if (latest !== this.lastRaw) this.document = unpack(latest).document;
            if (Date.now() - this.local.seenAt >= 30000) this.local.seenAt = Date.now();
            this.document[FIELD] = this.local;
            const raw = JSON.stringify(this.document);
            if (raw.length > 100000) throw Error('record_too_large');
            if (raw !== latest) {
                this.channel.setLocal(raw);
            }
            this.lastRaw = raw;
        } catch {
            this.error = 'intershard_unwritable';
        }
    }
    authorize(id) {
        if (this.error) {
            this.reason = this.error;
            return false;
        }
        if (!this.local) return true;
        this.requested = true;
        if (!this.local.request) {
            const seq = ++this.local.clock;
            this.local.request = { seq, id: [this.name, Game.time, seq].join('/'), held: false };
            this.publish();
        }
        const req = this.local.request;
        for (const n of this.voters) {
            const p = this.peers[n];
            if (!p || Date.now() - p.seenAt > 180000 || p.replies[this.name] !== req.id) {
                this.reason = 'awaiting_claim_reply:' + n;
                return false;
            }
            // Finish previously admitted work before yielding to a waiting shard.
            if (req.held && p.request && !this.local.pending.includes(id) && !this.admitted?.has(id)) {
                this.reason = 'yielding_claim_turn';
                return false;
            }
        }
        if (!req.held) {
            req.held = true;
            this.publish();
        }
        (this.admitted ||= new Set()).add(id);
        return !this.error;
    }
    finish(operations) {
        this.pending = Object.values(operations)
            .filter((o) => o.kind === 'colony' && o.status === 'active' && !this.owned.has(o.target))
            .map((o) => o.id)
            .concat(this.portalClaim ? [this.portalClaim.id] : [])
            .sort();
        if (!this.local) return;
        this.local.pending = this.pending;
        if (!this.requested || (this.local.request?.held && !this.local.pending.length))
            this.local.request = null;
        const own = this.local.request;
        for (const [n, p] of Object.entries(this.peers)) {
            if (!p.request) delete this.local.replies[n];
            else if (!own || (!own.held && precedes(p.request, n, own, this.name)))
                this.local.replies[n] = p.request.id;
        }
        this.publish();
    }
    peerPending() {
        return Object.values(this.peers).reduce((sum, p) => sum + p.pending.length, 0);
    }
    supportUsed(except) {
        const local = Object.values(this.operations).filter(
            (op) =>
                op.kind === 'colony' &&
                op.status === 'active' &&
                !this.owned.has(op.target) &&
                op.id !== except
        ).length;
        const incoming = Number(!!this.portalClaim && this.portalClaim.id !== except);
        return (
            local +
            incoming +
            this.establishing.length +
            Object.values(this.peers).reduce(
                (sum, peer) => sum + peer.pending.length + (peer.establishing?.length || 0),
                0
            )
        );
    }
    supportAvailable(id, limit) {
        return (
            this.supportUsed(id) < limit &&
            !this.voters.some((peer) => this.peers[peer] && !Array.isArray(this.peers[peer].establishing))
        );
    }
    status() {
        const otherPending = this.peerPending();
        const free = this.error
            ? null
            : Math.max(
                  0,
                  Game.gcl.level - this.owned.size - this.remoteOwned - this.pending.length - otherPending
              );
        return {
            reason: this.error || this.reason,
            free,
            localOwned: this.owned.size,
            remoteOwned: this.remoteOwned,
            supportUsed: this.supportUsed(),
            establishing: this.establishing,
            pending: this.pending,
            peers: Object.fromEntries(
                Object.entries(this.peers).map(([n, p]) => [
                    n,
                    {
                        owned: p.owned,
                        pending: p.pending,
                        establishing: p.establishing || [],
                        seenAt: p.seenAt
                    }
                ])
            )
        };
    }
}

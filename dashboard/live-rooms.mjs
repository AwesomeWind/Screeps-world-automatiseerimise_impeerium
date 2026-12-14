import { roomEntities } from './domain.mjs';
import { updateControllerForecast } from './room-progress.mjs';

const socketUrl = 'wss://screeps.com/socket/websocket';
const freshMs = 15_000;
const idleMs = 45_000;
const reconnectMs = 10_000;
const upgradeHistoryRetentionMs = 30 * 60_000;
const mergedObjectFields = ['store', 'storeCapacityResource', 'actionLog', 'spawning'];

function applyObjects(objects, delta, builds, tick) {
    for (const [id, patch] of Object.entries(delta)) {
        if (patch === null) {
            objects.delete(id);
            builds.delete(id);
        } else if (typeof patch === 'object' && !Array.isArray(patch)) {
            const previous = objects.get(id);
            const next = { ...previous, ...patch, _id: patch._id || previous?._id || id };
            for (const key of mergedObjectFields) {
                if (patch[key] && typeof patch[key] === 'object') next[key] = { ...previous?.[key], ...patch[key] };
            }
            if (patch.body && !Array.isArray(patch.body) && Array.isArray(previous?.body)) {
                next.body = previous.body.map((part, index) => ({ ...part, ...patch.body[index] }));
            }
            if (previous?.type === 'controller' && next.level !== previous.level) {
                next.progress = patch.progress ?? null;
                next.progressTotal = patch.progressTotal ?? null;
            }
            objects.set(id, next);
            if (next.type !== 'constructionSite') builds.delete(id);
            else if (tick !== null && Number.isFinite(previous?.progress) && next.progress > previous.progress)
                builds.set(id, tick);
        }
    }
}

export function createRoomFeed({ token, connect = (url) => new WebSocket(url), now = Date.now }) {
    const subscriptions = new Map();
    const upgradeHistory = new Map();

    function historyFor(channel, at) {
        for (const [name, history] of upgradeHistory)
            if (at - history.lastAt >= upgradeHistoryRetentionMs) upgradeHistory.delete(name);
        let history = upgradeHistory.get(channel);
        if (!history) {
            history = { samples: [], lastAt: at };
            upgradeHistory.set(channel, history);
        }
        return history;
    }

    function disconnect(entry) {
        const socket = entry.socket;
        entry.socket = null;
        entry.retryAt = now() + reconnectMs;
        if (socket && socket.readyState < 2) socket.close();
    }

    function start(entry, channel) {
        let socket;
        try {
            socket = connect(socketUrl);
        } catch {
            entry.retryAt = now() + reconnectMs;
            return;
        }
        entry.socket = socket;
        entry.activity = now();
        const objects = new Map();
        const builds = new Map();
        const upgrades = historyFor(channel, entry.activity);
        let authenticated = false;
        let first = true;
        socket.addEventListener('open', () => {
            if (entry.socket === socket) socket.send('auth ' + token);
        });
        socket.addEventListener('close', () => { if (entry.socket === socket) disconnect(entry); });
        socket.addEventListener('error', () => { if (entry.socket === socket) disconnect(entry); });
        socket.addEventListener('message', ({ data }) => {
            if (entry.socket !== socket || typeof data !== 'string') return;
            if (data.startsWith('auth ok ') && !authenticated) {
                authenticated = true;
                socket.send('subscribe ' + channel);
                return;
            }
            if (data.startsWith('auth ') && !authenticated) return disconnect(entry);
            if (!authenticated || !data.startsWith('[')) return;
            let frame;
            try { frame = JSON.parse(data); } catch { return; }
            const [topic, packet] = frame;
            if (topic !== channel || !packet?.objects || typeof packet.objects !== 'object'
                || Array.isArray(packet.objects)) return;
            const tick = Number.isInteger(packet.gameTime) ? packet.gameTime : null;
            if (!first && tick !== null && entry.frame.tick !== null && tick < entry.frame.tick) return;
            entry.activity = now();
            const count = builds.size;
            if (tick !== null) {
                for (const [id, changedAt] of builds) if (tick - changedAt >= 3) builds.delete(id);
            }
            if (first || Object.keys(packet.objects).length || count !== builds.size) {
                applyObjects(objects, packet.objects, builds, tick);
                entry.entities = roomEntities([...objects.values()], builds);
            }
            if (first || tick !== null)
                entry.forecast = updateControllerForecast(upgrades.samples, entry.entities, tick, entry.activity);
            if (tick !== null) upgrades.lastAt = entry.activity;
            entry.frame = { tick: tick ?? (first ? null : entry.frame.tick), receivedAt: entry.activity };
            first = false;
            entry.freshSocket = socket;
        });
    }

    function snapshot(entry, name) {
        if (!entry?.frame) return { name, source: 'waiting' };
        const live = entry.socket && entry.freshSocket === entry.socket && now() - entry.frame.receivedAt < freshMs;
        return {
            name, source: live ? 'stream' : 'stale', ...entry.frame,
            entities: entry.entities, forecast: live ? entry.forecast : null
        };
    }

    return {
        rooms(shard, names) {
            return names.map((name) => {
                const channel = 'room:' + shard + '/' + name;
                let entry = subscriptions.get(channel);
                if (!entry) {
                    entry = { retryAt: 0 };
                    entry.idle = setTimeout(() => {
                        disconnect(entry);
                        subscriptions.delete(channel);
                    }, idleMs).unref();
                    subscriptions.set(channel, entry);
                }
                entry.idle.refresh();
                if (entry.socket && now() - entry.activity >= 2 * freshMs) disconnect(entry);
                if (!entry.socket && now() >= entry.retryAt) start(entry, channel);
                return snapshot(entry, name);
            });
        },
        peek(shard, name) {
            return snapshot(subscriptions.get('room:' + shard + '/' + name), name);
        },
        close() {
            for (const entry of subscriptions.values()) {
                clearTimeout(entry.idle);
                disconnect(entry);
            }
            subscriptions.clear();
            upgradeHistory.clear();
        }
    };
}

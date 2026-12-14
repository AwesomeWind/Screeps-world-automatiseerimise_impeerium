import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { aggregateLedger, previewPolicy, strategyView } from './domain.mjs';
import { createDemoProvider } from './demo.mjs';
import { createLiveProvider } from './live.mjs';

const assets = new Map([
    ['/', ['index.html', 'text/html']],
    ['/theme.css', ['theme.css', 'text/css']],
    ['/app.mjs', ['app.mjs', 'text/javascript']]
]);

function json(res, status, data) {
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(data));
}

async function body(req) {
    const chunks = [];
    let size = 0;
    for await (const bytes of req) {
        size += bytes.length;
        if (size > 4096) throw Error('表单数据过长。');
        chunks.push(bytes);
    }
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

export function createDashboardServer(provider) {
    const drafts = new Map();
    const applying = new Set();
    const server = createServer(async (req, res) => {
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('Referrer-Policy', 'no-referrer');
        res.setHeader('Content-Security-Policy',
            "default-src 'self'; img-src 'self' data:; style-src 'self'; frame-ancestors 'none'; base-uri 'none'");
        const host = req.headers.host;
        if (!/^(127\.0\.0\.1|localhost)(:\d+)?$/.test(host || '')) return json(res, 403, { error: '此工作台仅供本机访问。' });
        const origin = 'http://' + host;
        try {
            const url = new URL(req.url, origin);
            const shard = url.searchParams.get('shard') || undefined;
            if (req.method === 'GET' && assets.has(url.pathname)) {
                const [file, mime] = assets.get(url.pathname);
                const output = await readFile(new URL('./public/' + file, import.meta.url));
                res.writeHead(200, { 'Content-Type': mime + '; charset=utf-8', 'Cache-Control': 'no-store' });
                return res.end(output);
            }
            if (req.method === 'GET' && url.pathname === '/api/dashboard') {
                const view = url.searchParams.get('view');
                const { rawPolicy, ...data } = await provider.dashboard(shard,
                    view === 'strategy' || view === 'earnings' ? view : 'rooms');
                return json(res, 200, { ...data, writable: provider.writable,
                    strategy: rawPolicy ? strategyView(rawPolicy, data.shards[data.shard]) : null });
            }
            if (req.method === 'GET' && url.pathname === '/api/earnings')
                return json(res, 200, aggregateLedger(await provider.ledger()));
            if (req.method === 'GET' && url.pathname === '/api/rooms/live')
                return json(res, 200, provider.liveRooms ? await provider.liveRooms(shard, url.searchParams.get('room'))
                    : { shard, rooms: [] });
            if (req.method === 'GET' && url.pathname === '/api/rooms/events') {
                const room = url.searchParams.get('room');
                if (!shard || !room || !provider.roomHistory) return json(res, 404, { error: '房间运行记录不可用。' });
                const record = await provider.roomHistory(shard, room);
                return record ? json(res, 200, record) : json(res, 404, { error: '房间不在当前范围。' });
            }

            if (req.method !== 'POST' || !['/api/strategy/preview', '/api/strategy/apply'].includes(url.pathname))
                return json(res, 404, { error: '没有匹配的操作。' });
            if (req.headers.origin !== origin) return json(res, 403, { error: '请在本机工作台提交。' });
            let input;
            try { input = await body(req); } catch { return json(res, 400, { error: '表单格式无效。' }); }
            if (!input || typeof input !== 'object') return json(res, 400, { error: '表单格式无效。' });
            if (url.pathname.endsWith('/preview')) {
                if (typeof input.shard !== 'string') return json(res, 400, { error: '请选择分片。' });
                const { rawPolicy, rooms } = await provider.policyState(input.shard);
                let change;
                try { change = previewPolicy(rawPolicy, rooms, input.key, input.value); } catch {
                    return json(res, 400, { error: '请填写有效的策略值。' });
                }
                const id = randomUUID();
                const expiresAt = Date.now() + 120_000;
                for (const [key, draft] of drafts) if (draft.expiresAt <= Date.now()) drafts.delete(key);
                drafts.set(id, { change, shard: input.shard, expiresAt });
                return json(res, 200, { ...change, id, expiresAt, writable: provider.writable });
            }
            const draft = drafts.get(input.id);
            if (!draft || draft.expiresAt <= Date.now()) return json(res, 409, { error: '预览已使用或已过期。请重新预览。' });
            if (!provider.writable) return json(res, 403, { error: '当前连接为只读。' });
            const lane = draft.shard + '/' + draft.change.key;
            if (applying.has(lane)) return json(res, 409, { error: '这个参数已有修改在核对。' });
            applying.add(lane);
            drafts.delete(input.id);
            try {
                const { rawPolicy, rooms } = await provider.policyState(draft.shard);
                const active = previewPolicy(rawPolicy, rooms, draft.change.key, draft.change.after);
                if (active.before !== draft.change.before || active.source !== draft.change.source ||
                    JSON.stringify(active.rooms) !== JSON.stringify(draft.change.rooms))
                    return json(res, 409, { error: '策略已发生变化。请重新预览。' });
                const receipt = await provider.apply(draft.shard, draft.change);
                return json(res, 200, receipt);
            } finally {
                applying.delete(lane);
            }
        } catch (error) {
            return json(res, 502, { error: error.message || '连接暂时不可用。' });
        }
    });
    server.on('close', () => provider.close?.());
    return server;
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
    const flags = process.argv.slice(2);
    const port = Number(flags.find((flag) => flag.startsWith('--port='))?.split('=')[1] || 8787);
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw Error('端口无效。');
    const provider = flags.includes('--live')
        ? await createLiveProvider({ writes: flags.includes('--write-policy') })
        : createDemoProvider();
    createDashboardServer(provider).listen(port, '127.0.0.1', () => {
        const source = flags.includes('--live') ? (provider.writable ? '官服策略控制' : '官服只读') : '演示';
        console.log('Colony Dashboard · ' + source + ' · http://127.0.0.1:' + port);
        provider.startObservation?.();
    });
}

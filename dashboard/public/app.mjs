const view = document.querySelector('#view');
const shardSelect = document.querySelector('#shard');
const refreshButton = document.querySelector('#refresh');
const dialog = document.querySelector('#policy-dialog');
const form = document.querySelector('#policy-form');
const message = document.querySelector('#edit-message');
const submit = document.querySelector('#submit-policy');
const state = {
    dashboard: null, earnings: null, period: 'hours', earningsMetric: 'net', shard: null,
    earningsComparison: 'today',
    dashboardError: '', ledgerError: '', request: 0, inspector: null,
    field: null, draft: null, editSequence: 0,
    roomFrames: new Map(), frameStamp: '', roomRequest: false, lastRoomRead: -Infinity,
    histories: new Map(), historyRequests: new Set(), selectedEvent: null
};
const earningsPeriods = {
    hours: { label: '24 个小时段', detail: '逐小时' },
    hours72: { label: '72 个小时段', detail: '逐小时' },
    days: { label: '7 天', detail: '逐日' }
};
const earningsMetrics = { net: '时段净收益', cumulativeNet: '累计净收益' };
const earningsComparisons = {
    today: { label: '今日净收益', baseline: '昨日同期' },
    rolling24: { label: '最近 24 小时净收益', baseline: '前 24 小时' }
};
const num = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 2 });
const hours = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 1 });
const time = new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', hour: '2-digit', minute: '2-digit', hour12: false });
const secondTime = new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Shanghai', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false
});
const date = new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', month: '2-digit', day: '2-digit' });
const dateTime = new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Shanghai', year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false
});
const labels = {
    stable: '稳定', threatened: '遇敌', hostiles: '发现敌方单位', recovering: '恢复中', haul_backlog: '运输积压',
    sustained_surplus: '储备充足', confirming_surplus: '观察储备', below_reserve: '低于储备线',
    missing_harvest: '采集缺员', missing_haul: '运输缺员', missing_spawn: '孵化设施缺失',
    spawn_saturated: '孵化繁忙', reserves_falling: '库存下降', advance_controller: '推进控制器',
    gain_gcl: '积累 GCL', produce: '工业生产', rebuild: '恢复基建', defend: '防御优先',
    first_spawn: '建造首座 Spawn', restore_income: '恢复采运', unlock_extensions: '解锁 Extension',
    build_tower: '建造 Tower', build_storage: '建造 Storage', rebuild_reserve: '补充储备',
    rebuilding_reserve: '补充储备', build_terminal: '建造 Terminal',
    verify_delivery: '验证交付', check_income: '观察入库', safety: '暂缓施工变更',
    capacity_shortfall: '运力不足', route_detour: '正重新寻路', maintaining: '维持采运',
    recovered: '采运已恢复', draining: '正在恢复', default: '默认', empire: '帝国设置', room: '房间例外',
    room_safety: '房间安全约束', storage_full: '仓库满载',
    energy: '能源', pixel: 'Pixel', OH: 'OH', market: '市场其他商品', other: '其他流水',
    purchase: '市场采购', fees: '订单费用', source: '能源矿', container: 'Container', spawn: 'Spawn',
    storage: 'Storage', terminal: 'Terminal', controller: '控制器', road: '道路', rampart: 'Rampart',
    extension: 'Extension', tower: 'Tower', lab: 'Lab', factory: 'Factory', link: 'Link',
    mineral: '矿物', extractor: 'Extractor', constructedWall: '墙', creep: 'Creep',
    constructionSite: '工地', resource: '掉落资源', tombstone: '墓碑', ruin: '废墟',
    deposit: '特殊矿藏', portal: '传送门', observer: 'Observer', nuker: 'Nuker', powerSpawn: 'Power Spawn',
    miner: '矿工', mineralMiner: '矿物矿工', mineralHauler: '矿物运输工', hauler: '运输工',
    worker: '工人', distributor: '分发工', repairer: '维修工', upgrader: '升级工',
    powerCreep: 'Power Creep', invaderCore: 'Invader Core', replaced_perimeter: '换线后冗余',
    controller_link_idle: '保级 Link 闲置', controller_container_idle: '保级 Container 闲置',
    controller_cover_idle: '保级罩闲置', unfinished_construction: '基建施工优先',
    routine: '常规保级', recent_attack: '近期遇袭', income_loss: '入库下滑', missing_supply_role: '供能缺员',
    standby: '待机', upgrading: '保级中', no_access: '控制器不通', upgrade_blocked: '升级受限',
    under_attack: '遭遇入侵', restoring_spawn: '优先恢复孵化', sealed: '外围已闭合',
    building: '施工中', waiting: '等待开工', paused: '已暂缓', off: '未开启'
};
const objectColor = {
    source: '#79bb6c', controller: '#edba74', spawn: '#ac91ff', storage: '#63d1d1',
    terminal: '#71adc9', extension: '#8391bd', lab: '#d291d0', tower: '#e19265',
    factory: '#aa8c7b', link: '#70b798', container: '#a2a7c2', rampart: '#70ae8f',
    mineral: '#e2add0', constructedWall: '#18202b', creep: '#f0f4ff', extractor: '#cbb39d',
    invaderCore: '#c74870', observer: '#9fb0de', nuker: '#b4a087', powerSpawn: '#c89599',
    portal: '#ae8fec', deposit: '#cfaa6a', resource: '#ddbf77', energy: '#ddbf77',
    tombstone: '#a6a8bb', ruin: '#a6a8bb', road: '#8292a8'
};
const html = (value) => String(value ?? '').replace(/[&<>"']/g,
    (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
const format = (x) => Number.isFinite(x) ? num.format(x) : '—';
const signed = (x) => Number.isFinite(x) ? (x > 0 ? '+' : '') + format(x) : '—';
const localLabel = (key) => labels[key] || (/^rcl\d$/.test(key || '') ? '推进 RCL ' + key.slice(3) : key || '待采样');
const policyValue = (v) => typeof v === 'boolean' ? (v ? '允许' : '暂停') : format(v);
const currentRoute = () => location.hash.slice(1) || 'overview';
const selectedRoomName = () => currentRoute().startsWith('room/') ? currentRoute().slice(5) : null;
const historyKey = (room) => state.shard + '/' + room;
function ownedRooms() {
    return (state.dashboard?.rooms || []).map((room) => {
        const frame = state.roomFrames.get(room.name);
        if (!frame) return room;
        if (!frame.entities || (frame.source === 'stale' && frame.receivedAt < (room.entityReceivedAt || 0))) {
            return { ...room, forecast: null, entitySource: room.entitySource === 'stream' ? 'stale' : room.entitySource ?? frame.source };
        }
        const fields = new Map(room.fields.map((field) => [field.id, field]));
        for (const field of frame.entities.fieldWaiting) fields.set(field.id, { ...fields.get(field.id), ...field });
        return {
            ...room, ...frame.entities, fields: [...fields.values()], observed: true,
            entitySource: frame.source, entityTick: frame.tick, entityReceivedAt: frame.receivedAt,
            forecast: frame.source === 'stream' ? frame.forecast ?? null : null
        };
    });
}
const isHealthy = (r) => r.health === 'stable' && r.reason === 'sustained_surplus';

function latestRoomTick() {
    let tick = state.dashboard?.tick;
    for (const frame of state.roomFrames.values()) {
        if (frame.source === 'stream' && Number.isSafeInteger(frame.tick) && (tick == null || frame.tick > tick)) tick = frame.tick;
    }
    return tick;
}

function roomFreshness(room) {
    const received = Number.isFinite(room.entityReceivedAt) ? ' ' + secondTime.format(room.entityReceivedAt) : '';
    if (room.entitySource === 'stream') return '实况' + received;
    if (room.entitySource === 'stale') return '房间流待续 · 上次' + received;
    if (room.entitySource === 'waiting') return '等待房间推送' + received;
    if (room.entitySource === 'sample') return '房间采样' + received;
    return '';
}

async function request(path, options) {
    const response = await fetch(path, options);
    const data = await response.json();
    if (!response.ok) throw Error(data.error || '连接暂时不可用。');
    return data;
}
function post(path, data) {
    return request(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(data) });
}

async function refresh() {
    const sequence = ++state.request;
    refreshButton.disabled = true;
    try {
        const query = new URLSearchParams();
        const dashboardView = showingRooms() ? 'rooms' : currentRoute();
        if (state.shard) query.set('shard', state.shard);
        if (dashboardView !== 'rooms') query.set('view', dashboardView);
        const next = await request('/api/dashboard?' + query);
        if (sequence !== state.request) return;
        if (state.dashboard?.shard !== next.shard) {
            state.roomFrames = new Map();
            state.frameStamp = '';
        } else if (dashboardView !== 'rooms' && next.mode === 'live') {
            next.rooms = state.dashboard.rooms;
            next.tick = state.dashboard.tick;
            if (dashboardView === 'earnings') next.strategy = state.dashboard.strategy;
        }
        state.dashboard = next;
        state.dashboardError = '';
        state.shard = next.shard;
    } catch (error) {
        if (sequence !== state.request) return;
        state.dashboardError = error.message;
    } finally {
        if (sequence === state.request) {
            refreshButton.disabled = false;
            render();
            refreshRoomFeed();
            refreshRoomHistory();
        }
    }
}

async function refreshRoomHistory() {
    const room = selectedRoomName();
    if (!room || !state.dashboard || state.dashboard.shard !== state.shard ||
        !state.dashboard.rooms.some((item) => item.name === room)) return;
    const key = historyKey(room);
    if (state.historyRequests.has(key)) return;
    state.historyRequests.add(key);
    try {
        const query = new URLSearchParams({ shard: state.shard, room });
        state.histories.set(key, await request('/api/rooms/events?' + query));
    } catch (error) {
        state.histories.set(key, { ...state.histories.get(key), error: error.message });
    } finally {
        state.historyRequests.delete(key);
        if (selectedRoomName() === room && historyKey(room) === key) updateTimeline();
    }
}

function showingRooms() {
    return !['earnings', 'strategy'].includes(currentRoute());
}

async function refreshRoomFeed() {
    if (state.roomRequest || state.dashboard?.mode !== 'live' || state.dashboard.shard !== state.shard ||
        !showingRooms() || document.hidden) return;
    const shard = state.shard;
    const room = selectedRoomName();
    const query = new URLSearchParams({ shard });
    if (room) query.set('room', room);
    state.roomRequest = true;
    state.lastRoomRead = performance.now();
    try {
        const data = await request('/api/rooms/live?' + query);
        if (state.shard !== shard || data.shard !== shard || selectedRoomName() !== room) return;
        setRoomFrames(data.rooms);
    } catch {
        if (state.shard === shard && selectedRoomName() === room) {
            setRoomFrames([...state.roomFrames.values()].filter((frame) => !room || frame.name === room)
                .map((frame) => ({ ...frame, source: 'stale', forecast: null })));
        }
    } finally {
        state.roomRequest = false;
    }
}

function setRoomFrames(frames) {
    const byName = new Map(state.roomFrames);
    for (const frame of frames) byName.set(frame.name, frame);
    const stamp = JSON.stringify([...byName.values()].map((frame) => [frame.name, frame.source, frame.tick, frame.receivedAt]));
    if (stamp === state.frameStamp) return;
    state.frameStamp = stamp;
    state.roomFrames = byName;
    const roomList = view.querySelector('#room-live-list');
    const detailPanel = view.querySelector('#room-live-detail');
    const previousLink = document.activeElement?.closest('#room-live-list a, #room-live-detail a')?.getAttribute('href');
    const rooms = ownedRooms();
    if (roomList && rooms.length) roomList.innerHTML = rooms.map(roomCard).join('');
    if (detailPanel) {
        const room = rooms.find((item) => currentRoute() === 'room/' + item.name);
        if (room) updateRoomDetail(detailPanel, room);
    }
    if (previousLink)
        Array.from(view.querySelectorAll('a')).find((link) => link.getAttribute('href') === previousLink)
            ?.focus({ preventScroll: true });
    const energy = view.querySelector('#live-room-energy');
    if (energy) energy.textContent = format(totalRoomEnergy(rooms));
    const tick = view.querySelector('#live-room-tick');
    if (tick) tick.textContent = format(latestRoomTick());
    paintMaps();
}

const showingEarnings = () => ['overview', 'earnings'].includes(currentRoute());

async function loadEarnings() {
    try {
        state.earnings = await request('/api/earnings');
        state.ledgerError = '';
    } catch (error) {
        state.ledgerError = error.message;
    }
    if (showingEarnings()) render();
}

function refreshVisibleData() {
    refresh();
    if (showingEarnings()) loadEarnings();
}

function header(title, subtitle, action = '') {
    return `<header class="page-header"><div><h1>${title}</h1><p>${subtitle}</p></div>
        ${action ? `<div class="page-actions">${action}</div>` : ''}</header>`;
}
function kpi(icon, label, value, detail, color = '', id = '') {
    return `<section class="card kpi"><div class="kpi-label"><span class="kpi-glyph" aria-hidden="true">${icon}</span>${label}</div>
        <strong ${id ? `id="${id}"` : ''} class="kpi-value ${color}">${value}</strong><small>${detail}</small></section>`;
}
const earningsTone = (value) => value > 0 ? 'positive' : value < 0 ? 'negative' : 'muted';
const observedNet = (window) => window && window.coverage !== 'unknown' ? window.net : null;

function comparisonCard(key, { label, baseline }) {
    const comparison = state.earnings?.comparisons?.[key];
    const { current, previous, delta } = comparison ?? {};
    const at = current ? ` · 截至 ${date.format(current.to)} ${time.format(current.to)}` : '';
    const percentage = Number.isFinite(delta?.percent) ? `（${signed(delta.percent)}%）` : '';
    const direction = delta?.net > 0 ? '上升' : delta?.net < 0 ? '下降' : '持平';
    return `<button type="button" class="card comparison-card" data-earnings-comparison="${key}" aria-controls="earnings-drivers" aria-pressed="${state.earningsComparison === key}">
        <span class="comparison-label">${label}${current?.coverage === 'partial' ? ' · 部分覆盖' : ''}</span>
        <strong class="comparison-amount">${signed(observedNet(current))}</strong>
        <span class="comparison-reference">${baseline} ${signed(observedNet(previous))}${previous?.coverage === 'partial' ? '（部分覆盖）' : ''}${at}</span>
        <span class="comparison-change ${earningsTone(delta?.net)}">${delta
            ? `净收益${direction} · ${signed(delta.net)}${percentage}` : comparison ? '流水覆盖不足，暂不可比' : '等待可比流水'}</span>
    </button>`;
}

function comparisonWindow({ from, to }) {
    const first = date.format(from);
    const last = date.format(to);
    return `${first} ${time.format(from)}–${last === first ? '' : last + ' '}${time.format(to)}`;
}

function saleComparison(sales) {
    if (!sales) return '—';
    const { previousQuantity, currentQuantity, previousPrice, currentPrice, quantityImpact, priceImpact } = sales;
    const values = `销量 ${format(previousQuantity)} → ${format(currentQuantity)} · 成交均价 ${format(previousPrice)} → ${format(currentPrice)}`;
    return `<span>${values}</span>${Number.isFinite(quantityImpact)
        ? `<small title="数量影响按前段均价计算，均价影响按本段销量计算">数量影响 ${signed(quantityImpact)} · 均价影响 ${signed(priceImpact)}</small>` : ''}`;
}

function driversPanel() {
    const comparison = state.earnings?.comparisons?.[state.earningsComparison];
    const columns = earningsComparisons[state.earningsComparison];
    const subtitle = comparison
        ? `本段 ${comparisonWindow(comparison.current)} · 对比 ${comparisonWindow(comparison.previous)}` : '';
    const details = comparison?.drivers ?? [];
    const content = !comparison?.delta ? (comparison ? '两段流水补齐后可查看变化来源。' : '等待两段可比流水。')
        : '两个时段均无已结算的收支。';
    return `<section id="earnings-drivers" class="card panel comparison-drivers" aria-labelledby="earnings-drivers-title">
        <div class="panel-head"><div><h2 id="earnings-drivers-title">净收益变化来源</h2>${subtitle ? `<p>${subtitle}</p>` : ''}</div></div>
        ${details.length ? `<div class="table-scroll"><table><thead><tr>
            <th scope="col">来源</th><th scope="col" class="number">${columns.baseline}</th><th scope="col" class="number">本段</th>
            <th scope="col" class="number">净收益变化</th><th scope="col">成交量与均价</th>
        </tr></thead><tbody>${details.map((row) => {
            const name = row.key === 'other' ? (row.kind === 'income' ? '其他入账' : '其他支出') : localLabel(row.key);
            const amount = (value) => row.kind === 'expenses' ? signed(-value) : format(value);
            return `<tr><th scope="row">${html(name)}</th><td class="number mono">${amount(row.previous)}</td>
                <td class="number mono">${amount(row.current)}</td><td class="number mono ${earningsTone(row.netChange)}">${signed(row.netChange)}</td>
                <td class="comparison-sales">${saleComparison(row.sales)}</td></tr>`;
        }).join('')}</tbody></table></div>` : `<p class="empty">${content}</p>`}
    </section>`;
}

function chartPanel() {
    const earnings = state.earnings;
    const period = earnings?.[state.period];
    const total = period?.coverage === 'unknown' ? null : period?.totals;
    const selection = earningsPeriods[state.period];
    const metric = earningsMetrics[state.earningsMetric];
    const firstCovered = earnings?.coveredFrom;
    const last = period?.buckets.at(-1);
    const chartFrom = period?.buckets[0]?.start;
    const chartThrough = Math.min(last?.end - 1, earnings?.syncedAt);
    const chartWindow = chartFrom <= chartThrough ? ` · ${comparisonWindow({ from: chartFrom, to: chartThrough })}` : '';
    const openDay = state.period === 'days' && last?.open && last.coverage !== 'unknown';
    const hasGaps = earnings?.coverageRanges?.length > 1;
    const retry = hasGaps && earnings.retryAt ? ` · ${date.format(earnings.retryAt)} ${time.format(earnings.retryAt)} 后续补` : '';
    const dataLabel = state.ledgerError && !period ? html(state.ledgerError) : firstCovered
        ? `最早已读 ${date.format(firstCovered)} ${time.format(firstCovered)} · 更新至 ${date.format(earnings.syncedAt)} ${time.format(earnings.syncedAt)}${hasGaps ? ' · 存在待补齐区间' : ''}${retry}`
        : earnings ? '暂无已同步流水' : '正在读取市场流水';
    return `<section class="card panel"><div class="panel-head"><div><h2>Credits 收益</h2><p>${selection.detail}${chartWindow} · 北京时间</p></div></div>
        <div class="chart-controls">
            <div class="switch" role="group" aria-label="收益时间范围">
                ${Object.entries(earningsPeriods).map(([key, option]) =>
                    `<button data-period="${key}" aria-pressed="${state.period === key}">${option.label}</button>`).join('')}
            </div>
            <div class="switch" role="group" aria-label="收益指标">
                ${Object.entries(earningsMetrics).map(([key, label]) =>
                    `<button data-earnings-metric="${key}" aria-pressed="${state.earningsMetric === key}">${label}</button>`).join('')}
            </div>
        </div>
        <div class="chart-totals"><div><small>${period?.coverage === 'partial' ? '已覆盖区间净收益' : '净收益'}</small><b class="${(total?.net ?? 0) < 0 ? 'negative' : 'positive'}">${signed(total?.net)}</b></div>
        <div><small>入账</small><b>${format(total?.income)}</b></div><div><small>支出</small><b>${format(total?.expense)}</b></div></div>
        <div class="plot"><canvas id="earnings-plot" aria-label="${selection.label}${metric}曲线"></canvas><output id="chart-tip" class="chart-tip" hidden></output></div>
        <div class="chart-key"><span class="key-line"></span>${state.earningsMetric === 'net' ? metric : '连续覆盖区间累计'}<span class="key-gap"></span>待覆盖区间${openDay ? `<span class="key-open"></span>今日截至 ${time.format(earnings.syncedAt)}` : ''}</div>
        <div class="chart-key">${dataLabel}${state.ledgerError && period ? ' · 上次可用采样' : ''}</div></section>`;
}
function sourcesPanel() {
    const p = state.earnings?.[state.period];
    const income = p?.breakdown.income || [];
    const expenses = p?.breakdown.expenses || [];
    return `<section class="card panel"><div class="panel-head"><div><h2>收益来源</h2><p>按成交资源归因</p></div></div>
        <ul class="source-list">${income.length ? income.slice(0, 5).map((row) => {
            const share = p.totals.income ? row.amount / p.totals.income : 0;
            return `<li><div class="source-line"><span>${html(localLabel(row.key))}</span><b>${format(row.amount)}</b></div>
                <div class="meter"><canvas data-share="${share}" aria-label="占比 ${Math.round(share * 100)}%"></canvas></div></li>`;
        }).join('') : '<li class="empty">当前覆盖期内暂无收入记录。</li>'}</ul>
        <div class="expense-box">${expenses.length ? expenses.map((row) => {
            return `<p class="source-line"><span>${html(localLabel(row.key))}</span><b>${signed(-row.amount)}</b></p>`;
        }).join('') : '<p>当前覆盖期内暂无支出记录。</p>'}</div></section>`;
}
const confirmedAttack = (event) => event.hits > 0 || event.controllerHits > 0;

function roomAlert(room) {
    const event = room.latestThreat;
    if (!event) return '';
    if (event.endedTick == null) return '<span class="badge danger">警戒中</span>';
    if (Date.now() - event.endedAt > 24 * 3_600_000) return '';
    return confirmedAttack(event) ? '<span class="badge danger">近 24 小时遇袭</span>'
        : '<span class="badge warn">近 24 小时发现敌方</span>';
}

function roomCard(room) {
    const waiting = room.fields.reduce((sum, field) => sum + (field.waiting || 0), 0);
    return `<a class="card room-card" href="#room/${html(room.name)}">
        <div class="mini-map"><canvas aria-label="${html(room.name)} 地形与设施" data-room="${html(room.name)}"></canvas></div>
        <div class="room-info"><div class="room-title"><h3>${html(room.name)}</h3><span class="badge">RCL ${format(room.rcl)}</span></div>
        <p class="room-state"><span class="badge ${isHealthy(room) && room.observed !== false ? 'good' : 'warn'}">${room.observed === false
            ? '实体待采样' : html(localLabel(room.reason || room.health))}</span>${roomAlert(room)}</p>
        <div class="room-metrics"><div><small>仓储能量</small><b class="mono">${format(room.energy)}</b></div>
        <div><small>矿旁待运</small><b class="mono">${room.fields.length ? format(waiting) : '—'}</b></div></div>
        ${roomFreshness(room) ? `<small class="room-freshness">${roomFreshness(room)}</small>` : ''}
        <span class="room-link">查看房间 ↗</span></div></a>`;
}
function roomsCards() {
    const rooms = ownedRooms();
    return rooms.length ? `<div class="rooms-grid" id="room-live-list">${rooms.map(roomCard).join('')}</div>`
        : '<section class="card panel empty">该分片暂无可读房间。</section>';
}
function totalRoomEnergy(rooms) {
    const known = rooms.filter((room) => Number.isFinite(room.energy));
    return known.length ? known.reduce((sum, room) => sum + room.energy, 0) : null;
}
function overview() {
    const d = state.dashboard;
    const known = ownedRooms().filter((room) => Number.isFinite(room.energy));
    const energy = totalRoomEnergy(ownedRooms());
    const today = state.earnings?.today;
    const signals = ownedRooms().filter((room) => !!room.health && !isHealthy(room)).length;
    return header('帝国总览', `<span class="mono">${html(d.shard)}</span> · 源 tick <span id="live-room-tick" class="mono">${format(latestRoomTick())}</span>`,
        '<a class="button primary" href="#strategy">调整策略 <span aria-hidden="true">↗</span></a>') +
        `<div class="kpis">
        ${kpi('₡','Credits 余额',format(d.account.credits),'账号余额')}
        ${kpi('↗','今日净收益',signed(today?.net),today?.coverage === 'partial' ? '北京时间 · 流水覆盖部分' : '北京时间', (today?.net ?? 0) < 0 ? 'negative' : 'positive')}
        ${kpi('▤','仓储能量',format(energy),`仓储可读 ${known.length} / ${ownedRooms().length} 间`,'','live-room-energy')}
        ${kpi('⌗','持有房间',format(ownedRooms().length),signals ? `${signals} 间需要关注` : '当前分片')}
        </div><div class="analytics">${chartPanel()}${sourcesPanel()}</div>
        <div class="section-head"><h2>房间运行图</h2><a href="#rooms">全部房间 ↗</a></div>${roomsCards()}`;
}
function ledgerTable() {
    const rows = state.earnings?.recent || [];
    const entryName = (row) => ({
        'market.sell': '销售', 'market.buy': '采购',
        'market.createOrder': '开单费用', 'market.extendOrder': '扩单费用', 'market.changeOrderPrice': '调价费用'
    })[row.type] || '结算';
    return `<div class="section-head"><h2>最近流水</h2></div>
        <section class="card table-card table-scroll">${rows.length ? `<table><thead><tr><th>北京时间</th><th>来源</th><th>资源</th><th>分片</th><th class="number">Credits</th></tr></thead>
        <tbody>${rows.map((row) => `<tr><td class="mono">${date.format(row.at)} ${time.format(row.at)}</td><td>${entryName(row)}</td>
            <td>${html(row.resource ? localLabel(row.resource) : '—')}</td><td class="mono">${html(row.shard || '—')}</td>
            <td class="number mono ${row.change >= 0 ? 'positive' : 'negative'}">${signed(row.change)}</td></tr>`).join('')}</tbody></table>`
        : '<p class="empty panel">暂无可用流水。</p>'}</section>`;
}
function earningsPage() {
    return header('经营收益', '账号已结算 Credits · 北京时间') +
        `<div class="earnings-comparisons" role="group" aria-label="净收益对比时段">
            ${Object.entries(earningsComparisons).map(([key, option]) => comparisonCard(key, option)).join('')}
        </div><div class="analytics">${chartPanel()}${sourcesPanel()}</div>` + driversPanel() + ledgerTable();
}

function roomObservation(room) {
    const feed = roomFreshness(room);
    const sampled = Number.isFinite(room.summarySampledAt) ? ' · 采样 ' + secondTime.format(room.summarySampledAt) : '';
    const entityTick = Number.isFinite(room.entityTick) ? ' · 实体 tick <span class="mono">' + format(room.entityTick) + '</span>' : '';
    return `Bot 摘要 tick <span class="mono">${format(room.tick)}</span>${sampled}${feed ? ' · ' + feed + entityTick : ''}`;
}

function roomStage(room) {
    if (room.phase === 'outpost' || room.goal === 'first_spawn' || room.rcl === 1) return '起步建站';
    if (room.rcl === 2) return '初期建设';
    if (room.rcl >= 3 && room.rcl <= 5) return '基建扩容';
    if (room.rcl >= 6 && room.rcl <= 7) return '产业扩展';
    return room.rcl === 8 ? '成熟经营' : '阶段待采样';
}

function threatBadge(room) {
    if (!Number.isFinite(room.hostiles)) return { text: '敌情待采样', tone: '' };
    if (room.entitySource === 'stale') return { text: '推送待续 · 上次敌方 ' + room.hostiles, tone: 'warn' };
    const prefix = room.entitySource === 'sample' ? '采样 · ' : '';
    return { text: prefix + (room.hostiles ? '敌方 ' + room.hostiles : '未见敌方'), tone: room.hostiles ? 'danger' : '' };
}

function controllerOutlook(room) {
    if (room.rcl === 8) {
        const care = room.controllerCare;
        return `<div class="room-outlook"><strong>RCL 8 已满级</strong>${care
            ? `<small>${html(localLabel(care.reason))} · ${html(localLabel(care.state))} · 降级倒计时 ${format(care.remaining)} tick</small>`
            : ''}</div>`;
    }
    if (!Number.isFinite(room.rcl) || !Number.isFinite(room.progressTotal) || !Number.isFinite(room.progress))
        return '<p class="detail-note">等待控制器进度采样。</p>';
    const forecast = room.forecast;
    const trend = { accelerating: '推进加快', steady: '推进平稳', slowing: '推进放缓' };
    const remaining = Math.max(0, room.progressTotal - room.progress);
    let timing = '等待连续游戏 tick 计算推进速度';
    let arrival = '';
    let basis = '';
    if (room.entitySource === 'stale') timing = '房间推送待续，预计时间暂不可用';
    else if (forecast?.state === 'stalled') timing = `最近 ${format(forecast.elapsed)} tick 未增长，暂无预计时间`;
    else if (forecast?.state === 'collecting' && Number.isFinite(forecast.requiredTicks)) {
        timing = forecast.awaitingProgress ? `近 ${format(forecast.elapsed)} tick 暂无进度变化`
            : `已采样 ${format(forecast.elapsed)} / ${format(forecast.requiredTicks)} tick`;
    } else if (forecast?.state === 'advancing') {
        if (Number.isFinite(forecast.estimatedAt)) {
            const dateLabel = '预计 ' + dateTime.format(forecast.estimatedAt);
            const remainingMs = forecast.estimatedAt - (room.entityReceivedAt ?? state.dashboard?.sampledAt);
            if (Number.isFinite(remainingMs) && remainingMs > 0) {
                const duration = remainingMs < 3_600_000
                    ? Math.ceil(remainingMs / 60_000) + ' 分钟'
                    : hours.format(remainingMs / 3_600_000) + ' 小时';
                timing = '预计还需 ' + duration;
                arrival = dateLabel;
            } else timing = dateLabel;
        } else timing = '预计时间暂不可用';
        const estimateLabel = forecast.provisional ? '初步预估' : trend[forecast.trend];
        basis = `${estimateLabel} · ${format(forecast.rate)} 点/tick · 按近 ${format(forecast.elapsed)} tick 外推`;
    }
    return `<div class="room-outlook">
        <div class="outlook-meter"><strong>下一阶段 · RCL ${room.rcl + 1}</strong>
            <span class="mono">${format(room.progress)} / ${format(room.progressTotal)}</span></div>
        <progress max="${room.progressTotal}" value="${room.progress}" aria-label="下一阶段控制器进度"></progress>
        <div class="outlook-meter"><strong data-eta-state="${html(forecast?.state || 'unknown')}">${timing}</strong>
            <span>剩余 ${format(remaining)} 点</span></div>
        ${arrival ? `<small>${arrival}</small>` : ''}
        ${basis ? `<small>${basis}</small>` : ''}</div>`;
}

function roomStatus(room) {
    const threat = threatBadge(room);
    const perimeter = room.perimeter?.state;
    return `<div class="room-stage-summary">
        <div class="room-stage-line"><h2>${roomStage(room)}</h2><span class="badge stage-rcl">RCL ${format(room.rcl)}</span></div>
        <div class="room-status-tags">
            <span class="badge ${room.health === 'threatened' ? 'danger' : isHealthy(room) ? 'good' : 'warn'}">
                ${html(localLabel(room.health))}${room.reason && room.reason !== 'hostiles' ? ' · ' + html(localLabel(room.reason)) : ''}</span>
            <span class="badge ${threat.tone}" data-threat>${threat.text}</span>
            ${perimeter && perimeter !== 'off' ? `<span class="badge ${perimeter === 'sealed' ? 'good' : 'warn'}">${html(localLabel(perimeter))}</span>` : ''}
        </div>
        <div class="room-goal"><span>Bot 当前目标</span><strong>${html(localLabel(room.goal))}</strong></div></div>
        ${controllerOutlook(room)}`;
}

function retirementTargets(room) {
    return (room.retirements || []).filter((job) =>
        room.tiles.some((tile) => tile.id === job.id && tile.x === job.x && tile.y === job.y));
}

function constructionPhase(site, room) {
    return site.building && room.entitySource !== 'stale' ? '正在施工' : site.progress > 0 ? '已开工' : '待施工';
}

function retirementPhase(job) {
    const phase = { drain: '排空资源', verify: '核对移除', building: '等待替代设施' };
    return job.hold ? '暂缓 · ' + localLabel(job.hold) : phase[job.phase] || '待退役';
}

function mapStatus(room, retiring) {
    const sites = room.tiles.filter((tile) => tile.type === 'constructionSite');
    const units = room.tiles.filter(isRoomUnit).length;
    const active = sites.filter((tile) => constructionPhase(tile, room) === '正在施工').length;
    if (room.observed === false) return '<span class="badge warn">实体待采样</span>';
    return `<span class="badge">单位 ${format(units)}</span>
        <span class="badge ${active ? 'warn' : ''}">工地 ${format(sites.length)}${active ? ' · 施工中 ' + format(active) : ''}</span>
        <span class="badge ${retiring.size ? 'retirement' : ''}">退役 ${format(retiring.size)}</span>`;
}

function linkNetwork(room) {
    const plan = room.linkPlan;
    if (!plan) return '';
    const endpoints = [plan.hub, ...(plan.sources || []).map(source => source.link)].filter(Boolean);
    const onEndpoint = tile => endpoints.some(p => p.x === tile.x && p.y === tile.y);
    const built = room.tiles.filter(tile => tile.type === 'link' && onEndpoint(tile)).length;
    const sites = room.tiles.filter(tile => tile.type === 'constructionSite' && tile.structureType === 'link' && onEndpoint(tile)).length;
    let status;
    if (plan.status === 'blocked') status = {
        warehouse_link_conflict: '仓旁格位已占用', warehouse_stand_unreachable: '仓旁工位或通路受阻',
        storage_position_missing: '等待仓库选址', source_link_unreachable: '矿端工位不可达'
    }[plan.reason] || '规划受阻';
    else if (plan.status === 'reserved') status = '已预留，等待施工条件';
    else if (built === endpoints.length && built > 0) {
        const delivered = plan.sources?.every(source => plan.provenSources.includes(source.source));
        status = delivered ? '已验证 Link 交付' : '待交付验证';
    } else if (plan.constructionHold === 'link_quota') status = '等待 Link 配额';
    else if (plan.constructionHold === 'site_limit') status = '等待工地名额';
    else status = sites ? '工地已开放' : '待开工';
    const blocking = plan.blockers?.slice(0, 8).map(p => localLabel(p.type) + ` (${p.x},${p.y})`).join('、');
    return `<p class="detail-note" data-link-plan>Link 采运 · <strong>${html(status)}</strong>
        ${endpoints.length ? ` · 已建 ${format(built)} / ${format(endpoints.length)} · 工地 ${format(sites)}` : ''}</p>
        ${blocking ? `<p class="detail-note">${html(blocking)}</p>` : ''}`;
}

function roomResources(room) {
    const haulers = (room.haulers || []).filter((actor) => !actor.spawning);
    const capacity = haulers.every((actor) => Number.isFinite(actor.capacity))
        ? haulers.reduce((n, actor) => n + actor.capacity, 0) : null;
    return `<h2 class="detail-heading">资源与采运</h2>${linkNetwork(room)}<dl class="data-list">
        <div><dt>Storage 能量</dt><dd class="mono">${format(room.storage?.energy)}</dd></div>
        <div><dt>Terminal 能量</dt><dd class="mono">${format(room.terminal?.energy)}</dd></div>
        ${haulers.length ? `<div><dt>在岗运输工 / 额定载量</dt><dd class="mono">${haulers.length} / ${format(capacity)}</dd></div>` : ''}
        ${room.fields.map((field,i) => `<div><dt>能源矿 ${i+1} 待运</dt><dd class="mono">${format(field.waiting)}</dd></div>
            ${field.lastTrip ? `<div><dt>最近一趟交付</dt><dd class="mono">${format(field.lastTrip.energy)} / ${format(field.lastTrip.ticks)} tick</dd></div>` : ''}`).join('')}
        ${room.haul?.window ? `<div><dt>上个完整窗口交付</dt><dd class="mono">${format(room.haul.window.delivered)}</dd></div>
            <div><dt>窗口满箱记录</dt><dd class="mono">${format(room.haul.window.fullTicks)} tick</dd></div>` : ''}
        </dl>
        ${room.recovery ? `<p class="detail-note">采运 · ${html(localLabel(room.recovery.reason || room.recovery.state))}</p>` : ''}
        ${room.road?.hold ? `<p class="detail-note">道路 · ${html(localLabel(room.road.hold))}</p>` : ''}`;
}

const productionStatuses = {
    observe: '观察报价', quoted: '等待复核', buying: '补料', producing: '合成或制造', shipping: '运往 Terminal',
    selling: '出售', settling: '等待结算', held: '暂缓', settled: '已结算',
    scanning: '比较配方', transferring: '跨房补料'
};
const productionReasons = {
    terminal_required: '需要可用的 Terminal', permission_off: '批次执行权限关闭',
    production_unavailable: '生产设备或布局暂不可用', buyer_depth: '可成交买单不足',
    ingredient_value: '原料缺少可核对的估值', ingredient_supply: '原料卖单不足',
    ingredient_price_ceiling: '原料含运费单价超出上限', source_stock: '起始化合物库存不足',
    input_energy_reserve: '生产能量会触及储备线', below_profit_floor: '低于利润底线',
    input_inventory: '账面原料尚未在房间内核齐', existing_purchase: '等待原有采购结算',
    market_order_conflict: 'Terminal 有同资源自有订单',
    purchase_budget: '采购预算不足', purchase_limit: '达到采购次数上限',
    production_capital_limit: '可用在途资金不足',
    waiting_receipt: '等待市场确认成交', receipt_unconfirmed: '成交待核实',
    waiting_ingredients: '等待原料补齐', waiting_terminal_energy: '等待 Terminal 运费能量',
    waiting_production_transport: '等待本地运输工',
    waiting_terminal_stock: '等待成品抵达 Terminal', deal_rejected: '市场暂未接受成交',
    terminal_capacity: 'Terminal 可用空间不足', no_profitable_route: '暂无可执行的盈利路线',
    waiting_internal_supply: '等待邻房备货与调拨', waiting_transfer_receipt: '等待核对调拨到账',
    transfer_unconfirmed: '调拨结果待核实', transfer_rejected: '调拨暂未接受',
    boost_reserve: '原料优先用于强化', reacting: '正在反应', cleaning_inputs: '正在清空输入 Lab',
    waiting_inputs: '等待原料抵达输入设施', waiting_output: '等待输出设施', cooldown: '设施冷却中',
    lab_layout: '暂无可用反应位', factory_unavailable: '工厂暂不可用', ready: '工厂准备就绪'
};

function productionTiming(timing) {
    if (!timing) return '';
    const labels = {
        procurement: '补料', inputHaul: '送原料', reaction: '合成', outputHaul: '送成品',
        fuel: '补运费能量', sales: '成交', paused: '暂缓', unobserved: '待核对'
    };
    return Object.entries(labels).filter(([key]) => timing[key] > 0)
        .map(([key, label]) => label + ' ' + format(timing[key]) + ' tick').join(' · ');
}

function productionSelection(selection, quote) {
    if (!selection) return '';
    if (selection.status === 'scanning')
        return `<p class="detail-note" data-route-selection>已比较 ${format(selection.checked)} / ${format(selection.total)} 条路线</p>`;
    const chosen = selection.selected;
    if (!chosen) return '';
    const duration = selection.tickMs > 0 ? chosen.ticks * selection.tickMs / 3_600_000 : null;
    const rate = duration ? format(chosen.profit / duration) + ' Credits / 自然小时'
        : format(chosen.perThousandTicks) + ' Credits / 千 tick';
    const timing = productionTiming(chosen.timing);
    const list = (items) => items.map(item => html(localLabel(item.resource)) + ' ' + format(item.quantity)).join(' · ');
    return `<div class="batch-settlement" data-route-selection>
        <div class="outlook-meter"><strong>${chosen.stages.map(step => html(localLabel(step))).join(' → ')}</strong>
            <span>预计 ${rate}</span></div>
        ${duration ? `<p class="detail-note">预计 ${format(duration)} 小时</p>` : ''}
        ${timing ? `<p class="detail-note" data-forecast-breakdown>${timing}</p>` : ''}
        ${chosen.stock?.length ? `<p class="detail-note">使用库存 · ${list(chosen.stock)}</p>` : ''}
        ${quote?.transfers?.length ? `<p class="detail-note">待调拨 · ${list(quote.transfers)}</p>` : ''}
        </div>`;
}

function productionPanel(room) {
    const view = room.productionBatch;
    if (!view) return '<h2 class="detail-heading">生产批次</h2><p class="detail-note">等待 Bot 提供批次数据。</p>';
    const { active, quote, last, capital } = view;
    const lastTiming = productionTiming(last?.timing);
    const status = productionStatuses[view.status] || '待报价';
    const reason = view.reason ? productionReasons[view.reason] || localLabel(view.reason) : '';
    const tone = view.status === 'held' ? 'warn' : view.status === 'settled' ? 'good' : '';
    const batch = active || quote;
    const stages = active?.stages || last?.stages;
    const comparison = view.comparison;
    const requested = batch?.requested > batch?.quantity ? ` · 原计划 ${format(batch.requested)}` : '';
    const planned = batch && view.status !== 'settled' ? `<div class="outlook-meter">
        <strong>${format(batch.quantity)} ${html(localLabel(batch.product))}${requested}</strong>
        <span>预计利润 <b class="mono ${earningsTone(quote?.estimatedProfit)}">${signed(quote?.estimatedProfit)}</b></span></div>` : '';
    const progress = active ? `<div class="batch-progress">
        <progress value="${active.produced}" max="${active.quantity}" aria-label="批次生产进度"></progress>
        <span class="mono">已生产 ${format(active.produced)} · 在 Terminal ${format(active.terminal)} · 已卖 ${format(active.sold)}</span>
        <span>已采购支出 <b class="mono">${format(active.boughtCredits)}</b> · 已到账 <b class="mono">${format(active.sales)}</b>
            ${Number.isFinite(active.profit) ? ' · 已售部分利润 ' + signed(active.profit) : ''}</span></div>` : '';
    const chain = stages?.length ? `<ol class="batch-stages" aria-label="反应顺序">
        ${stages.map(step => `<li><strong>${html(localLabel(step.product))}</strong>
            <span class="mono">${format(step.produced)} / ${format((active || last).quantity)}</span></li>`).join('')}</ol>` : '';
    const compareRow = (name, route) => `<tr><th scope="row">${name}</th>
        <td class="mono ${earningsTone(route.netProfit)}">${signed(route.netProfit)}</td>
        <td class="mono">${format(route.labHours)}</td><td class="mono">${signed(route.perLabHour)}</td></tr>`;
    const compared = comparison ? `<div class="batch-settlement batch-comparison" data-batch-comparison>
        <h3>直卖 OH 与继续加工</h3><table><thead><tr><th>路线</th><th>净利润</th><th>Lab 小时</th><th>每 Lab 小时</th></tr></thead>
        <tbody>${compareRow('直卖 OH', comparison.direct)}${compareRow('加工 XGH2O', comparison.processed)}</tbody></table>
        <p class="detail-note">同量 ${format(comparison.quantity)} OH · 共用成本 ${format(comparison.sourceCost)} Credits
            · 两条路线均计入 OH 原生产工时，每 tick 按 ${format(comparison.tickMs / 1000)} 秒折算。</p></div>` : '';
    return `<div class="panel-head"><h2>生产批次</h2><span class="badge ${tone}">${status}</span></div>
        ${capital ? `<p class="detail-note" data-production-capital>分片资金 · 在途 ${format(capital.inFlight)} · 已预留 ${format(capital.reserved)}
            · 可用 ${format(capital.available)} / ${format(capital.limit)} Credits</p>` : ''}
        ${planned}${progress}${chain}${productionSelection(view.selection, quote)}
        ${reason ? `<p class="detail-note" data-batch-hold>${html(reason)}</p>` : ''}
        ${last ? `<div class="batch-settlement"><div class="outlook-meter"><strong>上笔已结算 · ${format(last.sold)} ${html(localLabel(last.product))}${last.requested > last.quantity ? ' · 原计划 ' + format(last.requested) : ''}</strong>
            <strong class="mono ${earningsTone(last.profit)}" data-batch-profit>${signed(last.profit)} Credits</strong></div>
            ${last.source ? '<span>批次利润按起始化合物的可变现价值核算。</span>' : ''}
            <span>回款 ${format(last.sales)} · 采购成本 ${format(last.boughtCost)} · 自产原料估值 ${format(last.ownedValue)}
                · 运费 ${format(last.freight)}</span>
            ${Number.isFinite(last.netCredits) ? `<span class="batch-cash">实际 Credits 净流入 ${signed(last.netCredits)}</span>` : ''}
            ${last.elapsedMs > 0 ? `<span class="batch-cash" data-batch-hourly>实测 ${format(last.elapsedMs / 60000)} 分钟 · ${signed(last.profit * 3600000 / last.elapsedMs)} Credits / 自然小时</span>` : ''}
            ${lastTiming ? `<p class="detail-note" data-settled-timing>${lastTiming}</p>` : ''}</div>` : ''}${compared}`;
}

const liveMarkup = new WeakMap();
const objectCategories = { notable: '重点', structure: '建筑', unit: '单位', scene: '施工与警戒' };
const terrainObjects = new Set(['source', 'mineral', 'deposit', 'resource', 'energy', 'tombstone', 'ruin']);
const backgroundObjects = new Set(['road', 'rampart', 'constructedWall', 'extension', 'resource', 'energy']);
const objectGlyphs = {
    source: 'source', mineral: 'mineral', spawn: 'spawn', controller: 'controller',
    lab: 'lab', link: 'link', storage: 'storage', road: 'road', rampart: 'rampart', tower: 'tower'
};
const bodyLabels = { move: '移动', work: '工作', carry: '装载', attack: '近战', ranged_attack: '远程',
    heal: '治疗', tough: '防护', claim: '占领' };
const actionLabels = { harvest: '采集', build: '施工', repair: '维修', upgradeController: '升级控制器',
    reserveController: '预定控制器', attack: '近战攻击', rangedAttack: '远程攻击', rangedMassAttack: '范围攻击',
    heal: '治疗', rangedHeal: '远程治疗', dismantle: '拆除', transferEnergy: '传送能量',
    runReaction: '合成', reverseReaction: '分解' };
const isRoomUnit = (tile) => tile.type === 'creep' || tile.type === 'powerCreep';
const isSite = (tile) => tile.type === 'constructionSite';
const objectKey = (tile) => tile.id || [tile.type, tile.structureType || '', tile.x, tile.y].join('/');
const tileCoords = ({ x, y }) => `(${x}, ${y})`;
const objectTypeLabel = (tile) => isSite(tile) ? localLabel(tile.structureType) + ' 工地' :
    tile.type === 'energy' ? '掉落能量' : localLabel(tile.type);

function objectTitle(tile) {
    if (tile.name) return tile.name;
    if (tile.details?.mineralType && tile.type === 'mineral') return tile.details.mineralType + ' 矿';
    return objectTypeLabel(tile);
}

function inspectorFor(room) {
    const key = historyKey(room.name);
    if (state.inspector?.key !== key) state.inspector = { key, category: 'notable', query: '', selection: null };
    return state.inspector;
}

function sortedRoomObjects(room, retiring) {
    const rank = (tile) => tile.hostile ? 0 : retiring.has(tile.id) ? 1 :
        isSite(tile) ? (constructionPhase(tile, room) === '正在施工' ? 2 : 3) :
            tile.type === 'controller' ? 4 : tile.type === 'spawn' ? 5 : isRoomUnit(tile) ? 6 :
                backgroundObjects.has(tile.type) ? 8 : 7;
    return [...room.tiles].sort((a, b) => rank(a) - rank(b) || objectKey(a).localeCompare(objectKey(b)));
}

function resolveInspection(inspector, objects) {
    if (!inspector.selection && objects.length) {
        const { x, y } = objects[0];
        inspector.selection = { key: objectKey(objects[0]), x, y };
    }
    const selection = inspector.selection;
    if (!selection) return { selection: null, tile: null, neighbors: [] };
    let tile = selection.key && objects.find((item) => objectKey(item) === selection.key);
    if (tile) {
        selection.x = tile.x;
        selection.y = tile.y;
    }
    const neighbors = objects.filter((item) => item.x === selection.x && item.y === selection.y);
    if (!selection.key && neighbors.length) {
        tile = neighbors[0];
        selection.key = objectKey(tile);
    }
    return { selection, tile, neighbors };
}

function objectSymbol(tile, retiring) {
    if (tile.hostile) return 'target-symbol hostile';
    if (retiring.has(tile.id)) return 'target-symbol retirement';
    if (isSite(tile)) return 'target-symbol site';
    if (isRoomUnit(tile)) return 'legend-swatch swatch-unit';
    return 'legend-swatch swatch-' + (objectGlyphs[tile.type] || 'structure');
}

function objectDirectory(room, objects, inspector, retiring) {
    const query = inspector.query.trim().toLowerCase().replace(/\s+/g, '');
    const entries = objects.filter((tile) => {
        const scene = isSite(tile) || tile.hostile || retiring.has(tile.id);
        if (inspector.category === 'scene' && !scene) return false;
        if (inspector.category === 'unit' && !isRoomUnit(tile)) return false;
        if (inspector.category === 'structure' && (isSite(tile) || isRoomUnit(tile) || terrainObjects.has(tile.type))) return false;
        if (query) return [objectTitle(tile), tile.type, tile.structureType, objectTypeLabel(tile), tile.details?.role,
            tile.details?.role && localLabel(tile.details.role), tileCoords(tile)]
            .some((value) => value?.toLowerCase().replace(/\s+/g, '').includes(query));
        return inspector.category !== 'notable' || scene || !backgroundObjects.has(tile.type);
    });
    if (!entries.length) return '<p class="empty">当前筛选下没有对象。</p>';
    return `<ul class="room-target-list">${entries.map((tile) => {
        const retirement = retiring.get(tile.id);
        const description = tile.invader ? 'NPC 入侵者' : tile.hostile ? '敌方 · ' + objectTypeLabel(tile) :
            retirement ? retirementPhase(retirement) : isSite(tile) ? constructionPhase(tile, room) :
                tile.details?.role ? localLabel(tile.details.role) : '';
        return `<li><button type="button" data-room-object="${html(objectKey(tile))}" class="room-target"
            aria-pressed="${inspector.selection?.key === objectKey(tile)}">
            <i class="${objectSymbol(tile, retiring)}" aria-hidden="true"></i>
            <span><strong>${html(objectTitle(tile))}</strong>${description ? `<small>${html(description)}</small>` : ''}</span>
            <span class="mono">${tileCoords(tile)}</span></button></li>`;
    }).join('')}</ul>`;
}

function objectMetrics(room, tile) {
    const details = tile.details || {};
    const rows = [];
    const quantity = (label, value, unit = '') => {
        if (Number.isFinite(value)) rows.push([label, format(value) + unit]);
    };
    const ratio = (label, amount, max) => {
        if (Number.isFinite(amount) && max > 0) rows.push([label, format(amount) + ' / ' + format(max)]);
        else quantity(label, amount);
    };
    const timer = (label, end, value) => {
        if (Number.isFinite(value)) quantity(label, value, ' tick');
        else if (Number.isFinite(end) && end > 0) {
            if (Number.isFinite(room.entityTick)) quantity(label, Math.max(0, end - room.entityTick), ' tick');
            else quantity(label + ' · 截止 tick', end);
        }
    };
    ratio(isRoomUnit(tile) ? '生命值' : '耐久', details.hits, details.hitsMax);
    if (isSite(tile)) ratio('施工进度', tile.progress, tile.progressTotal);
    quantity('等级', details.level);
    if (details.progressTotal > 0) ratio('升级进度', details.progress, details.progressTotal);
    if (details.storeCapacity > 0 && details.store) {
        const used = Object.values(details.store).reduce((sum, value) => sum + value, 0);
        ratio(isRoomUnit(tile) ? '载量' : '库容', used, details.storeCapacity);
    } else if (!details.store && tile.type !== 'energy') ratio('能量', tile.energy, details.energyCapacity);
    if (tile.type === 'mineral') quantity('剩余矿量', details.mineralAmount);
    else quantity(details.resourceType ? localLabel(details.resourceType) : '资源数量', details.amount ?? (tile.type === 'energy' ? tile.energy : null));
    timer('距重生', details.nextRegenerationTime);
    timer('距自然衰减', details.nextDecayTime);
    timer('距降级', details.downgradeTime);
    if (details.spawning !== true) timer('剩余寿命', details.ageTime, details.ticksToLive);
    timer('冷却', details.cooldownTime, details.cooldown);
    quantity('疲劳', details.fatigue);
    if (details.spawning?.name) timer('孵化剩余', details.spawning.spawnTime, details.spawning.remainingTime);
    if (details.isPublic != null) rows.push(['Rampart 通行', details.isPublic ? '公开' : '仅己方']);
    return rows;
}

function objectInventory(tile) {
    const { store, capacityByResource = {} } = tile.details || {};
    if (!store) return '';
    const resources = [...new Set([...Object.keys(store), ...Object.keys(capacityByResource)])].sort((a, b) =>
        Number(b === 'energy') - Number(a === 'energy') || a.localeCompare(b));
    if (!resources.length) return '';
    return `<div class="object-section"><h4>${isRoomUnit(tile) ? '携带资源' : '对象库存'}</h4>
        <dl class="object-stats">${resources.map((resource) => `<div><dt>${html(localLabel(resource))}</dt>
            <dd class="mono">${format(store[resource] ?? 0)}${capacityByResource[resource] ? ' / ' + format(capacityByResource[resource]) : ''}</dd></div>`).join('')}</dl></div>`;
}

function objectBody(tile) {
    const body = tile.details?.body;
    if (!body?.length) return '';
    const parts = body.reduce((sum, group) => sum + group.parts, 0);
    return `<div class="object-section"><h4>部件 · ${format(parts)} 个</h4>
        <dl class="object-stats">${body.map(({ type, parts, active, boosts }) => `<div>
            <dt>${html(bodyLabels[type] || type)}</dt><dd class="mono">${Number.isFinite(active) ? format(active) + ' / ' : ''}${format(parts)}
            ${boosts ? `<small>${Object.entries(boosts).map(([res, count]) => html(res) + ' ×' + format(count)).join(' · ')}</small>` : ''}</dd>
        </div>`).join('')}</dl></div>`;
}

function tileDetails(room, { selection, tile, neighbors }, retiring) {
    if (!selection) return '<p class="detail-note">点选地图或在列表中查找对象。</p>';
    const terrain = Number(room.terrain?.[selection.y * 50 + selection.x]);
    const ground = Number.isFinite(terrain) ? terrain & 1 ? '岩壁' : terrain & 2 ? '沼泽' : '平地' : '地形待采样';
    const choices = neighbors.length && (neighbors.length > 1 || !tile) ? `<div class="tile-choices" role="group" aria-label="同格对象">
        ${neighbors.map((item) => `<button type="button" class="badge choice" data-room-object="${html(objectKey(item))}"
            aria-pressed="${item === tile}">${html(objectTypeLabel(item))}</button>`).join('')}</div>` : '';
    const place = `<span class="tile-location"><span class="mono">${tileCoords(selection)}</span> · ${ground}</span>`;
    if (!tile) return `<div class="inspected-title"><strong>${selection.key ? '当前视图中暂无该对象' : '空地格'}</strong>${place}</div>${choices}`;
    const details = tile.details || {};
    const retirement = retiring.get(tile.id);
    const tags = [
        tile.invader ? ['NPC 入侵者', 'danger'] : tile.hostile ? ['敌方', 'danger'] :
            details.allegiance === 'owned' ? ['己方', 'good'] : details.allegiance === 'foreign' ? ['其他玩家', ''] : null,
        details.role ? [localLabel(details.role), ''] : null,
        details.spawning ? ['孵化中', 'warn'] : null, details.off ? ['未启用', 'warn'] : null,
        isSite(tile) ? [constructionPhase(tile, room), tile.building && room.entitySource !== 'stale' ? 'warn' : ''] : null,
        retirement ? [retirementPhase(retirement), 'retirement'] : null
    ].filter(Boolean);
    const metrics = objectMetrics(room, tile);
    const title = objectTitle(tile);
    return `<div class="inspected-title"><div>
        <strong>${html(title)}</strong>${title === objectTypeLabel(tile) ? '' : `<small>${html(objectTypeLabel(tile))}</small>`}
        </div>${place}</div>
        ${tags.length ? `<div class="inspected-tags">${tags.map(([text, tone]) => `<span class="badge ${tone}">${html(text)}</span>`).join('')}</div>` : ''}
        ${choices}
        ${metrics.length ? `<dl class="object-stats">${metrics.map(([title, value]) => `<div>
            <dt>${html(title)}</dt><dd class="mono">${html(value)}</dd></div>`).join('')}</dl>` : ''}
        ${details.spawning?.name ? `<p class="detail-note">孵化目标 · ${html(details.spawning.name)}</p>` : ''}
        ${details.actions?.length ? `<p class="detail-note">观测动作 · ${details.actions.map((key) => html(actionLabels[key] || key)).join('、')}</p>` : ''}
        ${retirement?.reason ? `<p class="detail-note">退役原因 · ${html(localLabel(retirement.reason))}</p>` : ''}
        ${objectInventory(tile)}${objectBody(tile)}`;
}

function roomDetailParts(room) {
    const inspector = inspectorFor(room);
    const retiring = new Map(retirementTargets(room).map((job) => [job.id, job]));
    const objects = sortedRoomObjects(room, retiring);
    return {
        'room-observation': roomObservation(room),
        'room-stage': roomStatus(room),
        'room-production': productionPanel(room),
        'room-resources': roomResources(room),
        'room-inventory': inventory(room),
        'room-map-status': mapStatus(room, retiring),
        'tile-detail': tileDetails(room, resolveInspection(inspector, objects), retiring),
        'object-results': objectDirectory(room, objects, inspector, retiring),
        'terrain-status': room.terrain ? '' : '地形样本暂时不可用。'
    };
}

function updateRoomDetail(panel, room) {
    const parts = roomDetailParts(room);
    const inspector = inspectorFor(room);
    const scrollKey = inspector.selection ? inspector.selection.key || tileCoords(inspector.selection) : '';
    for (const [id, markup] of Object.entries(parts)) {
        const element = panel.querySelector('#' + id);
        if (id === 'tile-detail' && element.dataset.scrollKey !== scrollKey) {
            element.scrollTop = 0;
            element.dataset.scrollKey = scrollKey;
        }
        if (liveMarkup.get(element) === markup) continue;
        const focus = element.contains(document.activeElement) ? document.activeElement.dataset.roomObject : null;
        const scroll = element.scrollTop;
        element.innerHTML = markup;
        liveMarkup.set(element, markup);
        if (scroll) element.scrollTop = scroll;
        if (focus) {
            const replacement = [...element.querySelectorAll('[data-room-object]')].find((button) => button.dataset.roomObject === focus);
            (replacement || panel.querySelector('#room-object-query'))?.focus({ preventScroll: true });
        }
    }
    for (const button of panel.querySelectorAll('[data-object-category]'))
        button.setAttribute('aria-pressed', String(button.dataset.objectCategory === inspector.category));
}

function detail(room) {
    const parts = roomDetailParts(room);
    const inspector = inspectorFor(room);
    const legend = ['source', 'mineral', 'spawn', 'storage', 'controller', 'lab', 'link', 'rampart', 'road'];
    return `<div id="room-live-detail" data-shard="${html(state.shard)}">` + header(html(room.name),
        `<span id="room-observation">${parts['room-observation']}</span>`,
        '<button class="button secondary" data-jump="incidents">房间事件 ↓</button><button class="button secondary" data-jump="events">采运事件 ↓</button><a class="button secondary" href="#rooms">所有房间</a>') +
        `<div class="room-map-workspace">
            <section class="card panel room-stage" id="room-stage" aria-label="房间阶段">${parts['room-stage']}</section>
            <section class="card panel room-map-card" aria-labelledby="room-map-heading">
                <header class="panel-head"><h2 id="room-map-heading">房间地图</h2><div id="room-map-status" class="map-status">${parts['room-map-status']}</div></header>
                <div class="room-map-visual">
                    <div class="full-map"><canvas data-room="${html(room.name)}" data-inspect aria-label="${html(room.name)} 房间地图"></canvas></div>
                    <div class="map-legend" aria-label="地图图例">
                        <span><i class="legend-swatch swatch-unit" aria-hidden="true"></i>单位</span>
                        <span><i class="target-symbol hostile" aria-hidden="true"></i>敌方</span>
                        <span><i class="target-symbol site" aria-hidden="true"></i>工地</span>
                        <span><i class="target-symbol retirement" aria-hidden="true"></i>退役</span>
                        ${legend.map((type) => `<span><i class="legend-swatch swatch-${type}" aria-hidden="true"></i>${html(localLabel(type))}</span>`).join('')}
                    </div>
                    <p id="haul-map-focus" class="detail-note"></p>
                    <p class="detail-note" id="terrain-status">${parts['terrain-status']}</p>
                </div>
            </section>
            <div class="card panel room-map-inspector">
                <section class="inspector-details" aria-labelledby="room-object-heading">
                    <h3 id="room-object-heading">对象详情</h3>
                    <div id="tile-detail">${parts['tile-detail']}</div>
                </section>
                <section class="inspector-directory" aria-labelledby="room-directory-heading">
                    <h3 id="room-directory-heading">房间对象</h3>
                    <label class="sr-only" for="room-object-query">按名称、类型或坐标找对象</label>
                    <input id="room-object-query" type="search" placeholder="名称、类型或坐标" autocomplete="off"
                        value="${html(inspector.query)}" aria-controls="object-results">
                    <div class="switch object-filters" role="group" aria-label="对象类型">
                        ${Object.entries(objectCategories).map(([key, label]) => `<button type="button" data-object-category="${key}"
                            aria-pressed="${inspector.category === key}" aria-controls="object-results">${label}</button>`).join('')}
                    </div>
                    <div id="object-results">${parts['object-results']}</div>
                </section>
            </div>
        </div>
        <div class="room-metrics-grid">
            <section class="card panel" id="room-production">${parts['room-production']}</section>
            <section class="card panel" id="room-resources">${parts['room-resources']}</section>
            <section class="card panel" id="room-inventory">${parts['room-inventory']}</section>
        </div></div>`;
}
function selectedEvent(room) {
    const key = historyKey(room);
    const events = state.histories.get(key)?.events || [];
    return (state.selectedEvent?.key === key && events.find((event) => event.id === state.selectedEvent.id)) || events[0];
}

function eventTitle(event) {
    switch (event.kind) {
        case 'pressure': return { observed: '首次观察到运输积压', started: '运输积压出现', cleared: '积压状态解除' }[event.phase];
        case 'diagnosis': return 'Bot 判断为' + localLabel(event.reason);
        case 'shuttle': return '控制器补给切到 Storage';
        case 'spawn': return '增载运输工开始孵化';
        case 'hauler': return '观察到增载运输工到岗';
        case 'window': return '300 tick 交付窗已结算';
        case 'verified': return 'Bot 确认采运恢复';
        default: return '房间运行事件';
    }
}

function eventFacts(event) {
    const m = event.metrics || {};
    const rows = [];
    const quantity = (label, value, unit = '') => {
        if (Number.isFinite(value)) rows.push([label, format(value) + unit]);
    };
    quantity('待运能量', m.waiting);
    quantity('交付量', m.delivered);
    quantity('仓储入账', m.stockIn);
    quantity('满箱记录合计', m.fullTicks, ' tick');
    quantity('直接补给工人', m.toWorkers);
    quantity('恢复前待运', m.initialWaiting);
    quantity('验证时待运', m.finalWaiting);
    quantity('孵化能耗', event.cost);
    if (event.actor) {
        rows.push(['运输工', event.actor.name]);
        quantity('实际载量', event.actor.capacity);
    }
    if (event.depot) rows.push(['补给来源', '本房 Storage']);
    if (Number.isFinite(m.start)) rows.push(['交付窗口', m.start + '–' + m.end]);
    if (m.pace) {
        rows.push(['两次观测间驻点升级动作', m.pace.actions + ' 次 / ' + (m.pace.to - m.pace.from) + ' tick']);
        quantity('折算每 300 tick', m.pace.rate, ' 次');
        quantity('前一可比阶段每 300 tick', m.pace.previousRate, ' 次');
    }
    return rows;
}

function incidentRow(event) {
    const observed = dateTime.format(event.at);
    const when = `<span class="event-source mono">${observed} · tick ${format(event.tick)}</span>`;
    if (event.kind === 'rcl') {
        return `<div class="incident-row incident-summary">
            <span class="badge good">等级变化</span><strong>RCL ${format(event.from)} → ${format(event.to)}</strong>${when}</div>`;
    }
    const attacked = confirmedAttack(event);
    const status = event.endedTick != null ? '已解除' : event.unverified ? '结束待核对' : '警戒中';
    const names = (values) => values.length ? values.join('、') : '待识别';
    const rows = [
        ['结束状态', event.endedTick != null ? dateTime.format(event.endedAt) + ' · tick ' + format(event.endedTick) : status],
        ['现场可见账号', names(event.players)],
        ['敌方单位峰值', format(event.peakHostiles)]
    ];
    if (attacked) rows.push(
        ['确认伤害来源', names(event.attackers)],
        ['受击记录', `${format(event.hits)} 次 · 日志伤害 ${format(event.damage)}${event.controllerHits ? ' · 控制器受袭 ' + format(event.controllerHits) + ' 次' : ''}`],
        ['受击目标', event.targetTypes.map(localLabel).join('、') || '待核对'],
        ['同 tick 确认损失', format(event.lossCount)]
    );
    if (event.unknownHits) rows.push(['来源待识别', format(event.unknownHits) + ' 次']);
    const hitTime = (at, tick) => (Number.isFinite(at) ? date.format(at) + ' ' + secondTime.format(at) + ' · ' : '') +
        'tick ' + format(tick);
    if (event.firstHitTick != null && event.firstHitTick !== event.lastHitTick)
        rows.push(['首次受击确认', hitTime(event.firstHitAt, event.firstHitTick)]);
    if (event.lastHitTick != null)
        rows.push(['末次受击确认', hitTime(event.lastHitAt, event.lastHitTick)]);
    const heading = event.attackers.length ? event.attackers.join('、') : event.players.length ? event.players.join('、') : '来源待识别';
    const detail = event.losses.map((loss) => {
        const location = Number.isInteger(loss.x) && Number.isInteger(loss.y) ? `（${loss.x}, ${loss.y}）` : '';
        return html(localLabel(loss.type) + (loss.name ? ' ' + loss.name : '') + location);
    }).join('、');
    return `<details class="incident-row" data-incident="${html(event.id)}">
        <summary class="incident-summary"><span class="badge ${attacked ? 'danger' : 'warn'}">${attacked ? '实际受击' : '发现敌方'}</span>
            <strong>${html(heading)}</strong>${when}<span class="event-source">${status}</span></summary>
        <dl class="data-list incident-facts">${rows.map(([key, value]) => `<div><dt>${key}</dt><dd>${html(value)}</dd></div>`).join('')}
            ${detail ? `<div><dt>损失明细</dt><dd>${detail}</dd></div>` : ''}</dl>
        </details>`;
}

function roomIncidentTimeline(room) {
    const record = state.histories.get(historyKey(room.name));
    const events = record?.incidents || [];
    const clock = record?.incidentSinceAt ? '北京时间 · 记录起点 ' + dateTime.format(record.incidentSinceAt) +
        (room.incidentFeed ? '' : ' · 等待 Bot 同步')
        : room.incidentFeed ? '正在读取 Bot 的房间事件' : '等待 Bot 提供房间事件';
    const empty = record?.incidentSinceAt ? '记录范围内暂无房间事件。' : '有事件记录后会显示在这里。';
    return `<section class="card panel room-events" id="room-incidents">
        <div class="panel-head"><div><h2>房间事件</h2><p>${clock}</p></div></div>
        ${record?.error ? `<p class="detail-note">${html(record.error)}</p>` : ''}
        ${events.length ? `<div class="incident-list" aria-label="房间事件记录">${events.map(incidentRow).join('')}</div>`
            : `<p class="empty">${empty}</p>`}
    </section>`;
}

function roomTimeline(room) {
    const record = state.histories.get(historyKey(room.name));
    const events = record?.events || [];
    const current = selectedEvent(room.name);
    const comparison = record?.comparison;
    const origin = { bot: 'Bot 摘要', entity: '实体观测', settled: '已结算' };
    const timing = record?.replay ? '私服验收案例回放' : record?.startedAt
        ? '本地记录自 ' + date.format(record.startedAt) + ' ' + time.format(record.startedAt) + ' 开始'
        : '等待首份有效采运摘要';
    return `<section class="card panel room-events" id="room-events">
        <div class="panel-head"><div><h2>采运事件时间线</h2><p>${html(timing)}</p></div>
            ${events.length ? `<button class="button secondary" data-jump="map">定位地图 ↑</button>` : ''}</div>
        ${record?.error ? `<p class="detail-note">${html(record.error)}</p>` : ''}
        ${events.length ? `<div class="event-layout"><div class="event-list" aria-label="采运事件">
            ${events.map((event) => `<button class="event-row" type="button" data-haul-event="${html(event.id)}"
                aria-pressed="${event.id === current?.id}"><span class="event-dot ${event.kind}" aria-hidden="true"></span>
                <span><strong>${html(eventTitle(event))}</strong><small class="mono">tick ${format(event.tick)}${record.replay ? '' :
                    ' · ' + secondTime.format(event.observedAt)}</small></span>
                <span class="event-source">${html(origin[event.source])}</span></button>`).join('')}
            </div><div class="event-detail" aria-label="事件证据"><h3>${html(eventTitle(current))}</h3>
            <dl class="data-list">${eventFacts(current).map(([label, value]) => `<div><dt>${html(label)}</dt><dd class="mono">${html(value)}</dd></div>`).join('')}</dl>
            ${comparison ? `<p class="detail-note">同快照 ${format(comparison.ticks)} tick 对照中，实际升级进度
                ${format(comparison.baselineUpgrade)} → ${format(comparison.verifiedUpgrade)}。</p>` : ''}
            </div></div>` : '<p class="empty">还没有收录采运事件。</p>'}
    </section>`;
}

function updateTimeline() {
    const room = ownedRooms().find((item) => item.name === selectedRoomName());
    const panel = view.querySelector('#room-events');
    if (!room || !panel) return;
    const incidents = view.querySelector('#room-incidents');
    if (incidents) {
        const expanded = new Set([...incidents.querySelectorAll('details[open]')].map(row => row.dataset.incident));
        const incidentFocus = document.activeElement?.closest('[data-incident]')?.dataset.incident;
        const incidentScroll = incidents.querySelector('.incident-list')?.scrollTop || 0;
        incidents.outerHTML = roomIncidentTimeline(room);
        const list = view.querySelector('#room-incidents .incident-list');
        for (const row of list?.querySelectorAll('[data-incident]') || []) {
            row.open = expanded.has(row.dataset.incident);
            if (row.dataset.incident === incidentFocus) row.querySelector('summary').focus({ preventScroll: true });
        }
        if (list) list.scrollTop = incidentScroll;
    }
    const scroll = panel.querySelector('.event-list')?.scrollTop || 0;
    const focus = document.activeElement?.dataset.haulEvent;
    panel.outerHTML = roomTimeline(room);
    const list = view.querySelector('.event-list');
    if (list) list.scrollTop = scroll;
    if (focus) Array.from(view.querySelectorAll('[data-haul-event]')).find((button) => button.dataset.haulEvent === focus)
        ?.focus({ preventScroll: true });
    paintMaps();
}

function inventory(room) {
    const resources = new Map();
    for (const [kind, store] of [['storage', room.storage], ['terminal', room.terminal]]) {
        for (const [key, quantity] of Object.entries(store || {})) {
            if (key === 'energy' || !Number.isFinite(quantity) || quantity <= 0) continue;
            const entry = resources.get(key) || { storage: 0, terminal: 0 };
            entry[kind] = quantity;
            resources.set(key, entry);
        }
    }
    if (!resources.size) return '';
    return `<h2 class="detail-heading">矿物与合成物</h2><div class="table-scroll room-stock"><table>
        <thead><tr><th>资源</th><th class="number">Storage</th><th class="number">Terminal</th></tr></thead>
        <tbody>${[...resources].sort(([a],[b]) => a.localeCompare(b)).map(([key,quantity]) => `<tr>
            <td class="mono">${html(key)}</td><td class="number mono">${format(quantity.storage)}</td>
            <td class="number mono">${format(quantity.terminal)}</td></tr>`).join('')}</tbody></table></div>`;
}
function strategyPage() {
    const strategy = state.dashboard?.strategy;
    const label = state.dashboard.writable ? state.dashboard.mode === 'demo' ? '演示策略编辑' : '已允许策略操作' : '官服只读 · 可预览变更';
    return header('帝国策略', label) +
        (strategy ? `<div class="strategy-list">${strategy.fields.map((field) => `<section class="card field-card">
            <h2>${html(field.label)}</h2><p>${html(field.description)}</p><div class="policy-val"><strong>${policyValue(field.value)}</strong>
                <span class="muted">${html(field.unit)}</span><span class="badge">${html(localLabel(field.source))}</span></div>
            <div class="room-policy">${field.rooms.map((entry) => `<span class="badge ${entry.source === 'room' ? 'warn' : ''}"><span class="mono">${html(entry.room)}</span> ${policyValue(entry.value)}${entry.source === 'room' ? ' · 例外' : ''}</span>`).join('')}</div>
            <button class="button secondary policy-action" data-policy="${html(field.key)}">编辑</button></section>`).join('')}</div>`
        : '<div class="empty-page"><p>当前分片没有可读的 Colony 策略。</p></div>');
}
function render() {
    const route = currentRoute();
    const d = state.dashboard;
    const active = route.startsWith('room/') ? 'rooms' : ['rooms','earnings','strategy'].includes(route) ? route : 'overview';
    const names = { overview: '总览', rooms: '房间', earnings: '收益', strategy: '策略' };
    for (const link of document.querySelectorAll('[data-nav]')) {
        if (link.dataset.nav === active) link.setAttribute('aria-current', 'page');
        else link.removeAttribute('aria-current');
    }
    document.querySelector('#breadcrumb').textContent = names[active];
    const status = state.dashboardError ? (d ? '保留上次采样' : '连接失败')
        : !d ? '正在连接' : d.mode === 'demo' ? '演示数据' : d.writable ? '官服策略控制' : '官服实时 · 只读';
    document.querySelector('#connection-text').textContent = status;
    document.querySelector('#live-dot').className = 'live-dot ' + (state.dashboardError ? 'warn' : d ? 'live' : '');
    document.querySelector('#side-shard').textContent = d?.shard || 'Screeps World';
    document.querySelector('#side-status').textContent = d ? '采样 ' + time.format(d.sampledAt) : '等待房间数据';
    if (!d) {
        view.innerHTML = `<div class="empty-page"><h1>帝国总览</h1><p>${html(state.dashboardError || '正在读取房间和策略。')}</p></div>`;
        view.setAttribute('aria-busy', String(!state.dashboardError));
        return;
    }
    shardSelect.innerHTML = Object.keys(d.shards).map((name) => `<option ${name === d.shard ? 'selected' : ''}>${html(name)}</option>`).join('');
    shardSelect.disabled = Object.keys(d.shards).length < 2;
    const roomName = selectedRoomName();
    const room = roomName ? ownedRooms().find((r) => r.name === roomName) : null;
    const detailPanel = room ? view.querySelector('#room-live-detail') : null;
    if (detailPanel && detailPanel.dataset.shard === d.shard && detailPanel.querySelector('canvas[data-inspect]')?.dataset.room === room.name &&
        !state.dashboardError && !view.querySelector('.notice')) {
        updateRoomDetail(detailPanel, room);
        paintMaps();
        return;
    }
    const page = room ? detail(room) + roomIncidentTimeline(room) + roomTimeline(room)
        : active === 'rooms' ? header('持有房间', `${html(d.shard)} · ${ownedRooms().length} 间`) + roomsCards()
        : active === 'earnings' ? earningsPage()
        : active === 'strategy' ? strategyPage() : overview();
    view.innerHTML = (state.dashboardError ? `<div class="notice" role="status">${html(state.dashboardError)} · 保留上次采样</div>` : '') + page;
    view.setAttribute('aria-busy', 'false');
    paint();
}

function context(canvas) {
    const width = canvas.clientWidth;
    const height = canvas.clientHeight;
    if (!(width > 0 && height > 0)) return null;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    const ctx = canvas.getContext('2d');
    ctx.scale(dpr, dpr);
    return { ctx, width, height };
}
const mapGrounds = new WeakMap();

function mapGround(canvas, terrain) {
    const cached = mapGrounds.get(canvas);
    if (cached && cached.terrain === terrain) return cached.layer;
    const layer = document.createElement('canvas');
    layer.width = layer.height = 50;
    const ctx = layer.getContext('2d');
    for (let i = 0; i < 2500; i++) {
        const t = Number(terrain?.[i]);
        ctx.fillStyle = (t & 1) ? '#1f2430' : (t & 2) ? '#3f514b' : '#343e4d';
        ctx.fillRect(i % 50, Math.floor(i / 50), 1, 1);
    }
    mapGrounds.set(canvas, { terrain, layer });
    return layer;
}

function inspectTile(room, x, y, key = null) {
    const inspector = inspectorFor(room);
    const previous = inspector.selection;
    if (!key && previous?.x === x && previous?.y === y &&
        room.tiles.some((tile) => objectKey(tile) === previous.key)) key = previous.key;
    inspector.selection = { key, x, y };
    const panel = view.querySelector('#room-live-detail');
    if (panel) updateRoomDetail(panel, room);
}

function paintRoomTargets(ctx, room, side) {
    for (const site of room.tiles.filter((tile) => tile.type === 'constructionSite')) {
        const x = (site.x + .13) * side;
        const y = (site.y + .13) * side;
        const size = side * .74;
        const active = constructionPhase(site, room) === '正在施工';
        ctx.strokeStyle = active ? '#ffe099' : '#dcb168';
        ctx.fillStyle = active ? '#ffd272' : '#dcb168';
        ctx.lineWidth = active ? 1.55 : 1;
        ctx.setLineDash(site.progress > 0 ? [] : [2, 1.5]);
        ctx.strokeRect(x, y, size, size);
        ctx.setLineDash([]);
        if (site.progressTotal > 0 && site.progress > 0)
            ctx.fillRect(x, y + size - 1.5, size * Math.min(1, site.progress / site.progressTotal), 2);
    }
    ctx.strokeStyle = '#fd9fe0';
    ctx.lineWidth = 1.6;
    for (const tile of retirementTargets(room)) {
        const x = tile.x * side, y = tile.y * side;
        const offset = side * .14;
        ctx.strokeRect(x + offset, y + offset, side - 2 * offset, side - 2 * offset);
        ctx.beginPath();
        ctx.moveTo(x + offset, y + side - offset);
        ctx.lineTo(x + side - offset, y + offset);
        ctx.stroke();
    }
}

function paintMapObject(ctx, tile, side) {
    const x = (tile.x + .5) * side;
    const y = (tile.y + .5) * side;
    const type = tile.type;
    ctx.fillStyle = objectColor[type] || '#b5bdd1';
    if (type === 'rampart') {
        const size = side * .9;
        ctx.fillStyle = '#379f6b3b';
        ctx.fillRect(x - size / 2, y - size / 2, size, size);
        ctx.strokeStyle = objectColor.rampart;
        ctx.lineWidth = Math.max(.65, side * .10);
        ctx.strokeRect(x - size / 2, y - size / 2, size, size);
    } else if (type === 'source' || type === 'spawn' || type === 'lab' || type === 'extension' || type === 'resource' || type === 'energy') {
        const size = type === 'resource' || type === 'energy' ? .22 : type === 'extension' ? .33 : .41;
        ctx.beginPath();
        ctx.arc(x, y, size * side, 0, 2 * Math.PI);
        ctx.fill();
        if (type === 'spawn' || type === 'lab') {
            ctx.beginPath();
            ctx.fillStyle = '#313343';
            ctx.arc(x, y, .18 * side, 0, 2 * Math.PI);
            ctx.fill();
        }
    } else if (type === 'controller' || type === 'mineral' || type === 'link' || type === 'portal') {
        const size = side * .47;
        ctx.beginPath();
        ctx.moveTo(x, y - size);
        ctx.lineTo(x + size, y);
        ctx.lineTo(x, y + size);
        ctx.lineTo(x - size, y);
        ctx.closePath();
        ctx.fill();
    } else {
        const size = side * (type === 'extractor' ? .72 : .78);
        if (type === 'extractor') {
            ctx.strokeStyle = objectColor.extractor;
            ctx.lineWidth = 1;
            ctx.strokeRect(x - size / 2, y - size / 2, size, size);
        } else ctx.fillRect(x - size / 2, y - size / 2, size, size);
    }
}

function drawMap(canvas, room) {
    const info = context(canvas);
    if (!info) return;
    const { ctx, width, height } = info;
    const edge = Math.min(width,height);
    const side = edge / 50;
    const interactive = canvas.hasAttribute('data-inspect');
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(mapGround(canvas, room.terrain), 0, 0, edge, edge);
    for (const o of room.tiles.filter((t) => t.type === 'road')) {
        ctx.fillStyle = objectColor.road;
        ctx.fillRect((o.x + .27) * side, (o.y + .27) * side, .46 * side,.46 * side);
    }
    if (interactive) {
        for (const tile of room.tiles.filter((t) => !isRoomUnit(t) && !t.hostile &&
            t.type !== 'road' && t.type !== 'rampart' && t.type !== 'extractor' && !isSite(t))) paintMapObject(ctx, tile, side);
        for (const tile of room.tiles.filter((t) => t.type === 'rampart' || t.type === 'extractor')) paintMapObject(ctx, tile, side);
        paintRoomTargets(ctx, room, side);
    } else {
        for (const o of room.tiles.filter((t) => t.type !== 'road' && !isRoomUnit(t))) {
            if (!objectColor[o.type]) continue;
            ctx.fillStyle = objectColor[o.type];
            ctx.fillRect((o.x + .07) * side, (o.y + .07) * side, .86 * side, .86 * side);
        }
    }
    for (const o of room.tiles.filter((t) => isRoomUnit(t) || t.hostile)) {
        if (o.hostile) {
            const x = (o.x + .5) * side, y = (o.y + .5) * side, size = side * .45;
            ctx.fillStyle = '#ff698c';
            ctx.strokeStyle = '#392234';
            ctx.lineWidth = 1;
            ctx.beginPath();
            ctx.moveTo(x, y - size);
            ctx.lineTo(x + size, y);
            ctx.lineTo(x, y + size);
            ctx.lineTo(x - size, y);
            ctx.closePath();
            ctx.fill();
            ctx.stroke();
            continue;
        }
        ctx.fillStyle = objectColor.creep;
        ctx.beginPath();
        ctx.arc((o.x + .5) * side, (o.y + .5) * side, side * .27, 0, 2 * Math.PI);
        ctx.fill();
        if (interactive) {
            ctx.strokeStyle = '#1c2335';
            ctx.lineWidth = 1;
            ctx.stroke();
        }
    }
    if (interactive) {
        const event = selectedEvent(room.name);
        const focus = document.querySelector('#haul-map-focus');
        const source = event && room.tiles.find((tile) => tile.type === 'source' && tile.id === event.sourceId);
        const box = source && room.tiles.find((tile) => tile.type === 'container' &&
            Math.max(Math.abs(tile.x - source.x), Math.abs(tile.y - source.y)) <= 2);
        const storage = event && room.tiles.find((tile) => tile.type === 'storage');
        const actor = event?.actor && room.tiles.find((tile) => tile.type === 'creep' && tile.name === event.actor.name);
        const markers = [[box || source, '#ffd289', '金色取货点'], [storage, '#63f3e7', '青色 Storage'],
            [actor, '#c4afff', '紫色运输工']].filter(([tile]) => tile);
        for (const [tile, color] of markers) {
            ctx.strokeStyle = color;
            ctx.lineWidth = 1.8;
            ctx.strokeRect(tile.x * side - 1, tile.y * side - 1, side + 2, side + 2);
        }
        if (focus) focus.textContent = markers.length ? '事件定位 · ' + markers.map((marker) => marker[2]).join(' · ') : '';
        const selection = state.inspector?.key === historyKey(room.name) ? state.inspector.selection : null;
        if (selection) {
            ctx.strokeStyle = '#fcf7ff';
            ctx.lineWidth = 1.6;
            ctx.strokeRect(selection.x * side, selection.y * side, side, side);
        }
    }
    if (interactive) canvas.onclick = (event) => {
        const x = Math.min(49, Math.max(0, Math.floor(event.offsetX / side)));
        const y = Math.min(49, Math.max(0, Math.floor(event.offsetY / side)));
        inspectTile(room, x, y);
        drawMap(canvas, room);
    };
}
function shortAmount(amount) {
    return Math.abs(amount) >= 10000 ? format(amount / 10000) + '万' : format(amount);
}
function drawChart(canvas) {
    const frame = context(canvas);
    if (!frame) return;
    const { ctx, width, height } = frame;
    const points = state.earnings?.[state.period]?.buckets || [];
    const tip = document.querySelector('#chart-tip');
    if (!points.length) {
        ctx.fillStyle = '#647289'; ctx.font = '12px sans-serif';
        ctx.fillText(state.ledgerError ? '等待可用流水' : '正在加载收益曲线…', 37, height / 2);
        return;
    }
    const metric = state.earningsMetric;
    const pointValue = (bucket) => bucket.coverage === 'unknown' ? null : bucket[metric];
    const known = points.map(pointValue).filter(Number.isFinite);
    const high = Math.max(1, ...known);
    const low = Math.min(0, ...known);
    const values = Array.from({ length: 5 }, (_, i) => high - i * (high-low) / 4);
    ctx.font = '10px Consolas, "Microsoft YaHei UI", monospace';
    const left = Math.max(39, Math.ceil(Math.max(...values.map((v) => ctx.measureText(shortAmount(Math.round(v))).width))) + 9);
    const right = 15, top = 7, end = height - 24, area = width-left-right;
    if (area <= 0) return;
    const x = (i) => left + (i+.5) * (area / points.length);
    const y = (v) => top + (end-top) * (high - v) / (high-low);
    ctx.strokeStyle = '#e5e9f2'; ctx.lineWidth = 1;
    for (const value of values) {
        const h = y(value);
        ctx.beginPath(); ctx.moveTo(left,h); ctx.lineTo(width-right,h); ctx.stroke();
        ctx.fillStyle = '#667289'; ctx.textAlign = 'right'; ctx.fillText(shortAmount(Math.round(value)),left-5,h+3);
    }
    let seq = [];
    function dot(px, py) {
        ctx.beginPath(); ctx.arc(px, py, 3, 0, 2 * Math.PI);
        ctx.fillStyle = '#6c5ce1'; ctx.fill();
    }
    function curve() {
        if (!seq.length) return;
        const gradient = ctx.createLinearGradient(0, top, 0, end);
        gradient.addColorStop(0, '#7867ee48'); gradient.addColorStop(1, '#7867ee04');
        ctx.beginPath(); ctx.moveTo(seq[0][0],y(0));
        for (const [px,py] of seq) ctx.lineTo(px,py);
        ctx.lineTo(seq.at(-1)[0],y(0)); ctx.closePath();
        ctx.fillStyle = gradient; ctx.fill();
        ctx.beginPath(); ctx.lineWidth = 2.2; ctx.strokeStyle = '#6c5ce1';
        seq.forEach(([px,py],i) => i ? ctx.lineTo(px,py) : ctx.moveTo(px,py));
        ctx.stroke();
        if (seq.length === 1) dot(...seq[0]);
        seq = [];
    }
    points.forEach((bucket, i) => {
        const value = pointValue(bucket);
        if (bucket.coverage === 'complete' && Number.isFinite(value)) {
            const point = [x(i), y(value)];
            if (state.period !== 'days' || !bucket.open) {
                seq.push(point);
                return;
            }
            const previous = seq.at(-1);
            curve();
            ctx.save();
            ctx.strokeStyle = '#6c5ce1'; ctx.lineWidth = 2;
            if (previous) {
                ctx.setLineDash([4, 3]);
                ctx.beginPath(); ctx.moveTo(...previous); ctx.lineTo(...point); ctx.stroke();
            }
            ctx.setLineDash([]);
            ctx.beginPath(); ctx.arc(...point, 3.5, 0, 2 * Math.PI);
            ctx.fillStyle = '#fff'; ctx.fill(); ctx.stroke();
            ctx.restore();
        } else {
            curve();
            ctx.fillStyle = '#e9ecf480';
            ctx.fillRect(left + i * area / points.length, top, area / points.length, end - top);
            if (bucket.count && Number.isFinite(value)) dot(x(i), y(value));
        }
    });
    curve();
    ctx.fillStyle = '#667289'; ctx.textAlign = 'center';
    const ticks = points.map(({ start }) => {
        if (state.period === 'days') return date.format(start);
        return state.period === 'hours72' ? `${date.format(start)} ${time.format(start)}` : time.format(start);
    });
    const tickWidth = Math.max(...ticks.map((label) => ctx.measureText(label).width));
    const count = Math.min(ticks.length, Math.max(2, Math.floor(area / (tickWidth + 14))));
    for (let label = 0; label < count; label++) {
        const i = Math.round(label * (ticks.length - 1) / Math.max(1, count - 1));
        const halfWidth = ctx.measureText(ticks[i]).width / 2;
        ctx.fillText(ticks[i], Math.max(halfWidth, Math.min(width - halfWidth, x(i))), height - 7);
    }
    canvas.onpointermove = (event) => {
        const i = Math.max(0,Math.min(points.length-1,Math.floor((event.offsetX-left) * points.length / area)));
        const b = points[i];
        const value = pointValue(b);
        const result = b.coverage === 'unknown' ? '无已同步流水'
            : Number.isFinite(value) ? `${earningsMetrics[metric]} ${signed(value)}` : `时段净收益 ${signed(b.net)}`;
        const partial = b.coverage === 'partial' ? ' · 流水覆盖部分' : '';
        const current = b.open && b.coverage !== 'unknown' ? ` · 截至 ${time.format(state.earnings.syncedAt)}` : '';
        const timestamp = date.format(b.start) + (state.period === 'days' ? '' : ` ${time.format(b.start)}`);
        tip.textContent = `${timestamp} · ${result}${partial}${current}`;
        tip.hidden = false;
        tip.style.left = Math.max(0, Math.min(width - tip.offsetWidth, x(i) - 30)) + 'px';
        tip.style.top = Math.max(2, y(Number.isFinite(value) ? value : 0) - 28) + 'px';
    };
    canvas.onpointerleave = () => { tip.hidden = true; };
    canvas.onpointerdown = canvas.onpointermove;
}
function paintMaps() {
    const rooms = ownedRooms();
    for (const canvas of view.querySelectorAll('[data-room]')) {
        const room = rooms.find((r) => r.name === canvas.dataset.room);
        if (room) drawMap(canvas, room);
    }
}
function paint() {
    paintMaps();
    const plot = view.querySelector('#earnings-plot');
    if (plot) drawChart(plot);
    for (const canvas of view.querySelectorAll('[data-share]')) {
        const f = context(canvas);
        if (!f) continue;
        f.ctx.fillStyle = '#7463e4';
        f.ctx.fillRect(0,0,f.width*Number(canvas.dataset.share),f.height);
    }
}
let redraw;
window.addEventListener('resize',() => {
    cancelAnimationFrame(redraw);
    redraw = requestAnimationFrame(paint);
});
view.addEventListener('click',(event) => {
    const period = event.target.closest('[data-period]')?.dataset.period;
    const metric = event.target.closest('[data-earnings-metric]')?.dataset.earningsMetric;
    const comparison = event.target.closest('[data-earnings-comparison]')?.dataset.earningsComparison;
    const key = event.target.closest('[data-policy]')?.dataset.policy;
    const haulEvent = event.target.closest('[data-haul-event]')?.dataset.haulEvent;
    const jump = event.target.closest('[data-jump]')?.dataset.jump;
    const object = event.target.closest('[data-room-object]')?.dataset.roomObject;
    const category = event.target.closest('[data-object-category]')?.dataset.objectCategory;
    if (Object.hasOwn(earningsComparisons, comparison)) {
        state.earningsComparison = comparison;
        render();
        view.querySelector(`[data-earnings-comparison="${comparison}"]`)?.focus({ preventScroll: true });
    }
    if (Object.hasOwn(earningsPeriods, period) || Object.hasOwn(earningsMetrics, metric)) {
        if (period) state.period = period;
        if (metric) state.earningsMetric = metric;
        render();
        const selector = period ? `[data-period="${period}"]` : `[data-earnings-metric="${metric}"]`;
        view.querySelector(selector)?.focus({ preventScroll: true });
    }
    if (key) openEditor(key);
    if (haulEvent && selectedRoomName()) {
        state.selectedEvent = { key: historyKey(selectedRoomName()), id: haulEvent };
        updateTimeline();
    }
    if (object || category) {
        const room = ownedRooms().find((item) => item.name === selectedRoomName());
        if (!room) return;
        if (object) {
            const tile = room.tiles.find((item) => objectKey(item) === object);
            if (tile) {
                inspectTile(room, tile.x, tile.y, object);
                paintMaps();
            }
        } else if (Object.hasOwn(objectCategories, category)) {
            inspectorFor(room).category = category;
            view.querySelector('#object-results').scrollTop = 0;
            updateRoomDetail(view.querySelector('#room-live-detail'), room);
        }
    }
    if (jump) view.querySelector({ events: '#room-events', incidents: '#room-incidents', map: '#room-live-detail' }[jump])
        ?.scrollIntoView({ behavior: 'smooth', block: 'start' });
});
view.addEventListener('input', (event) => {
    if (event.target.id !== 'room-object-query') return;
    const room = ownedRooms().find((item) => item.name === selectedRoomName());
    if (!room) return;
    inspectorFor(room).query = event.target.value;
    view.querySelector('#object-results').scrollTop = 0;
    updateRoomDetail(view.querySelector('#room-live-detail'), room);
});
window.addEventListener('hashchange',() => { render(); refreshVisibleData(); });
document.addEventListener('visibilitychange',() => {
    if (!document.hidden) refreshVisibleData();
});
shardSelect.addEventListener('change',() => { state.shard = shardSelect.value; refresh(); });
refreshButton.addEventListener('click',refreshVisibleData);

function resetDraft() {
    state.editSequence++;
    state.draft = null;
    document.querySelector('#edit-preview').hidden = true;
    submit.disabled = false;
    submit.textContent = '预览变更';
    message.textContent = '';
}
function openEditor(key) {
    const field = state.dashboard.strategy.fields.find((f) => f.key === key);
    if (!field) return;
    state.field = field;
    document.querySelector('#edit-title').textContent = field.label;
    document.querySelector('#edit-description').textContent = field.description;
    document.querySelector('#edit-input').innerHTML = typeof field.value === 'boolean'
        ? `<label for="policy-value">调整为</label><select id="policy-value">
            <option value="true" ${field.value ? 'selected' : ''}>允许</option>
            <option value="false" ${!field.value ? 'selected' : ''}>暂停</option></select>`
        : `<label for="policy-value">调整为</label><input required type="number" min="0" step="1" id="policy-value" value="${html(field.value)}"> <span class="muted">${html(field.unit)}</span>`;
    document.querySelector('#policy-value').addEventListener('input',resetDraft);
    resetDraft();
    dialog.showModal();
}
for (const id of ['close-policy','cancel-policy']) document.querySelector('#'+id).onclick = () => dialog.close();
function toast(text) {
    const box = document.querySelector('#toast');
    box.textContent = text;
    box.hidden = false;
    setTimeout(() => { if (box.textContent === text) box.hidden = true; },5000);
}
form.addEventListener('submit',async (event) => {
    event.preventDefault();
    const sequence = ++state.editSequence;
    submit.disabled = true;
    message.textContent = '正在核对…';
    try {
        if (!state.draft) {
            const raw = document.querySelector('#policy-value').value;
            const value = typeof state.field.value === 'boolean' ? raw === 'true' : Number(raw);
            const p = await post('/api/strategy/preview',{ shard: state.shard,key:state.field.key,value });
            if (sequence !== state.editSequence || !dialog.open) return;
            state.draft = p;
            const preview = document.querySelector('#edit-preview');
            preview.hidden = false;
            preview.innerHTML = `<p class="policy-diff">${policyValue(p.before)} → ${policyValue(p.after)} ${html(p.unit)}</p>
                <dl class="data-list">${p.rooms.map((r)=>`<div><dt class="mono">${html(r.room)}</dt><dd>${policyValue(r.before)} → ${policyValue(r.after)}
                ${r.source === 'room' ? '<span class="badge warn">房间例外</span>' : ''}</dd></div>`).join('')}</dl>`;
            submit.textContent = state.dashboard.mode === 'demo' ? '应用至演示' : '确认应用';
            submit.disabled = !p.writable;
            message.textContent = p.writable ? '核对房间影响后确认。' : '官服只读连接 · 可以预览策略变化。';
        } else {
            document.querySelector('#policy-value').disabled = true;
            const receipt = await post('/api/strategy/apply',{id:state.draft.id});
            if (sequence === state.editSequence && dialog.open) dialog.close();
            toast(receipt.outcome === 'confirmed' ? '策略读取确认完成。' : receipt.outcome === 'changed'
                ? '策略已有变化，请重新预览。' : '操作尚待核对，请刷新查看实际策略。');
            refresh();
        }
    } catch (error) {
        if (sequence !== state.editSequence || !dialog.open) return;
        document.querySelector('#policy-value').disabled = false;
        resetDraft();
        message.textContent = error.message;
    }
});

render();
refreshVisibleData();
setInterval(() => {
    if (selectedRoomName() || performance.now() - state.lastRoomRead >= 3_000) refreshRoomFeed();
}, 1_000);
setInterval(() => { if (!document.hidden && showingRooms()) refresh(); }, 25_000);
setInterval(() => {
    if (document.hidden) return;
    if (currentRoute() === 'strategy') refresh();
    if (showingEarnings()) loadEarnings();
}, 100_000);

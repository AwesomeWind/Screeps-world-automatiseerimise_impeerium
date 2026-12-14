# 房间蓝图分阶段规划与局部重排实施计划

> 实现阶段按 `superpowers:executing-plans` 逐项完成下列测试和验收。

## 目标

让 Bot 在确定 Storage 布局时就找好将来的 Link 采运链。旧房到达 RCL5 后，如果预留互相冲突，Bot 能调整未开工的蓝图格位，并从工地走到真实入库。

本版以矿点到 Storage 的 Link 采运链为第一个完整场景。复用 `planCity` 的布局与缓存、`planEnergyLinks` 的选址、`linkAccessCheck` 的可达性检查、`Construction` 的工地调度和 `EnergyLinks.proven` 的运行验收。以 JavaScript 和现有私服引擎完成一版联测。

## 现状与设计依据

W49N42 在线上快照中处于 RCL5，分工策略已进入 `link_stage`。Storage 在 `(34,35)`，相邻八格有五处未来的 Lab 和三格已建道路。Link 规划器找不到仓旁接收点，直接结束本轮规划。蓝图里没有 Link，施工模块也就没有可开工的 Link 格位。

用线上实物和蓝图离线试算，分别让出 `(34,34)` 或 `(34,36)` 的一个待建 Lab 格，都能找到仓旁 Link 和矿点 Link `(26,22)`。这些坐标供复现对照。正式提交新布局前还要安排受影响的 Lab，并验证反应组与通路。

## 本版约束

- 沿用房间的分工策略和游戏 RCL 配额。RCL5 的首对 Link 优先接通矿点与仓库，候选布局同时验证矿工工位和可达的分发工站位。
- 已经建成和已经投入施工的设施进入占用图。局部重排优先考虑尚未开工的蓝图格。实际建筑迁移沿用建筑生命周期的决策入口。
- 以保持已有的采运和控制器供能通路为布局条件。Lab 重排后要能在 RCL6 开出一组可达的三 Lab 反应设施，并报告后续反应位数量与可达性。
- 复用布局版本、RCL、设施状态和占用图等变化触发重算。稳定拓扑复用已验收的蓝图。可用格位不足时记录卡点，房间按现有机制安排地面采运。
- 施工使用当前 RCL 配额、紧急任务和可用工地名额。分发工与地面运力按 Link 的实际交付情况调整。
- 矿点到 Storage 的交付验证用于交接矿运。房间继续升级且控制器 Link 还没有实际取能回执时，安排一个地面运输工从 Storage 补给驻点工人。

## 实施任务

### 1. 新蓝图提前预留完整 Link 采运链

涉及 `colony/city.js`、`colony/links.js`、`colony/blueprint.js` 和 `colony/test/link-economy.mjs`。

- [ ] 增加新房用例。给定一个 RCL4 房间、可用仓库候选格和足够的通行空间，生成布局后能找到仓旁 Link、矿点 Link、矿工工位与分发工站位。切到 RCL5 并满足施工条件后，沿用这组合法位置。
- [ ] 先跑 `node colony/test/link-economy.mjs`，确认旧逻辑在 RCL4 没有预留首对 Link。复用 `planEnergyLinks` 的选址和 `linkAccessCheck` 的可达性逻辑，让候选检查接收已建或拟建 Storage 的位置。在 `planCity` 放置相邻 Lab、Extension 和普通道路格前，完成配套校验。Link 格进入布局占用图，工位允许通行和铺路，建筑候选避让工位。
- [ ] 给预测和施工分别读取目标阶段和当前 RCL 配额。RCL4 用例确认可保留未来位置，RCL5 用例确认允许按现有工地调度开工。用单矿、双矿和地形受限的房间验证选择取决于房间状态。

### 2. 旧房遇到预留冲突时自动局部重排

涉及 `colony/city.js`、`colony/blueprint.js`、`colony/links.js` 和 `colony/test/blueprint.mjs`。

- [ ] 用 W49N42 的相邻格复刻旧蓝图。测试先复现当前结果为零座规划 Link，再核对修复后的两座 Link 都能找到可达工作位，三个既有路格仍在。
- [ ] 在占用冲突处尝试改排未开工的蓝图格，复用 `labPads` 检查 Lab 反应组、道路可达性和已存在的建筑。对候选布局整体审核，通过后一次写入新布局。使用 `layout.linkPlanRevision` 让旧存档进入这次复核。测试连续两个稳定规划周期复用同一布局及审核结果。
- [ ] 加入两个反例。一处候选 Link 建好后会切断原有通路，另一处仓库周边全被已建结构挡住。前者继续比较其他候选，后者记录实际占用和阻塞位置，仍由地面运输交付。

### 3. 贯通审计、开工与实体投用

涉及 `colony/blueprint.js`、`colony/city.js`、`colony/construction.js`、`colony/early-upgrade.js`、`colony/room.js`、`dashboard/domain.mjs`、`dashboard/public/app.mjs`、`dashboard/dashboard.test.mjs` 和 `colony/test/private-replica.cjs`。

- [ ] 在 `summary.planning.blueprint.linkPlan` 补充几何审核数据。`status` 记录 `reserved`、`planned` 或 `blocked`，`hub` 和 `distributorStand` 为 `{x, y}`，`sources` 逐个关联矿点 ID、Link 和矿工站位。受阻时记录 `reason` 和 `blockers` 的建筑类型与坐标。Dashboard 合并此审核、工地摘要和 `summary.links` 的交付情况。用房间视图测试核对「仓旁格位已占用」和「等待工地名额」两种原因。
- [ ] 用已有工地测试确认，达到 RCL5 并有可用名额的房间能按正常入口开出两座 Link 工地。没有工地名额时能看到队列原因。已有工地或已有 Link 的位置按实体计数。
- [ ] 在同一份两房私服快照对照。对 W49N42 核对工程开工、完工、采矿端发送、仓旁接收、分发工入库和控制器继续升级。对 W49N41 核对既有 Link 链路的交付与房间的生产回归。

## 验收用例

| 用例 | 通过条件 |
| --- | --- |
| W49N42 旧布局 | 无需人工重新画蓝图，两座 Link 从开工到完成一次矿点到 Storage 的真实交付。保留既有通路，确认 Lab 改位后的反应能力和副房升级进度 |
| W49N41 成熟布局 | 复用实际交付过的 Link，核对分发工入库、生产批次以及施工与规划开销 |
| 新房 RCL4 到 RCL6 | RCL4 提前找到合格配套，RCL5 开工。RCL6 能布置可达反应组，工位与建筑占用互相兼容 |
| 工位无解或通路受阻 | 显示坐标和原因。地面运输继续运作，已建且可用的设施由现有生命周期管理 |
| 拥挤但有合法替代布局 | 对比移动的未开工格数、Lab 反应位数、现有道路和可达服务，验证 Bot 能一次选定并复用局部调整结果 |

本地执行 `node colony/test/link-economy.mjs`、`node colony/test/blueprint.mjs`、`node colony/test/construction.mjs`、`node colony/test/early-upgrade.mjs` 和 `npm run test:dashboard`。私服沿用 `private-server.cjs replica` 的本地加速方式，用同一快照和相同 tick 窗口记录布局重算次数、CPU 均值和 P95，分别核对首次重排与布局稳定后的开销。控制器升级量同时记录全程与投用后的稳态窗口。

私服通过后按实际要发布的包复验。若安排 shard3 发布，MCP 和 Dashboard 验收以真实 Link 交付、运输工分工和副房升级进度为准。

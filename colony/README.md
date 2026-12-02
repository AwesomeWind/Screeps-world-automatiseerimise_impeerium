# Colony Bot

独立的 Screeps World Bot。用 Node.js 22 和仓库已有的 Rollup 构建。仓库根目录运行 `npm run build:colony`，得到 `build/colony/main.js`。把这个文件作为游戏代码分支的 `main` 模块即可运行。仓库原有的 `push` 命令对应旧 Bot。

## 发展为主，逐步扩张

在游戏控制台执行：

```js
Colony.use('develop')
Colony.set('remoteLimit', 1)
Colony.set('colonyLimit', 0)
Colony.save('slowGrowth')
```

这会允许每个有余力的母房经营一处相邻外矿。允许殖民时使用 `Colony.set('colonyLimit', 1)`。帝国同时占用的殖民名额还受 GCL 限制。切换到已保存的策略用 `Colony.use('slowGrowth')`。切换预设会清除帝国级临时调整，并保留各房间的例外。保存预设会保存当前帝国参数。

```js
Colony.set('remoteLimit', 0, 'W1N1')
Colony.policy('W1N1')             // 当前预设、最终参数和每个参数的来源
Colony.clear('remoteLimit', 'W1N1')
Colony.status('W1N1')             // 上一个已执行 tick 的经济、行动和孵化原因
Colony.boost('worker-name', 'LH') // 给有相应身体部件的 creep 登记 boost
```

| 预设 | 默认行为 |
|---|---|
| `develop` | 发展房间经济，允许侦察，经营本房工业与市场 |
| `expand` | 每个合格母房可维持两处外矿，帝国可同时进行一项殖民 |
| `defense` | 增加驻防人数，收缩工地预算，暂停工业、出售和对外行动配额 |
| `invade` | 增加防御与能源储备，允许向有敌方单位或建筑的相邻敌占房发起攻击 |

### 可调整的参数

| 参数 | 含义 |
|---|---|
| `reserveEnergy` | 房间 storage 与 terminal 的合计能量保留量，也是判断对外投入的条件 |
| `workers`、`defenders`、`buildSites` | 通用工人目标数、防御编制和同时开放的工地数。平时最低防御配置在出现威胁时征募 |
| `scout`、`remoteLimit`、`colonyLimit`、`raidLimit` | 侦察开关、每母房外矿数、同时进行的殖民数和每母房攻击行动数 |
| `colonyTarget` | 指定允许殖民的邻房。空字符串允许自动选房。指定后即使该房建成，也只允许这一目标。 |
| `industry`、`reaction`、`commodity`、`stockTarget` | 工业开关、Lab 与 Factory 的目标产品和库存目标。所选配方使用游戏常量校验 |
| `trade`、`saleReserve`、`energyPrice` | 出售开关、基础保留库存，以及评估交易费用时每单位能量的 credits 估值 |
| `cpuFloor` | CPU bucket 低于此值时延后工业、市场和城市规划 |

## 游戏行为

- 工人根据可见身体部件接管已有 creep。新分工写入 `creep.memory.colony`。关键劳力缺失时，优先使用房间当下能量补产。平时在接班者的孵化和旅行时间被耗尽前提出补员需求。
- 每个房间分别记录发展阶段、威胁、运输能力以及能源趋势。连续稳定并满足储备要求后才投资外部行动。已有行动在短期孵化繁忙或库存下降时可以继续，新增补员等待预算恢复。母房缺少基本采运、储备跌破底线或线路遇敌时会撤回。控制台里的 `reason` 说明当前最主要的限制。
- 施工保留现有建筑。新占领的房间先安排 Spawn，已有 Spawn 的 RCL 1 房间优先解锁扩展。城市规划保留采运通道，记录冲突坐标和载货 creep 的常走路段。
- 对外行动从相邻房间挑选目标。系统记录侦察时间、所有权、预定和敌情。外矿配备采集、运输及条件允许时的预定单位。看到敌人会召回该线路，重新取得安全视野后再恢复。殖民持续到新 Spawn 建成。
- 工业从可用建筑、配方、原料及身体部件判断可执行性。高级商品需要已获得相应等级及效果的 Factory。Terminal 优先支援其他房间的能源和工业原料，出售再核对库存和交易能耗。
- 实现入口为 `main.js`。策略、房间经济、人口、运输、城市、远征和工业分别位于同目录的模块。使用 `Memory.colony` 保存战略、布局、情报、行动和房间摘要。

## 验收复跑

仓库根目录运行 `npm test` 执行新旧回归。运行 `npm run build:colony` 后可用隔离私服对同一产物结算游戏 tick。Linux/WSL 下把引擎依赖安装到独立目录：

```sh
npm install --prefix ~/.cache/screeps-colony-acceptance --no-audit --no-fund screeps-server-mockup@1.5.1 screeps@4.3.3 @screeps/engine@4.3.0 @screeps/common@2.16.0
export NODE_PATH=~/.cache/screeps-colony-acceptance/node_modules
node --no-node-snapshot colony/test/private-server.cjs
node --no-node-snapshot colony/test/private-server.cjs industry
node --no-node-snapshot colony/test/private-server.cjs remote
node --no-node-snapshot colony/test/private-server.cjs campaign
```

每次运行使用临时世界、独立端口和合成玩家。引擎和 common 固定为该私服发行版配套版本。四个场景分别核对开荒与补员、工业与订单结算、外矿运输与撤回、预定与殖民后切换进攻。最后一个场景在确认拓荒工人实际施工后，缩短首座 Spawn 的剩余工期，并使用低耐久的测试敌方 Spawn。

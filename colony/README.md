# Colony Bot

独立的 Screeps World Bot。用 Node.js 22 和仓库已有的 Rollup 构建。仓库根目录运行 `npm run build:colony`，得到 `build/colony/main.js`。把这个文件作为游戏代码分支的 `main` 模块即可运行。仓库原有的 `push` 命令对应旧 Bot。

## 帝国经营策略

帝国以长期收益和房间持续发展为目标。房间根据 RCL、供能、威胁和设施状态决定升级、生产与维护任务。帝国级参数约束共享预算，房间级参数覆盖个别房间。旧存档首次运行时会把最后使用的预设参数合入帝国预算，保留已有帝国和房间覆盖。

以下配置允许每个有余力的母房经营一处相邻外矿，并为指定的跨分片目标预留一份支援。允许新殖民时可设置 `colonyLimit`，帝国占领仍受共享支援预算和 GCL 限制。

```js
Colony.set('remoteLimit', 1)
Colony.set('colonyLimit', 0)
Colony.set('portalMode', 'named')
Colony.set('expansionSlots', 1)
```

希望先探路时可在母房设置 `Colony.set('portalMode', 'survey', homeRoom)`。准备资助指定目的房后，改为 `named` 并登记目标。调低 `expansionSlots` 会阻止新的占领，已经归属自己的新房仍可获得最低支援。

```js
Colony.set('remoteLimit', 0, 'W1N1')
Colony.policy('W1N1')             // 帝国策略、房间有效参数和各参数的来源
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
| `fortifyEarly` | 提前保护已有核心建筑，并优先建设首座 Tower。默认关闭，defense 预设开启。房内有敌方 creep 时自动采用应急顺序。 |
| `protectLastSpawn` | 默认开启。唯一可用 Spawn 遇袭、空塔来不及防守或预计即将被毁时，可消耗一次 safe mode。用 `Colony.set('protectLastSpawn', false, room)` 可按房间关闭。 |
| `scout`、`remoteLimit`、`colonyLimit`、`raidLimit` | 侦察开关、每母房外矿数、同时进行的殖民数和每母房攻击行动数 |
| `colonyTarget` | 指定允许殖民的邻房。空字符串允许自动选房。指定后即使该房建成，也只允许这一目标。 |
| `expansionSlots` | 同片殖民和跨片殖民共用的支援名额，默认 1。设为 0 时停止新占领。已占而未独立的房间继续占用名额。外矿与侦察不占此名额。 |
| `expansionFocus` | `local`（默认）、`remote`、`portal`。对新机会分别优先本片殖民、外矿或已有可用入口的指定跨片任务。已放行并在执行的任务优先延续。本地核心补员仍排在外派前面。 |
| `portalMode` | `off` 暂停新远征，`survey` 允许侦察，`named` 允许侦察并对明确指定的房间申请占领。发展预设为 `named`，防御预设为 `off` 且支援名额为 0。 |
| `portalShard`、`portalRoom` | 可选的目的分片和目的房间限制，空字符串表示不额外限制。跨片占领同时检查母房和目的房在各自分片生效的策略，使用两端较小的支援上限。 |
| `industry`、`reaction`、`commodity`、`stockTarget` | 工业开关、Lab 与 Factory 的目标产品和库存目标。所选配方使用游戏常量校验 |
| `trade`、`saleReserve`、`energyPrice` | 出售开关、基础保留库存，以及评估交易费用时每单位能量的 credits 估值 |
| `cpuFloor` | CPU bucket 低于此值时延后工业、市场和城市规划 |

## 游戏行为

- `Colony.status(room).objective` 显示本房当前目标、下一 RCL，以及已有仓储房的库存和储备阈值。没有 Spawn 的房间先建站，遇敌或采运岗位缺失时优先救急。
- 从零开荒时，若 Spawn 距控制器最多 8 格、距能源点最多 4 格且有 300 孵化能量，首名工人采用 2 WORK、1 CARRY、1 MOVE。RCL 2–7 的健康房间在已有五座 Extension、各能源点有矿工、至少两名本地工人及两名运输工时，可以保留一名驻点升级工。RCL 2 先满足基础施工，后续阶段按本房首座 Tower、Storage、Terminal 和储备需求调整。运输工提前向升级工交付，断供时工人可自行取能。`Colony.status(room).progression` 显示实际驻点和供给者。
- Storage 与 Terminal 的能量合计跌破 `reserveEnergy` 时，保留一名工人处理普通工作，其他可用工人帮助收运。恢复线为储备目标加 10%，额外部分最多 1,000。控制器保级、濒临衰减的建筑、核心设施施工及防御仍可调用工人。跨房 Terminal 支援优先考虑储备缺口占本房目标比例最大的接收房。
- 有可用 Storage 的稳定房间持续积压时，Bot 按已结算的 300 tick 交付量和待运量判断缺口。长途运力不足时可补一名增载运输工。条件允许时，矿运负责入库，控制器供给者从 Storage 补给。恢复后按实测入库往返保留常态运力，仓库或采运线路改变时重新评估。运输工发出连续有效移动意图却未位移时，会重新计算可避让的路线。通过 `Colony.status(room).energyFlow.recovery` 查看当前动作和原因，通过 `lastRecovery` 查看最近一次完整窗口的恢复验证。
- 工业房按 `reaction`、`commodity` 和 `stockTarget` 生产。Lab 可从原料分批合成中间产物，运输工按运力补料及收货。Factory 在空间和储备允许时预备最多四批原料。当前反应和等待原因可看 `Colony.status(room).industry`。RCL 8 房间满足库存目标或关闭工业、没有在建工地且持续有余量时，可分配驻点工人继续积累 GCL。
- 中间料够一批或足够完成剩余目标时，Lab 优先切到最终配方，计入本房 hauler 正在搬运的原料。RCL 1–7 剩余不超过 250 tick 且缺少能执行保级的本地 worker 或 pioneer 时，可以临时派一名有相应部件的本地矿工或矿物工续期。房间摘要 `emergencyUpgrader` 记录本 tick 的接班者。
- 有基地起点后即预测路线，RCL 1 不开道路工地。没有 Storage 的 RCL 2–3 新房可提前投入一格沼泽路，优先选矿点运输路线中预计负担最重的一条，从靠近基地的一端铺起。追加运输沼泽路需要满足预算，且在 300 tick 窗口内有至少 8 次有效通行、预计为运输工节省至少 12 tick。RCL 2 首格运输路获得拨款后，工人队列只可自行追加平地，保留已开工路格。后续沼泽格需由运输队列审批，已铺路的估算收益须补足上次投入，并且候选格在本窗口内按载量和行程估算的收益至少 150 能量，相当于按相同流量在 3000 tick 内回收 1500 点投入。RCL 3 恢复控制器缺口的施工权限。长途运输会按预计行程提前判断矿点积压。
- RCL 8 的控制器另外保留应急时间。按官服常量，和平时剩余 105,000 tick 才派一名已有工人保养，补到 110,000 即释放。采运岗位空缺、近期遇敌或低库存/库存下降且采运明显衰退时，改用 125,000 和 130,000。房间复用连续 300 tick 窗口内实际能源矿采量、仓储入账及出账来判断供能。遭遇入侵时优先防守，退敌后 1,500 tick 使用较高维护线。控制器被封锁时等待解封；交战期间剩余不足或等于 3,000 tick，仅允许已在升级范围内、携能且周围四格没有敌方 creep 的保养工就地续期。可用 `Colony.status(room).controllerCare` 查看倒计时、启动与释放线、原因及被派工人。

- 有可用 Storage 的 RCL 5+ 房间接管现有 Link。仓旁相邻且有交接位的接收 Link 与能源矿旁有共同站位的发送 Link 配对。发送端积攒一批能量后按冷却及接收容量发送；轮到仓旁值守的 hauler 把接收端能量送入 Storage。矿物仍走容器运输。蓝图仅在还有 RCL 名额且交接位可达时增加新 Link，已有建筑保留。
- `Colony.status(room).links` 显示接收端及覆盖、未覆盖的能源点。能量统计窗口 `energyFlow.lastWindow.links` 的 `sent` 按能源点记录已结算发送量，`received` 扣除逐笔损耗，`stored` 按实际从接收端取出、转入仓储的能量记账。上个完整窗口内有稳定入仓后才折算长途运力；仍保留仓旁操作和未覆盖矿点的运输岗位。
- 单个普通自有能源矿的稳定采量按容量、刷新周期及 WORK 采集能力计算。主房目前的目标为 5 WORK。较弱矿工占据唯一工作格时，接班者到达后可与其换位，前任转为工人。健康的新房工人在较长补给路线上使用满载平地机动身体；有实际供能、工程和孵化预算的成熟房可配一名重施工工人，其余普通岗位及救急工人沿用轻型模板。孵化决策摘要含实际选择的 `bodyProfile` 与 `bodyCost`。

- 和平的 RCL 2–3 新房已有 Spawn、尚无 Storage 时，常规 Rampart 维修在目标耐久的 60% 启动，补到目标后结束；目标仍取 50000 与最大耐久 65% 中的较小值。同一处日常维修每 tick 最多派一名本地工人，保级、遇敌和临近衰减抢修仍优先。已批准的共用路段有主建工人时，现场范围内最多再派一名携能的空闲工人，前提是按剩余进度、部件和现有能量估算至少能提前一个 tick。实际派工可看 `upkeepWorkers`、`workerRoads.helper` 和 `constructionWorkers`。

- 成熟房间在规划路线内按载货收益调整先后。300 tick 内至少 8 次有效通行的缺口可先于扩产 Lab 开工。若一座 Lab 能与在用 Lab 首次组成反应范围合适的三座组合，且工业预算、产物目标和至少一批原料都满足，它可以先于该路段。建造与派工共用此顺序。路线外的热度不能独立触发铺路。
- 每次只新开一处扩产 Lab；若其他在建 Lab 均无法解锁反应，可另开一个能解锁的工地。已有的多个同级 Lab 工地优先完成进度最高的一个。`planning.construction.waitingForSlot` 记录因房内名额已满等待的最高优先候选，`opened` 中的 `reason` 可区分 `movement_saving`、`reaction_unlock` 和 `lab_expansion`。

- Lab 蓝图优先尝试两种朝向的 10 座阵形；狭窄地形可以使用三座直线或 L 形组合。选址会保留已有 Lab 和工地，并为新布局预留通向 Lab 相邻交接位的步行空间。
- `Colony.status(room).planning.blueprint` 记录蓝图验收时间、主 Spawn 起点、已支持建筑类型的远期数量缺口、可参与反应的最大输出 Lab 数，以及控制器、矿旁容器、Storage、Terminal 和 Lab 的服务距离。`steps` 从可通行的相邻出生格开始，按完整蓝图建成后的八方向可行走步数计算，`null` 表示不可达。无矿旁容器时会明确标记 `missing`。这些步数不含疲劳和拥堵。已保存蓝图会在规划轮次接受相同检查，布局和占位不变时复用结果。

- 城市规划器从可用 Storage 或首座 Spawn 出发，按地形、建筑预留位、已有道路和各目标的交接范围规划缺口，优先共用路线。已验证 Link 运输的能源矿点可跳过长途铺路。建造模块统一选择开工项目及 worker 目标。和平发展阶段优先首座 Spawn、矿旁容器、获批的运输路格、Extension、工人共用路段，再安排首座 Tower 和后续设施。控制器保级、紧急补能和抢修仍可打断施工。
- `Colony.status(room).planning.network` 显示缺口格数 `planned`、共用格数 `shared`、首选沼泽格 `starter` 和各目标的 `services` 状态。坐标按 `x * 50 + y` 编码。`bypass` 包含已连通或紧邻保留路线、未被蓝图或必要路径占用的候选格。只有进入自然衰减名单的路格才增加载能 creep 的寻路成本。受阻时允许恢复原来的寻路成本，`jams` 只统计这类受阻信号。
- 房间默认使用 `roadRemoval: 'auto'`。Bot 在稳定且有持续盈余时自行评估并移除合格旁路。通过 `Colony.status(room).planning.network.removal` 查看最近一轮评估、等待原因、候选坐标和已核实的移除数。CPU 跳过规划时该 tick 的摘要可能缺少 planning。
  - `disabled` 关闭退役，`observe` 只评估。两种模式均照常维修。
  - `decay` 在和平期暂停维修连续 3000 tick 无己方 creep 使用的旁路，重新使用、遇敌、观测中断或保留路径缺失时恢复维修资格。未显式设置新模式时，历史配置 `retireRoads: true` 映射为该模式。
  - `auto` 与 `remove` 的主动移除均适用于己方 RCL 4 及以上的房间。每房至少间隔一代 creep（1500 tick），一次最多一格。只选平地，要求连续 1000 tick 无己方 creep 使用、保留路径完整、无蓝图占用，且远离出口、避开墙上道路。沼泽路可通过独立的 `decay` 模式自然衰减。遇敌、出现 Power Creep、控制器倒计时不足 3000、房间未稳定、有工地或规划内道路缺口时暂停。
  - 收到 OK 后等下次规划核实道路消失。结果为 unconfirmed 时暂停该房后续主动操作，避免重放。上次拆除前一窗有入库时，须等拆除后一个完整的 300 tick 入库窗口达到原值的 80% 才继续。此指标是 Storage 和 Terminal 的流入量，不能代替对矿点实际交付的观察。主动移除不会自动撤销，切回 observe 只停止未来操作。
- RCL 1–3 的和平房间在 Spawn 至控制器工作范围（3 格）的道路连通后才开放常规防御工程。蓝图中保护核心建筑的 Rampart 必须等该建筑实际存在。此前已建在未来建筑位置上的 Rampart 暂缓常规加固，保留临近衰减的抢修。用 `Colony.status(room).planning.construction` 查看防御状态、道路连通、已有空地保护罩数量和本轮开工；`constructionWorkers` 记录当 tick 已分配的工地目标。

- 已有 Spawn、没有 Storage 的 RCL 2–3 房间发现预测的运输沼泽格或共用路段时可以提前派工，其他情况先观察 300 tick。根据工人身体、载荷、路面和通行记录对规划内路段排序，每段最多三格，指定一名主建工人，符合上述条件时由一名现场工人协助。非道路施工和升级的实际进度为铺路累积额度。
- `Colony.status(room).workerRoads` 包含当前及上个 300 tick 窗口的道路、普通施工、升级、矿点运输交付与实际往返样本。往返从开始补能到重新在同一目标成功工作，包含等待，只统计位置有改变的行程。`byTarget` 可用于比较同一目标。路段坐标按 `x * 50 + y` 编码。

- 本地能量矿按矿旁容器和掉落量判断积压。持续积压且房内有收货需求时，母房按运输往返耗时和实收货量安排额外 hauler；没有 Storage 的房间可向工地附近的工人或周转容器送货。矿工在相邻容器有空间时同 tick 卸货、采能。刷新前仍有明显余量，且近期已确认运输交付、矿旁库存已降下时，才提高采集岗位投入。
- `Colony.status(room).energyFlow` 中的 `fields` 按矿点列出待运能量、积压状态、刷新前最后两 tick 内的最近读数和最近一次完成的运输。`window` 和 `lastWindow` 分别是当前及上一个连续 300 tick 窗口。`delivered` 按矿点累计已结算的本地运输，`fullTicks` 记录矿旁出现满容器的 tick 数。`stockIn`、`stockOut` 来自涉及 Storage 或 Terminal 的能量转移事件；`netStock` 用两端库存之差计算，也包含市场等其他库存变化。无 Storage、Terminal 的房间要结合实际施工和孵化进度评估。

- 工人根据可见身体部件接管已有 creep。新分工写入 `creep.memory.colony`。关键劳力缺失时，优先使用房间当下能量补产。平时在接班者的孵化和旅行时间被耗尽前提出补员需求。
- 每个房间分别记录发展阶段、威胁、运输能力以及能源趋势。连续稳定并满足储备要求后才投资外部行动。已有外矿在短期孵化繁忙或库存下降时可以继续，母房缺少基本采运、储备跌破底线或线路遇敌时撤回。
- 已占领但尚无可用 Spawn 的房间继续接受指定母房支援。库存跌破储备线时，已派出的 pioneer 继续工作。母房采运稳定时仍可补足一人，正常投资预算恢复后可配两人。母房或目标房遇敌、手动停援仍可暂停行动。`Colony.status(房间名)` 的房间摘要含 `bootstrap`，可核对在场和在途工人、控制器降级倒计时及首座 Spawn 工程进度。
- 新房无人时，先以当前孵化能量补一名小型 pioneer。已有首名工人或派遣安排后，正常投资期间可派 5 WORK、6 CARRY、11 MOVE 的施工工人，成本为 1350 能量，满载时可在平地每 tick 走一格。新房距降级不足 3000 tick 或可用能量不足时使用小身体。母房最后一座空闲 Spawn 即将需要为本地岗位补员时，后续施工工人等待交班。
- 施工保留现有建筑。新占领的房间先安排 Spawn，已有 Spawn 的 RCL 1 房间优先解锁扩展。城市规划保留采运通道，记录冲突坐标和载货 creep 的常走路段。
- 对外行动从相邻房间挑选目标。系统记录侦察时间、所有权、预定和敌情。外矿配备采集、运输及条件允许时的预定单位。看到敌人会召回该线路，重新取得安全视野后再恢复。殖民持续到新 Spawn 建成。
- 工业从可用建筑、配方、原料及身体部件判断可执行性。高级商品需要已获得相应等级及效果的 Factory。Terminal 优先支援其他房间的能源和工业原料，出售再核对库存和交易能耗。
- `Colony.status(room).economy.energyExport` 给出能量销售的状态和储备线。储备线包含运行储备、工业用量，以及 RCL 8 以下一个矿点刷新周期的升级和在建关键设施所需能量。采运积压时，已有销售权限的稳定房间可以利用顺路到 Terminal 的矿点回程备货。扣掉成交量和运费后的库存须达到储备线，买单按每份实际耗用库存带来的 Credits 比较。
- `Colony.status(room).economy.cash` 按房间累计已结算的市场销售额、采购额和两者差额，起点为首次运行此版本的 tick。房间之间的直接划转可在 `energyFlow` 核对，账户道具的成交在 `Colony.account()` 查询。
- `energyFlow.window.external` 和 `energyFlow.lastWindow.external` 按外矿房间分别记录仓库实收 `warehouse`、直接补给 `localUse`、确认的孵化能量 `spawnEnergy` 和远征 creep 执行 CPU `cpu`。`Colony.pricing` 的配方报告显示原料的实际仓库库存、上个完整窗口里的外矿到货和成本。`directMargin` 是该数量的报价扣除原料机会成本及交易运费后的估算。
- 实现入口为 `main.js`。策略、房间经济、人口、运输、城市、远征和工业分别位于同目录的模块。使用 `Memory.colony` 保存战略、布局、情报、行动和房间摘要。

## 建筑生命周期

`Colony.lifecycle(room)` 返回该房间的持久状态，包括评估清单 `review`、封闭 Lab 的修复建议 `proposal`、当前操作 `job`、上次结果 `last`、退役对象 `retired` 和不再自动重建的原位置 `excluded`。道路与 Link 默认由房间自主评估，其他建筑沿用各自的观察和授权规则。每房同一时刻只处理一项操作。

| 策略 | 可授权动作 | 额外保护 |
| --- | --- | --- |
| `siteLifecycle` | `cancel` | 只撤本人指定的工地，保留无 Spawn 房间的 Spawn 工地 |
| `rampartLifecycle`、`containerLifecycle` | `retire`、`remove`、`migrate` | 保护现有建筑的罩、缺少替代运输的矿旁容器受保护 |
| `extensionLifecycle` | `remove`、`migrate` | 保留最后一座。授权 migrate 后会自动寻找迁走挡路 Extension 可恢复服务的 Lab |
| `towerLifecycle`、`linkLifecycle`、`labLifecycle`、`factoryLifecycle` | `remove`、`migrate` | 保护最后一座塔、Link 接收端和已验证的矿点链路、进行中的合成批次与待处理 boost |
| `spawnLifecycle`、`storageLifecycle`、`terminalLifecycle` | `migrate` | 禁止单独拆除，要求备用 Spawn 或另一座可用仓储设施 |

默认的 `linkLifecycle: 'auto'` 在房间稳定、有持续盈余时清理冗余的矿点发送 Link。目标位于当前蓝图之外，同矿的保留发送端须通过完整 300 tick 交付验证，候选在上一窗和当前窗均无发送。Bot 排空候选后逐座移除，继续前会等待完整的移除后交付窗。通过 `Colony.status(room).planning.lifecycle.linkCleanup` 查看最新决定和暂缓原因。旧存档显式设定的 `trim` 模式仍按原条件执行。

手动操作先设置房间级对应权限，再调用 `Colony.lifecycle(room, { action, id, confirm: id, to })`。目标必须来自该房间，迁移需提供同房间新坐标 `to: {x, y}`。以下是只读诊断命令。

```js
Colony.lifecycle('W49N41')
Colony.policy('W49N41').values.extensionLifecycle
```

- `cancel` 撤销工地，`retire` 暂停补给和常规维修，让建筑自然衰减，`remove` 先清库存再拆除。三者均阻止同类建筑在原位自动重建。主动移除不可撤回。
- `migrate` 预检目的地、交通、反应范围和配额。有余量时先建新再拆旧，满额时需要先腾出名额，期间会暂时损失对应能力。迁移清空由物流模块处理，库存、缺少接收仓、建筑忙碌、遇敌或保级可阻止拆除。已确认拆除后即使权限收回也继续补建。迁移按游戏规则重新建造，旧对象 ID 会改变。
- `job.hold` 给出等待原因。发出拆除、撤销和建造请求后会在后续规划轮核实。未确认的拆除不会自动重放。工地未确认或被拒时，核实空位后可用 `{action:'retrySite', id, confirm:id}` 重新授权建造。
- 尚未发出施工或拆除请求时，`{action:'abort', id}` 中止任务并暂停自动迁移，`{action:'resume'}` 重新开放自动评估。`{action:'restore', id}` 解除对应旧 ID 的退役及重建限制，不能复原已拆建筑。上述对象均为 `Colony.lifecycle(room, command)` 的第二个参数。
- 迁移会消耗建造资源。主仓与终端、工厂、Lab 等高风险设施应先确认库存接收空间和停产影响。不同建筑的测试覆盖范围见[私服验收记录](../docs/superpowers/evidence/2026-12-07-building-lifecycle.md)。

## 分片预算、权限与殖民名额

`Colony.runtime()` 返回当前分片、控制器权限、CPU 窗口摘要和账户殖民名额。CPU 每 25 个样本更新一次摘要，保存最近 951–1000 个样本（首次启动逐步积累）。查看 `mean`、`p95`、`bucketPerTick`、`modules` 和 `byRoom`。房间成本按负责该行动的母房归集；两项分片级开销是情报扫描和名额协调。窗口中的房间数与外矿数范围可用于选择负载相近的窗口，`missingTicks` 是窗口内缺失的 tick 数。脚本计量截至 loop 内采样点，服务器整 tick 开销应通过官方 CPU 流校验。

常态可选任务使用 `Game.cpu.limit` 分配的份额，为居民行动留余量。建设规划可在有 bucket 时临时借用预算，上限同时受 `tickLimit` 约束。至少 25 个样本之后，若平均 CPU 达到配额的 90%，或窗口内 bucket 明显持续下降，暂停新外部投入。防御、采运、孵化和已有拓荒支援保留，房间能源、敌情和人工策略仍决定是否继续当前行动。使用 `Game.shard.access` 检查控制器权限；失去权限时停止预定、占领和升级，继续允许的工作。权限恢复后自动重新评估。

GCL 按账户计算。多分片各自在 `InterShardMemory` 的 JSON 字段 `colonyClaimsV1` 公布己方房间、未完成的占领和请求回执。各分片只写本地记录。新占领申请按逻辑序号和分片名排队，得到所有参与运行分片对本轮请求的回执后才放行，直到占领结算或取消才释放。遇到断线、过时回执或无法解析的频道时，新的占领等待；已占领房间继续建站。此协议覆盖运行同一协调协议的 Bot。人工占领也可能消耗 GCL，游戏的最终裁决仍然适用。

首次在官方持久世界安装时，从官方账户房间接口 `/api/user/rooms?id=<userId>` 读取完整 `shards` 对象，并在首个活跃分片设置 `Memory.colony.initialShardRooms` 为该对象（包含空分片）。停用 CPU 的旧分片也可能持有房间；此清单只为尚未发布过 Bot 报告的停用分片提供初始值。有过报告的分片优先使用其实际持有数及未完成申请。新启用的分片从已有运行分片发现清单。若全部活跃分片均无清单，控制台报告 `initial_census_required`。完全单机、没有分片接口的私服采用本地 GCL 统计。

### 经 Portal 建立第一座跨分片殖民地

在母房分片的控制台调用 `Colony.startCrossShard(home, destinationShard, targetRoom[, portalRoom])` 登记意向，返回任务 ID。重复相同请求会返回已有 ID。母房所在分片同时支持一项直达远征。只传母房和目的 shard 时，任务只侦察 Portal 落点，可从 `Colony.crossShard().order.observation` 读取房名、控制器所有者、能源点数和敌方 creep 数。确定目标后可撤回侦察任务并登记明确的目的房。函数的第四个参数指定源分片的入口房；策略键 `portalRoom` 指定目的房。省略入口提示时先检查可见的匹配入口，再侦察母房扇区的高速公路交叉房。

可以先登记意向，等目标分片有 CPU 配额后再出发。各分片应运行同一版 Bot，GCL 名册可由源分片提供。普通邻房殖民继续使用 `colonyLimit`，两种殖民同时受共享支援预算约束。达到 Spawn 可用且有本地在岗 miner 和 hauler 后，该房间释放支援名额。用 `Colony.expansion(homeRoom)` 查当前优先项、有效上限、已用名额和本片待独立房间；`Colony.runtime().claims.peers` 显示其他分片的名册。各分片控制台的策略各自生效，跨片任务不会自动调整账号 CPU 配额或购买访问权限。

```js
// 将这些变量换成实际选定的房间和分片。
const id = Colony.startCrossShard(homeRoom, destinationShard, targetRoom, portalRoom)
Colony.crossShard()                  // 母房看 order.phase、gate 和 tickets；目标分片看 inbound
Colony.cancelCrossShard(id)          // 在源分片撤回该任务，接收端看到撤回后停止执行
```

侦察兵先行。目标分片按移交名单恢复角色，并核对目标签收、控制器、能源矿、敌情、访问权限和共享名额。源分片策略变更会重新发布；目的分片在提交占领动作的 tick 再核对最新可读的源策略和本地策略。两边时钟独立，已经由引擎结算的占领无法撤回。占领前收紧策略会暂停申请，释放 GCL 预留。占领后当地工人继续保级、建站。母房遇敌或缺关键岗位优先自保；恢复稳定后，即使策略已经关闭新占领，也可维持一名基础先锋。首座 Spawn 建成后进入 `staffing`，当地采运人员到岗后结束任务。

控制台可能显示 `awaiting_destination`（等待对端回执）、`no_gcl`、`controller_access_required`、`needs_claim_capacity`、`claimer_route_too_long`、`sponsor_paused` 或 `target_threat`。目标分片失联时保留已确认抵达的名单，恢复通讯后重新核对。撤回无法逆转已经结算的占领或孵化。当前实现需要直达目标分片的入口；经第三分片中转和全世界范围搜索 Portal 尚未实现。

## 账户道具

`Colony.account()` 只读返回 Pixel、CPU Unlock、Access Key 的账户库存、credits、扣除资金底线及待执行买单预留后的可动用余额。查看 `quotes` 的 bid/ask、最优档可成交量 available 和请求批量 lot 在订单簿中可成交的 quantity、credits、average。报价通常每 50 tick 在 CPU 预算允许时刷新，quotedAt 是管理分片的 tick。assessment 记录各道具的策略判断，shards 给出各分片带时间戳的 CPU 回桶预测与权限状态，pending 和 last 展示执行及核对结果。

持久世界由 shard3 统一批准账户动作。各分片上报本地情况，只有获授权的目标分片可生成 Pixel 或激活道具。账户买卖由 shard3 直接对手方成交。房间 Terminal 的 trade 覆盖只影响原有房间贸易。此版本上线时五项权限全部为 false。以下示例只设置预算与报价条件，保留观察模式：

```js
Colony.configureAccount({
    permissions: { producePixel: false, buy: false, sell: false, useCpuUnlock: false, useAccessKey: false },
    creditFloor: 100000,
    rules: { pixel: { stock: 10, lot: 5, minSell: 45000, maxBuy: 0 } }
})
Colony.account()
```

只在管理分片使用 configureAccount。配置按字段合并并整体校验。stock 是库存目标，lot 是单次上限；高于目标可卖出多余部分，低于目标可买到目标为止。买入和卖出还分别要求 buy、sell 权限及对应道具的正数限价。按实际可成交量和余额复核后，每次只执行一档订单。保留库存本身也会随使用道具而改变。

报价与 assessment 的更新时刻独立。无动作时评估通常每 10 tick（观察模式）或 5 tick（已有授权）进行，因而刚刷新报价时仍可能看到上一轮的评估原因。成交前以实时订单再次核对。

Pixel 生产另行设置 pixel.shard（空字符串允许选择回桶最快的合格分片）、maxStock、minBid、cost 和 maxRecoveryTicks。默认库存上限 1，最低买价要求 0，普通生产成本 10000，恢复至低桶阈值的容许时长 200 tick。只有已取得 Deluxe 权益时才应把成本配置为 9000。回桶预测依据本地近期 CPU 余量；缺样、CPU 承压、桶不足、房间恢复、防御或殖民等情况会影响放行。生产与出售分别授权。

CPU Unlock 和 Access Key 分别设置 cpuUnlock.shard、accessKey.shard 及 renewBeforeHours。默认目标为空。CPU Unlock 还要验证目标有实际 CPU 需求，shard3 单分片不会批准激活。Access Key 仅用于指定受限分片的访问，赛季报名不属于脚本执行动作。

执行票据先持久化，仅可在目标分片的指定下一 tick 提交一次。买卖用库存、credits 和订单余量交叉核对，游戏暴露对应交易回执时会记录交易号。并发交易令余额无法归因时保留待核对。使用道具要核实库存及有效期，Pixel 生产要核实数量和 bucket。10 分钟未能核对时进入 needs_review，暂停后续账户动作。人工核查账户流水后，可先关闭对应权限，再调用 `Colony.resolveAccount(id)` 关闭该票据；它会留下 operator_closed 记录。管理分片离线时不自动接管。

## 售价评估（观察模式）

`Colony.account().pricing` 在管理分片显示三种账户道具的评估。房间商品通过 `Colony.pricing(resource, {room, lot})` 查询。查询按需运行，历史按分片、品种和 UTC 日期缓存，最多复用 250 tick。只读取查询所需的商品及配方；评估不提交订单。现有自动出售仍使用既有交易规则。

```js
Colony.account().pricing.pixel
Colony.pricing('pixel', {lot: 5})
Colony.pricing('OH', {room: 'W49N41', lot: 100})
Colony.priceRule('raw', {discount: 0.9})      // 本分片原料的观察折扣
Colony.priceRule('Z', {manual: 20})          // 单品观察底线，单位 credits/单位
Colony.priceRule('Z', null)                 // 删除单品例外，重新继承分类规则
```

- `account`、`raw`、`manufactured`、`other` 可按类别设 discount，也可按品种覆盖。账户道具的人工卖价读取既有 minSell；缺少人工限价时只观察。原料按分类历史参考价；制造品还比较直接原料的市场机会成本。未归类商品需人工底价。房间观察底价与房间实际交易策略独立。
- 默认历史系数为 0.95。参考最近 14 天内最多 7 个有效完整 UTC 交易日的日均价中位数。至少要有 3 个有效日、合计 20 笔交易，且最近有效日距今天不超过 3 天。标准差高于当日均价 50% 的完整日不参与计算。今日成交另列；少于 3 笔、离散度过高或偏离中位数至少 30% 时提示警告。阈值是初始观察参数。
- 同商品同日期出现多行时，游戏内数据缺少足够的市场来源信息，整组历史标记为 `ambiguous_dates`。稀疏、过期或缺失的数据不生成历史底价。已有明确人工底价时仍可评估，但报告保留缺失原因。
- `floor.bases` 给出适用底线，`floor.source` 为决定本批底价的来源，`quote.net` 为本批预计净收入。房间商品按买单深度扣运输能量，使用该房 energyPrice 折算 credits，并共享可用于运输的能量预算。机会成本按相同产量比较直接原料；不足一个 Factory 批次时按整批成品数摊分。天然原料按原料处理，具有 Lab 配方的化合物按 Lab 路线估算。此成本未含工人、CPU 和建筑占用。
- `verdict` 为 sell、wait 或 observe；`permission` 单独列出原有卖出权限。sell 仅表示评估达标。缺少报价深度、可出售库存或可靠价格依据时报告具体原因。跨多张买单的估值是假定后续仍有当前报价的估算，原 Bot 的执行入口每次只处理一张订单。

## 生产补货

生产模块按当前反应批次和工厂预装需求提出非能量原料缺口。计算会扣除房内可用库存、运输工已装载的原料、矿旁容器库存和本 tick 已安排到达的同种资源。可从容器取得的原料会进入工业运输队列。

`Colony.status(room).procurement` 显示缺口、最近报价、剩余预算和成交回执。默认 `purchaseMode: 'observe'` 只查卖单。设置 `disabled` 可关闭报价。要允许某房主动买入，需要配置其累计预算和具体原料的含运费单价上限，再切换为 `buy`。

```js
Colony.priceRule('H', { maxBuy: 0.6 })
Colony.set('purchaseBudget', 60, 'W49N41')
Colony.set('purchaseCreditReserve', 100, 'W49N41')
Colony.set('purchaseMode', 'buy', 'W49N41')
```

示例数值来自私服，线上价格和预算需另行确定。`purchaseBudget` 是该房累计可支出的 credits，调高时仍会扣除历史实付。`purchaseDealLimit` 可限制该房累计发送的成交请求次数，默认 0 代表由预算限制。设置 1 后，首笔即使部分成交也会占用该次请求。`purchaseLot` 限制单笔购买数量，默认 5000。

`purchaseCreditReserve` 是本次采购后要留在账户里的余额。`maxBuy` 是同种资源跨房间共用的单价上限，比较时把 Terminal 能量运费按 `energyPrice` 折算成 credits。报价还受剩余缺口、卖单数量、Terminal 空间和房间储能底线限制。能量与账号道具不在此采购入口。

采购优先级在既有房间卖出之前。Terminal 冷却时等待，缺运费能量时通过现有运输队列补给。采购回执通过 `Game.market.incomingTransactions` 核对，按实际成交数量记账。收不到匹配回执时保留预算占用并暂停该房继续下单。

## Link 分发工与维修工

发展和扩张策略默认使用 `specialists: 'auto'`。拥有且具备可用 Storage 的 RCL5+ 房间自动进入 Link 分工阶段。维修工仍从 RCL6 开始，需满足库储和积压条件。防御和侵略策略沿用普通孵化。可用 `Colony.set('specialists', false, roomName)` 暂停指定房间，或用 `'auto'` 恢复自动判断。查看 `Colony.status(roomName).specialistsStage` 核对各房阶段。优先规划矿点 Link 和仓旁 Link，余下名额才可规划控制器旁 Link。分发工在仓边接收矿运、补附近建筑，或把库存装入仓旁 Link 供控制器使用。只有接收位置可达并能实际交付，才会把分发工计入供给。

- **分发工** 用较高的 CARRY 与少量 MOVE 承担仓旁工作。基地方向的发送预先锁定本 tick 的库存和接收空间。地面运输减员根据最近的矿点发送、实际入仓和控制器取能核对。换班时，接班人到工作位附近后，可用同一链路最近的回执交接。
- **维修工** 从工人配额拆出一名，面向长期维修积压。在房间稳定、库存在储备线以上且工人预算允许时启用。队列继续保留至少两名通用工人用于建造和升级。维修工无合适维修对象时帮忙执行通用工人任务。
- **断链处理** 根据当前可用 Link 和交付事实重新计算所需 hauler。掉线后普通搬运可接管，分发工仍能使用已有的物流救援。已在岗单位自然换班后调整补员。

## 房间外围防御

`perimeterDefense` 默认 `off`。`seal` 以最少罩位封住地图出口到工作区的地面路线，`fortify` 在同样的通路约束下，比较关键罩和设施的攻击位、前排治疗位及 Tower 覆盖。强化只在房间明确启用时生效。

| 房间设置 | 默认值 | 用途 |
| --- | ---: | --- |
| `perimeterRampartLimit` | 0 | 所选外围罩位总数上限，0 表示不设绝对上限 |
| `perimeterExtraRamparts` | 3 | 强化时可比最少围合多用的罩位 |
| `perimeterAttackLimit` | 2 | 单个关键罩位可接受的远程攻击站位上限 |
| `perimeterHealLimit` | 2 | 单段前排可接受的额外治疗站位上限 |

```js
Colony.set('perimeterRampartLimit', 50, 'W49N41')
Colony.set('perimeterDefense', 'fortify', 'W49N41')
Colony.status('W49N41').planning.perimeter
```

强化在有限组可施工的候选中优先选满足压力目标的最少罩位。预算内仍有暴露时，`threat.withinLimits` 为 `false`，Bot 使用能降低主要威胁的可行封线。`threat` 中的站位是地形与射程估计，基本罩位开工和派工先于侧向加固罩位。只有选中的罩都建成且为私有时才报告 `sealed`。

## 定岗矿物采运

启用工业的 RCL 6 及以上房间会自动检查矿点的邻格，优先接管可达的现有 Container。在同一施工阶段的候选中，按运输取货位置到仓库的路面成本选址，同时保留重要设施的通路。选址结果按矿点 ID 写入房间 `mineralSites`，工位可用时继续复用，永久堵塞后重选。Container 丢失后在原位补建。旧坐标设置在读取房间策略时自动清除。

实际 Container 和 Extractor 就绪后，`mineralMiner` 用 `WORK`、`MOVE` 固定站在 Container 上采矿，`mineralHauler` 将矿物从该箱运到 Storage 或 Terminal。工位的同格罩随实际 Container 建成后开工，矿物道路接到该工位的取货范围。箱内剩余空间不足一次采收量时停采，已有异种货物占满时由专运工清箱。

```js
Colony.status('W49N41').mineral
```

## 邻房外矿护卫

`remoteGuardTarget` 指定本房正在运营的一个邻接外矿，默认空值。外矿遇敌即召回采运。能由单名远程护卫应对的威胁会创建独立的 `remote_guard` 任务，孵化优先级低于本房紧急防守。未交战的非战斗单位和超出能力的武装部队触发撤回与观察。已经交战的同一入侵者被打掉攻击部件后，护卫可以继续完成清场。清场后按既有外矿冷却规则恢复采运。

```js
Colony.set('remoteGuardTarget', 'W48N41', 'W49N41')
Colony.status('W49N41').operations
```

## 本地任务队列

`localTasks` 默认 `observe`，沿用原派工。私服可将房间设置为 `active`。稳定的 RCL4+ 房间有可用 Storage 时，矿运可按趟领取，普通工人可保留建造、维修和升级目标。孵化救援、紧急维修、专属升级供能、控制器保级、Link 搬运和工业请求沿用原有优先规则。

任务按角色匹配，按普通、限时和紧急等级选择。运输认领时预留出货和到货容量。实际转账结算后才改变任务阶段。目标失效、工人离线或告警抢占后释放预留，已有货物继续由现有逻辑处置。稳定且积压的长途矿运可在替补时选用大容量 hauler。共享路线按同房目标和路网版本保存于运行时，换目标、拥堵和跨房时回退到现有寻路。

`Colony.status(room).tasks` 报告当前认领数、实际送达量、插队和路径复用计数。私服对照使用 `REPLICA_LOCAL_TASKS=active`，模拟紧急补能和抢修时可附加 `REPLICA_TASK_ALERT=1`。完整对照见[任务队列验收记录](../docs/superpowers/evidence/2026-12-07-colony-task-queues.md)。

## 验收复跑

仓库根目录运行 `npm test` 执行新旧回归。运行 `npm run build:colony` 后可用隔离私服对同一产物结算游戏 tick。Linux/WSL 下把引擎依赖安装到独立目录：

```sh
npm install --prefix ~/.cache/screeps-colony-acceptance --no-audit --no-fund screeps-server-mockup@1.5.1 screeps@4.3.3 @screeps/engine@4.3.0 @screeps/common@2.16.0
export NODE_PATH=~/.cache/screeps-colony-acceptance/node_modules
node --no-node-snapshot colony/test/private-server.cjs
node --no-node-snapshot colony/test/private-server.cjs industry
node --no-node-snapshot colony/test/private-server.cjs remote
node --no-node-snapshot colony/test/private-server.cjs campaign
node --no-node-snapshot colony/test/private-server.cjs outpost
node --no-node-snapshot colony/test/private-server.cjs tick-speed
node --no-node-snapshot colony/test/private-server.cjs worker-road-start
node --no-node-snapshot colony/test/private-server.cjs peaceful-upkeep
node --no-node-snapshot colony/test/private-server.cjs construction-peace
node --no-node-snapshot colony/test/private-server.cjs construction-alert
node --no-node-snapshot colony/test/private-server.cjs road-before-lab
node --no-node-snapshot colony/test/private-server.cjs perimeter-fortify
node --no-node-snapshot colony/test/private-server.cjs mineral-station
node --no-node-snapshot colony/test/private-server.cjs mineral-layout
node --no-node-snapshot colony/test/private-server.cjs remote-guard
node colony/test/compare-worker-roads.cjs /path/to/previous/main.js
node --no-node-snapshot colony/test/private-server.cjs energy-home
node --no-node-snapshot colony/test/private-server.cjs energy-young
node --no-node-snapshot colony/test/private-server.cjs energy-handoff
node --no-node-snapshot colony/test/private-server.cjs pioneer-build
node --no-node-snapshot colony/test/private-server.cjs cpu-local
node --no-node-snapshot colony/test/private-server.cjs cpu-remote
node --no-node-snapshot colony/test/private-server.cjs account
node --no-node-snapshot colony/test/private-server.cjs account-raw
node --no-node-snapshot colony/test/private-server.cjs storage
node --no-node-snapshot colony/test/private-server.cjs work
node --no-node-snapshot colony/test/private-server.cjs market-depth
node --no-node-snapshot colony/test/private-server.cjs market-reserve
```

隔离私服及其子进程默认对本地存储 RPC 使用 TCP_NODELAY，仍逐 tick 等待用户代码、房间和数据库结算。设置 `COLONY_TEST_RPC=default` 可复测原始传输设置。`tick-speed` 统计 150 个完整 tick 的墙钟耗时，`compare-worker-roads` 并行运行两个独立世界，比较普通施工、升级、运输交付和相同路径的实际行走。

要给当前构建做多场景压力测试，在同一 WSL 环境运行 `node colony/test/run-stress.cjs`。它先单独测速，再以两个独立世界并行覆盖地形、孵化恢复、临近降级、敌方进攻、工业断料、市场和跨房行动。空塔入侵、末名矿工、沼泽远矿和工业补料会各重复一次。观察结果、测试环境错误和每组原始日志写入终端显示的 `build/colony/stress-*` 目录。报告里的 `findings` 记录游戏中发生的损失或停产，`fixtureErrors` 记录未能有效完成观测的场景。只重跑一组可用 `node --no-node-snapshot colony/test/private-server.cjs stress-last-miner`。

当普通建设量很低时，已观测到工人受益的首段共用路可获得一次启动额度，仅用于不超过三格的平地路段，最高 900 能量的施工进度。后续额度来自已结算的普通建设与升级。

每次运行使用临时世界、独立端口和合成玩家。引擎和 common 固定为该私服发行版配套版本。四个场景分别核对开荒与补员、工业与订单结算、外矿运输与撤回、预定与殖民后切换进攻。最后一个场景在确认拓荒工人实际施工后，缩短首座 Spawn 的剩余工期，并使用低耐久的测试敌方 Spawn。

另外两个 CPU 对照场景使用相同地图、初始库存、20 CPU 配额和 1300 tick 时长，仅改变一处外矿的开关。比较第 301–1300 tick 的 1000 个样本，并核对房间数和外矿数在窗口中保持一致。结果用于这组私服地图和负载，官方服需以真实采样复核。

`pioneer-build` 从相同平地地图、母房库存和零工程进度开始，直到引擎生成首座 Spawn。运行时可在场景名后传入另一份构建文件路径，比较首次到场、首次施工、完工时间和母房运输岗位空缺 tick。

### 从官方房间取样并在私服重放

从 RCL 2 起点运行 `node colony/test/compare-rcl3.cjs <snapshot.json> <升级策略改动前的基线包>` 可并行比较两份代码到达 RCL 3 的实际耗时。两个世界都由游戏引擎自然结算至升级，结果写入快照目录下的 `rcl3-baseline-report.json` 和 `rcl3-candidate-report.json`。这些报告的累计产量覆盖各自到达 RCL 3 的时段。

在仓库根目录运行 `node colony/test/capture-shard3.cjs`，使用现有本地凭据只读采集 W49N41、W49N42 的地形、实体、相关 Bot 记忆、GCL 和 CPU 配额。输出的 `build/colony/replica-<tick>/` 含快照与对应线上包。两次时间读取标明取样窗口。

构建候选包后，在已安装上述依赖的 Linux/WSL 中运行：

```sh
export NODE_PATH=~/.cache/screeps-colony-acceptance/node_modules
node colony/test/compare-replica.cjs build/colony/replica-<tick>/snapshot.json 3200
```

将路径中的占位符替换为采集目录。对照程序在两个独立世界恢复同一份快照，校验基线包哈希，启用本地 RPC 无延迟传输，按实际引擎结算速度连续推进。快照目录的 `baseline-report.json` 和 `candidate-report.json` 含逐矿收获、Link 到仓交付、各 worker 的身体和生命周期产出、仓储样本与 CPU 窗口。额外的单格交班试验可用 `node --no-node-snapshot colony/test/private-server.cjs replica <快照文件> build/colony/main.js 300 weak-miner`。该变体仅在私服修改旧矿工身体和剩余寿命，以触发有在岗弱矿工的接替路径。

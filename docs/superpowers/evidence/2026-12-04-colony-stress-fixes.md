# 四项压力测试问题的修复与实测

基线为之前上线的 `1008d55`，主模块 SHA-256 为 `2872bbf77ad4c89c63176b8c79b9a636dcd6324c281dfdebfe4732e3ed1a9eb7`。最终候选为 `abac94b0bc1ac657f45a6717133b4d15dfd5e76bbfb8b95f3e9171dca37d7c09`。两个版本从同样的初始资源和地图运行。全部游戏行为在隔离私服结算。

## 生存

| 压力条件 | 基线 | 候选 |
| --- | --- | --- |
| 两名敌人在唯一 Spawn 旁进攻、Tower 为空 | 第 10 tick 丢失 Spawn，仍有一次 safe mode | 第 2 tick 确认受击，第 3 tick 自动开启 safe mode。Spawn 最低 3,800 hits，存活到第 240 tick |
| 同样的袭击，Tower 满能 | 保住 Spawn、剩一次 safe mode | 保住 Spawn、剩一次 safe mode，最低 3,560 hits |
| RCL 4 剩 80 tick，只有一名携能矿工 | 第 79 tick 降级 | 第 6 tick 实际续期，600 tick 结束时仍为 RCL 4。矿工保持原角色，后续采运恢复 |

防守先检查在攻击范围内的有效部件、覆盖 Spawn 的 Rampart 和已有伤害。下一击可能摧毁唯一 Spawn，或连续受损且 Tower 没有开火能量、或按实测伤害仅余三 tick 时，会请求 safe mode。可通过房间参数 `protectLastSpawn` 关闭，实际生效还受引擎的可用次数、冷却、封锁等条件约束。[引擎判定](https://github.com/screeps/engine/blob/master/src/processor/intents/controllers/activateSafeMode.js)

应急保级针对 RCL 1–7。倒计时不超过 250 tick 且缺少正常保级工人时，借用一个可行动的本地 miner 或 driller，优先选已带能量者。超过阈值或普通工人接班后，恢复原岗位。跨房行动人员不参与本房借调。

## 沼泽采运与铺路

在旧测试的西侧远矿地图上从零开荒，所有道路均由 Bot 自行选址、开工并消耗实际能量。两个版本都在第 646 tick 升到 RCL 2。2,500 tick 时，新版已投入 300 道路施工能量，累计采能 13,108，基线采能 12,392。

| 12,500 tick 的西侧地图 | 基线 | 候选 |
| --- | ---: | ---: |
| 首条道路完工 tick | 4,905 | 2,822 |
| 道路施工能耗 | 4,500 | 3,300 |
| 累计采能 | 89,242 | 93,094 |
| 实际送入 Spawn 的能量 | 14,321 | 18,171 |
| 累计控制器升级量 | 38,776 | 39,182 |
| 各运输工合计的载能 tick / 其中有疲劳的 tick | 27,600 / 12,714 | 38,896 / 16,296 |

选路考虑有载穿越沼泽的实际轨迹和施工补能距离。第一格使用已积累的施工预算；后续运输道路还需要已建沼泽路的实际载货通行按载量和行程折算出预算。矿点同时出现持续积压、沼泽延误及长交付周期时，可临时增加地面运力。基础目标外的运输工上限从每矿两名临时放宽到四名。西侧样本末尾活动 creep 数为 8 → 10，载能时的疲劳占比约为 46% → 42%。收益包含运力调整。

一组试验曾优先铺更多路，花费 18,300 道路能量，12,500 tick 的控制器升级量仅 25,078。最终版本按已观察到的运输收益限制继续投资。平地近矿、平地远矿、单通道三组的 RCL 2 用时仍分别是 363、463 和 589 tick，2,500 tick 的累计采量也与基线相同。

第二张地图把矿移至东侧 (41,34)，中间有八格宽沼泽。基线在 12,500 tick 内没有建成道路；候选第 2,650 tick 铺成第一格，结束时有三格，施工花费 4,500 能量。采能 79,028 → 86,512，送入 Spawn 的能量 15,237 → 17,205，控制器升级量 32,248 → 32,493。两个版本都在第 706 tick 到达 RCL 2。

## 工业

第 601 tick 向仓库加入并回读 2,000 U。基线首次产出 UHO2 在第 1,444 tick，候选在第 713 tick。首批等待从 843 缩短到 112 tick。第 1,200 tick 的实际 UHO2 为 0 → 400，两个版本都已完成 5,000 battery。原料齐备的另一组，1,200 tick 的 UHO2 从 400 增至 600。

独立延长至 3,600 tick 时，UHO2 总量为 1,195 → 1,245，两版均产出 5,000 battery。

旧选择器会继续做未完成的中间批次，运输工搬运期间的原料也会暂时从可用量中消失。现在只要最终反应的两种原料够一载或够完成剩余目标，就优先切换到最终配方。运输中的本地原料参与统计；选定后，有足够的一次反应原料即可延续该批。回归测试分别覆盖中间批次仍未完成和原料正在运输的情况。

## 复测

`npm test`、`npm run build:colony` 及 26 次私服运行通过，压力测试报告的游戏损失与测试环境错误均为空。空塔、末名矿工和中断补料三个原始失败用例均另起世界重复了一次。20 CPU、单房一外矿场景的候选 P95 为 4.66。此数字为私服样本。

```sh
export NODE_PATH=~/.cache/screeps-colony-acceptance/node_modules
node colony/test/run-stress.cjs
TERRAIN_TICKS=12500 node --no-node-snapshot colony/test/private-server.cjs stress-swamp
TERRAIN_TICKS=12500 node --no-node-snapshot colony/test/private-server.cjs stress-swamp-east
node --no-node-snapshot colony/test/private-server.cjs progress-feed-gap-long
```

同条件基线可在各条 `private-server.cjs` 命令末尾追加旧构建路径。

## shard3 发布

北京时间 2026-12-04 约 16:17，官服接受正式世界分支切换，写入前读取的 tick 为 84660701。MCP 随后确认 `colony-9a14dca` 为 activeWorld，main 为 252,587 字节，SHA-256 与上文私服候选相同。之前的 `colony-1008d55` 保留。发布前实读账号仅在 shard3 有 CPU 配额和房间。

上线后在 tick 84660711 和 84660728 读取官服对象。W49N42 的 RCL 2 进度从 44,565 增至 44,577，末次有一名活动 miner 和四名活动 hauler。W49N41 的 Lab 工地在窗口内均为 14,877 / 50,000。MCP 在 tick 84660728 读到主房储备 12,342，目标 rebuild_reserve，控制器保养 standby，剩余 144,253 tick；两房健康摘要均为 stable。此次观察未触发敌袭、濒临降级或工业补料等压力条件。

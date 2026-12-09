# Colony 营收与房间成长验收

使用 shard3 的 tick `84722923` 双房快照在隔离私服各回放 750 tick。基线为 `301f307`。两组均提供同一个相邻房间的测试能量买单，单价 50 Credits，并在 W49N42 的既有位置放置剩余 500 进度的 Extension 工地。

## 双房对照

| 指标 | 基线 | 新版 |
| --- | ---: | ---: |
| W49N41 已结算能量销量 | 0 | 2,087 |
| W49N41 已结算 Credits | 0 | 104,350 |
| W49N41 市场运费能量 | 0 | 73 |
| W49N41 采集能量 | 12,580 | 12,930 |
| W49N41 hauler 交付到 Storage 和 Terminal 的能量 | 12,225 | 13,856 |
| W49N42 采集能量 | 6,750 | 6,750 |
| W49N42 施工进度 | 500 | 500 |
| W49N42 控制器升级进度 | 2,230 | 2,230 |
| W49N42 Storage 期末能量 | 55,005 | 55,005 |

新版 11 笔成交均发生在 `haul_backlog`。市场回执、买方 Terminal 收货、房间账本和账户 Credits 增量逐项一致。每笔按引擎转账量核对成交数量、运费和保留库存。两组的 Extension 均完工。

首轮用专门的 Storage 到 Terminal 备货任务，东侧矿点采集由 5,180 降到 1,630。最终版本仅在回程运工到达原仓库卸货位、且同时能向 Terminal 交付整批货物时分流。正常到仓的路线与站位保持一致。

独立的储备边界场景出售 4,211 能量，支付 139 能量运费，扣除同 tick 内本地转账后恰好保留 15,000 能量。RCL 6 固定场景覆盖升级储备 600、关键工地储备 3,000 和带运费的人工底价。

## 外矿到账

`W1N2` 私服场景运行了 1,892 tick。按引擎转账累计入仓 3,848 能量、直接补给 400 能量，确认的孵化投入为 2,350 能量。差额 1,898 能量用于衡量扣除孵化后的直接供给。记录了 3,363 个执行中的 creep tick，累计执行 CPU 约 834。前述投入统计覆盖孵化和外矿 creep 执行。第 1,801 tick 因测试威胁暂停，第 1,807 tick 确认撤回，第 1,892 tick 恢复。

## 复核记录

- `npm test`、`npm run build:colony`、`git diff --check` 和 `git diff --cached --check` 通过。
- 私服 `revenue-baseline`、`revenue`、`remote-ledger`、`market-depth` 和 `market-reserve` 通过。买单使用私服固定价格。
- 回放产物在 `build/colony/removal/`，文件为 `revenue-baseline-final.json`、`revenue-final.json`、`revenue-remote-final.log`。新版构建 SHA-256 为 `dc32923dffbbab54760ce53837f9c62e66a3345c0d64814c89090849a94f84ad`。

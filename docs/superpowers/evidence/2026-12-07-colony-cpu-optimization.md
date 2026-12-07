# Colony CPU 优化私服验收

## 实验条件

两组分别在同一台机器串行运行 1800 tick，均由同一份 shard3 双房快照恢复。快照截止于 tick 84715521，按此前已验收的迁移结果恢复 W49N41 的 Lab 通道。母房 RCL8，副房 RCL4。在两组中都配置同样的卖单，采购保持观察，收益只来自房间原有的生产和运输。引擎记录每 tick 的 `lastUsedCpu` 与 Bucket，稳定期排除首 100 tick。全窗口峰值另算，覆盖冷启动。

| 项目 | 基线 | 最终候选 |
| --- | ---: | ---: |
| 包 SHA-256 | `5143bab63ae4cffc660d91e2aebd6f7ff7b02ef50155a0e14d2bcfd65f415d44` | `9b3f3f77b7fdc7d66a150822f93138e4813d9c48988dfb96f6fe36a27d3216d6` |
| 注入的旧顶层 Memory | 保留旧 Bot 数据 | 使用归档后的副本 |
| 稳定期 CPU 均值 | 12.294 | 7.845 |
| 稳定期 CPU P95 | 15 | 10 |
| 稳定期峰值 | 25 | 17 |
| 稳定期超过 20 CPU 的 tick | 9 | 0 |
| 全窗口峰值 | 34 | 31 |
| 末尾 Bucket | 10000 | 10000 |

## 运转对照

下表两版本结果完全一致。建设量取引擎结算产生的 EVENT_BUILD 进度。运输总转交量可能包含 Link 的后续派送，和入仓量分列。该窗口的施工产出发生在主房，控制器推进发生在副房。

| 指标 | W49N41 主房 | W49N42 副房 |
| --- | ---: | ---: |
| 能量采集 | 29700 | 16410 |
| 运输工转交 | 43816 | 19845 |
| 其中运进 Storage | 30916 | 10246 |
| Link 到仓交付 | 16158 | 0 |
| 建造进度 | 600 | 0 |
| 升级进度 | 0 | 5685 |
| 期末 Storage 能量 | 253974 | 39286 |
| 缺矿工或运输工的 tick | 0 | 0 |

早期变体将运输工的路径复用从 7 tick 延长到 15 tick。稳定期 CPU 虽然下降，但 W49N41 交付只有 40367，冷启动全窗口峰值 40。最终版本撤回延长复用，只在本房固定建筑的物流路线上避免编码、解码 cached path，沿用引擎原有的路径有效期和回退策略。工人补能目标检查移到缺少运输供给的分支，建筑按类型索引，派工每次仍按当 tick 的运输预留检查容量。

## 归档与复跑

从已保存的正式服只读 Memory 副本归档顶层 `empire`、`rooms`、`constructionTasks` 和 `generateIndex`。确认当前 Colony 代码没有直接使用这些旧字段。保留 `colony`、`creeps`、`spawns` 及其余字段。归档共 265802 字节，SHA-256 为 `a17f6c38f506c8cd1401a5730845615ebd0a5c8c99d30f33610ace8ce6ce7cd4`，读取归档后逐项恢复校验通过。归档文件保存在本地 build 目录。清理发生在私服输入副本，Bot 启动时不会执行清理。

```bash
node scripts/colony-memory-archive.mjs input.json legacy-backup.json cleaned.json
export NODE_PATH=~/.cache/screeps-colony-acceptance/node_modules
export REPLICA_CPU_CAPTURE=1
export REPLICA_MEMORY_EXTRA=build/colony/removal/cpu-opt-retained-memory.json
export REPLICA_RESULT=build/colony/cpu-candidate.json
node --no-node-snapshot colony/test/private-server.cjs replica \
  build/colony/replica-84715521/snapshot.json build/colony/main.js 1800 procurement-observe
```

`REPLICA_MEMORY_EXTRA` 只加载附加的顶层 Memory 数据，拒绝覆盖快照自身的 `colony` 和 `creeps`。基线复跑使用旧包和 `cpu-legacy-memory.json`。主房工程和副房控制器进度取 settled event，CPU 取私服引擎报告，结论适用于这两份串行样本。
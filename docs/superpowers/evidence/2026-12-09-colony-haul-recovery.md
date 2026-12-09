# W49N42 采运自恢复验收

双房快照采集于 shard3 tick 84759346–84759347。基线为当时运行的 `colony-d3a549d3`，候选 SHA-256 为 `8ecc5ecd0251a55d3ceeedc7f82d38b9f832adf3dda66b7756c26cdf196cfefe`。两组各自从同一份快照在隔离引擎运行 2,100 tick。

## 副房

| 指标 | 基线 | 候选 |
| --- | ---: | ---: |
| 第 900 tick 矿箱库存 | 1,300 | 100 |
| 第 1,800 tick 矿箱库存 | 1,750 | 550 |
| 第 2,100 tick 矿箱库存 | 2,000 | 300 |
| 总采能 | 19,680 | 20,250 |
| Storage 发出并由运输工交给控制器附近工人的能量 | 828 | 5,990 |
| 实际升级进度 | 6,625 | 6,970 |

候选在第 60 tick 观察到第一名容量 500 的运输工就绪。Bot 在 tick 84759959 用完整窗口确认矿箱待运量从 1,800 降到 0，该窗口交付 3,000 能量。按入库往返推算后保留 3 个矿运岗位及 1 个控制器短驳岗位。第 1,547 tick 观察到容量 500 的接班者就绪，之后两个窗口末的矿箱库存为 550 和 300。

最初仅临时增载的版本在第 1,800 tick 交班后再次满箱，2,100 tick 总升级为 6,399。最终候选保留已经验证的常态运力与短驳，并在仓库或对应地面线路变化时重新评估。

## 主房与边界

主房两组均采能 41,520，Link 发送均为 41,426。基线和候选的 Link 转入 Storage 分别为 40,163 和 39,387，期末 Storage 能量分别为 332,230 和 331,704。

`npm test`、构建和差异检查通过。单测覆盖增载补员去重、仓库断供回退、完整窗口结算、仓库迁移、运输工连续不动后重新寻路，以及疲劳与普通无路结果。

## 复现

在仓库目录使用 Node.js 22 和隔离引擎。基础快照与原始结果位于 `build/colony/replica-84759346/`。

```bash
export NODE_PATH="$HOME/.cache/screeps-colony-acceptance/node_modules"
replica=build/colony/replica-84759346
REPLICA_HAUL_TRACE=1 REPLICA_RESULT="$replica/long-haul-baseline.json" node --no-node-snapshot colony/test/private-server.cjs replica "$replica/snapshot.json" "$replica/baseline.js" 2100
REPLICA_HAUL_TRACE=1 REPLICA_RESULT="$replica/maintained-haul-recovery.json" node --no-node-snapshot colony/test/private-server.cjs replica "$replica/snapshot.json" build/colony/main.js 2100
```

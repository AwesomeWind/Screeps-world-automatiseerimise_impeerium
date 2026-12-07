# Link 中继与专职岗位私服验收

## 复刻条件

从 shard3 tick 84720495 的同 tick 两房快照恢复。在主房的私服副本把原链路未使用的 (30,25) Link 移到东南矿 (42,29)，保留仓边 (31,25) 与控制器旁 (32,26) 两座 Link，物理配额保持不变。主房初始控制器需要保级，复测期间关闭工业和市场。两组房间资产、输入与候选包相同。对照只关闭 `specialists`。副房保持原策略。引擎结算、孵化和实际移动均由私服执行。

候选 main SHA-256 为 `8ed5fc64395a358911d755ec13af28146f6b720f1be42190bb146d1b31ab480f`。常规对照各运行 2600 tick。末期岗位取末尾六个等距样本。运输移动和服务端 CPU 取第 2001 至 2600 tick。

| 指标 | 原策略 | 专职岗位 |
| --- | ---: | ---: |
| 主房末期普通 hauler | 1 | 0 |
| 主房末期分发工 | 0 | 1 |
| 主房末期普通工人 | 3 | 2 |
| 主房末期维修工 | 0 | 1 |
| 主房末期运输角色实际移动格数 | 261 | 21 |
| 主房采能 | 50920 | 51270 |
| 主房实际升级量 | 2642 | 5463 |
| 副房实际升级量 | 8404 | 8404 |
| 两房末期引擎 CPU 均值 | 7.89 | 8.17 |
| 两房末期引擎 CPU P95 | 11 | 11 |

候选组观察到分发工实际向 Storage 转交 51840 能量，仓边 Link 向控制器 Link 发送 4752 能量，控制器取能之后记录到 3234 的升级进度。维修工贡献了 205000 耐久维修。双矿已经接好 Link 的对照组原本也只有一名运输工，改动把他的仓边工作固化，并把仓到控制器的远段供能通过 Link 完成。总在岗角色数在稳态相同。移动数显著下降，整段总 CPU 未下降，实际升级量增加。

## 岗位交接

首轮试验在换班时错误补孵化一名普通 hauler。引擎回执显示矿点链路仍达标，换班的是分发工，控制器或矿点 Link 未失效。最终在接班工已接近工作位、真实路程短于补孵化时间且同一工作位刚有真实入库回执时延续配额。接班工等待时在仓旁待命。接班位置过远或封闭时回到普通 hauler 的供给保障。最终包常规组末期维持零普通 hauler。

## 持续断链复测

第 1600 tick 移除东南矿 Link，故障组关闭工地开工以保持链路缺失。第 1620 tick 观测到普通 hauler 上岗，第 1636 tick 记录到从东南矿容器取走 250 能量，第 1813 tick 记录到该矿货物实际转交 Storage 250 能量。矿旁存量一度达到 1800，至 2400 tick 回落到 1050。接续角色的 10 tick 采样均有运输角色，在途备援仍存在较长往返。

## 复跑

```bash
export NODE_PATH=~/.cache/screeps-colony-acceptance/node_modules
export REPLICA_CPU_CAPTURE=1
export REPLICA_SPECIALISTS=active
export REPLICA_RESULT=build/colony/specialists-active.json
node --no-node-snapshot colony/test/private-server.cjs replica \
  build/colony/replica-task-link/snapshot.json build/colony/main.js 2600
```

以 `REPLICA_SPECIALISTS=control` 运行同期基线。断链组改为 `loss`，在达到稳定交接后移除私服东南矿 Link。实际拆建迁移由独立建筑生命周期流程处理，本次只更改了试验初始布局。候选的 `specialists` 默认关闭。
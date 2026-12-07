# 2026-12-07 建筑生命周期与封闭 Lab 私服验收

## 场景和验收口径

从结束于 shard3 tick 84715521 的同一份快照恢复 W49N41、W49N42。每次重新创建隔离世界，禁用外房作业与市场。原始快照没有改写，未向官方服提交指令。候选 main SHA-256 为 `c5a42eae41ec9dd3cc74dc5e92f06a0218f0fd1e4f77763ee4679ee8da43e954`。以下 tick 均为各自回放开始后的相对值。

- `lifecycle-observe` 使用默认权限。要求房间只提出建议，原路口与封闭 Lab 不变。
- `lifecycle` 只对主房开启 Extension 迁移，未指定被迁移对象、目标地块或运输工。要求原 Lab ID 不变、10 座 Lab 保留、其余 59 座原 Extension 未丢失、目标同类建筑落成、原格无同类重建，能查到实际转账。每 tick 核实事件，建筑数量和位置每 25 tick 抽样。
- `lifecycle-feed` 在同样的迁移基础上，第 600 tick 向私服 Storage 增加 500 H。原快照仓库未提供 H，故把合成验证单列。输出数按实际存有 OH 的不同 Lab ID 统计，峰值为全房各对象 OH 合计的采样最大值。
- `lifecycle-actions` 保留主房观察，在副房私服另造一个道路工地、一座独立 Rampart 和两个测试 Container。通过游戏控制台调用房间策略和按 ID 授权的操作。分别核对工地消失、罩停止维护、空容器拆除、带库存容器迁移。新旧容器同时存在的阶段按 tick 检查。

## 实现边界

`BuildingLifecycle` 每房只允许一个非道路任务，执行时抑制道路拆除。对象级命令、撤销、重试和策略说明见 [Bot 使用说明](../../../colony/README.md)。蓝图会排除已完成操作的旧位置，移开 Lab 入口的 Extension 后额外保留通道。请求返回 OK 后必须读取世界中的结构或工地才能判断成功。同类建筑与撤销操作发生竞态时按未确认处理。

本地 `npm test`、`npm run build:colony` 覆盖完整打包与回归。模拟世界验证 Extension、Container、Rampart、Link、Lab、Factory、Tower、Spawn、Storage、Terminal 的迁移分支以及权限、备用设施、库存清空、操作中断、未确认请求禁止自动重放等保护。主仓、终端、Spawn 等没有在这两个私服房间进行破坏性实测。控制器、自然矿点和跨房迁移不属于本模块。

## 复现命令

在仓库根目录完成构建后，在有本地快照与私服依赖的 WSL 环境执行。测试数据依赖这份快照的房间与对象坐标。

```bash
export NODE_PATH=~/.cache/screeps-colony-acceptance/node_modules
for mode in lifecycle-observe lifecycle lifecycle-feed lifecycle-actions; do
  ticks=1800
  if [ "$mode" = lifecycle-actions ]; then ticks=1250; fi
  REPLICA_RESULT="build/colony/$mode.json" node --no-node-snapshot colony/test/private-server.cjs replica \
    build/colony/replica-84715521/snapshot.json build/colony/main.js "$ticks" "$mode"
done
```

## 最终包验收结果

| 场景 | 相对 tick 或结算结果 | 结论 |
| --- | --- | --- |
| 原始房间，只观察 1800 tick | 建议迁走 (27,19) 的 Extension，目的地 (38,26)。原 Lab 仍存 225 O，服务步数为空 | 未自行执行 |
| 主房迁移 1800 tick | 原 Extension 撤出 200 能量。235 tick 观察到 hauler 向原 Lab 交付 65 O。250 tick 规划模块核实旧建筑消失并开工。450 tick 核实新 Extension 建成 | 10 座 Lab 和 60 座 Extension，其他 59 座原 Extension 都在。原 Lab 最终 290 O |
| 同样迁移并补氢 1800 tick | 第 190 tick 首次交付 65 O，400 tick 恢复 60 座 Extension。第 600 tick 注入 H 后，8 座输出 Lab 都观察到 OH，峰值合计 325 OH | 实际产出通过，仅适用于补料组 |
| 副房独立试验 1250 tick | 102 tick 回读道路工地撤销。独立罩 131 tick 采样 50100 耐久，末尾 46800。177 tick 回读空容器消失。403 tick 新旧容器并存，427 tick 旧容器消失 | 撤销、退役、拆除、先建后拆均通过 |

原 Lab ID 始终是 `6b10fa0b89d89b794cb40c96`。正常迁移组第 235 tick 送货者为 `hauler-6a1e915ac1ca830013f156c9-84715071`。完成后蓝图至 Lab 交接位的步数从不可达到 5，几何上最大反应输出从 7 增至 8。步数按完整蓝图从 Spawn 出生邻格起算，不含疲劳和拥堵。满配额下有一段时间仅有 59 座 Extension，不能保证零停机。

主房 1800 tick 观察组与正常迁移组的施工进度分别为 900、4200，期末 Storage 能量分别为 247529、245666。采能分别为 23600、28910，运输工转交分别为 42351、45638。副房同期两组采能均为 16410，运输交付 19845，升级 5685，期末 Storage 39286。主房库存差值含施工和整个房间运行差异，不能全归因于迁移，不能从单次样本推断经济回收周期。

| 私服窗口 | CPU 均值 | P95 | 期末 bucket | 缺失 tick |
| --- | ---: | ---: | ---: | ---: |
| 观察 | 13.17 | 17.65 | 10000 | 0 |
| 迁移 | 13.21 | 17.79 | 10000 | 0 |
| 补氢 | 13.03 | 17.47 | 10000 | 0 |
| 副房操作 | 14.75 | 19.87 | 10000 | 0 |

各组 CPU 取各自末 1000 tick，同机并发，不能外推线上数值。早期测试遇到的退役对象在批准前被维修、拆除留下废墟、工地可能恰好完工等情形均已纳入检查。报告只列最终包的结果，各次窗口没有拼接。

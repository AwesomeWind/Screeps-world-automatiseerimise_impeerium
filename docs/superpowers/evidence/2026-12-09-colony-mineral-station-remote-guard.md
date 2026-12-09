# 定岗采矿和外矿护卫私服验收

两个隔离世界使用当前工作区的同一份 Rollup 产物，分别按 W49N41 南部矿位和 W49N41 到 W48N41 的邻房关系布置，CPU 配额均为 20。产物 SHA-256 为 `770ce8e571611120bd976a213c1895ec1c1a42521640e2c068ad245951a195ac`。

## W49N41 O 矿

- `(31,34)` 的私有 Rampart 在第 2 tick 建成。矿工第 31 tick 开始孵化，身体仅含 WORK 和 MOVE，第 125 tick 实际到箱，第 126 tick 的采收进入同格 Container。
- Container 开始为空。专运工第 276 tick 从箱内取到本轮采出的 O，第 285 tick 实际向 Storage 交付 250 O。测试全程检查现场无 O 掉地。
- 专运工带货离箱后，测试把 Container 装满并等待 Extractor 可作业的结算。第 282 tick 记录停采，仓储与运输释放容量后第 294 tick 恢复采矿。
- 日志 `build/colony/removal/mineral-station.log`。

## W48N41 外矿

- 第 1 tick 投入单名武装入侵者，第 2 tick 召回采运并开始孵化护卫，第 10 tick 两名采运工均已回房。
- 护卫第 61 tick 到达，第 62 tick 发生实际攻击结算，第 67 tick 确认清场。第 169 tick 原采矿工返回并实际采集。这个时延包含现有危险冷却和行走时间。
- 复工后投入两名武装敌人，第 170 tick 采运再次撤回，护卫任务进入 `threat_exceeds_guard`。
- 日志 `build/colony/removal/remote-guard.log`。

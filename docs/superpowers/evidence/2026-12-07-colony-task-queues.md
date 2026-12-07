# Colony 房间任务队列私服验收

## 范围与取样

基线分支为 `colony-691d58f`，快照于 shard3 tick 84720495 同 tick 整体采集。W49N41 为 RCL8，W49N42 为 RCL4。四房样本复制同对房间及对象引用，构造 W51N41、W51N42，使用同一帐号 CPU 20 的私服配额。关闭快照外的远程任务与交易。候选包 SHA-256 为 `9877071e3d852c1225643ef890ab5ab8021f64d0fbce53ab012b524d4dc8a92c`。实际启动用 `localTasks=active`，默认仍走原派工。

矿运认领会预留供货和收货容量，收到实际转账事件才从取货进入送货。原有 Link、升级工供能及工业运输先处理。最初版本过早走固定入仓，副房升级量从 6038 降到 3774。保护升级供能后恢复。另一个变体尝试把维修工也切到共享路径，主房运输走弱，最终仅为固定运输使用共享路径。

## 同条件回放

CPU 为引擎每 tick 上报值，去掉首 100 tick，峰值也取稳定期。表中候选数据取最后包的串行样本。另一轮串行候选只有派工摘要少量计数不同，游戏事件完全相同，双房 CPU 为 7.47，四房 CPU 为 13.37。宿主负载会影响 CPU 值。

| 项目 | 双房基线 | 双房候选 | 四房基线 | 四房候选 |
| --- | ---: | ---: | ---: | ---: |
| tick | 1800 | 1800 | 1200 | 1200 |
| 服务端平均 CPU | 7.27 | 8.19 | 14.38 | 15.30 |
| P95 | 9 | 10 | 18 | 19 |
| 峰值 | 15 | 24 | 30 | 36 |
| 期末 Bucket | 10000 | 10000 | 10000 | 10000 |
| 总采能 | 45890 | 50490 | 60340 | 65940 |
| 运输工实际转交 | 64675 | 68710 | 78862 | 87916 |
| 运输工实际移动格数 | 10056 | 9408 | 13312 | 13462 |
| 每千能量交付的移动格数 | 155.5 | 136.9 | 168.8 | 153.1 |
| 副房类型升级总量 | 6038 | 6909 | 8500 | 9892 |

快照正常窗口没有新增建筑施工，因此将建造验证放入独立告警组。同样的分段探针在私服各观察 800 tick，路径搜索从每 tick 2.845 次降为 2.063 次，搜索耗时 0.349 和 0.351 CPU，移动指令耗时均约 1.71 CPU。搜索次数和每单位交付的步数下降。总 CPU 收益尚未稳定达到目标。

## 事件验证

- 副房有两趟已认领运输时，在第 360 tick 清空 Spawn 簇的能量并压低控制器倒计时。第 360 tick 观测到升级，第 363 tick 明确补能，第 366 tick 恢复普通入仓。第 455 tick 插入的道路工地完成 300 施工进度。此场景有机会由空闲运力处理，抢占分支单独用本地测试验证。
- 本地覆盖角色过滤、时限排序、同一告警去重、预留回收、实际结算、无空闲 hauler 时抢占、共享路径复用和被堵后的回退。
- 同一候选包独立模拟主房多一条已接通的矿点 Link。将未使用的 (30,25) Link 放到 (42,29)，向 (31,25) 接收 Link 供能，保持设施总数和其他条件。1800 tick 内主房 hauler 移动从 5357 格降至 3024 格，实际转交从 44911 增至 55876。该结果验证线路几何，未执行原建筑拆建的迁移试验。

## 复跑

```bash
export NODE_PATH=~/.cache/screeps-colony-acceptance/node_modules
export REPLICA_CPU_CAPTURE=1
export REPLICA_LOCAL_TASKS=active
export REPLICA_RESULT=build/colony/task-candidate.json
node --no-node-snapshot colony/test/private-server.cjs replica \
  build/colony/replica-84720495/snapshot.json build/colony/main.js 1800
```

基线使用快照目录的 baseline.js 与 `REPLICA_LOCAL_TASKS=observe`。四房通过 `node colony/test/expand-task-replica.cjs input.json output.json` 构造。告警组在双房脚本加 `REPLICA_TASK_ALERT=1`，复跑 850 tick。
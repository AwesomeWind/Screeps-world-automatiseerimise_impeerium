# 跨分片首房拓荒验收

候选主模块 SHA-256 为 `4e9e0a061be32870cc0abe140fe2a168e0fa2524bfadc0e042f80172511aa9cd`。任务由源分片明确指定母房、目的分片及目标房间，默认没有远征。当前覆盖一跳跨分片 Portal，以及两端各自的普通跨房移动。高速公路交叉房是分片间 Portal 的发现入口，具体目的地以看到的 Portal 对象为准。[官方分片说明](https://blog.screeps.com/2017/08/shards/) · [Portal 的目的地字段](https://docs.screeps.com/api/#StructurePortal.destination)

## 双世界条件

两个私服进程各有自己的地形、用户、数据库、Memory、CPU 和游戏时钟。源分片从本地时钟 2,000 开始，目标分片从 1 开始；下表使用实验开始后的相对 tick。目标世界起始没有自有控制器、Spawn 或 creep，用户 Memory 为空。初始 GCL 房间名册仅在母房分片配置。

单分片 mockup 缺少官服的跨分片传输服务，测试程序桥接两类数据：每个世界上一轮写出的 InterShardMemory 文档，以及引擎在 creep 踩上真实 Portal 格后产生的迁移记录。接收端重建同名、同身体、同载荷和对应剩余寿命的 creep，唤醒接收房间，不复制它在母房的 Memory。占领、采集、补员、建筑工地和能量交付均由各自引擎结算。工地从零建成，测试没有修改建造进度。

## 正常和中断场景

短路线在母房内自动选门，落点就是目标房。较远路线把入口放在母房的相邻房，接收落点也与目标房相邻。在较远路线第 600–679 tick 双方收不到对端文档，第 680 tick 恢复交换。两种布局各只派出一名 claimer。

| 引擎或协议里程碑 | 短路线 | 较远路线，通信中断 80 tick |
| --- | ---: | ---: |
| 侦察兵抵达，目标分片仍为零自有房 | 33 | 77 |
| GCL 协调完成 | 35 | 105 |
| 控制器实际归属目标世界用户 | 58 | 211 |
| 首座 Spawn 工地首次出现施工进度 | 107 | 432 |
| 首座 Spawn 建成 | 1,968 | 2,184 |
| 新 Spawn 首次孵化出活动 creep | 1,984 | 2,191 |
| 最后一批外援寿命结束后，观察到本地产能与交付 | 3,462 | 3,674 |

独立经营的判定另有三个条件。当地必须有自己孵化的 worker、miner、hauler；最后一名跨分片 pioneer 的最长剩余寿命已经过去；引擎记录当地出生的 creep 采能并实际向 Spawn 转入能量。源分片同时应当报告 `spawn_online`，目标的 GCL 预留也应当释放。

额外把两个私服用户的真实 CPU 配额分别设为 15 和 5，并令运行时的分片配额表与此一致。短路线第 1,968 tick 建成 Spawn，第 3,462 tick 达到独立经营判据。末窗 CPU P95 为源分片 3.48、目标分片 3.08。这是一个轻载母房加一个新房的测量，不能直接作为官服现有两个房间的配额建议。

## 故障验证

- 两个分片共享的 GCL 名额耗尽时，仅侦察兵穿门。第 400 tick 仍未派出 claimer 或 pioneer，目标房保持无主。
- 另一组让 claimer 实际穿门后延迟送达。第 52 tick 源分片撤回任务，接收端已经收到撤回后再送入 claimer。到第 400 tick，目标房仍为无主，没有派出 pioneer，也没有残留名额预留。
- 单元测试覆盖重复启动、错误任务回执、过期信息、撤回、外国预定、控制器权限不足、Portal 消失后的重新侦察，以及移交名单写入失败时停止进门。
- 调试期间出现过两类实际问题：侦察兵在出口边缘等待 GCL 回执时来回跨房，导致视野和预留反复丢失；通信中断时母房按本地计时删除已经确认抵达的 pioneer，恢复后重复派兵。当前实现让抵达目标的单位先离开边缘，并保留已确认的名单，等新回执确认人员缺失后再补员。中断用例同时检查恢复阶段没有多派一个拓荒批次。

## 复测

`npm test` 和模块构建通过。同一候选包额外跑完原有压力测试的 26 次运行，报告中 findings 和 fixtureErrors 均为空。

在已配置私服依赖的 WSL 环境，从仓库根目录运行：

```sh
export NODE_PATH=~/.cache/screeps-colony-acceptance/node_modules
node colony/test/compare-portal.cjs
PORTAL_TEST_ROUTE=travel PORTAL_TEST_GAP=1 node colony/test/compare-portal.cjs
PORTAL_TEST_BLOCK=gcl node colony/test/compare-portal.cjs
PORTAL_TEST_BLOCK=cancel node colony/test/compare-portal.cjs
PORTAL_TEST_SPLIT=1 node colony/test/compare-portal.cjs
```

实际官服 Portal 服务的传输延迟、多跳中转、远距离封路和未探索扇区的成功率均未在线实测。

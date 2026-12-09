# 帝国经营策略与双房自动清理验收

使用 shard3 的 W49N41、W49N42 快照，采样边界为 tick 84758215–84758216。基线代码为 `colony-9c101d7e` 当时的运行包。候选模块 SHA-256 为 `3cd266deaa4bb46199c9d2291123e535a684f47d85f57937996209e765283577`。三组各自在隔离世界从同一快照启动，房间外作业与市场按副本规则关闭。

## 正常回放

候选的帝国策略为 `empire`。1800 tick 内帝国与房间参数保持一致，配置中没有 Link 或道路清理覆盖。

| 结果 | 实体及事件回读 |
| --- | --- |
| W49N41 西矿 Link | 坐标 (21,25) 排空 165 能量，84758331 确认拆除。坐标 (21,27) 排空 186 能量，84758956 确认拆除。 |
| 保留的 Link 网络 | 四座目标 Link 保留。两座冗余 Link 移除后，东西矿的保留发送端各向接收 Link 发送 10,600 能量。 |
| W49N41 道路 | (40,16) 旁路在 84758381 确认移除。继续处理旁路前等待完整的入库对照窗口。 |
| W49N42 道路 | 运输积压时暂缓清理，期末原因记录为 `haul_backlog`。 |
| 两房服务路径 | 从实体道路独立复核主房 329 对、副房 34 对原有铺路连接。各对距离未增加，清理坐标未重开同类工地。 |

同为 1800 tick。主房采能从基线 35,630 到候选 35,680，从 Link 向 Storage 交付从 35,206 到 35,450。副房两组均采集 16,780 能量、推动控制器 5,748 进度。两房期末健康状态均为 `stable`。

## 暂缓与恢复回放

在 2700 tick 回放的前 1100 tick，仅在私服让主房控制器处于保级警戒。首次规划在 84758231 同时报告两类清理的 `safety` 暂缓。警戒结束前两座冗余 Link 仍存在，主房道路移除数为 0。恢复控制器的正常倒计时后，Bot 自行确认拆除两座 Link 和一格旁路，确认 tick 分别为 84759431、84760081、84759481。两类清理参数和其他策略参数在回放中保持一致，东西矿之后继续交付，副房继续升级。

## 验证与复现

`npm test`、Rollup 构建、`git diff --check` 均通过。私服正常组和故障组并发运行。CPU 样本记录于各组 JSON，耗时差异包含运行环境波动，当前数据用于核对采运和清理行为。

在仓库目录使用 Node.js 22 及隔离引擎的依赖目录。快照和原始结果保存在 `build/colony/replica-84758215/`。

```bash
export NODE_PATH="$HOME/.cache/screeps-colony-acceptance/node_modules"
replica=build/colony/replica-84758215
REPLICA_RESULT="$replica/autonomy-baseline.json" node --no-node-snapshot colony/test/private-server.cjs replica "$replica/snapshot.json" "$replica/baseline.js" 1800
REPLICA_RESULT="$replica/autonomous-cleanup-v1.json" node --no-node-snapshot colony/test/private-server.cjs replica "$replica/snapshot.json" build/colony/main.js 1800 autonomous-cleanup
REPLICA_RESULT="$replica/autonomous-cleanup-hold-v1.json" node --no-node-snapshot colony/test/private-server.cjs replica "$replica/snapshot.json" build/colony/main.js 2700 autonomous-cleanup-hold
```

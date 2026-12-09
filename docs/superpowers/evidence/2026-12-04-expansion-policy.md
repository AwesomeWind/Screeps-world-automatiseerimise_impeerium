# 扩张策略与支援名额验收

候选主模块 SHA-256 为 `5ca459bf58fa74be3894de35a3869246a543cc69f0265700c722e3282739cd80`。基线为本地 Portal 版本 `8700ced`。双私服分别运行完整 Bot，拥有独立 Memory、房间、时钟和 CPU。测试桥接 InterShardMemory 文档及引擎产生的跨门迁移记录，控制器归属、工地、出生、采能及交付均取自引擎结算。tick 为每组测试开始后的相对值。

## 优先级与预算

同一个母房同时有可占领的安全邻房 W1N2 和明确指定的跨片目标 W2N2，GCL 足够两次占领。原先在受资助房间完成占领后只统计待领取的 GCL 名额，本轮增加已占领但还缺少当地 Spawn、miner 或 hauler 的房间清单。这份清单与 GCL 回执在同一条分片公告中更新。

| 设置 | 实际结果 |
| --- | --- |
| 本片优先，共享 1 个支援名额 | 第 36 tick 本片殖民任务获准。第 3,501 tick 邻房已有 Spawn，仍占用名额。跨片申请到第 3,611 tick 才获准，第 3,634 tick 实际占领。每轮均断言两端看到的占用数不超过 1。 |
| 跨片优先，共享 1 个名额 | 相同地图和资源，第 35 tick 跨片获准、第 58 tick 占领，期间本片候选没有进入活动殖民状态。 |
| 两端都允许 2 个名额 | 第 319 tick 同时持有两个未独立新房，母房分片账本实读占用数为 2。 |
| 仅侦察，或只登记目的分片 | 两组均在第 32 tick 只有 scout 穿门。第 200 tick 母房收到落点、控制器所有者、能源点数和敌方数量，目标房无主、没有 GCL 预留。 |

外矿本身不计入新房支援数。另用 Bot 的正常主循环验证了同一个安全邻房在 `remote` 优先时作为外矿经营，切到 `local` 优先后成为本片殖民目标。GCL 并发申请仍沿用原有分布式排队机制。

## 途中切换战略

测试先将 `defense` 的生效参数保存为自定义预设 `winter`，再使用这个自定义预设。分别在母房分片和接收分片切换，覆盖了两端各自否决新占领的情况。

- **占领前切换**。第 51 tick claimer 已穿门。测试延迟送达，第 64 tick 确认它已在目的分片。收紧策略后，控制器持续无主，GCL 预留释放；第 180 tick 恢复发展策略，第 189 tick 同一名 claimer 完成占领。分别切换源端和目标端都得到这个结果。
- **占领后切换**。第 58 tick 占领，下一 tick 两端切到自定义防御策略并保持到验收结束。跨片先锋分三批单人通过，分别在第 187、1,704、3,235 tick。第 207 tick 开始施工，第 3,874 tick 首座 Spawn 建成，第 3,903 tick 首次本地补员，第 5,386 tick 确认外援寿命已过、当地出生的 creep 已采能并向 Spawn 交付。

以上验证的撤回边界是接收端已经读到更新，且占领尚未结算。官服分片间的实际通信延迟未在本轮测量。

原有 26 次私服压力运行的 findings 和 fixtureErrors 均为空。额外回归了没有 GCL、撤回后 claimer 晚到，以及 15/5 CPU 配额下两端跨房、通信中断 80 tick 的路线。后一组第 2,113 tick 建成 Spawn，第 3,531 tick 验证本地采能与交付。

## 复现

根目录执行 `npm test` 和 `npm run build:colony`。在配置好私服依赖的 WSL 环境运行：

```sh
export NODE_PATH=~/.cache/screeps-colony-acceptance/node_modules
for trial in contest portal-first two-slots survey landing before receiver after; do
    EXPANSION_TRIAL="$trial" node colony/test/compare-portal.cjs || exit 1
done
node colony/test/run-stress.cjs
```

## shard3 发布

2026-12-04，北京时间约 17:46。写入前读取的官服 tick 为 84661947。MCP 回读确认 `colony-641d245` 为 activeWorld，main 为 284,582 字节，SHA-256 与私服验收包相同。原活动分支 `colony-9a14dca` 保留可供回退。

上线后 tick 84661951–84661973，W49N41 的 Lab 工地进度从 31,777 增至 31,977。两房均报告 stable。W49N42 在发布前已达 RCL 3；窗口内有工人获派 Extension 工地并向其移动，三处工地进度在端点读数间持平。MCP 读到当前战略为 develop、支援占用为 0、可用 GCL 名额为 2，且没有跨分片远征记录。

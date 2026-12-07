# 生产缺料补货私服验收

候选 main SHA-256 为 `7fa8a13d17fe8cd47311feebcec39e07f16b05db36be80848df571445c621b4c`。从 shard3 tick 84715521 的双房快照恢复 W49N41 和 W49N42。按已验证的迁移结果将原 Extension 从 (27,19) 移到 (38,26)，保留 (26,19) 原 Lab 并还原其中的 290 O。主房初始 H 为 0。两组初始条件相同，各运行 1050 tick。测试在另一房间的卖家 Terminal 放入 1000 H，并准备单价 0.5 credits 的卖单。买方账号初始 500 credits，采购预算 60 credits，账户保留 100，含运费单价上限 0.6。只有买入组打开房间买入权限。

| 检查 | 默认观察 | 授权买入 |
| --- | --- | --- |
| 第一次报价 | 第 30 tick 前捕获，缺口 500 H | 第 30 tick 前捕获，缺口 500 H |
| 买方 Terminal 收货 | 0 H | 第 205 tick 采样见 120 H |
| 原料送往输入 Lab | 无 | 第 216 tick 转账 120 H，位置 (25,19) |
| OH 首次可见 | 无 | 第 220 tick 采样见 8 座输出 Lab 合计 40 OH |
| 窗口内 OH 峰值 | 0 | 120 |
| 买方 credits | 500 → 500 | 500 → 440 |
| 卖单剩余与卖方 Terminal 库存 | 均为 1000 H | 均为 880 H |

买入组用市场来账回执核实对应卖单、收货房间、价格和数量。实际支付 60 credits，成交报价的 Terminal 能量运费为 8。原 Lab 提供 O，验收结束时氧库存低于初始值。预算耗尽后不会再次买入。地形、道路、两房的其他生产和运输均由私服引擎运行，实验没有把 H 直接写进买方的任何建筑或 creep。

本地测试包括含运费报价、观察模式、原料单价上限、累计预算、余额预留、部分成交、未知回执禁止自动重复成交、同 tick 多房采购共享余额以及工厂原料缺口。既有两项私服市场卖出测试也通过，覆盖订单深度与能源底线。

在仓库根目录构建后，可使用本机 WSL 私服依赖复跑。

```bash
export NODE_PATH=~/.cache/screeps-colony-acceptance/node_modules
for mode in procurement-observe procurement-buy; do
  REPLICA_RESULT="build/colony/$mode.json" node --no-node-snapshot colony/test/private-server.cjs replica \
    build/colony/replica-84715521/snapshot.json build/colony/main.js 1050 "$mode"
done
```

# 矿位自动规划验收

矿位是蓝图产物。房间按矿点 ID 将自动选出的坐标记入 `Memory.colony.rooms[room].mineralSites`。接管既有可用设施时优先保留 Container，其次保留可用在建工地。新坑位在满足日常采运和主要通路之后，按已铺道路、平地及沼泽的取货路径代价比较。已保存且可用的矿位继续复用，出现永久冲突再重算。矿箱丢失时按仍然有效的坐标补建。

- 集成工作区和专用发布 worktree 的全量测试均通过。场景覆盖旧坐标设置自动清除、按道路代价选择新矿位、序列化后继续使用已保存的矿位，以及被实物永久堵住时重选。
- W49N41 的历史快照 `84739761–84739762` 复算接管了现有可达 Container `(31,34)`。
- 无坐标设置的既有矿箱私服测试第 2 tick 建成采矿罩，第 126 tick 矿工到达 `(31,34)`。第 283 tick 满箱停采，第 284 tick 实际将本轮产出的 250 O 送入 Storage，第 295 tick 恢复采矿。
- 新矿私服测试自动选中 `(34,36)` 并在首 tick 开工。第 221 tick 矿箱成形，测试移除该箱后第 226 tick 在原位重开工地。
- W48N41 护卫原生回归也通过。专用候选 SHA-256 为 `04aa07dcd3d2332fb2aa64e91ccb505fcadc98894e0ea424919ad61fbeece156`，本轮验收范围为本地和私服。

私服日志在发布 worktree 的 `build/colony/mineral-layout-auto.log`、`build/colony/mineral-station-auto.log` 和 `build/colony/remote-guard-auto.log`。

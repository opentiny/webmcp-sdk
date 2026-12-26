# 设计

`test/helpers/batch-medium-scenarios.ts` 导出业务页面、同源本地 HTTP API 和计划/预期值。每次导航生成独立 run id，服务端记录本次草稿写入次数、完整业务字段、正式提交请求与目标订单。页面维护实际 change/click 业务事件计数和 stale 依赖事件计数；这些是独立正确性 oracle，不作为工具定位/业务执行条件。执行器仅按最新 `browserState` 中的名字/编号与可见完成标志选择真实 `page-agent-tool` 操作，不直接改 DOM。

- VPC：初始 East 的 Zone 2 与 Subnet B 选项和目标 West 同名但 value 不同；真实网络请求 2.35 秒后才换成 West options，切换 Zone 再发 0.35 秒请求。显式 `ready` 前置依赖；单步短预算到期后使用快照轮询可见 ready 标志。草稿保存独立写入，并展示服务端回执。
- 采购：每轮初始 40 条相似订单；筛选后台请求 350ms 后重建匹配行；只有加载完成后重新获取编号、点击目标行编辑器（此前无该 DOM）；动态表单打开后重新定位并填写。保存请求包含原始行 ID 并独立执行。
- 运行器在真实 Chromium 中注册 SDK 工具，截获注册的 execute 与已有 batch-fast E2E 相同；四组使用各自 runtime、相同 Chromium / 夹具 / 输入 / 业务成功标准。基线使用 `BATCH_MEDIUM_BASE_RUNTIME` 指定由明确 dev commit 构建的 IIFE（也可使用已提交的该 commit WXT vendor runtime）；候选使用本地最新 `dist/runtime.js`，允许 `BATCH_MEDIUM_CANDIDATE_RUNTIME` 指定独立构建产物。报告同时记录两个 SHA-256；不拿候选 simulated 冒充旧 head。
- 计时使用 Node monotonic clock，包含真实 page.evaluate 往返、快照、后续状态读取和业务读回；按轮次循环移位 A/B/C/D 顺序。失败尝试保留错误和已执行动作；P50/P95 采用 nearest-rank 全样本统计，成功样本另报供参考，不宣称等同 Agent 端到端、模型回合数或复杂真实生产站点覆盖。

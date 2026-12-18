# Tasks：动作结果报告提示文案与无变化时的写请求

## 任务列表

- [x] Task 1: 动作窗口内采集提示文案，结果增加 `announcements`
  - 产物：`packages/next-sdk/page-tools/utils/announcements.ts`、`packages/next-sdk/page-tools/utils/network.ts`、`packages/next-sdk/page-tools/handlers/scroll.ts`
  - [x] 测试：`packages/next-sdk/test/page-tools/action-feedback.test.ts`（验收 1–4）
- [x] Task 2: 记录动作窗口内的写请求，快照无变化时结果增加 `actionNote`
  - 产物：`packages/next-sdk/page-tools/utils/network.ts`
  - [x] 测试：`packages/next-sdk/test/page-tools/action-feedback.test.ts`（验收 5–6）
- [x] Task 3: 更新工具说明、用户文档、Skill、Spec 索引，并核对 `REQ-20261126-action-request-settle` 中 `settle()` / `withSettleNote()` 的描述
  - 产物：`packages/next-sdk/page-tools/page-agent-prompt.md`、`docs/webmcp-sdk/page-agent-tool.md`、`packages/next-sdk/skills/page-agent/SKILL.md`、`packages/next-sdk/specs/README.md`、`packages/next-sdk/specs/REQ-20261126-action-request-settle/design.md`
- [x] Task 4: live region 按 `aria-atomic` 取文本；`actionNote` 列出写请求的结果并说明页面可能延迟显示
  - 产物：`packages/next-sdk/page-tools/utils/announcements.ts`、`packages/next-sdk/page-tools/utils/network.ts`
  - [x] 测试：`packages/next-sdk/test/page-tools/action-feedback.test.ts`（验收 2、5 中新增的用例）
- [x] Task 5: 提示文本排除隐藏后代；`fetch` 封装同步抛错的请求不计入写请求
  - 产物：`packages/next-sdk/page-tools/utils/announcements.ts`、`packages/next-sdk/page-tools/utils/network.ts`、`docs/webmcp-sdk/page-agent-tool.md`
  - [x] 测试：`packages/next-sdk/test/page-tools/action-feedback.test.ts`（验收 2、4、6 中新增的用例）
- [x] Task 6: 文本节点被改为空时保留之前记下的提示；未调用 `open` 的 XHR `send` 不登记；`announcementsMore` 给出未列出的提示条数；`actionNote` 说明未列出的项数；提示按码点截断；工具说明补齐 `waitResult`、`actionNote`、`announcementsMore`，并注明操作后需要再检查页面的例外
  - 产物：`packages/next-sdk/page-tools/utils/announcements.ts`、`packages/next-sdk/page-tools/utils/network.ts`、`packages/next-sdk/page-tools/page-agent-prompt.md`、`docs/webmcp-sdk/page-agent-tool.md`、`packages/next-sdk/skills/page-agent/SKILL.md`、`packages/next-sdk/specs/REQ-20261126-action-request-settle/design.md`
  - [x] 测试：`packages/next-sdk/test/page-tools/action-feedback.test.ts`（验收 2、4、5、6 中新增的用例）
- [x] Task 7: 按完整文本去重后再截断；内层提示只在外层文本包含它时去掉；插入时隐藏的候选在属性变化后记下显示状态；候选当前包含敏感控件时不保留之前的文本；写明第一次动作前调用 `open` 的 XHR 不计入写请求
  - 产物：`packages/next-sdk/page-tools/utils/announcements.ts`、`docs/webmcp-sdk/page-agent-tool.md`
  - [x] 测试：`packages/next-sdk/test/page-tools/action-feedback.test.ts`（验收 2、4 中新增的用例）

- [x] Task 8: 候选只保存最近一次可见时的文本；非 atomic 区域的直接文本节点单独作为候选，忽略注释节点；可见变化让已登记的祖先候选重新采样；属性变化重新采样有祖先或后代关系的候选；只因移除子节点造成的文字变化不更新记录；同一任务内插入又移除的节点不报告；删除 Task 7 中「当前包含敏感控件时不保留之前文本」的规则，敏感字段只在读取时判断；`displayUrl` 对无法解析的地址返回 `[无效地址]`
  - 产物：`packages/next-sdk/page-tools/utils/announcements.ts`、`packages/next-sdk/page-tools/utils/url.ts`、`docs/webmcp-sdk/page-agent-tool.md`、`packages/next-sdk/specs/REQ-20261126-action-request-settle/`、`packages/next-sdk/specs/REQ-20261210-same-origin-iframe/design.md`
  - [x] 测试：`packages/next-sdk/test/page-tools/action-feedback.test.ts`（验收 2、4、5 中新增的用例）
- [x] Task 9: live region 按 live region 根的有效 `aria-live` 判断，根为 `off` 时不采集；新插入的 `role="status"` / `"alert"` 显式设为 `aria-live="off"` 时不登记
  - 产物：`packages/next-sdk/page-tools/utils/announcements.ts`、`docs/webmcp-sdk/page-agent-tool.md`
  - [x] 测试：`packages/next-sdk/test/page-tools/action-feedback.test.ts`（验收 4 中新增的用例）

## 依赖顺序

1 → 2 → 3 → 4 → 5 → 6 → 7 → 8 → 9

## 验收命令

```bash
pnpm -F @opentiny/next-sdk test
```

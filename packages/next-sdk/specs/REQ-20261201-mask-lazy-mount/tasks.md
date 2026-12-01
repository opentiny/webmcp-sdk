# Tasks：SimulatorMask 首次 show 时懒挂载

## 任务列表

- [x] Task 1：`SimulatorMask` 懒挂载
  - 输入：`packages/next-sdk/page-tools/page-agent-mask/SimulatorMask.ts`
  - 产物：构造函数去除 DOM 插入与 Motion 创建；新增 `#mount()` 与只读 `mounted`；`show()` 首次调用触发挂载
  - [x] 测试：`packages/next-sdk/test/page-tools/simulator-mask-lazy-mount.test.ts`（构造不触碰 DOM、首次 show 挂载、多次 show/hide 幂等、未挂载 dispose 安全）
- [x] Task 2：`acquireSimulatorMask()` 兼容未挂载实例
  - 输入：`packages/next-sdk/page-tools/page-agent-tool.ts`
  - 产物：复用条件改为 `existing && (!existing.mounted || existing.wrapper.isConnected)`
  - [x] 测试：`packages/next-sdk/test/page-tools/page-agent-tool-mask-reuse.test.ts`（注册不插入 DOM；未 show 时重复注册复用同一实例；已挂载被摘除后重建；既有共用/淡出用例保持通过）
- [x] Task 3：文档一致性回写
  - `specs/REQ-20260722-mask-handle/{requirements,design}.md`：复用判定描述
  - `docs/webmcp-sdk/page-agent-tool.md`：遮罩与光标一节补充懒挂载说明
  - `packages/next-sdk/skills/page-agent/SKILL.md`：`registerPageAgentTool` 条目补充懒挂载
  - 核对 `specs/REQ-20260903-mask-cursor-lifecycle/`：其「光标初始隐藏 / 帧回调构造时不启动」等描述在懒挂载后仍与实现一致，无需改动
- [x] Task 4：回归验证
  - 命令：`pnpm -F @opentiny/next-sdk test`

## 依赖顺序

1 → 2 → 3 → 4

## 验收命令

```bash
pnpm -F @opentiny/next-sdk test
```
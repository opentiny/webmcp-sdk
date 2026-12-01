# Spec：SimulatorMask 首次 show 时懒挂载

## 元信息

- 状态：已交付
- 主责包：`packages/next-sdk`
- 关联 Issue：无（用户口头需求）
- 前序 Spec：[`REQ-20260722-mask-handle`](../REQ-20260722-mask-handle/)（共用遮罩与复用判定）、[`REQ-20260903-mask-cursor-lifecycle`](../REQ-20260903-mask-cursor-lifecycle/)（光标/帧回调生命周期）

## 背景

`SimulatorMask` 的构造函数当前立即执行全部挂载副作用：

1. `document.head.appendChild(style)` 注入遮罩/光标样式；
2. `document.body.appendChild(wrapper)` 插入全屏 wrapper（初始 `display: none`）；
3. `new Motion(...)` 创建呼吸灯 WebGL 画布并 `autoResize(wrapper)`。

因此只要页面调用一次 `registerPageAgentTool()`（哪怕从未调用 `showMask()`、也从未执行任何工具动作），页面 DOM 中就多出一个固定定位的全屏节点和一段样式，且提前付出一次 WebGL 初始化成本（无 WebGL2 环境还会打印告警）。部分宿主页面在注册后长期不展示遮罩，这些副作用应当推迟到真正需要展示时。

## 领域术语表

- **挂载（mount）**：把遮罩样式注入 `document.head`、把 wrapper 插入 `document.body`，并创建 Motion 呼吸灯。
- **懒挂载（lazy mount）**：构造时只在内存中组装 DOM，第一次 `show()` 才执行挂载；之后复用，不重复插入。

## 目标用户 / 场景

- 页面集成方只注册工具、由用户按需触发 Agent：注册本身不改动页面 DOM、不初始化 WebGL。
- 宿主重复调用 `registerPageAgentTool()`（含页面多份 SDK 副本）：仍共用同一个遮罩实例，不因懒挂载而重复新建。

## 参考资料 / 上下文

- `packages/next-sdk/page-tools/page-agent-mask/SimulatorMask.ts`
- `packages/next-sdk/page-tools/page-agent-tool.ts`（`acquireSimulatorMask()`）
- `packages/next-sdk/test/page-tools/page-agent-tool-mask-reuse.test.ts`
- `packages/next-sdk/test/page-tools/simulator-mask-cursor.test.ts`、`simulator-mask-frame-loop.test.ts`

## 范围

### In Scope

- `SimulatorMask` 构造函数不再注入样式、不插入 wrapper、不创建 Motion。
- 第一次 `show()` 时一次性完成挂载（样式 → wrapper → Motion），后续 `show()` / `hide()` 不重复挂载。
- 新增公开只读属性 `mounted` 表示是否已挂载、`disposed` 表示是否已释放。
- `acquireSimulatorMask()` 复用判定兼容「已存在但尚未挂载」的实例（不再仅看 `wrapper.isConnected`），且排除已 dispose 的实例；对无 `mounted` 属性的旧版本 SDK 副本实例（`undefined`）不误判为未挂载，仍按 `wrapper.isConnected` 判定（PR #588 检视意见）。
- 对应单元测试、既有 Spec / 用户文档 / Skill 的一致性回写。

### Out of Scope

- `hide()` 后把遮罩移出文档（隐藏仍只是移除 `visible`，保持淡出动画与复用行为）。
- 修改呼吸灯视觉、光标显隐策略（`cursorMode`）、工具协议。
- 修改 `@page-agent/page-controller` 外部包。

## 用户故事与验收标准

1. 作为页面集成方，我调用 `registerPageAgentTool()` 后页面 DOM 不被改动。
   - 验收：`new SimulatorMask()` / `registerPageAgentTool()` 之后，`document.body` 中无 `.webmcp-page-agent-wrapper`，`document.head` 中无遮罩样式标签，`mounted === false`，且未创建 Motion。
2. 作为最终用户，第一次展示遮罩时呼吸灯与光标正常出现。
   - 验收：首次 `show()` 后 wrapper 已插入 `document.body`、样式已注入、`visible` 类生效、`mounted === true`；`show({ showCursor: true })` 光标可见并可逐帧移动。
3. 作为宿主，反复 show/hide 不会重复插入节点或重复初始化 WebGL。
   - 验收：多次 `show()` / `hide()` 后页面上仍只有一个 wrapper 与一份遮罩样式；`hide()` 后节点保留（仅去掉 `visible`），再次 `show()` 立即可见。
4. 作为宿主，重复注册仍共用同一遮罩，先前句柄能控制当前遮罩（保持 REQ-20260722 验收 3）。
   - 验收：连续注册两次后 `window.__pageAgentSimulatorMask` 为同一实例；尚未 `show()` 时重复注册不新建实例；已挂载实例的 wrapper 被移出文档后再次注册，释放旧实例并新建。
   - 验收（PR #588 检视意见）：全局实例来自无 `mounted` 属性的旧版本副本且 wrapper 已脱离文档时，再次注册不复用该实例，释放后新建，新实例 `showMask()` 能正常显示。
5. 作为宿主，`dispose()` 无论是否挂载过都能安全释放；已释放实例不会被后续注册复用。
   - 验收：未挂载即 `dispose()` 不抛错、不残留节点与 `window` 监听；已挂载则移除 wrapper 与本实例样式。
   - 验收（PR #588 检视意见）：对未挂载实例 `dispose()` 后再次 `registerPageAgentTool()`，得到新实例且其 `showMask()` 能正常显示。

## 非功能要求

- 公开 API 仅新增只读属性 `mounted` / `disposed`，不删除既有成员；`wrapper` 仍在构造后可访问（未连接文档）。
- 首次 `show()` 的挂载在同步流程内完成，不引入额外异步等待。

## 完成定义

- [x] `design.md` / `tasks.md` 已齐
- [x] 对应自动化测试已在 `tasks.md` 列出并实现（含中文「复现：」）
- [x] 既有 Spec（REQ-20260722 / REQ-20260903）、`docs/webmcp-sdk/page-agent-tool.md`、`skills/page-agent/SKILL.md` 与实现一致
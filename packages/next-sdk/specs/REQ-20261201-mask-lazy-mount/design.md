# Design：SimulatorMask 首次 show 时懒挂载

## 方案概述

把构造函数中的「挂载副作用」抽成私有 `#mount()`，构造时只在内存中组装 wrapper / cursor / 事件监听；第一次 `show()` 在 `#disposed` 检查之后、任何显隐逻辑之前调用 `#mount()`。`#mount()` 幂等：注入样式 → 插入 wrapper → 创建 Motion 并 `autoResize`。

`acquireSimulatorMask()` 的复用判定由「wrapper 仍连接文档」放宽为「未释放 且（未挂载 或 wrapper 仍连接文档）」，使尚未 show 的共用实例在重复注册时被复用而不是被 dispose 重建；已 dispose 的实例一律释放重建（PR #588 检视意见）。

## 涉及模块 / 文件

| 路径 | 职责 |
| --- | --- |
| `page-tools/page-agent-mask/SimulatorMask.ts` | 构造去副作用；`#mount()`；公开 `mounted` |
| `page-tools/page-agent-tool.ts` | `acquireSimulatorMask()` 复用判定兼容未挂载实例 |
| `test/page-tools/simulator-mask-lazy-mount.test.ts` | 懒挂载、幂等、dispose 验收（新增） |
| `test/page-tools/page-agent-tool-mask-reuse.test.ts` | 注册不插入 DOM、未 show 时重复注册复用（更新） |
| `docs/webmcp-sdk/page-agent-tool.md` / `skills/page-agent/SKILL.md` | 行为说明 |
| `specs/REQ-20260722-mask-handle/` / `specs/REQ-20260903-mask-cursor-lifecycle/` | 复用判定与构造期行为描述回写 |

## 核心数据结构 / 类型定义

```typescript
export class SimulatorMask extends EventTarget {
  shown: boolean
  wrapper: HTMLDivElement          // 构造后即存在；首次 show() 前不连接文档
  motion: Motion | null            // 首次 show() 前恒为 null
  get mounted(): boolean           // 新增：是否已把样式与 wrapper 插入文档
  get disposed(): boolean          // 新增：是否已 dispose()（供复用判定读取，#disposed 为私有）
  show(options?: { showCursor?: boolean }): void  // 首次调用触发挂载
}
```

## 依赖变更

- 无新增依赖；`ai-motion` 的 `new Motion(...)` 调用点由构造函数移入 `#mount()`。

## API / 行为变更

| 符号或行为 | 变更类型 | 说明 |
|---|---|---|
| `SimulatorMask` 构造函数 | 修改 | 不再注入样式 / 插入 wrapper / 创建 Motion；仅组装内存 DOM 与监听 |
| `SimulatorMask.mounted` | 新增 | 只读 getter，首次 `show()` 后为 `true` |
| `SimulatorMask.disposed` | 新增 | 只读 getter，`dispose()` 后为 `true`；复用判定据此排除已释放实例 |
| `SimulatorMask.show()` | 修改 | 首次调用先 `#mount()`（同步），其余显隐逻辑不变 |
| `SimulatorMask.hide()` / `dispose()` | 不变 | `hide()` 仅去 `visible`，节点保留；`dispose()` 对未挂载实例同样安全（`remove()` 为 no-op） |
| `acquireSimulatorMask()` | 修改 | 复用条件：`existing && !existing.disposed && (existing.mounted === false \|\| existing.wrapper?.isConnected)` |

## 数据流 / 时序

```mermaid
sequenceDiagram
  participant Host
  participant Reg as registerPageAgentTool
  participant Mask as SimulatorMask
  participant DOM as document

  Host->>Reg: registerPageAgentTool()
  Reg->>Mask: new SimulatorMask()
  Note over Mask: 内存组装 wrapper/cursor，不触碰 DOM
  Host->>Reg: handle.showMask()
  Reg->>Mask: show({ showCursor })
  Mask->>Mask: #mount()（仅首次）
  Mask->>DOM: head.append(style) / body.append(wrapper)
  Mask->>Mask: new Motion(...) + autoResize(wrapper)
  Note over Mask: 加 visible、强制重排后 start/fadeIn
  Host->>Reg: handle.hideMask()
  Mask->>Mask: fadeOut + 800ms 后去 visible（节点保留）
```

## 实现细节

- `#mount()`：
  1. `if (this.#mounted || this.#disposed) return`
  2. `document.head.appendChild(this.#style)`、`document.body.appendChild(this.wrapper)`
  3. try/catch 内 `new Motion({ mode: isPageDark() ? 'dark' : 'light', ... })` → `wrapper.appendChild(motion.element)` → `motion.autoResize(this.wrapper)`；失败仅 `console.warn`，与既有行为一致
  4. `this.#mounted = true`（无论 Motion 是否创建成功，节点已挂载）
- `isPageDark()` 推迟到首次 show 时求值，能反映彼时页面主题（构造期求值的旧行为在页面尚未渲染完成时可能误判）。
- Motion 挂在 wrapper 内部，`autoResize(wrapper)` 观察的是 wrapper 自身尺寸；`show()` 在挂载后仍保留 `void this.wrapper.offsetHeight` 强制重排再 `start()/fadeIn()`，与原实现相同。
- `borderElement()` / `setCursorPosition()` 等只操作内存中的 wrapper 子树，无需强制挂载：调用链上 `showMaskFor()` 先于 `borderTargetElement()` 执行。
- `dispose()` 不需要区分是否挂载：`wrapper.remove()` / `#style.remove()` 对未连接节点是 no-op，`motion?.dispose()` 对 `null` 安全。

## 风险与兼容

- **可观察差异（有意）**：注册后、首次 show 前，页面上不存在 `#page-agent-runtime_simulator-mask` 节点与遮罩样式；依赖「注册即存在该节点」的宿主代码需改为在 show 后查询。
- 重复注册复用未挂载实例：旧句柄与新句柄操作同一实例，行为与已挂载复用一致；已 `dispose()` 的实例（含未挂载即 dispose）通过 `disposed` getter 排除，释放重建，避免复用到 `show()` 永久失效的实例（PR #588 检视意见 2）。
- 旧版本 SDK 副本写入 `window.__pageAgentSimulatorMask` 的实例没有 `mounted` / `disposed`（均为 `undefined`）：`mounted` 用严格 `=== false` 判定，`undefined` 不命中懒挂载分支，回落到 `wrapper.isConnected`——旧实例 wrapper 脱离文档时被释放重建而不是被误复用（旧版 `show()` 不会重新插入 wrapper，复用即无法恢复显示，PR #588 检视意见 1）；`!existing.disposed` 对 `undefined` 为 `true`，不影响旧实例按连接状态复用。

## 备选方案

- 仅延迟 Motion、仍在构造时插入 wrapper：DOM 污染仍在，不满足需求。
- 用 `wrapper.isConnected` 作为幂等标记而不新增 `mounted`：外部移除 wrapper 后 `show()` 会重复注入样式并重建 Motion，且无法表达「已挂载但被外部摘除」的状态；故用独立标记，外部摘除后的重建仍由 `acquireSimulatorMask()` 负责。
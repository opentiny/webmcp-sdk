---
outline: [2, 3]
---

# 快速开始

**MCP** 是一种开放标准网络协议 ，它标准化AI模型与智能体之间的双向通信，提供工具调用能力。**WebMCP** 就是在浏览器上运行的Mcp, 并提供工具调用，在与AI模型对话时，智能体就能感知到浏览器信息并操作浏览器。

**OpenTiny WebMCP-SDKs** 是一套面向未来的网页应用的智能化极简开发工具包。它的**核心使命是让每一个 Web 页面都能以极低的成本，快速进化为 AI Agent 的原生运行环境**。
目前， W3C 组织已经定义标准**WebMCP API**，将在 Chrome 150 上推出， **WebMCP-SDKs** 遵守浏览器最佳实践，整个方案都围绕着标准**WebMCP API**展开。

**WebMCP-SDKs** 提供了以下不可替代的核心价值：

- **提供 WebMCP Polyfill**：`WebMCP API`的Pollfill 方案，让所有现代浏览器无需等待厂商升级，具备`WebMCP API` 的工具注册与调用能力。
- **化普通页面为原生 MCP Server**：打破传统后端 MCP Server 的局限，让前端开发者能使用最熟悉的 Web 原生 API，将复杂的页面状态、业务逻辑和底层 DOM 操作，直接且安全地暴露给 AI 大模型。
- **对话组件与多模态的无缝集成**：提供灵活的适配器，能够将任意 UI 对话组件（如 TinyRobot）快速与底层的 WebMCP 能力桥接，让应用快速拥有强大的专属 AI 助手。

## 应用页面智能化

使用 OpenTiny WebMCP-SDKs 可以把你的前端应用变成智能应用。我们**强烈推荐**使用基于浏览器原生标准 `document.modelContext` 的方式接入页面工具，它更符合 Web 标准并且代码更加简洁。

### 安装 WebMCP-SDKs依赖

```shell
npm i @opentiny/next-sdk
```

::: tip
由于历史原因， `WebMCP-SDKs`的名字最初叫 `next-sdk`， 在本系列文章中，凡是用 `next-sdk`的地方，均是`WebMCP-SDKs`的意思。
:::

### 安装 WebMCP Polyfill

在 Web 应用的主入口调用 `initializeBuiltinWebMCP`，这会注入 `document.modelContext` 的 JS Polyfill。当前 Chrome Origin Trial 原生实现可能在 `getTools()` 时崩溃，因此 **默认强制 polyfill**（`forcePolyfill: true`）。请在任何 `getTools` / `registerTool` 之前调用。

> **提示：** 本文档的代码示例均以 **Vue** 技术栈为例。如果你使用的是 Angular 或 React 等其他前端框架，核心逻辑是完全相同的，只需参考对应框架的最佳实践，在应用全局入口和组件生命周期中执行相应的代码即可。

对于 Vue 项目，我们推荐直接在 `main.ts` 中进行全局初始化：

```typescript
import { createApp } from 'vue'
import App from './App.vue'
import { initializeBuiltinWebMCP } from '@opentiny/next-sdk'

// 激活浏览器内置 WebMCP 服务 (抹平浏览器兼容性)
initializeBuiltinWebMCP()

createApp(App).mount('#app')
```

### 按需注册页面工具

在 Web 应用的具体业务页面（比如：`views/page1.vue`）中直接通过 `document.modelContext` 注册工具。当页面组件挂载时注册，卸载时通过 `AbortSignal` 取消注册，即可实现工具随路由按需加载。完整的 `WebMCP API`的语法，参见下一节 [WebMCP API 文档](./webmcp-article.md)。

```typescript
import { onMounted, onUnmounted } from 'vue'

const modelContext = (document as any).modelContext
const abortController = new AbortController()

onMounted(() => {
  if (!modelContext) return

  // 注册当前页面专属能力
  modelContext.registerTool(
    {
      name: 'demo_tool',
      title: '演示工具',
      description: '一个简单工具',
      inputSchema: {
        type: 'object',
        properties: { foo: { type: 'string' } },
        required: ['foo']
      },
      execute: async ({ foo }: { foo: string }) => {
        console.log('收到参数:', foo)
        return { content: [{ type: 'text', text: `收到: ${foo}` }] }
      }
    },
    { signal: abortController.signal } // 绑定取消信号
  )
})

onUnmounted(() => {
  // 页面离开时，自动取消注册工具，避免大模型产生工具干扰（幻觉）
  abortController.abort()
})
```

完成以上步骤，你的前端应用就变成了一个智能应用，之后就可以使用我们的浏览器扩展或者WebMCP CLI来操控页面了。

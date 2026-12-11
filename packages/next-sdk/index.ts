// 从相关包中，导出一些常用变量，方便用户导入
import Ajv from 'ajv'
export { Ajv }
export { z } from 'zod'
export { AuthClientProvider } from '@opentiny/next'
export { ResourceTemplate } from '@modelcontextprotocol/sdk/server/mcp.js'
export { UriTemplate } from '@modelcontextprotocol/sdk/shared/uriTemplate.js'
export { completable } from '@modelcontextprotocol/sdk/server/completable.js'
export { getDisplayName } from '@modelcontextprotocol/sdk/shared/metadataUtils.js'
export { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
export type * from 'zod'
export type * from '@opentiny/next'
export type * from '@modelcontextprotocol/sdk/types.js'
export type * from '@modelcontextprotocol/sdk/shared/protocol.js'
export type * from '@modelcontextprotocol/sdk/shared/transport.js'
export type * from '@modelcontextprotocol/sdk/client/sse.js'
export type * from '@modelcontextprotocol/sdk/client/streamableHttp.js'
export type * from '@modelcontextprotocol/sdk/server/mcp.js'

// 2大核心模块
export * from './WebMcpServer'
export * from './WebMcpClient'

// 快速创建一个悬浮图标和菜单，是扫码和聊天框的入口
export * from './remoter/createRemoter'

// 一个通用的ai-sdk的agent封装
export { AgentModelProvider } from './agent/AgentModelProvider'

// 快速 从官方 mcp 或 WebMcpClient 这2种client中， 抽取成 ai-sdk 所需要的 tool的对象
export { getAISDKTools } from './agent/utils/getAISDKTools'

// document.modelContext → MCP tools/list+call，以及 Chat 套件 mcp 适配器
export {
  createWebMcpToolAdapter,
  normalizeWebMcpInputSchema,
  readWebMcpToolText
} from './agent/webmcp-tool-adapter'
export type {
  CreateWebMcpToolAdapterOptions,
  WebMcpChatAdapterBridge,
  WebMcpChatMcpAdapter,
  WebMcpChatServerState,
  WebMcpChatToolDefinition,
  WebMcpChatToolState,
  WebMcpListedTool,
  WebMcpModelContext,
  WebMcpStateBox,
  WebMcpToolAdapter,
  WebMcpToolDescriptor
} from './agent/webmcp-tool-adapter'

// 方便的二维码类
export { QrCode, type QrCodeOption } from './remoter/QrCode'
export type * from './agent/type'

// Web 端 Skill 公共能力：解析 skill 文档、生成 systemPrompt、内置 list_skills / get_skill_content 工具
export {
  getSkillOverviews,
  formatSkillsForSystemPrompt,
  getSkillMdContent,
  getMainSkillPaths,
  getMainSkillPathByName,
  parseSkillFrontMatter,
  createSkillTools,
  type SkillMeta,
  type SkillToolsSet
} from './skills/index'

export * from '@mcp-b/webmcp-polyfill'

export { initializeBuiltinWebMCP } from './page-tools/initialize-builtin-WebMCP'
export { waitForRouteTools } from './page-tools/wait-for-route-tools'
export type { RouteToolsMap, WaitForRouteToolsOptions } from './page-tools/wait-for-route-tools'
export { registerPageAgentTool } from './page-tools/page-agent-tool'
export type {
  PageAgentToolHandle,
  RegisteredPageAgentToolHandle,
  ShowMaskOptions
} from './page-tools/page-agent-tool'
export {
  PAGE_AGENT_TOOL_CALL_EVENT,
  PAGE_AGENT_TOOL_RESULT_EVENT,
  PAGE_AGENT_CHAT_END_EVENT,
  PAGE_AGENT_USER_DO_ACTION_EVENT
} from './page-tools/page-agent-tool-event'
export type {
  PageAgentToolCallEventDetail,
  PageAgentToolResultEventDetail,
  PageAgentUserDoActionEventDetail
} from './page-tools/page-agent-tool-event'
export type { PageAgentToolOptions } from './page-tools/tool-config'
export {
  PAGE_AGENT_TOOL_GUIDE,
  PAGE_AGENT_AGENT_RULES,
  resolvePageAgentToolDescription
} from './page-tools/tool-description'
export type {
  PageAgentPromptMode,
  PageAgentToolDescription,
  PageAgentToolDescriptionContext,
  PageAgentToolDescriptionOptions
} from './page-tools/tool-description'

// registerPageAgentTool 完整运行期配置（顶层选项 enableHighlight + 统一无障碍配置 a11yConfig）
// 的唯一一套读写 API：注册时初始化一次，之后可随时读取/修改
export {
  DEFAULT_PAGE_AGENT_TOOL_CONFIG,
  getPageAgentToolConfig,
  setPageAgentToolConfig
} from './page-tools/tool-config'
export type { PageAgentToolConfig, PageAgentToolConfigPatch, PageAgentCursorMode } from './page-tools/tool-config'

// 站点预设：云控制台（consoleCloud）等 PageAgentToolOptions，可直接传给 registerPageAgentTool
export { consoleCloudPageAgentToolOptions, isConsoleCloudHost } from './page-tools/configs/console-cloud'

// 统一无障碍配置（A11yConfig）：角色/状态规则、白/黑名单、自定义属性、弹窗选择器，
// 以及供用户直接调用的底层解析函数（运行期读写请使用上面的 getPageAgentToolConfig/setPageAgentToolConfig）
export {
  DEFAULT_A11Y_CONFIG,
  defineA11yConfig,
  resolveA11yInfo,
  resolveA11yRole,
  resolveA11yStates,
  mergeA11yConfig,
  mergeA11yConfigs,
  ensureResolvedA11yConfig,
  isResolvedA11yConfig,
  extractSelectors
} from './page-tools/a11y/config'
export type {
  A11yConfig,
  ResolvedA11yConfig,
  A11yRoleRule,
  A11yMatcher,
  A11yStateName,
  A11yInfo
} from './page-tools/a11y/config'

// 无障碍树构建与搜索：供高级用户直接生成/搜索自定义根节点下的无障碍树
export { buildA11yTree } from './page-tools/a11y/build'
export { searchA11yTree } from './page-tools/a11y/search'
export { ElementRefAllocator } from './page-tools/a11y/ref-allocator'
export { REF_NOT_PRESENTED_ERROR_CODE, SESSION_RESET_ERROR_CODE } from './page-tools/context'
export type { BrowserStateSnapshot, PageAgentToolErrorCode } from './page-tools/context'
export type {
  A11yTreeOptions,
  A11yTreeResult,
  SearchA11yTreeOptions,
  SearchA11yTreeResult,
  VNode,
  RefMap
} from './page-tools/a11y/types'
export type { RefAllocator } from './page-tools/a11y/ref-allocator'
export type { SnapshotKind } from './page-tools/page-state-cache'

/**
 * WXT 桥接协议常量（Native Messaging）
 *
 * 与浏览器扩展手工对齐，契约见 specs/REQ-20261214-wxt-native-messaging 与 specs/REQ-20270101-agent-workbench-protocol。
 */

import type { HostShell } from './host-shells.js'

/** 协议版本号：主版本号不同时 host 回 hello_error */
export const PROTOCOL_VERSION = '2.0.0'

/** Native Messaging host 名称，清单文件名为 `${NATIVE_HOST_NAME}.json` */
export const NATIVE_HOST_NAME = 'com.opentiny.robot_wxt'

/** host → 扩展单帧上限（浏览器限制 1 MiB，留出余量），按 UTF-8 字节数计 */
export const HOST_TO_EXTENSION_FRAME_LIMIT = 1_000_000

/** 扩展 → host、客户端 → host 单帧上限 */
export const INBOUND_FRAME_LIMIT = 64 * 1024 * 1024

/** JSON-RPC 业务错误码定义 */
export const BRIDGE_ERROR_CODE = {
  /** 等待响应超时：客户端自己的超时，或 host 的路由保留时间到期 */
  REQUEST_TIMEOUT: -32000,
  /** 命令执行超时 */
  EXECUTION_TIMEOUT: -32001,
  /** 命令或系统操作执行失败 */
  EXECUTION_FAILED: -32002,
  /** 本机终端并发会话数已达上限 */
  TERMINAL_SESSION_LIMIT: -32003,
  /** 无效请求：客户端发出的反向调用或不被允许的消息 */
  INVALID_REQUEST: -32600,
  /** 不支持的方法 */
  METHOD_NOT_FOUND: -32601,
  /** 无效参数（如 command 为空） */
  INVALID_PARAMS: -32602,
  /** 侧边栏尚未就绪或已关闭（扩展产生） */
  SIDEPANEL_NOT_READY: -32050,
  /** 单帧超过传输上限 */
  REQUEST_TOO_LARGE: -32060,
  /** 等待响应时与 host 的连接断开，操作是否已执行未知 */
  CONNECTION_LOST: -32061,
  /** 有活跃终端、运行中的 bash 或等待扩展响应的页面请求，拒绝 host/restart */
  HOST_BUSY: -32062,
  /** 没有可用的 host */
  BROWSER_NOT_CONNECTED: -32063,
  /** 有多个 host 且未指定目标 */
  BROWSER_AMBIGUOUS: -32064,
  /** 指定的目标或已固定的实例不存在 */
  BROWSER_NOT_FOUND: -32065,
  /** 找到了 host，但当前进程无权连接其 socket（通常是 Agent 沙箱拦截了 Unix socket） */
  HOST_ACCESS_DENIED: -32066,
  /** 显式指定了会话，但扩展未声明会话能力 */
  SESSION_UNSUPPORTED: -32067
} as const

export type BridgeErrorCode = (typeof BRIDGE_ERROR_CODE)[keyof typeof BRIDGE_ERROR_CODE]

/** 工作台扩展能力位常量 */
export const BRIDGE_FEATURES = {
  TERMINAL_PERSIST: 'terminal.persist',
  TERMINAL_LAUNCH_ARGS: 'terminal.launch_args',
  GIT_WORKTREE: 'git.worktree',
  AGENT_DETECT: 'agent.detect'
} as const

export type BridgeFeature = (typeof BRIDGE_FEATURES)[keyof typeof BRIDGE_FEATURES]

/** 核心 JSON-RPC 方法名常量 */
export const BRIDGE_METHODS = {
  TOOL_CALL: 'tool/call',
  SUB_AGENT_RUN: 'sub_agent/run',
  BROWSER_TABS: 'browser/tabs',
  BROWSER_STATE: 'browser/state',
  SKILLS_LIST: 'skills/list',
  SKILLS_GET: 'skills/get',
  SKILLS_READ_RESOURCE: 'skills/read_resource',
  SYSTEM_BASH: 'system/bash',
  SYSTEM_PICK_DIRECTORY: 'system/pick_directory',
  TERMINAL_OPEN: 'terminal/open',
  TERMINAL_INPUT: 'terminal/input',
  TERMINAL_RESIZE: 'terminal/resize',
  TERMINAL_CLOSE: 'terminal/close',
  TERMINAL_LIST: 'terminal/list',
  TERMINAL_ATTACH: 'terminal/attach',
  TERMINAL_DETACH: 'terminal/detach',
  TERMINAL_UPDATE_META: 'terminal/update_meta',
  AGENT_DETECT: 'agent/detect',
  GIT_REPO_INFO: 'git/repo_info',
  GIT_WORKTREE_LIST: 'git/worktree_list',
  GIT_WORKTREE_CREATE: 'git/worktree_create',
  GIT_WORKTREE_REMOVE: 'git/worktree_remove',
  GIT_STATUS_SUMMARY: 'git/status_summary'
} as const

export const TERMINAL_EVENTS = {
  OUTPUT: 'notification/terminal_output',
  EXIT: 'notification/terminal_exit',
  ACTIVITY: 'notification/terminal_activity'
} as const

export const BASH_EVENTS = {
  OUTPUT: 'notification/bash_output'
} as const

export const SUB_AGENT_PROGRESS_EVENT = 'notification/sub_agent_progress'

/** 只能由扩展经 stdio 发起的反向调用方法前缀 */
const REVERSE_CALL_PREFIXES = ['system/', 'terminal/', 'fs/', 'agent/', 'git/']

export function isReverseCallMethod(method: string): boolean {
  return REVERSE_CALL_PREFIXES.some((prefix) => method.startsWith(prefix))
}

export function isTerminalMethod(method: string): boolean {
  return method.startsWith('terminal/')
}

export function parseMajorVersion(version: unknown): number {
  return typeof version === 'string' ? parseInt(version.split('.')[0] ?? '', 10) : NaN
}

export function isProtocolCompatible(version: unknown): boolean {
  return parseMajorVersion(version) === parseMajorVersion(PROTOCOL_VERSION)
}

export type BridgeMethod = (typeof BRIDGE_METHODS)[keyof typeof BRIDGE_METHODS]

export interface HostCapabilities {
  fs: boolean
  terminal: { maxSessions: number; persist?: boolean; launchArgs?: boolean }
  clientList: boolean
  /** 只出现在发给扩展的 hello_ok 中：system/bash 的 shell 参数可用的取值 */
  shells?: HostShell[]
  /** 只出现在发给客户端的 hello_ok 中：扩展在 hello 里声明了会话能力 */
  session?: boolean
  git?: { worktree?: boolean }
  agent?: { detect?: boolean }
  /** 扁平工作台能力位列表，便于扩展直接能力协商 */
  features?: BridgeFeature[]
}

export interface RemoteTerminalSession {
  sessionId: string
  cwd?: string
  repoRoot?: string
  worktreePath?: string
  title?: string
  agentType?: string
  persist?: boolean
  status: 'running' | 'exited'
  exitCode?: number | null
  signal?: string | null
  createdAt?: number
  lastOutputAt?: number
  foregroundProcess?: string
  cols?: number
  rows?: number
}

export interface DetectedAgentInfo {
  id: string
  bin: string
  installed: boolean
  resolvedPath?: string
  version?: string
}

export interface GitRepoInfo {
  isGitRepo: boolean
  repoRoot?: string
  repoName?: string
  defaultBranch?: string
  currentBranch?: string
}

export interface GitWorktreeInfo {
  path: string
  branch: string | null
  head: string
  isMain: boolean
  locked: boolean
  prunable: boolean
  dirtyCount?: number
  ahead?: number
  behind?: number
}

export interface GitStatusSummary {
  branch: string | null
  staged: number
  unstaged: number
  untracked: number
  ahead: number
  behind: number
}

/** 会话标识的格式；host 与扩展各自再校验一次 */
export const SESSION_PATTERN = /^[A-Za-z0-9._:-]{1,128}$/

/** 扩展 hello 中由 host 转交给客户端与元数据的部分 */
export interface ExtensionInfo {
  extensionVersion?: string
  instanceId?: string
  browser?: { brands?: string[] }
}

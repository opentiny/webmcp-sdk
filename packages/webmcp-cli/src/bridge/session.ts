/**
 * 客户端的会话标识：扩展按会话隔离外部 Agent 的 Tab 与护栏授权。
 * 取值顺序：--session、WEBMCP_SESSION（显式）→ Agent 客户端注入的会话变量（自动，加客户端前缀）
 * → MCP server 每个进程一个随机值 → 不带（共享会话）。
 */

import { randomUUID } from 'node:crypto'
import { BRIDGE_ERROR_CODE, SESSION_PATTERN } from './protocol.js'
import { BridgeError } from './host-client.js'

export interface ResolvedSession {
  /** 发给 host 的会话标识；undefined 时归入共享会话 */
  session?: string
  /** 取值来源，供 doctor 与提示信息显示 */
  source: string
  /** 来自 --session 或 WEBMCP_SESSION：链路不支持会话时报错，不降级 */
  explicit: boolean
}

/** 嵌套启动时外层客户端的变量会被继承；Codex 排在 Claude Code 之前，因为常见的是在 Claude Code 里启动 Codex */
const AGENT_SESSION_VARIABLES = [
  ['CODEX_THREAD_ID', 'codex'],
  ['CLAUDE_CODE_SESSION_ID', 'claude-code'],
  ['DSH_SESSION_ID', 'dsh']
] as const

export function resolveSession(
  input: { flag?: string; env?: Record<string, string | undefined>; mcp?: boolean } = {}
): ResolvedSession {
  const env = input.env ?? process.env
  const explicitValues: Array<[string, string | undefined]> = [
    ['--session', input.flag],
    ['WEBMCP_SESSION', env.WEBMCP_SESSION]
  ]
  for (const [source, value] of explicitValues) {
    // 环境变量为空视为未设置；--session 给出空值按不合法处理
    if (value === undefined || (value === '' && source !== '--session')) continue
    if (!SESSION_PATTERN.test(value)) {
      throw new BridgeError(
        BRIDGE_ERROR_CODE.INVALID_PARAMS,
        `${source} 的值只能包含字母、数字与 . _ : -，长度 1–128`
      )
    }
    return { session: value, source, explicit: true }
  }
  for (const [name, prefix] of AGENT_SESSION_VARIABLES) {
    const value = env[name]
    const session = value ? `${prefix}:${value}` : ''
    if (SESSION_PATTERN.test(session)) return { session, source: name, explicit: false }
  }
  if (input.mcp) return { session: `mcp:${randomUUID()}`, source: 'MCP server 进程', explicit: false }
  return { source: '未取到', explicit: false }
}

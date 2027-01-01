/**
 * 本机 Agent-CLI 探测服务（agent/detect）：
 * 根据 PATH 查找已知编码 Agent 可执行文件并尝试短超时抽取版本号。
 */

import fs from 'node:fs'
import path from 'node:path'
import { execa } from 'execa'
import type { DetectedAgentInfo } from './protocol.js'

export interface AgentProbeSpec {
  id: string
  bin: string
}

export const BUILTIN_AGENT_PROBES: readonly AgentProbeSpec[] = [
  { id: 'claude', bin: 'claude' },
  { id: 'codex', bin: 'codex' },
  { id: 'opencode', bin: 'opencode' },
  { id: 'gemini', bin: 'gemini' },
  { id: 'qwen-code', bin: 'qwen' },
  { id: 'aider', bin: 'aider' }
]

const VERSION_EXTRACT_RE = /\bv?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)\b/
const DEFAULT_VERSION_TIMEOUT_MS = 2_000

export interface AgentDetectDeps {
  pathEnv?: string
  isWindows?: boolean
  exists?: (filePath: string) => boolean
  readVersion?: (binPath: string) => Promise<string | undefined>
}

function resolveExecutableInPath(
  bin: string,
  pathEnv: string,
  isWindows: boolean,
  exists: (filePath: string) => boolean
): string | undefined {
  if (!bin) return undefined
  if (path.isAbsolute(bin)) return exists(bin) ? bin : undefined
  const names = isWindows ? [bin, `${bin}.cmd`, `${bin}.exe`, `${bin}.ps1`] : [bin]
  const sep = isWindows ? ';' : ':'
  for (const dir of pathEnv.split(sep)) {
    const trimmed = dir.trim()
    if (!trimmed) continue
    for (const name of names) {
      const candidate = path.join(trimmed, name)
      try {
        if (exists(candidate)) return candidate
      } catch {
        // 忽略无权限目录
      }
    }
  }
  return undefined
}

async function defaultReadVersion(binPath: string): Promise<string | undefined> {
  try {
    const res = await execa(binPath, ['--version'], {
      timeout: DEFAULT_VERSION_TIMEOUT_MS,
      reject: false,
      windowsHide: true
    })
    const combined = `${res.stdout ?? ''}\n${res.stderr ?? ''}`.trim()
    if (!combined) return undefined
    const matched = VERSION_EXTRACT_RE.exec(combined)
    return matched?.[1] ?? combined.split('\n')[0]?.trim().slice(0, 48)
  } catch {
    return undefined
  }
}

function normalizeProbeList(agents?: string[]): AgentProbeSpec[] {
  if (!Array.isArray(agents) || agents.length === 0) return [...BUILTIN_AGENT_PROBES]
  const byId = new Map(BUILTIN_AGENT_PROBES.map((spec) => [spec.id, spec]))
  const byBin = new Map(BUILTIN_AGENT_PROBES.map((spec) => [spec.bin, spec]))
  const seen = new Set<string>()
  const list: AgentProbeSpec[] = []
  for (const raw of agents) {
    const key = String(raw ?? '').trim()
    if (!key || seen.has(key)) continue
    seen.add(key)
    const known = byId.get(key) ?? byBin.get(key)
    list.push(known ?? { id: key, bin: key })
  }
  return list
}

export async function detectHostAgents(
  params: { agents?: string[] } = {},
  deps: AgentDetectDeps = {}
): Promise<{ detected: DetectedAgentInfo[] }> {
  const pathEnv = deps.pathEnv ?? process.env.PATH ?? ''
  const isWindows = deps.isWindows ?? process.platform === 'win32'
  const exists = deps.exists ?? ((p: string) => fs.existsSync(p))
  const readVersion = deps.readVersion ?? defaultReadVersion

  const specs = normalizeProbeList(params.agents)
  const detected = await Promise.all(
    specs.map(async (spec): Promise<DetectedAgentInfo> => {
      const resolvedPath = resolveExecutableInPath(spec.bin, pathEnv, isWindows, exists)
      if (!resolvedPath) {
        return { id: spec.id, bin: spec.bin, installed: false }
      }
      const version = await readVersion(resolvedPath)
      return {
        id: spec.id,
        bin: spec.bin,
        installed: true,
        resolvedPath,
        ...(version ? { version } : {})
      }
    })
  )
  return { detected }
}

import JSON5 from 'json5'
import { expandFileRefs } from './expand-file-refs'

export function cleanJsonString(str: string): string {
  let cleaned = str.trim()
  if (cleaned.startsWith("'") && cleaned.endsWith("'")) {
    cleaned = cleaned.slice(1, -1).trim()
  }
  return cleaned
}

function looksLikeObjectBody(raw: string): boolean {
  return /^("?[\w-]+"?\s*:)/.test(raw)
}

/**
 * 拼接 shell 拆散的参数。
 * 兼容 bash 花括号展开后丢失 `{}` 的情况：title:"...", "content":"..."
 */
export function joinShellArgs(args: string[]): string {
  const cleaned = args.map(cleanJsonString)
  const first = cleaned[0] ?? ''

  if (first.startsWith('{')) {
    return cleaned.join(' ')
  }

  if (looksLikeObjectBody(first)) {
    let joined = cleaned.join(' ')
    if (!joined.startsWith('{')) {
      joined = `{${joined}}`
    }
    if (!joined.endsWith('}')) {
      joined = `${joined}}`
    }
    return joined
  }

  return cleaned.join(' ')
}

/** 在相邻属性之间补逗号：title:"a" "content":"b" → title:"a","content":"b" */
export function insertMissingCommas(raw: string): string {
  return raw.replace(/"(\s+)("?[\w-]+"?\s*:)/g, '",$2')
}

/**
 * 为未加引号的字符串值补引号。
 * 典型 shell 损坏：{title:TinyVue Icon,content:@base64file:./a.md}
 */
export function quoteUnquotedStringValues(raw: string): string {
  return raw.replace(
    /([{,]\s*(?:"([^"]+)"|([\w-]+))\s*:\s*)(?!"@(?:base64)?file:|"|true|false|null|-?\d|\{|\[)([^",}\]]+?)(?=\s*[,}])/g,
    (_match, prefix, _quotedKey, _unquotedKey, value: string) => {
      const trimmed = value.trim()
      if (/^-?\d+(\.\d+)?([eE][+-]?\d+)?$/.test(trimmed)) {
        return prefix + trimmed
      }
      return prefix + JSON.stringify(trimmed)
    }
  )
}

export function normalizeShellDamagedJson(raw: string): string {
  let normalized = raw.trim()
  normalized = insertMissingCommas(normalized)
  normalized = quoteUnquotedStringValues(normalized)
  return normalized
}

export function buildArgsFromKeyValuePairs(args: string[]): string {
  const obj: Record<string, unknown> = {}
  for (const pair of args) {
    const index = pair.indexOf('=')
    if (index === -1) {
      throw new Error(`无效的参数格式 "${pair}"。请使用 key=value，或 JSON / -f 文件。`)
    }
    const key = pair.substring(0, index).trim()
    let val = cleanJsonString(pair.substring(index + 1).trim())

    try {
      obj[key] = JSON.parse(val)
    } catch {
      obj[key] = val
    }
  }
  return JSON.stringify(obj)
}

/**
 * 将用户输入的 JSON / JS 对象字面量解析并规范化为标准 JSON 字符串。
 *
 * 解析顺序：
 * 1. 去除首尾空白及 shell 单引号包裹
 * 2. 使用 JSON5 解析（支持尾随逗号、未加引号的 key 等）
 * 3. 若失败，尝试修复 shell 损坏（缺逗号、未加引号的字符串值）后重试
 *
 * @param raw - 原始参数字符串（可能已被 expandFileRefs 展开 @file 占位符）
 * @returns 规范化后的 JSON 字符串，可直接传给 MCP 工具
 *
 * @example
 * // 标准 JSON
 * parseArgsJson('{"title":"标题","content":"正文"}')
 * // => '{"title":"标题","content":"正文"}'
 *
 * @example
 * // shell 损坏：花括号展开后丢失逗号、值未加引号
 * parseArgsJson('{title:TinyVue Icon,content:"hello"}')
 * // => '{"title":"TinyVue Icon","content":"hello"}'
 *
 * @example
 * // bash 单引号包裹（外层引号会被 cleanJsonString 剥除）
 * parseArgsJson('\'{"title":"标题"}\'')
 * // => '{"title":"标题"}'
 */
export function parseArgsJson(raw: string): string {
  const trimmed = cleanJsonString(raw)
  try {
    return JSON.stringify(JSON5.parse(trimmed))
  } catch (firstError) {
    const repaired = normalizeShellDamagedJson(trimmed)
    try {
      return JSON.stringify(JSON5.parse(repaired))
    } catch {
      const hint =
        '提示：bash 中 JSON 必须用单引号包裹，例如 \'{"title":"标题","content":"@base64file:./article.md"}\'；' +
        '或使用 key=value：title=标题 content=@base64file:./article.md；' +
        '或使用 -f args.json。'
      const message = firstError instanceof Error ? firstError.message : String(firstError)
      throw new Error(`参数不是有效的 JSON 或 JS 对象: ${message}\n${hint}`)
    }
  }
}

/**
 * `webmcp run` 命令的入口：从 CLI 参数或文件内容组装最终 JSON 参数字符串，兼容三种情况。
 *
 * 参数来源优先级：`-f/--file` 文件内容 > 命令行 `args`。
 * 命令行支持三种格式（自动识别）：
 * - JSON 对象：`{"title":"标题"}`
 * - shell 拆散的 JSON 片段：`title:"标题" "content":"正文"`（bash 花括号展开后）
 * - key=value：`title=标题 content=@base64file:./article.md`
 *
 * 组装后会调用 expandFileRefs 展开 `@file` / `@base64file` 占位符，再经 parseArgsJson 规范化。
 *
 * @param args - commander 解析后的剩余参数数组
 * @param fileContent - `-f` 指定文件的文本内容；未指定时为 undefined
 * @param baseDir - 解析 `@file` 相对路径的基准目录（`-f` 时为文件所在目录，否则为 cwd）
 * @returns 规范化后的 JSON 字符串
 *
 * @example
 * // CLI: webmcp run publish-article '{"title":"标题","content":"@base64file:./article.md"}'
 * prepareRunArgsJson(['{"title":"标题","content":"@base64file:./article.md"}'], undefined, process.cwd())
 *
 * @example
 * // CLI: webmcp run publish-article title=标题 content=@base64file:./article.md
 * prepareRunArgsJson(['title=标题', 'content=@base64file:./article.md'], undefined, process.cwd())
 *
 * @example
 * // CLI: webmcp run publish-article -f args.json
 * prepareRunArgsJson([], readFileSync('args.json', 'utf-8'), dirname('args.json'))
 */
export function prepareRunArgsJson(args: string[], fileContent: string | undefined, baseDir: string): string {
  if (fileContent !== undefined) {
    const trimmed = fileContent.trim()
    if (!trimmed) {
      throw new Error('通过 -f/--file 指定的参数文件内容不能为空')
    }
    const expanded = expandFileRefs(trimmed, baseDir)
    return parseArgsJson(expanded)
  }

  if (args.length === 0) {
    // 无参数工具（如 get_article_info）允许省略 args，默认空对象
    return '{}'
  }

  const joined = joinShellArgs(args)
  let raw = ''
  if (joined.startsWith('{') || looksLikeObjectBody(joined)) {
    raw = joined
  } else if (args.every((arg) => arg.includes('='))) {
    raw = buildArgsFromKeyValuePairs(args)
  } else {
    raw = joined
  }

  if (!raw.trim()) {
    throw new Error('未提供有效参数')
  }

  const expanded = expandFileRefs(raw, baseDir)
  return parseArgsJson(expanded)
}

export interface WxtRunArgs {
  toolName?: string
  argsJson?: string
  tabId?: number
}

/**
 * WXT 模式 `run` 的参数：`--tab <id>` / `--tab=<id>` 可出现在任意位置，其余按位置取工具名与 JSON 对象。
 * 多余的位置参数报错，避免 JSON 被 shell 拆开后只取第一段。
 */
export function toWxtRunArgs(parsed: ParsedOptions): WxtRunArgs {
  const [toolName, argsJson, ...extra] = parsed.rest
  rejectExtraArgs(extra, 'JSON 参数需要用引号包成一个参数')
  if (argsJson !== undefined) {
    let value: unknown
    try {
      value = JSON.parse(argsJson)
    } catch (err) {
      throw new Error(`参数不是有效的 JSON：${err instanceof Error ? err.message : String(err)}`)
    }
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      throw new Error('参数必须是 JSON 对象，例如 \'{"action": "click", "index": 3}\'')
    }
  }
  const tabValue = parsed.values['--tab']?.[0]
  return { toolName, argsJson, ...(tabValue === undefined ? {} : { tabId: parseTabId(tabValue) }) }
}

export interface OptionSpec {
  /** 带值的选项，如 `--browser` */
  values?: string[]
  /** 不带值的开关，如 `--force` */
  flags?: string[]
  /** 可以出现多次的带值选项 */
  repeatable?: string[]
  /** 允许显式给空值的选项，由调用方校验（如 `--session=` 按会话规则报 -32602） */
  allowEmpty?: string[]
  /** 不认识的参数按原顺序留在 rest 中（沿用原有解析的命令用）；否则未知选项报错 */
  allowUnknown?: boolean
  /** 附在「未知选项」错误后的提示 */
  unknownHint?: string
}

export interface ParsedOptions {
  values: Record<string, string[]>
  flags: Set<string>
  /** 位置参数，以及 allowUnknown 时不认识的选项 */
  rest: string[]
}

/**
 * 一次扫描取出 `--name <值>` / `--name=<值>` 形式的选项与开关。
 * 在同一次扫描中判断缺值，避免分轮提取时前一个选项被删掉后，缺值的选项把后面的参数当成值。
 * 值以 `--` 开头时要写成 `--name=<值>`。
 */
export function parseOptions(args: string[], spec: OptionSpec): ParsedOptions {
  const valueNames = new Set(spec.values ?? [])
  const flagNames = new Set(spec.flags ?? [])
  const repeatable = new Set(spec.repeatable ?? [])
  const allowEmpty = new Set(spec.allowEmpty ?? [])
  const values: Record<string, string[]> = {}
  const flags = new Set<string>()
  const rest: string[] = []
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]
    if (!arg.startsWith('-') || arg === '-') {
      rest.push(arg)
      continue
    }
    const eq = arg.indexOf('=')
    const name = eq === -1 ? arg : arg.slice(0, eq)
    if (valueNames.has(name)) {
      let value: string | undefined
      if (eq !== -1) {
        value = arg.slice(eq + 1)
      } else {
        value = args[i + 1]
        if (value === undefined || value.startsWith('--')) throw new Error(`${name} 需要一个值`)
        i++
      }
      if (value === '' && !allowEmpty.has(name)) throw new Error(`${name} 的值不能为空`)
      if (values[name] && !repeatable.has(name)) throw new Error(`${name} 只能指定一次`)
      ;(values[name] ??= []).push(value)
    } else if (flagNames.has(name)) {
      if (eq !== -1) throw new Error(`${name} 不接受值`)
      if (flags.has(name)) throw new Error(`${name} 只能指定一次`)
      flags.add(name)
    } else if (spec.allowUnknown) {
      rest.push(arg)
    } else {
      throw new Error(`未知选项 ${name}${spec.unknownHint ? `：${spec.unknownHint}` : ''}`)
    }
  }
  return { values, flags, rest }
}

/** WXT 模式的全局选项，可写在命令前后 */
const WXT_GLOBAL_VALUES = ['--mode', '--browser', '--session']

/** 各命令自己的选项，写在命令之后；表中没有的命令（tabs、skills 等）沿用原有解析，不认识的参数留在 rest 中 */
const WXT_COMMAND_OPTIONS = new Map<string, OptionSpec>([
  [
    'install',
    {
      values: ['--extension-id', '--user-data-dir', '--package'],
      repeatable: ['--extension-id'],
      flags: ['--force', '--refresh-env']
    }
  ],
  ['doctor', { values: ['--user-data-dir'] }],
  ['mcp', { flags: ['--agent'] }],
  ['state', { values: ['--tab'], flags: ['--json'] }],
  ['run', { values: ['--tab'], flags: ['--json'], unknownHint: 'WXT 模式的 run 只支持 --tab <id>，参数写成内联 JSON' }],
  ['agent run', { values: ['--max-steps', '--tab'], flags: ['--json'] }]
])

export interface WxtArgs extends ParsedOptions {
  /** 命令；`agent run` 记为一个命令；没有命令时为空 */
  command?: string
}

/** argv[i] 是全局选项时返回其后第一个参数的下标，否则返回 undefined */
function skipGlobalOption(argv: string[], i: number): number | undefined {
  const arg = argv[i]
  const name = arg.split('=', 1)[0]
  if (!WXT_GLOBAL_VALUES.includes(name)) return undefined
  if (arg.includes('=')) return i + 1
  const value = argv[i + 1]
  if (value === undefined || value.startsWith('--')) throw new Error(`${name} 需要一个值`)
  return i + 2
}

/** 从 start 起跳过全局选项，返回第一个其他参数的下标 */
function skipGlobalOptions(argv: string[], start: number): number {
  let i = start
  while (i < argv.length) {
    const next = skipGlobalOption(argv, i)
    if (next === undefined) break
    i = next
  }
  return i
}

/**
 * 解析 WXT 模式的命令行（含 `--mode`）：全局选项可写在命令前后，命令选项写在命令之后。
 * 先跳过命令前的全局选项定位命令，再从原始参数中只删掉命令本身，按「全局选项 ∪ 该命令的选项」一次扫描。
 * 命令前只有取完值的全局选项，删掉命令不会让缺值的选项取到后面的参数；分轮提取全局选项则会。
 */
export function parseWxtArgs(argv: string[]): WxtArgs {
  const commandIndex = skipGlobalOptions(argv, 0)
  const head = argv[commandIndex]
  if (head !== undefined && /^-./.test(head) && head !== '--help' && head !== '-h') {
    throw new Error(`未知选项 ${head.split('=', 1)[0]}：命令之前只能写 --browser、--session，命令的选项写在命令之后`)
  }
  const removed = new Set<number>(head === undefined ? [] : [commandIndex])
  let command = head
  if (head === 'agent') {
    const subIndex = skipGlobalOptions(argv, commandIndex + 1)
    if (argv[subIndex] === 'run') {
      command = 'agent run'
      removed.add(subIndex)
    }
  }
  const commandSpec = command === undefined ? undefined : WXT_COMMAND_OPTIONS.get(command)
  const parsed = parseOptions(
    argv.filter((_, i) => !removed.has(i)),
    {
      ...commandSpec,
      values: [...WXT_GLOBAL_VALUES, ...(commandSpec?.values ?? [])],
      allowEmpty: ['--session'],
      allowUnknown: commandSpec === undefined
    }
  )
  return { command, ...parsed }
}

/** Tab ID：十进制数字串，且在安全整数范围内（超长数字会变成 Infinity，序列化后成为 null） */
export function parseTabId(value: string | undefined): number {
  const tabId = value !== undefined && /^\d+$/.test(value) ? Number(value) : NaN
  if (!Number.isSafeInteger(tabId)) throw new Error('--tab 需要数字 Tab ID，例如 --tab 1024')
  return tabId
}

/** 位置参数多于期望时报错；JSON 或指令被 shell 拆开是最常见的原因 */
export function rejectExtraArgs(extra: string[], hint: string): void {
  if (extra.length > 0) throw new Error(`多余的参数 ${extra.join(' ')}：${hint}`)
}

export interface AgentRunArgs {
  instruction: string
  maxSteps?: number
  tabId?: number
  json: boolean
}

/** `agent run` 的参数：恰好一个指令；--max-steps 为 1–20 的整数 */
export function toAgentRunArgs(parsed: ParsedOptions): AgentRunArgs {
  const [instruction, ...extra] = parsed.rest
  if (!instruction?.trim()) {
    throw new Error('请提供任务指令。示例：webmcp-cli --mode wxt agent run "帮我搜索最新新闻"')
  }
  rejectExtraArgs(extra, '指令需要用引号包成一个参数')
  const maxStepsValue = parsed.values['--max-steps']?.[0]
  let maxSteps: number | undefined
  if (maxStepsValue !== undefined) {
    maxSteps = /^\d+$/.test(maxStepsValue) ? Number(maxStepsValue) : NaN
    if (!(maxSteps >= 1 && maxSteps <= 20)) throw new Error('--max-steps 需要 1–20 的整数')
  }
  const tabValue = parsed.values['--tab']?.[0]
  return {
    instruction,
    ...(maxSteps === undefined ? {} : { maxSteps }),
    ...(tabValue === undefined ? {} : { tabId: parseTabId(tabValue) }),
    json: parsed.flags.has('--json')
  }
}

/** WXT 模式已移除的选项：凭据与端口随守护进程一起删除 */
const REMOVED_WXT_OPTIONS = ['--token', '--ws-port']

/** 返回 argv 中第一个已移除选项的名称（`--name` 或 `--name=<值>`）。只返回名称，调用方不要回显参数值 */
export function findRemovedWxtOption(argv: string[]): string | undefined {
  return REMOVED_WXT_OPTIONS.find((name) => argv.some((arg) => arg === name || arg.startsWith(`${name}=`)))
}

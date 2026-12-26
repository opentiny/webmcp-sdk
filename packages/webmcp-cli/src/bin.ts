#!/usr/bin/env node
import fs from 'fs'
import path from 'path'
import os from 'os'
import { Command } from 'commander'
import pc from 'picocolors'
import { readFileSync } from 'fs'
import { resolve } from 'path'
import { getFileBaseDir } from './expand-file-refs'
import {
  findRemovedWxtOption,
  parseTabId as parseWxtTabId,
  parseWxtArgs,
  prepareRunArgsJson,
  rejectExtraArgs,
  toAgentRunArgs,
  toWxtRunArgs
} from './parse-run-args'
import { stateCommand } from './commands/state'
import { isPageExecutionFailure, runCommand } from './commands/run'
import { setClipboard } from './commands/clipboard'
import {
  tabsOpenCommand,
  tabsCloseCommand,
  tabsSwitchCommand,
  tabsBackCommand,
  tabsForwardCommand
} from './commands/tabs'
import { LEGACY_EXTENSION_TIP } from './bridge/legacy-bridge.js'
import packageJson from '../package.json'

// ─── WXT 模式预检：在 Commander 解析前提取 --mode 参数 ──────────────────────
// 支持：--mode wxt / --mode cdp / WEBMCP_MODE=wxt 环境变量
function extractMode(argv: string[]): { mode: 'cdp' | 'wxt'; filteredArgv: string[] } {
  let mode: 'cdp' | 'wxt' = process.env.WEBMCP_MODE === 'wxt' ? 'wxt' : 'cdp'
  const filteredArgv: string[] = []
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--mode' && argv[i + 1]) {
      const val = argv[i + 1].toLowerCase()
      if (val === 'wxt' || val === 'cdp') mode = val
      i++ // 跳过值
    } else if (argv[i].startsWith('--mode=')) {
      const val = argv[i].split('=')[1]?.toLowerCase()
      if (val === 'wxt' || val === 'cdp') mode = val
    } else {
      filteredArgv.push(argv[i])
    }
  }
  return { mode, filteredArgv }
}

const { mode: CLI_MODE, filteredArgv: FILTERED_ARGV } = extractMode(process.argv)

const program = new Command()

function parseTabId(id?: string): string | undefined {
  if (!id) return undefined
  return id
}

/** 解析 browserState 返回文本：新格式为纯 JSON；兼容旧前缀 / 尾部告警 */
function tryParseBrowserStateText(text: string): (Record<string, unknown> & { content: string }) | null {
  const tryParse = (jsonStr: string) => {
    try {
      const parsed = JSON.parse(jsonStr) as Record<string, unknown>
      if (parsed && typeof parsed.content === 'string') {
        return parsed as Record<string, unknown> & { content: string }
      }
    } catch {
      // ignore
    }
    return null
  }

  const direct = tryParse(text)
  if (direct) return direct

  if (text.startsWith('浏览器状态: ')) {
    let jsonStr = text.substring('浏览器状态: '.length)
    const firstNewline = jsonStr.indexOf('\n')
    if (firstNewline !== -1) {
      const maybeJson = jsonStr.substring(0, firstNewline)
      if (tryParse(maybeJson)) jsonStr = maybeJson
    }
    return tryParse(jsonStr)
  }

  return null
}

function cleanOldLogs(baseDir: string, logDir: string) {
  try {
    // 1. 清理原本根目录下的旧版单文件和旧版日期文件
    const oldLogFile = path.join(baseDir, 'webmcp-cli.log')
    if (fs.existsSync(oldLogFile)) {
      try {
        fs.unlinkSync(oldLogFile)
      } catch {}
    }
    if (fs.existsSync(baseDir)) {
      const baseFiles = fs.readdirSync(baseDir)
      for (const file of baseFiles) {
        if (/^webmcp-cli-\d{4}-\d{2}-\d{2}\.log$/.test(file)) {
          try {
            fs.unlinkSync(path.join(baseDir, file))
          } catch {}
        }
      }
    }

    // 2. 清理 logs 目录下超过 7 天的日志
    if (!fs.existsSync(logDir)) return
    const files = fs.readdirSync(logDir)
    const logFilePattern = /^webmcp-cli-(\d{4}-\d{2}-\d{2})\.log$/
    const now = Date.now()
    const maxAgeMs = 7 * 24 * 60 * 60 * 1000 // 7天

    for (const file of files) {
      const match = file.match(logFilePattern)
      if (match) {
        const fileDateStr = match[1]
        const fileDate = new Date(fileDateStr).getTime()
        if (isNaN(fileDate)) continue
        if (now - fileDate > maxAgeMs) {
          try {
            fs.unlinkSync(path.join(logDir, file))
          } catch {
            // 忽略单文件删除失败
          }
        }
      }
    }
  } catch (e) {
    // 忽略清理日志本身的错误
  }
}

function formatLogResult(result: any): string {
  if (result === undefined || result === null) {
    return 'null'
  }

  try {
    if (typeof result !== 'object') {
      return String(result)
    }

    // 深拷贝 result，防止意外修改原始数据导致控制台输出受影响
    const clone = JSON.parse(JSON.stringify(result))
    let a11yTreeStr = ''
    let searchResultStr = ''

    // 检测 page-agent-tool 的 browserState/操作 动作返回
    if (
      clone &&
      Array.isArray(clone.content) &&
      clone.content.length > 0 &&
      clone.content[0] &&
      typeof clone.content[0].text === 'string'
    ) {
      const text = clone.content[0].text
      const browserState = tryParseBrowserStateText(text)
      if (browserState) {
        a11yTreeStr = browserState.content
        // 替换 clone 中的 content 部分，避免在 JSON 序列化时产生超长难读的字符串
        browserState.content = '[Formatted A11y Tree - See details below]'
        clone.content[0].text = JSON.stringify(browserState, null, 2)
      } else if (
        text.includes('A11y Tree 搜索结果') ||
        text.includes('无障碍树搜索结果') ||
        text.includes('无障碍树搜索') ||
        text.includes('命中行') ||
        text.includes('context:')
      ) {
        // 如果是 searchTree 的返回，或者其他可能包含 A11y Tree 搜索结构的多行文本
        searchResultStr = text
        clone.content[0].text = '[Search A11y Tree Result - See details below]'
      }
    }

    let out = JSON.stringify(clone, null, 2)
    if (a11yTreeStr) {
      out += `\n\n[FORMATTED A11Y TREE]:\n${a11yTreeStr}`
    }
    if (searchResultStr) {
      out += `\n\n[FORMATTED SEARCH RESULT]:\n${searchResultStr}`
    }
    return out
  } catch (e) {
    // 降级使用标准 stringify
    try {
      return JSON.stringify(result, null, 2)
    } catch {
      return String(result)
    }
  }
}

function writeLog(commandName: string, args: any, result: any, error?: any) {
  try {
    const baseDir = process.env.WEBMCP_WORKSPACE || path.join(os.homedir(), '.webmcp_chrome_profile')
    // 日志不得保存展开前后的页面参数、快照及可能回显输入的异常。
    if (
      commandName === 'wxt' ||
      commandName === 'wxt:run' ||
      (commandName === 'run' && args?.toolName === 'page-agent-tool')
    ) {
      args = { toolName: args?.toolName }
      result = { failed: Boolean(error || result?.isError || result?.success === false) }
      error = undefined
    }
    const logDir = path.join(baseDir, 'logs')
    if (!fs.existsSync(logDir)) {
      fs.mkdirSync(logDir, { recursive: true })
    }
    const todayStr = new Date().toISOString().split('T')[0]
    const logFile = path.join(logDir, `webmcp-cli-${todayStr}.log`)

    const timestamp = new Date().toISOString()
    let logText = `========================================\n`
    logText += `[${timestamp}] COMMAND: ${commandName}\n`
    logText += `ARGS:\n${JSON.stringify(args, null, 2)}\n\n`

    if (error) {
      logText += `ERROR:\n${error instanceof Error ? error.stack : String(error)}\n`
    } else if (result) {
      logText += `RESULT:\n`
      const formattedResult = formatLogResult(result)
      logText +=
        formattedResult
          .split('\n')
          .map((line) => `  ${line}`)
          .join('\n') + '\n'
    } else {
      logText += `RESULT: null\n`
    }
    logText += `========================================\n\n`

    fs.appendFileSync(logFile, logText, 'utf-8')
    cleanOldLogs(baseDir, logDir)
  } catch (e) {
    // 忽略日志写入本身的错误，防止阻塞主流程
  }
}

function handleCommandError(error: unknown, commandName: string, args?: any): never {
  const msg = error instanceof Error ? error.message : String(error)
  writeLog(commandName, args, null, error)
  console.error(pc.red(`Error executing ${commandName} command: ${msg}`))
  process.exit(1)
}

program
  .name('webmcp-cli')
  .description(
    'WebMCP CLI — 支持两种浏览器连接模式：\n' +
      '  --mode cdp（默认）: 基于 Puppeteer + CDP 直连浏览器（独立 profile）\n' +
      '  --mode wxt        : 经浏览器扩展与本机组件桥接（复用用户数据）'
  )
  .version(packageJson.version)
  .option('-w, --workspace <path>', '指定自定义的浏览器工作空间（用户配置目录）路径，仅 CDP 模式有效')
  .option(
    '--ignore-certificate-errors',
    '关闭受控浏览器的 HTTPS 证书校验（自签名、过期或主机名不匹配）。也可设置环境变量 WEBMCP_IGNORE_CERTIFICATE_ERRORS=1。默认仍校验。仅 CDP 模式有效'
  )
  .hook('preAction', (thisCommand) => {
    const opts = thisCommand.opts()
    if (opts.workspace) {
      process.env.WEBMCP_WORKSPACE = opts.workspace
    }
    if (opts.ignoreCertificateErrors) {
      process.env.WEBMCP_IGNORE_CERTIFICATE_ERRORS = '1'
    }
    if (process.env.WEBMCP_IGNORE_CERTIFICATE_ERRORS === '1') {
      console.error(pc.yellow('当前受控浏览器已关闭 TLS 证书校验。'))
    }
  })

program
  .command('state')
  .description('获取浏览器当前页签或指定页签的导航元数据（url、title、webmcpTools、所有页签列表）')
  .option('-t, --tabid <id>', '指定页签的 ID')
  .action(async (options) => {
    const args = { tabid: parseTabId(options.tabid) }
    try {
      const result = await stateCommand(args)
      writeLog('state', args, result)
      console.log(formatLogResult(result))
    } catch (error: unknown) {
      handleCommandError(error, 'state', args)
    }
  })

program
  .command('run <toolName> [args...]')
  .description('向指定页签调用指定的 WebMCP 工具执行操作')
  .option('-t, --tabid <id>', '指定页签的 ID')
  .option(
    '-f, --file <path>',
    '从指定 .json 文件读取整个参数（文件内容即为参数 JSON）。\n' +
      '如需在参数中内联引用文件，使用占位符语法：\n' +
      '  @file:<path>       读取文件原始文本\n' +
      '  @base64file:<path> 读取文件并 Base64 编码\n' +
      '示例：webmcp-cli run mytool \'{"content":"@base64file:./doc.md"}\''
  )
  .action(async (toolName, args, options) => {
    let finalArgsJson = ''
    const rawArgs = { toolName, args, file: options.file, tabid: options.tabid }
    try {
      let fileContent: string | undefined
      let fileBaseDir = process.cwd()

      if (options.file) {
        const filePath = resolve(process.cwd(), options.file)
        fileBaseDir = getFileBaseDir(options.file)
        try {
          fileContent = readFileSync(filePath, 'utf-8')
        } catch (e: any) {
          throw new Error(`无法读取文件 "${filePath}": ${e.message}`)
        }
      }

      finalArgsJson = prepareRunArgsJson(args ?? [], fileContent, fileBaseDir)

      const result = await runCommand({
        toolName,
        argsJson: finalArgsJson,
        tabid: parseTabId(options.tabid)
      })
      writeLog('run', { ...rawArgs, finalArgsJson }, result)
      console.log(formatLogResult(result))
      if (isPageExecutionFailure(toolName, JSON.parse(finalArgsJson)?.action, result)) process.exitCode = 1
    } catch (error: unknown) {
      handleCommandError(error, 'run', { ...rawArgs, finalArgsJson })
    }
  })

program
  .command('clipboard <content>')
  .description('将内容设置到系统剪贴板')
  .action(async (content) => {
    const args = { content }
    try {
      await setClipboard(content)
      const result = { success: true, message: '内容已设置到系统剪贴板' }
      writeLog('clipboard', args, result)
      console.log(JSON.stringify(result, null, 2))
    } catch (error: unknown) {
      handleCommandError(error, 'clipboard', args)
    }
  })

const tabs = program.command('tabs').description('管理浏览器标签页')

tabs
  .command('open <url>')
  .description('打开新网页')
  .action(async (url) => {
    const args = { url }
    try {
      const result = await tabsOpenCommand(url)
      writeLog('tabs open', args, result)
      console.log(JSON.stringify(result, null, 2))
    } catch (error: unknown) {
      handleCommandError(error, 'tabs open', args)
    }
  })

tabs
  .command('close <tabid>')
  .description('关闭指定 tabid 的标签页')
  .action(async (tabid) => {
    const args = { tabid }
    try {
      const result = await tabsCloseCommand(tabid)
      writeLog('tabs close', args, result)
      console.log(JSON.stringify(result, null, 2))
    } catch (error: unknown) {
      handleCommandError(error, 'tabs close', args)
    }
  })

tabs
  .command('switch <tabid>')
  .description('激活并切换到指定 tabid 的标签页')
  .action(async (tabid) => {
    const args = { tabid }
    try {
      const result = await tabsSwitchCommand(tabid)
      writeLog('tabs switch', args, result)
      console.log(JSON.stringify(result, null, 2))
    } catch (error: unknown) {
      handleCommandError(error, 'tabs switch', args)
    }
  })

tabs
  .command('back [tabid]')
  .description('将当前或指定标签页导航后退一步')
  .action(async (tabid) => {
    const args = { tabid: parseTabId(tabid) }
    try {
      const result = await tabsBackCommand(args.tabid)
      writeLog('tabs back', args, result)
      console.log(JSON.stringify(result, null, 2))
    } catch (error: unknown) {
      handleCommandError(error, 'tabs back', args)
    }
  })

tabs
  .command('forward [tabid]')
  .description('将当前或指定标签页导航前进一步')
  .action(async (tabid) => {
    const args = { tabid: parseTabId(tabid) }
    try {
      const result = await tabsForwardCommand(args.tabid)
      writeLog('tabs forward', args, result)
      console.log(JSON.stringify(result, null, 2))
    } catch (error: unknown) {
      handleCommandError(error, 'tabs forward', args)
    }
  })

// CDP 模式：mcp 子命令（以 MCP Server 方式启动，CDP 底层）
program
  .command('mcp')
  .description('以标准 MCP Server 模式启动（stdio 传输，CDP 底层）。\n使用 --mode wxt mcp 切换到 WXT 桥接底层。')
  .option('--agent', '以子代理模式启动（收敛工具为高层委托接口）')
  .action(async (opts) => {
    try {
      const { startMcpServer } = await import('./mcp/server.js')
      await startMcpServer({ mode: 'cdp', agentMode: opts.agent ? 'agent' : 'tools' })
    } catch (error: unknown) {
      handleCommandError(error, 'mcp', {})
    }
  })

// ─── 模式路由 ────────────────────────────────────────────────────────────────
if (CLI_MODE === 'wxt') {
  // WXT 模式：路由到独立的 WXT 命令处理器
  // 命令名用固定值：原始参数可能含已移除选项的凭据，不能写进错误输出与日志
  // native-host 由清单包装脚本以固定参数启动；其余命令读原始参数，--mode 与其他选项一起按原顺序解析
  void handleWxtMode(FILTERED_ARGV.slice(2), process.argv.slice(2)).catch((error: unknown) => {
    handleCommandError(error, FILTERED_ARGV[2] === 'run' ? 'wxt:run' : 'wxt', {})
  })
} else {
  // CDP 模式（默认）：走 Commander 原有逻辑，完全向后兼容
  program.parse(FILTERED_ARGV)
}

async function handleWxtMode(filteredArgv: string[], argv: string[]): Promise<void> {
  // 由浏览器按 Native Messaging 清单启动，stdout 只能输出帧
  if (filteredArgv[0] === 'native-host') {
    const { runNativeHost } = await import('./bridge/native-host.js')
    runNativeHost(filteredArgv.slice(1))
    return
  }

  const removedOption = findRemovedWxtOption(argv)
  if (removedOption) {
    console.error(
      `[错误] ${removedOption} 选项已移除：WXT 模式改由浏览器启动本机组件，不再使用端口与 Token。\n` +
        `请删除该选项；尚未安装本机组件时，在扩展的 CLI 桥接面板复制安装命令并在终端执行。${LEGACY_EXTENSION_TIP}`
    )
    process.exit(1)
  }

  const options = parseWxtArgs(argv)
  const { command, rest: commandArgs } = options
  const browser = options.values['--browser']?.[0] ?? (process.env.WEBMCP_BROWSER || undefined)
  const sessionFlag = options.values['--session']?.[0]

  if (command && ['daemon', 'server', 'stop', 'token'].includes(command)) {
    console.error(
      `[错误] ${command} 命令已移除：WXT 模式改由浏览器启动本机组件，不再使用端口与 Token。\n` +
        `请在扩展的 CLI 桥接面板复制安装命令并在终端执行。${LEGACY_EXTENSION_TIP}`
    )
    process.exit(1)
  }

  if (command === 'install') {
    rejectExtraArgs(commandArgs, 'install 只接受选项')
    const { runInstall, formatInstallReport } = await import('./bridge/install.js')
    const report = await runInstall({
      extensionIds: options.values['--extension-id'] ?? [],
      userDataDir: options.values['--user-data-dir']?.[0],
      packageSpec: options.values['--package']?.[0],
      force: options.flags.has('--force'),
      refreshEnvOnly: options.flags.has('--refresh-env')
    })
    console.log(formatInstallReport(report))
    return
  }

  if (command === 'doctor') {
    rejectExtraArgs(commandArgs, 'doctor 只接受 --user-data-dir')
    const { runDoctor } = await import('./bridge/install.js')
    const { resolveSession } = await import('./bridge/session.js')
    console.log(
      await runDoctor({
        userDataDir: options.values['--user-data-dir']?.[0],
        session: resolveSession({ flag: sessionFlag })
      })
    )
    return
  }

  if (command === 'mcp') {
    rejectExtraArgs(commandArgs, 'mcp 只接受 --agent')
    const { startMcpServer } = await import('./mcp/server.js')
    const agentMode = options.flags.has('--agent') ? 'agent' : 'tools'
    await startMcpServer({ mode: 'wxt', agentMode, browser, session: sessionFlag })
    return
  }

  if (!command || command === '--help' || command === '-h') {
    printWxtHelp()
    return
  }

  // 参数错误先于连接报出：没有浏览器时不被 -32063 掩盖，也不会带着错误的参数发出请求
  let stateTabId: number | undefined
  let runArgs: ReturnType<typeof toWxtRunArgs> | undefined
  let agentRunArgs: ReturnType<typeof toAgentRunArgs> | undefined
  let parsedWxtToolArgs: Record<string, unknown> = {}
  if (command === 'state') {
    rejectExtraArgs(commandArgs, 'state 只接受 --tab 与 --json')
    const tabValue = options.values['--tab']?.[0]
    stateTabId = tabValue === undefined ? undefined : parseWxtTabId(tabValue)
  } else if (command === 'run') {
    runArgs = toWxtRunArgs(options)
    if (!runArgs.toolName) throw new Error('请提供工具名称')
    parsedWxtToolArgs = runArgs.argsJson ? JSON.parse(runArgs.argsJson) : {}
  } else if (command === 'agent run') {
    agentRunArgs = toAgentRunArgs(options)
  }

  const { WxtBrowserAdapter } = await import('./adapters/wxt-adapter.js')
  const { resolveSession } = await import('./bridge/session.js')
  const adapter = new WxtBrowserAdapter({
    target: browser,
    clientName: 'webmcp-cli',
    session: resolveSession({ flag: sessionFlag })
  })
  await adapter.ensureConnected()

  try {
    switch (command) {
      case 'state': {
        const result = await adapter.getState(stateTabId)
        console.log(JSON.stringify(result, null, 2))
        break
      }
      case 'run': {
        const { toolName, tabId } = runArgs!
        const toolArgs = parsedWxtToolArgs
        const result = await adapter.callTool(toolName!, toolArgs, tabId)
        if (isPageExecutionFailure(toolName!, toolArgs?.action, result)) process.exitCode = 1
        console.log(JSON.stringify(result, null, 2))
        break
      }
      case 'tabs': {
        const tabAction = commandArgs[0] as 'open' | 'close' | 'switch' | 'back' | 'forward'
        const tabArgs = commandArgs.slice(1)
        const url = tabArgs.find((a) => a.startsWith('http'))
        const tabIdVal = tabArgs.find((a) => !a.startsWith('-') && !a.startsWith('http'))
        const result = await adapter.tabs(tabAction, {
          url,
          tabId: tabIdVal ? parseInt(tabIdVal, 10) : undefined
        })
        console.log(JSON.stringify(result, null, 2))
        break
      }
      case 'agent run': {
        const { handleAgentRun } = await import('./commands/agent.js')
        await handleAgentRun(adapter, agentRunArgs!)
        break
      }
      case 'agent': {
        const { handleAgentCommand } = await import('./commands/agent.js')
        handleAgentCommand(commandArgs)
        break
      }
      case 'skills':
      case 'skill': {
        const { handleSkillsCommand } = await import('./commands/skills.js')
        await handleSkillsCommand(adapter, commandArgs)
        break
      }
      default:
        console.error(`[错误] WXT 模式下未知命令: ${command}`)
        printWxtHelp()
        process.exit(1)
    }
  } finally {
    await adapter.dispose()
  }
}

function printWxtHelp(): void {
  console.log(
    `
webmcp-cli --mode wxt — WXT 桥接模式（经浏览器扩展操作页面，复用用户数据）

命令：
  state                   获取当前活跃 tab 信息与页面工具列表
  run <tool> [args] [--tab <id>]
                          调用页面 WebMCP 工具（--tab 指定 Tab，位置不限）
  tabs <action> [...]     管理标签页（open/close/switch/back/forward）
  agent run "<指令>"      委托 Tiny Robot 子代理自主执行高层任务
  skills list             列出已注册的 Skills 技能
  skills get <name>       读取指定技能的详细指令
  mcp                     以 MCP Server 模式启动
  install --extension-id <ID>
                          安装本机组件并授权扩展（命令可从扩展的 CLI 桥接面板复制）
  install --refresh-env   重新保存当前终端的 PATH、LANG 供本机命令使用
  doctor                  检查本机组件的安装与运行状态

选项：
  --browser <品牌或 instanceId>
                          多个浏览器同时连接时指定目标（也可设置 WEBMCP_BROWSER）
  --session <标识>        指定外部会话（也可设置 WEBMCP_SESSION）；不指定时取 Agent 客户端
                          注入的会话 ID，没取到时使用共享会话（mcp 每个进程随机）。扩展支持
                          会话隔离时，不同会话互相看不到对方打开的 Tab；需要隔离时为不同会话
                          指定不同的标识。扩展不支持时，显式指定的会话报 -32067
  --json                  输出 JSON 格式

示例：
  webmcp-cli --mode wxt state
  webmcp-cli --mode wxt --browser edge state
  webmcp-cli --mode wxt agent run "帮我把商品加入购物车"
  webmcp-cli --mode wxt mcp --agent
  `.trim()
  )
}

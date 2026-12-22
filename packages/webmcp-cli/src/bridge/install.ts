/**
 * install / doctor：把 host 安装到 ~/.robot-wxt/host/<版本>/，写包装脚本与 Native Messaging 清单。
 */

import { execFileSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execa } from 'execa'
import packageJson from '../../package.json'
import { BRIDGE_ERROR_CODE, NATIVE_HOST_NAME } from './protocol.js'
import { envSnapshotPath, hostInstallRoot, robotWxtHome } from './paths.js'
import { captureEnvSnapshot, loadEnvSnapshot, saveEnvSnapshot } from './host-env.js'
import { isProcessAlive } from './process-util.js'
import { BridgeError, HostConnection, describeCandidate, discoverHosts } from './host-client.js'
import type { ResolvedSession } from './session.js'

const PACKAGE_NAME = '@opentiny/webmcp-cli'
const EXTENSION_ID_PATTERN = /^[a-p]{32}$/
const RESTART_TIMEOUT_MS = 5_000

export interface InstallState {
  version: string
  entry: string
  node: string
  installedAt: string
}

export interface NativeHostManifest {
  name: string
  description: string
  path: string
  type: 'stdio'
  allowed_origins: string[]
}

export interface RestartResult {
  host: string
  outcome: 'restarted' | 'busy' | 'failed'
  detail?: string
}

/** 包装脚本变化时通知全部 host；否则只通知版本与包装脚本所指版本不同的 host */
export interface RestartTarget {
  version: string
  wrapperChanged: boolean
}

export interface InstallOptions {
  extensionIds: string[]
  userDataDir?: string
  force?: boolean
  packageSpec?: string
  refreshEnvOnly?: boolean
  /** 以下供测试注入 */
  installPackage?: (spec: string, prefix: string) => Promise<void>
  restartHosts?: (target: RestartTarget) => Promise<RestartResult[]>
  env?: NodeJS.ProcessEnv
}

export interface InstallReport {
  version: string
  /** --refresh-env：只保存了环境快照 */
  envOnly?: boolean
  /** 已安装更高版本且未加 --force 时为 true，此时只合并清单 */
  keptNewerVersion?: string
  wrapperChanged: boolean
  manifests: string[]
  restarts: RestartResult[]
  envSnapshot: string
}

/** 数字串按数值比较，不经 Number，避免超过安全整数时失真 */
function compareNumeric(a: string, b: string): number {
  if (a.length !== b.length) return a.length - b.length
  return a < b ? -1 : a > b ? 1 : 0
}

/** SemVer 2.0.0 §11 的优先级：预发布标识逐段比较，数字段按数值且低于字母数字段，构建元数据不参与 */
export function compareVersions(a: string, b: string): number {
  const parse = (v: string) => {
    const withoutBuild = v.split('+', 1)[0]
    const dash = withoutBuild.indexOf('-')
    const core = dash === -1 ? withoutBuild : withoutBuild.slice(0, dash)
    const pre = dash === -1 ? [] : withoutBuild.slice(dash + 1).split('.')
    return { parts: core.split('.').map((n) => n.replace(/^0+(?=\d)/, '')), pre }
  }
  const left = parse(a)
  const right = parse(b)
  for (let i = 0; i < 3; i++) {
    const diff = compareNumeric(left.parts[i] ?? '0', right.parts[i] ?? '0')
    if (diff !== 0) return diff
  }
  if (left.pre.length === 0 || right.pre.length === 0) return right.pre.length - left.pre.length
  for (let i = 0; i < Math.min(left.pre.length, right.pre.length); i++) {
    const x = left.pre[i]
    const y = right.pre[i]
    const xNumeric = /^\d+$/.test(x)
    const yNumeric = /^\d+$/.test(y)
    if (xNumeric && yNumeric) {
      const diff = compareNumeric(x, y)
      if (diff !== 0) return diff
    } else if (xNumeric !== yNumeric) {
      return xNumeric ? -1 : 1
    } else if (x !== y) {
      return x < y ? -1 : 1
    }
  }
  return left.pre.length - right.pre.length
}

function wrapperPath(): string {
  return path.join(hostInstallRoot(), 'native-host')
}

function statePath(): string {
  return path.join(hostInstallRoot(), 'install.json')
}

/** 未安装时返回 null；文件存在但无法解析时抛错，不当作未安装（否则会跳过防降级检查） */
export function readInstallState(): InstallState | null {
  let text: string
  try {
    text = fs.readFileSync(statePath(), 'utf8')
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw err
  }
  try {
    const state = JSON.parse(text) as InstallState
    if (typeof state?.version !== 'string') throw new Error('缺少 version')
    return state
  } catch (err) {
    throw new Error(`${statePath()} 无法解析（${err instanceof Error ? err.message : String(err)}）`)
  }
}

/** 先写同目录的临时文件再改名替换，写入中断时目标文件保持原样 */
function writeFileAtomic(file: string, content: string, mode?: number): void {
  const tmp = path.join(path.dirname(file), `.${path.basename(file)}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`)
  try {
    fs.writeFileSync(tmp, content, mode === undefined ? undefined : { mode })
    if (mode !== undefined) fs.chmodSync(tmp, mode)
    fs.renameSync(tmp, file)
  } catch (err) {
    fs.rmSync(tmp, { force: true })
    throw err
  }
}

function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`
}

/** ROBOT_WXT_HOME 与 paths.ts 同取 process.env，host 与安装位置才一致 */
function buildWrapper(node: string, entry: string): string {
  const lines = ['#!/bin/sh', '# 由 webmcp-cli install 生成。浏览器按 Native Messaging 清单启动本脚本。']
  const home = process.env.ROBOT_WXT_HOME
  if (home) lines.push(`export ROBOT_WXT_HOME=${shellQuote(home)}`)
  lines.push(`exec ${shellQuote(node)} ${shellQuote(entry)} --mode wxt native-host "$@"`, '')
  return lines.join('\n')
}

interface BrowserDir {
  browser: string
  dataDir: string
}

/** 各浏览器的用户数据目录（清单写在其下的 NativeMessagingHosts/） */
export function browserDataDirs(): BrowserDir[] {
  const home = os.homedir()
  if (process.platform === 'darwin') {
    const base = path.join(home, 'Library', 'Application Support')
    return [
      { browser: 'Google Chrome', dataDir: path.join(base, 'Google', 'Chrome') },
      { browser: 'Chromium', dataDir: path.join(base, 'Chromium') },
      { browser: 'Microsoft Edge', dataDir: path.join(base, 'Microsoft Edge') }
    ]
  }
  const base = process.env.XDG_CONFIG_HOME || path.join(home, '.config')
  return [
    { browser: 'Google Chrome', dataDir: path.join(base, 'google-chrome') },
    { browser: 'Chromium', dataDir: path.join(base, 'chromium') },
    { browser: 'Microsoft Edge', dataDir: path.join(base, 'microsoft-edge') }
  ]
}

function manifestFile(dataDir: string): string {
  return path.join(dataDir, 'NativeMessagingHosts', `${NATIVE_HOST_NAME}.json`)
}

/** install 写入的清单：只写数据目录已存在的浏览器，都不存在时写 Chrome；指定 --user-data-dir 时只写该目录 */
function installManifestFiles(userDataDir?: string): string[] {
  if (userDataDir) return [manifestFile(path.resolve(userDataDir))]
  const dirs = browserDataDirs()
  const existing = dirs.filter((dir) => fs.existsSync(dir.dataDir))
  return (existing.length > 0 ? existing : dirs.slice(0, 1)).map((dir) => manifestFile(dir.dataDir))
}

/** 与已有清单合并 allowed_origins，path 指向包装脚本 */
export function mergeManifest(existing: unknown, hostPath: string, extensionIds: string[]): NativeHostManifest {
  const previous = Array.isArray((existing as NativeHostManifest | null)?.allowed_origins)
    ? (existing as NativeHostManifest).allowed_origins.filter((origin) => typeof origin === 'string')
    : []
  const origins = new Set(previous)
  for (const id of extensionIds) origins.add(`chrome-extension://${id}/`)
  return {
    name: NATIVE_HOST_NAME,
    description: 'TinyRobot 浏览器桥接本机组件（@opentiny/webmcp-cli）',
    path: hostPath,
    type: 'stdio',
    allowed_origins: [...origins]
  }
}

/** 读取已有清单：不存在时返回 null；无法读取、无法解析或 allowed_origins 不是数组时抛错，避免覆盖后丢失其他扩展的授权 */
function readExistingManifest(file: string): unknown {
  let text: string
  try {
    text = fs.readFileSync(file, 'utf8')
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw new Error(`无法读取清单 ${file}：${err instanceof Error ? err.message : String(err)}`)
  }
  let parsed: any
  try {
    parsed = JSON.parse(text)
  } catch {
    throw new Error(`清单 ${file} 不是有效的 JSON，未覆盖。请检查或删除该文件后重新安装`)
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) || (parsed.allowed_origins !== undefined && !Array.isArray(parsed.allowed_origins))) {
    throw new Error(`清单 ${file} 的 allowed_origins 不是数组，未覆盖。请检查或删除该文件后重新安装`)
  }
  return parsed
}

function resolveNpmInvocation(): { file: string; args: string[] } {
  const execPath = process.env.npm_execpath
  if (execPath && /np[mx]-cli\.js$/.test(execPath)) {
    return { file: process.execPath, args: [path.join(path.dirname(execPath), 'npm-cli.js')] }
  }
  return { file: process.platform === 'win32' ? 'npm.cmd' : 'npm', args: [] }
}

async function npmInstall(spec: string, prefix: string): Promise<void> {
  fs.mkdirSync(prefix, { recursive: true })
  const npm = resolveNpmInvocation()
  await execa(
    npm.file,
    [...npm.args, 'install', '--prefix', prefix, '--no-audit', '--no-fund', '--omit=dev', '--no-package-lock', spec],
    { stdout: process.stderr, stderr: process.stderr }
  )
}

/** 通知运行中的 host 重启，让浏览器重新拉起包装脚本所指的版本 */
export async function restartRunningHosts(target: RestartTarget): Promise<RestartResult[]> {
  const results: RestartResult[] = []
  let candidates
  try {
    candidates = await discoverHosts()
  } catch (err) {
    return [{ host: '运行中的本机组件', outcome: 'failed', detail: err instanceof Error ? err.message : String(err) }]
  }
  for (const candidate of candidates) {
    if (!target.wrapperChanged && candidate.metadata.hostVersion === target.version) continue
    const host = describeCandidate(candidate)
    let connection: HostConnection | null = null
    try {
      connection = await HostConnection.open(candidate, { name: 'webmcp-cli install' })
      await connection.control('host/restart', { timeoutMs: RESTART_TIMEOUT_MS })
      results.push({ host, outcome: 'restarted' })
    } catch (err) {
      if (err instanceof BridgeError && err.code === BRIDGE_ERROR_CODE.HOST_BUSY) {
        results.push({ host, outcome: 'busy', detail: err.detail })
      } else if (err instanceof BridgeError && err.code === BRIDGE_ERROR_CODE.CONNECTION_LOST) {
        // host 回复后立即退出，连接可能先于响应关闭
        results.push({ host, outcome: 'restarted' })
      } else {
        results.push({ host, outcome: 'failed', detail: err instanceof Error ? err.message : String(err) })
      }
    } finally {
      connection?.close()
    }
  }
  return results
}

export async function runInstall(options: InstallOptions): Promise<InstallReport> {
  if (process.platform === 'win32') {
    throw new Error('Windows 暂不支持 install：注册表清单与 .bat 包装脚本尚未实现')
  }
  const env = options.env ?? process.env
  const snapshotFile = envSnapshotPath()
  const version = packageJson.version
  const report: InstallReport = {
    version,
    wrapperChanged: false,
    manifests: [],
    restarts: [],
    envSnapshot: snapshotFile
  }
  if (options.refreshEnvOnly) {
    if (options.extensionIds.length > 0 || options.userDataDir || options.packageSpec || options.force) {
      throw new Error('--refresh-env 只刷新环境快照，不能与 --extension-id、--user-data-dir、--package、--force 同时使用')
    }
    saveEnvSnapshot(captureEnvSnapshot(env), snapshotFile)
    return { ...report, envOnly: true }
  }

  if (options.extensionIds.length === 0) throw new Error('请用 --extension-id 指定扩展 ID')
  for (const id of options.extensionIds) {
    if (!EXTENSION_ID_PATTERN.test(id)) throw new Error(`扩展 ID 格式不正确: ${id}`)
  }
  // 参数与已有清单都校验通过后才产生副作用
  const manifests = installManifestFiles(options.userDataDir).map((file) => ({ file, existing: readExistingManifest(file) }))
  saveEnvSnapshot(captureEnvSnapshot(env), snapshotFile)

  const root = hostInstallRoot()
  fs.mkdirSync(root, { recursive: true, mode: 0o700 })
  /** 已安装更高版本且未加 --force 时返回该版本；install.json 损坏时报错，--force 才覆盖 */
  const newerInstalled = (): string | undefined => {
    let state: InstallState | null
    try {
      state = readInstallState()
    } catch (err) {
      if (options.force) return undefined
      throw new Error(`${err instanceof Error ? err.message : String(err)}。确认要覆盖时加 --force`)
    }
    return state && compareVersions(state.version, version) > 0 && !options.force ? state.version : undefined
  }
  report.keptNewerVersion = newerInstalled()
  if (!report.keptNewerVersion) {
    const prefix = path.join(root, version)
    const entry = path.join(prefix, 'node_modules', ...PACKAGE_NAME.split('/'), 'dist', 'bin.js')
    if (options.force || !fs.existsSync(entry)) {
      await (options.installPackage ?? npmInstall)(options.packageSpec ?? `${PACKAGE_NAME}@${version}`, prefix)
      if (!fs.existsSync(entry)) throw new Error(`安装后未找到 host 入口: ${entry}`)
    }
    // npm 安装耗时，期间可能有更高版本完成了安装：写入前再比较一次（不消除两个安装器同时通过的窗口）
    report.keptNewerVersion = newerInstalled()
    if (!report.keptNewerVersion) {
      const wrapper = buildWrapper(process.execPath, entry)
      const target = wrapperPath()
      const previous = fs.existsSync(target) ? fs.readFileSync(target, 'utf8') : null
      if (previous !== wrapper) {
        writeFileAtomic(target, wrapper, 0o755)
        report.wrapperChanged = true
      }
      const nextState: InstallState = { version, entry, node: process.execPath, installedAt: new Date().toISOString() }
      writeFileAtomic(statePath(), JSON.stringify(nextState, null, 2), 0o600)
    }
  }
  if (!report.keptNewerVersion) delete report.keptNewerVersion

  for (const { file, existing } of manifests) {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    const manifest = mergeManifest(existing, wrapperPath(), options.extensionIds)
    writeFileAtomic(file, `${JSON.stringify(manifest, null, 2)}\n`)
    report.manifests.push(file)
  }

  report.restarts = await (options.restartHosts ?? restartRunningHosts)({
    version: report.keptNewerVersion ?? version,
    wrapperChanged: report.wrapperChanged
  })
  return report
}

export function formatInstallReport(report: InstallReport): string {
  const lines: string[] = []
  if (report.envOnly) return `已保存终端环境：${report.envSnapshot}`
  if (report.keptNewerVersion) {
    lines.push(
      `已安装更高版本 ${report.keptNewerVersion}，未改动（当前 CLI ${report.version}）。如需降级，加 --force。`
    )
  } else {
    lines.push(`本机组件 ${report.version} 已安装：${wrapperPath()}`)
  }
  for (const file of report.manifests) lines.push(`已写入清单：${file}`)
  lines.push(`已保存终端环境：${report.envSnapshot}`)
  for (const restart of report.restarts) {
    if (restart.outcome === 'restarted') lines.push(`已通知 ${restart.host} 切换到新版本`)
    else if (restart.outcome === 'busy') lines.push(`${restart.host} 正在运行终端、命令或页面请求，新版本将在下次连接时生效`)
    else lines.push(`通知 ${restart.host} 重启失败：${restart.detail}`)
  }
  if (report.manifests.length > 0) lines.push('浏览器扩展会在 30 秒内自动重新检测；也可以在扩展面板点击「重新检测」。')
  return lines.join('\n')
}

/** 进程的命令行；取不到时返回空串 */
function processCommand(pid: number): string {
  try {
    return execFileSync('ps', ['-o', 'command=', '-p', String(pid)], { encoding: 'utf8' }).trim()
  } catch {
    return ''
  }
}

/** doctor：只读检查，不结束旧守护进程 */
export async function runDoctor(options: { userDataDir?: string; session?: ResolvedSession } = {}): Promise<string> {
  const lines: string[] = [`CLI 版本：${packageJson.version}`]

  let state: InstallState | null = null
  let stateError: string | undefined
  try {
    state = readInstallState()
  } catch (err) {
    stateError = err instanceof Error ? err.message : String(err)
  }
  if (stateError) {
    lines.push(`本机组件：${stateError}，请重新执行安装命令并加 --force`)
  } else if (!state) {
    lines.push('本机组件：未安装（请执行扩展面板中的安装命令）')
  } else {
    lines.push(`本机组件：${state.version}（安装于 ${state.installedAt}）`)
    lines.push(`  node：${state.node}${fs.existsSync(state.node) ? '' : '（不存在，请重新执行安装命令）'}`)
    lines.push(`  入口：${state.entry}${fs.existsSync(state.entry) ? '' : '（不存在，请重新执行安装命令）'}`)
    lines.push(`  包装脚本：${wrapperPath()}${fs.existsSync(wrapperPath()) ? '' : '（不存在）'}`)
  }

  const targets = options.userDataDir
    ? [{ browser: '指定的用户数据目录', dataDir: path.resolve(options.userDataDir) }]
    : browserDataDirs()
  lines.push('清单：')
  for (const { browser, dataDir } of targets) {
    const file = manifestFile(dataDir)
    let manifest: NativeHostManifest | null
    try {
      manifest = readExistingManifest(file) as NativeHostManifest | null
    } catch (err) {
      lines.push(`  ${browser}：${err instanceof Error ? err.message : String(err)}`)
      continue
    }
    if (!manifest) {
      lines.push(`  ${browser}：无（${file}）`)
      continue
    }
    const pathNote = manifest.path === wrapperPath() ? '' : `（path 指向 ${manifest.path}，与包装脚本不一致）`
    lines.push(`  ${browser}：${file}${pathNote}`)
    lines.push(`    allowed_origins：${(manifest.allowed_origins ?? []).join(', ') || '无'}`)
  }

  const snapshot = loadEnvSnapshot()
  lines.push(`终端环境快照：${snapshot ? `保存于 ${snapshot.savedAt}` : '未保存'}`)

  try {
    const hosts = await discoverHosts()
    if (hosts.length === 0) lines.push('运行中的本机组件：无（浏览器未打开或扩展的 CLI 桥接插件未启用）')
    else {
      lines.push('运行中的本机组件：')
      for (const host of hosts) lines.push(`  - ${describeCandidate(host)}，host ${host.metadata.hostVersion}`)
    }
  } catch (err) {
    lines.push(`运行中的本机组件：${err instanceof Error ? err.message : String(err)}`)
  }

  if (options.session) {
    const { session, source } = options.session
    lines.push(session ? `当前会话：${session}（来自 ${source}）` : '当前会话：无，归入共享会话（可用 --session 或 WEBMCP_SESSION 指定）')
  }

  const legacyPidFile = path.join(robotWxtHome(), 'daemon.pid')
  const legacyPid = parseInt(fs.existsSync(legacyPidFile) ? fs.readFileSync(legacyPidFile, 'utf8').trim() : '', 10)
  if (isProcessAlive(legacyPid)) {
    // PID 文件可能在重启后残留，PID 已被其他进程复用：按命令行确认是旧守护进程才建议结束
    if (/--mode wxt (daemon|server)\b/.test(processCommand(legacyPid))) {
      lines.push(`旧版 WebSocket 守护进程仍在运行（PID ${legacyPid}），已不再使用，可执行 kill ${legacyPid} 停止`)
    } else {
      lines.push(`旧版守护进程的 PID 文件已过期（PID ${legacyPid} 不是守护进程），可删除 ${legacyPidFile}`)
    }
  }
  return lines.join('\n')
}

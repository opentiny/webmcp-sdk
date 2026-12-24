import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { execa } from 'execa'
import { afterEach, describe, expect, it } from 'vitest'

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const binPath = path.join(packageRoot, 'src', 'bin.ts')
const tempDirs: string[] = []

/** 在隔离的 HOME 下运行 `webmcp-cli --mode wxt ...`：不会读写真实的浏览器清单、安装目录与日志 */
async function runWxt(args: string[], env: Record<string, string> = {}, files: Record<string, string> = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'wcli-'))
  tempDirs.push(home)
  for (const [name, content] of Object.entries(files)) {
    const file = path.join(home, '.robot-wxt', name)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, content)
  }
  const result = await execa(process.execPath, ['--import', 'tsx', binPath, '--mode', 'wxt', ...args], {
    cwd: packageRoot,
    reject: false,
    timeout: 15_000,
    stdin: 'ignore',
    env: {
      HOME: home,
      ROBOT_WXT_HOME: path.join(home, '.robot-wxt'),
      WEBMCP_WORKSPACE: path.join(home, 'workspace'),
      WEBMCP_BROWSER: '',
      WEBMCP_SESSION: '',
      CODEX_THREAD_ID: '',
      CLAUDE_CODE_SESSION_ID: '',
      DSH_SESSION_ID: '',
      ...env
    }
  })
  return { ...result, home }
}

/** 目录下所有文件的内容拼接，用于确认凭据没有落盘 */
function readAllFiles(dir: string): string {
  if (!fs.existsSync(dir)) return ''
  return fs
    .readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => fs.readFileSync(path.join(entry.parentPath, entry.name), 'utf8'))
    .join('\n')
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

describe('WXT 模式已移除的选项', () => {
  it('复现：agent run 末尾的 --token 值被当成子代理指令；应报选项已移除', async () => {
    const result = await runWxt(['agent', 'run', '读取页面', '--token', 'sentinel-secret'])
    expect(result.exitCode).not.toBe(0)
    expect(result.stderr).toContain('--token')
    expect(result.stderr).toContain('已移除')
    expect(result.stdout + result.stderr).not.toContain('sentinel-secret')
  })

  it('复现：--token=<值> 写在命令前时，连接失败的错误输出与日志带出凭据；应只提示选项名', async () => {
    const result = await runWxt(['--token=sentinel-secret', 'state'])
    expect(result.exitCode).not.toBe(0)
    expect(result.stderr).toContain('已移除')
    expect(result.stdout + result.stderr).not.toContain('sentinel-secret')
    expect(readAllFiles(result.home)).not.toContain('sentinel-secret')
  })

  it('mcp --token 立即失败，stdout 不输出内容', async () => {
    const result = await runWxt(['mcp', '--token', 'sentinel-secret'])
    expect(result.timedOut).toBe(false)
    expect(result.exitCode).not.toBe(0)
    expect(result.stdout).toBe('')
    expect(result.stderr).toContain('--token')
  })

  it('--ws-port 同样报已移除，且不写安装目录', async () => {
    const result = await runWxt(['doctor', '--ws-port', '18999'])
    expect(result.exitCode).not.toBe(0)
    expect(result.stderr).toContain('--ws-port')
    expect(fs.existsSync(path.join(result.home, '.robot-wxt'))).toBe(false)
  })
})

describe('旧版扩展用户的升级提示', () => {
  it.each([
    ['token set', ['token', 'set', 'sentinel-secret']],
    ['--token', ['mcp', '--token', 'sentinel-secret']]
  ])('复现：旧版扩展面板只提供 %s，CLI 却只提示去面板复制安装命令；应给出升级扩展或改用 0.1 的办法', async (_name, args) => {
    const result = await runWxt(args)
    expect(result.exitCode).not.toBe(0)
    expect(result.stderr).toContain('升级扩展')
    expect(result.stderr).toContain('@opentiny/webmcp-cli@0.1')
    expect(result.stdout + result.stderr).not.toContain('sentinel-secret')
  })

  it('复现：只用过旧版 CLI 时 -32063 让用户检查浏览器；应提示升级扩展或改用 0.1', async () => {
    const result = await runWxt(['state'], {}, { 'bridge-token': 'sentinel-secret' })
    expect(result.exitCode).not.toBe(0)
    expect(result.stderr).toContain('-32063')
    expect(result.stderr).toContain('@opentiny/webmcp-cli@0.1')
    expect(result.stdout + result.stderr).not.toContain('sentinel-secret')
  })

  it.each([
    ['没有旧版文件', {}],
    ['已安装本机组件', { 'bridge-token': 'old', 'host/install.json': '{"version":"0.2.0"}' }]
  ])('%s时 -32063 不提示改用旧版 CLI', async (_name, files) => {
    const result = await runWxt(['state'], {}, files)
    expect(result.stderr).toContain('-32063')
    expect(result.stderr).toContain('请确认浏览器已打开')
    expect(result.stderr).not.toContain('webmcp-cli@0.1')
  })
})

describe('WXT 命令参数在连接浏览器之前校验', () => {
  it('复现：没有浏览器时 run 的未知选项被「浏览器未连接」掩盖；应先报参数错误', async () => {
    const result = await runWxt(['run', 'page-agent-tool', '--tabs', '5', '{"action":"click","index":1}'])
    expect(result.exitCode).not.toBe(0)
    expect(result.stderr).toContain('未知选项 --tabs')
    expect(result.stderr).not.toContain('-32063')
  })

  it('复现：agent run 的多余位置参数覆盖指令；应先报参数错误', async () => {
    const result = await runWxt(['agent', 'run', '读取页面', '另一个参数'])
    expect(result.exitCode).not.toBe(0)
    expect(result.stderr).toContain('多余的参数')
    expect(result.stderr).not.toContain('-32063')
  })

  it('复现：state --tab 用了 bin.ts 中同名的旧 parseTabId，非数字的 Tab ID 没有被拒绝；应先报参数错误', async () => {
    const result = await runWxt(['state', '--tab', '12abc'])
    expect(result.exitCode).not.toBe(0)
    expect(result.stderr).toContain('--tab 需要数字 Tab ID')
    expect(result.stderr).not.toContain('-32063')
  })

  it('复现：--browser= 回退到 WEBMCP_BROWSER；应报值不能为空', async () => {
    const result = await runWxt(['--browser=', 'state'], { WEBMCP_BROWSER: 'edge' })
    expect(result.exitCode).not.toBe(0)
    expect(result.stderr).toContain('--browser 的值不能为空')
  })

  it.each([
    ['install', ['install', '--user-data-dir', '--browser', 'edge', 'udd', '--extension-id', 'a'.repeat(32)], '--user-data-dir'],
    ['install', ['install', '--extension-id', '--session', 'task-a', 'a'.repeat(32)], '--extension-id'],
    ['doctor', ['doctor', '--user-data-dir', '--session=task-a', 'udd'], '--user-data-dir'],
    ['state', ['state', '--tab', '--browser', 'edge', '12'], '--tab'],
    ['run', ['run', 'page-agent-tool', '--tab', '--session', 'task-a', '12', '{}'], '--tab'],
    ['agent run', ['agent', 'run', '读取页面', '--max-steps', '--browser', 'edge', '5'], '--max-steps'],
    ['--mode 夹在中间', ['state', '--tab', '--mode', 'wxt', '12'], '--tab']
  ])('复现：%s 的选项缺值、后面紧跟全局选项时，先取走全局选项再把其后的参数当成值；应报缺少值', async (_name, args, option) => {
    const result = await runWxt(args)
    expect(result.exitCode).not.toBe(0)
    expect(result.stderr).toContain(`${option} 需要一个值`)
    expect(result.stderr).not.toContain('-32063')
    expect(fs.existsSync(path.join(result.home, '.robot-wxt'))).toBe(false)
  })

  it('复现：mcp --agent --agent 照常启动 MCP server；应报选项只能指定一次', async () => {
    const result = await runWxt(['mcp', '--agent', '--agent'])
    expect(result.timedOut).toBe(false)
    expect(result.exitCode).not.toBe(0)
    expect(result.stdout).toBe('')
    expect(result.stderr).toContain('--agent 只能指定一次')
  })

  it('mcp 与 doctor 的未知选项报错，不启动 MCP server、不写安装目录', async () => {
    const mcp = await runWxt(['mcp', '--agnet'])
    expect(mcp.timedOut).toBe(false)
    expect(mcp.exitCode).not.toBe(0)
    expect(mcp.stdout).toBe('')
    expect(mcp.stderr).toContain('未知选项 --agnet')

    const doctor = await runWxt(['doctor', '--user-data-dir'])
    expect(doctor.exitCode).not.toBe(0)
    expect(doctor.stderr).toContain('--user-data-dir 需要一个值')
  })
})

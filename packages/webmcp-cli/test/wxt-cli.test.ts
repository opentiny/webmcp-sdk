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
async function runWxt(args: string[], env: Record<string, string> = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'wcli-'))
  tempDirs.push(home)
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

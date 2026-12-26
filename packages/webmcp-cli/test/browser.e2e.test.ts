/**
 * webmcp-cli 浏览器 E2E：自启动 headless Chrome，走真实 CLI 命令。
 * 依赖：已执行 `pnpm build`；CI 可通过 CHROME_PATH 指定 Chrome。
 */
import { spawnSync } from 'child_process'
import { existsSync, mkdtempSync, rmSync, readFileSync, readdirSync } from 'fs'
import http from 'http'
import os from 'os'
import path from 'path'
import { fileURLToPath } from 'url'
import puppeteer from 'puppeteer-core'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const pkgRoot = path.resolve(__dirname, '..')
const binPath = path.join(pkgRoot, 'dist', 'bin.js')
const injectPath = path.join(pkgRoot, 'dist', 'inject-bundle.js')

interface WebmcpTool {
  name?: string
  description?: string
}

interface CliResult {
  success?: boolean
  url?: string
  title?: string
  tabid?: string
  webmcpTools?: WebmcpTool[]
  content?: Array<{ type?: string; text?: string }> | unknown
  text?: string
  error?: unknown
  [key: string]: unknown
}

/** 从混有 CDP 日志的 stdout 中提取第一个顶层 JSON 对象（CLI 结果；勿取 tabs 内嵌对象） */
function extractJson(stdout: string): CliResult {
  const text = String(stdout || '')
  for (let i = 0; i < text.length; i++) {
    if (text[i] !== '{') continue
    if (i > 0 && text[i - 1] !== '\n' && text[i - 1] !== '\r' && !/\s/.test(text[i - 1])) {
      continue
    }
    let depth = 0
    let inString = false
    let escape = false
    for (let j = i; j < text.length; j++) {
      const ch = text[j]
      if (inString) {
        if (escape) escape = false
        else if (ch === '\\') escape = true
        else if (ch === '"') inString = false
        continue
      }
      if (ch === '"') {
        inString = true
        continue
      }
      if (ch === '{') depth++
      else if (ch === '}') {
        depth--
        if (depth === 0) {
          const slice = text.slice(i, j + 1)
          try {
            return JSON.parse(slice) as CliResult
          } catch {
            break
          }
        }
      }
    }
  }
  throw new Error(`stdout 中未找到合法 JSON：\n${text.slice(-800)}`)
}

function httpGet(url: string, timeoutMs = 1500): Promise<string> {
  return new Promise((resolve, reject) => {
    const req = http.get(url, { timeout: timeoutMs }, (res) => {
      let data = ''
      res.on('data', (chunk: Buffer) => {
        data += chunk.toString()
      })
      res.on('end', () => resolve(data))
    })
    req.on('error', reject)
    req.on('timeout', () => {
      req.destroy()
      reject(new Error('request timeout'))
    })
  })
}

describe('webmcp-cli browser e2e', () => {
  const workspace = mkdtempSync(path.join(os.tmpdir(), 'webmcp-cli-e2e-'))
  const cdpPort = 9300 + Math.floor(Math.random() * 400)
  const cliEnv = {
    ...process.env,
    WEBMCP_WORKSPACE: workspace,
    WEBMCP_CDP_PORT: String(cdpPort),
    WEBMCP_HEADLESS: '1'
  }

  let openedTabId = ''

  function runCli(args: string[], timeoutMs = 90_000): { stdout: string; stderr: string; json: CliResult } {
    const result = spawnSync(process.execPath, [binPath, ...args], {
      env: cliEnv,
      encoding: 'utf-8',
      timeout: timeoutMs,
      maxBuffer: 10 * 1024 * 1024
    })
    const stdout = result.stdout || ''
    const stderr = result.stderr || ''
    if (result.error) {
      throw result.error
    }
    if (result.status !== 0) {
      throw new Error(`exit ${result.status}\nstdout:\n${stdout.slice(-1500)}\nstderr:\n${stderr.slice(-1500)}`)
    }
    return { stdout, stderr, json: extractJson(stdout) }
  }

  beforeAll(() => {
    if (!existsSync(binPath) || !existsSync(injectPath)) {
      throw new Error('缺少 dist/bin.js 或 dist/inject-bundle.js，请先执行 pnpm build')
    }
  })

  afterAll(async () => {
    const bases = [`http://127.0.0.1:${cdpPort}`, `http://[::1]:${cdpPort}`, `http://localhost:${cdpPort}`]
    for (const base of bases) {
      try {
        await httpGet(`${base}/json/version`, 800)
        const browser = await puppeteer.connect({ browserURL: base, defaultViewport: null })
        await browser.close()
        break
      } catch {
        // try next
      }
    }
    try {
      rmSync(workspace, { recursive: true, force: true })
    } catch {
      // ignore
    }
  })

  it('tabs open example.com', () => {
    const { json } = runCli(['tabs', 'open', 'https://example.com'])
    expect(json.success).toBe(true)
    expect(String(json.url || '')).toContain('example.com')
    expect(typeof json.tabid).toBe('string')
    openedTabId = json.tabid as string
  })

  it('state includes page-agent-tool', () => {
    expect(openedTabId).toBeTruthy()
    const { json } = runCli(['state', '-t', openedTabId])
    const tools = Array.isArray(json.webmcpTools) ? json.webmcpTools : []
    const names = tools.map((t) => t.name)
    expect(names).toContain('page-agent-tool')
    expect(String(json.url || '')).toContain('example.com')
  })

  it('run page-agent-tool browserState', () => {
    expect(openedTabId).toBeTruthy()
    const { json } = runCli([
      'run',
      'page-agent-tool',
      JSON.stringify({ action: 'browserState', responseMode: 'full' }),
      '-t',
      openedTabId
    ])
    expect(json.error).toBeUndefined()
    const content = json.content
    const hasArrayContent = Array.isArray(content) && content.length > 0
    const text = hasArrayContent ? content[0]?.text : typeof json.text === 'string' ? json.text : undefined
    const looksLikeBrowserState =
      typeof text === 'string' &&
      ((text.trim().startsWith('{') && text.includes('"url"')) || text.includes('浏览器状态'))
    expect(hasArrayContent || looksLikeBrowserState).toBe(true)
  })

  it('复现：page-agent-tool 的批处理参数及解析错误不写入持久日志', () => {
    // 复现：抛错脚本不能仅打印异常后以 0 退出。
    const script = JSON.stringify({ action: 'executeJavascript', script: 'throw new Error("x")' })
    const thrown = spawnSync(process.execPath, [binPath, 'run', 'page-agent-tool', script, '-t', openedTabId], {
      env: cliEnv,
      encoding: 'utf-8',
      timeout: 30_000
    })
    expect(thrown.status).toBe(1)
    expect(extractJson(thrown.stdout)).toMatchObject({ isError: true, error: expect.stringContaining('x') })
    const secret = 'log-marker-590'
    // 复现：失败回执保留在 stdout，同时 shell 必须收到非零退出码。
    const args = JSON.stringify({ action: 'batch', steps: [{ action: 'fill', index: 9999, text: secret }] })
    const failed = spawnSync(process.execPath, [binPath, 'run', 'page-agent-tool', args, '-t', openedTabId], {
      env: cliEnv,
      encoding: 'utf-8',
      timeout: 30_000
    })
    expect(failed.status).toBe(1)
    expect(extractJson(failed.stdout)).toMatchObject({ isError: true, errorCode: 'REF_NOT_PRESENTED' })
    expect(() => runCli(['run', 'page-agent-tool', '{' + secret])).toThrow()
    // 复现：WXT 在解析错误时也不得持久化原始参数或异常。
    expect(() => runCli(['--mode', 'wxt', 'run', 'page-agent-tool', secret])).toThrow()
    const dir = path.join(workspace, 'logs')
    const logs = readdirSync(dir)
      .map((name) => readFileSync(path.join(dir, name), 'utf8'))
      .join('')
    expect(logs).toContain('page-agent-tool')
    expect(logs).toContain('COMMAND: wxt:run')
    expect(logs).not.toContain(secret)
  })

  it('工具执行期间页面跳转：说明跳转地址与没有收到返回结果，不写执行完成', () => {
    expect(openedTabId).toBeTruthy()
    const args = { action: 'executeJavascript', script: "location.href = '/?left=1'; await new Promise(() => {})" }
    const { json } = runCli(['run', 'page-agent-tool', JSON.stringify(args), '-t', openedTabId])
    expect(json.navigatedTo).toBe('https://example.com/?left=1')
    expect(json.message).toBe(
      '工具 page-agent-tool 执行期间页面跳转到 https://example.com/?left=1，没有收到工具的返回结果，新页面的内容未检查'
    )
  })
})

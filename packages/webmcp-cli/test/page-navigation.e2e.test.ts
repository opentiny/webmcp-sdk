/**
 * 动作触发整页跳转时，page-agent-tool 在旧页面离开前返回结果。
 * 使用真实 Chrome：jsdom 没有 Navigation API，也不会把页面放入往返缓存（bfcache）。
 * 页面把工具结果写入 sessionStorage，跳转后从新页面读取，不依赖 CDP 的执行上下文。
 */
import { existsSync, readFileSync } from 'fs'
import http from 'http'
import type { AddressInfo } from 'net'
import path from 'path'
import { fileURLToPath } from 'url'
import puppeteer, { type Browser, type Page } from 'puppeteer-core'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const injectPath = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../dist/inject-bundle.js')
const RESPONSE_DELAY_MS = 1500
const LEFT_TEXT = '点击已执行，当前页面随后离开，跳转目标 '

const scenarios: Record<string, string> = {
  link: '<a href="/target">go</a>',
  replaceState: `<a href="/target" onclick="setTimeout(() => history.replaceState(null, '', '/target'), 150)">go</a>`,
  samePost: `<form method="post" onsubmit="setTimeout(() => history.replaceState({ a: 1 }, ''), 150)"><button>go</button></form>`,
  cancelled: '<a href="/target" onclick="setTimeout(() => window.stop(), 300)">go</a>',
  pushState: `<button onclick="history.pushState(null, '', '/pushed')">go</button>`
}
// 页面的 navigate 监听器在点击时才注册，晚于工具的监听器；表单提交时，两个监听器之间会执行微任务
const intercept = (options: string) => `navigation.addEventListener('navigate', (e) => e.intercept(${options}), { once: true })`
const wait = (then: string) => `() => new Promise((resolve, reject) => setTimeout(${then}, 200))`
scenarios.interceptLink = `<a href="/target" onclick="${intercept(`{ handler: ${wait('resolve')} }`)}">go</a>`
scenarios.interceptForm = `<form method="post" action="/target" onsubmit="${intercept(`{ handler: ${wait('resolve')} }`)}"><button>go</button></form>`
scenarios.interceptRejected = `<form method="post" action="/target" onsubmit="${intercept(`{ handler: ${wait('reject')} }`)}"><button>go</button></form>`

function chromePath(): string {
  const found = [
    process.env.CHROME_PATH,
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/usr/bin/google-chrome',
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'
  ].find((p) => p && existsSync(p))
  if (!found) throw new Error('未找到 Chrome，请通过 CHROME_PATH 指定')
  return found
}

describe.each([
  { bfcache: true, args: [] },
  { bfcache: false, args: ['--disable-features=BackForwardCache'] }
])('点击触发页面跳转（bfcache=$bfcache）', ({ bfcache, args }) => {
  let server: http.Server
  let browser: Browser
  let origin = ''

  beforeAll(async () => {
    if (!existsSync(injectPath)) throw new Error('缺少 dist/inject-bundle.js，请先执行 pnpm build')
    const bundle = readFileSync(injectPath)
    server = http.createServer((req, res) => {
      const url = new URL(req.url!, 'http://localhost')
      if (url.pathname === '/inject.js') return void res.end(bundle)
      const slow = url.pathname === '/target' || req.method === 'POST'
      setTimeout(
        () => {
          const scenario = scenarios[url.searchParams.get('case') ?? '']
          res.setHeader('content-type', 'text/html; charset=utf-8')
          res.end(
            slow
              ? '<h1 id="new">new page</h1>'
              : `<h1>old page</h1>${scenario}<script src="/inject.js"></script>
                 <script>addEventListener('pagehide', (e) => sessionStorage.setItem('persisted', e.persisted))</script>`
          )
        },
        slow ? RESPONSE_DELAY_MS : 0
      )
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
    browser = await puppeteer.launch({ executablePath: chromePath(), headless: true, args: ['--no-sandbox', ...args] })
  })

  afterAll(async () => {
    await browser?.close()
    server?.closeAllConnections()
    server?.close()
  })

  async function open(scenario: string): Promise<Page> {
    const page = await browser.newPage()
    await page.goto(`${origin}/list?case=${scenario}`)
    await page.waitForFunction('document.modelContext?.getTools')
    return page
  }

  /** 点击页面上唯一的链接或按钮；工具返回后，结果与耗时写入 sessionStorage */
  async function click(page: Page) {
    await page.evaluate(async () => {
      const ctx = (document as any).modelContext
      const tool = (await ctx.getTools()).find((t: any) => t.name === 'page-agent-tool')
      const call = async (args: object) => {
        const raw = await ctx.executeTool(tool, JSON.stringify(args))
        return (typeof raw === 'string' ? JSON.parse(raw) : raw).content[0].text as string
      }
      const state = await call({ action: 'browserState' })
      const index = Number(/(?:link|button)[^\n]*?#(\d+)/.exec(JSON.parse(state).content)![1])
      sessionStorage.clear()
      const started = Date.now()
      setTimeout(async () => {
        const text = await call({ action: 'click', index })
        sessionStorage.setItem('result', JSON.stringify({ text, elapsed: Date.now() - started }))
      })
    })
  }

  const readResult = (page: Page) =>
    page.evaluate(() => JSON.parse(sessionStorage.getItem('result') ?? 'null') as { text: string; elapsed: number } | null)

  it.each(['link', 'replaceState', 'samePost'])(
    '复现：%s 触发整页跳转；步骤 click；期望旧页面离开时说明点击已执行与跳转目标，不返回旧页面状态，也不丢失结果',
    async (scenario) => {
      const page = await open(scenario)
      await click(page)
      await page.waitForSelector('#new', { timeout: 15_000 })
      const result = await readResult(page)
      expect(result?.text).toContain(LEFT_TEXT)
      expect(result?.elapsed).toBeGreaterThanOrEqual(RESPONSE_DELAY_MS - 100)
      // 普通链接跳转后旧页面应进入 bfcache，否则没有测到冻结的情况
      if (scenario === 'link') expect(await page.evaluate(() => sessionStorage.getItem('persisted'))).toBe(String(bfcache))
      await page.close()
    }
  )

  it.runIf(bfcache)('后退恢复旧页面后，工具可以继续使用，并返回全量页面状态', async () => {
    const page = await open('link')
    await click(page)
    await page.waitForSelector('#new', { timeout: 15_000 })
    await page.evaluate(() => void setTimeout(() => history.back()))
    await page.waitForSelector('a[href="/target"]', { timeout: 15_000 })
    const state = await page.evaluate(async () => {
      const ctx = (document as any).modelContext
      const tool = (await ctx.getTools()).find((t: any) => t.name === 'page-agent-tool')
      const raw = await ctx.executeTool(tool, '{"action":"browserState","responseMode":"diff"}')
      return JSON.parse((typeof raw === 'string' ? JSON.parse(raw) : raw).content[0].text)
    })
    expect(state.kind).toBe('full')
    expect(state.content).toContain('old page')
    await page.close()
  })

  it.each(['interceptLink', 'interceptForm', 'interceptRejected', 'pushState', 'cancelled'])(
    '%s 不会离开当前页面：返回当前页面状态，不等到 8 秒上限',
    async (scenario) => {
      const page = await open(scenario)
      await click(page)
      await page.waitForFunction(() => sessionStorage.getItem('result'), { timeout: 15_000 })
      const result = await readResult(page)
      const state = JSON.parse(result!.text) as { content?: string; waitResult?: string }
      expect(state.content).toBeTruthy()
      expect(state.waitResult).toBeUndefined()
      expect(result!.elapsed).toBeLessThan(4000)
      await page.close()
    }
  )
})

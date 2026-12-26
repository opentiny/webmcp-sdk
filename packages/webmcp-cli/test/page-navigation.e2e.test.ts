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
  pushState: `<button onclick="history.pushState(null, '', '/pushed')">go</button>`,
  // 工具注册监听之前，页面的 navigate 监听器已经取消跳转
  cancelledEarly: `<a href="/target">go</a><script>navigation.addEventListener('navigate', () => window.stop(), { once: true })</script>`,
  // 工具注册监听之前，页面的 navigate 监听器已经改跳其他页面
  redirected: `<a href="/other">go</a><script>navigation.addEventListener('navigate', () => (location.href = '/target'), { once: true })</script>`,
  // 点击通知被页面拦截，新页面立即返回
  intercepted: `<button>go</button><script>
    document.addEventListener('click', (e) => { e.stopImmediatePropagation(); location.href = '/fast' }, true)
  </script>`,
  // 页面记录收到的事件，保存在旧页面的内存中，从 bfcache 恢复后可以读取
  recorded: `<button>go</button><input aria-label="name"><script>
    window.events = []
    for (const type of ['pointerdown', 'click', 'input', 'change', 'wheel'])
      document.addEventListener(type, () => events.push(type), true)
    addEventListener('pageshow', (e) => (window.restored = e.persisted))
  </script>`
}
// 页面的 navigate 监听器在点击时才注册，晚于工具的监听器；表单提交时，两个监听器之间会执行微任务
const intercept = (options: string) => `navigation.addEventListener('navigate', (e) => e.intercept(${options}), { once: true })`
const wait = (then: string) => `() => new Promise((resolve, reject) => setTimeout(${then}, 200))`
// 路由守卫：取消整页跳转后异步切换路由；等待接口后才调用 preventDefault() 时已不能取消
const guard = (body: string) => `<a href="/target" onclick="navigation.addEventListener('navigate', (e) => { ${body} }, { once: true })">go</a>`
scenarios.guardPushState = guard(`e.preventDefault(); Promise.resolve().then(() => history.pushState(null, '', '/login'))`)
scenarios.guardTooLate = guard(`setTimeout(() => { e.preventDefault(); history.pushState(null, '', '/login') }, 50)`)
// 表单提交在监听器之间执行微任务；页面在下一个任务中切换路由
scenarios.guardForm = `<form method="post" action="/target" onsubmit="navigation.addEventListener('navigate', (e) => { e.preventDefault(); setTimeout(() => history.pushState(null, '', '/login')) }, { once: true })"><button>go</button></form>`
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
      if (url.pathname === '/fast') return void res.end('<h1 id="new">new page</h1>')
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

  it.each(['link', 'replaceState', 'samePost', 'redirected', 'guardTooLate'])(
    '复现：%s 触发整页跳转；步骤 click；期望旧页面离开时说明点击已执行与跳转目标，不返回旧页面状态，也不丢失结果',
    async (scenario) => {
      const page = await open(scenario)
      await click(page)
      await page.waitForSelector('#new', { timeout: 15_000 })
      const result = await readResult(page)
      expect(result?.text).toContain(LEFT_TEXT)
      if (scenario === 'redirected') expect(result?.text).toContain(`${LEFT_TEXT}/target`)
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

  it('复现：页面拦截 click 事件并跳转；步骤 click；期望说明点击已执行，不说尚未执行', async () => {
    const page = await open('intercepted')
    await click(page)
    await page.waitForSelector('#new', { timeout: 15_000 })
    expect((await readResult(page))?.text).toContain('点击已执行')
    await page.close()
  })

  /**
   * 执行动作，100 毫秒后离开，再后退恢复旧页面，返回旧页面收到的事件。
   * 浏览器可能在冻结后淘汰旧页面，此时后退会重新加载，没有测到恢复的情况，需要重试。
   */
  async function eventsAfterRestore(role: string, args: object) {
    for (let attempt = 0; attempt < 3; attempt++) {
      const page = await open('recorded')
      await page.evaluate(
        async (role, args) => {
          const ctx = (document as any).modelContext
          const tool = (await ctx.getTools()).find((t: any) => t.name === 'page-agent-tool')
          const raw = await ctx.executeTool(tool, '{"action":"browserState"}')
          const state = JSON.parse((typeof raw === 'string' ? JSON.parse(raw) : raw).content[0].text)
          const index = Number(new RegExp(`${role}[^\\n]*?#(\\d+)`).exec(state.content)?.[1])
          if (role && Number.isNaN(index)) throw new Error(`没有找到 ${role} 的编号`)
          setTimeout(() => {
            void ctx.executeTool(tool, JSON.stringify(role ? { ...args, index } : args))
            setTimeout(() => (location.href = '/fast'), 100)
          })
        },
        role,
        args
      )
      await page.waitForSelector('#new', { timeout: 15_000 })
      await page.evaluate(() => void setTimeout(() => history.back()))
      await page.waitForSelector('input', { timeout: 15_000 })
      // 超过 scroll 等待滚动结束的 2 秒
      await new Promise((resolve) => setTimeout(resolve, 2500))
      const result = await page.evaluate(() => ({
        restored: (window as any).restored as boolean,
        events: (window as any).events as string[],
        value: document.querySelector('input')!.value,
        maskVisible: !!document.querySelector('.webmcp-page-agent-wrapper.visible')
      }))
      await page.close()
      if (result.restored) return result
    }
    throw new Error('旧页面 3 次都没有从 bfcache 恢复')
  }

  it.runIf(bfcache).each([
    ['click', 'button', { action: 'click' }],
    ['fill', 'textbox', { action: 'fill', text: 'abc' }],
    ['scroll', '', { action: 'scroll', down: true }],
    ['executeJavascript', '', { action: 'executeJavascript', script: 'new Promise(() => {})' }]
  ])('复现：%s 执行中离开，后退恢复旧页面；期望旧动作不再操作页面，遮罩消失', async (_name, role, args) => {
    const result = await eventsAfterRestore(role, args)
    expect(result).toEqual({ restored: true, events: [], value: '', maskVisible: false })
  })

  it.each(['interceptLink', 'interceptForm', 'interceptRejected', 'pushState', 'cancelled', 'cancelledEarly', 'guardPushState', 'guardForm'])(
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

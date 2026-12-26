/** Real Chromium + local HTTP requests; build the SDK before running. */
import { getDefaultBrowserPath } from '../src/browser'
import { createServer, type Server } from 'node:http'
import { writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { build } from 'esbuild'
import puppeteer, { type Browser, type Page } from 'puppeteer-core'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
let browser: Browser, server: Server, origin: string, page: Page
const fixture = `<!doctype html><body>${Array.from({ length: 5 }, (_, i) => `<input aria-label="字段${i}">`).join('')}
<select aria-label="地区"><option>A</option><option>B</option></select><select aria-label="机房"><option>A1</option></select>
<button id="load">加载</button><p id="result"></p><button id="save"><span>保存</span></button>
<script>
const region=document.querySelectorAll('select')[0],zone=document.querySelectorAll('select')[1];
region.onchange=()=>{zone.setAttribute('aria-busy','true');setTimeout(()=>{zone.innerHTML='<option>'+region.value+'1</option><option>'+region.value+'2</option>';zone.removeAttribute('aria-busy')},70)};
document.querySelector('#load').onclick=()=>{document.querySelector('#result').setAttribute('aria-busy','true');setTimeout(async()=>{await (await fetch('/api')).text();document.querySelector('#result').textContent='请求完成';document.querySelector('#result').removeAttribute('aria-busy')},300)};
</script>`
async function register(mode = 'fast') {
  await page.evaluate((mode) => {
    const sdk = (window as any).WebMCPSDK
    sdk.initializeBuiltinWebMCP()
    const ctx = (document as any).modelContext,
      original = ctx.registerTool.bind(ctx)
    ctx.registerTool = (tool: any, options: any) => {
      ;(window as any).runTool = tool.execute
      return original(tool, options)
    }
    ;(window as any).toolHandle = sdk.registerPageAgentTool(mode ? { executionMode: mode } : {})
    ctx.registerTool = original
  }, mode)
}
async function call(args: any) {
  return page.evaluate(async (args) => {
    const result = await (window as any).runTool(args)
    return { ...result, snapshot: JSON.parse(result.content[0].text) }
  }, args)
}
const index = (state: any, name: string) =>
  Number(
    state.content
      .split('\n')
      .find((line: string) => line.includes(`"${name}"`))
      .match(/#(\d+)/)[1]
  )
beforeAll(async () => {
  server = createServer((req, res) => {
    if (req.url === '/slow') {
      const timer = setTimeout(() => res.end('slow done'), 3500)
      timer.unref()
      return
    }
    if (req.url === '/api') {
      setTimeout(() => res.end('done'), 80)
      return
    }
    res.setHeader('content-type', 'text/html; charset=utf-8')
    res.end(fixture)
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  origin = `http://127.0.0.1:${(server.address() as any).port}`
  const installed = getDefaultBrowserPath()
  if (!installed) throw new Error('未找到 Chrome、Chromium 或 Edge，请设置 CHROME_PATH')
  browser = await puppeteer.launch({
    executablePath: installed.path,
    headless: true,
    args: ['--no-sandbox']
  })
  page = await browser.newPage()
  await page.goto(origin)
  await page.addScriptTag({ path: resolve('../next-sdk/dist/runtime.js') })
})
afterAll(async () => {
  await browser?.close()
  await new Promise<void>((resolve) => server?.close(() => resolve()))
})
describe('batch + fast 真实浏览器', () => {
  it('三模式预热 2 次 + 采样 10 次，验证字段值、rev 与性能目标', async () => {
    const results: Record<string, number[]> = {}
    for (const mode of ['simulated', 'fast', 'batch']) {
      await register(mode === 'simulated' ? mode : 'fast')
      const measurements: number[] = []
      for (let i = 0; i < 12; i++) {
        const state = (await call({ action: 'browserState', responseMode: 'full' })).snapshot
        const steps = Array.from({ length: 5 }, (_, field) => ({
          action: 'fill',
          index: index(state, `字段${field}`),
          text: `run${i}-${field}`
        }))
        const result = await page.evaluate(
          async ({ steps, mode }) => {
            const start = performance.now()
            let output: any
            if (mode === 'batch') output = await (window as any).runTool({ action: 'batch', steps })
            else for (const step of steps) output = await (window as any).runTool(step)
            return {
              elapsed: performance.now() - start,
              output,
              values: Array.from(document.querySelectorAll('input')).map((el) => el.value)
            }
          },
          { steps, mode }
        )
        expect(result.output.isError).toBeUndefined()
        expect(result.values).toEqual(steps.map((step) => step.text))
        expect(JSON.parse(result.output.content[0].text).rev).toBe(state.rev + (mode === 'batch' ? 1 : 5))
        if (i >= 2) measurements.push(result.elapsed)
      }
      results[mode] = measurements
    }
    const pure = await build({
      entryPoints: [resolve('../next-sdk/page-tools/utils/fast-actions.ts')],
      bundle: true,
      write: false,
      format: 'iife',
      globalName: 'FastActions'
    })
    await page.addScriptTag({ content: pure.outputFiles[0].text })
    const dispatch = await page.evaluate(() =>
      Array.from({ length: 12 }, (_, i) => {
        const start = performance.now()
        ;(window as any).FastActions.fastFillElement(document.querySelector('input'), `pure${i}`)
        return performance.now() - start
      }).slice(2)
    )
    const percentile = (samples: number[], p: number) =>
      [...samples].sort((a, b) => a - b)[Math.ceil(samples.length * p) - 1]
    const report = {
      browser: await browser.version(),
      samples: results,
      dispatch,
      stats: Object.fromEntries(
        Object.entries({ ...results, dispatch }).map(([name, values]) => [
          name,
          { p50: percentile(values, 0.5), p95: percentile(values, 0.95), success: '10/10' }
        ])
      )
    }
    if (process.env.BATCH_BENCHMARK_OUTPUT)
      writeFileSync(process.env.BATCH_BENCHMARK_OUTPUT, JSON.stringify(report, null, 2))
    expect(report.stats.dispatch.p95).toBeLessThan(50)
    expect(report.stats.batch.p95).toBeLessThan(350)
  })
  it('真实级联下拉与 aria-busy 下 300ms 后发请求均等待完成', async () => {
    await register()
    const state = (await call({ action: 'browserState', responseMode: 'full' })).snapshot
    const result = await call({
      action: 'batch',
      steps: [
        { action: 'select', index: index(state, '地区'), text: 'B' },
        { action: 'select', index: index(state, '机房'), text: 'B2' },
        { action: 'click', index: index(state, '加载') }
      ]
    })
    expect(result.isError).toBeUndefined()
    expect(result.snapshot.content).toContain('请求完成')
    expect(await page.$eval('select[aria-label="机房"]', (el: any) => el.value)).toBe('B2')
  })
  it('真实 span 点击保持父 button 进入事件、焦点、落点与 view', async () => {
    await register()
    const state = (await call({ action: 'browserState', responseMode: 'full' })).snapshot
    await page.evaluate(() => {
      const button = document.querySelector('#save')!
      ;(window as any).clickFacts = []
      for (const type of ['pointerenter', 'mouseenter', 'click'])
        button.addEventListener(type, (event: any) =>
          (window as any).clickFacts.push({
            type,
            target: event.target.tagName,
            view: event.view === window,
            active: document.activeElement === button
          })
        )
    })
    expect((await call({ action: 'click', index: index(state, '保存') })).isError).toBeUndefined()
    const facts = await page.evaluate(() => (window as any).clickFacts)
    expect(facts.map((fact: any) => fact.type)).toEqual(['pointerenter', 'mouseenter', 'click'])
    expect(facts[0].view).toBe(true)
    expect(facts[2]).toMatchObject({ target: 'SPAN', active: true })
  })
})

it.each(['timeout', 'cancel', 'blocked'])(
  '复现：smooth scroll %s 返回后不能残留动画，派发计数必须准确',
  async (reason) => {
    await page.goto(origin)
    await page.addScriptTag({ path: resolve('../next-sdk/dist/runtime.js') })
    await register()
    await page.evaluate(() => {
      document.body.style.height = '60000px'
      window.scrollTo({ top: 0, behavior: 'instant' })
    })
    const result = await page.evaluate(async (reason) => {
      // 真实的滚动加载让等待跨过截止时间。
      document.addEventListener('scrollend', () => void fetch('/slow'), { once: true })
      // 复现：主线程繁忙，恢复时已经错过整批截止时间。
      if (reason === 'blocked') {
        const start = performance.now()
        setTimeout(() => {
          while (performance.now() - start < 600) {
            /* simulate a long page task */
          }
        }, 325)
      }
      if (reason === 'cancel') setTimeout(() => (window as any).toolHandle.resetSession(), 100)
      const response = await (window as any).runTool({
        action: 'batch',
        timeoutMs: 500,
        steps: [{ action: 'scroll', down: true, pixels: 50000 }]
      })
      const before = scrollY
      await new Promise((resolve) => setTimeout(resolve, 200))
      return { response, before, after: scrollY }
    }, reason)
    expect(result.response.errorCode).toBe(reason === 'cancel' ? 'SESSION_RESET' : 'BATCH_TIMEOUT')
    expect(JSON.parse(result.response.content[0].text).batch.completedCount).toBe(1)
    expect(result.after).toBe(result.before)
  }
)

it('复现：批内方向滚动在预算内到达指定位置', async () => {
  await page.goto(origin)
  await page.addScriptTag({ path: resolve('../next-sdk/dist/runtime.js') })
  await register()
  await page.evaluate(() => {
    document.body.style.height = '4000px'
    document.documentElement.style.scrollBehavior = 'smooth'
    document.addEventListener('scrollend', () => void fetch('/api'))
  })
  const result = await call({ action: 'batch', steps: [{ action: 'scroll', down: true, pixels: 380 }] })
  expect(result.snapshot.batch.status).toBe('completed')
  expect(await page.evaluate(() => scrollY)).toBe(380)
  // 复现：逐帧 instant 滚动会在一次操作中重复触发加载。
  expect(await page.evaluate(() => performance.getEntriesByName(location.origin + '/api').length)).toBe(1)
})

it('复现：合并 ref 和 Static-Lift expect 均使用实际呈现语义', async () => {
  await page.goto(origin)
  await page.addScriptTag({ path: resolve('../next-sdk/dist/runtime.js') })
  await page.evaluate(() => {
    document.body.innerHTML =
      '<div role="button"><span id="inner">保存</span></div><div style="cursor:pointer">前<span>中</span>后<button>内钮</button></div>'
  })
  await register()
  await page.evaluate(() => (window as any).setPageAgentToolConfig({ a11yConfig: { whitelist: ['#inner'] } }))
  const state = (await call({ action: 'browserState' })).snapshot
  const result = await call({
    action: 'batch',
    steps: [
      { action: 'click', index: index(state, '保存'), expect: { role: 'button', name: '保存' } },
      { action: 'hover', index: index(state, '中 前 后'), expect: { name: '中 前 后' } }
    ]
  })
  expect(result.isError).toBeUndefined()
})

it('复现：透明祖先中的 progressbar 不应阻塞纯 fill', async () => {
  await page.goto(origin)
  await page.addScriptTag({ path: resolve('../next-sdk/dist/runtime.js') })
  await register()
  await page.evaluate(() => {
    document.body.insertAdjacentHTML('beforeend', '<div style="opacity:0"><div role="progressbar">隐藏加载</div></div>')
  })
  const state = (await call({ action: 'browserState' })).snapshot
  const start = Date.now()
  expect((await call({ action: 'fill', index: index(state, '字段0'), text: 'new' })).isError).toBeUndefined()
  expect(Date.now() - start).toBeLessThan(500)
})

it.each(['dialog', 'alert'])('复现：旧 %s 始终可见，短文案转换不误判新阻塞', async (kind) => {
  await page.goto(origin)
  await page.addScriptTag({ path: resolve('../next-sdk/dist/runtime.js') })
  await register()
  const state = (await call({ action: 'browserState' })).snapshot
  await page.evaluate((kind) => {
    const old = document.createElement('div')
    old.setAttribute('role', kind)
    if (kind === 'dialog') old.style.cssText = 'position:fixed;inset:0;z-index:1000'
    old.textContent = '旧节点原有的文案'
    document.body.append(old)
    document.querySelector('input')!.addEventListener('change', () => {
      setTimeout(() => {
        old.textContent = '短'
      }, 30)
      setTimeout(() => {
        old.textContent = '旧节点更新后的文案'
      }, 70)
    })
  }, kind)
  expect(
    (await call({ action: 'batch', steps: [{ action: 'fill', index: index(state, '字段0'), text: 'new' }] })).isError
  ).toBeUndefined()
})

it('复现：Shadow DOM 内部 span 点击的 host enter 次数与真实鼠标进入一致', async () => {
  await page.goto(origin)
  await page.addScriptTag({ path: resolve('../next-sdk/dist/runtime.js') })
  await page.evaluate(() => {
    document.body.innerHTML =
      '<div id="host" style="position:absolute;left:100px;top:100px;width:200px;height:80px"></div>'
    const host = document.querySelector('#host')!
    host.attachShadow({ mode: 'open' }).innerHTML = '<button style="width:180px;height:70px"><span>保存</span></button>'
    ;(window as any).enters = { pointerenter: 0, mouseenter: 0 }
    ;(window as any).enterPhase = 'native'
    for (const type of ['pointerenter', 'mouseenter'])
      host.addEventListener(type, (event) => {
        if (event.isTrusted === ((window as any).enterPhase === 'native')) (window as any).enters[type]++
      })
  })
  await register()
  await page.mouse.move(0, 0)
  await page.mouse.move(190, 135)
  const native = await page.evaluate(() => ({ ...(window as any).enters }))
  expect(native).toEqual({ pointerenter: 1, mouseenter: 1 })
  const state = (await call({ action: 'browserState' })).snapshot
  await page.evaluate(() => {
    ;(window as any).enters = { pointerenter: 0, mouseenter: 0 }
    ;(window as any).enterPhase = 'fast'
  })
  expect((await call({ action: 'click', index: index(state, '保存') })).isError).toBeUndefined()
  expect(await page.evaluate(() => (window as any).enters)).toEqual(native)
})

it('复现：整批3秒预算内慢HTTP请求只等待单次2秒并保留waitResult', async () => {
  await page.goto(origin)
  await page.addScriptTag({ path: resolve('../next-sdk/dist/runtime.js') })
  await register()
  const state = (await call({ action: 'browserState' })).snapshot
  await page.evaluate(() =>
    document.querySelector('input')!.addEventListener('change', () => {
      void fetch('/slow')
    })
  )
  const start = Date.now()
  const result = await call({
    action: 'batch',
    timeoutMs: 3000,
    settlePolicy: 'each',
    steps: [
      { action: 'fill', index: index(state, '字段0'), text: 'slow-request' },
      { action: 'fill', index: index(state, '字段1'), text: 'next' }
    ]
  })
  expect(Date.now() - start).toBeLessThan(2700)
  expect(result.isError).toBeUndefined()
  expect(result.snapshot.batch).toMatchObject({ status: 'completed', completedCount: 2 })
  expect(result.snapshot.batch.steps[0].waitResult).toContain('/slow')
  expect(result.snapshot.waitResult).toContain('/slow')
})

it('复现：静态配额和常驻 busy 不阻塞批次，fast 点击和 hover 均报告主鼠标', async () => {
  await page.goto(origin)
  await page.addScriptTag({ path: resolve('../next-sdk/dist/runtime.js') })
  await register()
  await page.evaluate(() => {
    document.body.innerHTML =
      '<div aria-busy="true"></div><div role="progressbar" aria-valuenow="30"></div><button>检查</button>'
    const button = document.querySelector('button')!
    button.onpointerover = (event) => {
      if (event.isPrimary && event.pointerId === 1 && event.pointerType === 'mouse') {
        button.dataset.count = String(Number(button.dataset.count ?? 0) + 1)
      }
    }
  })
  const state = (await call({ action: 'browserState' })).snapshot
  const target = index(state, '检查')
  const result = await call({
    action: 'batch',
    timeoutMs: 1500,
    settlePolicy: 'each',
    steps: [
      { action: 'hover', index: target },
      { action: 'click', index: target }
    ]
  })
  expect(result.snapshot.batch.status).toBe('completed')
  expect(result.snapshot.waitResult).toBeUndefined()
  expect(await page.evaluate(() => document.querySelector('button')!.dataset.count)).toBe('2')
})

it('复现：默认保留 simulated，挂起脚本 30 秒后释放同页队列', async () => {
  await page.goto(origin)
  await page.addScriptTag({ path: resolve('../next-sdk/dist/runtime.js') })
  await register('')
  const started = Date.now()
  const result = await page.evaluate(async () => {
    const sdk = (window as any).WebMCPSDK
    const run = (window as any).runTool
    const script = run({ action: 'executeJavascript', script: 'return new Promise(() => {})' })
    const state = run({ action: 'browserState' })
    return {
      mode: sdk.getPageAgentToolConfig().executionMode,
      error: (await script).isError,
      rev: JSON.parse((await state).content[0].text).rev
    }
  })
  expect(result).toEqual({ mode: 'simulated', error: true, rev: 1 })
  expect(Date.now() - started).toBeGreaterThanOrEqual(29900)
}, 40000)

it('复现：真实 Chromium 发起慢整页跳转后，旧页面的后续批步骤不得执行', async () => {
  await page.goto(origin)
  await page.addScriptTag({ path: resolve('../next-sdk/dist/runtime.js') })
  await register()
  await page.evaluate(() => {
    sessionStorage.removeItem('batch-old-page-write')
    document
      .querySelector('input')!
      .addEventListener('input', () => sessionStorage.setItem('batch-old-page-write', 'yes'))
    const save = document.querySelector<HTMLButtonElement>('#save')!
    save.addEventListener('click', () => {
      location.href = '/slow'
    })
  })
  const state = (await call({ action: 'browserState', responseMode: 'full' })).snapshot
  const navigation = page.waitForNavigation({ timeout: 10000 })
  const result = await call({
    action: 'batch',
    settlePolicy: 'endOnly',
    steps: [
      { action: 'click', index: index(state, '保存') },
      { action: 'fill', index: index(state, '字段0'), text: 'must-not-write' }
    ]
  })
  expect(result).toMatchObject({ isError: true, errorCode: 'BATCH_INTERRUPTED' })
  expect(result.snapshot.batch).toMatchObject({
    status: 'partial',
    interruptedReason: 'navigation_pending',
    completedCount: 1
  })
  await navigation
  expect(await page.evaluate(() => sessionStorage.getItem('batch-old-page-write'))).toBeNull()
  expect(page.url()).toContain('/slow')
})

it.each(['request', 'indicator', 'timeout', 'cancel', 'navigation', 'pagehide'])(
  '复现：依赖就绪屏障 %s 不写入同一 enabled 下拉中的旧区域选项',
  async (scenario) => {
    await page.goto(origin)
    await page.addScriptTag({ path: resolve('../next-sdk/dist/runtime.js') })
    await register()
    await page.evaluate((scenario) => {
      const region = document.querySelectorAll('select')[0]!
      const zone = document.querySelectorAll('select')[1]!
      zone.innerHTML = '<option value="old-default">默认</option><option value="old-shared">同名机房</option>'
      ;(window as any).zoneWrites = []
      zone.addEventListener('change', () => (window as any).zoneWrites.push(zone.value))
      region.onchange = async () => {
        if (scenario !== 'request') zone.setAttribute('aria-busy', 'true')
        if (scenario === 'cancel') setTimeout(() => (window as any).toolHandle.resetSession(), 2200)
        if (scenario === 'navigation') setTimeout(() => history.pushState(null, '', '#changed'), 2200)
        if (scenario === 'pagehide') setTimeout(() => window.dispatchEvent(new Event('pagehide')), 2200)
        if (['timeout', 'cancel', 'navigation', 'pagehide'].includes(scenario)) return
        if (scenario === 'request') await (await fetch('/slow')).text()
        else await new Promise((resolve) => setTimeout(resolve, 2500))
        zone.innerHTML = '<option value="new-default">默认</option><option value="new-shared">同名机房</option>'
        zone.removeAttribute('aria-busy')
      }
    }, scenario)
    const state = (await call({ action: 'browserState', responseMode: 'full' })).snapshot
    const result = await call({
      action: 'batch',
      sessionId: state.sessionId,
      expectedRev: state.rev,
      timeoutMs: 5500,
      steps: [
        { id: 'region', action: 'select', index: index(state, '地区'), text: 'B', settle: 'ready' },
        { id: 'zone', action: 'select', index: index(state, '机房'), text: '同名机房' },
        { id: 'last', action: 'fill', index: index(state, '字段0'), text: 'done' }
      ]
    })
    const actual = await page.evaluate(() => ({
      writes: (window as any).zoneWrites,
      last: document.querySelector('input')!.value
    }))
    if (scenario === 'request' || scenario === 'indicator') {
      expect(result.isError).toBeUndefined()
      expect(result.snapshot.batch).toMatchObject({ status: 'completed', completedCount: 3 })
      expect(actual).toEqual({ writes: ['new-shared'], last: 'done' })
    } else {
      expect(result.isError).toBe(true)
      if (scenario === 'pagehide') {
        expect(result).toMatchObject({ errorCode: 'BATCH_INTERRUPTED' })
        expect(result.snapshot.navigatedMidBatch).toBe(true)
      } else {
        expect(result.snapshot.batch).toMatchObject({
          status: scenario === 'timeout' ? 'timeout' : scenario === 'cancel' ? 'cancelled' : 'partial',
          completedCount: 1,
          remainingStepIds: ['zone', 'last']
        })
      }
      expect(actual).toEqual({ writes: [], last: '' })
    }
  }
)

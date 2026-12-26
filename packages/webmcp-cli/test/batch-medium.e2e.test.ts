/** Real Chromium; uses actual SDK tool registration and local HTTP business fixtures. */
import { createHash } from 'node:crypto'
import { randomUUID } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import { resolve } from 'node:path'
import { performance } from 'node:perf_hooks'
import { isDeepStrictEqual } from 'node:util'
import puppeteer, { type Browser, type Page } from 'puppeteer-core'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { getDefaultBrowserPath } from '../src/browser'
import {
  createMediumScenarioHandler,
  expected,
  plans,
  type Receipt,
  type Scenario,
  type Step
} from './helpers/batch-medium-scenarios'

type Group = 'A-base-simulated' | 'B-candidate-simulated' | 'C-candidate-fast' | 'D-candidate-batch-fast'
const groups: Group[] = ['A-base-simulated', 'B-candidate-simulated', 'C-candidate-fast', 'D-candidate-batch-fast']
const scenarios: Scenario[] = ['vpc', 'procurement']
const candidate = resolve(process.env.BATCH_MEDIUM_CANDIDATE_RUNTIME ?? '../next-sdk/dist/runtime.js')
const baseline = process.env.BATCH_MEDIUM_BASE_RUNTIME && resolve(process.env.BATCH_MEDIUM_BASE_RUNTIME)
const measure = process.env.BATCH_MEDIUM_BENCHMARK === '1'
const samples = Number(process.env.BATCH_MEDIUM_SAMPLES ?? 20)
const warmups = Number(process.env.BATCH_MEDIUM_WARMUPS ?? 2)
const fixture = createMediumScenarioHandler()
let browser: Browser, server: Server, origin: string

beforeAll(async () => {
  server = createServer(fixture.handler)
  await new Promise<void>((done, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', done)
  })
  origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`
  const installed = getDefaultBrowserPath()
  if (!installed) throw new Error('未找到 Chrome、Chromium 或 Edge，请设置 CHROME_PATH')
  browser = await puppeteer.launch({
    executablePath: installed.path,
    headless: true,
    args: ['--no-sandbox'],
    defaultViewport: { width: 1200, height: 900 }
  })
})
afterAll(async () => {
  await browser?.close()
  if (server) await new Promise<void>((done) => server.close(() => done()))
})

type Snapshot = {
  content?: string
  sessionId?: string
  rev?: number
  batch?: { status: string; completedCount: number; remainingStepIds: string[] }
  error?: string
  waitResult?: string
}
type Result = { isError?: boolean; errorCode?: string; content: { text: string }[]; state: Snapshot }
async function call(page: Page, args: Record<string, unknown>): Promise<Result> {
  return page.evaluate(async (args) => {
    const result = await (window as any).runTool(args)
    return { ...result, state: JSON.parse(result.content[0].text) }
  }, args)
}
async function setup(page: Page, group: Group, scenario: Scenario, run: string, never = false) {
  const runtime = group === groups[0] ? baseline : candidate
  if (!runtime) throw new Error('BATCH_MEDIUM_BASE_RUNTIME must point to the pinned dev runtime')
  await page.goto(`${origin}/medium/${scenario}?run=${run}${never ? '&never=1' : ''}`)
  await page.addScriptTag({ path: runtime })
  await page.evaluate((group) => {
    const sdk = (window as any).WebMCPSDK
    sdk.initializeBuiltinWebMCP()
    const ctx = (document as any).modelContext,
      original = ctx.registerTool.bind(ctx)
    ctx.registerTool = (tool: any, options: any) => {
      ;(window as any).runTool = tool.execute
      return original(tool, options)
    }
    sdk.registerPageAgentTool(
      group === 'A-base-simulated' ? {} : { executionMode: group === 'B-candidate-simulated' ? 'simulated' : 'fast' }
    )
    ctx.registerTool = original
  }, group)
}
function index(state: Snapshot, name: string) {
  const matches = (state.content ?? '').split('\n').filter((line) => line.includes(`"${name}"`) && /#\d+/.test(line))
  if (matches.length !== 1)
    throw new Error(
      `Expected unique visible ref for ${name}, got ${matches.length}. Snapshot: ${(state.content ?? '').slice(0, 5000)}`
    )
  return Number(matches[0].match(/#(\d+)/)![1])
}
function makeStep(step: Step, state: Snapshot) {
  return {
    action: step.action,
    index: index(state, step.name),
    ...(step.text === undefined ? {} : { text: step.text })
  }
}
function checkResult(result: Result) {
  if (result.isError || result.errorCode || (result.state.batch && result.state.batch.status !== 'completed'))
    throw new Error(`Tool failed: ${result.errorCode ?? result.state.error ?? result.state.batch?.status ?? 'isError'}`)
  return result.state
}
const pause = (ms: number) => new Promise<void>((done) => setTimeout(done, ms))
type Sample = {
  scenario: Scenario
  group: Group
  run: string
  success: boolean
  elapsedMs: number
  toolCalls: number
  actionCalls: number
  snapshotCalls: number
  recoveryPolls: number
  actualActions: number
  staleSelections: string[]
  writes: number
  submits: number
  error?: string
  actions: string[]
}

/** No DOM query participates in planning/dispatch; private business data is read only after the task ends. */
async function execute(group: Group, scenario: Scenario): Promise<Sample> {
  const run = randomUUID(),
    page = await browser.newPage()
  await setup(page, group, scenario, run)
  const stats: Sample = {
    scenario,
    group,
    run,
    success: false,
    elapsedMs: 0,
    toolCalls: 0,
    actionCalls: 0,
    snapshotCalls: 0,
    recoveryPolls: 0,
    actualActions: 0,
    staleSelections: [],
    writes: 0,
    submits: 0,
    actions: []
  }
  const tool = async (args: Record<string, unknown>) => {
    stats.toolCalls++
    if (args.action === 'browserState') stats.snapshotCalls++
    else stats.actionCalls++
    return checkResult(await call(page, { ...args, responseMode: 'full' }))
  }
  const start = performance.now()
  let state: Snapshot
  const read = async (marker: string) => {
    // Explicit public-state polling accounts for recovery after short single-action settle budgets.
    const deadline = performance.now() + 6500
    while (!state.content?.includes(marker)) {
      if (performance.now() >= deadline) throw new Error(`Page did not expose ready marker: ${marker}`)
      stats.recoveryPolls++
      await pause(80)
      state = await tool({ action: 'browserState' })
    }
  }
  try {
    state = await tool({ action: 'browserState' })
    for (const phase of plans[scenario]) {
      if (group === groups[3] && !phase.standalone) {
        const steps = phase.steps.map((step, i) => ({
          ...makeStep(step, state),
          id: `s${i + 1}`,
          expect: { name: step.name },
          ...(step.ready ? { settle: 'ready' } : {})
        }))
        state = await tool({
          action: 'batch',
          sessionId: state.sessionId,
          expectedRev: state.rev,
          steps,
          timeoutMs: 20000
        })
      } else {
        for (const step of phase.steps) {
          state = await tool(makeStep(step, state))
          if (step.ready) await read(step.ready)
        }
      }
      if (phase.ready) await read(phase.ready)
    }
  } catch (error) {
    stats.error = String(error)
  }
  try {
    const facts = (await page.evaluate(() => {
      const f = (window as any).mediumFacts
      return { ...f, saveText: document.getElementById('save-status')?.textContent }
    })) as {
      actions: string[]
      staleSelections: string[]
      saved: (Receipt & { draftId: string }) | null
      saveText: string | null
    }
    const record = fixture.records.get(run)!
    stats.actualActions = facts.actions.length
    stats.actions = facts.actions
    stats.staleSelections = facts.staleSelections
    stats.writes = record.drafts.length
    stats.submits = record.submits
    const expectedCount = plans[scenario].reduce((count, phase) => count + phase.steps.length, 0)
    const saved = facts.saved && {
      scenario: facts.saved.scenario,
      fields: facts.saved.fields,
      ...(facts.saved.orderId ? { orderId: facts.saved.orderId } : {})
    }
    // Server record is independent of browser readback. Wrong-target writes, stale choices, duplicated writes/DOM commits are failures even if the final page happens to look right.
    stats.success =
      !stats.error &&
      record.drafts.length === 1 &&
      record.submits === 0 &&
      facts.staleSelections.length === 0 &&
      facts.actions.length === expectedCount &&
      isDeepStrictEqual(record.drafts[0], expected[scenario]) &&
      isDeepStrictEqual(saved, expected[scenario]) &&
      !!facts.saveText?.startsWith('Draft saved')
    if (!stats.success && !stats.error)
      stats.error = `Business oracle mismatch: server=${JSON.stringify(record)}, page=${JSON.stringify(facts)}`
  } catch (error) {
    stats.error ??= String(error)
  } finally {
    stats.elapsedMs = performance.now() - start
    await page.close()
    fixture.records.delete(run)
  }
  return stats
}
const p = (values: number[], q: number) =>
  values.length ? Math.round([...values].sort((a, b) => a - b)[Math.ceil(values.length * q) - 1] * 10) / 10 : null
function statsFor(rows: Sample[]) {
  const successes = rows.filter((row) => row.success),
    latencies = rows.map((row) => row.elapsedMs)
  return {
    sampleCount: rows.length,
    successes: successes.length,
    failures: rows.length - successes.length,
    successRate: successes.length / rows.length,
    p50Ms: p(latencies, 0.5),
    p95Ms: p(latencies, 0.95),
    successP50Ms: p(
      successes.map((row) => row.elapsedMs),
      0.5
    ),
    successP95Ms: p(
      successes.map((row) => row.elapsedMs),
      0.95
    ),
    p50ToolCalls: p(
      rows.map((row) => row.toolCalls),
      0.5
    ),
    p95ToolCalls: p(
      rows.map((row) => row.toolCalls),
      0.95
    ),
    p50ActionCalls: p(
      rows.map((row) => row.actionCalls),
      0.5
    ),
    p50ActualActions: p(
      rows.map((row) => row.actualActions),
      0.5
    ),
    p50RecoveryPolls: p(
      rows.map((row) => row.recoveryPolls),
      0.5
    ),
    staleSelections: rows.flatMap((row) => row.staleSelections).length,
    invalidWrites: rows.filter((row) => !row.success && row.writes > 0).length,
    submits: rows.reduce((total, row) => total + row.submits, 0)
  }
}
const hash = (path: string) => createHash('sha256').update(readFileSync(path)).digest('hex')

describe('中复杂真实浏览器业务验收', () => {
  it.each(scenarios)('复现：业务草稿 %s 批量执行，独立服务器核实读回及唯一写入', async (scenario) => {
    const outcome = await execute(groups[3], scenario)
    console.log('medium regression', JSON.stringify(outcome))
    expect(outcome.success, outcome.error).toBe(true)
  })
  it('复现：Region 永不就绪、旧同名 enabled 下拉仍存在，显式依赖超时禁止派发下游或保存', async () => {
    const page = await browser.newPage(),
      run = randomUUID()
    try {
      await setup(page, groups[3], 'vpc', run, true)
      const state = checkResult(await call(page, { action: 'browserState', responseMode: 'full' }))
      const result = await call(page, {
        action: 'batch',
        sessionId: state.sessionId,
        expectedRev: state.rev,
        timeoutMs: 1000,
        steps: [
          { ...makeStep({ action: 'select', name: 'Region', text: 'West' }, state), id: 'region', settle: 'ready' },
          { ...makeStep({ action: 'select', name: 'Availability Zone', text: 'Zone 2' }, state), id: 'zone' },
          { ...makeStep({ action: 'select', name: 'Subnet', text: 'Subnet B' }, state), id: 'subnet' },
          { ...makeStep({ action: 'click', name: 'Save Draft' }, state), id: 'save' }
        ]
      })
      expect(result.errorCode).toBe('BATCH_TIMEOUT')
      expect(result.state.batch).toMatchObject({
        status: 'timeout',
        completedCount: 1,
        remainingStepIds: ['zone', 'subnet', 'save']
      })
      await pause(200)
      const facts = await page.evaluate(() => ({
        facts: (window as any).mediumFacts,
        zone: (document.getElementById('zone') as HTMLSelectElement).value,
        enabled: !(document.getElementById('zone') as HTMLSelectElement).disabled
      }))
      expect(facts.enabled).toBe(true)
      expect(facts.zone).toBe('East-1')
      expect(facts.facts.actions).toEqual(['region'])
      expect(facts.facts.staleSelections).toEqual([])
      expect(fixture.records.get(run)).toEqual({ drafts: [], submits: 0 })
    } finally {
      await page.close()
      fixture.records.delete(run)
    }
  })
})

describe.skipIf(!measure)('四组 SDK 层业务基准（非 LLM 评测）', () => {
  it(
    '固定输入、交替执行次序、完整样本与业务成功率',
    async () => {
      if (!baseline) throw new Error('Set BATCH_MEDIUM_BASE_RUNTIME to pinned dev runtime (not the candidate)')
      if (
        !Number.isInteger(samples) ||
        samples < 1 ||
        samples > 100 ||
        !Number.isInteger(warmups) ||
        warmups < 0 ||
        warmups > 10
      )
        throw new Error('Invalid sample/warmup counts')
      if (hash(baseline) === hash(candidate)) throw new Error('Base and candidate runtime must differ')
      const records: Sample[] = [],
        warmupRecords: Sample[] = []
      for (let i = 0; i < warmups + samples; i++) {
        for (const scenario of i % 2 ? [...scenarios].reverse() : scenarios) {
          const offset = (i + scenarios.indexOf(scenario)) % groups.length
          for (const group of [...groups.slice(offset), ...groups.slice(0, offset)]) {
            const result = await execute(group, scenario)
            if (i < warmups) warmupRecords.push(result)
            else records.push(result)
            console.log(
              `medium benchmark ${i < warmups ? 'warmup' : 'sample'} #${i < warmups ? i + 1 : i - warmups + 1} ${scenario} ${group}: ${result.success ? 'success' : 'FAIL'} ${result.elapsedMs.toFixed(1)}ms (${result.toolCalls} calls)${result.error ? ' ' + result.error : ''}`
            )
          }
        }
      }
      const report = {
        version: 1,
        scope: 'SDK tool + local browser/HTTP; no LLM/provider/extension transport',
        browser: await browser.version(),
        platform: process.platform,
        architecture: process.arch,
        samples,
        warmups,
        runtimes: {
          base: { sha256: hash(baseline), commit: process.env.BATCH_MEDIUM_BASE_COMMIT ?? null },
          candidate: { sha256: hash(candidate), commit: process.env.BATCH_MEDIUM_CANDIDATE_COMMIT ?? null }
        },
        summary: Object.fromEntries(
          scenarios.map((scenario) => [
            scenario,
            Object.fromEntries(
              groups.map((group) => [
                group,
                statsFor(records.filter((row) => row.scenario === scenario && row.group === group))
              ])
            )
          ])
        ),
        warmupRecords,
        records
      }
      if (process.env.BATCH_MEDIUM_OUTPUT)
        writeFileSync(process.env.BATCH_MEDIUM_OUTPUT, JSON.stringify(report, null, 2) + '\n')
      console.log('medium benchmark summary', JSON.stringify(report.summary, null, 2))
      expect(
        records.filter((row) => !row.success),
        'All measured workflows must reach the independent business oracle'
      ).toEqual([])
      expect(
        warmupRecords.filter((row) => !row.success),
        'Warmups are also checked for safety'
      ).toEqual([])
    },
    60 * 60 * 1000
  )
})

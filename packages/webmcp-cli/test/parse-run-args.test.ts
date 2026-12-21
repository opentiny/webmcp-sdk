import JSON5 from 'json5'
import { mkdirSync, writeFileSync } from 'fs'
import { dirname, resolve } from 'path'
import { fileURLToPath } from 'url'
import { beforeAll, describe, expect, it } from 'vitest'
import {
  insertMissingCommas,
  joinShellArgs,
  normalizeShellDamagedJson,
  parseArgsJson,
  parseWxtRunArgs,
  prepareRunArgsJson,
  quoteUnquotedStringValues,
  takeOption,
} from '../src/parse-run-args'
import { expandFileRefs } from '../src/expand-file-refs'

const __dirname = dirname(fileURLToPath(import.meta.url))
const fixturesDir = resolve(__dirname, 'fixtures')
const articlePath = resolve(fixturesDir, 'article-parse.md')

beforeAll(() => {
  mkdirSync(fixturesDir, { recursive: true })
  writeFileSync(articlePath, '# Hello\n\nTest content', 'utf-8')
})

describe('parse-run-args', () => {
  it('bash brace expansion fragments', () => {
    const raw = joinShellArgs(['title:"TinyVue Icon图标"', '"content":"@base64file:./test/fixtures/article-parse.md"'])
    const normalized = normalizeShellDamagedJson(raw)
    const expanded = expandFileRefs(normalized, process.cwd())
    const obj = JSON5.parse(expanded) as { title?: string; content?: string }
    expect(obj.title).toBeTruthy()
    expect(obj.content).toBeTruthy()
  })

  it('unquoted title value shell damage', () => {
    const damaged = `{title:TinyVue Icon图标组件：函数式图标的优雅打开方式,content:"@base64file:${articlePath.replace(/\\/g, '/')}"}`
    const repaired = quoteUnquotedStringValues(damaged)
    expect(repaired).toContain('"TinyVue Icon图标组件：函数式图标的优雅打开方式"')
    const expanded = expandFileRefs(repaired, process.cwd())
    expect(() => JSON5.parse(expanded)).not.toThrow()
  })

  it('invalid character T at 1:8 scenario', () => {
    const damaged = `{title:TinyVue Icon,content:"@base64file:${articlePath.replace(/\\/g, '/')}"}`
    // 与 prepareRunArgsJson 一致：先 expand，再由 parseArgsJson 内部做 shell 损伤修复
    expect(() => parseArgsJson(expandFileRefs(damaged, process.cwd()))).not.toThrow()
  })

  it('key=value format with chinese title', () => {
    const result = prepareRunArgsJson(
      [
        'title=TinyVue Icon图标组件：函数式图标的优雅打开方式',
        `content=@base64file:${articlePath.replace(/\\/g, '/')}`,
      ],
      undefined,
      process.cwd()
    )
    expect(() => JSON5.parse(result)).not.toThrow()
  })

  it('missing comma between properties', () => {
    const raw = '{title:"A" "content":"@base64file:./test/fixtures/article-parse.md"}'
    const fixed = insertMissingCommas(raw)
    expect(fixed).toContain('"A","content"')
  })

  it('empty args default to empty object', () => {
    const result = prepareRunArgsJson([], undefined, process.cwd())
    expect(result).toBe('{}')
  })
})

describe('parseWxtRunArgs 解析 WXT 模式 run 的参数', () => {
  const json = '{"action": "click", "index": 3}'

  it('复现：--tab 写在 JSON 之后时被忽略，写在 JSON 之前时被当成工具名或参数；--tab 应在任意位置都生效', () => {
    const expected = { toolName: 'page-agent-tool', argsJson: json, tabId: 1024 }
    expect(parseWxtRunArgs(['page-agent-tool', json, '--tab', '1024'])).toEqual(expected)
    expect(parseWxtRunArgs(['page-agent-tool', '--tab', '1024', json])).toEqual(expected)
    expect(parseWxtRunArgs(['--tab', '1024', 'page-agent-tool', json])).toEqual(expected)
  })

  it('复现：--tab=<id> 写法被静默丢弃，命令落到默认 Tab；应与 --tab <id> 等价，且不受全局 --json 影响', () => {
    expect(parseWxtRunArgs(['page-agent-tool', json, '--tab=1024', '--json'])).toEqual({
      toolName: 'page-agent-tool',
      argsJson: json,
      tabId: 1024,
    })
    expect(() => parseWxtRunArgs(['page-agent-tool', json, '--tab='])).toThrow(/--tab/)
  })

  it('不带 --tab 时 tabId 为空，交给扩展选择会话的目标 Tab', () => {
    expect(parseWxtRunArgs(['page-agent-tool', json])).toEqual({ toolName: 'page-agent-tool', argsJson: json })
  })

  it('--tab 缺少值或不是数字时报错，不调用工具', () => {
    expect(() => parseWxtRunArgs(['page-agent-tool', json, '--tab'])).toThrow(/--tab/)
    expect(() => parseWxtRunArgs(['page-agent-tool', json, '--tab', 'abc'])).toThrow(/--tab/)
  })

  it('复现：沿用 CDP 模式的 -t 或写错成 --tabs 时选项被忽略，Tab 号被当成参数，动作落到默认 Tab；应报未知选项', () => {
    expect(() => parseWxtRunArgs(['page-agent-tool', '-t', '5', json])).toThrow(/未知选项 -t/)
    expect(() => parseWxtRunArgs(['page-agent-tool', '--tabs', '5', json])).toThrow(/未知选项 --tabs/)
    expect(() => parseWxtRunArgs(['page-agent-tool', '-f', 'args.json'])).toThrow(/未知选项 -f/)
  })

  it('复现：JSON 未加引号被 shell 拆开时只取第一段；应报多余的参数。参数必须是 JSON 对象', () => {
    expect(() => parseWxtRunArgs(['page-agent-tool', '{"action":', '"click"}'])).toThrow(/多余的参数/)
    expect(() => parseWxtRunArgs(['page-agent-tool', '5'])).toThrow(/JSON 对象/)
    expect(() => parseWxtRunArgs(['page-agent-tool', '[1]'])).toThrow(/JSON 对象/)
    expect(() => parseWxtRunArgs(['page-agent-tool', '{bad'])).toThrow(/JSON/)
  })
})

describe('takeOption 取出 --name <值> 形式的选项', () => {
  it('支持 --name <值> 与 --name=<值>，其余参数原样保留；以单个 - 开头的值照常取用', () => {
    expect(takeOption(['state', '--session', 'task-a', '--tab', '1'], '--session')).toEqual({
      values: ['task-a'],
      rest: ['state', '--tab', '1']
    })
    expect(takeOption(['--session=task-a', 'state'], '--session')).toEqual({ values: ['task-a'], rest: ['state'] })
    expect(takeOption(['--session', '-a', 'state'], '--session').values).toEqual(['-a'])
  })

  it('复现：--session 写在命令末尾没有值时被静默忽略，命令落到共享会话；应报缺少值', () => {
    expect(() => takeOption(['state', '--session'], '--session')).toThrow(/--session 需要一个值/)
  })

  it('复现：--extension-id --force 把下一个选项当成值；后面紧跟 -- 开头的参数时应报缺少值', () => {
    expect(() => takeOption(['--extension-id', '--force'], '--extension-id')).toThrow(/--extension-id 需要一个值/)
  })
})

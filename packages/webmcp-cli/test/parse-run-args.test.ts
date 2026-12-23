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
  parseOptions,
  parseWxtArgs,
  prepareRunArgsJson,
  quoteUnquotedStringValues,
  toAgentRunArgs,
  toWxtRunArgs,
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

const parseWxtRunArgs = (args: string[]) => toWxtRunArgs(parseWxtArgs(['run', ...args]))
const parseAgentRunArgs = (args: string[]) => toAgentRunArgs(parseWxtArgs(['agent', 'run', ...args]))

describe('WXT 模式 run 的参数', () => {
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

  it('复现：超长数字的 --tab 被解析成 Infinity，序列化后变成 null；应报错', () => {
    expect(() => parseWxtRunArgs(['page-agent-tool', json, '--tab', '9'.repeat(400)])).toThrow(/--tab/)
    expect(() => parseWxtRunArgs(['page-agent-tool', json, '--tab', '9007199254740993'])).toThrow(/--tab/)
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

describe('parseWxtArgs 解析 WXT 模式的命令行', () => {
  it('全局选项写在命令前后结果相同，命令选项写在命令之后', () => {
    const expected = { command: 'state', values: { '--browser': ['edge'], '--tab': ['12'] }, rest: [] }
    expect(parseWxtArgs(['--browser', 'edge', 'state', '--tab', '12'])).toMatchObject(expected)
    expect(parseWxtArgs(['state', '--tab', '12', '--browser', 'edge'])).toMatchObject(expected)
    expect(parseWxtArgs(['--mode', 'wxt', 'state', '--browser=edge', '--tab=12'])).toMatchObject({
      ...expected,
      values: { ...expected.values, '--mode': ['wxt'] }
    })
  })

  it('全局选项的值与命令同名时仍按值处理；以单个 - 开头的会话标识照常取用', () => {
    expect(parseWxtArgs(['--session', 'run', 'state'])).toMatchObject({
      command: 'state',
      values: { '--session': ['run'] }
    })
    expect(parseWxtArgs(['--session', '-task-a', 'doctor'])).toMatchObject({
      command: 'doctor',
      values: { '--session': ['-task-a'] }
    })
  })

  it('agent 与 run 之间可以写全局选项', () => {
    expect(parseWxtArgs(['agent', '--browser', 'edge', 'run', '读取页面', '--tab', '3'])).toMatchObject({
      command: 'agent run',
      values: { '--browser': ['edge'], '--tab': ['3'] },
      rest: ['读取页面']
    })
  })

  it('沿用原有解析的命令只取出全局选项，其余参数按原顺序保留', () => {
    expect(parseWxtArgs(['tabs', 'open', '--browser', 'edge', 'https://example.com'])).toMatchObject({
      command: 'tabs',
      values: { '--browser': ['edge'] },
      rest: ['open', 'https://example.com']
    })
    expect(parseWxtArgs(['agent', '--help'])).toMatchObject({ command: 'agent', rest: ['--help'] })
  })

  it('命令之前只能写全局选项；没有命令或只有 --help 时交给帮助', () => {
    expect(() => parseWxtArgs(['--tab', '12', 'state'])).toThrow(/未知选项 --tab/)
    expect(() => parseWxtArgs(['--browser', '--session', 's', 'state'])).toThrow(/--browser 需要一个值/)
    expect(parseWxtArgs(['--browser', 'edge']).command).toBeUndefined()
    expect(parseWxtArgs(['--help']).command).toBe('--help')
  })

  it('--session= 保留显式空值，交给会话规则报 -32602', () => {
    expect(parseWxtArgs(['state', '--session=']).values).toEqual({ '--session': [''] })
  })
})

describe('parseOptions 一次扫描取出选项', () => {
  const install = {
    values: ['--extension-id', '--user-data-dir', '--package'],
    repeatable: ['--extension-id'],
    flags: ['--force', '--refresh-env']
  }

  it('支持 --name <值> 与 --name=<值>；以单个 - 开头的值照常取用；可重复的选项收集全部值', () => {
    const parsed = parseOptions(
      ['--extension-id', 'a', '--force', '--extension-id=b', '--user-data-dir', '-dir'],
      install
    )
    expect(parsed.values).toEqual({ '--extension-id': ['a', 'b'], '--user-data-dir': ['-dir'] })
    expect([...parsed.flags]).toEqual(['--force'])
    expect(parsed.rest).toEqual([])
  })

  it('allowUnknown 时不认识的参数按原顺序留在 rest 中', () => {
    const parsed = parseOptions(['run', 'tool', '--session', 'task-a', '--tab', '1'], {
      values: ['--browser', '--session'],
      allowUnknown: true
    })
    expect(parsed.values).toEqual({ '--session': ['task-a'] })
    expect(parsed.rest).toEqual(['run', 'tool', '--tab', '1'])
  })

  it('复现：--session 写在命令末尾没有值时被静默忽略，命令落到共享会话；应报缺少值', () => {
    expect(() => parseOptions(['state', '--session'], { values: ['--session'], allowUnknown: true })).toThrow(
      /--session 需要一个值/
    )
  })

  it('复现：分轮提取时 install --user-data-dir --extension-id <ID> /tmp/X 把 /tmp/X 当成数据目录；应报 --user-data-dir 缺少值', () => {
    expect(() =>
      parseOptions(['--user-data-dir', '--extension-id', 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', '/tmp/X'], install)
    ).toThrow(/--user-data-dir 需要一个值/)
  })

  it('复现：--browser= 与 --user-data-dir= 的空值被当成未指定，回退到环境变量或默认目录；应报值不能为空', () => {
    expect(() => parseOptions(['--browser=', 'state'], { values: ['--browser'], allowUnknown: true })).toThrow(
      /--browser 的值不能为空/
    )
    expect(() => parseOptions(['--user-data-dir='], install)).toThrow(/--user-data-dir 的值不能为空/)
  })

  it('allowEmpty 的选项保留显式空值，交给调用方校验（--session= 报 -32602）', () => {
    expect(parseOptions(['--session='], { values: ['--session'], allowEmpty: ['--session'] }).values).toEqual({
      '--session': ['']
    })
  })

  it('复现：重复的开关被静默接受，run 重复的 --tab 取最后一个；除 --extension-id 外同一选项出现两次应报错', () => {
    expect(() => parseOptions(['--force', '--force'], install)).toThrow(/--force 只能指定一次/)
    expect(() => parseWxtRunArgs(['page-agent-tool', '{}', '--tab', '1', '--tab=2'])).toThrow(/--tab 只能指定一次/)
    expect(() => parseWxtRunArgs(['page-agent-tool', '{}', '--json', '--json'])).toThrow(/--json 只能指定一次/)
    expect(() => parseWxtArgs(['--browser', 'edge', 'state', '--browser=chrome'])).toThrow(/--browser 只能指定一次/)
  })

  it('未知选项、重复的单值选项、给开关传值都报错', () => {
    expect(() => parseOptions(['--extension-ids', 'a'], install)).toThrow(/未知选项 --extension-ids/)
    expect(() => parseOptions(['--package', 'a', '--package', 'b'], install)).toThrow(/--package 只能指定一次/)
    expect(() => parseOptions(['--force=yes'], install)).toThrow(/--force 不接受值/)
  })
})

describe('WXT 模式 agent run 的参数', () => {
  it('取指令、--max-steps、--tab 与 --json，选项可写在指令前后，支持 = 写法', () => {
    expect(parseAgentRunArgs(['--tab=12', '把商品加入购物车', '--max-steps', '3', '--json'])).toEqual({
      instruction: '把商品加入购物车',
      maxSteps: 3,
      tabId: 12,
      json: true
    })
    expect(parseAgentRunArgs(['任务'])).toEqual({ instruction: '任务', json: false })
  })

  it('复现：多个位置参数时最后一个覆盖指令；应报多余的参数', () => {
    expect(() => parseAgentRunArgs(['读取页面', '另一个参数'])).toThrow(/多余的参数/)
  })

  it('复现：未知选项被忽略，其后的值被当成指令；应报未知选项', () => {
    expect(() => parseAgentRunArgs(['读取页面', '--steps', '3'])).toThrow(/未知选项 --steps/)
  })

  it('缺少指令、--max-steps 不在 1–20、--tab 不是数字时报错', () => {
    expect(() => parseAgentRunArgs(['--json'])).toThrow(/请提供任务指令/)
    expect(() => parseAgentRunArgs(['任务', '--max-steps', '0'])).toThrow(/--max-steps/)
    expect(() => parseAgentRunArgs(['任务', '--max-steps', '21'])).toThrow(/--max-steps/)
    expect(() => parseAgentRunArgs(['任务', '--tab', '1x'])).toThrow(/--tab/)
  })
})

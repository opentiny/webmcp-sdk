import { afterEach, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { makeRunDir, startReadyHost, stopAllHosts } from './helpers/native-host-harness.js'

const sandboxes: string[] = []

afterEach(async () => {
  await stopAllHosts()
  for (const base of sandboxes.splice(0)) fs.rmSync(base, { recursive: true, force: true })
})

/** 每个用例一个独立的临时目录：ws 是工作区根，outside 是工作区外的目录 */
function makeSandbox() {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'wmfs-')))
  sandboxes.push(base)
  const ws = path.join(base, 'ws')
  const outside = path.join(base, 'outside')
  fs.mkdirSync(ws)
  fs.mkdirSync(outside)
  return { base, ws, outside }
}

let callSequence = 0

async function setup(overrides: Parameters<typeof startReadyHost>[1] = {}) {
  const sandbox = makeSandbox()
  const { extension } = await startReadyHost(makeRunDir(), overrides)
  const call = async (method: string, params: Record<string, unknown>) => {
    const id = `fs${++callSequence}`
    extension.send({ jsonrpc: '2.0', id, method, params: { workspacePath: sandbox.ws, ...params } })
    return extension.next((frame) => frame.id === id, 0, 10_000)
  }
  return { ...sandbox, call }
}

describe('host 声明 fs 能力', () => {
  it('hello_ok 的 capabilities.fs 为 true', async () => {
    const { extension } = await startReadyHost(makeRunDir())
    const helloOk = extension.frames.find((frame) => frame.type === 'hello_ok')
    expect(helloOk.capabilities.fs).toBe(true)
  })

  it('fs/delete 不支持，回 -32601', async () => {
    const { ws, call } = await setup()
    fs.writeFileSync(path.join(ws, 'keep.txt'), 'x')
    expect(await call('fs/delete', { relPath: 'keep.txt' })).toMatchObject({ error: { code: -32601 } })
    expect(fs.existsSync(path.join(ws, 'keep.txt'))).toBe(true)
  })
})

describe('fs/write 与 fs/read', () => {
  it('写入 UTF-8 文本与 Base64 二进制后读回一致，自动创建父目录且不留临时文件', async () => {
    const { ws, call } = await setup()

    expect(
      await call('fs/write', { relPath: 'reports/r1/report.md', encoding: 'utf8', content: '# 你好' })
    ).toMatchObject({ result: {} })
    const bytes = Buffer.from([0xff, 0xd8, 0x00, 0x7f, 0xd9])
    await call('fs/write', {
      relPath: 'reports/r1/shots/a.jpg',
      encoding: 'base64',
      content: bytes.toString('base64')
    })

    expect(fs.readFileSync(path.join(ws, 'reports/r1/report.md'), 'utf8')).toBe('# 你好')
    expect(fs.readFileSync(path.join(ws, 'reports/r1/shots/a.jpg'))).toEqual(bytes)
    expect((await call('fs/read', { relPath: 'reports/r1/report.md', encoding: 'utf8' })).result).toEqual({
      content: '# 你好'
    })
    expect((await call('fs/read', { relPath: 'reports/r1/shots/a.jpg', encoding: 'base64' })).result).toEqual({
      content: bytes.toString('base64')
    })
    expect(fs.readdirSync(path.join(ws, 'reports/r1'))).toEqual(['report.md', 'shots'])
  })

  it('覆盖已有文件', async () => {
    const { ws, call } = await setup()
    await call('fs/write', { relPath: 'a.txt', encoding: 'utf8', content: 'old' })
    await call('fs/write', { relPath: 'a.txt', encoding: 'utf8', content: 'new' })
    expect(fs.readFileSync(path.join(ws, 'a.txt'), 'utf8')).toBe('new')
  })

  it('读取不存在的文件回 -32002', async () => {
    const { call } = await setup()
    expect(await call('fs/read', { relPath: 'missing.md', encoding: 'utf8' })).toMatchObject({
      error: { code: -32002 }
    })
  })

  it('非法的 encoding 或 Base64 内容回 -32602，不写文件', async () => {
    const { ws, call } = await setup()
    expect(await call('fs/write', { relPath: 'a.bin', encoding: 'hex', content: 'ff' })).toMatchObject({
      error: { code: -32602 }
    })
    expect(await call('fs/write', { relPath: 'a.bin', encoding: 'base64', content: '不是base64!' })).toMatchObject({
      error: { code: -32602 }
    })
    expect(fs.readdirSync(ws)).toEqual([])
  })

  it('读取超过 700 KB 的文件回 -32060', async () => {
    const { ws, call } = await setup()
    fs.writeFileSync(path.join(ws, 'big.bin'), Buffer.alloc(700 * 1024 + 1))
    expect(await call('fs/read', { relPath: 'big.bin', encoding: 'base64' })).toMatchObject({
      error: { code: -32060 }
    })
  })

  it('写入解码后超过 32 MiB 的内容回 -32060，不写文件', async () => {
    const { ws, call } = await setup()
    const content = Buffer.alloc(32 * 1024 * 1024 + 1).toString('base64')
    expect(await call('fs/write', { relPath: 'huge.bin', encoding: 'base64', content })).toMatchObject({
      error: { code: -32060 }
    })
    expect(fs.readdirSync(ws)).toEqual([])
  })

  it('写入恰好 32 MiB 的内容成功', async () => {
    const { ws, call } = await setup()
    const content = Buffer.alloc(32 * 1024 * 1024).toString('base64')
    expect(await call('fs/write', { relPath: 'max.bin', encoding: 'base64', content })).toMatchObject({ result: {} })
    expect(fs.statSync(path.join(ws, 'max.bin')).size).toBe(32 * 1024 * 1024)
  })
})

describe('路径限制在工作区内', () => {
  it.each([
    '../outside/escape.txt',
    '../ws-evil/a.txt',
    '/etc/passwd',
    'a\\b.txt',
    'a//b.txt',
    './a.txt',
    'a/./b.txt',
    'C:/x.txt',
    'nul\u0000.txt',
    'CON',
    'reports/aux.md',
    'trailing.',
    'trailing ',
    `${'长'.repeat(86)}.txt`
  ])('非法 relPath %j 回 -32602，工作区外不产生文件', async (relPath) => {
    const { base, ws, outside, call } = await setup()
    const before = fs.readdirSync(base).sort()
    expect(await call('fs/write', { relPath, encoding: 'utf8', content: 'x' })).toMatchObject({
      error: { code: -32602 }
    })
    expect(fs.readdirSync(base).sort()).toEqual(before)
    expect(fs.readdirSync(outside)).toEqual([])
    expect(fs.readdirSync(ws)).toEqual([])
  })

  it('路径中的目录是指向工作区外的符号链接时拒绝写入与读取，外部文件不变', async () => {
    const { ws, outside, call } = await setup()
    fs.writeFileSync(path.join(outside, 'secret.txt'), 'secret')
    fs.symlinkSync(outside, path.join(ws, 'reports'), 'dir')

    expect(await call('fs/write', { relPath: 'reports/secret.txt', encoding: 'utf8', content: 'pwned' })).toMatchObject(
      {
        error: { code: -32602 }
      }
    )
    expect(await call('fs/read', { relPath: 'reports/secret.txt', encoding: 'utf8' })).toMatchObject({
      error: { code: -32602 }
    })
    expect(fs.readFileSync(path.join(outside, 'secret.txt'), 'utf8')).toBe('secret')
    expect(fs.readdirSync(outside)).toEqual(['secret.txt'])
  })

  it('目标文件是符号链接时拒绝写入，链接指向的文件不变', async () => {
    const { ws, outside, call } = await setup()
    fs.writeFileSync(path.join(outside, 'target.txt'), 'original')
    fs.symlinkSync(path.join(outside, 'target.txt'), path.join(ws, 'link.txt'))

    expect(await call('fs/write', { relPath: 'link.txt', encoding: 'utf8', content: 'pwned' })).toMatchObject({
      error: { code: -32602 }
    })
    expect(fs.readFileSync(path.join(outside, 'target.txt'), 'utf8')).toBe('original')
  })

  it('工作区根目录本身是符号链接时按真实路径写入', async () => {
    const { base, ws, call } = await setup()
    const linkedRoot = path.join(base, 'linked-ws')
    fs.symlinkSync(ws, linkedRoot, 'dir')

    expect(
      await call('fs/write', { workspacePath: linkedRoot, relPath: 'a.txt', encoding: 'utf8', content: 'ok' })
    ).toMatchObject({ result: {} })
    expect(fs.readFileSync(path.join(ws, 'a.txt'), 'utf8')).toBe('ok')
  })
})

describe('fs/list', () => {
  it('目录不存在时返回空列表', async () => {
    const { call } = await setup()
    expect((await call('fs/list', { relDir: 'reports/none', recursive: false })).result).toEqual({ entries: [] })
  })

  it('返回相对工作区根的路径，递归时包含子目录内容，跳过符号链接', async () => {
    const { ws, outside, call } = await setup()
    fs.mkdirSync(path.join(ws, 'reports/r1/shots'), { recursive: true })
    fs.writeFileSync(path.join(ws, 'reports/r1/manifest.json'), '{}')
    fs.writeFileSync(path.join(ws, 'reports/r1/shots/a.png'), 'png')
    fs.symlinkSync(outside, path.join(ws, 'reports/r1/escape'), 'dir')

    const flat = (await call('fs/list', { relDir: 'reports/r1', recursive: false })).result.entries
    expect(flat.map((e: any) => [e.path, e.name, e.kind])).toEqual([
      ['reports/r1/manifest.json', 'manifest.json', 'file'],
      ['reports/r1/shots', 'shots', 'directory']
    ])
    expect(flat[0]).toMatchObject({ size: 2 })
    expect(typeof flat[0].mtimeMs).toBe('number')

    const deep = (await call('fs/list', { relDir: 'reports', recursive: true })).result.entries
    expect(deep.map((e: any) => e.path)).toEqual([
      'reports/r1',
      'reports/r1/manifest.json',
      'reports/r1/shots',
      'reports/r1/shots/a.png'
    ])

    const root = (await call('fs/list', { relDir: '', recursive: false })).result.entries
    expect(root.map((e: any) => e.path)).toEqual(['reports'])
  })

  it('缺少 relDir 或 recursive 不是布尔值时回 -32602', async () => {
    const { call } = await setup()
    expect(await call('fs/list', { recursive: false })).toMatchObject({ error: { code: -32602 } })
    expect(await call('fs/list', { relDir: null, recursive: false })).toMatchObject({ error: { code: -32602 } })
    expect(await call('fs/list', { relDir: '', recursive: 'false' })).toMatchObject({ error: { code: -32602 } })
  })
})

describe('fs/reveal', () => {
  it('以工作区内的绝对路径调用系统文件管理器', async () => {
    const revealed: string[] = []
    const { ws, call } = await setup({
      revealPath: async (absPath) => {
        revealed.push(absPath)
      }
    })
    fs.mkdirSync(path.join(ws, 'reports/r1'), { recursive: true })

    expect(await call('fs/reveal', { relPath: 'reports/r1' })).toMatchObject({ result: {} })
    expect(revealed).toEqual([path.join(ws, 'reports/r1')])
  })

  it('路径不存在或文件管理器启动失败时回 -32002', async () => {
    const { ws, call } = await setup({
      revealPath: async () => {
        throw new Error('spawn xdg-open ENOENT')
      }
    })
    fs.mkdirSync(path.join(ws, 'r1'))
    expect(await call('fs/reveal', { relPath: 'missing' })).toMatchObject({ error: { code: -32002 } })
    expect(await call('fs/reveal', { relPath: 'r1' })).toMatchObject({ error: { code: -32002 } })
  })
})

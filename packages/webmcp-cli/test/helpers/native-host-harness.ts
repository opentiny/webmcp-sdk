import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { PassThrough } from 'node:stream'
import { NativeHost, type NativeHostOptions } from '../../src/bridge/native-host.js'
import { FrameDecoder, encodeFrame } from '../../src/bridge/frame.js'
import { PROTOCOL_VERSION } from '../../src/bridge/protocol.js'

export function makeRunDir(): string {
  // macOS 的 socket 路径上限约 104 字节，临时目录名保持简短
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'wmh-'))
  return path.join(base, 'run')
}

let hostSequence = 0
const liveHosts = new Set<NativeHost>()

/** 结束本文件启动过的所有 host，在 afterEach 中调用 */
export function stopAllHosts(): void {
  for (const host of liveHosts) host.shutdown(0)
  liveHosts.clear()
}

/** 以测试代码扮演扩展：经 stdio 帧与 NativeHost 通信 */
export function startHost(runDir: string, overrides: Partial<NativeHostOptions> = {}) {
  const input = new PassThrough()
  const output = new PassThrough()
  const frames: any[] = []
  const frameSizes: number[] = []
  const listeners = new Set<() => void>()
  const decoder = new FrameDecoder(64 * 1024 * 1024, (message) => {
    frames.push(message)
    frameSizes.push(Buffer.byteLength(JSON.stringify(message), 'utf8'))
    for (const listener of listeners) listener()
  })
  output.on('data', (chunk: Buffer) => decoder.push(chunk))

  let resolveExit!: (code: number) => void
  const exited = new Promise<number>((resolve) => (resolveExit = resolve))
  const id = `h${++hostSequence}`
  const host = new NativeHost({
    input,
    output,
    runDir,
    hostVersion: '9.9.9-test',
    id,
    onExit: (code) => resolveExit(code),
    ...overrides
  })
  host.start()
  liveHosts.add(host)

  /** 等待第一条满足条件、且序号不早于 from 的扩展侧帧 */
  function next(predicate: (frame: any) => boolean, from = 0, timeoutMs = 2000): Promise<any> {
    return new Promise((resolve, reject) => {
      const check = () => {
        const found = frames.slice(from).find(predicate)
        if (found) {
          listeners.delete(check)
          clearTimeout(timer)
          resolve(found)
        }
      }
      const timer = setTimeout(() => {
        listeners.delete(check)
        reject(new Error('等待扩展侧帧超时'))
      }, timeoutMs)
      listeners.add(check)
      check()
    })
  }

  const extension = {
    send: (message: unknown) => input.write(encodeFrame(message)),
    hello: (fields: Record<string, unknown> = {}) =>
      input.write(
        encodeFrame({
          type: 'hello',
          protocolVersion: PROTOCOL_VERSION,
          extensionVersion: '1.4.0',
          instanceId: 'inst-default',
          browser: { brands: ['Chromium', 'Google Chrome', 'Not=A?Brand'] },
          ...fields
        })
      ),
    frames,
    frameSizes,
    next
  }
  return { host, id, input, extension, exited }
}

/** 完成扩展握手并等到 hello_ok */
export async function startReadyHost(
  runDir: string,
  overrides: Partial<NativeHostOptions> = {},
  hello: Record<string, unknown> = {}
) {
  const started = startHost(runDir, overrides)
  started.extension.hello(hello)
  await started.extension.next((frame) => frame.type === 'hello_ok')
  return started
}

/** 让测试扩展自动回复页面请求：result 为 { echo: method, params } */
export function autoRespond(extension: ReturnType<typeof startHost>['extension']): () => void {
  let stopped = false
  let seen = 0
  const tick = async () => {
    while (!stopped) {
      const request = await extension
        .next((frame) => typeof frame.method === 'string' && frame.id !== undefined, seen, 60_000)
        .catch(() => null)
      if (!request || stopped) return
      seen = extension.frames.indexOf(request) + 1
      extension.send({ jsonrpc: '2.0', id: request.id, result: { echo: request.method, params: request.params } })
    }
  }
  void tick()
  return () => {
    stopped = true
  }
}

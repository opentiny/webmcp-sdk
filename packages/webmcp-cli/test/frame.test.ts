import { describe, expect, it } from 'vitest'
import { FrameDecoder, FrameTooLargeError, encodeFrame } from '../src/bridge/frame.js'

function collect(limit = 1024 * 1024) {
  const messages: unknown[] = []
  const decoder = new FrameDecoder(limit, (message) => messages.push(message))
  return { decoder, messages }
}

/** 按给定长度依次切分 */
function split(buffer: Buffer, sizes: number[]): Buffer[] {
  const pieces: Buffer[] = []
  let offset = 0
  for (const size of sizes) {
    pieces.push(buffer.subarray(offset, offset + size))
    offset += size
  }
  if (offset < buffer.length) pieces.push(buffer.subarray(offset))
  return pieces
}

describe('FrameDecoder 流式解码', () => {
  it('长度头被拆成 1+3、2+2、1+1+1+1 时都能解出原消息', () => {
    const frame = encodeFrame({ hello: 'world' })
    for (const sizes of [[1, 3], [2, 2], [1, 1, 1, 1]]) {
      const { decoder, messages } = collect()
      for (const piece of split(frame, sizes)) decoder.push(piece)
      expect(messages).toEqual([{ hello: 'world' }])
    }
  })

  it('body 跨多块且拆开 UTF-8 多字节字符时，收齐前不回调，收齐后解出完整文字', () => {
    const message = { text: '中文测试🙂'.repeat(50) }
    const frame = encodeFrame(message)
    const { decoder, messages } = collect()
    const pieces = split(frame, Array.from({ length: Math.ceil(frame.length / 7) }, () => 7))
    for (const piece of pieces.slice(0, -1)) decoder.push(piece)
    expect(messages).toEqual([])
    decoder.push(pieces.at(-1)!)
    expect(messages).toEqual([message])
  })

  it('一块中含前一帧尾部、完整的下一帧与再下一帧的头部', () => {
    const all = Buffer.concat([encodeFrame({ n: 1 }), encodeFrame({ n: 2 }), encodeFrame({ n: 3 })])
    const first = encodeFrame({ n: 1 }).length
    const second = encodeFrame({ n: 2 }).length
    const { decoder, messages } = collect()
    for (const piece of split(all, [first - 3, 3 + second + 2])) decoder.push(piece)
    expect(messages).toEqual([{ n: 1 }, { n: 2 }, { n: 3 }])
  })

  it('长度恰好等于上限时正常解码；超过上限时只凭 4 字节头立即抛错', () => {
    const frame = encodeFrame({ a: 'x' })
    const { decoder, messages } = collect(frame.length - 4)
    decoder.push(frame)
    expect(messages).toEqual([{ a: 'x' }])

    const tooLarge = Buffer.alloc(4)
    tooLarge.writeUInt32LE(101, 0)
    expect(() => collect(100).decoder.push(tooLarge)).toThrow(FrameTooLargeError)
  })

  it('长度为 0 的帧按无效帧报错', () => {
    expect(() => collect().decoder.push(Buffer.alloc(4))).toThrow()
  })

  // macOS 上 Unix socket 每次 data 事件约 8 KiB。每块都复制全部已收内容时，复制量随帧大小平方增长，
  // 32 MiB 要数秒；每字节只复制一次时远低于 2 秒，阈值两侧都留有数倍余量
  it('复现：32 MiB 的帧按 8 KiB 分块推入时每块都复制已收内容，解码阻塞数秒；应在 2 秒内完成且只回调一次', () => {
    const message = { data: 'y'.repeat(32 * 1024 * 1024) }
    const frame = encodeFrame(message)
    const { decoder, messages } = collect(64 * 1024 * 1024)
    const started = performance.now()
    for (let offset = 0; offset < frame.length; offset += 8192) decoder.push(frame.subarray(offset, offset + 8192))
    const elapsed = performance.now() - started
    expect(messages).toHaveLength(1)
    expect((messages[0] as { data: string }).data.length).toBe(message.data.length)
    expect(elapsed).toBeLessThan(2000)
  }, 60_000)
})

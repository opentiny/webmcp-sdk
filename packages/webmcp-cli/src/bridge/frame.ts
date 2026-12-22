/** Native Messaging 帧：4 字节小端无符号长度 + UTF-8 JSON。host 与客户端之间也使用同一格式。 */

export function encodeFrame(message: unknown): Buffer {
  const body = Buffer.from(JSON.stringify(message), 'utf8')
  const header = Buffer.allocUnsafe(4)
  header.writeUInt32LE(body.length, 0)
  return Buffer.concat([header, body])
}

export class FrameTooLargeError extends Error {
  constructor(
    readonly length: number,
    readonly limit: number
  ) {
    super(`帧长度 ${length} 超过上限 ${limit}`)
    this.name = 'FrameTooLargeError'
  }
}

/** 流式解码：push 收到的字节，按帧回调已解析的 JSON。超限或 JSON 无效时抛错，调用方据此断开对端。 */
export class FrameDecoder {
  private buffer: Buffer = Buffer.alloc(0)

  constructor(
    private readonly maxLength: number,
    private readonly onMessage: (message: unknown) => void
  ) {}

  push(chunk: Buffer): void {
    this.buffer = this.buffer.length === 0 ? chunk : Buffer.concat([this.buffer, chunk])
    while (this.buffer.length >= 4) {
      const length = this.buffer.readUInt32LE(0)
      if (length > this.maxLength) throw new FrameTooLargeError(length, this.maxLength)
      if (this.buffer.length < 4 + length) return
      const body = this.buffer.subarray(4, 4 + length)
      this.buffer = this.buffer.subarray(4 + length)
      this.onMessage(JSON.parse(body.toString('utf8')))
    }
  }
}

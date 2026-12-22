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

/**
 * 流式解码：push 收到的字节，按帧回调已解析的 JSON。超限或 JSON 无效时抛错，调用方据此断开对端。
 * 长度头收齐后按长度分配一次 body，之后的块按偏移写入，每个字节只复制一次。
 */
export class FrameDecoder {
  private readonly header = Buffer.alloc(4)
  private headerOffset = 0
  private body: Buffer | null = null
  private bodyOffset = 0

  constructor(
    private readonly maxLength: number,
    private readonly onMessage: (message: unknown) => void
  ) {}

  push(chunk: Buffer): void {
    let offset = 0
    while (offset < chunk.length) {
      if (!this.body) {
        const headerBytes = Math.min(4 - this.headerOffset, chunk.length - offset)
        chunk.copy(this.header, this.headerOffset, offset, offset + headerBytes)
        this.headerOffset += headerBytes
        offset += headerBytes
        if (this.headerOffset < 4) return
        this.headerOffset = 0
        const length = this.header.readUInt32LE(0)
        if (length > this.maxLength) throw new FrameTooLargeError(length, this.maxLength)
        if (length === 0) throw new SyntaxError('帧长度为 0，不是有效的 JSON')
        this.body = Buffer.allocUnsafe(length)
        this.bodyOffset = 0
      }
      const bodyBytes = Math.min(this.body.length - this.bodyOffset, chunk.length - offset)
      chunk.copy(this.body, this.bodyOffset, offset, offset + bodyBytes)
      this.bodyOffset += bodyBytes
      offset += bodyBytes
      if (this.bodyOffset < this.body.length) return
      const body = this.body
      this.body = null
      this.onMessage(JSON.parse(body.toString('utf8')))
    }
  }
}

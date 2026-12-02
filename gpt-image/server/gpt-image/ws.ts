import { EventEmitter } from 'node:events'
import type { Socket } from 'node:net'

/**
 * 最小的 WebSocket 服务端连接（只处理文本帧，够浏览器扩展用）。照搬自用户给的 ChatGPT Image Bridge：
 * 插件不带第三方依赖，Node 自带的只有 WebSocket 客户端没有服务端。扩展走 WebSocket 而不是面板的长轮询，
 * 是因为 MV3 的后台在有消息往来时不会被浏览器回收，生图要等一两分钟，长轮询的空档里后台会被睡掉。
 */
export class WsConn extends EventEmitter {
  private chunks: Buffer[] = []
  private len = 0
  private need = 2
  private frags: Buffer[] = []
  closed = false

  constructor(private socket: Socket) {
    super()
    socket.setNoDelay(true)
    socket.on('data', (d: Buffer) => {
      this.chunks.push(d)
      this.len += d.length
      if (this.len >= this.need) this.parse()
    })
    socket.on('close', () => this.markClosed())
    socket.on('error', () => this.markClosed())
  }

  private markClosed() {
    if (this.closed) return
    this.closed = true
    this.emit('close')
  }

  private parse() {
    let buf = this.chunks.length === 1 ? this.chunks[0] : Buffer.concat(this.chunks)
    for (;;) {
      if (buf.length < 2) break
      const b0 = buf[0]
      const b1 = buf[1]
      const fin = (b0 & 0x80) !== 0
      const op = b0 & 0x0f
      const masked = (b1 & 0x80) !== 0
      let len = b1 & 0x7f
      let off = 2
      if (len === 126) {
        if (buf.length < 4) break
        len = buf.readUInt16BE(2)
        off = 4
      } else if (len === 127) {
        if (buf.length < 10) break
        len = Number(buf.readBigUInt64BE(2))
        off = 10
      }
      let mask: Buffer | null = null
      if (masked) {
        if (buf.length < off + 4) break
        mask = buf.subarray(off, off + 4)
        off += 4
      }
      if (buf.length < off + len) {
        this.need = off + len
        break
      }
      const payload = Buffer.from(buf.subarray(off, off + len))
      if (mask) for (let i = 0; i < payload.length; i++) payload[i] ^= mask[i & 3]
      buf = buf.subarray(off + len)
      this.need = 2
      if (op === 0x8) {
        this.frame(0x8, Buffer.alloc(0))
        this.socket.end()
        this.markClosed()
        return
      }
      if (op === 0x9) {
        this.frame(0xa, payload)
        continue
      }
      if (op === 0xa) continue
      this.frags.push(payload)
      if (fin) {
        const text = Buffer.concat(this.frags).toString('utf8')
        this.frags = []
        this.emit('message', text)
      }
    }
    this.chunks = buf.length ? [buf] : []
    this.len = buf.length
  }

  private frame(op: number, payload: Buffer) {
    if (this.closed) return
    const n = payload.length
    let head: Buffer
    if (n < 126) head = Buffer.from([0x80 | op, n])
    else if (n < 65536) {
      head = Buffer.alloc(4)
      head[0] = 0x80 | op
      head[1] = 126
      head.writeUInt16BE(n, 2)
    } else {
      head = Buffer.alloc(10)
      head[0] = 0x80 | op
      head[1] = 127
      head.writeBigUInt64BE(BigInt(n), 2)
    }
    this.socket.write(Buffer.concat([head, payload]))
  }

  send(obj: unknown) {
    this.frame(0x1, Buffer.from(typeof obj === 'string' ? obj : JSON.stringify(obj), 'utf8'))
  }

  close() {
    try {
      this.frame(0x8, Buffer.alloc(0))
      this.socket.end()
    } catch {
      // 已经断了
    }
    this.markClosed()
  }
}

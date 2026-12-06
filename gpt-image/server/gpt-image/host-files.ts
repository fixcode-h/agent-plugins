/**
 * 面板没开时用的独立主机（standalone/main.ts 打成的单文件 gpt-image-mcp.mjs）：放到插件数据目录的 host/ 下，
 * 路径一直不变，接入方 CLI 的 MCP 配置里写的就是它（`node <数据目录>/host/gpt-image-mcp.mjs`）。
 * 同目录的 host-config.json 是它要的全部配置：端口、配对令牌、数据目录、插件参数的快照。
 * 面板每次启动、插件参数改了都重写，独立主机看到文件变了就重读。
 */
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'

export const HOST_SCRIPT = 'gpt-image-mcp.mjs'
export const HOST_CONFIG = 'host-config.json'

export interface HostConfig {
  port: number
  token: string
  dataDir: string
  bundledVersion: string
  settings: Record<string, unknown>
}

/** 把包里的独立主机脚本放到数据目录（内容变了才覆盖），写配置；返回脚本路径，包里没有（开发时没构建）返回空串 */
export function placeHostFiles(pkgDir: string, dataDir: string, conf: HostConfig) {
  const dir = path.join(dataDir, 'host')
  mkdirSync(dir, { recursive: true })
  writeHostConfig(dataDir, conf)
  const src = path.join(pkgDir, 'host', HOST_SCRIPT)
  const dst = path.join(dir, HOST_SCRIPT)
  if (!existsSync(src)) return existsSync(dst) ? dst : ''
  try {
    const same = existsSync(dst) && readFileSync(dst).equals(readFileSync(src))
    // 正在跑的独立主机不受影响：Node 已经把脚本读进内存了，下次拉起时用新的
    if (!same) copyFileSync(src, dst)
  } catch {
    // 拷不过去时用旧的（还能用）
  }
  return dst
}

export function writeHostConfig(dataDir: string, conf: HostConfig) {
  const f = path.join(dataDir, 'host', HOST_CONFIG)
  const body = JSON.stringify(conf, null, 2)
  try {
    mkdirSync(path.dirname(f), { recursive: true })
    if (!existsSync(f) || readFileSync(f, 'utf8') !== body) writeFileSync(f, body, { mode: 0o600 })
  } catch {
    // 写不进去时独立主机用上一次的配置
  }
}

export function readHostConfig(file: string): HostConfig | undefined {
  try {
    const j = JSON.parse(readFileSync(file, 'utf8'))
    if (!j?.port || !j?.token || !j?.dataDir) return undefined
    return {
      port: Number(j.port),
      token: String(j.token),
      dataDir: String(j.dataDir),
      bundledVersion: String(j.bundledVersion ?? ''),
      settings: j.settings ?? {},
    }
  } catch {
    return undefined
  }
}

/**
 * 插件带的浏览器扩展：放到插件数据目录里一个固定的地方，浏览器「加载已解压的扩展程序」选它。
 *
 * 为什么不直接用包里的 extension/：包目录升级、退回时整个换掉，浏览器记的路径会失效；数据目录的路径一直不变，
 * 插件升级时把新文件覆盖过去，扩展连上时发现版本比自己新就自己重新加载（background.js 的 welcome 处理）。
 * 配对令牌和端口写进同目录的 pairing.json：只有从这个目录加载的扩展读得到，别的扩展和网页拿不到（照面板自带扩展的做法）。
 */
import { randomUUID } from 'node:crypto'
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'

const manifestVersion = (file: string) => {
  try {
    return String(JSON.parse(readFileSync(file, 'utf8')).version ?? '')
  } catch {
    return ''
  }
}

/** 配对令牌：第一次生成后存在数据目录里（只给本人读写） */
export function pairingToken(dataDir: string) {
  const f = path.join(dataDir, 'pairing-token')
  try {
    const t = readFileSync(f, 'utf8').trim()
    if (t) return t
  } catch {
    // 还没有
  }
  const t = randomUUID()
  mkdirSync(dataDir, { recursive: true })
  writeFileSync(f, t, { mode: 0o600 })
  return t
}

/** 包里带的扩展版本 */
export const bundledExtVersion = (pkgDir: string) => manifestVersion(path.join(pkgDir, 'extension', 'manifest.json'))

/**
 * 把扩展放到数据目录（版本不一样时覆盖），写配对文件；返回扩展目录。包里没有扩展（开发时没构建）返回空串
 */
export function placeExtension(pkgDir: string, dataDir: string, o: { token: string; port: number }) {
  const src = path.join(pkgDir, 'extension')
  if (!existsSync(path.join(src, 'manifest.json'))) return ''
  const dir = path.join(dataDir, 'extension')
  if (manifestVersion(path.join(dir, 'manifest.json')) !== manifestVersion(path.join(src, 'manifest.json'))) {
    mkdirSync(dir, { recursive: true })
    cpSync(src, dir, { recursive: true })
  }
  const f = path.join(dir, 'pairing.json')
  const body = JSON.stringify({ token: o.token, port: o.port })
  try {
    if (!existsSync(f) || readFileSync(f, 'utf8') !== body) writeFileSync(f, body, { mode: 0o600 })
  } catch {
    // 写不进去时扩展连不上，状态面板会显示没连上
  }
  return dir
}

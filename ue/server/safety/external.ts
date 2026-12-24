import { readdir } from 'node:fs/promises'
import path from 'node:path'

/**
 * Actor 各自存成文件的关卡（世界分区、One File Per Actor）：/Game/Maps/Town 的 Actor 在
 * /Game/__ExternalActors__/Maps/Town/ 和 /Game/__ExternalObjects__/Maps/Town/ 下面，一个 Actor 一个 .uasset。
 * 引擎删除、改名这种关卡时会连它们一起动，只管 .umap 的话撤回删除得到一张空地图，P4 里还留着一堆孤儿文件
 */
const DIRS = ['__ExternalActors__', '__ExternalObjects__']

/** 这个包是不是关卡里单个 Actor 自己的包 */
export const isExternalPackage = (pkg: string) => DIRS.some((d) => pkg.includes(`/${d}/`))

export const isMapFile = (file: string) => /\.umap$/i.test(file)

/** 一张图的 Actor 包都在哪两个前缀下面（引擎固定的放法），结尾带 / */
export function externalRoots(map: string): string[] {
  const m = /^(\/[^/]+)(\/.+)$/.exec(map)
  return m ? DIRS.map((d) => `${m[1]}/${d}${m[2]}/`) : []
}

/** pkg 是不是 map 这张图里的 Actor。Windows 上包名的大小写可能和磁盘上的不一样 */
export const belongsTo = (pkg: string, map: string) =>
  externalRoots(map).some((r) => pkg.toLowerCase().startsWith(r.toLowerCase()))

/** 这张图的 Actor 在磁盘上的全部文件；不是关卡、没有拆开存的回空 */
export async function externalFiles(map: string, file: string): Promise<{ package: string; file: string }[]> {
  if (!isMapFile(file)) return []
  // Content 目录从关卡文件往上推：/Game/Maps/Town 是 Content/Maps/Town.umap，插件里的关卡同理，不用再认挂载点
  const depth = map.split('/').length - 2
  const content = path.resolve(file, ...Array.from({ length: depth }, () => '..'))
  const mount = `/${map.split('/')[1]}`
  const out: { package: string; file: string }[] = []
  for (const root of externalRoots(map)) {
    const dir = path.join(content, ...root.slice(mount.length + 1).split('/'))
    const names = await readdir(dir, { recursive: true }).catch(() => [] as string[])
    for (const n of names.filter((x) => /\.uasset$/i.test(x)).sort())
      out.push({ package: root + n.replace(/\.uasset$/i, '').replaceAll('\\', '/'), file: path.join(dir, n) })
  }
  return out
}

// 假桥接里的资源操作（新建、复制、删除、改了没保存的、保存、放弃、撤回），冒烟测试用。
// 单独一个文件，fake-bridge.mjs 只把它展开进 ops。保存会真的写磁盘文件：保存前的备份和「还原到保存前」要有文件才测得到
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'

export function assetOps(state, root, BP) {
  const pkgOf = (p) => String(p).split('.')[0]
  // 真桥接回写回的磁盘文件；这里按 /Game → Content 拼出来
  const fileOf = (p) =>
    path.join(
      root,
      'Content',
      ...pkgOf(p)
        .replace(/^\/Game\//, '')
        .split('/'),
    ) + '.uasset'
  state.assets = { saves: 0, reverted: [], rescued: [] }
  return {
    'asset.create': (a) => {
      if (!a.dryRun) {
        state.bp.created.push(a.path)
        state.bp.dirty.add(a.path)
      }
      return { path: `${a.path}.${a.path.split('/').pop()}`, class: a.class, dryRun: !!a.dryRun }
    },
    'asset.duplicate': (a) => ({ path: `${a.to}.${a.to.split('/').pop()}`, dryRun: !!a.dryRun }),
    'asset.delete': (a) => {
      const referencers = a.path === BP ? ['/Game/Maps/Town'] : []
      if (a.dryRun) return { package: a.path, referencers, referencerTotal: referencers.length, dryRun: true }
      if (referencers.length && !a.force) throw new Error(`${a.path} 还被 1 个资源引用，没有删：/Game/Maps/Town`)
      state.bp.deleted.push(a.path)
      state.bp.dirty.delete(pkgOf(a.path))
      rmSync(fileOf(a.path), { force: true })
      return { package: a.path, file: '', onDisk: false, referencers, referencerTotal: referencers.length }
    },
    'asset.dirty': () => ({
      items: [...state.bp.dirty].map((p) => ({ package: p, file: fileOf(p), readOnly: false, isNew: false })),
    }),
    'asset.save': (a) => {
      const pkgs = a.packages?.length ? a.packages : [...state.bp.dirty]
      state.assets.saves++
      const saved = pkgs.map((p) => {
        const file = fileOf(p)
        mkdirSync(path.dirname(file), { recursive: true })
        writeFileSync(file, `saved ${state.assets.saves}`)
        state.bp.dirty.delete(pkgOf(p))
        return file
      })
      return { saved }
    },
    // UELink 2.29：不写 packages 什么都不做
    'asset.revert': (a) => {
      const reverted = (a.packages ?? []).map(pkgOf)
      for (const p of reverted) state.bp.dirty.delete(p)
      state.assets.reverted.push(...reverted)
      return { reverted }
    },
    'asset.rescue': (a) => {
      state.assets.rescued.push(...a.packages)
      return { dir: path.join(root, 'Saved', 'UELink', 'Rescue', 'x'), files: a.packages }
    },
    'asset.undo': (a) => {
      if (state.bp.tx.at(-1)?.id !== a.tx) throw new Error('这一步不在撤销栈顶')
      state.bp.tx.pop().undo()
      return { undone: true }
    },
  }
}

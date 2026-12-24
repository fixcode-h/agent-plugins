// 假桥接里的资源操作（新建、复制、删除、改了没保存的、保存、放弃、撤回），冒烟测试用。
// 单独一个文件，fake-bridge.mjs 只把它展开进 ops。保存会真的写磁盘文件：保存前的备份和「还原到保存前」要有文件才测得到
import { mkdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import path from 'node:path'

const pkgOf = (p) => String(p).split('.')[0]
/** 真桥接回写回的磁盘文件；这里按 /Game → Content 拼出来 */
const fileUnder = (root) => (p) =>
  path.join(
    root,
    'Content',
    ...pkgOf(p)
      .replace(/^\/Game\//, '')
      .split('/'),
  ) + '.uasset'
const stat = (file) => statSync(file, { throwIfNoEntry: false })
/** 按权限位看，不试着写：CI 和容器里多半是 root，只读文件照样写得进去 */
const isReadOnly = (file) => !((stat(file)?.mode ?? 0o200) & 0o200)

export function assetOps(state, root, BP) {
  const fileOf = fileUnder(root)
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
      return { saved, savedPackages: pkgs.map(pkgOf) }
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

/**
 * 用户现在装的 UELink 2.28 怎么回这几个操作（照 bridge/UELink 里那份 C++ 写），盖在上面那份（2.29 的形状）上面。
 * 只测新形状的话，按包名数组读 reverted、从失败的回包里取 saved 这类写法在用户那里全是错的，冒烟却一路通过
 */
export function assetOps228(state, root, BP) {
  const fileOf = fileUnder(root)
  // 没进过内存的包保存时回「没加载」
  const loaded = (p) => p === BP || state.bp.dirty.has(p) || state.bp.created.includes(p)
  const packagesArg = (a) => (a.packages?.length ? a.packages.map(pkgOf) : [...state.bp.dirty])
  return {
    // 只列面板记过账的，不认 all，也不说里面有没有别人的改动（byPanel / othersEdited 是 2.29 加的）
    'asset.dirty': () => ({
      items: [...state.bp.dirty].map((p) => {
        const file = fileOf(p)
        return { package: p, file, readOnly: isReadOnly(file), isNew: !stat(file) }
      }),
    }),
    // 一个个存：前面存好的已经写进磁盘，后面有一个不行就整个回失败，回包里只有 error、不说哪些存好了
    'asset.save': (a) => {
      const saved = []
      const failed = []
      for (const p of packagesArg(a)) {
        const file = fileOf(p)
        if (!loaded(p)) failed.push(`${p}（没加载）`)
        else if (isReadOnly(file)) failed.push(`${file}（只读，没签出）`)
        else {
          mkdirSync(path.dirname(file), { recursive: true })
          writeFileSync(file, `saved ${++state.assets.saves}`)
          state.bp.dirty.delete(p)
          saved.push(file)
        }
      }
      if (failed.length) throw new Error(`没保存成功：${failed.join('；')}`)
      return { saved }
    },
    // 只回放弃了几个；一个都没加载时连数字都没有
    'asset.revert': (a) => {
      const list = packagesArg(a).filter(loaded)
      for (const p of list) state.bp.dirty.delete(p)
      state.assets.reverted.push(...list)
      return list.length ? { reverted: list.length } : {}
    },
    // 这一版还没有
    'asset.rescue': undefined,
  }
}

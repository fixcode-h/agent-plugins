import { useEffect, useState, useSyncExternalStore } from 'react'

/**
 * 同一个脚本连着跑了几次（全面审视 P7）：对话里每次 run 一张卡片，以前「已暂停」「游戏被停止」两张各写一遍脚本名和步数，
 * 看不出是同一个脚本的第几次。卡片挂上时按先后登记（对话从上往下渲染，先挂上的是先跑的），同项目同脚本的卡片编号「第 N 次」，
 * 不是最后一次的卡片默认收起并标「后面又跑过」。只管此刻挂着的卡片，不存盘
 */
type Entry = { key: string; id: number }
let seq = 0
let entries: Entry[] = []
const subs = new Set<() => void>()
const emit = () => subs.forEach((f) => f())
const subscribe = (f: () => void) => {
  subs.add(f)
  return () => {
    subs.delete(f)
  }
}
const snapshot = () => entries

export type RunSibling = { nth: number; count: number }

/** 这张卡片是同一脚本的第几次、一共几次；key 为空（临时步骤）或只有一张时返回 undefined */
export function useRunSibling(key: string | undefined): RunSibling | undefined {
  const [id] = useState(() => ++seq)
  useEffect(() => {
    if (!key) return
    entries = [...entries, { key, id }].sort((a, b) => a.id - b.id)
    emit()
    return () => {
      entries = entries.filter((e) => e.id !== id)
      emit()
    }
  }, [key, id])
  const snap = useSyncExternalStore(subscribe, snapshot)
  if (!key) return undefined
  const same = snap.filter((e) => e.key === key)
  const i = same.findIndex((e) => e.id === id)
  return i < 0 || same.length < 2 ? undefined : { nth: i + 1, count: same.length }
}

/**
 * 报告、运行卡片里分级步骤行的左边距和线（用户 2026-11-30：步骤之间用线分开，免得看着连成一块）：
 * 段标题的折叠箭头在最左，第一层步骤的箭头对着段的状态图标，往下每层 +20px；
 * 上级块画一条竖线连着块里的步骤，和上一行之间画一条从这一步箭头处开始的细横线，层级照样看得出来。
 * 行本身要 relative（线是绝对定位的）
 */

/** 第 0 层步骤的左边距：段标题 px-3（12）+ 箭头（14）+ 间距（8），步骤的箭头正好对着段的状态图标 */
export const TREE_PAD0 = 34
export const TREE_STEP = 20
export const treePad = (depth: number) => TREE_PAD0 + depth * TREE_STEP
/** 箭头 + 间距 + 状态图标 + 间距：一行文字从这里开始（说明、变量对齐到这里） */
export const TREE_TEXT = 14 + 8 + 14 + 8

export function TreeRules({ depth, rule }: { depth: number; rule?: boolean }) {
  return (
    <>
      {rule && (
        <span
          aria-hidden
          className="ue:pointer-events-none ue:absolute ue:top-0 ue:right-0 ue:h-px ue:bg-line/70"
          style={{ left: treePad(depth) }}
        />
      )}
      {Array.from({ length: depth }, (_, k) => (
        <span
          key={k}
          aria-hidden
          className="ue:pointer-events-none ue:absolute ue:top-0 ue:bottom-0 ue:w-px ue:bg-line"
          style={{ left: treePad(k) + 7 }}
        />
      ))}
    </>
  )
}

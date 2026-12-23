import { ChevronsDownUp, Copy, ExternalLink, FilePenLine, History, LocateFixed, MessageSquare } from 'lucide-react'
import type { MouseEvent } from 'react'
import { openMenu } from '@panel/web/src/components/ui/item-menu'
import { openAssetDiff } from '../asset-diff/store.ts'
import { showChanges, useDirtyState } from '../asset-dirty/store.ts'
import { useToChat } from '../chat.tsx'
import { useUe } from '../ctx.tsx'
import { h, t } from '../host.ts'
import { useOpenInEditor } from '../sections/assets/asset-menu.ts'
import { actionChip, groupTitle, VcsList } from './VcsList.tsx'
import {
  foldOtherGroups,
  reloadVcs,
  setVcsOpen,
  toggleVcsGroup,
  useVcsPending,
  type VcsPendingFile,
  type VcsPendingView,
} from './store.ts'

type Group = VcsPendingView['groups'][number]

const objectPath = (pkg: string) => `${pkg}.${pkg.split('/').pop() ?? ''}`

/**
 * 资源页左栏的「版本管理」整块：取数（store.ts）、右键菜单，交给 VcsList 画。
 * 点一项 = 打开那个资源并切到「改动」页的「库里 → 磁盘上」。
 * 第一版只看不改（用户 2026-12-07 看效果图时的推荐方案）：提交、还原、移动变更列表还在 P4V / Git 客户端里做
 */
export function VcsSection({
  selected,
  onOpen,
  onReveal,
}: {
  /** 右边正在看的资源（对象路径或包路径） */
  selected?: string
  onOpen: (path: string) => void
  onReveal?: (path: string) => void
}) {
  const { project } = useUe()
  const { toast } = h()
  const s = useVcsPending()
  const dirty = useDirtyState().items
  const { editorOn, open } = useOpenInEditor()
  const chat = useToChat()
  const vcs = s.view?.vcs ?? ''

  const copy = (v: string) => void navigator.clipboard.writeText(v).then(() => toast.success(t('已复制')))
  const disk = (f: VcsPendingFile) => `${project.root.replace(/[\\/]+$/, '')}/${f.rel}`
  const openFile = (f: VcsPendingFile) => {
    showChanges(f.pkg, 'vcs')
    onOpen(objectPath(f.pkg))
  }
  const groupName = (g: Group) => (g.kind === 'changelist' ? `#${g.id}` : groupTitle(g.kind))

  const fileMenu = (e: MouseEvent, f: VcsPendingFile) => {
    const gone = actionChip(f.action)[0] === 'del'
    openMenu(e, [
      { title: `${f.pkg.split('/').pop()} · ${actionChip(f.action)[1]}` },
      { label: t('看改动'), icon: FilePenLine, onClick: () => openFile(f) },
      { label: t('历史版本…'), icon: History, onClick: () => openAssetDiff(f.pkg) },
      !gone && {
        label: t('在 UE 编辑器打开'),
        icon: ExternalLink,
        disabled: !editorOn,
        hint: editorOn ? undefined : t('编辑器没开'),
        onClick: () => void open(objectPath(f.pkg)),
      },
      !gone &&
        onReveal && {
          label: t('在文件夹里定位'),
          icon: LocateFixed,
          onClick: () => onReveal(objectPath(f.pkg)),
        },
      'sep',
      { label: t('复制磁盘路径'), icon: Copy, onClick: () => copy(disk(f)) },
      f.depot && { label: t('复制 depot 路径'), icon: Copy, onClick: () => copy(f.depot ?? '') },
    ])
  }

  /** 「发给对话」：变更列表号、描述、文件清单（相对项目根，带动作），Agent 拿去接着检查或写提交说明 */
  const describe = (g: Group) =>
    [
      `${vcs === 'p4' ? t('P4 变更列表') : 'Git'} ${groupName(g)}${g.desc ? `：${g.desc}` : ''}（${t('项目')} ${project.root}）`,
      ...g.files.map(
        (f) =>
          `- ${f.rel}  ${f.action}${f.behind ? `  ${t('落后 #{a}/#{b}', { a: f.have ?? 0, b: f.head ?? 0 })}` : ''}${f.unresolved ? `  ${t('要先 resolve')}` : ''}`,
      ),
      // 这段话是以用户的口气发出去的，「要先 resolve」会被 Agent 当成吩咐：合并要由人来看，和面板 vcs_status 里的说法一致
      ...(g.files.some((f) => f.unresolved)
        ? [t('标着「要先 resolve」的由我在 P4V 里处理，你不要跑 p4 resolve。')]
        : []),
    ].join('\n')

  const groupMenu = (e: MouseEvent, g: Group) =>
    openMenu(e, [
      { title: `${groupName(g)}${g.desc ? ` ${g.desc}` : g.kind === 'default' ? ` ${t('默认变更列表')}` : ''}` },
      {
        label: t('发给对话（{n} 个文件）', { n: g.files.length }),
        icon: MessageSquare,
        onClick: () => chat.send(describe(g)),
      },
      g.kind === 'changelist' && { label: t('复制变更列表号'), icon: Copy, onClick: () => copy(g.id) },
      { label: t('复制文件清单'), icon: Copy, onClick: () => copy(g.files.map((f) => f.rel).join('\n')) },
      'sep',
      { label: t('收起其他分组'), icon: ChevronsDownUp, onClick: () => foldOtherGroups(g.id) },
    ])

  return (
    <>
      <VcsList
        view={s.view}
        error={s.error}
        loading={s.loading}
        open={s.open}
        onOpenChange={setVcsOpen}
        folded={s.folded}
        onToggleGroup={toggleVcsGroup}
        selected={selected?.split('.')[0]}
        dirty={new Set(dirty.map((d) => d.package))}
        onRefresh={reloadVcs}
        onOpenFile={openFile}
        onFileMenu={fileMenu}
        onGroupMenu={groupMenu}
      />
      {chat.dialog}
    </>
  )
}

import {
  Archive,
  ArrowDown,
  CircleCheck,
  CircleDot,
  CirclePlus,
  GitBranch,
  GitMerge,
  ListTodo,
  RefreshCw,
  Users,
  type LucideIcon,
} from 'lucide-react'
import { useState, type MouseEvent, type ReactNode } from 'react'
import { Caret } from '@panel/web/src/components/ui/tree/caret'
import { assetIcon } from '../asset-icons.ts'
import { Chip, Mini, type ChipTone } from '../asset-dirty/row-parts.tsx'
import { h, t } from '../host.ts'
import { guessClass } from '../inspect/layouts/pick.ts'
import type { VcsPendingFile, VcsPendingView } from './store.ts'

type Group = VcsPendingView['groups'][number]

/** 列表最多露几行，再多在区里滚：别把下面的收藏和文件夹树挤没了 */
const MAX_ROWS = 10
const ROW = 44
const GROUP_ROW = 26

/**
 * 资源页左栏的「版本管理」（效果图 designs/UE资源页版本管理改动-效果图 1、3）：版本管理里没提交的改动，
 * P4 按变更列表（默认 / #号 + 描述）分组，Git 按已暂存 / 未暂存 / 未跟踪分组；行尾标编辑 / 新增 / 删除，
 * 落后于库里、别人也开着的标黄，编辑器里还没保存的带橙点。只列资源（用户 2026-12-07 定），代码和配置在 IDE / VS 里看。
 * 只管显示和交互，数据由调用方给（VcsSection），设置 →「组件」里的示例也用它
 */
export function VcsList({
  view,
  error,
  loading,
  open,
  onOpenChange,
  folded,
  onToggleGroup,
  selected,
  dirty,
  onRefresh,
  onOpenFile,
  onFileMenu,
  onGroupMenu,
}: {
  view?: VcsPendingView
  error?: string
  loading?: boolean
  open: boolean
  onOpenChange: (open: boolean) => void
  folded: string[]
  onToggleGroup: (id: string) => void
  /** 右边正在看的资源包路径 */
  selected?: string
  /** 编辑器里还没保存的包 */
  dirty?: Set<string>
  onRefresh: () => void
  onOpenFile: (f: VcsPendingFile, g: Group) => void
  onFileMenu?: (e: MouseEvent, f: VcsPendingFile, g: Group) => void
  onGroupMenu?: (e: MouseEvent, g: Group) => void
}) {
  const { cn } = h()
  const groups = view?.groups ?? []
  const total = groups.reduce((n, g) => n + g.files.length, 0)
  // 没有版本管理、或者一个改动都没有：整块不画（和「当前修改」一样）；问失败了要说出来
  if (!error && !total) return null
  const label = view?.vcs === 'p4' ? 'P4' : view?.vcs === 'git' ? 'Git' : ''

  return (
    <div className="ue:border-b ue:border-line ue:py-1">
      <div className="ue:flex ue:h-7 ue:items-center ue:gap-1.5 ue:pr-1.5 ue:pl-1.5 ue:text-footnote">
        <button
          type="button"
          aria-expanded={open}
          onClick={() => onOpenChange(!open)}
          className="ue:flex ue:min-w-0 ue:flex-1 ue:cursor-pointer ue:items-center ue:gap-1.5 ue:text-muted ue:hover:text-fg"
        >
          <span className="ue:flex ue:h-4 ue:w-4 ue:shrink-0 ue:items-center ue:justify-center">
            <Caret open={open} />
          </span>
          <GitBranch className="ue:h-3.5 ue:w-3.5 ue:shrink-0" />
          <span className="ue:font-medium ue:whitespace-nowrap ue:text-fg">{t('版本管理')}</span>
          {label && (
            <span className="ue:inline-flex ue:h-[18px] ue:min-w-0 ue:items-center ue:truncate ue:rounded-(--c-badge-radius) ue:bg-sel ue:px-1.5 ue:font-mono ue:text-caption ue:text-muted">
              {view?.label ? `${label} · ${view.label}` : label}
            </span>
          )}
          <span className="ue:text-caption ue:text-subtle">{total}</span>
        </button>
        <Mini
          icon={<RefreshCw className={cn(loading && 'ue:animate-spin')} />}
          title={t('重新问版本管理')}
          onClick={onRefresh}
        />
      </div>
      {open && (
        <>
          {error && <p className="ue:mx-3 ue:my-1 ue:text-caption ue:text-danger">{error}</p>}
          {view?.note && <p className="ue:mx-3 ue:my-1 ue:text-caption ue:text-subtle">{view.note}</p>}
          <div role="tree" className="ue:overflow-y-auto" style={{ maxHeight: MAX_ROWS * ROW }}>
            {groups.map((g) => {
              const on = !folded.includes(g.id)
              return (
                <div key={g.id} role="group">
                  <GroupRow
                    group={g}
                    vcs={view?.vcs}
                    open={on}
                    onToggle={() => onToggleGroup(g.id)}
                    onMenu={onGroupMenu}
                  />
                  {on &&
                    g.files.map((f) => (
                      <FileRow
                        key={`${g.id}|${f.rel}`}
                        f={f}
                        on={selected === f.pkg}
                        dirty={!!dirty?.has(f.pkg)}
                        onOpen={() => onOpenFile(f, g)}
                        onMenu={onFileMenu && ((e) => onFileMenu(e, f, g))}
                      />
                    ))}
                </div>
              )
            })}
          </div>
          {!!view?.truncated && (
            <p className="ue:mx-3 ue:mb-1 ue:text-caption ue:text-subtle">
              {t('只列了前 {n} 个文件', { n: view.truncated })}
            </p>
          )}
        </>
      )}
    </div>
  )
}

const GROUP_ICON: Record<string, LucideIcon> = {
  default: ListTodo,
  changelist: ListTodo,
  staged: CircleCheck,
  unstaged: CircleDot,
  untracked: CirclePlus,
}

function GroupRow({
  group: g,
  vcs,
  open,
  onToggle,
  onMenu,
}: {
  group: Group
  vcs?: string
  open: boolean
  onToggle: () => void
  onMenu?: (e: MouseEvent, g: Group) => void
}) {
  const Icon = GROUP_ICON[g.kind] ?? ListTodo
  const head: ReactNode =
    g.kind === 'changelist' ? (
      <span className="ue:font-mono ue:font-medium ue:text-fg">#{g.id}</span>
    ) : (
      <span className="ue:font-medium ue:whitespace-nowrap ue:text-fg">{groupTitle(g.kind)}</span>
    )
  const desc = g.kind === 'default' ? t('默认变更列表') : g.desc
  return (
    <div
      role="treeitem"
      aria-expanded={open}
      tabIndex={0}
      title={g.desc}
      onClick={onToggle}
      onKeyDown={(e) => e.key === 'Enter' && onToggle()}
      onContextMenu={onMenu && ((e) => onMenu(e, g))}
      style={{ height: GROUP_ROW }}
      className="ue:mx-1 ue:flex ue:cursor-pointer ue:items-center ue:gap-1.5 ue:rounded-(--c-row-radius) ue:pr-2 ue:pl-[18px] ue:text-footnote ue:whitespace-nowrap ue:outline-none ue:hover:bg-hover ue:focus-visible:bg-hover"
    >
      <span className="ue:flex ue:h-4 ue:w-4 ue:shrink-0 ue:items-center ue:justify-center ue:text-muted">
        <Caret open={open} />
      </span>
      <Icon className="ue:h-3.5 ue:w-3.5 ue:shrink-0 ue:text-muted" aria-label={vcs} />
      {head}
      {desc && <span className="ue:min-w-0 ue:flex-1 ue:truncate ue:text-muted">{desc}</span>}
      {g.shelved && (
        <Chip title={t('这个变更列表里有搁置的文件')}>
          <Archive className="ue:h-2.5 ue:w-2.5" />
          {t('搁置')}
        </Chip>
      )}
      <span className="ue:ml-auto ue:shrink-0 ue:text-caption ue:text-subtle">{g.files.length}</span>
    </div>
  )
}

export function groupTitle(kind: string) {
  if (kind === 'default') return t('默认')
  if (kind === 'staged') return t('已暂存')
  if (kind === 'unstaged') return t('未暂存')
  if (kind === 'untracked') return t('未跟踪')
  return kind
}

/** 动作 → 小标签：P4 的 move/add、branch 算新增，move/delete 算删除，integrate 算合并（「改动」页头也用） */
export function actionChip(action: string): [ChipTone, string] {
  if (/delete/.test(action)) return ['del', t('删除')]
  if (/add|branch|untracked/.test(action)) return ['add', action === 'untracked' ? t('未跟踪') : t('新增')]
  if (action === 'rename') return ['mod', t('改名')]
  if (/integrate|import/.test(action)) return ['mod', t('合并')]
  return ['mod', t('编辑')]
}

function FileRow({
  f,
  on,
  dirty,
  onOpen,
  onMenu,
}: {
  f: VcsPendingFile
  on: boolean
  dirty: boolean
  onOpen: () => void
  onMenu?: (e: MouseEvent) => void
}) {
  const { cn } = h()
  const name = f.pkg.split('/').pop() ?? f.pkg
  const dir = f.pkg.slice(0, Math.max(0, f.pkg.length - name.length - 1))
  const { icon: Icon, tone } = assetIcon(guessClass(f.pkg) ?? (/\.umap$/i.test(f.rel) ? 'World' : ''))
  const [chipTone, chipText] = actionChip(f.action)
  const gone = chipTone === 'del'
  // 提醒标签放第二行、挤路径（悬停能看全），不挤文件名：左栏只有 260–300 宽，全放行尾时两个标签就把名字挤没了。
  // 落后和要先 resolve 会同时有（同步过一版、还没 resolve，别人又提交了一版）；不止一个时各自写短，细节在悬停里
  const warns = [f.behind, f.unresolved, f.others?.length].filter(Boolean).length
  const act = (
    <span className="ue:flex ue:shrink-0 ue:items-center ue:gap-1">
      {dirty && (
        <span
          title={t('编辑器里还有没保存的改动')}
          className="ue:h-1.5 ue:w-1.5 ue:shrink-0 ue:rounded-full ue:bg-warning"
        />
      )}
      <Chip tone={chipTone}>{chipText}</Chip>
    </span>
  )
  return (
    <div
      role="treeitem"
      tabIndex={0}
      title={f.depot ?? f.rel}
      onClick={onOpen}
      onKeyDown={(e) => e.key === 'Enter' && onOpen()}
      onContextMenu={onMenu}
      style={{ height: ROW }}
      className={cn(
        'ue:mx-1 ue:flex ue:cursor-pointer ue:items-center ue:gap-2 ue:rounded-(--c-row-radius) ue:pr-1.5 ue:pl-[38px] ue:text-footnote ue:outline-none ue:focus-visible:bg-hover',
        on ? 'ue:bg-sel' : 'ue:hover:bg-hover',
      )}
    >
      <Icon className={cn('ue:h-3.5 ue:w-3.5 ue:shrink-0', gone ? 'ue:text-subtle' : tone)} />
      <span className={cn('ue:flex ue:min-w-0 ue:flex-1 ue:flex-col', !!warns && 'ue:gap-0.5')}>
        <span className="ue:flex ue:min-w-0 ue:items-center ue:gap-2">
          <span
            className={cn(
              'ue:min-w-0 ue:flex-1 ue:truncate ue:font-mono',
              gone ? 'ue:text-muted ue:line-through' : 'ue:text-fg',
            )}
          >
            {name}
          </span>
          {!!warns && act}
        </span>
        <span className="ue:flex ue:min-w-0 ue:items-center ue:gap-1 ue:overflow-hidden">
          <span className="ue:min-w-0 ue:flex-1 ue:truncate ue:font-mono ue:text-caption ue:text-subtle">{dir}</span>
          {f.behind && (
            <Chip tone="warn" title={t('本地是 #{a}，库里已经到 #{b}', { a: f.have ?? 0, b: f.head ?? 0 })}>
              <ArrowDown className="ue:h-2.5 ue:w-2.5" />
              {warns > 1 ? t('落后') : t('落后 #{a}/#{b}', { a: f.have ?? 0, b: f.head ?? 0 })}
            </Chip>
          )}
          {f.unresolved && (
            <Chip tone="warn" title={t('同步过别人提交的新版本，还没 resolve：提交前先在 P4V 里对它点 Resolve')}>
              <GitMerge className="ue:h-2.5 ue:w-2.5" />
              {t('要先 resolve')}
            </Chip>
          )}
          {!!f.others?.length && (
            <Chip tone="warn" title={t('别人也打开着：{who}', { who: f.others.join('、') })}>
              <Users className="ue:h-2.5 ue:w-2.5" />
              {warns === 1 && <span className="ue:max-w-20 ue:truncate">{f.others[0]}</span>}
            </Chip>
          )}
        </span>
      </span>
      {!warns && act}
    </div>
  )
}

/** 设置 →「组件」里的示例：P4 的三个变更列表（落后、要先 resolve、两样都有、别人开着、新增、删除都有一行） */
export function VcsListSpecimen() {
  const view: VcsPendingView = {
    vcs: 'p4',
    label: 'hong_ws',
    base: '#have',
    groups: [
      {
        id: 'default',
        kind: 'default',
        files: [
          { rel: 'Content/Characters/Hero/BP_Hero.uasset', pkg: '/Game/Characters/Hero/BP_Hero', action: 'edit' },
          {
            rel: 'Content/Data/Items/DT_ItemConfig.uasset',
            pkg: '/Game/Data/Items/DT_ItemConfig',
            action: 'edit',
            behind: true,
            have: 5,
            head: 7,
          },
        ],
      },
      {
        id: '12345',
        kind: 'changelist',
        desc: '修复主菜单按钮位置和点击区域',
        files: [
          {
            rel: 'Content/UI/Menu/WBP_MainMenu.uasset',
            pkg: '/Game/UI/Menu/WBP_MainMenu',
            action: 'edit',
            unresolved: true,
          },
          {
            rel: 'Content/UI/Menu/Textures/T_Btn_Start.uasset',
            pkg: '/Game/UI/Menu/Textures/T_Btn_Start',
            action: 'add',
          },
          { rel: 'Content/UI/Menu/WBP_MainMenu_Old.uasset', pkg: '/Game/UI/Menu/WBP_MainMenu_Old', action: 'delete' },
        ],
      },
      {
        id: '12360',
        kind: 'changelist',
        desc: '角色移动参数调整',
        shelved: true,
        files: [
          {
            rel: 'Content/Characters/Data/DA_MoveTuning.uasset',
            pkg: '/Game/Characters/Data/DA_MoveTuning',
            action: 'edit',
            others: ['zhang@ws2'],
          },
          {
            rel: 'Content/Characters/Hero/BP_HeroCharacter.uasset',
            pkg: '/Game/Characters/Hero/BP_HeroCharacter',
            action: 'edit',
            behind: true,
            have: 12,
            head: 13,
            unresolved: true,
          },
        ],
      },
    ],
  }
  const [open, setOpen] = useState(true)
  const [folded, setFolded] = useState<string[]>([])
  const [sel, setSel] = useState('/Game/UI/Menu/WBP_MainMenu')
  return (
    <div className="ue:w-full ue:max-w-sm ue:overflow-hidden ue:rounded-lg ue:border ue:border-line ue:bg-card">
      <VcsList
        view={view}
        open={open}
        onOpenChange={setOpen}
        folded={folded}
        onToggleGroup={(id) => setFolded((f) => (f.includes(id) ? f.filter((x) => x !== id) : [...f, id]))}
        selected={sel}
        dirty={new Set(['/Game/Characters/Hero/BP_Hero'])}
        onRefresh={() => undefined}
        onOpenFile={(f) => setSel(f.pkg)}
      />
    </div>
  )
}

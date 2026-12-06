import { Copy, Network } from 'lucide-react'
import { useEffect, useState } from 'react'
import { t } from '@shared/i18n'
import { copyText } from '@/lib/copy-text'
import { toast } from '@/lib/toast'
import { Button } from '@/components/ui/button'
import { ConfirmDialog } from '@/components/ui/dialog'
import { IconButton } from '@/components/ui/icon-button'
import { Input } from '@/components/ui/input'
import { StatusPill } from '@/components/ui/status-pill'
import { h } from '../../../host.ts'

interface Entry {
  name: string
  command: string
  args: string[]
  env: Record<string, string>
}
interface ClientRow {
  key: string
  name: string
  clis: string[]
  lastUsedAt?: number
  online: boolean
  running: number
  entry: Entry
}
interface CliRow {
  id: string
  name: string
  file: string
  /** 装着哪个接入方的凭据 */
  key?: string
}
interface Data {
  hostScript: string
  clients: ClientRow[]
  clis: CliRow[]
}

/** 通用的 MCP 配置片段（Cursor、其他 Agent 手动粘贴用） */
const snippet = (e: Entry) =>
  JSON.stringify({ mcpServers: { [e.name]: { command: e.command, args: e.args, env: e.env } } }, null, 2)

const ago = (ms?: number) => {
  if (!ms) return t('还没用过')
  const min = Math.round((Date.now() - ms) / 60_000)
  if (min < 1) return t('刚刚用过')
  if (min < 60) return t('{n} 分钟前用过', { n: min })
  const hr = Math.round(min / 60)
  return hr < 48 ? t('{n} 小时前用过', { n: hr }) : t('{n} 天前用过', { n: Math.round(hr / 24) })
}

/**
 * 「接入其他 Agent」（用户 2026-12-06）：终端里的 Claude Code、Codex 等也能同时用 GPT 生图，面板没开时也能用。
 * 每个接入方一个凭据（唯一 ID），任务和 ChatGPT 对话按它记、结果只回给它；凭据写进那个 CLI 的全局 MCP 配置，
 * 写法按面板的 CLI 定义走（面板的共用能力 server/mcp-library/cli-entry）。其他 Agent 复制配置片段手动粘贴。
 */
export function AgentsCard() {
  const api = h().api
  const [d, setD] = useState<Data>()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState('')
  const [name, setName] = useState('')
  // 撤销先确认：按钮在「接入」的同一位置，连点两下不能把刚接入的又撤掉（云端实测踩到）
  const [revoking, setRevoking] = useState<ClientRow>()
  const load = () =>
    api
      .get<Data>('/clients')
      .then((x) => (setD(x), setError('')))
      .catch((e: Error) => setError(e.message))
  useEffect(() => {
    void load()
    // 只在打开插件页时查一次，改完自己再查
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  const run = async (id: string, f: () => Promise<void>) => {
    setBusy(id)
    try {
      await f()
      await load()
    } catch (e) {
      toast.error((e as Error).message)
    } finally {
      setBusy('')
    }
  }
  const connect = (cli: CliRow) =>
    run(cli.id, async () => {
      await api.post('/clients', { name: t('{cli} · 本机', { cli: cli.name }), clis: [cli.id] })
      toast.success(t('已接入 {cli}：新开的 {cli} 会话里就有 GPT 生图工具', { cli: cli.name }))
    })
  const revoke = (c: ClientRow) =>
    run(c.key, async () => {
      await api.post(`/clients/${c.key}/revoke`)
      toast.success(t('已撤销「{name}」的接入', { name: c.name }))
    })
  const manual = () =>
    run('manual', async () => {
      const r = await api.post<{ client: ClientRow }>('/clients', { name: name || t('其他 Agent'), clis: [] })
      const row = (await api.get<Data>('/clients')).clients.find((x) => x.key === r.client.key)
      if (row) await copyText(snippet(row.entry), { done: t('配置已复制：粘贴到那个 Agent 的 MCP 配置里') })
      setName('')
    })
  const byKey = new Map((d?.clients ?? []).map((c) => [c.key, c]))
  return (
    <div
      className="gi:flex gi:flex-col gi:gap-2 gi:rounded-lg gi:border gi:border-line gi:bg-card gi:px-3.5 gi:py-3"
      data-gi-agents={(d?.clients ?? []).length}
    >
      <div className="gi:flex gi:items-center gi:gap-2">
        <Network className="gi:h-4 gi:w-4 gi:shrink-0 gi:text-muted" />
        <span className="gi:text-body gi:font-medium gi:text-fg">{t('接入其他 Agent')}</span>
      </div>
      <p className="gi:text-footnote gi:text-muted">
        {t(
          '让面板外的 Agent（终端里的 Claude Code、Codex 等）也能同时用 GPT 生图，面板没开时也能用。每个接入方有自己的凭据，只能用自己开的 ChatGPT 对话，结果只回给它；名额先到先得，做完就放。',
        )}
      </p>
      {(d?.clis ?? []).map((cli) => {
        const owner = cli.key ? byKey.get(cli.key) : undefined
        return (
          <div
            key={cli.id}
            className="gi:flex gi:items-center gi:gap-2 gi:border-t gi:border-line gi:pt-2"
            data-gi-cli={`${cli.id}:${owner ? 'on' : 'off'}`}
          >
            <div className="gi:flex gi:min-w-0 gi:flex-1 gi:flex-col gi:gap-0.5">
              <div className="gi:flex gi:items-center gi:gap-2">
                <span className="gi:text-body gi:text-fg">{cli.name}</span>
                {owner ? (
                  <StatusPill tone="ok">{t('已接入')}</StatusPill>
                ) : cli.key ? (
                  <StatusPill tone="wait">{t('凭据已失效')}</StatusPill>
                ) : (
                  <StatusPill tone="idle">{t('没接入')}</StatusPill>
                )}
              </div>
              <code className="gi:truncate gi:font-mono gi:text-footnote gi:text-subtle" title={cli.file}>
                {cli.file}
              </code>
            </div>
            {owner ? (
              <Button size="sm" variant="secondary" disabled={!!busy} onClick={() => setRevoking(owner)}>
                {t('撤销')}
              </Button>
            ) : (
              <Button size="sm" disabled={!!busy || !d?.hostScript} onClick={() => void connect(cli)}>
                {cli.key ? t('重新接入') : t('接入')}
              </Button>
            )}
          </div>
        )
      })}
      {!!d?.clients.length && (
        <div className="gi:flex gi:flex-col gi:gap-1.5 gi:border-t gi:border-line gi:pt-2">
          <span className="gi:text-footnote gi:font-medium gi:text-muted">{t('接入方')}</span>
          {d.clients.map((c) => (
            <div key={c.key} className="gi:flex gi:items-center gi:gap-2" data-gi-client={c.key}>
              <span className="gi:min-w-0 gi:truncate gi:text-body gi:text-fg" title={c.key}>
                {c.name}
              </span>
              {c.running > 0 ? (
                <StatusPill tone="wait" spin>
                  {t('正在生成 {n} 个', { n: c.running })}
                </StatusPill>
              ) : c.online ? (
                <StatusPill tone="ok">{t('连着')}</StatusPill>
              ) : null}
              <span className="gi:text-footnote gi:text-subtle">{ago(c.lastUsedAt)}</span>
              <span className="gi:flex-1" />
              <IconButton
                icon={Copy}
                size="xs"
                label={t('复制 MCP 配置')}
                onClick={() => void copyText(snippet(c.entry), { done: t('已复制') })}
              />
              <Button size="sm" variant="ghost" disabled={!!busy} onClick={() => setRevoking(c)}>
                {t('撤销')}
              </Button>
            </div>
          ))}
        </div>
      )}
      <div className="gi:flex gi:items-center gi:gap-2 gi:border-t gi:border-line gi:pt-2">
        <Input
          size="sm"
          className="gi:min-w-0 gi:flex-1"
          value={name}
          placeholder={t('其他 Agent 的名字，例如 Cursor')}
          onChange={(e) => setName(e.target.value)}
        />
        <Button size="sm" variant="secondary" disabled={!!busy || !d?.hostScript} onClick={() => void manual()}>
          {t('新建凭据并复制配置')}
        </Button>
      </div>
      {error && <p className="gi:text-footnote gi:text-danger">{error}</p>}
      <ConfirmDialog
        open={!!revoking}
        onOpenChange={(o) => !o && setRevoking(undefined)}
        title={t('撤销「{name}」的接入？', { name: revoking?.name ?? '' })}
        confirmText={t('撤销')}
        description={t('凭据马上失效，它写进 CLI 配置的那一项也会删掉；正在生成的任务会被取消。')}
        onConfirm={async () => {
          if (revoking) await revoke(revoking)
          setRevoking(undefined)
        }}
      />
    </div>
  )
}

import { h, t } from '../../host.ts'
import { SettingGroup, SettingRow } from '../../SettingRows.tsx'

/**
 * 运行设置里的「检查和速度」一节（GameTest 2.13.0，_settings.json 的 timeScale、uiLint）：
 * 时间缩放让长流程快进或放慢；界面规范自动检查打开后每个界面第一次出现时查一遍，结果写进报告（不让步骤失败）
 */
export interface GtCheckConfig {
  /** 表单里的原文：空 = 1 倍（不写） */
  timeScale: string
  uiLint: boolean
  /** 文件里 uiLint 原来是对象（带 rules / ignore）：开着时原样写回，不把用户手写的规则冲掉 */
  uiLintRaw?: unknown
}

export function readChecks(c: Record<string, unknown>): GtCheckConfig {
  const ts = c.timeScale
  return {
    timeScale: typeof ts === 'number' && ts !== 1 ? String(ts) : '',
    uiLint: c.uiLint === true || (!!c.uiLint && typeof c.uiLint === 'object'),
    uiLintRaw: c.uiLint,
  }
}

/** 表单 → 文件里的字段；填错时返回 error */
export function tidyChecks(v: GtCheckConfig): { config?: Record<string, unknown>; error?: string } {
  const out: Record<string, unknown> = {}
  const s = v.timeScale.trim()
  if (s) {
    const n = Number(s)
    if (!Number.isFinite(n) || n < 0.1 || n > 20) return { error: t('时间缩放要填 0.1 到 20 之间的数，1 是正常速度') }
    if (n !== 1) out.timeScale = n
  }
  if (v.uiLint) out.uiLint = v.uiLintRaw && typeof v.uiLintRaw === 'object' ? v.uiLintRaw : true
  return { config: out }
}

export const CHECK_KEYS = ['timeScale', 'uiLint'] as const

export function GtCheckSettings({
  value,
  onChange,
  supported,
}: {
  value: GtCheckConfig
  onChange: (v: GtCheckConfig) => void
  supported: boolean
}) {
  const { ui } = h()
  const need = t('要 GameTest 2.13.0 才有：到「UE 插件」更新 GameTest 后重新编译。')
  return (
    <SettingGroup page="checks" title={t('检查和速度')} desc={t('跑测试时的游戏速度、要不要顺手检查界面规范')}>
      <SettingRow
        title={t('时间缩放')}
        desc={t('跑测试时游戏时间按这个倍数走')}
        hint={
          supported
            ? t(
                '大于 1 快进（等冷却、等长动画的流程），小于 1 放慢看清楚；0.1 到 20，空着是正常速度。跑完改回原值，报告里记下倍数。「等几秒」等的是游戏时间，UI 操作间隔和超时还是真实时间。',
              )
            : need
        }
      >
        <ui.Input
          size="sm"
          className="ue:w-full"
          inputMode="decimal"
          placeholder={t('1（正常速度）')}
          disabled={!supported}
          value={value.timeScale}
          onChange={(e: { target: { value: string } }) => onChange({ ...value, timeScale: e.target.value })}
        />
      </SettingRow>
      <SettingRow
        title={t('自动检查界面规范')}
        desc={t('每个界面第一次出现时查一遍文字溢出、没翻译、超出画面、被挡住、叠在一起')}
        hint={
          supported ? t('只记进报告的「界面规范」，不让步骤失败；要让它算失败，在脚本里加「界面规范检查」节点。') : need
        }
      >
        <ui.Select
          size="sm"
          className="ue:w-full"
          value={value.uiLint ? 'on' : 'off'}
          disabled={!supported}
          onChange={(e: { target: { value: string } }) => onChange({ ...value, uiLint: e.target.value === 'on' })}
          options={[
            { value: 'off', label: t('不查（默认）') },
            { value: 'on', label: t('查') },
          ]}
        />
      </SettingRow>
    </SettingGroup>
  )
}

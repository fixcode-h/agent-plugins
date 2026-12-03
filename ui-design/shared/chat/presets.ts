import { t } from '@shared/i18n'

/**
 * 设计对话的预设示例（面板插件接口 24 的 ConversationKit.Empty）：空对话里列成卡片，点一下把 prompt 填进输入框，
 * 用户改了再发。按设计类型分（游戏 UI / 网页 UI），一条可以同时属于两类（「照参考图做」）。
 * 做成注册表：以后别的地方（新建设计页、别的插件）要加示例时 registerDesignPreset，不改这份列表的消费方。
 * 标题、说明是界面文案，按显示时的语言取（文案在 activate 之后才读好），所以写成函数；prompt 是发给 Agent 的话，不翻译。
 */
export type DesignPresetKind = 'game' | 'web'

export interface DesignPreset {
  id: string
  /** 哪类设计显示它 */
  kinds: DesignPresetKind[]
  /** lucide 图标名（PascalCase，例如 Backpack）；网页那边按名字取图标，认不得的用默认图标 */
  icon: string
  title: () => string
  desc: () => string
  /** 填进输入框的完整示例话 */
  prompt: string
}

const registry = new Map<string, DesignPreset>()

/** 加一条示例（同 id 覆盖）：返回撤销 */
export function registerDesignPreset(p: DesignPreset): () => void {
  registry.set(p.id, p)
  return () => {
    if (registry.get(p.id) === p) registry.delete(p.id)
  }
}

/** 这类设计的示例，按登记顺序 */
export const designPresets = (kind: DesignPresetKind): DesignPreset[] =>
  [...registry.values()].filter((p) => p.kinds.includes(kind))

const BUILTIN: DesignPreset[] = [
  {
    id: 'game-inventory',
    kinds: ['game'],
    icon: 'Backpack',
    title: () => t('背包'),
    desc: () => t('物品格子、分类页签、选中物品的详情'),
    prompt:
      '做一个游戏背包界面，横屏 1920×1080。左侧是 6 列 × 5 行的物品格子，每格显示图标、数量角标和品质边框（白 / 绿 / 蓝 / 紫 / 橙）；格子上方一排分类页签：全部、装备、消耗品、材料、任务道具。右侧是选中物品的详情：大图标、名称、品质、属性列表、描述，底部「使用」「出售」「丢弃」三个按钮。顶部标题栏写「背包」，右上角显示容量（如 42/60）、金币数量和关闭按钮。风格偏奇幻 RPG，深色半透明底板配金色描边。',
  },
  {
    id: 'game-shop',
    kinds: ['game'],
    icon: 'Store',
    title: () => t('商城'),
    desc: () => t('推荐横幅、商品卡片、货币和购买按钮'),
    prompt:
      '做一个游戏商城界面，横屏 1920×1080。顶部是货币栏（金币、钻石，各带「+」充值按钮）和关闭按钮；左侧竖排分类：推荐、礼包、外观、道具、限时。主区域上方一张大幅活动横幅，带倒计时；下面是 4 列商品卡片，每张卡片有商品图、名称、原价（划线）和现价、折扣角标、「购买」按钮，已售罄的卡片置灰。风格明快、色彩饱和，卡片圆角，适合二次元手游。',
  },
  {
    id: 'game-character',
    kinds: ['game'],
    icon: 'UserRound',
    title: () => t('角色详情'),
    desc: () => t('立绘、属性、装备槽和技能'),
    prompt:
      '做一个游戏角色详情界面，横屏 1920×1080。左半边是角色全身立绘，脚下有名字、职业、星级和等级；右半边分页签：属性、装备、技能。属性页列出生命、攻击、防御、暴击、速度，带数值和进度条；装备页是 6 个装备槽（武器、头盔、护甲、手套、鞋子、饰品）；技能页是 4 个技能图标，带等级和简短说明。底部「升级」「突破」两个按钮，右上角返回按钮。风格偏科幻，冷色调，发光细线描边。',
  },
  {
    id: 'game-quests',
    kinds: ['game'],
    icon: 'ListChecks',
    title: () => t('任务列表'),
    desc: () => t('任务分类、进度、奖励和领取按钮'),
    prompt:
      '做一个游戏任务列表界面，横屏 1920×1080。顶部页签：主线、支线、每日、成就，每日页签上有红点提示。左侧是任务列表，每条显示任务名、简短目标（如「击败 10 只史莱姆 3/10」）、进度条和状态（进行中 / 可领取 / 已完成）；选中的任务在右侧显示详情：任务描述、目标清单、奖励图标（经验、金币、道具）和「前往」或「领取」按钮。底部显示今日活跃度进度条和宝箱奖励。风格偏日式 RPG，羊皮纸质感底板。',
  },
  {
    id: 'web-login',
    kinds: ['web'],
    icon: 'LogIn',
    title: () => t('登录页'),
    desc: () => t('账号密码登录、第三方登录和注册入口'),
    prompt:
      '做一个网页登录页，宽 1440、高 900。左半边是品牌区：产品 Logo、一句标语和一张插画；右半边居中一个登录卡片：标题「欢迎回来」，邮箱和密码输入框（密码带显示切换），「记住我」勾选和「忘记密码」链接，主按钮「登录」，下面用分隔线隔开的「其他方式登录」（GitHub、Google、微信三个图标按钮），底部「还没有账号？注册」。风格简洁现代，大量留白，主色用蓝紫色，圆角 8px。',
  },
  {
    id: 'web-dashboard',
    kinds: ['web'],
    icon: 'LayoutDashboard',
    title: () => t('数据看板'),
    desc: () => t('指标卡、趋势图、表格和侧边导航'),
    prompt:
      '做一个网页数据看板，宽 1440、高 900。左侧是可折叠的侧边导航（概览、订单、用户、商品、设置），顶部栏有搜索框、日期范围选择、通知和头像。主区域第一行 4 张指标卡：销售额、订单数、新用户、转化率，每张带环比涨跌箭头；第二行左边一张近 30 天销售额折线图，右边一张渠道占比环形图；第三行是最近订单表格（订单号、客户、金额、状态标签、时间），带分页。风格专业清爽，浅灰底白卡片，数据用蓝绿配色。',
  },
  {
    id: 'from-reference',
    kinds: ['game', 'web'],
    icon: 'ImagePlus',
    title: () => t('照参考图做'),
    desc: () => t('附上一张截图或原画，按它还原界面'),
    prompt:
      '照我附上的参考图做这个界面（参考图：用输入框的「+」附上，或直接拖进来）：尺寸按参考图的比例，布局、控件层级和配色尽量和参考图一致，文字内容可以先照抄，图标和图片先用占位。做完告诉我哪些地方和参考图不一样、需要我补充素材的有哪些。',
  },
]
for (const p of BUILTIN) registerDesignPreset(p)

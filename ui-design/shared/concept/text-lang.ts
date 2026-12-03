/**
 * 生成的图（原画、改图）里文字用什么语言：默认跟随面板的界面语言，每个设计可以单独改（用户 2026-12-03）。
 * 以前提示词里没说，GPT 常常把按钮、标题画成英文。存在设计的 textLang 里，空字符串表示跟随面板
 */

export const TEXT_LANGS = ['zh-CN', 'zh-TW', 'en', 'ja', 'ko'] as const
export type TextLang = (typeof TEXT_LANGS)[number]

/** 界面上显示的名字（各自用本语言写，不翻译） */
export const TEXT_LANG_NAMES: Record<TextLang, string> = {
  'zh-CN': '简体中文',
  'zh-TW': '繁體中文',
  en: 'English',
  ja: '日本語',
  ko: '한국어',
}

const EN_NAMES: Record<TextLang, string> = {
  'zh-CN': 'Simplified Chinese',
  'zh-TW': 'Traditional Chinese',
  en: 'English',
  ja: 'Japanese',
  ko: 'Korean',
}

/** 实际用的语言：设计里没选就按面板语言（面板只有中文、英文两种界面） */
export function resolveTextLang(set: string | undefined, panel: 'zh' | 'en'): TextLang {
  return (TEXT_LANGS as readonly string[]).includes(set ?? '') ? (set as TextLang) : panel === 'zh' ? 'zh-CN' : 'en'
}

/** 给图片模型的一句（英文，和出图提示词的其他部分一致） */
export function textLangLine(lang: TextLang) {
  return `All visible text in the image (titles, labels, buttons, numbers' units, placeholder text) is written in ${EN_NAMES[lang]}; do not mix in other languages.`
}

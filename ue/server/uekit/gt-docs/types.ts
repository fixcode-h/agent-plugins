/** 打包进 UE 插件的 GameTest 文档（ue/scripts/sync-gametest-docs.mjs 生成 bundle.gen.ts） */
export interface GtDocAction {
  name: string
  params: string[]
  target?: boolean
  editorOnly?: boolean
  /** 看得见的动作（GameTest 2.15.0）：步间隔只停在它们后面，逻辑步骤之后不停 */
  visible?: boolean
  module: string
  summary: string
}

export interface GtDocSection {
  /** 短名#编号或标题：test#动作、script#4.5、ref#3.1 */
  id: string
  title: string
  text: string
}

export interface GtDocsBundle {
  /** 文档对应的 GameTest 版本 */
  version: string
  /** 每个动作都收的公共字段 */
  common: string[]
  actions: GtDocAction[]
  sections: GtDocSection[]
}

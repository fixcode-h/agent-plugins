import { pathStr, type GtPath, type GtStep } from '../../../../shared/gt-script/index.ts'

/** 运行记录、断点、gt.flow 推送认步骤用的键：步骤 id，没有 id 时是路径（协议 1 节） */
export const stepKey = (step: GtStep, path: GtPath) =>
  typeof step.id === 'string' && step.id ? step.id : pathStr(path)

import type { McpResult } from '../../../sdk/server.ts'

/**
 * GameTest 的结果算不算进完成依据（ue_gametest 标「验证」作用，和 ue_compile 同一套）：
 * - 跑完的场景文件（报告带 scenario）：通过算通过，失败、时好时坏（flaky：失败后重跑才过，succeeded 是 false）算没通过；
 * - 停在失败上（pauseOnFail）还在跑，没有结论；现场改过步骤才过的（patched）也不交；
 * - 跑完的批量：全部通过才算通过；
 * - 还在跑、临时步骤（Agent 探路用的 steps）、单步：没有结论，不交——探路失败不该挡住对话结束。
 * 编辑器没开时从磁盘读的旧报告（offline）不交。
 * 报告超长被写成文件时（truncated）顶层还留着 succeeded / name，照样能判断。
 */
export function gtVerdict(r: Record<string, unknown>): McpResult['verified'] {
  const batch = r.batch as { active?: boolean; label?: string; total?: number; passed?: number } | undefined
  if (batch && batch.active === false && (batch.total ?? 0) > 0)
    return { passed: batch.passed === batch.total, name: `GameTest ${batch.label ?? ''}`.trim() }
  // 编辑器没开时从磁盘读到的是以前的报告（offline），不能当成这次的结论
  if (r.offline === true || r.busy === true || typeof r.succeeded !== 'boolean') return undefined
  // 游戏被停了（GameTest 2.10.0 的 outcome: aborted）：测试没跑完，不算通过也不算没通过
  if (r.outcome === 'aborted') return undefined
  // 现场改过步骤才过（GameTest 2.13.0 的 patched）：只说明改法对，不是这份脚本的结论，要从头整份再跑
  if (Array.isArray(r.patched) && r.patched.length) return undefined
  const scenario = typeof r.scenario === 'string' ? r.scenario : ''
  if (!scenario) return undefined
  // scenario / run（面板插件接口 22）：主对话跑的是子任务请它代跑的那份时，面板按 scenario 把结论交回子任务
  const run = typeof r.runId === 'string' ? r.runId : typeof r.job === 'string' ? r.job : ''
  return { passed: r.succeeded, name: `GameTest ${r.name || scenario}`, scenario, ...(run && { run }) }
}

/**
 * 预备没通过（GameTest 2.8.0 的 outcome: blocked）：在结果里补一句下一步。缺前置时 Agent 以前会去改测试脚本、
 * 甚至在运行时改配置绕过入口（碰杯那次），这里写明该回去补前置
 */
export function withBlockedHint(r: Record<string, unknown>): Record<string, unknown> {
  if (r.outcome === 'aborted') {
    const why = typeof r.abortedReason === 'string' && r.abortedReason ? `（${r.abortedReason}）` : ''
    // 人按了停止（GameTest 2.21.0 的 cancelled）：多半是用户自己停的，不能催 Agent 马上重跑
    if (r.cancelled === true)
      return {
        ...r,
        next: `${r.abortedReason || '测试被人为停止，没跑完'}。不算失败，也不会自动重跑。不要改脚本；不是你自己停的就是用户停的，先问用户要不要重跑`,
      }
    return {
      ...r,
      next: `游戏中途被停了${why}，测试没跑完，不代表脚本有错。不要改脚本，直接重跑（预备段会自动重开游戏）；是你自己停的 PIE 就等测试结束后再停`,
    }
  }
  if (r.outcome !== 'blocked') return r
  const step = typeof r.blockedStep === 'string' ? r.blockedStep : '预备的一步'
  const reason = typeof r.blockedReason === 'string' ? r.blockedReason : ''
  const why = reason ? `（${reason}）` : ''
  // 等待没等到（循环跑满、超时）多半是脚本等得不够，不是缺前置（碰杯 p_obj：loop 没写 gapMs，180 轮几秒就跑满）
  if (/循环跑满|跑满|超时|timeout|timed out/i.test(reason))
    return {
      ...r,
      next: `预备的${step}没等到${why}：多半是等得不够，不一定缺前置。先看这一步：loop 没写 gapMs 时每帧一轮、max 是轮数不是时间，改成 wait until=条件 + timeoutMs（按时间收口）或加 gapMs；条件写得对、等够了还不成立，再按缺前置去补（表格配置、资源、剧情、环境）`,
    }
  return {
    ...r,
    next: `前置不满足：${step}没通过${why}，测试本身没开始。先补前置（表格配置、资源、剧情、环境）再重跑；不要改测试脚本的开始段，也不要在运行时改配置或跳过入口`,
  }
}

const $ = (id) => document.getElementById(id)
const el = (tag, cls, text) => {
  const e = document.createElement(tag)
  if (cls) e.className = cls
  if (text != null) e.textContent = text
  return e
}

const PHASE = { queued: '排队', prepare: '准备', send: '发送', generate: '生成中', fetch: '取图' }
// 和本机服务的总进度换算一致：排队 0、准备 2、发送 5、生成 5–95、取图 96
function overallOf(j) {
  if (j.phase === 'queued') return 0
  if (j.phase === 'prepare') return 2
  if (j.phase === 'send') return 5
  if (j.phase === 'fetch') return 96
  return j.percent != null ? 5 + Math.min(100, j.percent) * 0.9 : 5
}
// 还没读到过 ChatGPT 的百分比时不显示数字（显示一个算出来的 6% 只会误导）
function pctLabel(j, pct) {
  if (j.phase === 'generate' && j.percent == null) return '…'
  return Math.round(pct) + '%' + (j.percentStale ? '*' : '')
}
const convOf = (url) => {
  const m = /\/c\/([\w-]+)/.exec(url || '')
  return m ? m[1] : null
}

let toastTimer = null
function toast(text) {
  $('toast').textContent = text
  clearTimeout(toastTimer)
  toastTimer = setTimeout(() => {
    $('toast').textContent = ''
  }, 2000)
}

async function refresh() {
  let s
  try {
    s = await chrome.runtime.sendMessage({ cmd: 'bridgeState' })
  } catch {
    return
  }
  if (!s) return
  $('ver').textContent = 'v' + s.version

  // 连接状态
  $('dot').className = 'dot' + (s.connected ? ' on' : '')
  // 面板没开时连的是独立生图主机（面板外的 Agent 拉起的），面板一开就交给面板
  const target = s.serverRole === 'standalone' ? '独立生图主机（面板没开）' : 'Agent 面板'
  $('state').textContent = s.connected
    ? s.busy
      ? `已连接${target}，${s.busy} 个任务在生成`
      : `已连接${target}`
    : '没连上 Agent 面板'
  $('err').textContent = s.connected ? '' : s.lastError || ''

  // 版本提示：面板插件升级后扩展会自己重新加载，这里只在还没换过来时提示
  $('banner').innerHTML = ''
  if (s.connected && s.serverVersion && s.serverVersion !== s.version) {
    $('banner').appendChild(
      el(
        'div',
        'banner warn',
        `扩展 v${s.version} 不是面板插件带的 v${s.serverVersion}：手上的任务跑完后会自动重新加载；没有的话在扩展管理页点「重新加载」。`,
      ),
    )
  }

  // 任务
  const jobs = s.jobs || []
  const cap = s.maxParallel || 5
  $('jobCount').textContent = jobs.length ? `${jobs.length} 个 · 上限 ${cap}` : `上限 ${cap}`
  $('jobs').innerHTML = ''
  if (!jobs.length) $('jobs').appendChild(el('div', 'empty', '空闲'))
  for (const j of jobs) {
    const pct = overallOf(j)
    const box = el('div', 'job')
    const head = el('div', 'job-head')
    head.append(el('span', 'pill' + (j.phase === 'queued' ? ' queued' : ''), PHASE[j.phase] || j.phase || '…'))
    // 面板外的接入方：显示是哪个 Agent 发起的
    if (j.client) head.append(el('span', 'who', j.client))
    const msg = el('span', 'job-msg', j.message || '')
    msg.title = (j.message || '') + (j.tabId ? `（页签 ${j.tabId}）` : '')
    const pl = el('span', 'pct', pctLabel(j, pct))
    if (j.percentStale) pl.title = '上次切到这个对话时看到的进度（页签正在看别的对话）'
    head.append(msg, pl)
    const bar = el('div', 'bar')
    const fill = el('div')
    fill.style.width = Math.min(100, pct) + '%'
    bar.appendChild(fill)
    box.append(head, bar)
    $('jobs').appendChild(box)
  }

  // 页签
  const tabs = s.tabs || []
  $('tabCount').textContent = tabs.length ? `${tabs.length} 个 · 工作页签 ${tabs.filter((t) => t.worker).length}` : ''
  $('tabs').innerHTML = ''
  if (!tabs.length)
    $('tabs').appendChild(el('li', 'empty', '没有打开的 ChatGPT 页签（生图时自动开一个，之后都在它里面切对话）'))
  for (const t of tabs) {
    const li = el('li')
    const title = el('span', 't', t.title || '(无标题)')
    const cid = convOf(t.url)
    title.title = `${t.title || ''}${cid ? `\n对话 ${cid}` : ''}\n页签 ${t.id}`
    li.appendChild(title)
    if (t.using) li.appendChild(el('span', 'tag busy', '操作中'))
    else if (t.busy) li.appendChild(el('span', 'tag busy', '有任务'))
    for (const c of t.clients || []) li.appendChild(el('span', 'tag who', c))
    if (t.worker) li.appendChild(el('span', 'tag', '工作'))
    if (t.active) li.appendChild(el('span', 'tag active', '可见'))
    $('tabs').appendChild(li)
  }

  // 设置只读：由面板下发
  $('par').textContent = String(s.maxParallel ?? 5)
  $('idle').textContent = String(s.workerIdleMin ?? 30)
  $('port').textContent = s.port ? String(s.port) : '—'
}

$('reconnect').onclick = async () => {
  await chrome.runtime.sendMessage({ cmd: 'reconnect' })
  toast('正在重新连接')
  setTimeout(refresh, 800)
}
$('closeWorkers').onclick = async () => {
  const r = await chrome.runtime.sendMessage({ cmd: 'closeWorkers' })
  toast(r && r.closed ? `关闭了 ${r.closed} 个空闲工作页签` : '没有空闲的工作页签')
  setTimeout(refresh, 300)
}

refresh()
setInterval(refresh, 1000)

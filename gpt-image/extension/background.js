// Agent 面板 · GPT 生图 - 扩展后台（service worker）。改自 ChatGPT Image Bridge。
// 用 WebSocket 连 Agent 面板里 GPT 生图插件的本机服务（ws://127.0.0.1:<port>/?role=extension&token=…），收到任务后驱动 ChatGPT 页签生图。
// 所有等待 / 轮询都在这里做（后台页签里的页面定时器会被节流）。
//
// 端口和配对令牌在扩展目录的 pairing.json 里：面板插件把扩展放到自己的数据目录时写进去，别的扩展和网页读不到。
// 并发上限、空闲工作页签自动关闭由面板插件设置决定，连上时下发（config 消息），这里只存一份给离线时用。
// 多对话并发：一个页签（对话）同一时间只跑一个任务，不同页签之间并发；新对话在插件自己开的后台「工作页签」里进行。
// 任务续接：发出提示词后的任务上下文存在 storage.session 里，service worker 被回收重启后接着等图；
//           连接断开期间产生的结果先存着，重连后补发。

const VERSION = chrome.runtime.getManifest().version
const DEFAULT_PARALLEL = 5
const DEFAULT_WORKER_IDLE_MIN = 30
const CHATGPT_URLS = ['https://chatgpt.com/*', 'https://chat.openai.com/*']
const NEW_CHAT_URL = 'https://chatgpt.com/'

let ws = null
let retryDelay = 2000
let retryTimer = null
let lastError = ''
let serverVersion = null
// 连着的是面板里的插件（panel）还是面板没开时的独立主机（standalone）
let serverRole = null
// 正在运行的生图任务：id -> 最近一条进度（弹窗显示用）
const jobs = new Map()
// 服务端要求取消的任务
const cancelled = new Set()
// 连接断开时没送出去的结果：重连后补发
const outbox = new Map()

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
// Dot 聊天生图（opGenerateDot）：单独一个文件，函数和这里的共用一个全局作用域
importScripts('dot.js')
// Gemini 网页生图（opGenerateGemini）：2026-12-10 从面板自带扩展搬来
importScripts('gemini.js')
class CancelError extends Error {
  constructor() {
    super('任务已取消')
    this.cancelled = true
  }
}
function checkCancel(id) {
  if (cancelled.has(id)) throw new CancelError()
}

// ---------------- 设置（面板下发，存一份） ----------------
async function getSetting(key, def) {
  try {
    const r = await chrome.storage.local.get(key)
    return r[key] ?? def
  } catch {
    return def
  }
}
async function getMaxParallel() {
  return Math.min(
    Math.max(Math.round(Number(await getSetting('maxParallel', DEFAULT_PARALLEL))) || DEFAULT_PARALLEL, 1),
    8,
  )
}
async function getWorkerIdleMin() {
  const n = Number(await getSetting('workerIdleMin', DEFAULT_WORKER_IDLE_MIN))
  return Number.isFinite(n) && n >= 0 ? n : DEFAULT_WORKER_IDLE_MIN
}

// 配对信息：每次现读（插件改了端口、重新生成令牌时不用重新加载扩展）
async function pairing() {
  try {
    const r = await fetch(chrome.runtime.getURL('pairing.json'), { cache: 'no-store' })
    const j = await r.json()
    return { port: Number(j.port) || 0, token: String(j.token || '') }
  } catch {
    return { port: 0, token: '' }
  }
}
async function getPort() {
  return (await pairing()).port
}

// ---------------- 与面板插件的连接 ----------------
const isOpen = () => !!ws && ws.readyState === WebSocket.OPEN
function send(obj) {
  if (isOpen()) ws.send(JSON.stringify(obj))
}
// 结果必须送到：没连上就先存着
function sendResult(msg) {
  if (isOpen()) {
    try {
      ws.send(JSON.stringify(msg))
      return
    } catch {
      /* 下面存着 */
    }
  }
  outbox.set(msg.id, msg)
}

let connecting = false
async function connect() {
  if (connecting || (ws && (ws.readyState === WebSocket.CONNECTING || ws.readyState === WebSocket.OPEN))) return
  connecting = true
  try {
    clearTimeout(retryTimer)
    retryTimer = null
    const { port, token } = await pairing()
    if (!port || !token) {
      lastError = '扩展目录里没有 pairing.json：请从 Agent 面板的 GPT 生图插件页安装扩展'
      scheduleRetry()
      return
    }
    // 对着没人监听的端口建 WebSocket，Chrome 会把 ERR_CONNECTION_REFUSED 记成扩展错误（try/catch 拦不住），
    // 所以先用 fetch 探一下端口上是不是面板插件的服务（面板没开时 fetch 失败不会记错误）
    try {
      const r = await fetch(`http://127.0.0.1:${port}/`, { cache: 'no-store' })
      const j = await r.json()
      if (j.name !== 'agent-panel-gpt-image') throw new Error('端口上不是 GPT 生图插件的服务')
    } catch (e) {
      lastError = `连不上 Agent 面板（127.0.0.1:${port}）：面板没开，或 GPT 生图插件没启用`
      scheduleRetry()
      return
    }
    let sock
    try {
      sock = new WebSocket(`ws://127.0.0.1:${port}/?role=extension&token=${encodeURIComponent(token)}`)
    } catch (e) {
      lastError = String(e)
      scheduleRetry()
      return
    }
    ws = sock
    sock.onopen = async () => {
      retryDelay = 2000
      lastError = ''
      await restoredReady
      // resume：插件还在跑（或刚续接上）的任务，服务端据此保留它们，其余的判失败
      send({
        type: 'hello',
        role: 'extension',
        version: VERSION,
        userAgent: navigator.userAgent,
        maxParallel: await getMaxParallel(),
        resume: [...jobs.keys()],
      })
      for (const m of outbox.values()) send(m)
      outbox.clear()
      updateBadge()
    }
    sock.onmessage = (ev) => {
      let msg
      try {
        msg = JSON.parse(ev.data)
      } catch {
        return
      }
      onServerMessage(msg)
    }
    sock.onclose = () => {
      if (ws === sock) ws = null
      updateBadge()
      scheduleRetry()
    }
    sock.onerror = () => {
      lastError = `连不上 Agent 面板（127.0.0.1:${port}）`
    }
  } finally {
    connecting = false
  }
}
function scheduleRetry() {
  if (retryTimer) return
  retryTimer = setTimeout(() => {
    retryTimer = null
    connect()
  }, retryDelay)
  retryDelay = Math.min(Math.round(retryDelay * 1.5), 60000)
}
function updateBadge() {
  chrome.action.setBadgeText({ text: isOpen() ? (jobs.size ? String(jobs.size) : 'ON') : '' }).catch(() => {})
  chrome.action.setBadgeBackgroundColor({ color: '#10a37f' }).catch(() => {})
}

// 面板插件升级后会把新文件覆盖到扩展目录：发现磁盘上的版本和面板说的一致、却比正在跑的新，就等手上的任务跑完后重新加载自己
let reloadPending = false
async function maybeSelfReload(want) {
  if (!want || want === VERSION || reloadPending) return
  try {
    const disk = (await (await fetch(chrome.runtime.getURL('manifest.json'), { cache: 'no-store' })).json()).version
    if (disk !== want) return
  } catch {
    return
  }
  reloadPending = true
  const tryReload = () => (jobs.size ? setTimeout(tryReload, 5000) : chrome.runtime.reload())
  tryReload()
}

// 保活：WebSocket 有消息往来时 service worker 不会被回收（Chrome 116+）；没连上时靠 alarm 定期唤醒重连。
setInterval(() => {
  if (isOpen()) send({ type: 'ping', t: Date.now() })
  else connect()
}, 20000)
chrome.alarms.create('cgpt-bridge-keepalive', { periodInMinutes: 0.5 })
chrome.alarms.onAlarm.addListener(() => {
  connect()
  closeIdleWorkers().catch(() => {})
})
chrome.runtime.onStartup.addListener(connect)
chrome.runtime.onInstalled.addListener(connect)
connect()

// ---------------- 服务端消息 ----------------
// 结构化进度：phase = queued / prepare / send / generate / fetch（阶段沿用到下一次显式切换）
//   percent / stage：ChatGPT 页面上的进度（如「即将完成」83），images：已出现的新图数，elapsedSec：本任务已用时间
function makeProgress(id, op, t0, startPhase = 'prepare') {
  let phase = startPhase
  let tabId = null // 任务拿到页签后沿用，外部据此区分并发任务各在哪个页签
  let lastPct = null,
    lastStage = ''
  return (message, data = {}) => {
    if (data.phase) phase = data.phase
    if (data.tabId) tabId = data.tabId
    // 页签在看别的对话时读不到这个对话的进度（隐藏的对话视图不会更新）：沿用上次读到的，只增不减
    if (data.percent != null && (lastPct == null || data.percent >= lastPct)) {
      lastPct = data.percent
      lastStage = data.stage || lastStage
    }
    const d = {
      phase,
      percent: null,
      stage: '',
      images: 0,
      ...data,
      tabId,
      elapsedSec: Math.round((Date.now() - t0) / 1000),
    }
    if (phase === 'generate') {
      d.percent = lastPct
      d.stage = lastStage
      d.percentStale = data.percent == null && lastPct != null
    }
    if (jobs.has(id)) jobs.set(id, { id, op, message, ...d, at: Date.now(), client: jobs.get(id).client })
    send({ type: 'progress', id, message, data: d })
  }
}

async function onServerMessage(msg) {
  if (msg.type === 'welcome') {
    serverVersion = msg.version || null
    serverRole = msg.role || 'panel'
    maybeSelfReload(serverVersion)
    return
  }
  if (msg.type === 'reload') {
    reloadPending = true
    chrome.runtime.reload()
    return
  }
  if (msg.type === 'config') {
    const set = {}
    if (msg.maxParallel != null)
      set.maxParallel = Math.min(Math.max(Math.round(Number(msg.maxParallel)) || DEFAULT_PARALLEL, 1), 8)
    if (msg.workerIdleMin != null) set.workerIdleMin = Math.max(0, Number(msg.workerIdleMin) || 0)
    chrome.storage.local.set(set).catch(() => {})
    return
  }
  if (msg.type === 'cancel') {
    if (jobs.has(msg.id)) cancelled.add(msg.id)
    return
  }
  if (msg.type !== 'job') return
  const { id, op, payload } = msg
  const progress = makeProgress(id, op, Date.now())
  try {
    let data
    if (op === 'status') data = await opStatus()
    else if (op === 'page') {
      // 探查用：把单条命令转给内容脚本
      const allowed = [
        'dom',
        'clickLabel',
        'openEditor',
        'workspace',
        'clickTool',
        'pointAt',
        'fillComment',
        'editableFields',
        'debug',
        'probe',
        'popups',
        'poll',
        'closeMenu',
        'mains',
        'attachState',
      ]
      const m = (payload && payload.msg) || {}
      if (!allowed.includes(m.cmd)) throw new Error('不支持的页面命令 ' + m.cmd)
      const tab = await pickTab(payload || {})
      await ensureContent(tab.id)
      data = await tabMsg(tab.id, m, 20000)
    } else if (op === 'debug') {
      const tab = await pickTab(payload || {})
      await ensureContent(tab.id)
      data = { tab: { id: tab.id, title: tab.title }, page: await tabMsg(tab.id, { cmd: 'debug' }) }
      if (payload && payload.menu) {
        data.menu = {}
        for (const mode of ['pointer', 'click']) {
          await tabMsg(tab.id, { cmd: 'pressToolButton', mode })
          await sleep(800)
          data.menu[mode] = await tabMsg(tab.id, { cmd: 'popups' })
          await tabMsg(tab.id, { cmd: 'closeMenu' })
          await sleep(500)
        }
      }
    } else if (op === 'generate') {
      // client：哪个 Agent 发起的（面板外的接入方才有），弹窗和工作页签组的标题按它显示
      jobs.set(id, {
        id,
        op,
        message: '开始',
        phase: 'prepare',
        at: Date.now(),
        client: (payload && payload.client) || '',
      })
      updateWorkerGroup()
      updateBadge()
      try {
        data =
          payload && payload.site === 'dot'
            ? await opGenerateDot(payload, progress, id)
            : payload && payload.site === 'gemini'
              ? await opGenerateGemini(payload, progress, id)
              : await opGenerate(payload || {}, progress, id)
      } finally {
        jobs.delete(id)
        cancelled.delete(id)
        updateBadge()
        updateWorkerGroup()
      }
    } else throw new Error('未知操作 ' + op)
    sendResult({ type: 'result', id, ok: true, data })
  } catch (e) {
    sendResult({ type: 'result', id, ok: false, error: (e && e.message) || String(e), code: errorCode(e) })
  }
}
function errorCode(e) {
  if (e && e.cancelled) return 'cancelled'
  if (e && e.quota) return 'quota'
  return undefined
}

// ---------------- 页签工具 ----------------
const chatTabs = () => chrome.tabs.query({ url: CHATGPT_URLS })

// 给页面发命令并等回复。超时计时器在收到回复后清掉：不能用 Promise.race 配一个会 reject 的 sleep，
// 输掉的那一路过后还会 reject，没人接就被 Chrome 记成插件错误（每次轮询都留一个）。
function tabMsg(tabId, msg, timeoutMs = 15000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('ChatGPT 页面无响应：' + msg.cmd)), timeoutMs)
    chrome.tabs.sendMessage(tabId, msg).then(
      (r) => {
        clearTimeout(timer)
        if (r == null) reject(new Error('ChatGPT 页面没有返回：' + msg.cmd))
        else resolve(r)
      },
      (e) => {
        clearTimeout(timer)
        reject(e)
      },
    )
  })
}
async function ensureContent(tabId) {
  try {
    const r = await tabMsg(tabId, { cmd: 'ping' }, 3000)
    if (r.ok) return
  } catch {
    /* 没注入，下面补 */
  }
  // 被浏览器冻结的页签里 executeScript 会一直挂着，限时
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('ChatGPT 页签无响应（可能被浏览器冻结或还在加载）')), 15000)
    chrome.scripting.executeScript({ target: { tabId }, files: ['content.js'] }).then(
      (r) => {
        clearTimeout(timer)
        resolve(r)
      },
      (e) => {
        clearTimeout(timer)
        reject(e)
      },
    )
  })
  await sleep(300)
  const r = await tabMsg(tabId, { cmd: 'ping' }, 3000)
  if (!r.ok) throw new Error('无法在 ChatGPT 页签注入脚本')
}
async function waitTabComplete(tabId, timeoutMs = 60000) {
  const t0 = Date.now()
  while (Date.now() - t0 < timeoutMs) {
    const t = await chrome.tabs.get(tabId)
    if (t.status === 'complete') return t
    await sleep(500)
  }
  throw new Error('ChatGPT 页签加载超时')
}
// 探查 / 调试命令用的页签：指定的，或用户当前 / 最近用的
async function pickTab(payload) {
  const tabs = await chatTabs()
  if (payload.tabId) {
    const t = tabs.find((x) => x.id === payload.tabId)
    if (t) return t
    throw new Error(`没有 id 为 ${payload.tabId} 的 ChatGPT 页签`)
  }
  if (payload.tabTitle) {
    const t = tabs.find((x) => (x.title || '').includes(payload.tabTitle))
    if (t) return t
    throw new Error(`没找到标题含「${payload.tabTitle}」的 ChatGPT 页签`)
  }
  if (tabs.length) {
    // 优先用户自己的页签（工作页签留给生图任务）
    const own = tabs.filter((x) => !workerTabs.has(x.id))
    const base = own.length ? own : tabs
    const active = base.filter((x) => x.active)
    const pool = active.length ? active : base
    return pool.sort((a, b) => (b.lastAccessed || 0) - (a.lastAccessed || 0))[0]
  }
  return loadTab(await createChatTab())
}

// 新开一个 ChatGPT 页签（不等加载）：有普通窗口就在里面开后台页签（不抢焦点），没有就新建窗口
async function createChatTab(url = NEW_CHAT_URL) {
  const wins = await chrome.windows.getAll({ windowTypes: ['normal'] })
  let tabId
  if (wins.length) {
    const win = wins.find((w) => w.focused) || wins[0]
    tabId = (await chrome.tabs.create({ windowId: win.id, url, active: false })).id
  } else {
    const w = await chrome.windows.create({ url, focused: false, state: 'normal' })
    tabId = w.tabs[0].id
  }
  await chrome.tabs.update(tabId, { autoDiscardable: false }).catch(() => {})
  return tabId
}
async function loadTab(tabId) {
  await waitTabComplete(tabId, 90000)
  await sleep(2000)
  return chrome.tabs.get(tabId)
}
async function navigateTab(tabId, url) {
  await chrome.tabs.update(tabId, { url })
  await sleep(1000)
  await waitTabComplete(tabId)
  await sleep(1500)
  return chrome.tabs.get(tabId)
}

// ---------------- 多对话共用一个页签 ----------------
// 用用户已经打开的 ChatGPT 页签（没有才新开一个）。一个页签里可以有多个对话同时在 ChatGPT 服务器上生成：
//   - 切对话 / 发消息 / 取图要「占用」页签（同一时间只有一个任务在操作页面），发消息的任务优先；
//   - 发完就把页签让出来，ChatGPT 在服务器上继续生成；
//   - 等图的任务轮流切回自己的对话看进度（有别人排队时每人最多看 12 秒，没人排队就一直看着）。
// 切对话在页面内完成：新对话点侧栏「新聊天」，已有对话点侧栏里 /c/<id> 的链接；找不到时才按链接整页打开。
const PRIO_SEND = 2 // 发消息、改图前的界面操作
const PRIO_WATCH = 1 // 看进度、取图
const WATCH_SLICE_MS = 12000
const tabUse = new Map() // tabId -> { owner, waiters: [{ job, prio, since, wake }] }
const tabOwner = (tabId) => (tabUse.get(tabId) || {}).owner || null
function othersWaiting(tabId, job) {
  return ((tabUse.get(tabId) || {}).waiters || []).some((w) => w.job !== job)
}
async function useTab(tabId, job, prio, onWait) {
  let u = tabUse.get(tabId)
  if (!u) {
    u = { owner: null, waiters: [] }
    tabUse.set(tabId, u)
  }
  const me = { job, prio, since: Date.now(), wake: null }
  u.waiters.push(me)
  try {
    for (;;) {
      checkCancel(job)
      // 轮到自己：页签空着，且排队的人里自己优先级最高（同级先来先得）
      const best = u.waiters.slice().sort((a, b) => b.prio - a.prio || a.since - b.since)[0]
      if (!u.owner && best === me) {
        u.owner = job
        return
      }
      if (onWait) onWait(u.owner)
      await new Promise((r) => {
        me.wake = r
        setTimeout(r, 5000)
      })
    }
  } finally {
    u.waiters = u.waiters.filter((w) => w !== me)
  }
}
function releaseTab(tabId, job) {
  const u = tabUse.get(tabId)
  if (!u || u.owner !== job) return
  u.owner = null
  if (workerTabs.has(tabId)) {
    workerTabs.set(tabId, Date.now())
    saveWorkers()
  }
  u.waiters.forEach((w) => w.wake && w.wake())
}

// 插件自己新开的页签（只有在一个 ChatGPT 页签都没有时才开）。空闲超过设置的分钟数自动关闭。
// 存在 storage.session 里：service worker 重启后还认得，浏览器关闭就清空。
const workerTabs = new Map()
const workersReady = chrome.storage.session
  .get('workerTabs')
  .then((r) => {
    const v = r.workerTabs || {}
    if (Array.isArray(v)) v.forEach((id) => workerTabs.set(id, Date.now()))
    else Object.entries(v).forEach(([id, t]) => workerTabs.set(Number(id), t))
  })
  .catch(() => {})
function saveWorkers() {
  chrome.storage.session.set({ workerTabs: Object.fromEntries(workerTabs) }).catch(() => {})
}
chrome.tabs.onRemoved.addListener((id) => {
  if (workerTabs.delete(id)) saveWorkers()
  tabUse.delete(id)
})
async function closeIdleWorkers() {
  await workersReady
  const min = await getWorkerIdleMin()
  if (!min) return
  const now = Date.now()
  for (const [id, t] of workerTabs) {
    if (tabOwner(id) || jobsOnTab(id) || now - t < min * 60000) continue
    const tab = await chrome.tabs.get(id).catch(() => null)
    if (!tab) {
      workerTabs.delete(id)
      continue
    }
    if (tab.active) continue // 用户正看着它，不关
    await chrome.tabs.remove(id).catch(() => {})
    workerTabs.delete(id)
  }
  saveWorkers()
}
// 还有任务（包括在服务器上生成、等着回来取图的）挂在这个页签上
const jobTabs = new Map() // jobId -> tabId
function jobsOnTab(tabId) {
  for (const t of jobTabs.values()) if (t === tabId) return true
  return false
}

// 对话链接 → 标识（/c/<id>）；不是对话页（首页、新对话）返回 null
function convKey(url) {
  try {
    const p = new URL(url).pathname.replace(/\/+$/, '')
    const i = p.lastIndexOf('/c/')
    return i >= 0 && /^\/c\/[\w-]+$/.test(p.slice(i)) ? p.slice(i) : null
  } catch {
    return null
  }
}
const convIdOfUrl = (url) => (convKey(url) || '').replace(/^\/c\//, '') || null

// 这个页签上的任务是哪些 Agent 发起的（面板外的接入方；面板自己的任务没有名字）
function clientsOnTab(tabId) {
  const names = new Set()
  for (const [j, t] of jobTabs) if (t === tabId && jobs.get(j) && jobs.get(j).client) names.add(jobs.get(j).client)
  return [...names]
}

// 扩展自己开的工作页签收进一个标签组「GPT 生图」，标题带上正在用它的 Agent（用户 2026-12-06：几个 Agent 同时出图时一眼看出是谁的）。
// 用户自己的 ChatGPT 页签不动；没有 tabGroups（旧浏览器）就不分组
let groupTimer = null
function updateWorkerGroup() {
  clearTimeout(groupTimer)
  groupTimer = setTimeout(() => void regroup().catch(() => {}), 300)
}
async function regroup() {
  if (!chrome.tabGroups || !chrome.tabs.group) return
  await workersReady
  const ids = []
  for (const id of workerTabs.keys()) if (await chrome.tabs.get(id).catch(() => null)) ids.push(id)
  if (!ids.length) return
  const names = new Set()
  for (const id of ids) for (const n of clientsOnTab(id)) names.add(n)
  const groupId = await chrome.tabs.group({ tabIds: ids })
  const title = 'GPT 生图' + (names.size ? ' · ' + [...names].join('、') : '')
  await chrome.tabGroups.update(groupId, { title, color: 'green', collapsed: false })
}

// 选页签串行做：几张图同时开工（UI 设计一次出几张）时，前一个还在新开 / 加载页签、没登记到 jobTabs，
// 后面的查不到页签就各开一个，结果一次开出好几个 ChatGPT 页签（用户 2026-12-03 反馈）。
// 排队选、选完马上把任务登记到页签上，后面的任务就会挤进同一个页签。
let pickChain = Promise.resolve()
function pickGenTab(payload, jobId) {
  const run = pickChain.then(async () => {
    const tab = await pickGenTabNow(payload)
    jobTabs.set(jobId, tab.id)
    return tab
  })
  pickChain = run.catch(() => {})
  return run
}
// 生图用哪个页签：指定的；已经显示着目标对话的；否则用户最近用的 ChatGPT 页签；一个都没有才新开
async function pickGenTabNow(payload) {
  await workersReady
  const tabs = await chatTabs()
  if (payload.tabId) {
    const t = tabs.find((x) => x.id === payload.tabId)
    if (t) return t
    throw new Error(`没有 id 为 ${payload.tabId} 的 ChatGPT 页签`)
  }
  const cid = convIdOfUrl(payload.conversationUrl)
  if (cid) {
    const t = tabs.find((x) => convIdOfUrl(x.url) === cid)
    if (t) return t
  }
  // 已经有任务在用的页签优先（所有任务挤在同一个页签里，不把用户的多个页签都卷进来）
  const used = tabs.find((x) => jobsOnTab(x.id))
  if (used) return used
  if (tabs.length) return pickTab({})
  const id = await createChatTab()
  workerTabs.set(id, Date.now())
  saveWorkers()
  return loadTab(id)
}

// 等页面稳定：输入框出来
async function waitComposer(tabId, ms = 20000) {
  let p = null
  for (const t0 = Date.now(); Date.now() - t0 < ms; ) {
    p = await tabMsg(tabId, { cmd: 'probe' }, 8000).catch(() => null)
    if (p && p.composer) return p
    await sleep(400)
  }
  return p
}
// 页面内开新对话（点「新聊天」），不行再整页打开首页
async function showNewChat(tabId) {
  await ensureContent(tabId)
  const r = await tabMsg(tabId, { cmd: 'newChat' }).catch((e) => ({ ok: false, error: e.message }))
  if (r.ok) {
    for (let i = 0; i < 25; i++) {
      await sleep(300)
      const p = await tabMsg(tabId, { cmd: 'probe' }, 8000).catch(() => null)
      if (p && !convKey(p.url) && p.composer) return '点「新聊天」'
    }
  }
  await navigateTab(tabId, NEW_CHAT_URL)
  await ensureContent(tabId)
  return '整页打开首页'
}
// 页面内切到某个对话（点侧栏链接），不行再整页打开该对话
async function showConversation(tabId, cid) {
  const t = await chrome.tabs.get(tabId)
  if (convIdOfUrl(t.url) === cid) return '已在该对话'
  await ensureContent(tabId)
  const r = await tabMsg(tabId, { cmd: 'openConversation', id: cid }).catch((e) => ({ ok: false, error: e.message }))
  if (r.ok) {
    for (let i = 0; i < 30; i++) {
      await sleep(300)
      const now = await chrome.tabs.get(tabId)
      if (convIdOfUrl(now.url) === cid) {
        await sleep(1200)
        return '点侧栏链接'
      }
    }
  }
  await navigateTab(tabId, new URL('/c/' + cid, NEW_CHAT_URL).href)
  await ensureContent(tabId)
  return '整页打开对话'
}

// ---------------- 操作：状态 ----------------
async function opStatus() {
  const tabs = await chatTabs()
  const out = []
  for (const t of tabs) {
    let probe = null
    if (!t.discarded) {
      try {
        await ensureContent(t.id)
        probe = await tabMsg(t.id, { cmd: 'probe' }, 5000)
      } catch (e) {
        probe = { ok: false, error: e.message }
      }
    }
    out.push({
      id: t.id,
      title: t.title,
      url: t.url,
      active: t.active,
      discarded: !!t.discarded,
      worker: workerTabs.has(t.id),
      job: tabOwner(t.id),
      jobs: [...jobTabs].filter(([, x]) => x === t.id).map(([j]) => j),
      clients: clientsOnTab(t.id),
      probe,
    })
  }
  return { version: VERSION, busy: jobs.size, maxParallel: await getMaxParallel(), tabs: out }
}

// ---------------- 操作：生图 ----------------
async function enableImageTool(tabId) {
  const st = await tabMsg(tabId, { cmd: 'imageToolActive' })
  if (st.active) return { ok: true, already: true }
  for (const mode of ['pointer', 'click']) {
    const p = await tabMsg(tabId, { cmd: 'pressToolButton', mode })
    if (!p.ok) return p
    let open = false
    for (let i = 0; i < 6 && !open; i++) {
      await sleep(250)
      open = (await tabMsg(tabId, { cmd: 'menuOpen' })).open
    }
    if (!open) continue
    const pick = await tabMsg(tabId, { cmd: 'pickImageTool' })
    if (!pick.ok) {
      await tabMsg(tabId, { cmd: 'closeMenu' })
      return pick
    }
    await sleep(500)
    return { ok: true, label: pick.label }
  }
  return { ok: false, error: '工具菜单没有打开' }
}

// 发出提示词后的任务上下文：存进 storage.session，service worker 重启后据此续接
const activeKey = (id) => 'job:' + id
function saveActive(ctx) {
  return chrome.storage.session.set({ [activeKey(ctx.id)]: ctx }).catch(() => {})
}
function dropActive(id) {
  return chrome.storage.session.remove(activeKey(id)).catch(() => {})
}

// 用来在对话里认出「我们发的那条消息」的一段文字：提示词里最有辨识度的一行（画面内容 / 修改要求），截短
function anchorOf(prompt) {
  const lines = String(prompt || '')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
  const content = lines.find((l) => l.startsWith('画面内容：'))
  if (content) return content.slice(0, 40)
  // 改图：固定前缀每次都一样，取冒号后面的修改要求（为空时只能用前缀，配合「取最后一处」）
  const edit = lines.find((l) => /^请直接修改当前这张图[^：]*：/.test(l))
  if (edit) {
    const rest = edit.replace(/^请直接修改当前这张图[^：]*：/, '').trim()
    return (rest.length >= 4 ? rest : edit).slice(0, 40)
  }
  return (lines.slice().sort((x, y) => y.length - x.length)[0] || '').slice(0, 40)
}

async function opGenerate(payload, progress, jobId) {
  const tab = await pickGenTab(payload, jobId)
  const tabId = tab.id
  await chrome.tabs.update(tabId, { autoDiscardable: false }).catch(() => {})
  try {
    const onWait = () =>
      progress('等待页签：其他任务正在操作页面（切对话 / 发消息 / 取图）', { phase: 'queued', tabId })
    await useTab(tabId, jobId, PRIO_SEND, onWait)
    let ctx
    try {
      ctx = await sendInTab(tabId, payload, progress, jobId)
    } catch (e) {
      if (e && e.cancelled) await tabMsg(tabId, { cmd: 'stop' }, 5000).catch(() => {})
      throw e
    } finally {
      releaseTab(tabId, jobId)
    }
    await saveActive(ctx)
    return await waitAndFetch(ctx, progress)
  } finally {
    jobTabs.delete(jobId)
    dropActive(jobId)
  }
}

// 上传参考图并核对：附件必须真的出现在当前输入框里、并且处理完，才往下写提示词发送。
// 依次试三种送法（上传入口 → 粘贴 → 拖放），一种没反应再换下一种；全不行就清掉残留并报错，绝不无图发送
async function attachReferences(tabId, jobId, refs, progress) {
  const state = async () => {
    const s = await tabMsg(tabId, { cmd: 'attachState' }, 10000).catch((e) => ({ ok: false, error: e.message }))
    if (!s.ok) throw new Error('读不到输入框的附件状态：' + s.error)
    return s
  }
  const before = await state()
  if (before.names.length)
    progress(`输入框里原本就有 ${before.names.length} 个附件（${before.names.join('、')}），会一起发出`)
  const want = before.names.length + refs.length
  const added = (s) => s.names.filter((n) => !before.names.includes(n))
  const tried = []
  let s = before
  for (const method of ['input', 'paste', 'drop']) {
    checkCancel(jobId)
    progress(`上传 ${refs.length} 张参考图（${method}）`)
    const r = await tabMsg(tabId, { cmd: 'attach', files: refs, method }, 30000).catch((e) => ({
      ok: false,
      error: e.message,
    }))
    tried.push(`${method}: ${r.ok ? r.via : r.error}`)
    if (!r.ok) continue
    // 附件预览一般 1 秒内出现；10 秒没有任何新附件就换下一种送法
    for (const tw = Date.now(); Date.now() - tw < 10000; ) {
      await sleep(500)
      checkCancel(jobId)
      s = await state()
      if (s.names.length > before.names.length) break
    }
    if (s.names.length > before.names.length) break
  }
  if (s.names.length <= before.names.length) {
    throw new Error(
      `参考图没有出现在 ChatGPT 输入框里（试过 ${tried.join('；')}）。可能页面改版了上传入口，用 page '{"cmd":"dom","selector":"form"}' 看输入框结构，改 content.js 的 UI 名称表`,
    )
  }
  // 等全部出现、上传处理完（大图要传一会儿）。要连续两次（间隔 1 秒）都是「全到齐、没有处理中」才算完，
  // 免得撞上一张传完、下一张还没开始处理的空档
  const done = (x) => x.names.length >= want && !x.busy.length
  let stable = 0
  for (const tw = Date.now(); Date.now() - tw < 120000; ) {
    checkCancel(jobId)
    stable = done(s) ? stable + 1 : 0
    if (stable >= 2) break
    if (!done(s))
      progress(
        `参考图上传中：${s.names.length - before.names.length}/${refs.length}${s.busy.length ? `，处理中 ${s.busy.length} 个` : ''}`,
      )
    await sleep(1000)
    s = await state()
  }
  const mine = added(s)
  if (stable < 2) {
    await tabMsg(tabId, { cmd: 'removeAttachments', names: mine }).catch(() => {})
    throw new Error(
      `参考图只上传成功 ${mine.length}/${refs.length} 张${s.busy.length ? `，${s.busy.length} 张一直在处理中` : ''}，已移除，没有发送`,
    )
  }
  progress(`参考图已上传：${mine.join('、')}`)
  return { files: mine, via: tried[tried.length - 1] }
}

// 占用页签期间：切到目标对话 / 新对话，（改图时）打开编辑器，上传参考图，写提示词并发送，确认已经开始生成
async function sendInTab(tabId, payload, progress, jobId) {
  const t0 = Date.now()
  const timeoutMs = payload.timeoutMs || 300000
  let tab = await chrome.tabs.get(tabId)
  if (tab.discarded) {
    await chrome.tabs.reload(tabId)
    await waitTabComplete(tabId)
    await sleep(2000)
  }
  await ensureContent(tabId)

  const targetCid = convIdOfUrl(payload.conversationUrl)
  if (targetCid)
    progress(`切到对话 ${targetCid.slice(0, 8)}（${await showConversation(tabId, targetCid)}）`, {
      phase: 'prepare',
      tabId,
    })
  else if (payload.newChat) progress(`开新对话（${await showNewChat(tabId)}）`, { phase: 'prepare', tabId })
  else progress(`使用页签「${tab.title}」`, { phase: 'prepare', tabId })
  if (payload.activate) {
    await chrome.tabs.update(tabId, { active: true })
    await chrome.windows.update(tab.windowId, { focused: true }).catch(() => {})
  }

  let probe = null
  for (let i = 0; i < 60; i++) {
    checkCancel(jobId)
    probe = await tabMsg(tabId, { cmd: 'probe' })
    if (probe.composer && !probe.loginRequired) break
    if (probe.loginRequired && i >= 10) break // 加载中可能短暂显示登录按钮，持续 5 秒才算未登录
    await sleep(500)
  }
  if (probe && probe.loginRequired) throw new Error('ChatGPT 页签没有登录：请在浏览器里登录 chatgpt.com 后再试')
  if (!probe || !probe.composer) throw new Error('找不到 ChatGPT 输入框（可能没登录、页面还在加载或页面结构变了）')
  if (probe.generating) throw new Error('这个对话里 ChatGPT 还在回复上一条消息，等它结束再试')

  const snap = await tabMsg(tabId, { cmd: 'snapshot' })

  let imageTool = { ok: false, skipped: true }
  if (payload.useImageTool === true) {
    imageTool = await enableImageTool(tabId).catch((e) => ({ ok: false, error: e.message }))
    progress(imageTool.ok ? '已切到「创建图片」模式' : `没切到「创建图片」模式（${imageTool.error}），靠提示词触发生图`)
  }

  // 编辑已有图片：打开编辑器 →（可选）区域评论 / 移除背景 → 再发修改要求
  let editInfo = null
  let skipPrompt = false
  const bg = { startHidden: !!probe.hidden, hiddenPolls: 0, polls: 0, foregroundUsed: false, switches: 0 }
  if (payload.edit) {
    checkCancel(jobId)
    editInfo = await prepareEdit(tabId, payload.edit, progress, payload.foreground || 'auto')
    bg.foregroundUsed = !!editInfo.foregroundUsed
    skipPrompt = editInfo.skipPrompt
  }

  const refs = payload.references || []
  let attachInfo = null
  if (refs.length) {
    checkCancel(jobId)
    attachInfo = await attachReferences(tabId, jobId, refs, progress)
  }

  if (!skipPrompt) {
    const set = await tabMsg(tabId, { cmd: 'setPrompt', text: payload.prompt })
    if (!set.ok) throw new Error('写入提示词失败：' + (set.error || set.via))
    // 等发送按钮可用。有附件时还要在点发送前的这一刻再核对一次：我们的附件都还在、全部上传完
    const waitSendMs = refs.length ? 120000 : 15000
    const mine = (attachInfo && attachInfo.files) || []
    let sendState = null
    let attachOk = !refs.length
    let lastAtt = null
    for (const tw = Date.now(); Date.now() - tw < waitSendMs; ) {
      checkCancel(jobId)
      sendState = await tabMsg(tabId, { cmd: 'sendState' })
      if (refs.length) {
        lastAtt = await tabMsg(tabId, { cmd: 'attachState' }).catch(() => null)
        attachOk = !!(lastAtt && lastAtt.ok && !lastAtt.busy.length && mine.every((n) => lastAtt.names.includes(n)))
      }
      if (sendState.enabled && attachOk) break
      await sleep(500)
    }
    checkCancel(jobId)
    if (refs.length && !(sendState && sendState.enabled && attachOk)) {
      // 带图的消息绝不在没确认上传完时发出（也不退回按回车）
      await tabMsg(tabId, { cmd: 'removeAttachments', names: mine }).catch(() => {})
      const why = !attachOk
        ? lastAtt && lastAtt.busy && lastAtt.busy.length
          ? `附件一直在处理中（${lastAtt.busy.join('、')}）`
          : '附件在发送前不见了'
        : '发送按钮一直不可用'
      throw new Error(`参考图没有确认上传完成：${why}，已移除附件，没有发送`)
    }
    progress('发送提示词', { phase: 'send' })
    const clicked =
      sendState && sendState.enabled
        ? await tabMsg(tabId, { cmd: 'clickSend' })
        : await tabMsg(tabId, { cmd: 'pressEnter' })
    if (!clicked.ok) throw new Error('发送失败：' + clicked.error)
  }
  const anchor = skipPrompt ? '' : anchorOf(payload.prompt)

  // 确认已经开始：新对话要等地址变成 /c/<id>（拿到对话 id 才能之后切回来），并看到生成迹象；最多等 30 秒
  let conversationId = targetCid || convIdOfUrl((await chrome.tabs.get(tabId)).url)
  for (const tw = Date.now(); Date.now() - tw < 30000; ) {
    await sleep(1000)
    const st = await tabMsg(
      tabId,
      { cmd: 'poll', anchor, known: snap.knownKeys, knownFiles: snap.knownFiles },
      10000,
    ).catch(() => null)
    conversationId = convIdOfUrl((await chrome.tabs.get(tabId)).url) || conversationId
    if (
      st &&
      conversationId &&
      (st.generating ||
        st.pending ||
        st.progress ||
        st.images.length ||
        (anchor && st.anchorFound && st.replyAfterAnchor))
    )
      break
  }
  if (!conversationId) progress('没拿到对话 id，只能留在当前页面等图（期间不能切去别的对话）')

  return {
    id: jobId,
    tabId,
    conversationId,
    anchor,
    knownKeys: snap.knownKeys,
    knownFiles: snap.knownFiles || [],
    snapUserTurns: snap.userTurns,
    snapText: snap.lastAssistantText,
    expectCount: payload.expectCount || 1,
    // 要了 Blender 模型：图出完后再等回复里的 .blend 文件
    expectFiles: !!payload.expectFiles,
    t0,
    tSubmit: Date.now(),
    deadline: t0 + timeoutMs,
    timeoutMs,
    bg,
    imageTool,
    editInfo,
    attachInfo,
  }
}

// 等图定稿并取回：和其他任务轮流用页签，轮到时切回自己的对话看进度；定稿后占着页签取图。
// service worker 重启后也从这里续接
async function waitAndFetch(ctx, progress) {
  const { tabId, bg } = ctx
  jobTabs.set(ctx.id, tabId)
  const s = {
    sawGenerating: false,
    idleSince: null,
    lastSig: '',
    stableCount: 0,
    lastProgress: 0,
    lastPct: '',
    st: null,
  }
  let timedOut = false
  let finalImages = null
  const onWait = () => {
    const sec = Math.round((Date.now() - ctx.tSubmit) / 1000)
    const seen = s.seenPct != null ? `，上次看到${s.seenStage ? ' ' + s.seenStage : ''} ${s.seenPct}%` : ''
    progress(`后台生成中${seen}（页签在看别的对话，轮到时切回来，${sec}s）`, { phase: 'generate', tabId })
  }
  while (!finalImages) {
    checkCancel(ctx.id)
    await useTab(tabId, ctx.id, PRIO_WATCH, onWait)
    try {
      if (ctx.conversationId) {
        const how = await showConversation(tabId, ctx.conversationId)
        if (how !== '已在该对话') {
          bg.switches++
          s.lastSig = ''
          s.stableCount = 0
          await waitComposer(tabId, 10000)
        }
      }
      const held = Date.now()
      for (;;) {
        checkCancel(ctx.id)
        if (Date.now() > ctx.deadline) {
          // 已经出了图（只是没等到「定稿」信号或数量不够）就交付已有的图，不整个算失败
          if (s.st && ((s.st.images && s.st.images.length) || (s.st.files && s.st.files.length))) {
            progress(
              `等待超时，交付已出现的 ${s.st.images.length} 张图${s.st.files && s.st.files.length ? ` 和 ${s.st.files.length} 个文件` : ''}`,
            )
            finalImages = s.st.images
            timedOut = true
            break
          }
          throw new Error(
            `等待出图超时（${Math.round(ctx.timeoutMs / 1000)}s）` +
              (s.st && s.st.lastAssistantText ? `。ChatGPT 最后的回复：${s.st.lastAssistantText.slice(0, 300)}` : ''),
          )
        }
        await sleep(1500)
        const st = await tabMsg(
          tabId,
          { cmd: 'poll', anchor: ctx.anchor, known: ctx.knownKeys, knownFiles: ctx.knownFiles },
          10000,
        ).catch(() => null)
        if (!st) {
          await ensureContent(tabId).catch(() => {})
          continue
        }
        // 页面被用户切到了别的对话：下一轮重新切回来
        if (ctx.conversationId && convIdOfUrl(st.url) !== ctx.conversationId) break
        s.st = st
        finalImages = judge(ctx, s, st, progress)
        if (finalImages) break
        // 有别的任务在等页签，看够一段时间就让出来
        if (ctx.conversationId && othersWaiting(tabId, ctx.id) && Date.now() - held > WATCH_SLICE_MS) break
      }
      if (finalImages) return await fetchImages(ctx, finalImages, s.st, timedOut, progress)
    } finally {
      releaseTab(tabId, ctx.id)
    }
  }
}

// 看一次页面状态：返回定稿的图（还没好返回 null）；该报错的直接抛
function judge(ctx, s, st, progress) {
  const { bg, tabId } = ctx
  const replyIsNew =
    ctx.anchor && st.anchorFound ? st.replyAfterAnchor : !!st.lastAssistantText && st.lastAssistantText !== ctx.snapText
  // 额度 / 频率受限：没出新图、也不在生成，回复或提示条说受限了 → 立刻报错，不再干等
  if (!st.images.length && !st.generating && ((st.quotaInReply && replyIsNew) || st.quotaInNotice)) {
    const e = new Error(
      'ChatGPT 生图额度或频率受限：' + (st.quotaInNotice ? st.notice : st.lastAssistantText).slice(0, 500),
    )
    e.quota = true
    throw e
  }
  if (
    !s.sawGenerating &&
    !st.generating &&
    !st.images.length &&
    !st.progress &&
    !st.pending &&
    !replyIsNew &&
    (ctx.anchor ? !st.anchorFound : st.userTurns <= ctx.snapUserTurns) &&
    Date.now() - ctx.tSubmit > 45000
  ) {
    throw new Error('提示词没有发出去（对话里找不到刚发的消息）')
  }
  if (st.generating || st.progress) {
    s.sawGenerating = true
    s.idleSince = null
  }

  let done = null
  const files = st.files || []
  if (st.images.length) {
    // 稳定性按图的 alt + 原图尺寸判断（切换对话后页面会给图换新的 blob 地址，不能用地址）
    const sig = st.images.map((i) => `${i.alt}|${i.nw}x${i.nh}`).join(',')
    s.stableCount = sig === s.lastSig ? s.stableCount + 1 : 0
    s.lastSig = sig
    const sharp = st.images.every((i) => !i.blurred)
    // 正常：不在生成、没有进度、图清晰、稳定、数量够；兜底：没有进度条且很久没变化（ChatGPT 可能少出几张）
    if (
      !st.generating &&
      ((!st.pending && sharp && s.stableCount >= 2 && st.images.length >= ctx.expectCount) ||
        (!st.progress && s.stableCount >= 15))
    )
      done = st.images
    // 要了模型但文件还没出现：回复可能还在写（ChatGPT 先出图、再在沙箱里建模），再等一会儿；
    // 回复停下 40 秒还没有文件就先交付图，结果里说明没取到模型
    if (done && ctx.expectFiles && !files.length) {
      if (!s.noFileSince) s.noFileSince = Date.now()
      if (Date.now() - s.noFileSince < 40000) done = null
    }
  } else if (files.length && !st.generating) {
    // 只有文件没有新图（例如「把刚才那张做成 Blender 模型」）：文件列表稳定两轮就交付
    const sig = files.map((f) => f.key).join(',')
    s.stableCount = sig === s.lastSig ? s.stableCount + 1 : 0
    s.lastSig = sig
    if (s.stableCount >= 2) done = []
  } else if (!st.generating) {
    if (!s.idleSince) s.idleSince = Date.now()
    const grace = st.pending || !replyIsNew ? 180000 : s.sawGenerating ? 30000 : 60000
    if (Date.now() - s.idleSince > grace) {
      throw new Error('ChatGPT 没有生成图片。它的回复：' + (st.lastAssistantText || '（空）').slice(0, 800))
    }
  }
  bg.polls++
  if (st.hidden) bg.hiddenPolls++
  if (st.progress) {
    s.seenPct = st.progress.percent
    s.seenStage = st.progress.stage || ''
  }
  const pctText = st.progress ? `${st.progress.stage ? st.progress.stage + ' ' : ''}${st.progress.percent}%` : ''
  // 进度或出图数一有变化就立刻汇报；没变化时每 5 秒报一次心跳，外部据此知道任务还活着
  const sig2 = `${pctText}|${st.images.length}|${files.length}`
  if (!done && (sig2 !== s.lastPct || Date.now() - s.lastProgress > 5000)) {
    s.lastProgress = Date.now()
    s.lastPct = sig2
    const sec = Math.round((Date.now() - ctx.tSubmit) / 1000)
    progress(
      pctText
        ? `生图中：${pctText}（${sec}s）`
        : st.images.length
          ? ctx.expectFiles && !files.length && !st.generating
            ? `已出 ${st.images.length} 张图，等回复里的 Blender 模型（${sec}s）`
            : `已出现 ${st.images.length} 张图，等待定稿（${sec}s）`
          : files.length
            ? `回复里有 ${files.length} 个文件，等它写完（${sec}s）`
            : `等待 ChatGPT 生图（${sec}s）`,
      {
        phase: 'generate',
        percent: st.progress ? st.progress.percent : null,
        stage: st.progress ? st.progress.stage : '',
        images: st.images.length,
        tabId,
      },
    )
  }
  return done
}

// 回复里的文件附件（.blend 等）：在页面里取（要用页面的登录状态），取不到的记原因，不让整个任务失败
async function fetchFiles(tabId, list, conversationId, progress) {
  const files = []
  const fileErrors = []
  if (list.length) progress(`取回 ${list.length} 个文件（${list.map((f) => f.name).join('、')}）`, { phase: 'fetch' })
  for (const f of list) {
    let r = f.button
      ? await downloadByClick(tabId, f.name).catch((e) => ({ ok: false, error: e.message }))
      : await tabMsg(tabId, { cmd: 'fetchFile', file: f, conversationId }, 180000).catch((e) => ({
          ok: false,
          error: e.message,
        }))
    if (r && !r.ok && r.downloadUrl) {
      const b = await bgFetch(r.downloadUrl).catch((e) => ({ ok: false, error: e.message }))
      r = b.ok
        ? { ok: true, name: f.name, mime: 'application/octet-stream', base64: b.base64 }
        : { ...r, error: `${r.error}；后台 ${b.error}` }
    }
    if (r && r.ok)
      files.push(
        r.diskPath
          ? { name: f.name, diskPath: r.diskPath }
          : { name: r.name || f.name, mime: r.mime, base64: r.base64 },
      )
    else
      fileErrors.push(
        `${f.name}：${(r && r.error) || '没有回应'}${f.html ? `（页面元素：${f.html.slice(0, 300)}）` : ''}`,
      )
  }
  return { files, fileErrors }
}

// 点页面上的「下载 <文件名>」按钮，接住浏览器开始的这次下载：
// 先按下载地址自己取（https 由后台取，blob: 交回页面取），取到就取消下载、从下载列表里删掉，不在下载目录留文件；
// 取不到就等它下载完，把磁盘路径交给插件（插件和浏览器在同一台机器上）去读
function downloadByClick(tabId, name) {
  return new Promise((resolve, reject) => {
    let item = null
    let fetching = null
    let settled = false
    const done = (v, err) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      chrome.downloads.onCreated.removeListener(onCreated)
      chrome.downloads.onChanged.removeListener(onChanged)
      err ? reject(err) : resolve(v)
    }
    const timer = setTimeout(() => done(null, new Error('点了下载按钮，但 60 秒内浏览器没有开始下载')), 60000)
    const tryFetch = async (url) => {
      if (/^https?:/i.test(url)) {
        const b = await bgFetch(url).catch((e) => ({ ok: false, error: e.message }))
        if (b.ok) return { ok: true, mime: 'application/octet-stream', base64: b.base64 }
      }
      return tabMsg(tabId, { cmd: 'fetchUrl', url }, 120000).catch((e) => ({ ok: false, error: e.message }))
    }
    const onCreated = async (it) => {
      if (item || settled) return
      const fname = (it.filename || '').split(/[\\/]/).pop()
      // 只认这次的：文件名对得上，或者文件名还没定下来但扩展名对得上
      const ext = name.split('.').pop().toLowerCase()
      if (fname && !fname.includes(name) && !fname.toLowerCase().endsWith('.' + ext)) return
      item = it
      fetching = tryFetch(it.finalUrl || it.url)
      const r = await fetching
      if (r && r.ok) {
        await chrome.downloads.cancel(it.id).catch(() => {})
        await chrome.downloads.removeFile(it.id).catch(() => {})
        await chrome.downloads.erase({ id: it.id }).catch(() => {})
        done({ ok: true, name, mime: r.mime, base64: r.base64 })
      }
      // 取不到：等下载完成（onChanged）
    }
    const onChanged = async (d) => {
      if (!item || d.id !== item.id || !d.state) return
      if (d.state.current === 'complete') {
        // 小文件常常在自己取完之前就下载完了：先等自己取的结果，取到了由 onCreated 那边交付（并删掉下载的文件）
        if (fetching && (await fetching.catch(() => null))?.ok) return
        const [it] = await chrome.downloads.search({ id: item.id })
        if (it && it.filename) done({ ok: true, name, diskPath: it.filename })
        else done(null, new Error('下载完成了，但拿不到文件位置'))
      } else if (d.state.current === 'interrupted')
        done(null, new Error('浏览器下载中断：' + ((d.error && d.error.current) || '')))
    }
    chrome.downloads.onCreated.addListener(onCreated)
    chrome.downloads.onChanged.addListener(onChanged)
    tabMsg(tabId, { cmd: 'clickDownload', name })
      .then((r) => {
        if (!r || !r.ok) done(null, new Error((r && r.error) || '点下载按钮失败'))
      })
      .catch((e) => done(null, e))
  })
}

async function fetchImages(ctx, finalImages, st, timedOut, progress) {
  const { tabId } = ctx
  progress(`取回 ${finalImages.length} 张图片`, { phase: 'fetch', images: finalImages.length })
  const images = []
  for (const im of finalImages) {
    let r = await tabMsg(tabId, { cmd: 'fetchImage', src: im.src }, 60000).catch((e) => ({
      ok: false,
      error: e.message,
    }))
    if (!r.ok) {
      const pageErr = r.error
      r = await bgFetch(im.src).catch((e) => ({ ok: false, error: e.message }))
      if (!r.ok) throw new Error(`取图失败：页面内 ${pageErr}；后台 ${r.error}`)
    }
    images.push({
      mime: r.mime,
      base64: r.base64,
      src: im.src,
      alt: im.alt,
      width: im.nw || im.w,
      height: im.nh || im.h,
    })
  }
  const finalTab = await chrome.tabs.get(tabId)
  const cid = ctx.conversationId || convIdOfUrl(finalTab.url)
  const { files, fileErrors } = await fetchFiles(tabId, (st && st.files) || [], cid, progress)
  return {
    images,
    files,
    fileErrors,
    assistantText: st ? st.lastAssistantText : '',
    conversationUrl: cid ? new URL('/c/' + cid, NEW_CHAT_URL).href : finalTab.url,
    conversationId: cid,
    tabTitle: finalTab.title,
    tabId,
    workerTab: workerTabs.has(tabId),
    imageTool: ctx.imageTool,
    edit: ctx.editInfo,
    attachments: ctx.attachInfo,
    background: ctx.bg,
    timedOut,
    resumed: !!ctx.resumed,
    extensionVersion: VERSION,
    elapsedSec: Math.round((Date.now() - ctx.t0) / 1000),
  }
}

// service worker 被回收重启后：把发出提示词后还没完成的任务接着等完
const restoredReady = (async () => {
  await workersReady
  let all = {}
  try {
    all = await chrome.storage.session.get(null)
  } catch {
    return
  }
  for (const [k, ctx] of Object.entries(all)) {
    if (!k.startsWith('job:') || !ctx || !ctx.id) continue
    const id = ctx.id
    const tab = await chrome.tabs.get(ctx.tabId).catch(() => null)
    if (!tab) {
      dropActive(id)
      sendResult({ type: 'result', id, ok: false, error: '插件重启期间生图页签被关闭了' })
      continue
    }
    ctx.resumed = true
    jobs.set(id, { id, op: 'generate', message: '插件重启后续接任务', phase: 'generate', at: Date.now() })
    const progress = makeProgress(id, 'generate', ctx.t0, 'generate')
    ;(async () => {
      try {
        await ensureContent(ctx.tabId)
        progress('插件重启后续接任务，继续等图', { tabId: ctx.tabId })
        sendResult({ type: 'result', id, ok: true, data: await waitAndFetch(ctx, progress) })
      } catch (e) {
        sendResult({ type: 'result', id, ok: false, error: (e && e.message) || String(e), code: errorCode(e) })
      } finally {
        jobTabs.delete(id)
        dropActive(id)
        jobs.delete(id)
        cancelled.delete(id)
        updateBadge()
      }
    })()
  }
})()
connect()

// 临时把页签切成所在窗口的当前页签（不抢窗口焦点），返回「切回原页签」的函数
async function bringTabForward(tabId) {
  const t = await chrome.tabs.get(tabId)
  if (t.active) return async () => {}
  const [prev] = await chrome.tabs.query({ windowId: t.windowId, active: true })
  await chrome.tabs.update(tabId, { active: true })
  return async () => {
    if (prev) await chrome.tabs.update(prev.id, { active: true }).catch(() => {})
  }
}

// 并发任务里同时只允许一个临时切前台（否则互相把对方切走）
let fgTail = Promise.resolve()
function fgLock() {
  let release
  const mine = new Promise((r) => {
    release = r
  })
  const prev = fgTail
  fgTail = prev.then(() => mine)
  return prev.then(() => release)
}

// foreground：'auto'（默认，后台打不开编辑器时临时切到前台，做完切回）/ 'never'（只在后台做，不行就报错）
async function prepareEdit(tabId, edit, progress, foreground = 'auto') {
  const log = []
  let restore = null
  let releaseFg = null
  try {
    return await prepareEditSteps(tabId, edit, progress, log, async () => {
      if (foreground === 'never' || restore) return false
      releaseFg = await fgLock()
      restore = await bringTabForward(tabId)
      progress('页签在后台时编辑器打不开，临时切到该页签（做完界面操作就切回）')
      log.push('临时切到前台')
      await sleep(1200)
      return true
    })
  } finally {
    if (restore) {
      await restore()
      progress('已切回原来的页签，后续在后台等待出图')
    }
    if (releaseFg) releaseFg()
  }
}

async function prepareEditSteps(tabId, edit, progress, log, goForeground) {
  const ws0 = await tabMsg(tabId, { cmd: 'workspace' })
  // 指定了 imageIndex，或工作区没打开时，点对应图片的「编辑」按钮
  if (edit.imageIndex || !ws0.open) {
    const openOnce = async () => {
      const r = await tabMsg(tabId, { cmd: 'openEditor', index: edit.imageIndex || 1 })
      if (!r.ok) throw new Error(r.error)
      progress(`打开编辑器（${r.label}）`)
      for (let i = 0; i < 16; i++) {
        await sleep(500)
        if ((await tabMsg(tabId, { cmd: 'workspace' })).open) return r
      }
      return null
    }
    let r = await openOnce()
    if (!r) {
      const hidden = (await tabMsg(tabId, { cmd: 'probe' })).hidden
      if (hidden && (await goForeground())) r = await openOnce()
      if (!r) {
        throw new Error(
          hidden
            ? '页签在后台时图像编辑器打不开（浏览器暂停了后台页面的渲染）。可设 foreground 为 auto，或让 Chrome 窗口保持未最小化'
            : '点了「编辑」但图像编辑工作区没有打开',
        )
      }
    }
    log.push(`打开编辑器：${r.label}`)
    await sleep(800)
  }

  for (const [i, rg] of (edit.regions || []).entries()) {
    progress(`区域评论 ${i + 1}/${edit.regions.length}：(${rg.x}, ${rg.y}) ${rg.note.slice(0, 30)}`)
    const t = await tabMsg(tabId, { cmd: 'clickTool', tool: 'addComment' })
    if (!t.ok) throw new Error('找不到「添加评论」工具：' + t.error)
    await sleep(500)
    const p = await tabMsg(tabId, { cmd: 'pointAt', x: rg.x, y: rg.y })
    if (!p.ok) throw new Error('在图上点位置失败：' + p.error)
    let fill = null
    for (let k = 0; k < 8; k++) {
      await sleep(400)
      fill = await tabMsg(tabId, { cmd: 'fillComment', text: rg.note, submit: true })
      if (fill.ok) break
    }
    if (!fill || !fill.ok)
      throw new Error(`第 ${i + 1} 个区域评论失败：点了 ${p.target} 之后${fill ? fill.error : '没有反应'}`)
    log.push(`评论 ${i + 1}：点 ${p.target}，填入 ${fill.field}，提交 ${fill.via}`)
    await sleep(800)
  }

  let skipPrompt = false
  if (edit.removeBackground) {
    progress('移除背景')
    const r = await tabMsg(tabId, { cmd: 'clickTool', tool: 'removeBackground' })
    if (!r.ok) throw new Error('找不到「移除背景」：' + r.error)
    log.push('点击移除背景')
    // 只要移除背景、没有其他修改要求时，不再发文字
    if (!edit.hasInstruction && !(edit.regions || []).length) skipPrompt = true
  }
  return { log, skipPrompt, foregroundUsed: log.includes('临时切到前台') }
}

async function bgFetch(src) {
  const res = await fetch(src, { credentials: 'include' })
  if (!res.ok) return { ok: false, error: `HTTP ${res.status}` }
  const blob = await res.blob()
  const buf = new Uint8Array(await blob.arrayBuffer())
  let bin = ''
  for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode.apply(null, buf.subarray(i, i + 0x8000))
  return { ok: true, mime: blob.type || 'image/png', base64: btoa(bin) }
}

// ---------------- 弹窗 ----------------
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (sender.tab) return false // 只处理扩展自己的页面（弹窗）
  if (msg && msg.cmd === 'bridgeState') {
    ;(async () => {
      const tabs = await chatTabs()
      sendResponse({
        connected: isOpen(),
        port: await getPort(),
        maxParallel: await getMaxParallel(),
        workerIdleMin: await getWorkerIdleMin(),
        lastError,
        busy: jobs.size,
        version: VERSION,
        serverVersion,
        serverRole,
        jobs: [...jobs.values()],
        tabs: tabs.map((t) => ({
          id: t.id,
          title: t.title,
          url: t.url,
          active: t.active,
          worker: workerTabs.has(t.id),
          busy: jobsOnTab(t.id),
          using: tabOwner(t.id),
          clients: clientsOnTab(t.id),
        })),
      })
    })()
    return true
  }
  if (msg && msg.cmd === 'reconnect') {
    try {
      ws && ws.close()
    } catch {
      /* 忽略 */
    }
    ws = null
    retryDelay = 2000
    clearTimeout(retryTimer)
    retryTimer = null
    connect()
    sendResponse({ ok: true })
    return false
  }
  if (msg && msg.cmd === 'closeWorkers') {
    ;(async () => {
      await workersReady
      let n = 0
      for (const id of [...workerTabs.keys()]) {
        if (tabOwner(id) || jobsOnTab(id)) continue
        await chrome.tabs.remove(id).catch(() => {})
        workerTabs.delete(id)
        n++
      }
      saveWorkers()
      sendResponse({ ok: true, closed: n })
    })()
    return true
  }
  return false
})

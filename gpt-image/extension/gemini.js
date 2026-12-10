// Agent 面板 · GPT 生图 - Gemini 网页生图（gemini.google.com）。由 background.js 用 importScripts 载入，共用它的页签、进度、取消工具。
// 2026-12-10 从面板自带的浏览器扩展搬过来（用户定：生图只用一个插件），页面上的操作在 gemini-content.js。
// 和 ChatGPT 不一样的地方：
//   - 用用户自己开着的 Gemini 页签（多账号的 /u/<n> 前缀跟着它走），没有就新开一个插件的工作页签；
//   - 一个页签同一时间只显示一个对话，所以 Gemini 的任务排一队（服务端也按 gemini 一条队列送来）；
//   - 不支持参考图和改图：Gemini 网页的上传控件没接，提供方的 caps 也不报这两项。

const GEMINI_URLS = ['https://gemini.google.com/*']
const GEMINI_HOME = 'https://gemini.google.com/app'

let geminiChain = Promise.resolve()
function geminiSerial(fn) {
  const run = geminiChain.then(fn)
  geminiChain = run.catch(() => {})
  return run
}

async function geminiTab() {
  const tabs = await chrome.tabs.query({ url: GEMINI_URLS })
  if (tabs[0]) return tabs[0]
  const id = await createChatTab(GEMINI_HOME)
  workerTabs.set(id, Date.now())
  saveWorkers()
  return loadTab(id)
}

/** 发给 Gemini 页面的消息：页面回 error 就当失败抛出 */
function geminiMsg(tabId, msg, timeoutMs = 60000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Gemini 页面无响应：' + msg.type)), timeoutMs)
    chrome.tabs.sendMessage(tabId, msg).then(
      (r) => {
        clearTimeout(timer)
        if (r == null) reject(new Error('Gemini 页面没有返回：' + msg.type))
        else if (r.error) reject(new Error(r.error))
        else resolve(r)
      },
      (e) => {
        clearTimeout(timer)
        reject(e)
      },
    )
  })
}

/** 页面是在扩展装好之前打开的，或者刚整页刷新过：补注入一次 */
async function geminiEnsure(tabId) {
  try {
    const r = await geminiMsg(tabId, { type: 'gemini-ping' }, 3000)
    if (r.ok) return
  } catch {
    /* 没注入，下面补 */
  }
  await chrome.scripting.executeScript({ target: { tabId }, files: ['gemini-content.js'] })
}

/** 新对话的地址：保留多账号的 /u/<n> 前缀 */
function geminiNewChatUrl(url) {
  try {
    const u = new URL(url)
    const acc = u.pathname.match(/^\/u\/\d+/)?.[0] ?? ''
    return `${u.origin}${acc}/app`
  } catch {
    return GEMINI_HOME
  }
}

/** 切到某个对话：先让网页自己在页面里切（不刷新），切不过去再改地址重新加载 */
async function geminiOpen(tabId, url, fresh = false) {
  await geminiEnsure(tabId)
  const r = await geminiMsg(tabId, { type: 'gemini-nav', url, fresh }, 15000).catch(() => null)
  if (r && r.ok) return
  const tab = await chrome.tabs.get(tabId)
  if (fresh || tab.url !== url) await navigateTab(tabId, url)
  await geminiEnsure(tabId)
}

/** 图在 googleusercontent 上：带着登录状态下载，缩略图地址换成原图 */
async function geminiDownload(src) {
  const tries = []
  if (/googleusercontent\.com/.test(src) && /=[swh]\d+[^/]*$/.test(src)) tries.push(src.replace(/=[^=/]*$/, '=s0'))
  tries.push(src)
  let last
  for (const u of tries) {
    try {
      const r = await fetch(u, { credentials: 'include' })
      if (r.ok) return await r.blob()
      last = new Error(`下载图片失败（HTTP ${r.status}）`)
    } catch (e) {
      last = e
    }
  }
  throw last
}

/** 统一转成 PNG（服务端按 PNG 抠绿底、存盘） */
async function geminiPng(img) {
  const blob = img.data ? await (await fetch(img.data)).blob() : await geminiDownload(img.src)
  const bmp = await createImageBitmap(blob)
  const c = new OffscreenCanvas(bmp.width, bmp.height)
  c.getContext('2d').drawImage(bmp, 0, 0)
  const out = await c.convertToBlob({ type: 'image/png' })
  const bytes = new Uint8Array(await out.arrayBuffer())
  let s = ''
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000))
  return { mime: 'image/png', base64: btoa(s), width: bmp.width, height: bmp.height }
}

async function opGenerateGemini(payload, progress, jobId) {
  progress('排队等 Gemini 页签（同一个页签一次只做一件事）', { phase: 'queued' })
  return geminiSerial(async () => {
    checkCancel(jobId)
    const t0 = Date.now()
    const timeoutMs = payload.timeoutMs || 8 * 60000
    const tab = await geminiTab()
    const tabId = tab.id
    jobTabs.set(jobId, tabId)
    await chrome.tabs.update(tabId, { autoDiscardable: false }).catch(() => {})
    try {
      // 接着原来的对话出：前面已有的图和回复不算这一张的
      let base = 0
      let replyBase = 0
      if (payload.conversationUrl) {
        progress('打开原来的 Gemini 对话', { phase: 'prepare', tabId })
        await geminiOpen(tabId, payload.conversationUrl)
        const r = await geminiMsg(tabId, { type: 'gemini-prompt', prompt: payload.prompt || '' }, 90000)
        base = r.images
        replyBase = r.replies
      } else {
        progress('打开新的 Gemini 对话', { phase: 'prepare', tabId })
        const cur = await chrome.tabs.get(tabId)
        await geminiOpen(tabId, geminiNewChatUrl(cur.url || GEMINI_HOME), true)
        await geminiMsg(tabId, { type: 'gemini-submit', id: jobId, prompt: payload.prompt || '' }, 90000)
      }
      progress('描述已发出，Gemini 正在生成', { phase: 'generate', tabId })
      const expect = Math.max(1, payload.expectCount || 1)
      const images = []
      let idle = 0
      for (;;) {
        checkCancel(jobId)
        const res = await geminiMsg(tabId, { type: 'gemini-check', skip: base + images.length, replyBase }, 60000)
        for (const img of res.images) images.push(await geminiPng(img))
        if (images.length >= expect) break
        const sec = Math.round((Date.now() - t0) / 1000)
        if (!res.busy && res.images.length) {
          // 这一轮出图了但还不够几版：在同一个对话里再要一张
          replyBase = (await geminiMsg(tabId, { type: 'gemini-more' }, 90000)).replies
          idle = 0
        } else if (!res.busy && res.replied && !res.images.length) {
          // 回复结束了却没有图：连着几次都这样才算失败（刚打开时回复可能还没渲染完）
          if (++idle >= 3 && sec > 60)
            throw new Error(
              `Gemini 这一轮回复结束了，但没有出现图片（可能被拒绝，或这个账号不能生成图片）。网页的回复：${res.text || '（空）'}`,
            )
        } else idle = 0
        if (Date.now() - t0 > timeoutMs) {
          if (images.length) break
          throw new Error(
            `等了 ${Math.round(timeoutMs / 60000)} 分钟 Gemini 还没生成完，去浏览器里的 Gemini 页签看一下`,
          )
        }
        progress(
          images.length ? `已取到 ${images.length} 张，等 Gemini 继续生成（${sec} 秒）` : `等 Gemini 生成（${sec} 秒）`,
          {
            phase: 'generate',
            tabId,
            images: images.length,
          },
        )
        await sleep(2000)
      }
      const fin = await chrome.tabs.get(tabId)
      return {
        images,
        site: 'gemini',
        conversationUrl: fin.url,
        tabTitle: fin.title,
        tabId,
        workerTab: workerTabs.has(tabId),
        extensionVersion: VERSION,
        elapsedSec: Math.round((Date.now() - t0) / 1000),
      }
    } finally {
      jobTabs.delete(jobId)
    }
  })
}

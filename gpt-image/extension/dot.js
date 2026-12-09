// Agent 面板 · GPT 生图 - Dot 聊天生图（chatgpt.com/dots/…）。由 background.js 用 importScripts 载入，共用它的页签、进度、取消工具。
// 用户 2026-12-04 要求：原画、部件图这类图可以交给 Dot（例如「小美」）来出，插件设置里开关、按图的种类勾选。
// Dot 和普通对话不一样：
//   - 一个 Dot 只有一条长对话，不能开新对话，所以所有走 Dot 的任务排队，一张一张来；
//   - 小美是会聊天的助手，一次回复常拆成好几条消息，图在其中一条的附件里；回完之前底部有「正在输入」；
//   - 有专门的页签：打开设置里的 Dot 链接，不和普通生图的页签混用（来回切页面会整页刷新）。
// 页面结构的读取在 content.js 的 dotSnapshot / dotPoll。

let dotChain = Promise.resolve()
// 走 Dot 的任务排队：同一条对话里小美一次只做一件事
function dotSerial(fn) {
  const run = dotChain.then(fn)
  dotChain = run.catch(() => {})
  return run
}

const dotPath = (url) => {
  try {
    return new URL(url).pathname.replace(/\/+$/, '')
  } catch {
    return ''
  }
}

// 已经打开这个 Dot 的页签就用它，没有就新开一个（算插件自己的工作页签，空闲久了自动关）
async function dotTab(url) {
  const want = dotPath(url)
  const tabs = await chatTabs()
  const hit = tabs.find((t) => dotPath(t.url) === want)
  if (hit) return hit
  const id = await createChatTab(url)
  workerTabs.set(id, Date.now())
  saveWorkers()
  return loadTab(id)
}

async function dotWaitComposer(tabId, jobId) {
  for (const t0 = Date.now(); Date.now() - t0 < 30000; ) {
    checkCancel(jobId)
    const p = await tabMsg(tabId, { cmd: 'probe' }, 8000).catch(() => null)
    if (p && p.composer) return
    await sleep(500)
  }
  throw new Error('Dot 页面上没找到输入框：确认插件设置里的 Dot 链接能打开对话，并且已经登录 ChatGPT')
}

async function opGenerateDot(payload, progress, jobId) {
  if (!payload.dotUrl) throw new Error('没有 Dot 链接：在 设置 → 插件 → GPT 生图 里填「Dot 链接」')
  progress('排队等 Dot（同一个 Dot 一次只做一件事）', { phase: 'queued' })
  return dotSerial(async () => {
    checkCancel(jobId)
    const t0 = Date.now()
    const timeoutMs = payload.timeoutMs || 600000
    const tab = await dotTab(payload.dotUrl)
    const tabId = tab.id
    jobTabs.set(jobId, tabId)
    await chrome.tabs.update(tabId, { autoDiscardable: false }).catch(() => {})
    try {
      progress('打开 Dot 对话', { phase: 'prepare', tabId })
      await ensureContent(tabId)
      await dotWaitComposer(tabId, jobId)
      const snap = await tabMsg(tabId, { cmd: 'dotSnapshot' })
      let attachInfo
      if (payload.references && payload.references.length)
        attachInfo = await attachReferences(tabId, jobId, payload.references, progress)
      checkCancel(jobId)
      progress('写入提示词', { phase: 'send', tabId })
      const set = await tabMsg(tabId, { cmd: 'setPrompt', text: payload.prompt || '' })
      if (!set.ok) throw new Error('Dot 输入框写不进去：' + (set.error || set.via))
      await sleep(400)
      const sent = await tabMsg(tabId, { cmd: 'clickSend' })
      if (!sent.ok) await tabMsg(tabId, { cmd: 'pressEnter' })
      // 发出去了：自己的消息多了一条
      let st = null
      for (const tw = Date.now(); Date.now() - tw < 15000; ) {
        await sleep(600)
        st = await tabMsg(tabId, { cmd: 'dotPoll', selfCount: snap.selfCount }, 10000).catch(() => null)
        if (st && st.sent) break
      }
      if (!st || !st.sent) throw new Error('消息没发出去：Dot 页面上没看到刚发的那条，看看页签里是不是要先处理什么')
      const tSubmit = Date.now()
      return await dotWait(
        {
          tabId,
          jobId,
          snap,
          t0,
          tSubmit,
          timeoutMs,
          expect: payload.expectCount || 1,
          expectFiles: !!payload.expectFiles,
          attachInfo,
        },
        progress,
      )
    } finally {
      jobTabs.delete(jobId)
    }
  })
}

// 等小美回完：图数够了、并且不再「正在输入」连续几秒，才算定稿。小美回了话却一直不出图（在追问、在解释）就把回复报出来
async function dotWait(c, progress) {
  const { tabId, jobId, snap } = c
  let st = null
  let quietSince = 0
  let lastCount = -1
  let changedAt = Date.now()
  for (;;) {
    checkCancel(jobId)
    await sleep(1500)
    const now = Date.now()
    st = await tabMsg(tabId, { cmd: 'dotPoll', selfCount: snap.selfCount }, 10000).catch(() => null)
    if (!st) {
      await ensureContent(tabId).catch(() => {})
      continue
    }
    const ready = st.images.filter((i) => i.loaded)
    const files = st.files || []
    quietSince = st.working ? 0 : quietSince || now
    const quietMs = quietSince ? now - quietSince : 0
    // 用量上限：回完了（安静几秒）、没图、回复里说到了上限。小美平时聊天也可能提「上限」，所以要等它回完再判断
    if (st.quota && !ready.length && quietMs >= 5000) {
      const e = new Error('Dot 说达到了用量上限：' + st.text.slice(-300))
      e.quota = true
      throw e
    }
    if (ready.length * 100 + files.length !== lastCount) {
      lastCount = ready.length * 100 + files.length
      changedAt = now
      const got = [ready.length ? `${ready.length} 张图` : '', files.length ? `${files.length} 个文件` : '']
        .filter(Boolean)
        .join('、')
      progress(
        got
          ? `Dot 已出 ${got}${st.working ? '，还在继续' : ''}`
          : c.expectFiles
            ? 'Dot 正在处理（小美在建模）'
            : 'Dot 正在处理（小美在想 / 在画）',
        { phase: 'generate', tabId, images: ready.length },
      )
    }
    // 要了模型：回复里出现文件、安静 3 秒就交付（图可以没有）；出了图却一直没有文件，安静 45 秒后先交付图
    if (c.expectFiles) {
      if (files.length && quietMs >= 3000) return dotFetch(c, ready, st, false, progress)
      if (ready.length && !files.length && quietMs >= 45000) return dotFetch(c, ready, st, false, progress)
      if (!ready.length && !files.length && st.text && quietMs >= 90000)
        throw new Error('Dot 没给模型文件，只回了文字：' + st.text.slice(-400))
      if (now - c.tSubmit > c.timeoutMs) {
        if (ready.length || files.length) return dotFetch(c, ready, st, true, progress)
        throw new Error(
          `等 Dot 出模型超时（${Math.round(c.timeoutMs / 1000)}s）` +
            (st.text ? '。最后的回复：' + st.text.slice(-300) : ''),
        )
      }
      continue
    }
    // 图够了且安静 3 秒；或者有图、安静了 20 秒（小美觉得一张就够了）。
    // 「正在输入」认不准（页面改版、提示一直挂着）时兜底：图数够了、一分钟没再变就交付
    if (
      ready.length &&
      ((ready.length >= c.expect && (quietMs >= 3000 || now - changedAt >= 60000)) || quietMs >= 20000)
    )
      return dotFetch(c, ready, st, false, progress)
    // 回了话、安静了 90 秒还没图：多半在追问或者只回了文字
    if (!ready.length && st.text && quietMs >= 90000) throw new Error('Dot 没出图，只回了文字：' + st.text.slice(-400))
    if (now - c.tSubmit > c.timeoutMs) {
      if (ready.length) return dotFetch(c, ready, st, true, progress)
      throw new Error(
        `等 Dot 出图超时（${Math.round(c.timeoutMs / 1000)}s）` +
          (st.text ? '。最后的回复：' + st.text.slice(-300) : ''),
      )
    }
  }
}

async function dotFetch(c, list, st, timedOut, progress) {
  const { tabId } = c
  if (list.length) progress(`取回 ${list.length} 张图片`, { phase: 'fetch', tabId, images: list.length })
  const images = []
  for (const im of list) {
    const r = await tabMsg(tabId, { cmd: 'fetchImage', src: im.src }, 60000).catch((e) => ({
      ok: false,
      error: e.message,
    }))
    if (!r.ok) throw new Error('从 Dot 页面取图失败：' + r.error)
    images.push({ mime: r.mime, base64: r.base64, src: im.src, alt: im.alt, width: im.nw, height: im.nh })
  }
  const finalTab = await chrome.tabs.get(tabId)
  const { files, fileErrors } = await fetchFiles(tabId, (st && st.files) || [], null, progress)
  return {
    images,
    files,
    fileErrors,
    site: 'dot',
    assistantText: st ? st.text : '',
    conversationUrl: finalTab.url,
    tabTitle: finalTab.title,
    tabId,
    workerTab: workerTabs.has(tabId),
    attachments: c.attachInfo,
    timedOut,
    extensionVersion: VERSION,
    elapsedSec: Math.round((Date.now() - c.t0) / 1000),
  }
}

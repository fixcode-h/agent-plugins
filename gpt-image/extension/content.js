// ChatGPT Image Bridge - 内容脚本（运行在 chatgpt.com 页签里）。
// 只提供「一步到位」的操作，不在页面里做等待循环：后台页签的定时器会被浏览器节流，
// 所有轮询 / 等待都放在扩展后台（service worker）里做。
;(() => {
  // 插件重载后旧脚本会失效（chrome.runtime.id 变成 undefined），这时允许新脚本重新注入
  const prev = globalThis.__cgptImageBridge
  if (prev && prev.alive()) return
  globalThis.__cgptImageBridge = {
    alive: () => {
      try {
        return !!chrome.runtime.id
      } catch {
        return false
      }
    },
  }

  const q = (sel, root = document) => {
    try {
      return root.querySelector(sel)
    } catch {
      return null
    }
  }
  const qa = (sel, root = document) => {
    try {
      return [...root.querySelectorAll(sel)]
    } catch {
      return []
    }
  }
  // 严格可见：真正渲染（不被 display/visibility/opacity 藏起来）、尺寸不为 0、和视口有交集。
  // 关掉的面板常常还留在 DOM 里，只是被移出视口，不能算可见。
  const visible = (el) => {
    if (!el || !el.isConnected) return false
    if (el.checkVisibility && !el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) return false
    const r = el.getBoundingClientRect()
    if (r.width < 1 || r.height < 1) return false
    const vw = innerWidth || document.documentElement.clientWidth,
      vh = innerHeight || document.documentElement.clientHeight
    return r.right > 0 && r.bottom > 0 && r.left < vw && r.top < vh
  }
  // 已渲染（不要求在视口内）：滚动区里的按钮、进度标签用它
  const rendered = (el) =>
    !!el &&
    el.isConnected &&
    (!el.checkVisibility || el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) &&
    el.getBoundingClientRect().width >= 1
  // 对话正文区：ChatGPT 在页面内切对话时，会把看过的对话视图隐藏起来留在页面里（多个 <main>）。
  // 只认当前显示的那个，否则会读到别的对话的进度、消息和图片
  function mainEl() {
    const ms = qa('main')
    if (ms.length <= 1) return ms[0] || null
    const shown = ms.filter((m) => (m.checkVisibility ? m.checkVisibility() : m.getClientRects().length > 0))
    return shown[shown.length - 1] || ms[ms.length - 1]
  }
  // 完整的指针点击序列（很多按钮响应 pointerdown/pointerup 而不是 click），坐标取元素中心
  function press(el) {
    const r = el.getBoundingClientRect()
    const cx = r.left + r.width / 2,
      cy = r.top + r.height / 2
    const base = {
      bubbles: true,
      cancelable: true,
      composed: true,
      clientX: cx,
      clientY: cy,
      screenX: cx,
      screenY: cy,
      button: 0,
      pointerId: 1,
      pointerType: 'mouse',
      isPrimary: true,
      view: window,
    }
    el.dispatchEvent(new PointerEvent('pointerover', base))
    el.dispatchEvent(new PointerEvent('pointerenter', base))
    el.dispatchEvent(new MouseEvent('mouseover', base))
    el.dispatchEvent(new PointerEvent('pointerdown', { ...base, buttons: 1 }))
    el.dispatchEvent(new MouseEvent('mousedown', { ...base, buttons: 1 }))
    if (typeof el.focus === 'function') el.focus({ preventScroll: true })
    el.dispatchEvent(new PointerEvent('pointerup', base))
    el.dispatchEvent(new MouseEvent('mouseup', base))
    el.dispatchEvent(new MouseEvent('click', { ...base, detail: 1 }))
  }
  const norm = (s) => (s || '').replace(/\s+/g, ' ').trim()
  const firstVisible = (sels, filter) => {
    for (const s of sels) {
      for (const el of qa(s)) if (visible(el) && (!filter || filter(el))) return el
    }
    return null
  }

  // ======================= 控件名称表 =======================
  // 所有控件都按「名称」找：无障碍名（aria-label）、按钮文字、图片 alt，以及 data-testid / id 这类固定标识。
  // 不记屏幕坐标，换分辨率、缩放、窗口大小都不受影响。ChatGPT 改版或换界面语言时只改这张表。
  // 名称来自 2026-12 实测的中文界面（Chrome 无障碍树里看到的名字），英文是对应的英文界面说法。
  const UI = {
    // 输入区
    composerIds: [
      '#prompt-textarea[contenteditable="true"]',
      '#prompt-textarea',
      'div.ProseMirror[contenteditable="true"]',
      '[contenteditable="true"][role="textbox"]',
      'form textarea',
    ],
    sendIds: ['[data-testid="send-button"]', '#composer-submit-button'],
    send: /^(发送提示|发送|Send prompt|Send)$/i,
    stopIds: ['[data-testid="stop-button"]'],
    stop: /(停止|Stop)/i,
    toolButtonIds: ['[data-testid="composer-plus-btn"]', '#system-hint-button'],
    toolButton: /^(添加文件等内容|添加照片和文件|添加|工具|Add files and more|Add photos & files|Add|Tools)$/i,
    imageToolItem: /^(创建图片|创建图像|生成图片|生成图像|图片|图像|Create (an )?image|Images?)$/i,
    login: /^(登录|免费注册|注册|Log in|Sign up|Sign up for free)$/i,
    // 对话里的图片（按 alt）
    generatedAlt: /已生成图像|已生成图片|生成的图像|生成的图片|Generated image/i,
    attachmentAlt: /用户附件|User attachment|Uploaded image|上传的图/i,
    // 输入框里的上传入口（隐藏的 input[type=file]，按无障碍名挑）：优先「添加照片」，不用「拍照」（带 capture，是调摄像头的）
    attachInputs: [
      /^(添加照片|Add photos?)$/i,
      /^(附加照片或视频|Attach photos? (or|and) videos?)$/i,
      /^(附加文件|Attach files?|上传文件|Upload files?)$/i,
    ],
    cameraInput: /^(拍照|Take (a )?photo|Camera)$/i,
    // 输入框里每个附件的「移除」按钮（aria-label 是「移除“文件名”」）和上传中的状态（「正在处理 文件名」）
    removeAttachment: /^(移除|删除|Remove)\s*[“"'「]?(.*?)[”"'」]?$/i,
    attachmentBusy: /^(正在处理|正在上传|上传中|Processing|Uploading)\s*(.*)$/i,
    // 生成中的提示文字（进度的「69%」另外按格式识别）
    pending:
      /(正在(创建|生成|制作|绘制)|生成中|创建中|稍等|即将完成|添加细节|Creating image|Generating|Image creation|Almost done|Adding details|Making)/i,
    // 图像编辑工作区
    editImage: /^(编辑生成的图像|编辑图像|Edit generated image|Edit image)/i,
    editorToolbar: /(图像编辑工具|Image editing tools|Image edit)/i,
    removeBackground: /^(移除背景|Remove background)$/i,
    addComment: /^(添加评论|评论|Add comment|Comment)$/i,
    annotate: /^(标注|Annotate|Markup)$/i,
    erase: /^(擦除|Erase)$/i,
    resize: /^(调整大小|Resize)$/i,
    closeViewer: /^(关闭查看器|Close viewer)$/i,
    commentSubmit: /^(发送|提交|评论|添加|确定|Send|Submit|Comment|Add|Post)$/i,
    // 侧栏「新聊天」
    newChatIds: ['[data-testid="create-new-chat-button"]'],
    newChat: /^(新聊天|新对话|新建聊天|New chat)$/i,
    // 额度 / 频率限制的说法（出现在回复或页面提示里）
    quota:
      /((已|已经)?(达到|用完|超出|超过)(了)?.{0,16}(上限|限额|限制|额度|次数))|(生图|图像生成|图片生成).{0,8}(限制|上限|额度)|请(在|于).{0,24}后再试|稍后再试|请求过多|Too many requests|rate.?limit|(reached|hit|exceeded) (your|the|our)? ?.{0,40}limit|limit (reached|resets)|try again (later|in|after|at)/i,
    // 页面提示条（额度提示常出现在这里）
    noticeIds: ['[role="alert"]', '[role="status"]', '[data-testid*="toast"]', '[data-testid*="banner"]'],
  }
  const PENDING_RE = UI.pending
  const GEN_ALT_RE = UI.generatedAlt
  const ATTACH_ALT_RE = UI.attachmentAlt
  const IMAGE_TOOL_RE = UI.imageToolItem

  // ---------- 元素查找 ----------
  const byName = (re, root = document) =>
    qa('button, [role="button"]', root).filter(
      (b) => visible(b) && re.test(norm(b.getAttribute('aria-label') || b.innerText || b.getAttribute('title') || '')),
    )
  function findComposer() {
    return firstVisible(UI.composerIds)
  }
  const isStopBtn = (el) =>
    el.getAttribute('data-testid') === 'stop-button' || UI.stop.test(el.getAttribute('aria-label') || '')
  function findSend() {
    const form = findComposer()?.closest('form') || document
    return (
      firstVisible(UI.sendIds, (el) => !isStopBtn(el)) || byName(UI.send, form).find((el) => !isStopBtn(el)) || null
    )
  }
  function findStop() {
    const form = findComposer()?.closest('form') || document
    return firstVisible(UI.stopIds) || byName(UI.stop, form)[0] || null
  }
  function findToolButton() {
    const form = findComposer()?.closest('form') || document
    return firstVisible(UI.toolButtonIds) || byName(UI.toolButton, form)[0] || null
  }
  const sendEnabled = (btn) => !!btn && !btn.disabled && btn.getAttribute('aria-disabled') !== 'true'

  function roleOf(el) {
    const m = el.closest('[data-message-author-role]')
    if (m) return m.getAttribute('data-message-author-role')
    const a = el.closest('article, [data-testid^="conversation-turn"]')
    if (a) {
      const t = a.getAttribute('data-turn')
      if (t) return t
      const inner = q('[data-message-author-role]', a)
      if (inner) return inner.getAttribute('data-message-author-role')
    }
    return null
  }
  function userTurnCount() {
    const root = mainEl() || document
    const n = qa('[data-message-author-role="user"]', root).length
    return n || qa('article[data-turn="user"]', root).length
  }
  // 最后一条助手回复。新版页面不一定有 data-message-author-role，按几种结构依次找
  function lastAssistantEl() {
    const root = mainEl() || document
    let list = qa('[data-message-author-role="assistant"]', root)
    if (!list.length) list = qa('article[data-turn="assistant"]', root)
    if (!list.length) {
      const arts = qa('article[data-testid^="conversation-turn"], article[data-turn]', root)
      const last = arts[arts.length - 1]
      if (last && roleOf(last) !== 'user') list = [last]
    }
    return list[list.length - 1] || null
  }
  function lastAssistantText() {
    const el = lastAssistantEl()
    return el ? norm(el.innerText).slice(0, 2000) : ''
  }
  // 页面上可见的提示条文字（额度、网络错误等常在这里）
  function noticeText() {
    const out = []
    for (const s of UI.noticeIds)
      for (const el of qa(s))
        if (visible(el)) {
          const t = norm(el.innerText)
          if (t && t.length < 400) out.push(t)
        }
    return [...new Set(out)].join(' | ').slice(0, 800)
  }
  function lastTurn() {
    const root = mainEl() || document
    const arts = qa('article[data-testid^="conversation-turn"], article[data-turn]', root)
    if (arts.length) return arts[arts.length - 1]
    const list = qa('[data-message-author-role]', root)
    return list[list.length - 1] || null
  }

  // ---------- 图片 ----------
  function imageKey(src) {
    if (src.startsWith('blob:') || src.startsWith('data:')) return src.slice(0, 200)
    try {
      const u = new URL(src, location.href)
      return u.searchParams.get('id') || u.origin + u.pathname
    } catch {
      return src
    }
  }
  function isBlurred(img) {
    let el = img
    for (let i = 0; i < 4 && el; i++, el = el.parentElement) {
      const f = getComputedStyle(el).filter
      if (f && f.includes('blur')) return true
    }
    return false
  }
  // 图像编辑查看器的根元素（不管当前是否可见）：它里面的图会随重新渲染换 blob 地址，不能算作新生成的图
  function editorRoots() {
    return qa('[role="toolbar"]')
      .filter((t) => UI.editorToolbar.test(t.getAttribute('aria-label') || ''))
      .map((t) => t.closest('[role="tabpanel"], aside, section') || t.parentElement)
      .filter(Boolean)
  }
  // 找到我们发出的那条消息（按提示词里的一段文字），返回它所在的元素；同一段文字出现多次取最后一个
  function findAnchor(snippet) {
    const s = norm(snippet)
    if (!s) return null
    const root = mainEl() || document.body
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
    let hit = null
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      if (norm(n.data).includes(s) && !n.parentElement.closest('form, [contenteditable="true"]')) hit = n.parentElement
    }
    return hit
  }
  const follows = (a, b) => !!a && !!b && !!(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING)

  // afterEl：只收集在它之后的图（我们这条消息之后生成的）
  function collectImages(afterEl) {
    const root = mainEl() || document.body
    const editors = editorRoots()
    const map = new Map()
    for (const img of qa('img', root)) {
      const src = img.currentSrc || img.src
      if (!src || src.startsWith('data:image/svg')) continue
      if (afterEl && !follows(afterEl, img)) continue
      if (img.closest('form, nav, header')) continue // 输入框里的附件预览、侧栏、顶栏
      if (editors.some((e) => e.contains(img))) continue // 编辑查看器里的图
      if (roleOf(img) === 'user') continue // 用户自己上传的图
      const alt = img.alt || ''
      if (ATTACH_ALT_RE.test(alt)) continue // 「用户附件」
      const genAlt = GEN_ALT_RE.test(alt)
      if (src.startsWith('data:') && !genAlt) continue
      const r = img.getBoundingClientRect()
      const w = Math.round(r.width),
        h = Math.round(r.height)
      // 生成图的大图 alt 是「已生成图像 N」；旁边的候选缩略图 alt 为空，但原图尺寸很大
      const looksGenerated = genAlt || /estuary|oaiusercontent|backend-api\/(files|estuary)/i.test(src)
      if (!looksGenerated && Math.max(w, h, img.naturalWidth) < 400) continue
      const key = imageKey(src)
      const blurred = isBlurred(img)
      const e = map.get(key)
      if (e) {
        e.blurred = e.blurred && blurred
        e.w = Math.max(e.w, w)
        e.h = Math.max(e.h, h)
        e.complete = e.complete || img.complete
      } else {
        map.set(key, {
          key,
          src,
          alt: img.alt || '',
          w,
          h,
          nw: img.naturalWidth,
          nh: img.naturalHeight,
          complete: img.complete,
          blurred,
        })
      }
    }
    return [...map.values()]
  }

  // ---------- 回复里的文件附件（「可编辑的 Blender 模型」.blend 等） ----------
  // ChatGPT 在自己的代码沙箱里生成文件后，回复里会出现带文件名的下载链接 / 文件卡片。
  // 只认文件名带这些扩展名的（3D 模型和压缩包），脚本、文本不收；和 shared/gpt-image/types.ts 的 ATTACHMENT_EXTS 一致
  const FILE_EXT_RE =
    /([^\s\/\\:*?"<>|()[\]「」]{1,120}\.(?:blend|glb|gltf|fbx|obj|stl|usdz?|usd[ac]|ply|dae|3mf|zip))(?![\w.])/i
  function fileNameOf(el) {
    const parts = [
      el.getAttribute('download'),
      el.getAttribute('href'),
      el.getAttribute('aria-label'),
      el.getAttribute('title'),
      el.innerText,
    ]
    for (const p of parts) {
      if (!p) continue
      let t = p
      try {
        t = decodeURIComponent(p)
      } catch {}
      const m = FILE_EXT_RE.exec(t)
      if (m) return m[1].split(/[\\/]/).pop()
    }
    return ''
  }
  // afterEl：只收集在它之后的（我们这条消息之后的回复里的）
  function collectFiles(afterEl) {
    const root = mainEl() || document.body
    const map = new Map()
    for (const el of qa('a, button, [role="button"], [role="link"], [download]', root)) {
      if (afterEl && !follows(afterEl, el)) continue
      if (el.closest('form, nav, header')) continue
      if (roleOf(el) === 'user') continue
      const name = fileNameOf(el)
      if (!name) continue
      const href = el.getAttribute('href') || ''
      const key = name + '|' + href.slice(0, 200)
      if (!map.has(name)) map.set(name, { key, name, href })
      else if (!map.get(name).href && href) map.set(name, { key, name, href })
    }
    return [...map.values()]
  }

  // 文件的「下载 <文件名>」按钮（Dot 的文件卡片、普通对话的下载按钮都是这样标的）
  const DOWNLOAD_RE = /^(下载|Download)\s/i
  function downloadButton(name, root = mainEl() || document.body) {
    return (
      qa('button, [role="button"], a', root).find((b) => {
        const l = labelOf(b)
        return DOWNLOAD_RE.test(l) && l.includes(name)
      }) || null
    )
  }
  function clickDownload(name) {
    const b = downloadButton(name, document.body)
    if (!b) return { ok: false, error: '找不到「下载 ' + name + '」按钮' }
    b.scrollIntoView({ block: 'center' })
    press(b)
    return { ok: true }
  }

  // 取回文件。三条路依次试：
  // 1. 链接本身是 http(s) / blob 地址：直接带 cookie 取
  // 2. 沙箱文件（sandbox:/mnt/data/…）：按对话数据找到提到它的消息，走 interpreter/download 换下载地址
  // 3. 文件服务里的文件（file-…）：走 files/download 换下载地址
  // 2、3 用的是 ChatGPT 网页自己点下载时调的接口，登录令牌只在页面里用，不外传
  const MAX_FILE_BYTES = 40 * 1024 * 1024
  async function fetchBlob(url, opts) {
    const res = await fetch(url, opts)
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    const blob = await res.blob()
    if (!blob.size) throw new Error('空文件')
    if (blob.size > MAX_FILE_BYTES)
      throw new Error(`文件太大（${Math.round(blob.size / 1048576)}MB，上限 40MB），请在页面上手动下载`)
    return blob
  }
  async function backendJson(url, token) {
    const res = await fetch(url, { credentials: 'include', headers: token ? { authorization: 'Bearer ' + token } : {} })
    if (!res.ok) throw new Error(`${url.split('?')[0]} HTTP ${res.status}`)
    return res.json()
  }
  async function fetchFile(file, conversationId) {
    const errors = []
    const done = async (blob) => ({
      ok: true,
      name: file.name,
      mime: blob.type || 'application/octet-stream',
      base64: await blobToBase64(blob),
    })
    // 下载地址在别的域名上时页面里可能被跨域拦住：把地址交回后台（有主机权限，不受跨域限制）去取
    const viaUrl = async (url) => {
      try {
        return await done(await fetchBlob(url, { credentials: 'include' }))
      } catch (e) {
        return { ok: false, name: file.name, downloadUrl: url, error: '页面内下载：' + ((e && e.message) || e) }
      }
    }
    const href = file.href || ''
    if (/^(https?:|blob:)/i.test(href) && !/^sandbox:/i.test(href)) {
      try {
        return await done(await fetchBlob(new URL(href, location.href).href, { credentials: 'include' }))
      } catch (e) {
        errors.push('直接下载：' + ((e && e.message) || e))
      }
    }
    const cid = conversationId || (location.pathname.match(/\/c\/([\w-]+)/) || [])[1]
    if (!cid) return { ok: false, name: file.name, error: errors.concat('拿不到对话 id').join('；') }
    try {
      const session = await backendJson('/api/auth/session')
      const token = session && session.accessToken
      const conv = await backendJson(`/backend-api/conversation/${cid}`, token)
      const msgs = Object.values(conv.mapping || {})
        .map((n) => n && n.message)
        .filter(Boolean)
        .sort((a, b) => (a.create_time || 0) - (b.create_time || 0))
      // 从后往前找提到这个文件名的消息
      const hits = msgs.filter((m) => JSON.stringify(m).includes(file.name)).reverse()
      const esc = file.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      const sandboxRe = new RegExp('(?:sandbox:)?(/mnt/[^\\s"\'()\\]]*?' + esc + ')')
      const hrefPath = /^sandbox:(.+)$/i.exec(href)
      for (const m of hits) {
        const text = JSON.stringify(m).replace(/\\\//g, '/')
        const p = hrefPath ? decodeURIComponent(hrefPath[1]) : (sandboxRe.exec(text) || [])[1]
        if (p && m.author && m.author.role === 'assistant') {
          try {
            const j = await backendJson(
              `/backend-api/conversation/${cid}/interpreter/download?message_id=${encodeURIComponent(m.id)}&sandbox_path=${encodeURIComponent(p)}`,
              token,
            )
            if (j.download_url) return await viaUrl(j.download_url)
            errors.push('沙箱下载：' + (j.error_code || j.status || '没有 download_url'))
          } catch (e) {
            errors.push('沙箱下载：' + ((e && e.message) || e))
          }
        }
        // 文件服务：名字对上的对象里的 file-… / file_… id
        const ids = new Set()
        const walk = (o) => {
          if (!o || typeof o !== 'object') return
          if (Array.isArray(o)) return o.forEach(walk)
          const nm = o.name || o.file_name || o.filename || o.title || ''
          if (String(nm).includes(file.name)) {
            for (const k of ['id', 'file_id', 'asset_pointer', 'fileId']) {
              const v = String(o[k] || '').replace(/^(file-service|sediment):\/\//, '')
              if (/^file[-_]/.test(v)) ids.add(v)
            }
          }
          Object.values(o).forEach(walk)
        }
        walk(m)
        for (const id of ids) {
          for (const url of [
            `/backend-api/files/download/${id}?conversation_id=${cid}&inline=false`,
            `/backend-api/files/${id}/download`,
          ]) {
            try {
              const j = await backendJson(url, token)
              if (j.download_url) return await viaUrl(j.download_url)
            } catch (e) {
              errors.push('文件服务：' + ((e && e.message) || e))
            }
          }
        }
      }
      if (!hits.length) errors.push('对话数据里没找到这个文件名')
    } catch (e) {
      errors.push('读对话数据：' + ((e && e.message) || e))
    }
    return { ok: false, name: file.name, error: errors.join('；') || '没有可用的下载方式' }
  }

  async function blobToBase64(blob) {
    const buf = new Uint8Array(await blob.arrayBuffer())
    let bin = ''
    for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode.apply(null, buf.subarray(i, i + 0x8000))
    return btoa(bin)
  }
  async function fetchImage(src) {
    const errors = []
    for (const credentials of ['include', 'omit']) {
      try {
        const res = await fetch(src, { credentials })
        if (!res.ok) {
          errors.push(`HTTP ${res.status}`)
          continue
        }
        const blob = await res.blob()
        if (!blob.size) {
          errors.push('空文件')
          continue
        }
        return { ok: true, mime: blob.type || 'image/png', base64: await blobToBase64(blob) }
      } catch (e) {
        errors.push(String((e && e.message) || e))
      }
    }
    // 最后兜底：同源或允许跨域的图片可以画到 canvas 上导出
    try {
      const img = qa('img').find((i) => (i.currentSrc || i.src) === src)
      if (img && img.naturalWidth) {
        const c = document.createElement('canvas')
        c.width = img.naturalWidth
        c.height = img.naturalHeight
        c.getContext('2d').drawImage(img, 0, 0)
        const url = c.toDataURL('image/png')
        return { ok: true, mime: 'image/png', base64: url.slice(url.indexOf(',') + 1) }
      }
    } catch (e) {
      errors.push('canvas: ' + ((e && e.message) || e))
    }
    return { ok: false, error: errors.join('; ') }
  }

  // ---------- 输入 ----------
  function setPrompt(text) {
    const el = findComposer()
    if (!el) return { ok: false, error: '找不到输入框' }
    el.focus()
    if (el.tagName === 'TEXTAREA') {
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set
      setter.call(el, text)
      el.dispatchEvent(new Event('input', { bubbles: true }))
      return { ok: norm(el.value) === norm(text), via: 'textarea' }
    }
    const selectAll = () => {
      const sel = window.getSelection()
      const range = document.createRange()
      range.selectNodeContents(el)
      sel.removeAllRanges()
      sel.addRange(range)
    }
    const matches = () => norm(el.innerText) === norm(text)

    selectAll()
    try {
      document.execCommand('insertText', false, text)
    } catch {
      /* 忽略 */
    }
    if (matches()) return { ok: true, via: 'insertText' }

    selectAll()
    try {
      const dt = new DataTransfer()
      dt.setData('text/plain', text)
      el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }))
    } catch {
      /* 忽略 */
    }
    if (matches()) return { ok: true, via: 'paste' }

    const esc = (s) => s.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c])
    el.innerHTML = text
      .split('\n')
      .map((l) => `<p>${esc(l) || '<br>'}</p>`)
      .join('')
    el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText' }))
    return { ok: norm(el.innerText).length > 0, via: 'innerHTML' }
  }

  // ---------- 附件 ----------
  // 只认当前输入框所在的 form：ChatGPT 在页面内切对话时，旧对话视图（连同它自己的输入框和上传入口）会隐藏着留在 DOM 里，
  // 全页找 input[type=file] 会把图塞进别的对话的输入框，当前对话发出去就没有图
  // Dot（chatgpt.com/dots/…）的输入区不在 form 里，外层是 .composer-wrap（2026-12 用户导出的页面）
  const composerForm = () => findComposer()?.closest('form, .composer-wrap') || null
  function pickFileInput(form) {
    const inputs = qa('input[type="file"]', form).filter((i) => !i.disabled)
    const name = (i) => norm(i.getAttribute('aria-label') || i.getAttribute('title') || '')
    const usable = inputs.filter((i) => !i.hasAttribute('capture') && !UI.cameraInput.test(name(i)))
    for (const re of UI.attachInputs) {
      const hit = usable.find((i) => re.test(name(i)))
      if (hit) return hit
    }
    return usable.find((i) => /image/.test(i.accept || '')) || usable.find((i) => !i.accept) || usable[0] || null
  }
  function filesToTransfer(files) {
    const dt = new DataTransfer()
    for (const f of files || []) {
      const bin = atob(f.base64)
      const arr = new Uint8Array(bin.length)
      for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i)
      dt.items.add(new File([arr], f.name, { type: f.mime }))
    }
    return dt
  }
  // method：input（写进上传入口，默认）/ paste（往输入框粘贴）/ drop（往输入框拖放）。只负责送进去，是否成功由 attachState 核对
  function attach(files, method = 'input') {
    const form = composerForm()
    const composer = findComposer()
    if (!form || !composer) return { ok: false, error: '找不到当前输入框' }
    const dt = filesToTransfer(files)
    if (method === 'input') {
      const input = pickFileInput(form)
      if (!input) return { ok: false, error: '当前输入框里没有上传入口' }
      input.files = dt.files
      input.dispatchEvent(new Event('input', { bubbles: true }))
      input.dispatchEvent(new Event('change', { bubbles: true }))
      return { ok: true, via: 'input:' + (input.getAttribute('aria-label') || input.accept || '?') }
    }
    composer.focus()
    if (method === 'paste') {
      composer.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }))
      return { ok: true, via: 'paste' }
    }
    if (method === 'drop') {
      const r = composer.getBoundingClientRect()
      const base = {
        bubbles: true,
        cancelable: true,
        composed: true,
        dataTransfer: dt,
        clientX: r.left + r.width / 2,
        clientY: r.top + r.height / 2,
      }
      for (const type of ['dragenter', 'dragover', 'drop']) composer.dispatchEvent(new DragEvent(type, base))
      return { ok: true, via: 'drop' }
    }
    return { ok: false, error: '未知上传方式 ' + method }
  }
  // 当前输入框里的附件：每个附件有一个「移除“文件名”」按钮；上传中的带「正在处理 文件名」状态
  function attachmentChips(form = composerForm()) {
    if (!form) return []
    return qa('button, [role="button"]', form)
      .map((b) => ({ b, m: UI.removeAttachment.exec(norm(b.getAttribute('aria-label') || '')) }))
      .filter((x) => x.m && x.m[2])
      .map((x) => {
        // 附件卡片 = 「移除」按钮的父元素。上传完成的卡片里有缩略图；上传中的没有缩略图、带「正在处理」状态
        const card = x.b.parentElement || x.b
        const busy = qa('[role="status"], [aria-busy="true"], [role="progressbar"]', card).some(
          (el) =>
            el.getAttribute('role') === 'progressbar' ||
            el.getAttribute('aria-busy') === 'true' ||
            UI.attachmentBusy.test(norm(el.getAttribute('aria-label') || el.innerText || '')),
        )
        const thumb = qa('img', card).some((i) => (i.currentSrc || i.src) && i.complete && i.naturalWidth > 0)
        return { name: x.m[2], remove: x.b, ready: !busy && thumb }
      })
  }
  // names：输入框里所有附件；busy：还没上传完的（有「正在处理」状态，或缩略图还没出来）
  function attachState() {
    const form = composerForm()
    if (!form) return { ok: false, error: '找不到当前输入框' }
    const chips = attachmentChips(form)
    const busy = qa('[role="status"], [aria-busy="true"]', form)
      .map((el) => UI.attachmentBusy.exec(norm(el.getAttribute('aria-label') || el.innerText || '')))
      .filter(Boolean)
      .map((m) => m[2] || '?')
    for (const c of chips) if (!c.ready && !busy.includes(c.name)) busy.push(c.name)
    return { ok: true, names: chips.map((c) => c.name), busy }
  }
  // 移除当前输入框里指定文件名的附件（上传失败时清理残留，免得下次连带发出去）
  function removeAttachments(names) {
    const want = new Set(names || [])
    let n = 0
    for (const c of attachmentChips())
      if (want.has(c.name)) {
        press(c.remove)
        n++
      }
    return { ok: true, removed: n }
  }

  // ---------- 「创建图片」工具 ----------
  function imageToolActive() {
    const form = findComposer()?.closest('form') || q('form')
    if (!form) return false
    return qa('button, [role="button"], span', form).some((b) => visible(b) && IMAGE_TOOL_RE.test(norm(b.innerText)))
  }
  const menuOpen = () => qa('[role="menu"]').some(visible)
  function pressToolButton(mode) {
    const btn = findToolButton()
    if (!btn) return { ok: false, error: '找不到工具 / + 按钮' }
    if (mode === 'click') {
      btn.click()
    } else {
      // Radix 下拉菜单在 pointerdown 时打开
      const opts = { bubbles: true, cancelable: true, button: 0, buttons: 1, pointerType: 'mouse', isPrimary: true }
      btn.dispatchEvent(new PointerEvent('pointerdown', opts))
      btn.dispatchEvent(new MouseEvent('mousedown', opts))
      btn.dispatchEvent(new PointerEvent('pointerup', opts))
      btn.dispatchEvent(new MouseEvent('mouseup', opts))
    }
    return { ok: true }
  }
  function pickImageTool() {
    const items = qa('[role="menuitem"], [role="menuitemradio"], [role="menuitemcheckbox"], [role="option"]').filter(
      visible,
    )
    const item = items.find((it) => (it.innerText || '').split('\n').some((line) => IMAGE_TOOL_RE.test(norm(line))))
    if (!item)
      return { ok: false, error: '菜单里没有「创建图片」', items: items.map((i) => norm(i.innerText).slice(0, 40)) }
    item.click()
    return { ok: true, label: norm(item.innerText).slice(0, 40) }
  }
  function closeMenu() {
    const target = document.activeElement || document.body
    target.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', keyCode: 27, bubbles: true }))
    return { ok: true }
  }

  // ---------- 状态 ----------
  function probe() {
    const send = findSend()
    return {
      ok: true,
      url: location.href,
      title: document.title,
      composer: !!findComposer(),
      send: !!send,
      sendEnabled: sendEnabled(send),
      generating: !!findStop(),
      toolButton: !!findToolButton(),
      imageToolActive: imageToolActive(),
      fileInputs: qa('input[type="file"]').length,
      // 未登录时页面有「登录 / 注册」按钮（未登录也能看到输入框，但生图会要求登录）
      loginRequired: findButtons(UI.login).length > 0 || qa('[data-testid="login-button"]').some(visible),
      userTurns: userTurnCount(),
      hidden: document.hidden,
    }
  }
  // 元素里各段文字（按文本节点分，隐藏元素也能用；innerText 对 display:none 的元素不分行）
  function leafTexts(el) {
    const out = []
    const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
    for (let n = w.nextNode(); n; n = w.nextNode()) {
      const t = norm(n.data)
      if (t) out.push(t)
    }
    return out
  }
  // 生图进度：页面上的「69%」小标签 + 旁边的阶段名（如「布置场景」）
  // root：在哪个对话视图里找（默认当前显示的）；hidden=true 时不要求元素可见（读隐藏着的对话视图）
  function readProgress(root = mainEl() || document.body, hidden = false) {
    const panel = workspacePanel()
    // 只认对话区里的生成进度：排除按钮（如查看器的缩放「96%」）、顶栏、工具栏和图像编辑面板
    const pcts = qa('*', root).filter(
      (el) =>
        el.childElementCount === 0 &&
        /^\d{1,3}\s*%$/.test(norm(el.textContent)) &&
        (hidden || rendered(el)) &&
        !el.closest('button, [role="button"], header, [role="toolbar"], [role="slider"]') &&
        !(panel && panel.contains(el)),
    )
    const el = pcts[pcts.length - 1]
    if (!el) return null
    const percent = Number(norm(el.textContent).replace('%', ''))
    let stage = ''
    for (let p = el.parentElement, i = 0; p && p !== root && i < 8 && !stage; p = p.parentElement, i++) {
      const lines = leafTexts(p).filter((l) => !/^\d{1,3}\s*%$/.test(l))
      if (lines.length) stage = lines[0].slice(0, 30)
    }
    return { percent, stage }
  }

  // anchor：我们发出的提示词里的一段文字。找到时只认它之后的图和回复；找不到（长对话里旧消息被卸载等）退回全页
  function poll(anchor) {
    // 新版页面没有逐条消息的标记，就看对话区末尾的文字 / 进度条
    const turn = lastTurn()
    const main = mainEl()
    const tailText = turn ? norm(turn.innerText).slice(0, 300) : main ? norm(main.innerText).slice(-600) : ''
    const progress = readProgress()
    const pending =
      !!progress || !!((turn || main) && q('[role="progressbar"]', turn || main)) || PENDING_RE.test(tailText)
    const anchorEl = anchor ? findAnchor(anchor) : null
    const replyEl = lastAssistantEl()
    const reply = lastAssistantText()
    const notice = noticeText()
    return {
      progress,
      hidden: document.hidden,
      ok: true,
      url: location.href,
      generating: !!findStop(),
      pending,
      userTurns: userTurnCount(),
      anchorFound: !!anchorEl,
      images: collectImages(anchorEl),
      files: collectFiles(anchorEl),
      lastAssistantText: reply,
      replyAfterAnchor: follows(anchorEl, replyEl),
      notice,
      // 额度 / 频率限制：回复里说的（后台再比对是不是新回复）或页面提示条
      quotaInReply: UI.quota.test(reply),
      quotaInNotice: UI.quota.test(notice),
    }
  }

  // ---------- 图像编辑工作区 ----------
  const labelOf = (el) => norm(el.getAttribute('aria-label') || el.innerText || el.getAttribute('title') || '')
  function findButtons(re, root = document) {
    return qa('button, [role="button"], [role="menuitem"], [role="tab"], a', root).filter(
      (b) => rendered(b) && re.test(labelOf(b)),
    )
  }
  function workspacePanel() {
    const tb =
      qa('[role="toolbar"]').find(
        (t) => visible(t) && findButtons(UI.removeBackground, t).concat(findButtons(UI.erase, t)).length > 0,
      ) || qa('[role="toolbar"]').find((t) => visible(t) && UI.editorToolbar.test(t.getAttribute('aria-label') || ''))
    if (!tb) return null
    return tb.closest('[role="tabpanel"], aside, section') || tb.parentElement
  }
  function workspaceImage() {
    const panel = workspacePanel()
    if (!panel) return null
    return (
      qa('img, canvas', panel)
        .filter(visible)
        .sort((a, b) => {
          const ra = a.getBoundingClientRect(),
            rb = b.getBoundingClientRect()
          return rb.width * rb.height - ra.width * ra.height
        })[0] || null
    )
  }
  // index：1 = 对话里最新的一张生成图，2 = 倒数第二张……
  function openEditor(index) {
    const btns = findButtons(UI.editImage, mainEl() || document)
    if (!btns.length) return { ok: false, error: '对话里没有可编辑的生成图（找不到「编辑生成的图像」按钮）' }
    const i = Math.max(1, index || 1)
    const btn = btns[btns.length - Math.min(i, btns.length)]
    btn.scrollIntoView({ block: 'center' })
    press(btn)
    return { ok: true, label: labelOf(btn), total: btns.length }
  }
  function clickTool(re) {
    const panel = workspacePanel()
    const btn = findButtons(re, panel || document)[0]
    if (!btn) return { ok: false, error: '找不到工具按钮 ' + re }
    press(btn)
    return { ok: true, label: labelOf(btn), pressed: btn.getAttribute('aria-pressed') }
  }
  // 在工作区图片的相对坐标 (x, y)（0–1）处模拟一次点击
  function pointAt(x, y) {
    const img = workspaceImage()
    if (!img) return { ok: false, error: '工作区里没有图片（先打开编辑器）' }
    const r = img.getBoundingClientRect()
    const cx = r.left + r.width * x,
      cy = r.top + r.height * y
    const target = document.elementFromPoint(cx, cy) || img
    const base = {
      bubbles: true,
      cancelable: true,
      composed: true,
      clientX: cx,
      clientY: cy,
      screenX: cx,
      screenY: cy,
      button: 0,
      pointerId: 1,
      pointerType: 'mouse',
      isPrimary: true,
    }
    target.dispatchEvent(new PointerEvent('pointerover', base))
    target.dispatchEvent(new PointerEvent('pointermove', base))
    target.dispatchEvent(new PointerEvent('pointerdown', { ...base, buttons: 1 }))
    target.dispatchEvent(new MouseEvent('mousedown', { ...base, buttons: 1 }))
    target.dispatchEvent(new PointerEvent('pointerup', base))
    target.dispatchEvent(new MouseEvent('mouseup', base))
    target.dispatchEvent(new MouseEvent('click', base))
    return {
      ok: true,
      target:
        target.tagName.toLowerCase() +
        (target.className && typeof target.className === 'string'
          ? '.' + target.className.split(' ').slice(0, 3).join('.')
          : ''),
      rect: [Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height)],
    }
  }
  // 写入当前弹出的评论框（不是主输入框）并提交
  function editableFields() {
    const composer = findComposer()
    const cform = composer && composer.closest('form')
    return qa('textarea, [contenteditable="true"], input[type="text"]').filter(
      (el) => visible(el) && el !== composer && !(cform && cform.contains(el)),
    )
  }
  function fillComment(text, submit) {
    const fields = editableFields()
    const el = fields[fields.length - 1]
    if (!el) return { ok: false, error: '没有出现评论输入框' }
    el.focus()
    if (el.tagName === 'TEXTAREA' || el.tagName === 'INPUT') {
      const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
      Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, text)
      el.dispatchEvent(new Event('input', { bubbles: true }))
    } else {
      const range = document.createRange()
      range.selectNodeContents(el)
      const sel = getSelection()
      sel.removeAllRanges()
      sel.addRange(range)
      document.execCommand('insertText', false, text)
    }
    let via = 'none'
    if (submit) {
      const scope = el.closest('[role="dialog"], form, [role="tabpanel"], aside, section') || document
      const btn = findButtons(UI.commentSubmit, scope).find(
        (b) => !b.disabled && b.getAttribute('aria-disabled') !== 'true',
      )
      if (btn) {
        press(btn)
        via = 'button:' + labelOf(btn)
      } else {
        el.dispatchEvent(
          new KeyboardEvent('keydown', {
            key: 'Enter',
            code: 'Enter',
            keyCode: 13,
            which: 13,
            bubbles: true,
            cancelable: true,
          }),
        )
        via = 'enter'
      }
    }
    return {
      ok: true,
      field:
        el.tagName.toLowerCase() +
        (el.getAttribute('placeholder') ? `[${el.getAttribute('placeholder')}]` : '') +
        (el.getAttribute('aria-label') ? `(${el.getAttribute('aria-label')})` : ''),
      via,
    }
  }
  // 精简的 DOM 大纲（探查页面结构用）
  function domOutline(selector, depth = 6, maxNodes = 300) {
    const roots = selector ? qa(selector) : [workspacePanel() || document.body]
    const out = []
    const walk = (el, d) => {
      if (out.length >= maxNodes || d > depth || !el || !el.tagName) return
      if (['SCRIPT', 'STYLE', 'PATH', 'svg'.toUpperCase()].includes(el.tagName)) return
      const attrs = [
        'id',
        'role',
        'aria-label',
        'data-testid',
        'placeholder',
        'aria-pressed',
        'data-state',
        'contenteditable',
        'type',
      ]
        .map((a) => (el.getAttribute(a) ? `${a}=${el.getAttribute(a).slice(0, 40)}` : ''))
        .filter(Boolean)
        .join(' ')
      const own = [...el.childNodes]
        .filter((n) => n.nodeType === 3)
        .map((n) => n.textContent)
        .join('')
        .trim()
        .slice(0, 40)
      const rr = el.getBoundingClientRect()
      const vis =
        (visible(el) ? '' : rendered(el) ? ' (视口外)' : ' (hidden)') +
        (rr.width >= 1
          ? ' @' +
            Math.round(rr.left) +
            ',' +
            Math.round(rr.top) +
            ' ' +
            Math.round(rr.width) +
            'x' +
            Math.round(rr.height)
          : '')
      out.push(
        `${'  '.repeat(d)}${el.tagName.toLowerCase()}${attrs ? ' ' + attrs : ''}${own ? ` "${own}"` : ''}${el.tagName === 'IMG' ? ` alt=${el.alt} src=${(el.currentSrc || el.src).slice(0, 50)}` : ''}${vis}`,
      )
      for (const c of el.children) walk(c, d + 1)
    }
    roots.slice(0, 3).forEach((r) => walk(r, 0))
    return { ok: true, count: out.length, outline: out.join('\n') }
  }

  // 页面结构诊断：选择器命中数、图片、工具按钮附近的结构（ChatGPT 改版后排查用）
  // 诊断：每个对话视图（包括隐藏的）里的进度、图片、文字，以及能对上对话 id 的线索
  function mainsInfo() {
    const cur = mainEl()
    const uuid = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i
    const descr = (el) =>
      `${el.tagName.toLowerCase()}${el.id ? '#' + el.id : ''}${el.hidden ? '[hidden]' : ''} style=${(el.getAttribute('style') || '').slice(0, 60)} data=${[
        ...el.attributes,
      ]
        .filter((x) => x.name.startsWith('data-'))
        .map((x) => x.name + '=' + x.value.slice(0, 40))
        .join(',')}`
    return {
      ok: true,
      url: location.href,
      mains: qa('main').map((m) => {
        const hints = []
        for (const el of [m, ...qa('*', m)]) {
          for (const at of el.attributes)
            if (uuid.test(at.value) && hints.length < 12)
              hints.push(`${el.tagName.toLowerCase()}[${at.name}]=${at.value.slice(0, 120)}`)
        }
        const path = []
        for (let anc = m.parentElement, i = 0; anc && i < 4; anc = anc.parentElement, i++) path.push(descr(anc))
        const pcts = qa('*', m)
          .filter((el) => el.childElementCount === 0 && /^\d{1,3}\s*%$/.test(norm(el.textContent)))
          .map((el) => norm(el.textContent))
        const texts = leafTexts(m)
        return {
          id: m.id,
          shown: m.checkVisibility ? m.checkVisibility() : null,
          current: m === cur,
          progress: readProgress(m, true),
          pcts,
          stop: qa('[data-testid="stop-button"]', m).length,
          imgs: qa('img', m)
            .map((i) => `${i.alt}|${i.naturalWidth}x${i.naturalHeight}`)
            .slice(0, 8),
          head: texts.slice(0, 6).join(' / ').slice(0, 200),
          tail: texts.slice(-6).join(' / ').slice(0, 200),
          self: descr(m),
          hints,
          path,
        }
      }),
    }
  }
  function debugInfo() {
    const count = (s) => qa(s).length
    const desc = (el) =>
      el
        ? `${el.tagName.toLowerCase()}${el.id ? '#' + el.id : ''} testid=${el.getAttribute('data-testid') || ''} aria=${el.getAttribute('aria-label') || ''} text=${norm(el.innerText).slice(0, 30)}`
        : null
    const form = findComposer()?.closest('form')
    return {
      ok: true,
      url: location.href,
      // 页面里的对话视图（切过的对话会隐藏着留下）：当前读的是 shown 且最后一个
      mains: qa('main').map((m) => ({
        id: m.id,
        shown: m.checkVisibility ? m.checkVisibility() : null,
        current: m === mainEl(),
        imgs: qa('img', m).length,
        text: norm(m.innerText).slice(0, 60),
      })),
      counts: {
        roleUser: count('[data-message-author-role="user"]'),
        roleAssistant: count('[data-message-author-role="assistant"]'),
        articles: count('article'),
        articleTurnUser: count('article[data-turn="user"]'),
        convTurn: count('[data-testid^="conversation-turn"]'),
        mainImgs: count('main img'),
        menus: count('[role="menu"]'),
      },
      toolButton: desc(findToolButton()),
      send: desc(findSend()),
      stop: desc(findStop()),
      formButtons: form ? qa('button', form).filter(visible).map(desc) : [],
      images: qa('main img').map((img) => ({
        src: (img.currentSrc || img.src).slice(0, 160),
        alt: img.alt,
        w: Math.round(img.getBoundingClientRect().width),
        nw: img.naturalWidth,
        role: roleOf(img),
        blurred: isBlurred(img),
        inForm: !!img.closest('form'),
      })),
      lastTurn: norm(lastTurn()?.innerText).slice(0, 300),
    }
  }

  // ======================= Dot（chatgpt.com/dots/…） =======================
  // Dot 是一个会聊天的助手（例如「小美」），一个 Dot 只有一条长对话。结构（2026-12 用户导出的页面）：
  // 每条消息一个 article.message-row，自己发的带 .self；回复里的图在 .attachment-list 的 img.attachment-image（blob: 地址）；
  // 小美还在想、在干活时底部有 .typing-indicator（aria-hidden="false"）。一次回复常拆成好几条消息，图在其中一条里。
  const DOT = {
    row: 'article.message-row',
    self: 'self',
    image: '.attachment-list img.attachment-image, img.attachment-image',
    text: '.message-text',
    typing: '.typing-indicator',
  }
  const dotRows = () => qa(DOT.row)
  function dotSnapshot() {
    const rows = dotRows()
    return { ok: true, selfCount: rows.filter((r) => r.classList.contains(DOT.self)).length, rows: rows.length }
  }
  // 从我们发的那条（第 selfCount+1 条自己的消息）往后看：小美回了哪些文字、哪些图，还在不在干活
  function dotPoll(selfCount) {
    const rows = dotRows()
    let seen = 0
    let start = -1
    for (let i = 0; i < rows.length; i++) {
      if (!rows[i].classList.contains(DOT.self)) continue
      seen++
      if (seen === selfCount + 1) start = i
    }
    const typing = q(DOT.typing)
    const working = !!typing && typing.getAttribute('aria-hidden') !== 'true' && rendered(typing)
    if (start < 0) return { ok: true, sent: false, working, images: [], text: '', url: location.href }
    // 回复后面又有自己发的消息（用户在页面上插话）：只看到那里为止
    const rest = rows.slice(start + 1)
    const stop = rest.findIndex((r) => r.classList.contains(DOT.self))
    const after = stop < 0 ? rest : rest.slice(0, stop)
    const images = []
    for (const r of after)
      for (const img of qa(DOT.image, r)) {
        const src = img.currentSrc || img.src
        if (!src) continue
        images.push({
          src,
          key: src,
          alt: img.alt || '',
          loaded: img.complete && img.naturalWidth > 0,
          nw: img.naturalWidth,
          nh: img.naturalHeight,
        })
      }
    // 回复里的文件附件（.blend 等）：和普通对话一样按文件名认，只看小美这几条回复
    const files = []
    const seenNames = new Set()
    for (const r of after)
      for (const el of qa('a, button, [role="button"], [role="link"], [download], .attachment-list > *', r)) {
        const name = fileNameOf(el)
        if (!name || seenNames.has(name)) continue
        seenNames.add(name)
        const link = el.matches('a, [download]') ? el : q('a[href], [download]', el)
        const href = (link && link.getAttribute('href')) || el.getAttribute('href') || ''
        // Dot 的文件卡片（data-dot-file-card）没有链接，只有「下载 <文件名>」按钮：交给后台点按钮、接住这次下载
        const card = el.closest('[data-dot-file-card]')
        files.push({
          key: name + '|' + href.slice(0, 200),
          name,
          href,
          button: !href && !!downloadButton(name, card || r),
        })
      }
    const text = after
      .map((r) =>
        norm(
          qa(DOT.text, r)
            .map((t) => t.innerText)
            .join('\n'),
        ),
      )
      .filter(Boolean)
      .join('\n')
    return {
      ok: true,
      sent: true,
      working,
      images,
      files,
      text: text.slice(-2000),
      quota: UI.quota.test(text) || UI.quota.test(noticeText()),
      url: location.href,
    }
  }

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    const run = async () => {
      switch (msg && msg.cmd) {
        case 'ping':
          return { ok: true }
        case 'probe':
          return probe()
        case 'dotSnapshot':
          return dotSnapshot()
        case 'dotPoll':
          return dotPoll(Number(msg.selfCount) || 0)
        case 'snapshot':
          return {
            ok: true,
            knownKeys: collectImages().map((i) => i.key),
            knownFiles: collectFiles().map((f) => f.key),
            userTurns: userTurnCount(),
            lastAssistantText: lastAssistantText(),
          }
        case 'poll': {
          const r = poll(msg.anchor)
          // 没找到锚点时，退回按已知图片排除（同一页面里图片地址不变时有效）
          if (!r.anchorFound) {
            const known = new Set(msg.known || [])
            r.images = r.images.filter((i) => !known.has(i.key))
            const knownFiles = new Set(msg.knownFiles || [])
            r.files = r.files.filter((f) => !knownFiles.has(f.key))
          }
          return r
        }
        case 'newChat': {
          // 页面内开新对话：点侧栏的「新聊天」（不刷新页面）
          const b =
            firstVisible(UI.newChatIds) ||
            byName(UI.newChat)[0] ||
            qa('a[data-testid="create-new-chat-button"], button[data-testid="create-new-chat-button"]')[0]
          if (!b) return { ok: false, error: '找不到「新聊天」按钮' }
          press(b)
          return { ok: true, label: norm(b.getAttribute('aria-label') || b.innerText) }
        }
        case 'openConversation': {
          // 页面内切到某个对话：点侧栏里指向 /c/<id> 的链接（不刷新页面；按 id 找，不看标题）
          const id = String(msg.id || '')
          const a = qa('a[href]').find((x) => {
            try {
              return new URL(x.getAttribute('href'), location.href).pathname.endsWith('/c/' + id)
            } catch {
              return false
            }
          })
          if (!a) return { ok: false, error: '侧栏里没有这个对话的链接' }
          a.click()
          return { ok: true }
        }
        case 'setPrompt':
          return setPrompt(msg.text || '')
        case 'sendState': {
          const b = findSend()
          return { ok: true, found: !!b, enabled: sendEnabled(b), generating: !!findStop() }
        }
        case 'clickSend': {
          const b = findSend()
          if (!sendEnabled(b)) return { ok: false, error: '发送按钮不可用' }
          b.click()
          return { ok: true }
        }
        case 'stop': {
          // 取消任务：点「停止」让 ChatGPT 停止生成
          const b = findStop()
          if (!b) return { ok: true, stopped: false }
          press(b)
          return { ok: true, stopped: true }
        }
        case 'pressEnter': {
          const el = findComposer()
          if (!el) return { ok: false, error: '找不到输入框' }
          el.focus()
          el.dispatchEvent(
            new KeyboardEvent('keydown', {
              key: 'Enter',
              code: 'Enter',
              keyCode: 13,
              which: 13,
              bubbles: true,
              cancelable: true,
            }),
          )
          return { ok: true }
        }
        case 'attach':
          return attach(msg.files, msg.method)
        case 'attachState':
          return attachState()
        case 'removeAttachments':
          return removeAttachments(msg.names)
        case 'imageToolActive':
          return { ok: true, active: imageToolActive(), menuOpen: menuOpen() }
        case 'pressToolButton':
          return pressToolButton(msg.mode)
        case 'menuOpen':
          return { ok: true, open: menuOpen() }
        case 'pickImageTool':
          return pickImageTool()
        case 'closeMenu':
          return closeMenu()
        case 'fetchImage':
          return fetchImage(msg.src)
        case 'fetchFile':
          return fetchFile(msg.file, msg.conversationId)
        case 'clickDownload':
          return clickDownload(msg.name)
        case 'fetchUrl':
          // 后台接住的下载地址（blob: 只在页面里取得到）
          try {
            const blob = await fetchBlob(msg.url, { credentials: 'include' })
            return { ok: true, mime: blob.type || 'application/octet-stream', base64: await blobToBase64(blob) }
          } catch (e) {
            return { ok: false, error: String((e && e.message) || e) }
          }
        case 'files':
          return { ok: true, files: collectFiles(msg.anchor ? findAnchor(msg.anchor) : null) }
        case 'debug':
          return debugInfo()
        case 'mains':
          return mainsInfo()
        case 'dom':
          return domOutline(msg.selector, msg.depth, msg.maxNodes)
        case 'clickLabel': {
          const b = findButtons(new RegExp(msg.label, 'i'), msg.selector ? q(msg.selector) || document : document)[
            msg.nth || 0
          ]
          if (!b) return { ok: false, error: '找不到按钮 ' + msg.label }
          b.click()
          return { ok: true, label: labelOf(b) }
        }
        case 'openEditor':
          return openEditor(msg.index)
        case 'workspace': {
          const p = workspacePanel()
          const img = workspaceImage()
          return {
            ok: true,
            open: !!p,
            image: img
              ? {
                  tag: img.tagName.toLowerCase(),
                  alt: img.alt || '',
                  src: (img.currentSrc || img.src || '').slice(0, 80),
                }
              : null,
            tools: p ? findButtons(/./, p).map(labelOf).slice(0, 30) : [],
          }
        }
        case 'clickTool': {
          // msg.tool 是名称表里的键（如 addComment、removeBackground）
          const re = UI[msg.tool]
          if (!(re instanceof RegExp)) return { ok: false, error: '名称表里没有工具 ' + msg.tool }
          return clickTool(re)
        }
        case 'pointAt':
          return pointAt(msg.x, msg.y)
        case 'fillComment':
          return fillComment(msg.text, msg.submit !== false)
        case 'editableFields':
          return {
            ok: true,
            list: editableFields().map(
              (el) =>
                `${el.tagName.toLowerCase()} ${el.getAttribute('placeholder') || ''} ${el.getAttribute('aria-label') || ''}`,
            ),
          }
        case 'popups':
          return {
            ok: true,
            list: qa(
              '[role="menu"], [role="dialog"], [role="listbox"], [data-radix-popper-content-wrapper], [data-side]',
            )
              .filter(visible)
              .map((el) => ({
                tag: el.tagName.toLowerCase(),
                role: el.getAttribute('role'),
                state: el.getAttribute('data-state'),
                items: qa('[role^="menuitem"], [role="option"], button, a', el)
                  .filter(visible)
                  .slice(0, 30)
                  .map(
                    (i) => `${i.getAttribute('role') || i.tagName.toLowerCase()}: ${norm(i.innerText).slice(0, 40)}`,
                  ),
              })),
          }
        default:
          return null
      }
    }
    run().then(
      (r) => {
        if (r !== null) sendResponse(r)
        else sendResponse({ ok: false, error: '未知命令 ' + (msg && msg.cmd) })
      },
      (e) => sendResponse({ ok: false, error: String((e && e.message) || e) }),
    )
    return true
  })
})()

// 假的 p4（单测用）：只认 doc-files 用到的几条命令，回的话照真的 p4 2025.1 抄。
// 状态放在同目录的 state.json：{ root, down, depot: { 本地路径: 1，或库里的内容（revert -a 靠它认改没改） }, opened: { 本地路径: { action, change, from, to } }, calls: [] }
import { chmodSync, existsSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'

const stateFile = path.join(path.dirname(process.argv[1]), 'state.json')
const state = JSON.parse(readFileSync(stateFile, 'utf8'))
const args = process.argv.slice(2)
if (args[0] === 'set') process.exit(0)
state.calls.push(args)
const save = () => writeFileSync(stateFile, JSON.stringify(state, null, 1))
save()
if (state.down) {
  console.error('Perforce client error:\n\tConnect to server failed; check $P4PORT.\n\tTCP connect to p4:1666 failed.')
  process.exit(1)
}

const tagged = args[0] === '-ztag'
const [verb, ...rest] = tagged ? args.slice(1) : args
let change = 'default'
let fields = []
const flags = new Set()
const files = []
for (let i = 0; i < rest.length; i++) {
  if (rest[i] === '-c') change = rest[++i]
  else if (rest[i] === '-T') fields = rest[++i].split(',')
  else if (rest[i].startsWith('-')) flags.add(rest[i])
  else files.push(rest[i])
}
const unesc = (s) => s.replace(/%(40|23|2A|25)/g, (_, h) => String.fromCharCode(parseInt(h, 16)))
const depotOf = (f) => `//depot${f.slice(state.root.length)}`
const { depot, opened } = state
/** 参数对应哪些本地文件：dir/... 是下面全部认识的 */
const match = (raw) => {
  // 库路径（p4 delete -k //depot/…）
  const f = raw.startsWith('//depot') ? state.root + unesc(raw.slice(7)) : unesc(raw)
  if (!f.endsWith('/...')) return [f]
  const dir = f.slice(0, -3)
  return [...new Set([...Object.keys(depot), ...Object.keys(opened)])].filter((x) => x.startsWith(dir))
}
const err = (s) => console.error(s)
/** 真的 p4 把「can't …」写在 stdout、退出码还是 0 */
const refuse = (s) => console.log(s)

if (verb === 'move') {
  const [from, to] = files.map(unesc)
  const dir = from.endsWith('/...')
  for (const f of match(files[0])) {
    const o = opened[f]
    if (!o) continue
    if (/delete/.test(o.action)) {
      refuse(`${depotOf(f)} - can't move (already opened for ${o.action})`)
      continue
    }
    const dest = dir ? to.slice(0, -4) + f.slice(from.length - 4) : to
    if (depot[dest] || opened[dest]) {
      refuse(`${depotOf(dest)} - can't move to an existing file`)
      continue
    }
    opened[dest] = o.action === 'add' ? o : { action: 'move/add', change: o.change, from: o.from ?? f }
    delete opened[f]
    if (o.action === 'edit') opened[f] = { action: 'move/delete', change: o.change, to: dest }
    else if (o.from) opened[o.from].to = dest
    console.log(`${depotOf(dest)}#1 - moved from ${depotOf(f)}#1`)
  }
} else
  for (const raw of files)
    for (const f of match(raw)) {
      const o = opened[f]
      if (!f.startsWith(state.root + '/')) {
        err(`Path '${f}' is not under client's root '${state.root}'.`)
        continue
      }
      if (verb === 'fstat') {
        if (!depot[f] && !o) err(`${f} - no such file(s).`)
        else
          console.log(
            [
              `... depotFile ${depotOf(f)}`,
              ...(o?.from || o?.to ? [`... movedFile ${depotOf(o.from ?? o.to)}`] : []),
              `... clientFile ${f}`,
              ...(depot[f] ? ['... headAction add', '... headRev 1', '... haveRev 1'] : []),
              ...(o ? [`... action ${o.action}`, `... change ${o.change}`] : []),
            ]
              // 照 -T 只给要的字段，顺序固定：改过名的那条 movedFile 排在 clientFile 前面
              .filter((l) => fields.includes(l.split(' ')[1]))
              .concat('')
              .join('\n'),
          )
      } else if (verb === 'edit') {
        if (!depot[f]) err(`${f} - file(s) not on client.`)
        else if (o && /delete/.test(o.action)) refuse(`${depotOf(f)} - can't edit (already opened for ${o.action})`)
        else if (o) console.log(`${depotOf(f)}#1 - currently opened for edit`)
        else {
          opened[f] = { action: 'edit', change }
          if (existsSync(f)) chmodSync(f, 0o644)
        }
      } else if (verb === 'add') {
        if (o && /delete/.test(o.action)) refuse(`${depotOf(f)} - can't add (already opened for ${o.action})`)
        else if (o) console.log(`${depotOf(f)}#1 - currently opened for ${o.action}`)
        else if (depot[f]) refuse(`${depotOf(f)} - can't add existing file`)
        else opened[f] = { action: 'add', change }
      } else if (verb === 'revert') {
        if (!o) err(`${f} - file(s) not opened on this client.`)
        else if (o.to) console.log(`${depotOf(f)}#1 - has been moved, not reverted`)
        else if (flags.has('-a') && typeof depot[f] === 'string' && readFileSync(f, 'utf8') !== depot[f]) continue
        else {
          if (o.from) delete opened[o.from]
          delete opened[f]
        }
      } else if (verb === 'delete') {
        if (o) refuse(`${depotOf(f)} - can't delete (already opened for ${o.action})`)
        else if (!depot[f]) err(`${f} - file(s) not on client.`)
        else opened[f] = { action: 'delete', change }
      }
    }
save()

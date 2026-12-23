// 推送断过又连上时的补取（sdk/reconnect.ts，各插件共用）：接面板真的事件流代码和假的 EventSource，走让出连接、断线两条路。
// 用法：npm test -- ue ue/web/reconnect.test.ts
import assert from 'node:assert/strict'
import { afterEach, beforeEach, test } from 'node:test'
import type { WebHost } from '../../sdk/web.ts'

type Events = WebHost['events']
interface Source {
  emit(type: string, data?: unknown): void
  hello(conn: string): void
  drop(closed?: boolean): void
}
interface Kit {
  FakeSource: { all: Source[]; last: Source }
  setHidden(hidden: boolean): void
  installFakes(): void
}

// 路径放变量里：ue 目录不从面板取类型（server/panel-modules.d.ts 只声明构建要接的几个），测试用的几个在上面照着写
const at = (file: string) => `@panel/web/src/${file}`
const { FakeSource, setHidden, installFakes } = (await import(at('lib/live/test-kit'))) as Kit
installFakes()
const { pluginEvents } = (await import(at('plugins/events'))) as { pluginEvents(id: string): Events }
const { onConnected, onReconnect } = await import('../../sdk/reconnect.ts')

let n = 0
let events: Events
const offs: (() => void)[] = []
/** 每条用例一个新插件：连没连上过按插件的 events 记 */
beforeEach(() => {
  events = pluginEvents(`p${++n}`)
})
afterEach(() => {
  for (const f of offs.splice(0)) f()
  setHidden(false)
})
const live = () => FakeSource.last
const track = () => {
  const got: string[] = []
  offs.push(onReconnect(events, () => got.push(events.conn())))
  return got
}

test('页面刚打开、连着时挂上来都不补取，断线又连上才补一次', () => {
  const first = track()
  live().hello('a1')
  assert.deepEqual(first, [], '第一次连上时组件自己正在取数据')
  const late = track()
  assert.deepEqual(late, [], '已经连着时 onConnect 会马上回调，不算重连')
  live().drop()
  live().hello('a2')
  assert.deepEqual(first, ['a2'])
  assert.deepEqual(late, ['a2'])
})

test('标签页开多了，后台这个让出连接；切回前台重新连上时补取', () => {
  const got = track()
  live().hello('b1')
  const opened = FakeSource.all.length
  setHidden(true)
  live().emit('yield', {})
  assert.equal(events.conn(), '', '让出后没有连接，这段时间的推送都收不到')
  assert.deepEqual(got, [])
  setHidden(false)
  assert.equal(FakeSource.all.length, opened + 1)
  live().hello('b2')
  assert.deepEqual(got, ['b2'])
})

test('断着的时候才挂上来的，连上时也补取（它取数据时推送还没接上）', () => {
  track()
  live().hello('c1')
  live().drop()
  const got = track()
  live().hello('c2')
  assert.deepEqual(got, ['c2'])
})

test('撤掉后不再补取；要登记的每次连上都给连接 id，并说明是不是重连', () => {
  const seen: [string, boolean][] = []
  offs.push(onConnected(events, (conn, again) => seen.push([conn, again])))
  let gone = 0
  const off = onReconnect(events, () => gone++)
  live().hello('d1')
  off()
  live().drop()
  live().hello('d2')
  assert.deepEqual(seen, [
    ['d1', false],
    ['d2', true],
  ])
  assert.equal(gone, 0)
})

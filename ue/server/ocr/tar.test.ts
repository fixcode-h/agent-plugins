// 解 .tgz：读不出来要抛给调用方，不能冒成没接住的错误（那会惊动整个面板）
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { gzipSync } from 'node:zlib'
import { extractTgz } from './tar.ts'

test('只写认领的文件；包不在了、包坏了都抛给调用方', async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), 'ue-tar-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const entry = (name: string, body: string) => {
    const head = Buffer.alloc(512)
    head.write(name, 0)
    head.write(body.length.toString(8).padStart(11, '0'), 124)
    head.write('0', 156)
    return Buffer.concat([head, Buffer.from(body.padEnd(512, '\0'))])
  }
  const tgz = path.join(dir, 'a.tgz')
  await writeFile(tgz, gzipSync(Buffer.concat([entry('p/a.txt', 'A'), entry('p/b.txt', 'B'), Buffer.alloc(1024)])))
  assert.equal(await extractTgz(tgz, dir, (n) => (n === 'p/a.txt' ? 'a.txt' : undefined)), 1)
  assert.equal(await readFile(path.join(dir, 'a.txt'), 'utf8'), 'A')

  await assert.rejects(
    extractTgz(path.join(dir, 'gone.tgz'), dir, () => undefined),
    /ENOENT/,
  )
  await writeFile(tgz, 'not gzip')
  await assert.rejects(
    extractTgz(tgz, dir, () => undefined),
    /incorrect header/,
  )
})

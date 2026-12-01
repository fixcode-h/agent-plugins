import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { scenarioRoot } from './gt-disk.ts'
import { snapshotAction } from './gt-snapshot.ts'

const sha1 = (s: string) => createHash('sha1').update(s).digest('hex')

test('脚本快照：和现在比 same / changed / missing，diff 出逐行差异，Saved 外的目录拒绝', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'gt-snap-'))
  try {
    const gt = await scenarioRoot(root)
    const snap = 'Saved/GameTest/runs/r1/scenario'
    const files = { 'a.json': '{"steps":[1]}\n', 'common/b.json': 'x\ny\n', 'gone.json': '1\n' }
    for (const [f, body] of Object.entries(files)) {
      await mkdir(path.dirname(path.join(root, snap, f)), { recursive: true })
      await writeFile(path.join(root, snap, f), body)
    }
    await mkdir(path.join(gt, 'common'), { recursive: true })
    await writeFile(path.join(gt, 'a.json'), files['a.json'])
    await writeFile(path.join(gt, 'common/b.json'), 'x\nz\n')
    const list = await snapshotAction(root, {
      action: 'list',
      dir: snap,
      files: Object.entries(files).map(([p, b]) => ({ path: p, sha1: sha1(b).toUpperCase() })),
    })
    assert.deepEqual(
      (list as { files: { path: string; state: string }[] }).files.map((f) => `${f.path}:${f.state}`),
      ['a.json:same', 'common/b.json:changed', 'gone.json:missing'],
    )
    const d = (await snapshotAction(root, { action: 'diff', dir: snap, path: 'common/b.json' })) as { diff: string }
    assert.match(d.diff, /^--- a\/common\/b\.json\n\+\+\+ b\/common\/b\.json\n/)
    assert.match(d.diff, /^-y$/m)
    assert.match(d.diff, /^\+z$/m)
    const gone = (await snapshotAction(root, { action: 'diff', dir: snap, path: 'gone.json' })) as { missing: boolean }
    assert.equal(gone.missing, true)
    await assert.rejects(snapshotAction(root, { action: 'list', dir: 'Content', files: [] }))
    await assert.rejects(snapshotAction(root, { action: 'diff', dir: snap, path: '../../../../x' }))
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

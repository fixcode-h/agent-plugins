import assert from 'node:assert/strict'
import { test } from 'node:test'
import { checkPackageBytes } from './snapshot.ts'

// 交给 UE 加载前先认包标记：非资源字节（空文件、p4 清掉的旧版本说明文字）在面板这边挡下，不送进编辑器
test('checkPackageBytes 认 UE 包标记', () => {
  const ok = Buffer.alloc(64)
  ok.writeUInt32LE(0x9e2a83c1, 0)
  assert.doesNotThrow(() => checkPackageBytes(ok))
  assert.throws(() => checkPackageBytes(Buffer.alloc(0)))
  assert.throws(() => checkPackageBytes(Buffer.from('Purged file, content not available.\n'.repeat(3))))
  const short = Buffer.alloc(8)
  short.writeUInt32LE(0x9e2a83c1, 0)
  assert.throws(() => checkPackageBytes(short))
})

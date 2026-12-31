import test from 'node:test'
import assert from 'node:assert/strict'
import os from 'node:os'
import path from 'node:path'
import { mkdir, mkdtemp, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { syncPromptLibrary } from '../scripts/sync-prompt-library.mjs'

async function fixture(t) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'image-studio-sync-guard-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const source = path.join(root, 'source')
  await mkdir(source)
  await writeFile(path.join(source, 'tags.json'), '{"order":["A"],"tags":{}}\n')
  await writeFile(path.join(source, '10_a.json'), '{"order":["A"],"tags":{"A":[]}}\n')
  return { root, source }
}

async function contents(directory) {
  return (await readdir(directory, { withFileTypes: true }))
    .map(entry => `${entry.name}${entry.isDirectory() ? '/' : ''}`)
    .sort()
}

test('sync rejects identical and nested source/target paths before any writes', async t => {
  const { root, source } = await fixture(t)
  const target = path.join(root, 'target')
  await mkdir(target)
  await writeFile(path.join(target, 'keep.json'), 'previous snapshot\n')
  const beforeSource = await contents(source)
  const beforeTarget = await contents(target)
  const cases = [
    [source, source, /identical/],
    [source, root, /target.*ancestor|inside source|overlapping/i],
    [source, path.join(source, 'snapshot'), /target.*inside source|overlapping/i],
  ]

  for (const [sourcePath, targetPath, expected] of cases) {
    for (const dryRun of [true, false]) {
      await assert.rejects(
        syncPromptLibrary({ source: sourcePath, target: targetPath, dryRun, quiet: true }),
        error => {
          assert.match(error.message, /Refusing overlapping source and target directories/)
          if (expected) assert.match(error.message, expected)
          return true
        },
      )
    }
  }

  assert.deepEqual(await contents(source), beforeSource)
  assert.deepEqual(await contents(target), beforeTarget)
  await assert.rejects(stat(path.join(root, 'new-parent')), error => error.code === 'ENOENT')
})

test('sync accepts independent directories and preserves dry-run behavior', async t => {
  const { root, source } = await fixture(t)
  const target = path.join(root, 'target')
  const dryTarget = path.join(root, 'dry-target')
  const dry = await syncPromptLibrary({ source, target: dryTarget, dryRun: true, quiet: true })
  assert.equal(dry.dryRun, true)
  await assert.rejects(stat(dryTarget), error => error.code === 'ENOENT')

  await mkdir(target)
  await writeFile(path.join(target, 'stale.json'), 'stale\n')
  const committed = await syncPromptLibrary({ source, target, dryRun: false, quiet: true })
  assert.equal(committed.dryRun, false)
  assert.deepEqual(committed.removedStale, ['stale.json'])
  assert.deepEqual(await contents(target), ['10_a.json', 'tags.json'])
  assert.deepEqual(await contents(source), ['10_a.json', 'tags.json'])
})

test('sync still refuses incomplete sources', async t => {
  const { root } = await fixture(t)
  const source = path.join(root, 'incomplete')
  const target = path.join(root, 'target')
  await mkdir(source)
  await writeFile(path.join(source, 'tags.json'), '{}\n')
  await assert.rejects(syncPromptLibrary({ source, target, dryRun: false, quiet: true }), /Refusing incomplete source/)
  await assert.rejects(stat(target), error => error.code === 'ENOENT')
})

test('sync rolls back a failed installation and reports rollback failures with the backup path', async t => {
  const { root, source } = await fixture(t)
  const target = path.join(root, 'target')
  await mkdir(target)
  await writeFile(path.join(target, 'previous.json'), 'previous snapshot\n')

  await assert.rejects(syncPromptLibrary({ source, target, dryRun: false, quiet: true }, {
    rename: async (from, to) => {
      if (path.basename(from) === 'staging') throw new Error('injected install failure')
      return await rename(from, to)
    },
  }), /injected install failure/)
  assert.deepEqual(await contents(target), ['previous.json'])
  assert.equal(await readFile(path.join(target, 'previous.json'), 'utf8'), 'previous snapshot\n')

  let preservedBackup
  await assert.rejects(syncPromptLibrary({ source, target, dryRun: false, quiet: true }, {
    rename: async (from, to) => {
      if (path.basename(from) === 'staging') throw new Error('injected install failure')
      if (path.basename(from) === 'previous') {
        preservedBackup = from
        throw new Error('injected rollback failure')
      }
      return await rename(from, to)
    },
  }), error => {
    assert.match(error.message, /injected install failure/)
    assert.match(error.message, /injected rollback failure/)
    assert.match(error.message, /Previous snapshot preserved at/)
    assert(error.message.includes(preservedBackup))
    return true
  })
  assert.deepEqual(await readdir(preservedBackup), ['previous.json'])
  assert.equal(await readFile(path.join(preservedBackup, 'previous.json'), 'utf8'), 'previous snapshot\n')
})

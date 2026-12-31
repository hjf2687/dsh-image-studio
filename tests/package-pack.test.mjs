import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

test('npm pack smoke test includes README link targets and ships docs', async () => {
  // npm pack --dry-run --ignore-scripts does not create a tarball, does not run
  // the build prepack hook, and prints the exact publish file list as JSON.
  const npmCli = path.join(path.dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js')
  const packed = spawnSync(process.platform === 'win32' ? 'cmd.exe' : process.execPath, process.platform === 'win32'
    ? ['/d', '/s', '/c', 'npm pack --dry-run --ignore-scripts --json']
    : [npmCli, 'pack', '--dry-run', '--ignore-scripts', '--json'], { cwd: repoRoot, encoding: 'utf8', windowsHide: true })
  if (packed.error) throw packed.error
  assert.equal(packed.status, 0, packed.stderr || packed.stdout)
  const manifest = JSON.parse(packed.stdout)
  assert.equal(manifest.length, 1)
  const files = new Set(manifest[0].files.map(file => file.path))
  assert(files.has('README.md'))
  assert(files.has('docs/TESTING.md'))
  assert(files.has('docs/MODEL_RECIPES.md'))

  const readme = await readFile(path.join(repoRoot, 'README.md'), 'utf8')
  const links = [...readme.matchAll(/\[[^\]]+\]\((\.\/[^)]+)\)/g)].map(match => match[1])
  assert(links.length >= 2, 'README should retain its local documentation links')
  for (const link of links) {
    const target = link.slice(2).replaceAll('\\', '/')
    assert(files.has(target), `README link target missing from npm pack: ${link}`)
  }
})

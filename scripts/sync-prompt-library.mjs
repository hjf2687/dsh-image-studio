#!/usr/bin/env node
/**
 * Copy the local ComfyUI PromptLibrary data directory into this plugin's
 * `prompt-library/` snapshot. No runtime dependency, no source plugin code is
 * executed or imported: only JSON files are read and copied byte-for-byte.
 *
 * Usage:
 *   node scripts/sync-prompt-library.mjs --source "D:\path\to\ComfyUI-PromptLibrary\data"
 *   pnpm run sync:prompt-library -- --source "D:\path\to\ComfyUI-PromptLibrary\data"
 *
 * Rules:
 *   - every regular `*.json` in the source dir that does not start with `_` or `.`
 *     is copied (this includes the `tags.json` order baseline);
 *   - `_presets.json` is copied as `presets.json` (personal presets stay separate
 *     from the prompt entries, matching the source plugin's own behavior);
 *   - stale `*.json` files previously generated in the target are removed so a
 *     deleted source category cannot linger in the snapshot;
 *   - a legacy `SOURCE.md` left by an older sync is deleted: the snapshot ships
 *     plain JSON payloads only.
 */
import { cp, mkdir, readFile, readdir, stat, unlink, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const scriptPath = fileURLToPath(import.meta.url)
const pluginRoot = path.resolve(path.dirname(scriptPath), '..')
const DEFAULT_TARGET = path.join(pluginRoot, 'prompt-library')
/** Older versions wrote provenance to this file; sync removes it instead of shipping it. */
const LEGACY_PROVENANCE_FILE = 'SOURCE.md'
const PRESETS_SOURCE = '_presets.json'
const PRESETS_TARGET = 'presets.json'

function usage() {
  return [
    'Usage: node scripts/sync-prompt-library.mjs --source <data-directory> [--target <directory>] [--dry-run]',
    '',
    '  --source    ComfyUI-PromptLibrary/data directory to copy. Required.',
    '  --target    Snapshot directory. Defaults to <plugin>/prompt-library.',
    '  --dry-run   Report what would change without writing anything.',
    '',
    'Environment fallback: PROMPT_LIBRARY_SOURCE',
  ].join('\n')
}

function parseArgs(argv) {
  const options = {
    source: process.env.PROMPT_LIBRARY_SOURCE || undefined,
    target: DEFAULT_TARGET,
    dryRun: false,
    help: false,
  }
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index]
    const [flag, inline] = argument.includes('=') ? [argument.slice(0, argument.indexOf('=')), argument.slice(argument.indexOf('=') + 1)] : [argument, undefined]
    const next = () => {
      if (inline !== undefined) return inline
      index += 1
      if (index >= argv.length) throw new Error(`${flag} needs a value.`)
      return argv[index]
    }
    if (flag === '--source') options.source = next()
    else if (flag === '--target') options.target = next()
    else if (flag === '--dry-run') options.dryRun = true
    else if (flag === '--help' || flag === '-h') options.help = true
    else throw new Error(`Unknown argument: ${argument}`)
  }
  if (options.source !== undefined && options.source !== '') {
    options.source = path.resolve(options.source)
  } else {
    options.source = undefined
  }
  options.target = path.resolve(options.target)
  return options
}

async function pathExists(target) {
  try {
    await stat(target)
    return true
  } catch {
    return false
  }
}

async function directoryStats(target) {
  try {
    const info = await stat(target)
    return info.isDirectory() ? info : undefined
  } catch {
    return undefined
  }
}

async function listJsonFiles(directory) {
  const entries = await readdir(directory, { withFileTypes: true })
  return entries
    .filter(entry => entry.isFile() && entry.name.toLowerCase().endsWith('.json') && !entry.name.startsWith('_') && !entry.name.startsWith('.'))
    .map(entry => entry.name)
    .sort()
}

function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`
  return `${(bytes / 1024).toFixed(1)} KiB`
}

export async function syncPromptLibrary(input) {
  const options = {
    source: path.resolve(input.source),
    target: path.resolve(input.target ?? DEFAULT_TARGET),
    dryRun: input.dryRun === true,
    quiet: input.quiet === true,
  }
  const log = options.quiet ? () => {} : (...args) => console.log(...args)
  const warn = options.quiet ? () => {} : (...args) => console.warn(...args)

  const sourceInfo = await directoryStats(options.source)
  if (sourceInfo === undefined) throw new Error(`Source is not a readable directory: ${options.source}`)

  const fileNames = await listJsonFiles(options.source)
  if (fileNames.length === 0) throw new Error(`No library JSON files found in ${options.source}`)

  const presetsSource = path.join(options.source, PRESETS_SOURCE)
  const presetsExists = await pathExists(presetsSource)
  if (!presetsExists) warn(`[warn] ${PRESETS_SOURCE} not found; the target will keep its previous presets.json.`)
  if (!fileNames.includes('tags.json')) warn('[warn] tags.json not found in source; category order will fall back to filenames.')

  const expected = new Set(fileNames)
  if (presetsExists) expected.add(PRESETS_TARGET)

  const read = async name => {
    const bytes = await readFile(path.join(options.source, name))
    return { name, bytes: bytes.byteLength, data: bytes }
  }

  // Read everything before touching the target so a failing read cannot leave a half snapshot.
  const files = []
  for (const name of fileNames) files.push(await read(name))
  const presets = presetsExists ? await read(PRESETS_SOURCE) : undefined

  const existing = await pathExists(options.target)
    ? (await readdir(options.target, { withFileTypes: true }))
      .filter(entry => entry.isFile() && entry.name.toLowerCase().endsWith('.json'))
      .map(entry => entry.name)
    : []
  const stale = existing.filter(name => !expected.has(name)).sort()

  const totalBytes = files.reduce((sum, file) => sum + file.bytes, 0) + (presets?.bytes ?? 0)
  const legacyProvenance = path.join(options.target, LEGACY_PROVENANCE_FILE)
  const legacyProvenanceExists = await pathExists(legacyProvenance)
  const syncedAt = new Date().toISOString()

  if (options.dryRun) {
    log(`[dry-run] source: ${options.source}`)
    log(`[dry-run] target: ${options.target}`)
    log(`[dry-run] would copy ${files.length} library JSON${presets ? ' + presets.json' : ''} (${formatBytes(totalBytes)})`)
    for (const file of files) log(`[dry-run] copy ${file.name} (${file.bytes} B)`)
    if (presets) log(`[dry-run] copy ${PRESETS_SOURCE} -> ${PRESETS_TARGET} (${presets.bytes} B)`)
    for (const name of stale) log(`[dry-run] remove stale ${name}`)
    if (legacyProvenanceExists) log(`[dry-run] remove legacy ${LEGACY_PROVENANCE_FILE}`)
    return {
      source: options.source,
      target: options.target,
      dryRun: true,
      copied: files.map(file => file.name),
      presets: presets === undefined ? undefined : PRESETS_TARGET,
      removedStale: stale,
      totalBytes,
    }
  }

  await mkdir(options.target, { recursive: true })
  for (const name of stale) await unlink(path.join(options.target, name))
  for (const file of files) {
    await writeFile(path.join(options.target, file.name), file.data)
  }
  if (presets) await cp(presetsSource, path.join(options.target, PRESETS_TARGET))
  if (legacyProvenanceExists) await unlink(legacyProvenance)

  log('Prompt library snapshot synced.')
  log(`  source: ${options.source}`)
  log(`  target: ${options.target}`)
  log(`  copied: ${files.length} library JSON${presets ? ' + presets.json' : ''} (${formatBytes(totalBytes)})`)
  if (stale.length > 0) log(`  removed stale: ${stale.join(', ')}`)
  if (legacyProvenanceExists) log(`  removed legacy: ${LEGACY_PROVENANCE_FILE}`)
  return {
    source: options.source,
    target: options.target,
    dryRun: false,
    copied: files.map(file => file.name),
    presets: presets === undefined ? undefined : PRESETS_TARGET,
    removedStale: stale,
    totalBytes,
    syncedAt,
  }
}

async function main() {
  const options = parseArgs(process.argv.slice(2))
  if (options.help) {
    console.log(usage())
    return
  }
  if (options.source === undefined) throw new Error(`Missing --source.\n\n${usage()}`)
  await syncPromptLibrary(options)
}

const invokedDirectly = process.argv[1] !== undefined
  && path.resolve(process.argv[1]).toLowerCase() === path.resolve(scriptPath).toLowerCase()
if (invokedDirectly) {
  main().catch(error => {
    console.error(`sync-prompt-library failed: ${error instanceof Error ? error.message : String(error)}`)
    process.exitCode = 1
  })
}
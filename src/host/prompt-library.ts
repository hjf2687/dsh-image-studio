import { createHash, randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, readdir, readFile, rename, stat, unlink, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import type {
  PromptCategory,
  PromptEntry,
  PromptLibraryPage,
  PromptLibraryQuery,
  PromptPreset,
} from '../shared/types.ts'
import { invariant } from './errors.ts'

/** Snapshot directory shipped with the plugin, next to `lib/` and `src/`. */
export const PROMPT_LIBRARY_SNAPSHOT_DIRECTORY = 'prompt-library'
/** Order baseline file: its `order` controls the category bar, like the source plugin. */
export const PROMPT_LIBRARY_BASE_FILE = 'tags.json'
/** Personal presets live outside the prompt entries, matching the source plugin. */
export const PROMPT_LIBRARY_PRESETS_FILE = 'presets.json'
export const PROMPT_LIBRARY_DEFAULT_LIMIT = 60
export const PROMPT_LIBRARY_MAX_LIMIT = 100
/** User preset limits. The same values are enforced in memory and by the HTTP route. */
export const PROMPT_LIBRARY_MAX_PRESETS = 100
export const PROMPT_LIBRARY_PRESET_NAME_MAX = 80
export const PROMPT_LIBRARY_PRESET_TEXT_MAX = 32_768

/** Source category object from `{ order, tags }` or a bare `{ 分类: [...] }` file. */
interface RawPromptItem {
  t?: unknown
  z?: unknown
  z2?: unknown
  d?: unknown
  cat?: unknown
}

export interface LoadPromptLibraryOptions {
  /**
   * Snapshot directory. Defaults to the bundled `prompt-library/` directory found
   * by walking up from this module, so production never needs ComfyUI installed.
   */
  directory?: string
  /**
   * Per-user preset file (`$DSH_HOME/image-studio/prompt-presets.json` in production).
   * When it exists it replaces the snapshot `presets.json` baseline and receives every
   * save/delete atomically; a missing file means the bundled snapshot presets are the baseline.
   */
  presetsFile?: string
}

export interface PromptLibrarySnapshot {
  entries: PromptEntry[]
  categories: PromptCategory[]
  presets: PromptPreset[]
  warnings: string[]
  directory?: string
  /** Where user edits are persisted; omit to make the library read-only. */
  presetsFile?: string
}

/** Resolve the bundled snapshot directory from a module URL (built `lib/` or `src/host/`). */
export function resolvePromptLibraryDirectory(moduleUrl: string = import.meta.url): string | undefined {
  let directory = path.dirname(fileURLToPath(moduleUrl))
  for (let depth = 0; depth < 6; depth += 1) {
    const candidate = path.join(directory, PROMPT_LIBRARY_SNAPSHOT_DIRECTORY)
    if (existsSync(candidate)) return candidate
    const parent = path.dirname(directory)
    if (parent === directory) break
    directory = parent
  }
  return undefined
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isPromptItem(value: unknown): value is RawPromptItem {
  return isRecord(value)
}

function isAdultCategory(name: string): boolean {
  return /NSFW/i.test(name)
}

function isNegativeCategory(name: string): boolean {
  return name.includes('负面')
}

function stableId(prefix: string, key: string): string {
  return `${prefix}_${createHash('sha1').update(key, 'utf8').digest('hex').slice(0, 12)}`
}

/** Trimmed preset name, validated against the public 1–80 character limit. */
function presetNameFromInput(value: unknown): string {
  invariant(typeof value === 'string', 'INVALID_INPUT', 'Preset name must be a string.')
  const name = value.trim()
  invariant(name.length >= 1 && name.length <= PROMPT_LIBRARY_PRESET_NAME_MAX,
    'INVALID_INPUT', `Preset name must be 1-${PROMPT_LIBRARY_PRESET_NAME_MAX} characters after trimming.`)
  return name
}

/** Trimmed preset text, validated against the public 1–32768 character limit. */
function presetTextFromInput(value: unknown): string {
  invariant(typeof value === 'string', 'INVALID_INPUT', 'Preset text must be a string.')
  const text = value.trim()
  invariant(text.length >= 1 && text.length <= PROMPT_LIBRARY_PRESET_TEXT_MAX,
    'INVALID_INPUT', `Preset text must be 1-${PROMPT_LIBRARY_PRESET_TEXT_MAX} characters after trimming.`)
  return text
}

/**
 * Persist the complete preset mapping `{ name: text }` to a temporary file, then rename
 * it over the target so a crash never leaves a half-written user file. Mode 0600 keeps
 * the user's own prompt data private, matching the rest of the plugin's Host data.
 */
async function writePresetsAtomic(file: string, presets: readonly PromptPreset[]): Promise<void> {
  const directory = path.dirname(file)
  await mkdir(directory, { recursive: true })
  const mapping: Record<string, string> = {}
  for (const preset of presets) mapping[preset.name] = preset.text
  const temporary = path.join(directory, `.${path.basename(file)}.${process.pid}.${randomUUID()}.tmp`)
  try {
    await writeFile(temporary, `${JSON.stringify(mapping, null, 2)}\n`, { encoding: 'utf8', flag: 'wx', mode: 0o600 })
    await rename(temporary, file)
  } catch (error) {
    try { await unlink(temporary) } catch { /* The temporary file may not exist. */ }
    throw error
  }
}

async function isRegularFile(file: string): Promise<boolean> {
  try { return (await stat(file)).isFile() } catch { return false }
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function nonEmptyString(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.trim() === '') return undefined
  return value
}

function normalizeItem(category: string, item: RawPromptItem): PromptEntry | undefined {
  const tag = nonEmptyString(item.t)
  if (tag === undefined) return undefined
  const label = nonEmptyString(item.z) ?? tag
  const alias = nonEmptyString(item.z2)
  const description = nonEmptyString(item.d)
  const lineCategory = nonEmptyString(item.cat)
  return {
    id: stableId('tag', `${category}\u0000${tag}`),
    category,
    tag,
    label,
    ...alias === undefined ? {} : { alias },
    ...description === undefined ? {} : { description },
    ...lineCategory === undefined ? {} : { lineCategory },
    adult: isAdultCategory(category),
    negative: isNegativeCategory(category),
  }
}

/** Every regular JSON file except backups/temp files, which start with `_` or `.`. */
function libraryFileName(name: string): boolean {
  return name.toLowerCase().endsWith('.json') && !name.startsWith('_') && !name.startsWith('.')
}

function boundedInteger(value: unknown, fallback: number, minimum: number, maximum: number): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value)) return fallback
  return Math.min(maximum, Math.max(minimum, value))
}

function searchTokens(query: string | undefined): string[] {
  if (query === undefined) return []
  return query.trim().toLowerCase().split(/\s+/).filter(token => token !== '')
}

function matchesTokens(haystacks: string[], tokens: string[]): boolean {
  if (tokens.length === 0) return true
  const lowered = haystacks.map(value => value.toLowerCase())
  return tokens.every(token => lowered.some(value => value.includes(token)))
}

function entryHaystacks(entry: PromptEntry): string[] {
  return [
    entry.tag,
    entry.label,
    entry.alias ?? '',
    entry.description ?? '',
    entry.category,
    entry.lineCategory ?? '',
  ]
}

/**
 * Parsed prompt library. Parsing lives in {@link loadPromptLibrary}; this class filters,
 * paginates, and persists the user's personal presets so it can also be constructed
 * directly in tests.
 *
 * The snapshot includes NSFW categories and adult personal presets because the
 * creation-page drawer shows the user's own local data; `adult` is metadata only.
 */
export class PromptLibrary {
  readonly entries: readonly PromptEntry[]
  readonly categories: readonly PromptCategory[]
  readonly warnings: readonly string[]
  readonly directory?: string
  /** User preset file; undefined means preset editing is unavailable (read-only library). */
  readonly presetsFile?: string
  private readonly presetList: PromptPreset[]
  private readonly categoryLabels = new Map<string, string>()
  /** Every save/delete runs through this chain so writes never interleave or lose data. */
  private writeQueue: Promise<void> = Promise.resolve()

  constructor(snapshot: PromptLibrarySnapshot) {
    this.entries = [...snapshot.entries]
    this.categories = [...snapshot.categories]
    this.presetList = [...snapshot.presets]
    this.warnings = [...snapshot.warnings]
    if (snapshot.directory !== undefined) this.directory = snapshot.directory
    if (snapshot.presetsFile !== undefined) this.presetsFile = snapshot.presetsFile
    for (const category of this.categories) {
      this.categoryLabels.set(category.id, category.label)
      this.categoryLabels.set(category.label, category.label)
    }
  }

  /** Current personal presets; snapshot presets until the user's file replaces them. */
  get presets(): readonly PromptPreset[] {
    return this.presetList
  }

  /** Empty library for a Handler created without a snapshot; keeps the API shape valid. */
  static empty(warning?: string): PromptLibrary {
    return new PromptLibrary({
      entries: [],
      categories: [],
      presets: [],
      warnings: warning === undefined ? [] : [warning],
    })
  }

  query(filter: PromptLibraryQuery = {}): PromptLibraryPage {
    const tokens = searchTokens(filter.query)
    const category = filter.category === undefined || filter.category === '' ? undefined : filter.category
    // The drawer is a manual browsing aid: every entry and personal preset is
    // returned. `adult` stays an advisory label (e.g. for NSFW category chips)
    // and must never filter the result.
    let candidates = this.entries
    if (category !== undefined) {
      const label = this.categoryLabels.get(category)
      // An unknown category is an empty result rather than a crash: the Client may hold
      // a stale id after a snapshot sync.
      candidates = label === undefined ? [] : candidates.filter(entry => entry.category === label)
    }
    if (tokens.length > 0) candidates = candidates.filter(entry => matchesTokens(entryHaystacks(entry), tokens))

    const total = candidates.length
    const offset = boundedInteger(filter.offset, 0, 0, Number.MAX_SAFE_INTEGER)
    const limit = boundedInteger(filter.limit, PROMPT_LIBRARY_DEFAULT_LIMIT, 1, PROMPT_LIBRARY_MAX_LIMIT)
    const presets = tokens.length === 0
      ? this.presetList
      : this.presetList.filter(preset => matchesTokens([preset.name, preset.text], tokens))
    return {
      entries: candidates.slice(offset, offset + limit),
      total,
      offset,
      limit,
      categories: [...this.categories],
      presets: [...presets],
      warnings: [...this.warnings],
    }
  }

  /**
   * Create or overwrite a personal preset (`{ name: text }`), keeping one entry per
   * trimmed name. The complete preset list is written atomically before memory is
   * updated, so a failed write leaves both the file and the query results untouched.
   */
  async savePreset(name: unknown, text: unknown): Promise<PromptPreset> {
    const presetName = presetNameFromInput(name)
    const presetText = presetTextFromInput(text)
    const file = this.requirePresetsFile()
    return this.serialized(async () => {
      const index = this.presetList.findIndex(preset => preset.name === presetName)
      invariant(index >= 0 || this.presetList.length < PROMPT_LIBRARY_MAX_PRESETS,
        'PROMPT_PRESET_LIMIT_EXCEEDED', `At most ${PROMPT_LIBRARY_MAX_PRESETS} personal presets can be saved.`)
      const preset: PromptPreset = {
        id: index >= 0 ? this.presetList[index]!.id : stableId('preset', presetName),
        name: presetName,
        text: presetText,
      }
      const next = [...this.presetList]
      if (index < 0) next.push(preset)
      else next[index] = preset
      await writePresetsAtomic(file, next)
      this.presetList.splice(0, this.presetList.length, ...next)
      return preset
    })
  }

  /**
   * Delete one trimmed preset name. Returns false when the name does not exist so the
   * HTTP route can answer 404; a successful delete is persisted before memory changes.
   */
  async deletePreset(name: unknown): Promise<boolean> {
    const presetName = presetNameFromInput(name)
    const file = this.requirePresetsFile()
    return this.serialized(async () => {
      const index = this.presetList.findIndex(preset => preset.name === presetName)
      if (index < 0) return false
      const next = this.presetList.filter((_preset, position) => position !== index)
      await writePresetsAtomic(file, next)
      this.presetList.splice(0, this.presetList.length, ...next)
      return true
    })
  }

  private requirePresetsFile(): string {
    invariant(this.presetsFile !== undefined, 'PROMPT_PRESETS_UNAVAILABLE',
      'Prompt preset storage is not configured for this library instance. The library stays read-only.', 409)
    return this.presetsFile
  }

  /** Serialize writes; a rejected operation must not poison the following one. */
  private serialized<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.writeQueue.then(operation, operation)
    this.writeQueue = result.then(() => undefined, () => undefined)
    return result
  }
}

interface MergedPromptLibrary {
  categories: PromptCategory[]
  entries: PromptEntry[]
  warnings: string[]
}

/** Merge source files using the same rules as the ComfyUI PromptLibrary loader. */
export function mergePromptLibraryFiles(files: Array<{ name: string; value: unknown }>): MergedPromptLibrary {
  const warnings: string[] = []
  const merged = new Map<string, RawPromptItem[]>()
  const master: string[] = []
  let order: string[] = []
  let baselineFile: string | undefined

  const insertCategory = (name: string): void => {
    if (order.includes(name)) return
    if (!master.includes(name)) {
      order.push(name)
      return
    }
    const masterIndex = master.indexOf(name)
    let at = order.length
    for (const later of master.slice(masterIndex + 1)) {
      const known = order.indexOf(later)
      if (known >= 0) {
        at = known
        break
      }
    }
    order.splice(at, 0, name)
  }

  for (const file of files) {
    const parsed = file.value
    if (!isRecord(parsed)) {
      warnings.push(`Prompt library file "${file.name}" must contain a JSON object; it was skipped.`)
      continue
    }
    // Compatible with both `{ order, tags }` and a bare `{ 分类: [...] }` document.
    if ('tags' in parsed && !isRecord(parsed.tags)) {
      warnings.push(`Prompt library file "${file.name}" has a non-object "tags" field; it was skipped.`)
      continue
    }
    const categoryMap = isRecord(parsed.tags) ? parsed.tags : parsed
    const fileOrder = Array.isArray(parsed.order)
      ? parsed.order.filter((value): value is string => typeof value === 'string')
      : []

    if (baselineFile === undefined) {
      // The first successfully parsed file (tags.json when present) defines category order.
      baselineFile = file.name
      master.push(...fileOrder)
      for (const [name, items] of Object.entries(categoryMap)) {
        if (Array.isArray(items)) merged.set(name, [])
      }
      order = [
        ...master.filter(name => merged.has(name)),
        ...Object.keys(categoryMap).filter(name => merged.has(name) && !master.includes(name)),
      ]
    }

    const categoryNames = [...fileOrder, ...Object.keys(categoryMap).filter(name => !fileOrder.includes(name))]
    for (const categoryName of categoryNames) {
      const items = categoryMap[categoryName]
      if (!Array.isArray(items)) continue
      if (!merged.has(categoryName)) {
        merged.set(categoryName, [])
        insertCategory(categoryName)
      }
      const list = merged.get(categoryName)!
      const seen = new Set<string>()
      for (const item of list) {
        const tag = nonEmptyString(item.t)
        if (tag !== undefined) seen.add(tag)
      }
      for (const item of items) {
        if (!isPromptItem(item)) continue
        const tag = nonEmptyString(item.t)
        // Same-category dedupe by English tag, exactly like the source loader.
        if (tag === undefined || seen.has(tag)) continue
        list.push(item)
        seen.add(tag)
      }
    }
  }

  const populated = order.filter(name => (merged.get(name)?.length ?? 0) > 0)
  // Categories whose name contains 负面 always sit together at the bottom.
  const categoryNames = [
    ...populated.filter(name => !isNegativeCategory(name)),
    ...populated.filter(name => isNegativeCategory(name)),
  ]

  const categories: PromptCategory[] = []
  const entries: PromptEntry[] = []
  for (const categoryName of categoryNames) {
    const categoryEntries: PromptEntry[] = []
    for (const item of merged.get(categoryName) ?? []) {
      const entry = normalizeItem(categoryName, item)
      if (entry !== undefined) categoryEntries.push(entry)
    }
    if (categoryEntries.length === 0) continue
    categories.push({
      id: stableId('cat', categoryName),
      label: categoryName,
      count: categoryEntries.length,
      adult: isAdultCategory(categoryName),
      negative: isNegativeCategory(categoryName),
    })
    entries.push(...categoryEntries)
  }
  return { categories, entries, warnings }
}

async function parsePresetsFile(file: string, warnings: string[]): Promise<PromptPreset[]> {
  const label = path.basename(file)
  let parsed: unknown
  try {
    parsed = JSON.parse(await readFile(file, 'utf8'))
  } catch (error) {
    const cause = (error as NodeJS.ErrnoException).code === 'ENOENT' ? 'is missing' : `could not be read: ${errorText(error)}`
    warnings.push(`Prompt presets file "${label}" ${cause}.`)
    return []
  }
  const mapping = isRecord(parsed) && isRecord(parsed.presets) ? parsed.presets : parsed
  if (!isRecord(mapping)) {
    warnings.push(`Prompt presets file "${label}" must map preset names to text; it was skipped.`)
    return []
  }
  const presets: PromptPreset[] = []
  for (const [name, text] of Object.entries(mapping)) {
    if (typeof text !== 'string' || name.trim() === '') continue
    const presetName = name.trim()
    presets.push({ id: stableId('preset', presetName), name: presetName, text })
  }
  return presets
}

/** Read the user's preset file only when it actually exists; absent means "use the baseline". */
async function loadUserPresets(presetsFile: string | undefined, warnings: string[]): Promise<PromptPreset[] | undefined> {
  if (presetsFile === undefined || !await isRegularFile(presetsFile)) return undefined
  return parsePresetsFile(presetsFile, warnings)
}

/**
 * Load the bundled snapshot. A missing/unreadable file becomes a warning instead
 * of a startup failure so one malformed category or preset file cannot take the
 * whole plugin down; the caller still always gets a usable library object.
 *
 * Personal presets come from `options.presetsFile` when it exists (the user's own
 * editable copy); otherwise the snapshot `presets.json` acts as the initial baseline.
 */
export async function loadPromptLibrary(options: LoadPromptLibraryOptions = {}): Promise<PromptLibrary> {
  const warnings: string[] = []
  const presetsFile = options.presetsFile === undefined ? undefined : path.resolve(options.presetsFile)
  const userPresets = await loadUserPresets(presetsFile, warnings)
  const snapshotPresets = (): PromptPreset[] => userPresets ?? []
  let directory: string | undefined
  if (options.directory !== undefined) {
    directory = path.resolve(options.directory)
  } else {
    directory = resolvePromptLibraryDirectory()
    if (directory === undefined) {
      return new PromptLibrary({
        entries: [],
        categories: [],
        presets: snapshotPresets(),
        warnings: [
          'Bundled prompt library snapshot directory was not found next to the plugin package.',
          ...warnings,
        ],
        ...presetsFile === undefined ? {} : { presetsFile },
      })
    }
  }

  let fileNames: string[]
  try {
    const dirents = await readdir(directory, { withFileTypes: true })
    fileNames = dirents
      .filter(dirent => dirent.isFile() && libraryFileName(dirent.name))
      .map(dirent => dirent.name)
      .sort()
  } catch (error) {
    return new PromptLibrary({
      entries: [],
      categories: [],
      presets: snapshotPresets(),
      warnings: [
        `Prompt library snapshot directory "${directory}" could not be read: ${errorText(error)}`,
        ...warnings,
      ],
      ...presetsFile === undefined ? {} : { presetsFile },
    })
  }

  if (fileNames.length === 0) {
    return new PromptLibrary({
      entries: [],
      categories: [],
      presets: snapshotPresets(),
      warnings: [
        `Prompt library snapshot directory "${directory}" contains no library JSON files.`,
        ...warnings,
      ],
      directory,
      ...presetsFile === undefined ? {} : { presetsFile },
    })
  }

  // tags.json is the order baseline and must be parsed before the rest, then the
  // remaining files follow filename order (10_xxx before 20_xxx ... 99_xxx).
  const orderedNames = fileNames.includes(PROMPT_LIBRARY_BASE_FILE)
    ? [PROMPT_LIBRARY_BASE_FILE, ...fileNames.filter(name => name !== PROMPT_LIBRARY_BASE_FILE)]
    : fileNames

  const files: Array<{ name: string; value: unknown }> = []
  for (const name of orderedNames) {
    try {
      const text = await readFile(path.join(directory, name), 'utf8')
      files.push({ name, value: JSON.parse(text) })
    } catch (error) {
      warnings.push(`Prompt library file "${name}" could not be read as JSON: ${errorText(error)}`)
    }
  }

  const merged = mergePromptLibraryFiles(files)
  const presets = userPresets ?? await parsePresetsFile(path.join(directory, PROMPT_LIBRARY_PRESETS_FILE), warnings)
  return new PromptLibrary({
    entries: merged.entries,
    categories: merged.categories,
    presets,
    warnings: [...merged.warnings, ...warnings],
    directory,
    ...presetsFile === undefined ? {} : { presetsFile },
  })
}
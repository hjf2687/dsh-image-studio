import type { ParameterField, ParameterValue } from '../shared/types.ts'

/**
 * Pure prompt-library logic shared by the create-page drawer and its tests.
 *
 * The Host owns the library snapshot and answers
 * `GET /api/prompt-library?query=&category=&offset=0&limit=60`
 * with `{ entries, total, offset, limit, categories, presets, warnings }`.
 * The library is a manual picker: every category, entry and personal preset is
 * returned and shown, with no content filtering on the Client side.
 * Everything here is side-effect free (no fetch, no DOM) so node:test can drive
 * insertion, de-duplication, exact removal and target selection directly.
 *
 * There is no automatic routing by content: a tag from the `负面`-labelled
 * categories is just a tag like any other and is inserted into whatever text the
 * user was last editing (see `PromptInsertTarget`).
 */

export const PROMPT_LIBRARY_PAGE_SIZE = 60
export const PROMPT_LIBRARY_MAX_LIMIT = 100

/**
 * Where a library click writes. The create page records the last focused
 * editable text target: the main prompt textarea (`prompt`) or one dynamic
 * text/textarea field (`param`). The drawer header shows it as
 * “插入到：主提示词 / 字段label”, and only focusing another editable text moves it —
 * clicking library buttons or typing in the drawer search never does.
 */
export type PromptInsertTarget = { kind: 'prompt' } | { kind: 'param'; key: string }

/** Stable object: the prompt textarea target, also the fallback target. */
export const PROMPT_TARGET: PromptInsertTarget = { kind: 'prompt' }

/** Target for one dynamic parameter field (only text/textarea fields qualify). */
export function paramTarget(key: string): PromptInsertTarget {
  return { kind: 'param', key }
}

/** The label shown after “插入到：”. */
export function promptTargetLabel(
  target: PromptInsertTarget,
  model: { fields?: readonly ParameterField[] } | null | undefined,
): string {
  if (target.kind === 'param') {
    const field = model?.fields?.find(item => item.key === target.key)
    if (field) return normalizePromptToken(field.label) || field.key
  }
  return '主提示词'
}

/**
 * A parameter target only survives while the current model still exposes that
 * text/textarea field. After a model switch the key may be gone (or become a
 * number/select), and the target then falls back to the main prompt — a tag must
 * never be written into a parameter the Host would reject.
 */
export function resolvePromptTarget(
  target: PromptInsertTarget | null | undefined,
  model: { fields?: readonly ParameterField[] } | null | undefined,
): PromptInsertTarget {
  if (!target || target.kind !== 'param') return PROMPT_TARGET
  const key = typeof target.key === 'string' ? target.key : ''
  if (key === '') return PROMPT_TARGET
  const field = model?.fields?.find(item => item.key === key)
  return field && isPromptTextField(field) ? target : PROMPT_TARGET
}

/** The two field types that can hold free-form prompt text. */
export function isPromptTextField(field: Pick<ParameterField, 'type'> | null | undefined): boolean {
  return field?.type === 'text' || field?.type === 'textarea'
}

/** The draft slice the target helpers read and write. */
export interface PromptTargetDraft {
  prompt: string
  params: Record<string, ParameterValue>
}

/** Current visible text of the target, including an unset parameter's displayed default. */
export function promptTargetText(
  draft: PromptTargetDraft | null | undefined,
  target: PromptInsertTarget,
  model?: { fields?: readonly ParameterField[] } | null,
): string {
  if (!draft) return ''
  if (target.kind === 'param') {
    const field = model?.fields?.find(item => item.key === target.key)
    const value = draft.params?.[target.key] ?? field?.defaultValue
    return typeof value === 'string' ? value : ''
  }
  return typeof draft.prompt === 'string' ? draft.prompt : ''
}

/** Write the target text without replacing the rest of the draft. */
export function writePromptTargetText<D extends PromptTargetDraft>(
  draft: D,
  target: PromptInsertTarget,
  text: string,
): D {
  if (target.kind === 'param' && target.key !== '') {
    return { ...draft, params: { ...draft.params, [target.key]: text } }
  }
  return { ...draft, prompt: text }
}

export interface PromptLibraryEntry {
  id: string
  category: string
  /** The original prompt tag; this is what gets inserted into the prompt. */
  tag: string
  label: string
  alias?: string
  description?: string
  lineCategory?: string
  adult: boolean
  negative: boolean
}

export interface PromptLibraryCategory {
  id: string
  label: string
  count: number
  adult: boolean
  negative: boolean
}

export interface PromptLibraryPreset {
  id: string
  name: string
  text: string
}

export interface PromptLibraryPage {
  entries: PromptLibraryEntry[]
  total: number
  offset: number
  limit: number
  categories: PromptLibraryCategory[]
  presets: PromptLibraryPreset[]
  warnings: string[]
}

export interface PromptLibraryQueryInput {
  query?: string
  category?: string
  offset?: number
  limit?: number
}

export interface NormalizedPromptLibraryQuery {
  query: string
  category: string
  offset: number
  limit: number
}

/** Commas (ASCII and full-width) separate tags in the prompt textarea. */
const TOKEN_SEPARATOR = /[,，]/

/** Trim, drop stray separators and collapse internal whitespace. */
export function normalizePromptToken(value: string): string {
  if (typeof value !== 'string') return ''
  return value
    .replace(/\s+/gu, ' ')
    .replace(/^[,，\s]+/u, '')
    .replace(/[,，\s]+$/u, '')
    .trim()
}

/** Comparison key: normalized and case-folded, so "Cat" and "cat" are one tag. */
function tokenKey(value: string): string {
  return normalizePromptToken(value).toLowerCase()
}

export function promptTokens(prompt: string): string[] {
  if (typeof prompt !== 'string' || prompt.trim() === '') return []
  return prompt.split(TOKEN_SEPARATOR).map(normalizePromptToken).filter(token => token !== '')
}

/**
 * A library entry's tag may itself contain commas ("hatsune miku, vocaloid"),
 * so one entry is treated as a *sequence* of comma tokens matched atomically.
 * A single-tag entry is simply a sequence of length one.
 */
export function tokenSequence(value: string): string[] {
  const clean = normalizePromptToken(value)
  if (clean === '') return []
  return clean.split(TOKEN_SEPARATOR).map(normalizePromptToken).filter(token => token !== '')
}

/** Comparison keys of the prompt's comma tokens, including empty ones. */
function promptKeys(prompt: string): string[] {
  if (typeof prompt !== 'string' || prompt.trim() === '') return []
  return prompt.split(TOKEN_SEPARATOR).map(tokenKey)
}

function sequenceKeysOf(value: string): string[] {
  return tokenSequence(value).map(tokenKey)
}

/**
 * Index where the whole sequence starts as consecutive, same-order tokens, or
 * -1. Consecutive matching is what keeps a multi-tag entry atomic: the entry is
 * only "present" when every one of its tokens is there in order.
 *
 * Matching runs over the raw comma parts, not over the filtered token list, so
 * the returned index can be used to drop those exact parts later.
 */
function sequenceIndex(prompt: string, value: string): number {
  const wanted = sequenceKeysOf(value)
  if (wanted.length === 0) return -1
  const keys = promptKeys(prompt)
  for (let start = 0; start + wanted.length <= keys.length; start += 1) {
    let matched = true
    for (let offset = 0; offset < wanted.length; offset += 1) {
      if (keys[start + offset] !== wanted[offset]) { matched = false; break }
    }
    if (matched) return start
  }
  return -1
}

/** Whether the prompt already contains this tag, or this whole tag sequence. */
export function hasPromptToken(prompt: string, token: string): boolean {
  return sequenceIndex(prompt, token) !== -1
}

function trimSeparators(value: string): string {
  return value.replace(/[\s,，]+$/u, '')
}

function joinTail(base: string, tail: string): string {
  return base === '' ? tail : `${base}, ${tail}`
}

/**
 * Append one tag (or one multi-token tag sequence) with the canonical `, `
 * separator.
 *
 * The whole sequence is always appended, never just the tokens that happen to
 * be missing: a prompt such as `vocaloid` (where `hatsune miku` is still absent)
 * would otherwise receive only `hatsune miku`, which is neither the original
 * sequence nor contiguous, so the entry could never read as selected and a
 * second click could never remove it again. An already present sequence is
 * still a no-op, so repeated clicks never duplicate it.
 */
export function appendPromptToken(prompt: string, token: string): string {
  const sequence = tokenSequence(token)
  if (sequence.length === 0) return prompt
  const base = typeof prompt === 'string' ? trimSeparators(prompt) : ''
  if (hasPromptToken(base, token)) return prompt
  return joinTail(base, sequence.join(', '))
}

/**
 * Remove exactly this tag / tag sequence, leaving every neighbouring tag alone.
 * Only the matched run of consecutive parts is dropped; a prompt that does not
 * contain the sequence is returned untouched.
 */
export function removePromptToken(prompt: string, token: string): string {
  if (typeof prompt !== 'string') return prompt
  const wanted = sequenceKeysOf(token)
  if (wanted.length === 0) return prompt
  const start = sequenceIndex(prompt, token)
  if (start === -1) return prompt
  const removed = new Set<number>()
  for (let offset = 0; offset < wanted.length; offset += 1) removed.add(start + offset)
  // Indices come from the same comma split, so this drops exactly the match and
  // never a neighbouring token that happens to share a value.
  return prompt
    .split(TOKEN_SEPARATOR)
    .filter((_, index) => !removed.has(index))
    .map(part => part.trim())
    .filter(part => part !== '')
    .join(', ')
}

/** One tag click: add it, or take it out when it is already present. */
export function togglePromptToken(prompt: string, token: string): { prompt: string; added: boolean } {
  if (hasPromptToken(prompt, token)) return { prompt: removePromptToken(prompt, token), added: false }
  const next = appendPromptToken(prompt, token)
  // `added` reports a real change: a partially present sequence now gets its
  // whole sequence appended, and adding nothing at all must not read as "已追加".
  return { prompt: next, added: next !== prompt }
}

/** Insert a whole preset text; presets are appended, never de-duplicated. */
export function appendPresetText(prompt: string, text: string): string {
  const clean = typeof text === 'string' ? text.trim() : ''
  if (clean === '') return prompt
  const base = typeof prompt === 'string' ? prompt.replace(/[\s,，]+$/u, '') : ''
  return base === '' ? clean : `${base}, ${clean}`
}

/**
 * Toggle one library tag (or tag sequence) inside the current target text.
 * Nothing here knows about “negative” content: the target is whatever editable
 * text the user last focused, so a negative-category tag behaves exactly like a
 * positive one and only ever lands in that target.
 */
export function toggleTargetToken<D extends PromptTargetDraft>(
  draft: D,
  target: PromptInsertTarget,
  token: string,
  model?: { fields?: readonly ParameterField[] } | null,
): { draft: D; added: boolean } {
  const current = promptTargetText(draft, target, model)
  const next = togglePromptToken(current, token)
  return { draft: writePromptTargetText(draft, target, next.prompt), added: next.added }
}

/** Append a whole preset text into the current target. */
export function appendPresetToTarget<D extends PromptTargetDraft>(
  draft: D,
  target: PromptInsertTarget,
  text: string,
  model?: { fields?: readonly ParameterField[] } | null,
): D {
  return writePromptTargetText(draft, target, appendPresetText(promptTargetText(draft, target, model), text))
}

/** The exact text inserted into the prompt for a library entry. */
export function promptEntryToken(entry: Pick<PromptLibraryEntry, 'tag' | 'label'>): string {
  const tag = normalizePromptToken(entry?.tag ?? '')
  if (tag !== '') return tag
  return normalizePromptToken(entry?.label ?? '')
}

function integer(value: unknown, fallback: number): number {
  if (typeof value === 'number' && Number.isFinite(value)) return Math.trunc(value)
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value)
    if (Number.isFinite(parsed)) return Math.trunc(parsed)
  }
  return fallback
}

export function normalizePromptLibraryQuery(input: PromptLibraryQueryInput = {}): NormalizedPromptLibraryQuery {
  const rawCategory = typeof input.category === 'string' ? input.category.trim() : ''
  return {
    query: typeof input.query === 'string' ? input.query.trim().slice(0, 200) : '',
    // '' / 'all' mean "every category"; the Host must not receive the sentinel.
    category: rawCategory === 'all' ? '' : rawCategory,
    offset: Math.max(0, integer(input.offset, 0)),
    limit: Math.min(PROMPT_LIBRARY_MAX_LIMIT, Math.max(1, integer(input.limit, PROMPT_LIBRARY_PAGE_SIZE))),
  }
}

export function promptLibrarySearchParams(input: PromptLibraryQueryInput = {}): URLSearchParams {
  const query = normalizePromptLibraryQuery(input)
  const params = new URLSearchParams()
  if (query.query !== '') params.set('query', query.query)
  if (query.category !== '') params.set('category', query.category)
  params.set('offset', String(query.offset))
  params.set('limit', String(query.limit))
  return params
}

export function promptLibraryPath(input: PromptLibraryQueryInput = {}): string {
  return `/prompt-library?${promptLibrarySearchParams(input).toString()}`
}

/** Both preset write routes live on this path: POST saves, DELETE removes. */
export const PROMPT_PRESETS_PATH = '/prompt-library/presets'
/** Host-side limits, mirrored here so the UI can refuse before a round trip. */
export const PROMPT_PRESET_NAME_MAX = 80
export const PROMPT_PRESET_TEXT_MAX = 32768

/** Trim, collapse inner whitespace and cap the length; '' means "no name". */
export function normalizePresetName(value: unknown): string {
  if (typeof value !== 'string') return ''
  return value.replace(/\s+/gu, ' ').trim().slice(0, PROMPT_PRESET_NAME_MAX)
}

/** Preset text keeps its inner line breaks; only the edges are trimmed. */
export function normalizePresetText(value: unknown): string {
  if (typeof value !== 'string') return ''
  return value.trim().slice(0, PROMPT_PRESET_TEXT_MAX)
}

/** A name can only be saved when it is non-empty after normalization. */
export function canSavePresetName(value: unknown): boolean {
  return normalizePresetName(value) !== ''
}

/** A preset can only be saved when the current target text is non-empty. */
export function canSavePresetText(value: unknown): boolean {
  return normalizePresetText(value) !== ''
}

export interface PromptPresetInput {
  name: string
  text: string
}

/** POST body for “保存当前文本为预设”. */
export function promptPresetPayload(name: string, text: string): PromptPresetInput {
  return { name: normalizePresetName(name), text: normalizePresetText(text) }
}

/** DELETE body; the Host identifies a preset by its (unique) name. */
export function promptPresetDeleteBody(name: string): { name: string } {
  return { name: normalizePresetName(name) }
}

/**
 * Read the `{ presets }` answer of both write routes. A malformed payload falls
 * back to an empty list instead of throwing after a successful write, so the UI
 * can still report the outcome and refresh on the next open.
 */
export function normalizePromptPresets(payload: unknown): PromptLibraryPreset[] {
  const record = isRecord(payload) ? payload : {}
  if (!Array.isArray(record.presets)) return []
  return record.presets.map(presetFrom).filter((item): item is PromptLibraryPreset => item !== null)
}

/**
 * Merge a write answer into the preset list the drawer already shows: the local
 * list is replaced by the Host's authoritative `{ presets }` without touching the
 * entries, categories or paging of the current view.
 */
export function replacePromptPresets(
  current: PromptLibraryPreset[],
  payload: unknown,
): PromptLibraryPreset[] {
  const next = normalizePromptPresets(payload)
  // An unreadable answer must not silently wipe the visible presets.
  return Array.isArray((payload as { presets?: unknown })?.presets) ? next : current
}

/** Keep write responses under the same name/text search as the Host's preset query. */
export function filterPromptPresetsByQuery(
  presets: readonly PromptLibraryPreset[],
  query: string,
): PromptLibraryPreset[] {
  const tokens = query.trim().toLowerCase().split(/\s+/u).filter(Boolean)
  if (tokens.length === 0) return [...presets]
  return presets.filter(preset => {
    const haystacks = [preset.name.toLowerCase(), preset.text.toLowerCase()]
    return tokens.every(token => haystacks.some(haystack => haystack.includes(token)))
  })
}

/** Case-insensitive lookup used to warn before overwriting an existing preset. */
export function findPresetByName(
  presets: readonly PromptLibraryPreset[] | null | undefined,
  name: string,
): PromptLibraryPreset | undefined {
  const wanted = presetNameKey(name)
  if (wanted === '') return undefined
  return presets?.find(preset => presetNameKey(preset.name) === wanted)
}

/**
 * Comparison key for a preset name. The Host matches preset names case-
 * insensitively, so the overwrite confirmation must use the same key.
 */
export function presetNameKey(value: unknown): string {
  return normalizePresetName(value).toLowerCase()
}

/**
 * Whether this name already exists among the presets the drawer has seen. The
 * page's `presets` list is filtered by the search query, so the visible list
 * alone would miss a clash with a preset that the query filtered out — and an
 * overwrite would then happen without confirmation.
 */
export function isKnownPresetName(names: Iterable<string> | null | undefined, name: string): boolean {
  const wanted = presetNameKey(name)
  if (wanted === '') return false
  for (const candidate of names ?? []) {
    if (candidate === wanted) return true
  }
  return false
}

/** Remember every preset name a Host page or write answer carried. */
export function collectPresetNames(
  into: Set<string>,
  presets: readonly PromptLibraryPreset[] | null | undefined,
): Set<string> {
  for (const preset of presets ?? []) {
    const key = presetNameKey(preset.name)
    if (key !== '') into.add(key)
  }
  return into
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function entryFrom(value: unknown): PromptLibraryEntry | null {
  if (!isRecord(value)) return null
  const id = text(value.id)
  const tag = text(value.tag)
  const label = text(value.label) || tag
  if (id === '' || (tag === '' && label === '')) return null
  const entry: PromptLibraryEntry = {
    id,
    category: text(value.category),
    tag,
    label,
    adult: value.adult === true,
    negative: value.negative === true,
  }
  const alias = text(value.alias)
  if (alias !== '') entry.alias = alias
  const description = text(value.description)
  if (description !== '') entry.description = description
  const lineCategory = text(value.lineCategory)
  if (lineCategory !== '') entry.lineCategory = lineCategory
  return entry
}

function categoryFrom(value: unknown): PromptLibraryCategory | null {
  if (!isRecord(value)) return null
  const id = text(value.id)
  if (id === '') return null
  return {
    id,
    label: text(value.label) || id,
    count: Math.max(0, integer(value.count, 0)),
    adult: value.adult === true,
    negative: value.negative === true,
  }
}

function presetFrom(value: unknown): PromptLibraryPreset | null {
  if (!isRecord(value)) return null
  const id = text(value.id)
  const body = typeof value.text === 'string' ? value.text : ''
  if (id === '' || body.trim() === '') return null
  return { id, name: text(value.name) || id, text: body }
}

/**
 * Defensive read of the Host page. Junk entries are dropped instead of breaking
 * the drawer, and paging numbers are clamped the same way the gallery page does.
 */
export function normalizePromptLibraryPage(
  payload: unknown,
  requested: { offset?: number; limit?: number } = {},
): PromptLibraryPage {
  const record = isRecord(payload) ? payload : {}
  const entries = Array.isArray(record.entries)
    ? record.entries.map(entryFrom).filter((entry): entry is PromptLibraryEntry => entry !== null)
    : []
  const categories = Array.isArray(record.categories)
    ? record.categories.map(categoryFrom).filter((item): item is PromptLibraryCategory => item !== null)
    : []
  const presets = Array.isArray(record.presets)
    ? record.presets.map(presetFrom).filter((item): item is PromptLibraryPreset => item !== null)
    : []
  const warnings = Array.isArray(record.warnings)
    ? record.warnings.filter((item): item is string => typeof item === 'string' && item.trim() !== '').map(item => item.trim())
    : []
  const offset = Math.max(0, integer(record.offset, requested.offset ?? 0))
  const limit = Math.min(PROMPT_LIBRARY_MAX_LIMIT, Math.max(1, integer(record.limit, requested.limit ?? PROMPT_LIBRARY_PAGE_SIZE)))
  const total = Math.max(offset + entries.length, integer(record.total, offset + entries.length))
  return { entries, total, offset, limit, categories, presets, warnings }
}

/** Append a newer page without repeating an entry id already on screen. */
export function mergePromptEntries(
  previous: readonly PromptLibraryEntry[],
  next: readonly PromptLibraryEntry[],
): PromptLibraryEntry[] {
  const seen = new Set(previous.map(entry => entry.id))
  const merged = [...previous]
  for (const entry of next) {
    if (seen.has(entry.id)) continue
    seen.add(entry.id)
    merged.push(entry)
  }
  return merged
}

export function mergePromptPresets(
  previous: readonly PromptLibraryPreset[],
  next: readonly PromptLibraryPreset[],
): PromptLibraryPreset[] {
  const seen = new Set(previous.map(preset => preset.id))
  const merged = [...previous]
  for (const preset of next) {
    if (seen.has(preset.id)) continue
    seen.add(preset.id)
    merged.push(preset)
  }
  return merged
}

export function hasMorePromptEntries(page: Pick<PromptLibraryPage, 'entries' | 'total' | 'offset'>): boolean {
  return page.offset + page.entries.length < page.total
}

/**
 * Entries and presets are two different result sets: the header must never add
 * them into one misleading number ("3 条" while the grid said "没有匹配").
 */
export interface PromptLibraryCounts {
  entries: number
  presets: number
}

export function promptLibraryCounts(
  page: { total?: unknown; presets?: readonly unknown[] } | null | undefined,
): PromptLibraryCounts {
  const entries = Math.max(0, integer(page?.total, 0))
  const presets = Math.max(0, Array.isArray(page?.presets) ? page!.presets!.length : 0)
  return { entries, presets }
}

/** Header label, e.g. `12 条词条 · 3 条预设`; the preset part is omitted at zero. */
export function promptLibraryCountLabel(counts: PromptLibraryCounts): string {
  const entries = `${counts.entries} 条词条`
  return counts.presets > 0 ? `${entries} · ${counts.presets} 条预设` : entries
}

export type PromptLibraryEmptyKind = 'library' | 'no-match' | 'presets-only'

export interface PromptLibraryEmptyState {
  kind: PromptLibraryEmptyKind
  text: string
  /** Matching personal presets, so the drawer can offer a one-click switch. */
  presetMatches: number
}

/**
 * What the empty body says. Entries and presets are searched together, so a
 * query that only hits personal presets must not be reported as "没有匹配":
 * it gets a direct way into the preset view instead.
 */
export function promptLibraryEmptyState(input: {
  appliedQuery?: string
  entries?: number
  presetMatches?: number
} = {}): PromptLibraryEmptyState {
  const appliedQuery = typeof input.appliedQuery === 'string' ? input.appliedQuery.trim() : ''
  const entries = Math.max(0, integer(input.entries, 0))
  const presetMatches = Math.max(0, integer(input.presetMatches, 0))
  const filtersActive = appliedQuery !== ''
  if (entries > 0) {
    return { kind: 'library', text: '', presetMatches }
  }
  // Only a search can turn personal presets into "the results you were after";
  // an unfiltered empty entry list is simply an empty or unsynchronized library.
  if (filtersActive && presetMatches > 0) {
    return { kind: 'presets-only', text: `用户预设中有 ${presetMatches} 条匹配`, presetMatches }
  }
  return filtersActive
    ? { kind: 'no-match', text: '没有匹配的词条，试试更短的关键词。', presetMatches }
    : { kind: 'library', text: '提示词库还没有内容，请先在 Host 同步数据。', presetMatches }
}

/** The secondary line under an entry label: the real tag that gets inserted. */
export function promptEntryTagText(entry: Pick<PromptLibraryEntry, 'tag' | 'label'>): string {
  const tag = normalizePromptToken(entry?.tag ?? '')
  if (tag === '') return ''
  return tag === normalizePromptToken(entry?.label ?? '') ? '' : tag
}

/** Full tooltip: label, alias, tag and the source note when one exists. */
export function promptEntryTitle(entry: Pick<PromptLibraryEntry, 'tag' | 'label' | 'alias' | 'description'>): string {
  const label = normalizePromptToken(entry?.label ?? '')
  const alias = normalizePromptToken(entry?.alias ?? '')
  const tag = normalizePromptToken(entry?.tag ?? '')
  const parts = [label, alias, tag].filter(part => part !== '')
  const unique = parts.filter((part, index) => parts.indexOf(part) === index)
  const description = normalizePromptToken(entry?.description ?? '')
  if (description !== '') unique.push(description)
  return unique.join('｜')
}

import { useCallback, useEffect, useRef, useState } from 'react'
import type { Dispatch, SetStateAction, UIEvent } from 'react'
import { deletePromptPreset, fetchPromptLibrary, savePromptPreset } from './api.ts'
import type { CreateDraft } from './App.tsx'
import { createSequenceGuard } from './gallery-query.ts'
import { Icon } from './icons.tsx'
import {
  PROMPT_LIBRARY_PAGE_SIZE,
  appendPresetToTarget,
  canSavePresetName,
  canSavePresetText,
  collectPresetNames,
  findPresetByName,
  filterPromptPresetsByQuery,
  hasMorePromptEntries,
  hasPromptToken,
  isKnownPresetName,
  mergePromptEntries,
  mergePromptPresets,
  normalizePresetName,
  presetNameKey,
  promptEntryTagText,
  promptEntryTitle,
  promptEntryToken,
  promptLibraryCountLabel,
  promptLibraryCounts,
  promptLibraryEmptyState,
  promptTargetLabel,
  promptTargetText,
  replacePromptPresets,
  toggleTargetToken,
} from './prompt-library.ts'
import type {
  PromptInsertTarget,
  PromptLibraryCategory,
  PromptLibraryEntry,
  PromptLibraryPreset,
} from './prompt-library.ts'
import type { ModelConfig } from '../shared/types.ts'

/** Client-side sentinel for the personal-preset chip; never sent as a category. */
const PRESETS_CATEGORY = '@presets'
/** Element id of the drawer search field, so ArrowDown can land on it. */
export const PROMPT_LIBRARY_SEARCH_ID = 'ims-prompt-library-search'

interface Props {
  /** The Host category chips come from the whole library, so they load on open. */
  open: boolean
  /** Element id the create page's toggle points at with `aria-controls`. */
  id: string
  draft: CreateDraft
  model: ModelConfig | undefined
  /** The last focused editable text: where every entry/preset click lands. */
  target: PromptInsertTarget
  /** The page's functional draft setter; the drawer never replaces the draft. */
  setDraft: Dispatch<SetStateAction<CreateDraft>>
  onClose: () => void
}

function PresetButton({ preset, busy, onInsert, onDelete }: {
  preset: PromptLibraryPreset
  busy: boolean
  onInsert: () => void
  onDelete: () => void
}) {
  return <div className="ims-library-preset">
    <button type="button" className="ims-library-preset-main" onClick={onInsert} title={preset.text}>
      <span className="ims-library-preset-head"><strong>{preset.name}</strong><span className="ims-library-badge">用户预设</span></span>
      <span className="ims-library-preset-text">{preset.text}</span>
    </button>
    <button
      type="button"
      className="ims-library-preset-delete"
      onClick={onDelete}
      disabled={busy}
      aria-label={`删除预设 ${preset.name}`}
      title="删除预设"
    ><Icon name="close" size={12} /></button>
  </div>
}

function EntryButton({ entry, selected, onToggle }: { entry: PromptLibraryEntry; selected: boolean; onToggle: () => void }) {
  const tagLine = promptEntryTagText(entry)
  const aliasLine = entry.alias !== undefined && entry.alias !== entry.label ? entry.alias : ''
  // The compact card keeps one secondary line: the inserted tag, with the alias
  // appended when the entry has one. Negative-category tags are ordinary entries
  // here and get no extra badge.
  const secondary = [tagLine, aliasLine].filter(part => part !== '').join(' · ')
  return <button type="button" className="ims-library-entry" aria-pressed={selected} title={promptEntryTitle(entry)} onClick={onToggle}>
    <span className="ims-library-entry-label">{entry.label}</span>
    {secondary !== '' && <span className="ims-library-entry-tag">{secondary}</span>}
  </button>
}

/**
 * Prompt-library drawer inside the create page's prompt card.
 *
 * Content comes from `GET /api/prompt-library` (the Host owns the snapshot), so
 * this component only holds list state: the search text, the selected category,
 * paging and the newest-request sequence guard. This is a pure manual picker:
 * every category, entry and personal preset is shown, with no content gating.
 *
 * Every click writes to the one text the user last focused — the main prompt or
 * a dynamic text/textarea parameter — and nothing here decides that by content,
 * so a tag from a `负面` category is inserted exactly like any other tag. Draft
 * writes stay functional updates so the page keeps its upload/生成 state.
 */
export function PromptLibrary({ open, id, draft, model, target, setDraft, onClose }: Props) {
  const [query, setQuery] = useState('')
  const [appliedQuery, setAppliedQuery] = useState('')
  const [category, setCategory] = useState('')
  const [entries, setEntries] = useState<PromptLibraryEntry[]>([])
  const [categories, setCategories] = useState<PromptLibraryCategory[]>([])
  const [presets, setPresets] = useState<PromptLibraryPreset[]>([])
  const [warnings, setWarnings] = useState<string[]>([])
  const [total, setTotal] = useState(0)
  const [hasMore, setHasMore] = useState(false)
  const [loading, setLoading] = useState(false)
  const [loadingMore, setLoadingMore] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  // Preset writes are their own busy channel: they must not disable the entry
  // grid or page the whole library again.
  const [presetBusy, setPresetBusy] = useState(false)
  const [presetNotice, setPresetNotice] = useState('')
  const [presetError, setPresetError] = useState('')
  // The DSH desktop webview does not implement the native prompt dialog, so
  // naming a preset happens in this inline form. It also makes the empty-target
  // case clickable: the button can explain why there is nothing to save.
  const [presetFormOpen, setPresetFormOpen] = useState(false)
  const [presetNameDraft, setPresetNameDraft] = useState('')
  const [presetOverwriteName, setPresetOverwriteName] = useState('')
  // Every response may only be applied while its token is still the newest one:
  // a slow search must not overwrite a newer category or a newer page.
  const sequence = useRef(createSequenceGuard()).current
  const appliedQueryRef = useRef(appliedQuery)
  appliedQueryRef.current = appliedQuery
  // The Host's own next offset, not the merged array length: de-duplicated pages
  // must not shift the paging cursor.
  const [nextOffset, setNextOffset] = useState(0)
  // A burst of scroll events must not start two fetches before the next render
  // clears `loadingMore`, so the re-entry guard is a ref.
  const loadingMoreRef = useRef(false)
  // Names of every preset the drawer has seen, independent of the current search.
  // The page's `presets` list is filtered by the query, so an overwrite must not
  // go unconfirmed just because the clashing preset is filtered out of the view.
  const knownPresetNames = useRef<Set<string>>(new Set()).current

  useEffect(() => {
    const timer = window.setTimeout(() => setAppliedQuery(query.trim()), 220)
    return () => window.clearTimeout(timer)
  }, [query])

  const presetsMode = category === PRESETS_CATEGORY

  const load = useCallback(async (requestOffset: number, reset: boolean) => {
    const token = sequence.issue()
    if (reset) {
      setLoading(true)
      // A superseded page must not leave the "载入更多" line behind.
      setLoadingMore(false)
    } else {
      setLoadingMore(true)
    }
    setError('')
    try {
      const result = await fetchPromptLibrary({
        query: appliedQuery,
        // The preset chip is client-side only; the Host would treat it as a category id.
        category: presetsMode ? '' : category,
        offset: requestOffset,
        limit: PROMPT_LIBRARY_PAGE_SIZE,
      })
      if (!sequence.isLatest(token)) return
      setEntries(current => reset ? result.entries : mergePromptEntries(current, result.entries))
      setPresets(current => reset ? result.presets : mergePromptPresets(current, result.presets))
      // Accumulate: a filtered page only carries matching presets.
      collectPresetNames(knownPresetNames, result.presets)
      setCategories(result.categories)
      setWarnings(result.warnings)
      setTotal(result.total)
      setNextOffset(result.offset + result.entries.length)
      setHasMore(hasMorePromptEntries(result))
    } catch (reason) {
      if (!sequence.isLatest(token)) return
      setError(reason instanceof Error ? reason.message : String(reason))
    } finally {
      if (sequence.isLatest(token)) {
        setLoading(false)
        setLoadingMore(false)
      }
    }
  }, [appliedQuery, category, presetsMode, sequence])

  /** Fetch the next Host page; the grid calls this at its bottom edge. */
  const loadMore = useCallback(() => {
    if (loadingMoreRef.current || loading || !hasMore) return
    loadingMoreRef.current = true
    void load(nextOffset, false).finally(() => { loadingMoreRef.current = false })
  }, [hasMore, load, loading, nextOffset])

  // The grid scrolls internally instead of stretching the page, so there is no
  // "show more" button: reaching the bottom loads the next page.
  const handleGridScroll = (event: UIEvent<HTMLDivElement>) => {
    const node = event.currentTarget
    if (node.scrollHeight - node.scrollTop - node.clientHeight > 48) return
    loadMore()
  }

  // Lazy: nothing is requested until the drawer is actually opened.
  useEffect(() => {
    if (!open) return
    setNextOffset(0)
    void load(0, true)
  }, [open, load])

  const targetText = promptTargetText(draft, target, model)
  const targetName = promptTargetLabel(target, model)
  const selectedOf = (entry: PromptLibraryEntry): boolean => {
    const token = promptEntryToken(entry)
    if (token === '') return false
    return hasPromptToken(targetText, token)
  }

  const toggleEntry = (entry: PromptLibraryEntry) => {
    const token = promptEntryToken(entry)
    if (token === '') return
    // `toggleTargetToken` appends exactly when the sequence is absent and removes
    // it otherwise, so this reports the real outcome — not a guess from ids.
    const willAdd = !hasPromptToken(targetText, token)
    setDraft(current => toggleTargetToken(current, target, token, model).draft)
    setNotice(willAdd ? `已插入到${targetName}：${token}` : `已从${targetName}移除：${token}`)
  }

  const insertPreset = (preset: PromptLibraryPreset) => {
    setPresetNotice('')
    setPresetError('')
    setDraft(current => appendPresetToTarget(current, target, preset.text, model))
    setNotice(`已插入预设到${targetName}：${preset.name}`)
  }

  /** Open the inline name form; refuse early when the target has no text yet. */
  const openPresetForm = () => {
    setPresetError('')
    setPresetNotice('')
    if (!canSavePresetText(targetText)) {
      setPresetError('当前插入目标还是空的，先写点内容再保存为预设。')
      return
    }
    setPresetNameDraft('')
    setPresetOverwriteName('')
    setPresetFormOpen(true)
  }

  const closePresetForm = () => {
    setPresetFormOpen(false)
    setPresetNameDraft('')
    setPresetOverwriteName('')
    setPresetError('')
  }

  /** Write the current target text under an already validated name. */
  const commitPresetSave = async (name: string) => {
    const text = targetText.trim()
    if (!canSavePresetText(text)) {
      setPresetError('当前插入目标还是空的，先写点内容再保存为预设。')
      return
    }
    setPresetBusy(true)
    setPresetError('')
    setPresetNotice('')
    try {
      // Only the preset list is refreshed from the answer; entries, categories and
      // paging stay exactly as they were, so saving mid-browse loses no place.
      const next = await savePromptPreset(name, text)
      setPresets(current => filterPromptPresetsByQuery(replacePromptPresets(current, { presets: next }), appliedQueryRef.current))
      // A saved name joins the known set even if the current filter hides it.
      collectPresetNames(knownPresetNames, next).add(presetNameKey(name))
      setPresetNotice(`已保存预设：${name}`)
      setPresetFormOpen(false)
      setPresetNameDraft('')
      setPresetOverwriteName('')
    } catch (reason) {
      setPresetError(reason instanceof Error ? reason.message : String(reason))
    } finally {
      setPresetBusy(false)
    }
  }

  /** Validate the inline name, then either save or ask about overwriting. */
  const submitPresetName = () => {
    const name = normalizePresetName(presetNameDraft)
    if (!canSavePresetName(name)) {
      setPresetError('预设名称不能为空。')
      return
    }
    // Overwriting is destructive and silent otherwise, so ask first. The check runs
    // against every preset name seen so far, not just the filtered `presets` list.
    if (findPresetByName(presets, name) || isKnownPresetName(knownPresetNames, name)) {
      setPresetOverwriteName(name)
      return
    }
    void commitPresetSave(name)
  }

  const removePreset = async (preset: PromptLibraryPreset) => {
    if (!window.confirm(`删除预设“${preset.name}”？此操作不可撤销。`)) return
    setPresetBusy(true)
    setPresetError('')
    setPresetNotice('')
    try {
      const next = await deletePromptPreset(preset.name)
      setPresets(current => filterPromptPresetsByQuery(replacePromptPresets(current, { presets: next }), appliedQueryRef.current))
      // A deleted name is no longer an overwrite risk.
      knownPresetNames.delete(presetNameKey(preset.name))
      setPresetNotice(`已删除预设：${preset.name}`)
    } catch (reason) {
      setPresetError(reason instanceof Error ? reason.message : String(reason))
    } finally {
      setPresetBusy(false)
    }
  }

  const retry = () => { void load(0, true) }
  const shownEntries = presetsMode ? [] : entries
  // Header counts stay separate: entries and presets are different result sets,
  // so one merged number would contradict an empty entries grid.
  const counts = promptLibraryCounts({ total, presets })
  const emptyState = promptLibraryEmptyState({
    appliedQuery,
    entries: shownEntries.length,
    presetMatches: presets.length,
  })
  const showPresetsHint = emptyState.kind === 'presets-only' && !presetsMode
  const presetSwitchLabel = `查看匹配的用户预设（${emptyState.presetMatches}）`

  return <section
    id={id}
    className="ims-library-drawer"
    aria-label="提示词库"
    onKeyDown={event => {
      // Escape collapses the drawer. Focus ownership stays with the create page,
      // which moves it back to the toggle in the same commit.
      if (event.key !== 'Escape') return
      event.preventDefault()
      onClose()
    }}
  >
    <div className="ims-library-toolbar">
      <label className="ims-search ims-library-search" htmlFor={PROMPT_LIBRARY_SEARCH_ID}><Icon name="search" />
        <input
          id={PROMPT_LIBRARY_SEARCH_ID}
          aria-label="搜索提示词库"
          value={query}
          autoFocus
          onChange={event => setQuery(event.target.value)}
          placeholder="中文或英文，支持别名"
        />
        {query && <button type="button" onClick={() => setQuery('')} aria-label="清空搜索"><Icon name="close" size={14} /></button>}
      </label>
      <span className="ims-gallery-total ims-library-count" aria-live="polite">{promptLibraryCountLabel(counts)}</span>
    </div>

    {/* The insertion target is visible and stable while browsing: search, chips and
        card clicks never move it, only focusing another editable text does. */}
    <p className="ims-library-target" role="status">
      <Icon name="tag" size={12} />插入到：<strong>{targetName}</strong>
      {target.kind === 'prompt' && <span className="ims-library-target-hint">点击下方词条或预设插入到主提示词</span>}
    </p>

    <div className="ims-library-chips" role="group" aria-label="提示词分类">
      <button type="button" className="ims-library-chip" aria-pressed={category === ''} onClick={() => setCategory('')}>全部</button>
      <button type="button" className="ims-library-chip" aria-pressed={presetsMode} onClick={() => setCategory(PRESETS_CATEGORY)}>用户预设
        {counts.presets > 0 && <span className="ims-library-chip-count">{counts.presets}</span>}
      </button>
      {categories.map(item => <button type="button" key={item.id} className="ims-library-chip" aria-pressed={category === item.id} onClick={() => setCategory(item.id)}>
        {item.label}<span className="ims-library-chip-count">{item.count}</span>
      </button>)}
    </div>

    {notice && <p className="ims-library-notice" role="status">{notice}</p>}

    <div className="ims-library-body" aria-busy={loading}>
      {error
        ? <div className="ims-library-state" role="alert"><Icon name="warning" /><span>{error}</span><button type="button" className="ims-button ims-secondary" onClick={retry}>重试</button></div>
        : loading && entries.length === 0 && presets.length === 0
          ? <div className="ims-library-state"><span className="ims-spinner" /><span>正在读取提示词库…</span></div>
          : presetsMode
            ? <>
              {presets.length === 0
                ? <div className="ims-library-state"><Icon name="folder" size={24} /><span>{appliedQuery ? '没有匹配的预设' : '还没有个人预设'}</span></div>
                : <div className="ims-library-presets">{presets.map(preset => <PresetButton
                  key={preset.id}
                  preset={preset}
                  busy={presetBusy}
                  onInsert={() => insertPreset(preset)}
                  onDelete={() => void removePreset(preset)}
                />)}</div>}
              {presetError && <p className="ims-library-error" role="alert">{presetError}</p>}
              {presetNotice && <p className="ims-library-notice" role="status">{presetNotice}</p>}
              {/* The target text is the preset body, so this button saves the current
                  main prompt or dynamic-field text without opening any dialog. */}
              <button type="button" className="ims-library-preset-add" disabled={presetBusy} aria-expanded={presetFormOpen} onClick={openPresetForm}>
                {presetBusy ? <span className="ims-spinner" /> : <Icon name="plus" size={13} />}保存当前文本为预设
              </button>
              {presetFormOpen && <div className="ims-library-preset-save" role="group" aria-label="保存个人预设">
                {presetOverwriteName !== ''
                  ? <>
                    <span className="ims-library-preset-confirm">已存在预设“{presetOverwriteName}”，要覆盖吗？</span>
                    <button type="button" className="ims-button ims-primary" disabled={presetBusy} onClick={() => void commitPresetSave(presetOverwriteName)}>覆盖</button>
                    <button type="button" className="ims-button ims-secondary" disabled={presetBusy} onClick={() => setPresetOverwriteName('')}>返回</button>
                  </>
                  : <>
                    <input
                      className="ims-input"
                      value={presetNameDraft}
                      onChange={event => setPresetNameDraft(event.target.value)}
                      placeholder="预设名称"
                      aria-label="预设名称"
                      autoFocus
                      onKeyDown={event => {
                        if (event.key === 'Enter') {
                          event.preventDefault()
                          event.stopPropagation()
                          submitPresetName()
                        } else if (event.key === 'Escape') {
                          event.preventDefault()
                          event.stopPropagation()
                          closePresetForm()
                        }
                      }}
                    />
                    <button type="button" className="ims-button ims-primary" disabled={presetBusy} onClick={submitPresetName}>保存</button>
                    <button type="button" className="ims-button ims-secondary" disabled={presetBusy} onClick={closePresetForm}>取消</button>
                  </>}
              </div>}
            </>
            : shownEntries.length === 0
              ? <div className="ims-library-state">
                <Icon name="tag" size={24} />
                <span>{emptyState.text}</span>
                {showPresetsHint && <button type="button" className="ims-button ims-secondary" onClick={() => setCategory(PRESETS_CATEGORY)}>
                  <Icon name="folder" size={13} />{presetSwitchLabel}
                </button>}
              </div>
              : <>
                <div
                  key={`${appliedQuery}\u0000${category}`}
                  className="ims-library-grid"
                  aria-busy={loadingMore}
                  onScroll={handleGridScroll}
                >
                  {shownEntries.map(entry => <EntryButton key={entry.id} entry={entry} selected={selectedOf(entry)} onToggle={() => toggleEntry(entry)} />)}
                </div>
                {loadingMore && <p className="ims-library-more" role="status"><span className="ims-spinner" />正在载入更多词条…</p>}
              </>}
    </div>

    {warnings.length > 0 && <p className="ims-library-warnings" title={warnings.join('\n')}><Icon name="warning" size={12} />{warnings.length} 个分类未能完整解析，其余条目不受影响。</p>}
    <button type="button" className="ims-library-collapse" onClick={onClose} aria-label="收起提示词库"><Icon name="close" size={14} />收起</button>
  </section>
}

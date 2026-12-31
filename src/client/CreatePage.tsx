import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { Dispatch, SetStateAction } from 'react'
import { api, fetchGalleryPage, jsonInit } from './api.ts'
import { DynamicField } from './DynamicField.tsx'
import { Icon } from './icons.tsx'
import { ModalLayer } from './ModalLayer.tsx'
import { PromptLibrary } from './PromptLibrary.tsx'
import { createDraftDirty } from './navigation.ts'
import { asStudioError, galleryMediaDisplay, galleryMediaKind, galleryMediaStyle, STUDIO_ERROR_TITLES, studioError, studioErrorOf } from './media.ts'
import type { StudioError } from './media.ts'
import type { CreateDraft, ClientReference, CreateSession, DraftEpoch, ReuseIntent } from './App.tsx'
import {
  createSequenceGuard, pageCount,
} from './gallery-query.ts'
import type { GalleryPageData, StudioStateSnapshot } from './gallery-query.ts'
import { useDialogFocus } from './gallery-dialog-focus.ts'
import {
  addReference, defaultsForModel, missingRequiredFields,
  referenceCapacity, referenceKey, referenceLimitText, referencedGalleryIds, resolveModel, sanitizeReferences,
  supportsReferences, validateModelParams, validateReferenceDraft,
} from './create-reuse.ts'
import {
  createUploadTracker, releaseDroppedReferences, uploadReferences,
} from './create-upload.ts'
import { PROMPT_TARGET, paramTarget, resolvePromptTarget } from './prompt-library.ts'
import type { PromptInsertTarget } from './prompt-library.ts'
import type { GalleryImage, GenerateRequest, GenerationResult, ModelConfig, ParameterValue } from '../shared/types.ts'

interface Props {
  state: StudioStateSnapshot
  draft: CreateDraft
  setDraft: Dispatch<SetStateAction<CreateDraft>>
  onGenerated: () => Promise<StudioStateSnapshot | null>
  onGoSettings: () => void
  reuseIntent: ReuseIntent | null
  /** App-owned draft epoch; a reuse rewrites the draft and must invalidate reads. */
  draftEpoch: DraftEpoch
  /** False while the create tab is hidden; a hidden page must not trap keys. */
  active: boolean
  /** Generation state lives in App so switching tabs cannot discard it. */
  session: CreateSession
  setSession: Dispatch<SetStateAction<CreateSession>>
  /** Announce a finished generation, even when the user is on another tab. */
  onFinished?: (count: number) => void
  onNavigationStateChange: (state: { dirty: boolean; generating: boolean }) => void
}

const PICKER_PAGE_SIZE = 24

function ReferenceChip({ reference, onChange, onRemove, disabled }: { reference: ClientReference; onChange: (next: ClientReference) => void; onRemove: () => void; disabled?: boolean }) {
  return <div className="ims-reference-chip">
    {reference.url ? <img src={reference.url} alt={reference.name} /> : <span className="ims-reference-placeholder"><Icon name="image" /></span>}
    <div><strong title={reference.name}>{reference.name}</strong><input aria-label={`${reference.name} 的参考用途`} value={reference.input.role ?? ''} placeholder="用途，如：人物 / 构图（可选）" disabled={disabled} onChange={event => onChange({ ...reference, input: { ...reference.input, role: event.target.value } as ClientReference['input'] })} /></div>
    <button className="ims-icon-button" onClick={onRemove} disabled={disabled} aria-label={`移除 ${reference.name}`} title="移除参考图"><Icon name="close" size={15} /></button>
  </div>
}

function GalleryPicker({ draft, modelId, capacity, active, onPick, onClose }: {
  draft: CreateDraft
  modelId: string | undefined
  capacity: number
  active: boolean
  onPick: (image: GalleryImage) => void
  onClose: () => void
}) {
  const [query, setQuery] = useState('')
  const [appliedQuery, setAppliedQuery] = useState('')
  const [onlySameModel, setOnlySameModel] = useState(true)
  const [offset, setOffset] = useState(0)
  const [page, setPage] = useState<GalleryPageData | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const dialog = useRef<HTMLElement>(null)
  const closeButton = useRef<HTMLButtonElement>(null)
  const sequence = useRef(createSequenceGuard()).current
  const used = useMemo(() => referencedGalleryIds(draft.references), [draft.references])
  useDialogFocus(true, dialog, onClose, { initialFocus: closeButton, visible: active, nativeModal: true })

  useEffect(() => {
    const timer = window.setTimeout(() => setAppliedQuery(query.trim()), 220)
    return () => window.clearTimeout(timer)
  }, [query])

  const load = useCallback(async (nextOffset: number, search: string, sameModel: boolean) => {
    const token = sequence.issue()
    setLoading(true)
    try {
      const result = await fetchGalleryPage({
        query: search,
        // The picker asks the Host for one model page instead of filtering a
        // full in-memory gallery, which no longer exists on the client.
        modelId: sameModel ? modelId : undefined,
        offset: nextOffset,
        limit: PICKER_PAGE_SIZE,
      })
      if (!sequence.isLatest(token)) return
      setPage(result)
      setError('')
    } catch (reason) {
      if (!sequence.isLatest(token)) return
      setError(reason instanceof Error ? reason.message : String(reason))
    } finally {
      if (sequence.isLatest(token)) setLoading(false)
    }
  }, [modelId, sequence])

  useEffect(() => { void load(offset, appliedQuery, onlySameModel) }, [load, offset, appliedQuery, onlySameModel])

  const images = page?.images ?? []
  const total = page?.total ?? 0
  const pages = pageCount(total, page?.limit ?? PICKER_PAGE_SIZE)
  const currentPage = Math.floor(offset / (page?.limit ?? PICKER_PAGE_SIZE)) + 1
  const full = draft.references.length >= capacity
  if (!active) return null
  return <ModalLayer><div className="ims-modal-backdrop" onMouseDown={event => event.target === event.currentTarget && onClose()}>
    <section ref={dialog} tabIndex={-1} className="ims-modal ims-gallery-picker" role="dialog" aria-modal="true" aria-labelledby="ims-picker-title" aria-describedby="ims-picker-hint">
      <header><div><h2 id="ims-picker-title">选择画廊图片</h2><p id="ims-picker-hint">已选 {draft.references.length} / {capacity}，选择后会加入本次创作的参考图。</p></div><button ref={closeButton} className="ims-icon-button" data-autofocus onClick={onClose} aria-label="关闭并返回创作"><Icon name="close" /></button></header>
      <div className="ims-gallery-toolbar ims-picker-toolbar">
        <label className="ims-search"><Icon name="search" /><input aria-label="搜索画廊图片" value={query} onChange={event => { setQuery(event.target.value); setOffset(0) }} placeholder="搜索提示词或文件名" /></label>
        <label className="ims-picker-filter"><input type="checkbox" checked={onlySameModel} onChange={event => { setOnlySameModel(event.target.checked); setOffset(0) }} />只看当前模型</label>
        <span className="ims-gallery-total" aria-live="polite">{total} 张</span>
      </div>
      <div className="ims-picker-grid" aria-busy={loading}>
        {error ? <div className="ims-picker-state" role="alert"><Icon name="warning" /><span>{error}</span><button className="ims-button ims-secondary" onClick={() => void load(offset, appliedQuery, onlySameModel)}>重试</button></div>
          : loading && images.length === 0 ? <div className="ims-picker-state"><span className="ims-spinner" /><span>正在读取画廊…</span></div>
            : images.length === 0 ? <div className="ims-picker-state"><Icon name="gallery" size={26} /><span>{appliedQuery ? '没有匹配的图片' : '画廊里还没有图片'}</span></div>
              : images.map(image => {
                const picked = used.has(image.id)
                const media = galleryMediaDisplay(image)
                return <button key={image.id} aria-pressed={picked} disabled={picked || full} title={picked ? '已在参考图中' : image.prompt || image.fileName} onClick={() => onPick(image)}>{galleryMediaKind(image) === 'video' ? <video src={media.src} muted playsInline preload="none" aria-label={image.prompt || image.fileName} /> : <img src={media.src} width={media.width} height={media.height} alt={image.prompt || image.fileName} loading="lazy" decoding="async" onError={event => { if (media.thumbnail && media.src !== image.url) { event.currentTarget.onerror = null; event.currentTarget.src = image.url } }} />}<span>{image.modelName ?? '本地图片'}{picked ? ' · 已选' : ''}</span></button>
              })}
      </div>
      <footer className="ims-picker-footer">
        <span>{full ? referenceLimitText(capacity) : `第 ${currentPage} / ${pages} 页`}</span>
        <div className="ims-picker-pager">
          <button className="ims-button ims-secondary" disabled={loading || offset <= 0} onClick={() => setOffset(Math.max(0, offset - PICKER_PAGE_SIZE))}>上一页</button>
          <button className="ims-button ims-secondary" disabled={loading || offset + images.length >= total} onClick={() => setOffset(offset + PICKER_PAGE_SIZE)}>下一页</button>
        </div>
      </footer>
    </section>
  </div></ModalLayer>
}

export function CreatePage({ state, draft, setDraft, onGenerated, onGoSettings, reuseIntent, draftEpoch, active, session, setSession, onFinished, onNavigationStateChange }: Props) {
  const { generating, error, results, advanced } = session
  const [galleryPicker, setGalleryPicker] = useState(false)
  // The prompt-library drawer is collapsible inline content, not a modal: it
  // never traps focus and never adds a main tab. It starts closed (and requests
  // nothing) so opening the studio stays one round trip.
  const [libraryOpen, setLibraryOpen] = useState(false)
  // Where a prompt-library click writes: the last focused editable text. Only the
  // prompt textarea and a dynamic text/textarea field ever set it, so browsing the
  // drawer (search box, chips, entry buttons) never moves the target. A stale
  // parameter target is resolved against the current model, which falls back to the
  // main prompt when a model switch removed that field.
  const [libraryTarget, setLibraryTarget] = useState<PromptInsertTarget>(PROMPT_TARGET)
  const libraryToggle = useRef<HTMLButtonElement>(null)
  const libraryWasOpen = useRef(false)
  // Collapsing the drawer (button or Escape) must not strand focus on a node
  // that just unmounted; the toggle that owns `aria-expanded` takes it back.
  useEffect(() => {
    if (libraryWasOpen.current && !libraryOpen) libraryToggle.current?.focus()
    libraryWasOpen.current = libraryOpen
  }, [libraryOpen])
  // Upload state is its own concern: a FileReader in flight blocks generation and
  // model switching, because either would leave a stale file in a new draft.
  const [uploading, setUploading] = useState(0)
  const [paramErrors, setParamErrors] = useState<Record<string, string>>({})
  const generatingRef = useRef(generating)
  const setGenerating = (value: boolean) => { generatingRef.current = value; setSession(current => ({ ...current, generating: value })) }
  const setError = (value: string | StudioError | undefined) => setSession(current => ({ ...current, error: value }))
  const setResults = (value: GalleryImage[]) => setSession(current => ({ ...current, results: value }))
  const setAdvanced = (value: boolean | ((previous: boolean) => boolean)) => setSession(current => ({
    ...current, advanced: typeof value === 'function' ? value(current.advanced) : value,
  }))
  const fileInput = useRef<HTMLInputElement>(null)
  const promptRef = useRef<HTMLTextAreaElement>(null)
  const epoch = draftEpoch
  const draftRef = useRef(draft)
  draftRef.current = draft
  // The synchronous half of the upload gate. `setUploading` alone only lands on
  // the next render, so Ctrl+Enter in the same tick as a file pick used to slip
  // past the guard and post a request without the reference that was loading.
  const uploads = useRef(createUploadTracker(active => setUploading(active))).current
  const models = useMemo(() => state.settings.models.filter(model => model.enabled && state.settings.providers.some(provider => provider.id === model.providerId && provider.enabled)), [state])
  const model = resolveModel(models, draft.modelId, state.settings.defaultModelId)
  // Resolved on every render: a model switch can remove the parameter field the
  // user last focused, and the target then falls back to the main prompt instead
  // of writing into a parameter that no longer exists.
  const insertTarget = resolvePromptTarget(libraryTarget, model)
  const provider = state.settings.providers.find(item => item.id === model?.providerId)
  const maxReferences = referenceCapacity(model)
  const basicFields = model?.fields.filter(field => !field.advanced) ?? []
  const advancedFields = model?.fields.filter(field => field.advanced) ?? []
  const busy = generating || uploading > 0
  useEffect(() => {
    onNavigationStateChange({ dirty: createDraftDirty(draft, defaultsForModel(model), model?.id), generating })
  }, [draft, model, generating, onNavigationStateChange])

  // The draft model can also change without the user picking one: the previous
  // model or its provider was disabled, or the default model changed in Settings.
  // That reset rewrites the parameter map and can shrink the reference capacity,
  // so it must invalidate in-flight reads exactly like a manual switch would —
  // otherwise a FileReader started under the old model appends into the new draft.
  useEffect(() => {
    if (!model || draft.modelId === model.id) return
    epoch.bump()
    const references = sanitizeReferences(model, draftRef.current.references)
    releaseDroppedReferences(draftRef.current.references, references)
    draftRef.current = { ...draftRef.current, references }
    setDraft(current => ({ ...current, modelId: model.id, params: defaultsForModel(model), references }))
  }, [model?.id, draft.modelId, setDraft, epoch])

  const updateParams = (key: string, value: ParameterValue) => {
    setParamErrors(current => { if (!(key in current)) return current; const next = { ...current }; delete next[key]; return next })
    setDraft(current => ({ ...current, params: { ...current.params, [key]: value } }))
  }
  const updateReferences = (references: ClientReference[], previous: readonly ClientReference[] = draftRef.current.references) => {
    releaseDroppedReferences(previous, references)
    setDraft(current => ({ ...current, references }))
  }

  const appendingLock = useRef(false)
  const addFiles = async (files: FileList | File[]) => {
    if (appendingLock.current) return
    appendingLock.current = true
    // Synchronous bump: this takes effect before any await, so a generate call in
    // the same event sees a busy gate.
    uploads.begin()
    const token = epoch.current()
    setError('')
    try {
      const picked = Array.from(files)
      await uploadReferences(picked, {
        isCurrent: () => epoch.is(token),
        count: () => draftRef.current.references.length,
        capacity: () => referenceCapacity(models.find(item => item.id === draftRef.current.modelId) ?? model),
        onError: message => setError(studioError('upload', message)),
        onReference: reference => {
          // Apply against the live draft so two finished reads cannot both pass
          // the capacity check. When this returns false the batch runner revokes
          // the rejected preview, so it must not be released twice here.
          const added = addReference(models.find(item => item.id === draftRef.current.modelId) ?? model, draftRef.current.references, reference)
          if (added.error) { setError(studioError('upload', added.error)); return false }
          if (!added.added) return false
          draftRef.current = { ...draftRef.current, references: added.references }
          setDraft(current => ({ ...current, references: added.references }))
          return true
        },
      })
    } finally {
      appendingLock.current = false
      // Also synchronous, for the same reason as `begin()`.
      uploads.end()
      // Removing the picked files lets the same file be chosen again later.
      if (fileInput.current) fileInput.current.value = ''
    }
  }

  const generate = async () => {
    // Read the live draft: a reference may have been added by a `setDraft` that has
    // not been committed to this render's props yet.
    const live = draftRef.current
    if (!model || !live.prompt.trim() || generatingRef.current) return
    // A pending upload would add a reference after the request snapshot.
    if (uploads.busy()) { setError(studioError('upload', '参考图片还在读取，请稍候再生成')); return }
    const issues = validateModelParams(model, live.params)
    if (issues.length > 0) {
      const errors = Object.fromEntries(issues.map(issue => [issue.key, issue.message]))
      setParamErrors(errors)
      setError(studioError('validation', issues[0]!.message))
      if (model.fields.find(field => field.key === issues[0]!.key)?.advanced) setAdvanced(true)
      requestAnimationFrame(() => requestAnimationFrame(() => Array.from(document.querySelectorAll<HTMLElement>('[data-param-key]')).find(node => node.dataset.paramKey === issues[0]!.key)?.focus()))
      return
    }
    setParamErrors({})
    const missing = missingRequiredFields(model, live.params)
    if (missing.length > 0) { setError(studioError('validation', `请填写必填参数“${missing[0]}”`)); return }
    const referenceError = validateReferenceDraft(model, live.references)
    if (referenceError) { setError(studioError('validation', referenceError)); return }
    generatingRef.current = true
    setGenerating(true); setError('')
    try {
      const params = Object.fromEntries(Object.entries(live.params).filter(([, value]) => value !== ''))
      const payload: GenerateRequest = { modelId: model.id, prompt: live.prompt.trim(), params, references: live.references.map(item => item.input), source: 'studio' }
      const result = await api<GenerationResult>('/generate', jsonInit('POST', payload))
      setResults(result.images.map(image => image.record))
      onFinished?.(result.images.length)
      // Generation has already succeeded. A failed state refresh must not turn the
      // paid result into a generation error; the gallery will refresh on entry.
      try { await onGenerated() } catch { /* Results remain visible. */ }
    } catch (reason) { setError(asStudioError(reason)) }
    finally { generatingRef.current = false; setGenerating(false) }
  }

  const chooseModel = (next: ModelConfig | undefined) => {
    if (uploads.busy()) return
    epoch.bump()
    setParamErrors({})
    // Switching to a model without reference support drops every reference; the
    // dropped upload previews must be revoked here, not leaked.
    const references = sanitizeReferences(next, draftRef.current.references)
    releaseDroppedReferences(draftRef.current.references, references)
    draftRef.current = { ...draftRef.current, references }
    setDraft(current => ({
      ...current,
      modelId: next?.id ?? current.modelId,
      params: defaultsForModel(next),
      references,
    }))
  }

  const pickGalleryImage = (image: GalleryImage) => {
    const target = models.find(item => item.id === draftRef.current.modelId) ?? model
    const reference: ClientReference = { input: { type: 'gallery', id: image.id }, name: image.fileName, url: galleryMediaDisplay(image).src }
    const added = addReference(target, draftRef.current.references, reference)
    if (added.error) { setError(studioError('validation', added.error)); return }
    draftRef.current = { ...draftRef.current, references: added.references }
    setDraft(current => ({ ...current, references: added.references }))
    setGalleryPicker(false)
  }

  // "再次创作"/"用作参考" is decided in App (it owns the draft and the enabled model
  // list), and App bumps the shared draft epoch synchronously in that click, so
  // FileReaders started under the previous draft already report "not current" by
  // the time they resolve. This page only has to bring the reused draft into
  // view: focus the prompt and scroll the editor into sight. Reconciling
  // parameters here as well would run the reference/parameter rules twice and
  // could trim a reference the plan intentionally kept.
  const appliedIntent = useRef<number>(0)
  useEffect(() => {
    if (!reuseIntent || reuseIntent.nonce === appliedIntent.current) return
    appliedIntent.current = reuseIntent.nonce
    // Belt and braces: if a reuse arrives by another route, the epoch still moves.
    epoch.bump()
    const editor = promptRef.current
    try { editor?.focus({ preventScroll: true }); editor?.scrollIntoView({ block: 'nearest' }) } catch { /* Detached. */ }
  }, [reuseIntent, epoch])

  useEffect(() => () => {
    // A late FileReader must never append into a remounted page's fresh draft.
    epoch.bump()
    releaseDroppedReferences(draftRef.current.references, [])
  }, [epoch])

  if (models.length === 0) return <div className="ims-empty ims-page-empty">
    <span className="ims-empty-art"><Icon name="create" size={38} /></span><h2>先添加一个生图模型</h2><p>每个模型拥有自己的参数表单。配置一次，就能在这里和对话中重复使用。</p><button className="ims-button ims-primary" onClick={onGoSettings}><Icon name="plus" />配置供应商与模型</button>
  </div>

  return <div className="ims-create-page">
    <section className="ims-create-grid">
      <div className="ims-editor-card">
        <div className="ims-section-heading"><div><span className="ims-eyebrow">PROMPT</span><h2>描述你想看到的画面</h2></div><span className="ims-key-hint">Ctrl + Enter 生成</span></div>
        <textarea ref={promptRef} className="ims-prompt" aria-label="生图提示词" value={draft.prompt} placeholder="一束穿过森林的晨光，薄雾在松树间流动，电影感，柔和的自然色彩……" onFocus={() => setLibraryTarget(PROMPT_TARGET)} onChange={event => setDraft(current => ({ ...current, prompt: event.target.value }))} onKeyDown={event => { if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') { event.preventDefault(); void generate() } }} />
        <div className="ims-prompt-meta"><span>提示词会原样发送；词条会插入到你最后编辑的文本。</span><span>{draft.prompt.length} 字</span></div>
        <div className="ims-library-bar">
          <button
            ref={libraryToggle}
            className="ims-library-toggle"
            aria-expanded={libraryOpen}
            aria-controls="ims-prompt-library"
            onClick={() => setLibraryOpen(open => !open)}
            onKeyDown={event => {
              if (event.key === 'Escape' && libraryOpen) {
                // Escape collapses from the toggle itself as well, so a keyboard
                // user who just focused the toggle is not stuck in the drawer.
                event.preventDefault()
                setLibraryOpen(false)
                return
              }
              if (event.key !== 'ArrowDown' || libraryOpen) return
              // Same as the search field's autoFocus: opening with ArrowDown puts
              // the caret in the drawer search box, never on the toggle itself.
              event.preventDefault()
              setLibraryOpen(true)
            }}
          >
            <Icon name={libraryOpen ? 'chevron' : 'folder'} size={14} className={libraryOpen ? 'ims-rotate-x' : ''} />
            提示词库
            <span className="ims-library-toggle-hint">{libraryOpen ? '收起词条与预设' : '词条、分类与个人预设'}</span>
          </button>
        </div>
        {libraryOpen && <PromptLibrary
          id="ims-prompt-library"
          open={libraryOpen}
          draft={draft}
          model={model}
          target={insertTarget}
          setDraft={setDraft}
          onClose={() => setLibraryOpen(false)}
        />}

        {model && supportsReferences(model) && <div className="ims-references">
          <div className="ims-subheading"><div><h3>参考图片</h3><p>{model.reference.multiple ? '可添加多张，并为每张注明用途。' : '此模型接受一张参考图。'}</p></div><span>{draft.references.length} / {maxReferences}</span></div>
          <div className="ims-reference-list">
            {draft.references.map((reference, index) => <ReferenceChip key={referenceKey(reference)} reference={reference} disabled={uploading > 0} onChange={next => updateReferences(draft.references.map((item, at) => at === index ? next : item))} onRemove={() => updateReferences(draft.references.filter((_, at) => at !== index))} />)}
          </div>
          {draft.references.length < maxReferences && <div className="ims-reference-actions">
            <input ref={fileInput} hidden type="file" accept="image/png,image/jpeg,image/webp,image/gif" multiple={model.reference.multiple} disabled={uploading > 0} onChange={event => event.target.files && void addFiles(event.target.files)} />
            <button className="ims-button ims-secondary" onClick={() => fileInput.current?.click()} disabled={uploading > 0 || generating}><Icon name="upload" />上传图片</button>
            <button className="ims-button ims-secondary" onClick={() => setGalleryPicker(true)} disabled={uploading > 0 || generating}><Icon name="gallery" />从画廊选择</button>
            {uploading > 0 && <span className="ims-reference-busy" role="status"><span className="ims-spinner" />正在读取图片…</span>}
          </div>}
          {uploading > 0 && <p className="ims-field-help">读取完成前暂时不能生成或切换模型。</p>}
        </div>}
        {model && !supportsReferences(model) && <div className="ims-references"><div className="ims-reference-blocked"><Icon name="image" size={14} />此模型只支持文生图，不接收参考图片。</div></div>}
      </div>

      <aside className="ims-params-card">
        <div className="ims-section-heading"><div><span className="ims-eyebrow">MODEL</span><h2>模型与参数</h2></div><Icon name="model" /></div>
        <div className="ims-field"><label className="ims-field-label" htmlFor="ims-model">生图模型</label><select id="ims-model" className="ims-input" value={model?.id ?? ''} disabled={uploading > 0} onChange={event => chooseModel(models.find(item => item.id === event.target.value))}>{models.map(item => <option key={item.id} value={item.id}>{state.settings.providers.find(provider => provider.id === item.providerId)?.name} / {item.name}</option>)}</select></div>
        {model && <div className="ims-model-summary"><div><strong>{model.name}</strong><span>{provider?.name}</span></div><div className="ims-capabilities"><span>文生图</span>{supportsReferences(model) && <span>{model.reference.multiple ? '多图参考' : '图生图'}</span>}</div>{model.description && <p>{model.description}</p>}</div>}
        <div className="ims-dynamic-fields">
          {basicFields.map(field => <DynamicField key={field.key} field={field} value={draft.params[field.key]} error={paramErrors[field.key]} onChange={updateParams} onFocus={() => setLibraryTarget(paramTarget(field.key))} />)}
          {model?.fields.length === 0 && <div className="ims-inline-empty"><Icon name="check" /><p>此模型没有额外参数，提示词即可开始创作。</p></div>}
          {advancedFields.length > 0 && <><button className="ims-advanced-toggle" onClick={() => setAdvanced(value => !value)} aria-expanded={advanced}><Icon name="chevron" size={14} className={advanced ? 'ims-rotate' : ''} />高级参数 <span>{advancedFields.length}</span></button>{advanced && <div className="ims-advanced-fields">{advancedFields.map(field => <DynamicField key={field.key} field={field} value={draft.params[field.key]} error={paramErrors[field.key]} onChange={updateParams} onFocus={() => setLibraryTarget(paramTarget(field.key))} />)}</div>}</>}
        </div>
        <button className="ims-button ims-primary ims-generate" disabled={!draft.prompt.trim() || busy} onClick={() => void generate()}>{generating || uploading > 0 ? <span className="ims-spinner" /> : <Icon name="sparkles" />}{generating ? '正在生成…' : uploading > 0 ? '正在读取参考图…' : '开始生成'}<span className="ims-button-shine" /></button>
        <p className="ims-generate-note">图片将自动保存到统一画廊</p>
      </aside>
    </section>

    {error && (() => { const issue = studioErrorOf(error); if (!issue) return null; return <div className="ims-alert" role="alert"><Icon name="warning" /><div><strong>{STUDIO_ERROR_TITLES[issue.kind]}</strong><p>{issue.message}</p></div><button onClick={() => setError(undefined)} aria-label="关闭错误"><Icon name="close" /></button></div> })()}

    {(generating || results.length > 0) && <section className="ims-results"><div className="ims-section-heading"><div><span className="ims-eyebrow">RESULTS</span><h2>{generating ? '灵感正在成形' : '本次生成'}</h2></div><span>{results.length > 0 ? `${results.length} 张新作品` : '请稍候'}</span></div><div className="ims-result-grid">{generating ? <div className="ims-result-skeleton"><span className="ims-spinner" /><p>模型正在绘制画面</p></div> : results.map(image => { const media = galleryMediaDisplay(image); return <figure key={image.id} className="ims-result-card"><img src={media.src} width={media.width} height={media.height} alt={image.prompt} loading="lazy" /><figcaption><span>{image.modelName}</span><time>{new Date(image.createdAt).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })}</time></figcaption></figure> })}</div></section>}

    {galleryPicker && model && <GalleryPicker draft={draft} modelId={model.id} capacity={maxReferences} active={active} onPick={pickGalleryImage} onClose={() => setGalleryPicker(false)} />}
  </div>
}

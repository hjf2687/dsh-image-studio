import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { fetchState } from './api.ts'
import { CreatePage } from './CreatePage.tsx'
import { GalleryPage } from './GalleryPage.tsx'
import { SettingsPage } from './SettingsPage.tsx'
import { Icon } from './icons.tsx'
import { createSequenceGuard, galleryTotalOf } from './gallery-query.ts'
import type { StudioStateSnapshot } from './gallery-query.ts'
import type { StudioError } from './media.ts'
import { createDraftDirty, navigationWarning } from './navigation.ts'
import { planReuse } from './create-reuse.ts'
import { createDraftEpoch, releaseDroppedReferences } from './create-upload.ts'
import type { GalleryImage, ParameterValue, ReferenceInput } from '../shared/types.ts'

export interface ClientReference {
  input: ReferenceInput
  name: string
  url?: string
}

export interface CreateDraft {
  modelId?: string
  prompt: string
  params: Record<string, ParameterValue>
  references: ClientReference[]
}

export interface ReuseIntent {
  prompt: string
  modelId?: string
  reference?: ClientReference
  nonce: number
}

type Tab = 'create' | 'gallery' | 'settings'

export interface CreateSession {
  generating: boolean
  error?: StudioError | string
  results: GalleryImage[]
  advanced: boolean
}

/** Re-exported so CreatePage's props do not need a second import path. */
export type { DraftEpoch } from './create-upload.ts'

const EMPTY_SESSION: CreateSession = { generating: false, results: [], advanced: false }

export interface NavigationState {
  dirty: boolean
  generating: boolean
}

const EMPTY_NAVIGATION: NavigationState = { dirty: false, generating: false }

export function App() {
  const [tab, setTab] = useState<Tab>('create')
  const [state, setState] = useState<StudioStateSnapshot | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [toast, setToast] = useState('')
  const [reuseIntent, setReuseIntent] = useState<ReuseIntent | null>(null)
  const [draft, setDraft] = useState<CreateDraft>({ prompt: '', params: {}, references: [] })
  // Lifted out of CreatePage: a tab switch used to unmount it, discarding the
  // in-flight generation, its results, and the error message. The Host kept
  // generating and saved the image, so the picture existed while the UI showed
  // an untouched page — the user saw paid work apparently vanish.
  const [session, setSession] = useState<CreateSession>(EMPTY_SESSION)
  const tabRef = useRef(tab)
  tabRef.current = tab
  // Responses may arrive out of order (a slow reload started before a generation
  // finished). Only the newest request may write state; older answers are dropped.
  // Deliberately no AbortController: the Host work is not cancelled, it is ignored.
  const reloadSequence = useRef(createSequenceGuard()).current
  const draftRef = useRef(draft)
  draftRef.current = draft
  // The create page's draft epoch, owned here because App is the one that can
  // rewrite the whole draft from the gallery ("再次创作"/"用作参考"). Bumping it
  // synchronously in the reuse click — not in a later effect — closes the window
  // where a FileReader started before the reuse could still append its old file
  // to the replayed draft.
  const draftEpoch = useRef(createDraftEpoch()).current
  const [createNavigation, setCreateNavigation] = useState<NavigationState>(EMPTY_NAVIGATION)
  const [settingsNavigation, setSettingsNavigation] = useState<NavigationState>(EMPTY_NAVIGATION)
  const setCreateNavigationState = useCallback((next: NavigationState) => setCreateNavigation(current => (
    current.dirty === next.dirty && current.generating === next.generating ? current : next
  )), [])
  const setSettingsNavigationState = useCallback((next: NavigationState) => setSettingsNavigation(current => (
    current.dirty === next.dirty && current.generating === next.generating ? current : next
  )), [])
  const navigation: NavigationState = {
    dirty: tab === 'settings' ? settingsNavigation.dirty : createNavigation.dirty,
    generating: createNavigation.generating,
  }

  const reload = useCallback(async () => {
    const token = reloadSequence.issue()
    try {
      setError('')
      const next = await fetchState()
      if (!reloadSequence.isLatest(token)) return null
      setState(next)
      setDraft(current => ({ ...current, modelId: current.modelId ?? next.settings.defaultModelId }))
      return next
    } catch (reason) {
      if (!reloadSequence.isLatest(token)) return null
      setError(reason instanceof Error ? reason.message : String(reason))
      return null
    } finally {
      if (reloadSequence.isLatest(token)) setLoading(false)
    }
  }, [reloadSequence])

  useEffect(() => { void reload() }, [reload])
  useEffect(() => {
    if (!navigation.dirty && !navigation.generating) return
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = '' }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [navigation.dirty, navigation.generating])
  // Switching to the gallery re-reads the Host index: an image finished while the user was on
  // another tab (or produced by a chat tool call) must appear without a manual page refresh.
  // Depends only on `tab`: including `state` would re-fire on every reload's own setState.
  const hasState = state !== null
  useEffect(() => {
    if (tab !== 'gallery' || !hasState) return
    void reload()
  }, [tab, hasState, reload])
  useEffect(() => {
    if (!toast) return
    const timer = window.setTimeout(() => setToast(''), 4200)
    return () => window.clearTimeout(timer)
  }, [toast])

  const modelCount = useMemo(() => state?.settings.models.filter(model => model.enabled).length ?? 0, [state])
  const galleryTotal = galleryTotalOf(state)
  const confirmLeave = useCallback(() => {
    const warning = navigationWarning(navigation)
    return !warning || window.confirm(warning)
  }, [navigation])
  const goTab = useCallback((next: Tab) => {
    if (next !== tabRef.current && !confirmLeave()) return
    setTab(next)
  }, [confirmLeave])
  const goSettings = useCallback(() => goTab('settings'), [goTab])

  const reuse = useCallback((image: GalleryImage, asReference: boolean) => {
    if (!confirmLeave()) return
    const models = state?.settings.models.filter(model => model.enabled
      && state.settings.providers.some(provider => provider.id === model.providerId && provider.enabled)) ?? []
    const plan = planReuse({
      models,
      image,
      asReference,
      currentModelId: draftRef.current.modelId,
      currentParams: draftRef.current.params,
      currentReferences: draftRef.current.references,
      defaultModelId: state?.settings.defaultModelId,
    })
    if (!plan.ok) { setToast(plan.error ?? '无法复用这张图片'); return }
    // Invalidate uploads started under the previous draft *before* the new draft
    // is committed. The create page shares this epoch, so its FileReaders will see
    // "not current" when they resolve and drop themselves.
    draftEpoch.bump()
    // A reuse can trim references (a model with a smaller limit) or drop every
    // upload when the target model takes no references; revoke only the dropped
    // previews so the thumbnails that survive keep working.
    releaseDroppedReferences(draftRef.current.references, plan.references)
    setReuseIntent(plan.reference
      ? { prompt: plan.prompt, modelId: plan.modelId, reference: plan.reference, nonce: Date.now() }
      : { prompt: plan.prompt, modelId: plan.modelId, nonce: Date.now() })
    setDraft(current => ({
      prompt: plan.prompt,
      modelId: plan.modelId ?? current.modelId,
      params: plan.params,
      references: plan.references,
    }))
    setTab('create')
    setToast(plan.note ?? (asReference ? '已加入创作页参考图' : '已恢复提示词与模型参数'))
  }, [state, confirmLeave, draftEpoch])

  return <main className="ims-root" aria-label="映像工坊">
    <header className="ims-header" data-window-drag>
      <div className="ims-brand">
        <span className="ims-brand-mark"><Icon name="image" size={22} /></span>
        <div><h1>映像工坊</h1><p>让想法落成画面</p></div>
      </div>
      <nav className="ims-tabs" aria-label="工坊页面">
        <button className={tab === 'create' ? 'ims-tab ims-active' : 'ims-tab'} onClick={() => goTab('create')} aria-current={tab === 'create' ? 'page' : undefined}><Icon name="create" />创作</button>
        <button className={tab === 'gallery' ? 'ims-tab ims-active' : 'ims-tab'} onClick={() => goTab('gallery')} aria-current={tab === 'gallery' ? 'page' : undefined}><Icon name="gallery" />画廊<span className="ims-tab-count" aria-hidden={galleryTotal === 0}>{galleryTotal}</span></button>
        <button className={tab === 'settings' ? 'ims-tab ims-active' : 'ims-tab'} onClick={() => goTab('settings')} aria-current={tab === 'settings' ? 'page' : undefined}><Icon name="settings" />设置</button>
      </nav>
      <div className="ims-header-status" title="已启用模型数量"><span className={modelCount > 0 ? 'ims-status-dot' : 'ims-status-dot ims-status-off'} />{modelCount} 个模型</div>
    </header>

    <div className="ims-content">
      {loading ? <div className="ims-center-state"><span className="ims-spinner" /><p>正在唤醒工坊…</p></div>
        : error && !state ? <div className="ims-center-state"><Icon name="warning" size={30} /><h2>暂时无法打开工坊</h2><p>{error}</p><button className="ims-button ims-primary" onClick={() => { setLoading(true); void reload() }}><Icon name="refresh" />重试</button></div>
          : state ? <>
            {/* All three pages stay mounted so an in-flight generation, its results, and
                any error survive tab switches. Only the active page is visible. */}
            <div className="ims-tab-panel" hidden={tab !== 'create'}>
              <CreatePage
                state={state} draft={draft} setDraft={setDraft} onGenerated={reload} onGoSettings={goSettings}
                reuseIntent={reuseIntent} draftEpoch={draftEpoch} active={tab === 'create'} session={session} setSession={setSession}
                onNavigationStateChange={setCreateNavigationState}
                onFinished={count => {
                  // Read the live tab through a ref: this callback was created in an earlier
                  // render, so a captured `tab` would report where the user *was*.
                  if (tabRef.current === 'create') return
                  setToast(`已生成 ${count} 张图片，已存入画廊`)
                }}
              />
            </div>
            <div className="ims-tab-panel" hidden={tab !== 'gallery'}>
              <GalleryPage state={state} active={tab === 'gallery'} onChanged={reload} onReuse={reuse} />
            </div>
            <div className="ims-tab-panel" hidden={tab !== 'settings'}>
              <SettingsPage state={state} onChanged={reload} notify={setToast} onNavigationStateChange={setSettingsNavigationState} />
            </div>
          </> : null}
      {error && state && <div className="ims-banner ims-error-banner" role="alert"><Icon name="warning" /><span>{error}</span><button onClick={() => void reload()}>重新加载</button></div>}
    </div>
    {toast && <div className="ims-toast" role="status"><Icon name="check" />{toast}</div>}
  </main>
}

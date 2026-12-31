import { useEffect, useMemo, useRef, useState } from 'react'
import { api, jsonInit } from './api.ts'
import { Icon } from './icons.tsx'
import { ModelEditor, ProviderEditor } from './SettingsEditors.tsx'
import {
  blockedDefaultReason,
  defaultModelCatalog,
  preferencesDirty,
  preferencesFromSettings,
  preferencesPatch,
  preferencesSignature,
  shouldConfirmSwitch,
  type PreferencesDraft,
} from './settings/draft.ts'
import type { PublicStudioState } from '../shared/types.ts'

interface Props {
  state: PublicStudioState
  onChanged: () => Promise<PublicStudioState | null>
  notify: (text: string) => void
  onNavigationStateChange: (state: { dirty: boolean; generating: boolean }) => void
}

type Selection = { kind: 'provider'; id: string } | { kind: 'model'; id: string; providerId: string } | { kind: 'new-provider' } | { kind: 'new-model'; providerId: string }

function selectionKey(selection: Selection): string {
  switch (selection.kind) {
    case 'provider': return `provider-${selection.id}`
    case 'model': return `model-${selection.id}`
    case 'new-model': return `new-model-${selection.providerId}`
    default: return 'new-provider'
  }
}

const DIRTY_SWITCH_PROMPT = '当前编辑有未保存的修改，切换后会丢失。确定切换吗？'

export function SettingsPage({ state, onChanged, notify, onNavigationStateChange }: Props) {
  const [selection, setSelection] = useState<Selection>(() => state.settings.providers[0] ? { kind: 'provider', id: state.settings.providers[0].id } : { kind: 'new-provider' })
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set(state.settings.providers.map(provider => provider.id)))
  // Preferences are edited as a sparse overlay on the Host state instead of a copy that a
  // reload overwrites. Any successful `onChanged()` (e.g. "设为默认") keeps untouched drafts.
  const signature = useMemo(() => preferencesSignature(state.settings), [state.settings.defaultModelId, state.settings.imageDirectory, state.settings.autonomy])
  const savedPrefs = useMemo(() => preferencesFromSettings(state.settings), [signature])
  const [preferenceEdits, setPreferenceEdits] = useState<Partial<PreferencesDraft>>({})
  const [moveImages, setMoveImages] = useState(true)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const saveLock = useRef(false)
  // Editor-local drafts (provider/model forms, including the JSON templates) are the part a
  // silent remount would throw away, so every navigation away from a dirty editor asks first.
  const [editorDirty, setEditorDirty] = useState(false)

  const draft: PreferencesDraft = { ...savedPrefs, ...preferenceEdits }
  const dirty = preferencesDirty(savedPrefs, draft)
  useEffect(() => {
    onNavigationStateChange({ dirty: dirty || editorDirty, generating: false })
  }, [dirty, editorDirty, onNavigationStateChange])
  const directoryChanged = draft.imageDirectory.trim() !== savedPrefs.imageDirectory
  const catalog = useMemo(() => defaultModelCatalog(state.settings), [state.settings.providers, state.settings.models])
  const storedDefault = state.settings.defaultModelId ?? ''
  const storedDefaultBlocked = blockedDefaultReason(state.settings, storedDefault)

  const editPreference = (changes: Partial<PreferencesDraft>) => setPreferenceEdits(current => ({ ...current, ...changes }))
  /** Forget the unsaved default-model choice so the live Host value applies again. */
  const clearDefaultEdit = () => setPreferenceEdits(current => {
    if (!('defaultModelId' in current)) return current
    const next = { ...current }
    delete next.defaultModelId
    return next
  })

  const guard = (next: Selection) => {
    // Re-selecting the same node is not a navigation: the editor keeps its own draft and the
    // keyed detail container must not remount, so there is nothing to confirm or change.
    if (selectionKey(next) === selectionKey(selection)) return
    if (shouldConfirmSwitch(selectionKey(selection), selectionKey(next), editorDirty) && !window.confirm(DIRTY_SWITCH_PROMPT)) return
    setEditorDirty(false)
    setSelection(next)
  }

  const savePreferences = async () => {
    if (saveLock.current) return
    const patch = preferencesPatch(savedPrefs, draft, { moveImages })
    if (Object.keys(patch).length === 0) { notify('没有需要保存的修改'); return }
    saveLock.current = true
    setSaving(true); setError('')
    try {
      const update = await api<{ movedImages?: number; previousImageDirectory?: string; notice?: string }>('/settings', jsonInit('PUT', patch))
      await onChanged()
      // Clear the overlay only after the refreshed state is in, so the form never flashes the
      // old values between the request and the reload.
      setPreferenceEdits({})
      setMoveImages(true)
      notify(update?.notice ?? '工坊偏好已保存')
    } catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)) }
    finally { saveLock.current = false; setSaving(false) }
  }

  /**
   * Set the default model with a single-field patch. This deliberately does not save the rest
   * of the form: a "set default" click must never write back (or drop) unrelated preferences
   * that the user has not saved yet.
   */
  const setDefault = async (modelId: string) => {
    if (saveLock.current) return
    saveLock.current = true
    setSaving(true); setError('')
    try {
      await api('/settings', jsonInit('PUT', { defaultModelId: modelId }))
      // This click is a deliberate action on the default-model field itself, so that one
      // field resyncs to what the Host now stores. Every other unsaved preference edit
      // (directory, AI policy) is left exactly as the user typed it.
      clearDefaultEdit()
      await onChanged()
      notify('默认模型已更新')
    } catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)) }
    finally { saveLock.current = false; setSaving(false) }
  }

  const toggle = (id: string) => setExpanded(current => { const next = new Set(current); if (next.has(id)) next.delete(id); else next.add(id); return next })
  const selectProvider = (id: string) => { guard({ kind: 'provider', id }); setExpanded(current => new Set(current).add(id)) }

  return <div className="ims-settings-page">
    <section className="ims-preferences" aria-busy={saving}>
      <div className="ims-page-heading"><div><span className="ims-eyebrow">WORKSPACE</span><h2>工坊偏好</h2><p>默认模型、统一存储位置，以及 AI 在对话中的创作方式。</p></div><button className="ims-button ims-primary" disabled={saving || !dirty || !draft.imageDirectory.trim()} onClick={() => void savePreferences()}>{saving ? <span className="ims-spinner" /> : <Icon name="check" />}{dirty ? '保存偏好' : '已保存'}</button></div>
      <div className="ims-preference-grid">
        <div className="ims-preference-card"><span className="ims-preference-icon"><Icon name="model" /></span><div className="ims-field"><label className="ims-field-label" htmlFor="ims-default-model">默认生图模型</label><select id="ims-default-model" className="ims-input" disabled={saving} value={draft.defaultModelId} onChange={event => editPreference({ defaultModelId: event.target.value })}>
          <option value="">不指定</option>
          {storedDefaultBlocked && draft.defaultModelId === storedDefault && <option value={storedDefault} disabled>（当前默认不可用：{storedDefaultBlocked}）</option>}
          {catalog.eligible.map(choice => <option key={choice.id} value={choice.id}>{choice.label}</option>)}
        </select><p className="ims-field-help">只列出启用供应商下的启用模型，与 Host 校验一致。AI 未明确选择模型时使用。</p></div></div>
        <div className="ims-preference-card"><span className="ims-preference-icon"><Icon name="folder" /></span><div className="ims-field"><label className="ims-field-label" htmlFor="ims-image-directory">统一图片目录</label><input id="ims-image-directory" className="ims-input" disabled={saving} value={draft.imageDirectory} spellCheck={false} onChange={event => editPreference({ imageDirectory: event.target.value })} /><p className="ims-field-help">所有新图片直接保存在此目录，不分散到会话文件夹。</p>{directoryChanged && <label className="ims-migrate-check"><input type="checkbox" disabled={saving} checked={moveImages} onChange={event => setMoveImages(event.target.checked)} /><span>保存时将当前画廊迁移到新目录{moveImages ? '（推荐）' : '（旧目录图片将保留）'}</span></label>}</div></div>
        <div className="ims-preference-card"><span className="ims-preference-icon"><Icon name="sparkles" /></span><div className="ims-field"><label className="ims-field-label" htmlFor="ims-autonomy">AI 创作确认方式</label><select id="ims-autonomy" className="ims-input" disabled={saving} value={draft.autonomy} onChange={event => editPreference({ autonomy: event.target.value as PreferencesDraft['autonomy'] })}><option value="smart">随心所欲 · 智能判断</option><option value="always">每次先询问</option><option value="never">完全自动 · 从不询问</option></select><p className="ims-field-help">{draft.autonomy === 'smart' ? '明确指令直接执行；主动创作且意图模糊或成本异常时，AI 可自行决定先问一句。' : draft.autonomy === 'always' ? '仅约束 AI 调用，每次实际生图前先征得你的同意；创作页的手动生成不受影响。' : 'AI 会根据对话意图直接调用，不额外确认。'}</p></div></div>
      </div>
      {catalog.ineligible.length > 0 && <p className="ims-field-help" role="note">以下模型不能设为默认：{catalog.ineligible.map(choice => `${choice.label}（${choice.blockedReason}）`).join('；')}</p>}
      {error && <div className="ims-alert" role="alert"><Icon name="warning" /><p>{error}</p></div>}
    </section>

    <section className="ims-config-workspace">
      <aside className="ims-config-tree"><div className="ims-tree-heading"><div><span className="ims-eyebrow">CONNECTIONS</span><h2>供应商与模型</h2></div><button className="ims-icon-button" onClick={() => guard({ kind: 'new-provider' })} title="添加供应商" aria-label="添加供应商"><Icon name="plus" /></button></div>
        <div className="ims-tree">
          <ul className="ims-tree-list" aria-label="供应商和模型">
          {state.settings.providers.map(provider => {
            const children = state.settings.models.filter(model => model.providerId === provider.id)
            const open = expanded.has(provider.id)
            const selectedHere = (selection.kind === 'provider' && selection.id === provider.id) || (selection.kind === 'model' && selection.providerId === provider.id) || (selection.kind === 'new-model' && selection.providerId === provider.id)
            return <li className="ims-tree-group" key={provider.id}><div className={selection.kind === 'provider' && selection.id === provider.id ? 'ims-tree-row ims-tree-selected' : 'ims-tree-row'}><button className="ims-tree-expander" onClick={() => toggle(provider.id)} aria-expanded={open} aria-label={open ? `收起 ${provider.name}` : `展开 ${provider.name}`}><Icon name="chevron" size={13} className={open ? 'ims-rotate' : ''} /></button><button className="ims-tree-label" aria-current={selection.kind === 'provider' && selection.id === provider.id ? 'page' : undefined} onClick={() => selectProvider(provider.id)}><Icon name="provider" /><span>{provider.name}</span>{selectedHere && editorDirty && <span className="ims-key-hint" title="有未保存的修改">未保存</span>}<i className={provider.enabled ? 'ims-enabled-dot' : 'ims-disabled-dot'} aria-hidden="true" /><span className="ims-sr-only">{provider.enabled ? '已启用' : '已停用'}</span></button><button className="ims-tree-add" onClick={() => { guard({ kind: 'new-model', providerId: provider.id }); setExpanded(current => new Set(current).add(provider.id)) }} title={`向 ${provider.name} 添加模型`} aria-label={`向 ${provider.name} 添加模型`}><Icon name="plus" size={14} /></button></div>
              {open && <ul className="ims-tree-children">
                {children.map(model => {
                  const blocked = !provider.enabled || !model.enabled
                  const current = selection.kind === 'model' && selection.id === model.id
                  return <li key={model.id}>
                    <button className={current ? 'ims-tree-model ims-tree-selected' : 'ims-tree-model'} aria-current={current ? 'page' : undefined} onClick={() => guard({ kind: 'model', id: model.id, providerId: provider.id })}>
                      <Icon name="model" size={15} /><span>{model.name}</span>
                      {state.settings.defaultModelId === model.id && <><Icon name="check" size={13} className="ims-default-check" /><span className="ims-sr-only">默认模型</span></>}
                      {blocked && <span className="ims-key-hint" title="停用项不能设为默认">{!provider.enabled ? '供应商停用' : '已停用'}</span>}
                      <i className={model.enabled ? 'ims-enabled-dot' : 'ims-disabled-dot'} aria-hidden="true" />
                      {!blocked && <span className="ims-sr-only">已启用</span>}
                    </button>
                  </li>
                })}
                {children.length === 0 && <li className="ims-tree-empty">还没有模型</li>}
                <li><button className="ims-tree-add-model" onClick={() => guard({ kind: 'new-model', providerId: provider.id })}><Icon name="plus" size={13} />添加模型</button></li>
              </ul>}
            </li>
          })}
          {state.settings.providers.length === 0 && <li className="ims-tree-empty-state"><Icon name="provider" size={26} /><p>从第一个供应商开始。</p></li>}
          </ul>
        </div>
        <button className="ims-button ims-secondary ims-add-provider" onClick={() => guard({ kind: 'new-provider' })}><Icon name="plus" />添加供应商</button>
        <div className="ims-tree-footnote"><Icon name="check" size={14} /><span>密钥仅保存在本机 Host<br />不会同步给浏览器或 AI</span></div>
      </aside>
      <div className="ims-config-detail" key={selectionKey(selection)}>
        {selection.kind === 'new-provider' && <ProviderEditor modelCount={0} onChanged={onChanged} onSaved={id => { setEditorDirty(false); setSelection({ kind: 'provider', id }) }} onDeleted={() => { setEditorDirty(false); setSelection({ kind: 'new-provider' }) }} notify={notify} onDirtyChange={setEditorDirty} />}
        {selection.kind === 'provider' && state.settings.providers.find(provider => provider.id === selection.id) && <ProviderEditor provider={state.settings.providers.find(provider => provider.id === selection.id)!} modelCount={state.settings.models.filter(model => model.providerId === selection.id).length} onChanged={onChanged} onSaved={id => { setEditorDirty(false); setSelection({ kind: 'provider', id }) }} onDeleted={() => { setEditorDirty(false); setSelection({ kind: 'new-provider' }) }} notify={notify} onDirtyChange={setEditorDirty} />}
        {selection.kind === 'model' && (() => { const model = state.settings.models.find(item => item.id === selection.id); if (!model) return null; const provider = state.settings.providers.find(item => item.id === model.providerId); if (!provider) return null; return <ModelEditor model={model} provider={provider} onChanged={onChanged} onSaved={id => { setEditorDirty(false); setSelection({ kind: 'model', id, providerId: model.providerId }) }} onDeleted={() => { setEditorDirty(false); setSelection({ kind: 'provider', id: provider.id }) }} onDefault={id => void setDefault(id)} notify={notify} onDirtyChange={setEditorDirty} /> })()}
        {selection.kind === 'new-model' && state.settings.providers.find(provider => provider.id === selection.providerId) && <ModelEditor provider={state.settings.providers.find(provider => provider.id === selection.providerId)!} onChanged={onChanged} onSaved={id => { setEditorDirty(false); setSelection({ kind: 'model', id, providerId: selection.providerId }) }} onDeleted={() => { setEditorDirty(false); setSelection({ kind: 'provider', id: selection.providerId }) }} onDefault={id => void setDefault(id)} notify={notify} onDirtyChange={setEditorDirty} />}
        {selection.kind === 'provider' && !state.settings.providers.some(provider => provider.id === selection.id) && <div className="ims-empty"><h2>供应商不存在</h2><p>它可能已被删除，请重新选择。</p></div>}
        {selection.kind === 'new-model' && !state.settings.providers.some(provider => provider.id === selection.providerId) && <div className="ims-empty"><h2>供应商不存在</h2><p>它可能已被删除，请重新选择。</p></div>}
        {selection.kind === 'model' && !state.settings.models.some(model => model.id === selection.id) && <div className="ims-empty"><h2>模型不存在</h2><p>它可能已被删除，请重新选择。</p></div>}
      </div>
    </section>
  </div>
}
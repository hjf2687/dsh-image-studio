import { useId, useMemo, useRef, useState } from 'react'
import { api, jsonInit } from './api.ts'
import { Icon } from './icons.tsx'
import {
  addFieldDraft,
  createUid,
  duplicateFieldKeys,
  FieldDraftParseError,
  fromFieldDrafts,
  parseNumberDefault,
  providerDeleteMessage,
  removeFieldDraft,
  setFieldOptionsText,
  toFieldDrafts,
  updateFieldDraft,
  updateFieldDefaultText,
  validateNumberConstraints,
  type FieldDraft,
} from './settings/draft.ts'
import type { ModelConfig, ParameterField, ParameterType, PublicProvider } from '../shared/types.ts'

const fieldTypes: Array<{ value: ParameterType; label: string }> = [
  { value: 'text', label: '单行文本' }, { value: 'textarea', label: '多行文本' }, { value: 'number', label: '数字' },
  { value: 'integer', label: '整数' }, { value: 'boolean', label: '开关' }, { value: 'select', label: '单选项' }, { value: 'size', label: '图片尺寸' },
]

function errorText(reason: unknown) { return reason instanceof Error ? reason.message : String(reason) }
function hasKey(value: unknown) { return typeof value === 'string' && value.length > 0 }
function cleanId(value: string) { return value.replace(/[^a-zA-Z0-9_-]/g, '-') }

type FieldChangeHandler = (changes: Partial<ParameterField> & { defaultText?: string; defaultTextError?: string }) => void
type FieldErrors = Record<string, string>

function focusField(uid: string, attribute: string) {
  requestAnimationFrame(() => document.querySelector<HTMLElement>(`[data-field-uid="${CSS.escape(uid)}"][data-field-attribute="${attribute}"]`)?.focus())
}

/** One parameter row with stable identity and explicit label/control associations. */
function FieldEditor({ draft, index, onChange, onOptionsTextChange, onRemove, disabled, errors }: {
  draft: FieldDraft
  index: number
  onChange: FieldChangeHandler
  onOptionsTextChange: (text: string) => void
  onRemove: () => void
  disabled: boolean
  errors: FieldErrors
}) {
  const [expanded, setExpanded] = useState(false)
  const hasErrors = Object.keys(errors).length > 0
  const open = expanded || hasErrors
  const generated = useId()
  const field = draft.field
  const prefix = `ims-param-${cleanId(generated)}-${cleanId(draft.uid)}`
  const id = (name: string) => `${prefix}-${name}`
  const fieldProps = (name: string) => ({ id: id(name), 'data-field-uid': draft.uid, 'data-field-attribute': name, disabled, 'aria-invalid': errors[name] ? true : undefined, 'aria-describedby': errors[name] ? id(`${name}-error`) : undefined })
  const fieldError = (name: string) => errors[name] ? <p className="ims-field-error" id={id(`${name}-error`)} role="alert">{errors[name]}</p> : null
  const numeric = field.type === 'number' || field.type === 'integer'
  const label = (name: string, text: string) => <label className="ims-field-label" htmlFor={id(name)}>{text}</label>
  return <div className="ims-parameter-editor">
    <button className="ims-parameter-summary" disabled={disabled} onClick={() => setExpanded(value => !value)} aria-expanded={open}><Icon name="chevron" className={open ? 'ims-rotate' : ''} size={14} /><span><strong>{field.label || `参数 ${index + 1}`}</strong><small>{field.apiName || '未设置 API 字段'} · {fieldTypes.find(item => item.value === field.type)?.label}{field.required ? ' · 必填' : ''}{field.advanced ? ' · 高级' : ''}</small></span><span className="ims-parameter-index">{index + 1}</span></button>
    {open && <div className="ims-parameter-body"><div className="ims-form-grid">
      <div className="ims-field">{label('label', '显示名称')}<input {...fieldProps('label')} className="ims-input" value={field.label} onChange={event => onChange({ label: event.target.value })} />{fieldError('label')}</div>
      <div className="ims-field">{label('key', '参数 key')}<input {...fieldProps('key')} className="ims-input" value={field.key} placeholder="创作页和 AI 使用" onChange={event => onChange({ key: event.target.value })} />{fieldError('key')}</div>
      <div className="ims-field">{label('apiName', 'API 字段名')}<input {...fieldProps('apiName')} className="ims-input" value={field.apiName} placeholder="发送给供应商的字段" onChange={event => onChange({ apiName: event.target.value })} />{fieldError('apiName')}</div>
      <div className="ims-field">{label('type', '控件类型')}<select {...fieldProps('type')} className="ims-input" value={field.type} onChange={event => onChange({ type: event.target.value as ParameterType })}>{fieldTypes.map(type => <option key={type.value} value={type.value}>{type.label}</option>)}</select></div>
      <div className="ims-field">{label('defaultValue', '默认值')}<input {...fieldProps('defaultValue')} className="ims-input" inputMode={numeric ? 'decimal' : undefined} value={numeric ? draft.defaultText ?? String(field.defaultValue ?? '') : String(field.defaultValue ?? '')} placeholder="留空则由接口决定" onChange={event => numeric ? onChange({ defaultText: event.target.value }) : onChange({ defaultValue: event.target.value === '' ? undefined : field.type === 'boolean' ? event.target.value === 'true' : event.target.value })} onBlur={() => {
        if (!numeric) return
        const text = draft.defaultText ?? String(field.defaultValue ?? '')
        if (text === '') { onChange({ defaultTextError: '' }); return }
        const parsed = parseNumberDefault(text, field.type as 'number' | 'integer')
        onChange({ defaultTextError: parsed.ok ? '' : parsed.message })
        if (parsed.ok) onChange({ defaultText: String(parsed.value) })
      }} />{fieldError('defaultValue')}</div>
      <div className="ims-field">{label('placeholder', '输入提示')}<input {...fieldProps('placeholder')} className="ims-input" value={field.placeholder ?? ''} onChange={event => onChange({ placeholder: event.target.value || undefined })} /></div>
      {numeric && <><div className="ims-field">{label('min', '最小值')}<input {...fieldProps('min')} className="ims-input" type="number" step={field.type === 'integer' ? 1 : 'any'} value={field.min ?? ''} onChange={event => onChange({ min: event.target.value === '' ? undefined : Number(event.target.value) })} />{fieldError('min')}</div><div className="ims-field">{label('max', '最大值')}<input {...fieldProps('max')} className="ims-input" type="number" step={field.type === 'integer' ? 1 : 'any'} value={field.max ?? ''} onChange={event => onChange({ max: event.target.value === '' ? undefined : Number(event.target.value) })} />{fieldError('max')}</div><div className="ims-field">{label('step', '步长')}<input {...fieldProps('step')} className="ims-input" type="number" min="0" step="any" value={field.step ?? ''} onChange={event => onChange({ step: event.target.value === '' ? undefined : Number(event.target.value) })} />{fieldError('step')}</div></>}
      {field.type === 'select' && <div className="ims-field ims-span-2">{label('options', '选项（每行一个：值=显示名称）')}<textarea {...fieldProps('options')} className="ims-input ims-code-input" rows={4} value={draft.optionsText} placeholder={'1024x1024=方形 1:1\n1344x768=横向 16:9'} onChange={event => onOptionsTextChange(event.target.value)} />{fieldError('options')}</div>}
      <div className="ims-field ims-span-2">{label('description', '说明')}<input {...fieldProps('description')} className="ims-input" value={field.description ?? ''} placeholder="帮助用户和 AI 理解这个参数" onChange={event => onChange({ description: event.target.value || undefined })} /></div>
      <div className="ims-field ims-inline-checks ims-span-2"><label htmlFor={id('required')}><input id={id('required')} type="checkbox" disabled={disabled} checked={field.required ?? false} onChange={event => onChange({ required: event.target.checked })} />必填参数</label><label htmlFor={id('advanced')}><input id={id('advanced')} type="checkbox" disabled={disabled} checked={field.advanced ?? false} onChange={event => onChange({ advanced: event.target.checked })} />放入高级参数</label></div>
    </div><button className="ims-button ims-danger-ghost" disabled={disabled} onClick={onRemove}><Icon name="trash" />移除此参数</button></div>}
  </div>
}

export function ProviderEditor({ provider, modelCount, onChanged, onSaved, onDeleted, notify, onDirtyChange }: {
  provider?: PublicProvider
  modelCount: number
  onChanged: () => Promise<unknown>
  onSaved: (id: string) => void
  onDeleted: () => void
  notify: (text: string) => void
  onDirtyChange?: (dirty: boolean) => void
}) {
  const generated = useId()
  const id = (name: string) => `ims-provider-${cleanId(generated)}-${name}`
  const [draft, setDraft] = useState<PublicProvider & { apiKey?: string }>(() => provider ? { ...provider, apiKey: '' } : { id: createUid('provider'), name: '', protocol: 'openai-images', baseUrl: '', enabled: true, authHeader: 'Authorization', authScheme: 'Bearer', timeoutMs: 180000, hasApiKey: false, headerNames: [], apiKey: '' })
  const [headersText, setHeadersText] = useState('')
  const [saving, setSaving] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [error, setError] = useState('')
  const saveLock = useRef(false)
  const revision = useRef(0)
  const busy = saving || deleting
  const set = (changes: Partial<typeof draft>) => { revision.current += 1; setDraft(current => ({ ...current, ...changes })) }
  const save = async () => {
    if (saveLock.current) return
    saveLock.current = true
    const submittedRevision = revision.current
    setSaving(true); setError('')
    try {
      let headers: Record<string, string> | undefined
      if (headersText.trim()) {
        const parsed = JSON.parse(headersText) as unknown
        if (!parsed || Array.isArray(parsed) || typeof parsed !== 'object' || Object.values(parsed).some(value => typeof value !== 'string')) throw new Error('自定义请求头必须是“名称: 字符串值”的 JSON 对象')
        headers = parsed as Record<string, string>
      }
      const payload: Record<string, unknown> = { id: draft.id, name: draft.name.trim(), protocol: draft.protocol, baseUrl: draft.baseUrl.trim(), enabled: draft.enabled, authHeader: draft.authHeader?.trim() || 'Authorization', authScheme: draft.authScheme ?? '', authIn: draft.authIn ?? 'header', authQueryName: draft.authQueryName?.trim() || 'token', timeoutMs: Number(draft.timeoutMs) || 180000, allowPrivateImageDownloads: Boolean(draft.allowPrivateImageDownloads) }
      if (draft.apiKey) payload.apiKey = draft.apiKey
      if (headers !== undefined) payload.headers = headers
      await api(provider ? `/providers/${encodeURIComponent(provider.id)}` : '/providers', jsonInit(provider ? 'PUT' : 'POST', payload))
      await onChanged()
      // A queued edit that raced with the request must survive the response.
      if (revision.current === submittedRevision) {
        onSaved(draft.id)
        setDraft(current => ({ ...current, apiKey: '', hasApiKey: hasKey(payload.apiKey) || current.hasApiKey }))
        setHeadersText('')
        onDirtyChange?.(false)
      }
      notify(provider ? '供应商配置已保存' : '供应商已添加')
    } catch (reason) { setError(errorText(reason)) } finally { saveLock.current = false; setSaving(false) }
  }
  const remove = async () => {
    if (saveLock.current) return
    saveLock.current = true
    setDeleting(true); setError('')
    try { await api(`/providers/${encodeURIComponent(provider!.id)}`, jsonInit('DELETE', { cascade: true })); await onChanged(); onDeleted(); notify('供应商配置及其模型已删除') }
    catch (reason) { setError(errorText(reason)); setDeleting(false); saveLock.current = false }
  }
  const fieldProps = (name: string) => ({ id: id(name), disabled: busy })
  return <div className="ims-settings-editor" aria-busy={busy}>
    <div className="ims-editor-heading"><div><span className="ims-eyebrow">PROVIDER</span><h2>{provider ? '供应商配置' : '添加供应商'}</h2><p>供应商负责连接与鉴权，具体请求参数由其模型分别定义。</p></div><span className="ims-editor-icon"><Icon name="provider" /></span></div>
    <div className="ims-form-grid">
      <div className="ims-field"><label className="ims-field-label" htmlFor={id('name')}>显示名称<span className="ims-required">*</span></label><input {...fieldProps('name')} className="ims-input" value={draft.name} placeholder="例如：我的生图服务" onChange={event => { set({ name: event.target.value }); onDirtyChange?.(true) }} /></div>
      <div className="ims-field"><label className="ims-field-label" htmlFor={id('protocol')}>接口协议</label><select {...fieldProps('protocol')} className="ims-input" value={draft.protocol} onChange={event => { set({ protocol: event.target.value as PublicProvider['protocol'] }); onDirtyChange?.(true) }}><option value="openai-images">OpenAI Images 兼容</option><option value="http-template">通用 HTTP 模板</option></select><p className="ims-field-help">无法兼容的接口可用模板描述请求与响应。</p></div>
      <div className="ims-field ims-span-2"><label className="ims-field-label" htmlFor={id('baseUrl')}>基础地址<span className="ims-required">*</span></label><input {...fieldProps('baseUrl')} className="ims-input" type="url" value={draft.baseUrl} placeholder="https://example.com/v1" onChange={event => { set({ baseUrl: event.target.value }); onDirtyChange?.(true) }} /><p className="ims-field-help">模型中的 `/images/generations` 等路径会拼接到此地址。</p></div>
      <div className="ims-field ims-span-2"><label className="ims-field-label" htmlFor={id('apiKey')}>API 密钥</label><input {...fieldProps('apiKey')} className="ims-input" type="password" autoComplete="new-password" value={draft.apiKey} placeholder={draft.hasApiKey ? '已保存密钥；留空保持不变' : '输入密钥，仅保存在 Host 本地'} onChange={event => { set({ apiKey: event.target.value }); onDirtyChange?.(true) }} /><p className="ims-field-help"><Icon name="check" size={13} />密钥不会回传到此页面，也不会出现在日志与模型目录中。</p></div>
      <div className="ims-field"><label className="ims-field-label" htmlFor={id('authIn')}>鉴权位置</label><select {...fieldProps('authIn')} className="ims-input" value={draft.authIn ?? 'header'} onChange={event => { set({ authIn: event.target.value as 'header' | 'query' }); onDirtyChange?.(true) }}><option value="header">HTTP 请求头</option><option value="query">URL 查询参数</option></select></div>
      {(draft.authIn ?? 'header') === 'header' ? <><div className="ims-field"><label className="ims-field-label" htmlFor={id('authHeader')}>鉴权请求头</label><input {...fieldProps('authHeader')} className="ims-input" value={draft.authHeader ?? ''} placeholder="Authorization" onChange={event => { set({ authHeader: event.target.value }); onDirtyChange?.(true) }} /></div><div className="ims-field"><label className="ims-field-label" htmlFor={id('authScheme')}>密钥前缀</label><input {...fieldProps('authScheme')} className="ims-input" value={draft.authScheme ?? ''} placeholder="Bearer；不需要则留空" onChange={event => { set({ authScheme: event.target.value }); onDirtyChange?.(true) }} /></div></> : <div className="ims-field"><label className="ims-field-label" htmlFor={id('authQueryName')}>密钥查询参数名</label><input {...fieldProps('authQueryName')} className="ims-input" value={draft.authQueryName ?? ''} placeholder="token" onChange={event => { set({ authQueryName: event.target.value }); onDirtyChange?.(true) }} /><p className="ims-field-help">查询串可能进入上游访问日志，请仅在接口要求时使用。</p></div>}
      <div className="ims-field"><label className="ims-field-label" htmlFor={id('timeoutMs')}>请求超时（毫秒）</label><input {...fieldProps('timeoutMs')} className="ims-input" type="number" min={1000} step={1000} value={draft.timeoutMs ?? 180000} onChange={event => { set({ timeoutMs: Number(event.target.value) }); onDirtyChange?.(true) }} /></div>
      <div className="ims-field ims-switch-field"><label className="ims-field-label" htmlFor={id('enabled')}>启用供应商</label><label className="ims-switch" htmlFor={id('enabled')}><input id={id('enabled')} type="checkbox" disabled={busy} checked={draft.enabled} onChange={event => { set({ enabled: event.target.checked }); onDirtyChange?.(true) }} /><span className="ims-switch-track"><span /></span><span>{draft.enabled ? '已启用' : '已停用'}</span></label></div>
      <div className="ims-field ims-span-2"><label className="ims-migrate-check" htmlFor={id('allowPrivateImageDownloads')}><input id={id('allowPrivateImageDownloads')} type="checkbox" disabled={busy} checked={draft.allowPrivateImageDownloads ?? false} onChange={event => { set({ allowPrivateImageDownloads: event.target.checked }); onDirtyChange?.(true) }} /><span>允许供应商返回的图片 URL 指向本机或内网地址。仅在信任该供应商或明确使用本地服务时开启；默认拦截，并逐跳检查重定向。</span></label></div>
      <div className="ims-field ims-span-2"><label className="ims-field-label" htmlFor={id('headers')}>自定义请求头（可选）</label><textarea {...fieldProps('headers')} className="ims-input ims-code-input" rows={3} value={headersText} placeholder={draft.headerNames.length ? `已有：${draft.headerNames.join('、')}。输入新 JSON 将整体替换；留空保持不变。` : '{"X-Client":"ImageStudio"}'} onChange={event => { revision.current += 1; setHeadersText(event.target.value); onDirtyChange?.(true) }} /><p className="ims-field-help">此区域也是只写；输入空对象 `{}` 可清除已有自定义请求头。</p></div>
    </div>
    {error && <div className="ims-alert" role="alert"><Icon name="warning" /><p>{error}</p></div>}
    <div className="ims-editor-footer"><button className="ims-button ims-primary" disabled={busy || !draft.name.trim() || !draft.baseUrl.trim()} onClick={() => void save()}>{saving ? <span className="ims-spinner" /> : <Icon name="check" />}{provider ? '保存供应商' : '添加供应商'}</button>{provider && <button className="ims-button ims-danger-ghost" disabled={busy} onClick={() => { if (window.confirm(providerDeleteMessage(provider.name, modelCount))) void remove() }}><Icon name="trash" />删除供应商</button>}</div>
  </div>
}

export function ModelEditor({ model, provider, onChanged, onSaved, onDeleted, onDefault, notify, onDirtyChange }: {
  model?: ModelConfig
  provider: PublicProvider
  onChanged: () => Promise<unknown>
  onSaved: (id: string) => void
  onDeleted: () => void
  onDefault: (id: string) => void
  notify: (text: string) => void
  onDirtyChange?: (dirty: boolean) => void
}) {
  const generated = useId()
  const prefix = `ims-model-${cleanId(generated)}`
  const id = (name: string) => `${prefix}-${name}`
  const [draft, setDraft] = useState<ModelConfig>(() => model ? structuredClone(model) : { id: createUid('model'), providerId: provider.id, name: '', remoteName: '', enabled: true, description: '', endpoint: provider.protocol === 'openai-images' ? '/images/generations' : '', method: 'POST', fields: [], reference: { mode: 'none', field: 'image', multiple: true, maxImages: 16, editEndpoint: '' }, bodyTemplate: undefined, response: { imagesPath: 'data', urlPath: 'url', base64Path: 'b64_json' } })
  const [fieldDrafts, setFieldDrafts] = useState<FieldDraft[]>(() => toFieldDrafts(model?.fields))
  const [templateText, setTemplateText] = useState(model?.bodyTemplate === undefined ? '' : JSON.stringify(model.bodyTemplate, null, 2))
  const [pollingText, setPollingText] = useState(model?.polling === undefined ? '' : JSON.stringify(model.polling, null, 2))
  const [saving, setSaving] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [error, setError] = useState('')
  const [modelFieldErrors, setModelFieldErrors] = useState<Record<string, string>>({})
  const [fieldErrors, setFieldErrors] = useState<Record<string, FieldErrors>>({})
  const saveLock = useRef(false)
  const revision = useRef(0)
  const busy = saving || deleting
  const duplicateKeys = useMemo(() => duplicateFieldKeys(fieldDrafts), [fieldDrafts])
  const touch = () => { revision.current += 1; onDirtyChange?.(true) }
  const set = (changes: Partial<ModelConfig>) => { setDraft(current => ({ ...current, ...changes })); touch() }
  const setFields = (update: (current: FieldDraft[]) => FieldDraft[]) => { setFieldDrafts(update); touch() }
  const save = async () => {
    if (saveLock.current) return
    saveLock.current = true
    const submittedRevision = revision.current
    setSaving(true); setError(''); setFieldErrors({}); setModelFieldErrors({})
    try {
      let bodyTemplate: unknown = null
      let polling: unknown = null
      if (templateText.trim()) bodyTemplate = JSON.parse(templateText)
      if (pollingText.trim()) polling = JSON.parse(pollingText)
      let fields: ParameterField[]
      try { fields = fromFieldDrafts(fieldDrafts) }
      catch (reason) {
        if (reason instanceof FieldDraftParseError) {
          const errors: Record<string, FieldErrors> = {}
          for (const issue of reason.errors) { errors[issue.uid] = { defaultValue: issue.message }; focusField(issue.uid, 'defaultValue') }
          setFieldErrors(errors)
          throw new Error(reason.message)
        }
        throw reason
      }
      if (fields.some(field => !field.key.trim() || !field.apiName.trim() || !field.label.trim())) throw new Error('每个参数都需要 key、API 字段名和显示名称')
      if (duplicateKeys.length > 0) throw new Error('参数 key 不能重复')
      const issues = validateNumberConstraints(fields, fieldDrafts)
      if (issues.length > 0) {
        const errors: Record<string, FieldErrors> = {}
        for (const issue of issues) {
          if (!issue.uid) continue
          errors[issue.uid] = { ...errors[issue.uid], [issue.attribute]: issue.message }
          focusField(issue.uid, issue.attribute)
        }
        setFieldErrors(errors)
        throw new Error(issues.map(issue => `${issue.label || issue.key}：${issue.message}`).join('；'))
      }
      const payload = { ...draft, name: draft.name.trim(), remoteName: draft.remoteName.trim(), bodyTemplate, polling, fields: fields.map(field => field.type === 'select' && !field.options?.length ? { ...field, options: [] } : field) }
      await api(model ? `/models/${encodeURIComponent(model.id)}` : '/models', jsonInit(model ? 'PUT' : 'POST', payload))
      await onChanged()
      if (revision.current === submittedRevision) { onSaved(draft.id); onDirtyChange?.(false) }
      notify(model ? '模型配置已保存' : '模型已添加')
    } catch (reason) { setError(errorText(reason)) } finally { saveLock.current = false; setSaving(false) }
  }
  const remove = async () => {
    if (saveLock.current) return
    saveLock.current = true
    setDeleting(true); setError('')
    try { await api(`/models/${encodeURIComponent(model!.id)}`, jsonInit('DELETE')); await onChanged(); onDeleted(); notify('模型配置已删除') }
    catch (reason) { setError(errorText(reason)); setDeleting(false); saveLock.current = false }
  }
  const fieldProps = (name: string) => ({ id: id(name), disabled: busy, 'aria-invalid': modelFieldErrors[name] ? true : undefined, 'aria-describedby': modelFieldErrors[name] ? id(`${name}-error`) : undefined })
  const label = (name: string, text: string) => <label className="ims-field-label" htmlFor={id(name)}>{text}</label>
  const fieldError = (name: string) => {
    const message = modelFieldErrors[name]
    return message ? <p className="ims-field-error" id={id(`${name}-error`)} role="alert">{message}</p> : null
  }
  return <div className="ims-settings-editor" aria-busy={busy}>
    <div className="ims-editor-heading"><div><span className="ims-eyebrow">MODEL · {provider.name}</span><h2>{model ? '模型配置' : '添加模型'}</h2><p>这里定义的参数，会自动出现在创作页和 AI 的模型目录里。</p></div><span className="ims-editor-icon"><Icon name="model" /></span></div>
    <section className="ims-config-section"><h3>基本信息</h3><div className="ims-form-grid">
      <div className="ims-field">{label('name', '显示名称')}<span className="ims-required">*</span><input {...fieldProps('name')} className="ims-input" value={draft.name} placeholder="例如：高质量动漫模型" onChange={event => set({ name: event.target.value })} />{fieldError('name')}</div>
      <div className="ims-field">{label('remoteName', '接口模型 ID')}<span className="ims-required">*</span><input {...fieldProps('remoteName')} className="ims-input" value={draft.remoteName} placeholder="发送给供应商的 model" onChange={event => set({ remoteName: event.target.value })} />{fieldError('remoteName')}</div>
      <div className="ims-field">{label('endpoint', '请求路径')}<input {...fieldProps('endpoint')} className="ims-input" value={draft.endpoint ?? ''} placeholder={provider.protocol === 'openai-images' ? '/images/generations' : '/image/task'} onChange={event => set({ endpoint: event.target.value })} /></div>
      <div className="ims-field">{label('method', '请求方式')}<select {...fieldProps('method')} className="ims-input" value={draft.method ?? 'POST'} onChange={event => set({ method: event.target.value as 'POST' | 'PUT' | 'GET' })}><option value="POST">POST</option><option value="PUT">PUT</option><option value="GET">GET（查询参数）</option></select></div>
      <div className="ims-field">{label('promptField', '提示词字段名')}<input {...fieldProps('promptField')} className="ims-input" value={draft.promptField ?? ''} placeholder="prompt；NAI 可用 tag" onChange={event => set({ promptField: event.target.value || undefined })} /></div>
      <div className="ims-field">{label('modelField', '模型 ID 字段名')}<input {...fieldProps('modelField')} className="ims-input" value={draft.modelField ?? ''} placeholder="model" onChange={event => set({ modelField: event.target.value || undefined })} /></div>
      <div className="ims-field ims-span-2">{label('description', '模型说明')}<textarea {...fieldProps('description')} className="ims-input" rows={2} value={draft.description ?? ''} placeholder="擅长风格、使用建议等（AI 也会看到）" onChange={event => set({ description: event.target.value })} /></div>
      <div className="ims-field ims-switch-field">{label('enabled', '启用模型')}<label className="ims-switch" htmlFor={id('enabled')}><input id={id('enabled')} type="checkbox" disabled={busy} checked={draft.enabled} onChange={event => set({ enabled: event.target.checked })} /><span className="ims-switch-track"><span /></span><span>{draft.enabled ? '已启用' : '已停用'}</span></label></div>
    </div></section>

    <section className="ims-config-section"><div className="ims-config-title"><div><h3>参考图输入</h3><p>决定图生图与参考生图如何编码并传给接口。</p></div></div><div className="ims-form-grid">
      <div className="ims-field">{label('referenceMode', '输入方式')}<select {...fieldProps('referenceMode')} className="ims-input" value={draft.reference.mode} onChange={event => set({ reference: { ...draft.reference, mode: event.target.value as ModelConfig['reference']['mode'] } })}><option value="none">不支持参考图</option><option value="data-url">JSON · Data URL</option><option value="base64">JSON · 纯 Base64</option><option value="image-url-objects">JSON · image_url 对象数组</option><option value="multipart">Multipart 文件上传</option></select></div>
      {draft.reference.mode !== 'none' && <><div className="ims-field">{label('referenceField', '图片字段名')}<input {...fieldProps('referenceField')} className="ims-input" value={draft.reference.field ?? ''} placeholder="image" onChange={event => set({ reference: { ...draft.reference, field: event.target.value } })} /></div><div className="ims-field">{label('editEndpoint', '图生图请求路径（可选）')}<input {...fieldProps('editEndpoint')} className="ims-input" value={draft.reference.editEndpoint ?? ''} placeholder="留空沿用生成路径；分端点则填 /images/edits" onChange={event => set({ reference: { ...draft.reference, editEndpoint: event.target.value } })} /></div><div className="ims-field ims-switch-field">{label('multiple', '多参考图')}<label className="ims-switch" htmlFor={id('multiple')}><input id={id('multiple')} type="checkbox" disabled={busy} checked={draft.reference.multiple ?? false} onChange={event => { const multiple = event.target.checked; set({ reference: { ...draft.reference, multiple, maxImages: multiple ? Math.max(2, draft.reference.maxImages ?? 16) : 1 } }) }} /><span className="ims-switch-track"><span /></span><span>{draft.reference.multiple ? '允许多张' : '仅一张'}</span></label></div><div className="ims-field">{label('maxImages', '最多参考图')}<input {...fieldProps('maxImages')} className="ims-input" type="number" min={draft.reference.multiple ? 2 : 1} max={20} disabled={busy || !draft.reference.multiple} value={draft.reference.maxImages ?? (draft.reference.multiple ? 16 : 1)} onChange={event => set({ reference: { ...draft.reference, maxImages: Number(event.target.value) } })} /></div></>}
    </div></section>

    <section className="ims-config-section"><div className="ims-config-title"><div><h3>模型参数</h3><p>不固定任何采样、尺寸或质量参数；请按此模型的真实接口逐项添加。</p></div><button className="ims-button ims-secondary" disabled={busy} onClick={() => setFields(current => addFieldDraft(current))}><Icon name="plus" />添加参数</button></div><div className="ims-parameter-list">{fieldDrafts.length === 0 ? <div className="ims-inline-empty"><Icon name="model" /><p>还没有额外参数。点击“添加参数”定义第一个。</p></div> : fieldDrafts.map((fieldDraft, index) => <FieldEditor key={fieldDraft.uid} draft={fieldDraft} index={index} disabled={busy} errors={fieldErrors[fieldDraft.uid] ?? {}} onChange={changes => {
      if ('defaultText' in changes || 'defaultTextError' in changes) {
        const text = (changes as { defaultText?: string }).defaultText
        const defaultTextError = (changes as { defaultTextError?: string }).defaultTextError
        setFieldDrafts(current => updateFieldDefaultText(current, fieldDraft.uid, text ?? current.find(item => item.uid === fieldDraft.uid)!.defaultText ?? ''))
        setFieldErrors(current => {
          const next = { ...current }
          const row = { ...next[fieldDraft.uid] }
          if (defaultTextError) row.defaultValue = defaultTextError
          else delete row.defaultValue
          if (Object.keys(row).length) next[fieldDraft.uid] = row
          else delete next[fieldDraft.uid]
          return next
        })
        if (text !== undefined) touch()
        return
      }
      setFieldDrafts(current => updateFieldDraft(current, fieldDraft.uid, changes))
      setFieldErrors(current => { const next = { ...current }; if (next[fieldDraft.uid]) { const row = { ...next[fieldDraft.uid] }; for (const name of Object.keys(changes)) delete row[name]; if (Object.keys(row).length) next[fieldDraft.uid] = row; else delete next[fieldDraft.uid] } return next })
      touch()
    }} onOptionsTextChange={text => { setFields(current => setFieldOptionsText(current, fieldDraft.uid, text)) }} onRemove={() => { setFields(current => removeFieldDraft(current, fieldDraft.uid)); setFieldErrors(current => { const next = { ...current }; delete next[fieldDraft.uid]; return next }) }} />)}</div>{duplicateKeys.length > 0 && <p className="ims-field-help" role="alert">参数 key 重复：{duplicateKeys.join('、')}，保存前需要改成唯一值。</p>}</section>

    {provider.protocol === 'http-template' && <section className="ims-config-section"><h3>HTTP 请求与响应映射</h3><div className="ims-form-grid">
      <div className="ims-field ims-span-2">{label('bodyTemplate', '请求体模板（JSON）')}<textarea {...fieldProps('bodyTemplate')} className="ims-input ims-code-input" rows={7} value={templateText} placeholder={'{\n  "model": "{{model}}",\n  "prompt": "{{prompt}}",\n  "image": "{{reference}}",\n  "size": "{{param:size}}"\n}'} onChange={event => { revision.current += 1; setTemplateText(event.target.value); touch() }} /><p className="ims-field-help">支持 model、prompt、reference、references、param:参数key；空模板会使用标准字段映射。</p></div>
      <div className="ims-field">{label('responseType', '响应类型')}<select {...fieldProps('responseType')} className="ims-input" value={draft.response?.type ?? 'json'} onChange={event => set({ response: { ...draft.response, type: event.target.value as 'json' | 'binary' | 'markdown' } })}><option value="json">JSON 图片字段</option><option value="binary">直接返回图片字节</option><option value="markdown">Markdown / 文本图片链接</option></select></div>
      <div className="ims-field">{label('imagesPath', '图片数组路径')}<input {...fieldProps('imagesPath')} className="ims-input" value={draft.response?.imagesPath ?? ''} placeholder="data；Markdown 可为 choices.0.message.content" onChange={event => set({ response: { ...draft.response, imagesPath: event.target.value } })} /></div>
      <div className="ims-field">{label('urlPath', 'URL 字段路径')}<input {...fieldProps('urlPath')} className="ims-input" value={draft.response?.urlPath ?? ''} placeholder="url" onChange={event => set({ response: { ...draft.response, urlPath: event.target.value } })} /></div>
      <div className="ims-field">{label('base64Path', 'Base64 字段路径')}<input {...fieldProps('base64Path')} className="ims-input" value={draft.response?.base64Path ?? ''} placeholder="b64_json" onChange={event => set({ response: { ...draft.response, base64Path: event.target.value } })} /></div>
      <div className="ims-field ims-span-2">{label('polling', '异步轮询配置（可选 JSON）')}<textarea {...fieldProps('polling')} className="ims-input ims-code-input" rows={5} value={pollingText} placeholder={'{\n  "jobIdPath": "id",\n  "statusPath": "status",\n  "pollUrl": "/tasks/{{jobId}}",\n  "successValues": ["succeeded"],\n  "failureValues": ["failed"]\n}'} onChange={event => { revision.current += 1; setPollingText(event.target.value); touch() }} /></div>
    </div></section>}
    {error && <div className="ims-alert" role="alert"><Icon name="warning" /><p>{error}</p></div>}
    <div className="ims-editor-footer"><button className="ims-button ims-primary" disabled={busy || !draft.name.trim() || !draft.remoteName.trim()} onClick={() => void save()}>{saving ? <span className="ims-spinner" /> : <Icon name="check" />}{model ? '保存模型' : '添加模型'}</button>{model && <><button className="ims-button ims-secondary" disabled={busy || !model.enabled || !provider.enabled || draft.enabled !== model.enabled} title={!provider.enabled ? '供应商已停用，不能设默认' : !model.enabled ? '停用的模型不能设为默认' : draft.enabled !== model.enabled ? '启用状态尚未保存，请先保存模型' : undefined} onClick={() => onDefault(model.id)}><Icon name="sparkles" />设为默认</button><button className="ims-button ims-danger-ghost" disabled={busy} onClick={() => { if (window.confirm(`删除模型“${model.name}”？已生成图片与画廊记录不受影响。`)) void remove() }}><Icon name="trash" />删除模型</button></>}</div>
  </div>
}

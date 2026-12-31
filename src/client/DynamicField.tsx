import { useId } from 'react'
import type { ParameterField, ParameterValue } from '../shared/types.ts'

interface Props {
  field: ParameterField
  value: ParameterValue | undefined
  onChange: (key: string, value: ParameterValue) => void
  disabled?: boolean
  error?: string
  /**
   * Fired when a free-form text control gains focus. The create page uses it to
   * remember that this field is the prompt-library insertion target; only
   * text/textarea fields report it, because no other parameter can hold a tag.
   */
  onFocus?: () => void
}

export function DynamicField({ field, value, onChange, disabled, onFocus, error }: Props) {
  const generated = useId()
  // `useId` is stable per component instance, but the field key is what the
  // aria wiring must describe. Keeping both lets a re-ordered field list keep
  // its label/control association instead of pointing at a sibling's id.
  const id = `ims-field-${generated.replace(/[^a-zA-Z0-9_-]/g, '')}-${field.key.replace(/[^a-zA-Z0-9_-]/g, '-')}`
  const current = value ?? field.defaultValue
  const describedBy = [field.description ? `${id}-help` : '', error ? `${id}-error` : ''].filter(Boolean).join(' ') || undefined
  const common = {
    id,
    'data-param-key': field.key,
    name: field.key,
    'aria-describedby': describedBy,
    'aria-required': field.required || undefined,
    'aria-invalid': error ? true : undefined,
    disabled,
  }
  // Only free-form text can receive a library tag; select/number/boolean/size
  // controls must never claim the insertion target.
  const focusProps = onFocus !== undefined && (field.type === 'text' || field.type === 'textarea') ? { onFocus } : {}
  let control: React.ReactNode
  switch (field.type) {
    case 'boolean':
      control = <label className="ims-switch" htmlFor={id}>
        <input {...common} type="checkbox" checked={Boolean(current)} onChange={event => onChange(field.key, event.target.checked)} />
        <span className="ims-switch-track" aria-hidden="true"><span /></span>
        <span>{Boolean(current) ? '开启' : '关闭'}</span>
      </label>
      break
    case 'select':
      control = <select {...common} className="ims-input" value={String(current ?? '')} onChange={event => {
        const option = field.options?.find(item => String(item.value) === event.target.value)
        onChange(field.key, option?.value ?? event.target.value)
      }}>
        {!field.required && <option value="">跟随接口默认</option>}
        {field.options?.map(option => <option key={String(option.value)} value={String(option.value)}>{option.label}</option>)}
      </select>
      break
    case 'textarea':
      control = <textarea {...common} {...focusProps} className="ims-input ims-textarea" rows={3} value={String(current ?? '')} placeholder={field.placeholder} onChange={event => onChange(field.key, event.target.value)} />
      break
    case 'number':
    case 'integer':
      control = <div className="ims-number-wrap">
        <input {...common} className="ims-input" type="number" inputMode="decimal" value={typeof current === 'boolean' ? String(current) : current ?? ''} min={field.min} max={field.max} step={field.step ?? (field.type === 'integer' ? 1 : 'any')} placeholder={field.placeholder ?? '接口默认'} onChange={event => onChange(field.key, event.target.value === '' ? '' : Number(event.target.value))} />
        {(field.min !== undefined || field.max !== undefined) && <span className="ims-range-hint" aria-hidden="true">{field.min ?? '−∞'} – {field.max ?? '∞'}</span>}
      </div>
      break
    case 'size':
      control = <input {...common} className="ims-input" type="text" inputMode="numeric" value={String(current ?? '')} placeholder={field.placeholder ?? '例如 1024x1024'} pattern="[0-9]+[xX×][0-9]+" aria-invalid={(current !== undefined && current !== '' && !/^[0-9]+[xX×][0-9]+$/.test(String(current))) || undefined} onChange={event => onChange(field.key, event.target.value)} />
      break
    default:
      control = <input {...common} {...focusProps} className="ims-input" type="text" value={String(current ?? '')} placeholder={field.placeholder ?? (field.required ? '请输入' : '跟随接口默认')} onChange={event => onChange(field.key, event.target.value)} />
  }
  return <div className="ims-field">
    <label className="ims-field-label" htmlFor={id}>{field.label}{field.required && <span className="ims-required" aria-label="必填">*</span>}</label>
    {control}
    {error && <p className="ims-field-error" id={`${id}-error`} role="alert">{error}</p>}
    {field.description && <p className="ims-field-help" id={`${id}-help`}>{field.description}</p>}
  </div>
}

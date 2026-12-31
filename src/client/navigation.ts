import type { CreateDraft, NavigationState } from './App.tsx'
import type { ParameterValue } from '../shared/types.ts'

export function navigationWarning(state: NavigationState): string {
  if (state.generating) return '图片仍在生成中，离开后结果会存入画廊。确定离开吗？'
  if (state.dirty) return '当前页面有未保存的修改，离开后会丢失。确定离开吗？'
  return ''
}

/** Untouched defaults are clean; prompt, references, or any value change is dirty. */
export function createDraftDirty(draft: CreateDraft, defaults: Record<string, ParameterValue>, modelId?: string): boolean {
  if ((draft.modelId && modelId && draft.modelId !== modelId) || draft.prompt !== '' || draft.references.length > 0) return true
  const keys = new Set([...Object.keys(defaults), ...Object.keys(draft.params)])
  for (const key of keys) if ((draft.params[key] ?? defaults[key]) !== defaults[key]) return true
  return false
}

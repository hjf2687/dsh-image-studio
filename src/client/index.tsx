import { App } from './App.tsx'
import { ensureStylesInjected } from './styles.ts'
import { ImageToolView, StudioNavIcon } from './ToolView.tsx'

export const name = 'image-studio-client'
export const inject = ['slots']

export function apply(ctx: any): void {
  ensureStylesInjected()
  ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
    name: 'sidebar.panellist',
    id: 'image-studio',
    order: 70,
    label: '映像工坊',
  }, StudioNavIcon))

  ctx.slots.inject('main', () => ctx.slots.register({
    name: 'main',
    key: 'image-studio',
  }, App))

  ctx.slots.inject('tool.call.toolview', () => ctx.slots.register({
    name: 'tool.call.toolview',
    key: 'image_studio_generate',
  }, ImageToolView))
}

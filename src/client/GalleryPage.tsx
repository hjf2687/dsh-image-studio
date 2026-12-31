import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { api, fetchGalleryPage, jsonInit } from './api.ts'
import { useDialogFocus } from './gallery-dialog-focus.ts'
import { ModalLayer } from './ModalLayer.tsx'
import { galleryMediaDisplay, galleryMediaKind, galleryMediaStyle } from './media.ts'
import { Icon } from './icons.tsx'
import {
  GALLERY_ALL, GALLERY_PAGE_SIZE, clampOffsetAfterPage, createSequenceGuard, galleryModelIdOf, gallerySourceFilterOf, gallerySourceOf, galleryTotalOf, hasNextPage, pageCount,
} from './gallery-query.ts'
import type { GalleryPageData, GalleryQueryInput, StudioStateSnapshot } from './gallery-query.ts'
import type { GalleryImage } from '../shared/types.ts'

interface Props {
  /** Shared studio state; `gallery` is empty by contract, `galleryTotal` carries the count. */
  state: StudioStateSnapshot
  /** Only the visible gallery page refreshes itself, so hidden tabs cost nothing. */
  active: boolean
  onChanged: () => Promise<StudioStateSnapshot | null>
  onReuse: (image: GalleryImage, asReference: boolean) => void
}

const sourceNames = { chat: '对话生成', studio: '创作页', import: '目录收录' }

function ImageDetail({ image, onClose, onChanged, onReuse, visible }: { image: GalleryImage; onClose: () => void; onChanged: Props['onChanged']; onReuse: Props['onReuse']; visible: boolean }) {
  const [deleting, setDeleting] = useState(false)
  const [confirming, setConfirming] = useState(false)
  const [error, setError] = useState('')
  const [copied, setCopied] = useState(false)
  const panel = useRef<HTMLElement>(null)
  const closeButton = useRef<HTMLButtonElement>(null)
  // Escape is swallowed while the delete request is in flight: the record may
  // already be gone, and closing early would hide the failure message.
  // `visible` follows the gallery tab: the panel stays mounted while hidden, and a
  // hidden drawer must not keep intercepting Tab/Escape for the visible page.
  useDialogFocus(true, panel, onClose, { blocked: deleting, initialFocus: closeButton, visible, nativeModal: true })
  const remove = async () => {
    setDeleting(true); setError('')
    try {
      await api(`/gallery/${encodeURIComponent(image.id)}`, jsonInit('DELETE', { deleteFile: true }))
      await onChanged()
      // Close last: the parent re-reads its page before this drawer disappears, so a
      // deleted last item cannot leave an empty page behind the detail view.
      onClose()
    } catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)); setDeleting(false); setConfirming(false) }
  }
  const close = () => { if (!deleting) onClose() }
  const original = galleryMediaDisplay(image, { original: true })
  const kind = galleryMediaKind(image)
  if (!visible) return null
  return <ModalLayer><div className="ims-modal-backdrop ims-detail-backdrop" onMouseDown={event => event.target === event.currentTarget && close()}>
    <aside ref={panel} tabIndex={-1} className="ims-detail" role="dialog" aria-modal="true" aria-labelledby="ims-detail-title" aria-describedby="ims-detail-prompt">
      <header className="ims-detail-header"><div><span className="ims-eyebrow">ARTWORK</span><h2 id="ims-detail-title">作品详情</h2></div><button ref={closeButton} className="ims-icon-button" data-autofocus onClick={close} disabled={deleting} aria-label="关闭详情"><Icon name="close" /></button></header>
      <div className="ims-detail-scroll">
        <div className="ims-detail-image">{kind === 'video' ? <><video src={original.src} poster={image.thumbnailUrl} controls preload="metadata" aria-label={image.prompt || image.fileName} /><a className="ims-button ims-secondary" href={original.src} target="_blank" rel="noreferrer">打开视频</a></> : <a href={original.src} target="_blank" rel="noreferrer" title="打开原图"><img src={original.src} width={original.width} height={original.height} alt={image.prompt || image.fileName} /></a>}</div>
        <div className="ims-detail-actions"><button className="ims-button ims-primary" onClick={() => onReuse(image, false)}><Icon name="sparkles" />再次创作</button><button className="ims-button ims-secondary" onClick={() => onReuse(image, true)}><Icon name="copy" />用作参考</button><a className="ims-button ims-secondary" href={image.url} download={image.fileName}><Icon name="download" />下载</a></div>
        <section className="ims-detail-section"><div className="ims-detail-section-title"><h3>提示词</h3><button aria-live="polite" onClick={async () => {
          const write = navigator.clipboard?.writeText
          if (typeof write !== 'function') { setError('当前环境不支持自动复制，请手动选择提示词文本复制'); return }
          try { await write.call(navigator.clipboard, image.prompt); setCopied(true); window.setTimeout(() => setCopied(false), 1600) } catch { setError('无法写入剪贴板，请手动选择文本复制') }
        }}><Icon name={copied ? 'check' : 'copy'} size={14} />{copied ? '已复制' : '复制'}</button></div><p className="ims-detail-prompt" id="ims-detail-prompt">{image.prompt || '（无提示词）'}</p></section>
        <section className="ims-detail-section"><h3>生成信息</h3><dl className="ims-meta-grid"><div><dt>模型</dt><dd>{image.modelName ?? '未知'}</dd></div><div><dt>供应商</dt><dd>{image.providerName ?? '—'}</dd></div><div><dt>来源</dt><dd>{sourceNames[image.source]}</dd></div><div><dt>创建时间</dt><dd>{new Date(image.createdAt).toLocaleString('zh-CN')}</dd></div><div><dt>文件</dt><dd title={image.fileName}>{image.fileName}</dd></div><div><dt>大小</dt><dd>{image.width && image.height ? `${image.width} × ${image.height} · ` : ''}{(image.bytes / 1024 / 1024).toFixed(2)} MiB</dd></div></dl></section>
        {Object.keys(image.params).length > 0 && <section className="ims-detail-section"><h3>模型参数</h3><dl className="ims-param-list">{Object.entries(image.params).map(([key, value]) => <div key={key}><dt>{key}</dt><dd>{String(value)}</dd></div>)}</dl></section>}
        {image.references && image.references.length > 0 && <section className="ims-detail-section"><h3>参考来源</h3><ul className="ims-reference-meta">{image.references.map((reference, index) => <li key={index}><Icon name="image" size={15} /><span>{reference.label}{reference.role ? ` · ${reference.role}` : ''}</span></li>)}</ul></section>}
        <section className="ims-danger-zone">{!confirming ? <button className="ims-button ims-danger-ghost" onClick={() => setConfirming(true)}><Icon name="trash" />删除图片</button> : <div className="ims-delete-confirm" role="group" aria-label="删除确认"><div><strong>确定删除这张图片？</strong><p>图片文件与画廊记录都会被移除，此操作无法撤销。</p></div><div><button className="ims-button ims-secondary" onClick={() => setConfirming(false)} disabled={deleting}>取消</button><button className="ims-button ims-danger" disabled={deleting} onClick={() => void remove()}>{deleting ? <span className="ims-spinner" /> : <Icon name="trash" />}确认删除</button></div></div>}</section>
        {error && <div className="ims-alert" role="alert"><Icon name="warning" /><p>{error}</p></div>}
      </div>
    </aside>
  </div></ModalLayer>
}

export function GalleryPage({ state, active, onChanged, onReuse }: Props) {
  const [query, setQuery] = useState('')
  const [source, setSource] = useState<GalleryQueryInput['source'] | typeof GALLERY_ALL>(GALLERY_ALL)
  const [modelId, setModelId] = useState<string>(GALLERY_ALL)
  const [offset, setOffset] = useState(0)
  const [page, setPage] = useState<GalleryPageData | null>(null)
  const [loading, setLoading] = useState(true)
  const [scanning, setScanning] = useState(false)
  const [error, setError] = useState('')
  const [selected, setSelected] = useState<GalleryImage | null>(null)
  // A debounced query keeps the paged endpoint from firing on every keystroke.
  const [appliedQuery, setAppliedQuery] = useState('')
  useEffect(() => {
    const timer = window.setTimeout(() => setAppliedQuery(query.trim()), 220)
    return () => window.clearTimeout(timer)
  }, [query])
  // Out-of-order answers must not replace a newer page or filter result. The
  // in-flight request is left alone (no AbortController) and simply ignored.
  const sequence = useRef(createSequenceGuard()).current
  const total = galleryTotalOf(state)

  const load = useCallback(async (input: GalleryQueryInput) => {
    const token = sequence.issue()
    setLoading(true)
    try {
      const result = await fetchGalleryPage(input)
      if (!sequence.isLatest(token)) return null
      setPage(result)
      setError('')
      // Deleting the last image of the last page leaves the offset past the end.
      const clamped = clampOffsetAfterPage(result)
      if (clamped !== null) setOffset(clamped)
      return result
    } catch (reason) {
      if (!sequence.isLatest(token)) return null
      setError(reason instanceof Error ? reason.message : String(reason))
      return null
    } finally {
      if (sequence.isLatest(token)) setLoading(false)
    }
  }, [sequence])

  // Refetch on filter/page change, on a new image count, and whenever the tab
  // becomes visible again (an image may have been generated in another tab).
  useEffect(() => {
    if (!active) return
    void load({ query: appliedQuery, source: gallerySourceOf(source), modelId: galleryModelIdOf(modelId), offset })
  }, [active, appliedQuery, source, modelId, offset, total, load])

  const models = useMemo(() => {
    const names = new Map<string, string>()
    for (const model of state.settings.models) names.set(model.id, model.name)
    for (const image of page?.images ?? []) {
      if (image.modelId && !names.has(image.modelId)) names.set(image.modelId, image.modelName ?? image.modelId)
    }
    if (modelId !== GALLERY_ALL && !names.has(modelId)) names.set(modelId, modelId)
    return [...names].map(([id, name]) => ({ id, name }))
  }, [state.settings.models, page, modelId])

  const resetOffset = () => setOffset(0)
  const shownTotal = page?.total ?? total
  const pageSize = page?.limit ?? GALLERY_PAGE_SIZE
  const currentPage = Math.floor((page?.offset ?? offset) / pageSize) + 1
  const pages = pageCount(shownTotal, pageSize)
  const images = page?.images ?? []
  const hasFilters = appliedQuery !== '' || source !== GALLERY_ALL || modelId !== GALLERY_ALL

  const scan = async () => {
    setScanning(true); setError('')
    try {
      await api('/gallery/scan', jsonInit('POST', {}))
      await onChanged()
      await load({ query: appliedQuery, source: gallerySourceOf(source), modelId: galleryModelIdOf(modelId), offset })
    } catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)) }
    finally { setScanning(false) }
  }

  const retry = () => { void load({ query: appliedQuery, source: gallerySourceOf(source), modelId: galleryModelIdOf(modelId), offset }) }

  return <div className="ims-gallery-page">
    <div className="ims-page-heading"><div><span className="ims-eyebrow">YOUR COLLECTION</span><h2>每一幅灵感，都有归处</h2><p>对话与创作页生成的作品，统一保存在这里。</p></div><button className="ims-button ims-secondary" onClick={() => void scan()} disabled={scanning}>{scanning ? <span className="ims-spinner" /> : <Icon name="refresh" />}扫描目录</button></div>
    <div className="ims-gallery-toolbar">
      <label className="ims-search"><Icon name="search" /><input aria-label="搜索画廊" value={query} onChange={event => { setQuery(event.target.value); resetOffset() }} placeholder="搜索提示词、模型或文件名" />{query && <button onClick={() => { setQuery(''); resetOffset() }} aria-label="清空搜索"><Icon name="close" size={14} /></button>}</label>
      <select className="ims-input ims-filter" aria-label="按来源筛选" value={source} onChange={event => { setSource(gallerySourceFilterOf(event.target.value)); resetOffset() }}><option value="all">全部来源</option><option value="chat">对话生成</option><option value="studio">创作页</option><option value="import">目录收录</option></select>
      <select className="ims-input ims-filter" aria-label="按模型筛选" value={modelId} onChange={event => { setModelId(event.target.value); resetOffset() }}><option value="all">全部模型</option>{models.map(model => <option key={model.id} value={model.id}>{model.name}</option>)}</select>
      <span className="ims-gallery-count" aria-live="polite">{shownTotal} 幅作品</span>
    </div>
    {error && <div className="ims-alert" role="alert"><Icon name="warning" /><p>{error}</p><button className="ims-button ims-secondary" onClick={retry}><Icon name="refresh" />重试</button></div>}
    {shownTotal === 0 && !loading ? <div className="ims-empty"><span className="ims-empty-art"><Icon name="gallery" size={38} /></span><h2>{hasFilters ? '没有找到匹配的作品' : '画廊还是一片空白'}</h2><p>{hasFilters ? '试试更短的关键词，或清除来源与模型筛选。' : '去创作页写下第一个画面，或在对话里让 AI 为你生成。'}</p>{hasFilters && <button className="ims-button ims-secondary" onClick={() => { setQuery(''); setSource(GALLERY_ALL); setModelId(GALLERY_ALL); resetOffset() }}>清除筛选</button>}</div>
      : <div className="ims-gallery-grid" aria-busy={loading}>{loading && images.length === 0 ? <div className="ims-empty"><span className="ims-spinner" /><p>正在读取画廊…</p></div>
        : images.map(image => { const media = galleryMediaDisplay(image); return <article className="ims-art-card" key={image.id}><button className="ims-art-open" onClick={() => setSelected(image)} aria-label={`查看作品：${image.prompt || image.fileName}`}><span className="ims-art-image" style={galleryMediaStyle(media)}>{galleryMediaKind(image) === 'video' ? <video src={media.src} poster={media.thumbnail ? undefined : image.thumbnailUrl} muted playsInline preload="none" aria-label={image.prompt || image.fileName} /> : <img src={media.src} width={media.width} height={media.height} alt={image.prompt || image.fileName} loading="lazy" decoding="async" onError={event => { if (media.thumbnail && media.src !== image.url) { event.currentTarget.onerror = null; event.currentTarget.src = image.url } }} />}</span><span className="ims-art-body"><span className="ims-art-prompt">{image.prompt || image.fileName}</span><span className="ims-art-meta"><span>{sourceNames[image.source]}</span><span>{image.modelName ?? '本地图片'}</span><time>{new Date(image.createdAt).toLocaleDateString('zh-CN')}</time></span></span></button></article> })}</div>}
    {pages > 1 && <nav className="ims-gallery-pager" aria-label="画廊分页">
      <button className="ims-button ims-secondary" disabled={loading || offset <= 0} onClick={() => setOffset(Math.max(0, offset - pageSize))}>上一页</button>
      <span aria-live="polite">第 {currentPage} / {pages} 页</span>
      <button className="ims-button ims-secondary" disabled={loading || !hasNextPage(page)} onClick={() => setOffset(offset + pageSize)}>下一页</button>
    </nav>}
    {selected && <ImageDetail image={selected} onClose={() => setSelected(null)} onChanged={onChanged} onReuse={onReuse} visible={active} />}
  </div>
}

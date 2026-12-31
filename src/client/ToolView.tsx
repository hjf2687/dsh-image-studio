import { useEffect, useState } from 'react'
import { Icon } from './icons.tsx'

export function StudioNavIcon() {
  return <span className="ims-nav-icon"><Icon name="image" size={17} /></span>
}

function contentOf(block: any): any[] {
  const content = block?.content ?? block?.message?.content ?? []
  return Array.isArray(content) ? content : []
}

function textOf(block: any): string {
  return contentOf(block).filter(item => item?.type === 'text').map(item => item.text).join('\n')
}

function AttachmentImage({ attachment, loadImage }: { attachment: any; loadImage: any }) {
  const [url, setUrl] = useState<string | undefined>(() => loadImage?.peek?.(attachment))
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    if (url) return
    let cancelled = false
    // `loadImage` may return a plain string (already-resolved) or a promise.
    void Promise.resolve(loadImage?.(attachment))
      .then((next: string | undefined) => { if (!cancelled && next) setUrl(next) })
      .catch(() => { if (!cancelled) setFailed(true) })
    return () => { cancelled = true }
  }, [attachment?.attachmentId, loadImage, url])
  return <div className="ims-tool-attachment">{url ? <img src={url} alt={attachment?.name || 'AI 生成图片'} /> : failed ? <span><Icon name="warning" />图片加载失败</span> : <span className="ims-spinner" aria-hidden="true" />}</div>
}

export function ImageToolView(props: any) {
  const { phase, block } = props
  const metaImages = block?.meta?.images ?? block?.message?.meta?.images ?? []
  const attachments = contentOf(block).filter(item => item?.type === 'image' && item.attachment)
  const isError = Boolean(block?.isError ?? block?.message?.isError)
  const confirmationRequired = Boolean(block?.meta?.confirmationRequired ?? block?.message?.meta?.confirmationRequired)
  const text = textOf(block)
  const title = phase !== 'result' ? '正在生成图片' : confirmationRequired ? '等待你的确认' : isError ? '生图未完成' : '图片已生成'
  return <div className="ims-tool-view">
    <div className="ims-tool-heading"><span className={phase === 'result' && !isError && !confirmationRequired ? 'ims-tool-icon ims-tool-done' : 'ims-tool-icon'}>{phase === 'result' && !isError && !confirmationRequired ? <Icon name="check" /> : phase === 'result' ? <Icon name="warning" /> : <span className="ims-spinner" />}</span><div><strong>{title}</strong><span>映像工坊</span></div></div>
    {attachments.length > 0 ? <div className="ims-tool-images">{attachments.map((item, index) => <AttachmentImage key={item.attachment.attachmentId ?? index} attachment={item.attachment} loadImage={props.loadImage} />)}</div> : metaImages.length > 0 && <div className="ims-tool-images">{metaImages.map((image: any) => <a key={image.id} href={image.url} target="_blank" rel="noreferrer" title="打开原图"><img src={image.url} alt={image.prompt || 'AI 生成图片'} /><span>{image.modelName}</span></a>)}</div>}
    {isError && text && <div className="ims-tool-error" role="alert">{text}</div>}
    {phase === 'result' && text && (!isError || !text) && <details className="ims-tool-details"><summary>查看结果说明</summary><p>{text}</p></details>}
  </div>
}

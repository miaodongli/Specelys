import { useEffect, useRef, type ReactNode } from 'react'
import { X } from '@phosphor-icons/react'
export function Dialog({
  close,
  title,
  locked = false,
  children,
}: {
  close: () => void
  title: string
  locked?: boolean
  children: ReactNode
}) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const node = ref.current!
    node.showModal()
    return () => node.close()
  }, [])
  return (
    <dialog
      ref={ref}
      className="sheet"
      onCancel={(e) => {
        e.preventDefault()
        if (!locked) close()
      }}
      aria-label={title}
      onClick={(e) => {
        if (!locked && e.target === e.currentTarget) close()
      }}
    >
      <div className="sheetBody">
        <div className="bar">
          <h2>{title}</h2>
          <div className="grow" />
          <button className="icon" aria-label="关闭" disabled={locked} onClick={close}>
            <X />
          </button>
        </div>
        {children}
      </div>
    </dialog>
  )
}
export function DataScope({ close, folder }: { close: () => void; folder?: string }) {
  return (
    <Dialog title="数据与权限" close={close}>
      <h3 className="shell-help">{folder ? '项目文件夹' : '临时工作区'}</h3>
      {folder ? (
        <p>
          <code className="scope-path">{folder}</code>
          Shell 可以在 <code>/work</code> 中读写普通代码和文档。任务完成后，改动会写回项目。
        </p>
      ) : (
        <p>
          Shell 使用临时目录 <code>/work</code>。会话进程释放后，临时文件会清空。
        </p>
      )}
      <h3>仅在本机处理</h3>
      <p>
        科研原件和逐点数据由本机插件处理，Shell
        无法直接读取。文件类型不明确时，助手会询问你。空闲时手动操作不会调用模型。
      </p>
      <h3>发送给云端模型</h3>
      <p>
        消息、普通文件的命令输出、文件名与类型提示、处理参数和你要求的分析结果可能发给云端模型。请勿在消息或普通文档中放入原始读数或密钥。
      </p>
    </Dialog>
  )
}

export function Help({ close }: { close: () => void }) {
  return (
    <Dialog title="使用说明" close={close}>
      <h3>项目与对话</h3>
      <p>
        点左上角项目名切换目录或新建对话，点对话标题改名。输入框右下角可一起选择模型和推理强度。
        Shift + Enter 换行。编辑消息或重新生成会新建分支，保留原对话，不回退项目文件。
      </p>
      <h3>查看项目文件</h3>
      <p>
        点右上角文件夹浏览当前项目，也可以点回复里的文件链接。点“定位”会在所在文件夹标出它。
        普通文本、图片和独立 HTML 支持本机预览，预览上限 16 MB，下载上限 100 MB。 HTML
        在隔离窗口内运行，依赖外部资源的页面可能显示不全。
      </p>
      <h3>工作台</h3>
      <p>
        按需安装插件。每个插件在当前项目中打开一份工程，切换对话不会关闭它。你和 Agent
        可以在同一份工程中接着操作。
      </p>
      <h3>保存与退出</h3>
      <p>
        请在插件内保存或委托 Agent
        保存。工程不会随对话自动保存。停用或卸载后，文件仍在原处，重新启用对应插件即可打开。
      </p>
    </Dialog>
  )
}

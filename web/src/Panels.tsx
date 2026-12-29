import { useEffect, useRef, type ReactNode } from 'react'
import {
  CaretRight,
  Chats,
  Folder,
  Notebook,
  Sliders,
  ShieldCheck,
  SquaresFour,
  X,
} from '@phosphor-icons/react'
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
function Topic({ icon, title, children }: { icon: ReactNode; title: string; children: ReactNode }) {
  return (
    <details name="help-topic">
      <summary>
        {icon}
        <span>{title}</span>
        <CaretRight />
      </summary>
      <div>{children}</div>
    </details>
  )
}

export function Help({ close, folder }: { close: () => void; folder?: string }) {
  return (
    <Dialog title="帮助" close={close}>
      <div className="help-topics">
        <Topic title="项目与对话" icon={<Chats />}>
          <p>点左上角的项目名切换项目或新建对话，点对话标题改名。按 Shift + Enter 换行。</p>
          <p>编辑消息或重新生成会新建分支，保留原对话。项目文件和工作台保持当前状态。</p>
        </Topic>
        <Topic title="模型与用量" icon={<Sliders />}>
          <p>
            点输入框右下角的模型名，先选供应商，再选型号。切换后，新模型会接续当前窗口允许共享的对话和任务。科研资料仍按授权核验。输入区的进度条显示当前对话的上下文占用。悬停或用键盘聚焦，可查看已用和剩余空间。
          </p>
          <p>在「设置 → 模型」中添加或管理连接。部分服务会在首次发送时验证密钥和型号权限。</p>
          <p>
            如果供应商返回了用量，可在「研究记录 → 课题与任务 →
            上轮用量」中查看。实际费用以供应商账单为准。
          </p>
        </Topic>
        <Topic title="研究记忆与引用" icon={<Notebook />}>
          <p>
            在对话中说出研究目的和实验条件，助手会按需整理。在「研究记录」里可以补充、纠正或撤销记录。
          </p>
          <p>
            关联课题只整理对话关系。要共享某条记录，在来源对话中展开它，点「授权」选择接收方和范围。接收方在「获准引用」中查看当前账号和模型可用的记录。
          </p>
          <p>
            撤回后，历史回复仍可见，模型不能再通过该授权引用原记录。暂停、结束或归档任务会保留记录并停止共享，重新激活会恢复有效授权。
          </p>
          <p>清空近期问答会保留聊天显示和研究记录。已发出的请求无法撤回。</p>
        </Topic>
        <Topic title="工作台与插件" icon={<SquaresFour />}>
          <p>
            从左侧工作台独立开始，或选择项目恢复已保存的布局。已启用的工具可以在不同工作台分别打开，每个工作台中每种工具打开一份工程。你和
            Agent 共用当前内容。切换对话会保留工作台。
          </p>
          <p>
            在插件中保存工程，或明确委托 Agent
            保存。对话不会自动保存工程。停用或卸载插件后，文件留在原处，重新启用兼容版本即可打开。
          </p>
        </Topic>
        <Topic title="文件与预览" icon={<Folder />}>
          <p>点右上角的文件夹浏览项目，也可以点回复里的文件链接。点「定位」查看文件所在位置。</p>
          <p>
            普通文本、图片和独立 HTML 支持本机预览。预览上限 16 MB，下载上限 100 MB。HTML
            在隔离窗口中运行，依赖外部资源的页面可能显示不全。
          </p>
        </Topic>
        <Topic title="数据与权限" icon={<ShieldCheck />}>
          <h3>{folder ? '当前项目' : '临时工作区'}</h3>
          {folder ? (
            <p>
              <code className="scope-path">{folder}</code>
              Shell 可以在 <code>/work</code> 读写普通代码和文档。写回前按当前权限确认。
            </p>
          ) : (
            <p>
              Shell 使用临时目录 <code>/work</code>。会话进程释放后，临时文件会清空。
            </p>
          )}
          <h3>权限模式</h3>
          <p>
            受限制会征求你对新操作的意见。自动审批会在需要时请当前 API
            单独审核一份精简的操作说明，可能产生额外费用。审核不可用时交给你。自主执行可以在已委托范围内连续操作。
          </p>
          <p>
            需要其他位置的文件时，在消息中给出完整路径，含空格时用双引号括起。向模型只提供本轮引用。授权按一次、任务、当前项目（30
            天）或长期保留。在设置的「权限」里撤销，已发送的信息无法收回。
          </p>
          <h3>本机处理</h3>
          <p>
            科研原件和逐点数据由本机插件处理，Shell
            无法直接读取。文件类型不明确时，助手会询问你。空闲时手动操作不会调用模型。
          </p>
          <h3>发送给云端模型</h3>
          <p>
            消息、普通文件的命令输出、文件名与类型提示、处理参数、获准的研究记录和你要求的分析结果可能随请求发送。请勿在消息或普通文档中放入原始读数或密钥。
          </p>
        </Topic>
      </div>
    </Dialog>
  )
}

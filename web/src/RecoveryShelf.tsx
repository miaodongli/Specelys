import { useEffect, useState } from 'react'
import { ClockCounterClockwise, Trash } from '@phosphor-icons/react'
import { Dialog } from './Panels'
import { inventory, type Inventory, type Copy } from './drafts'
import { forProject, type Plugin } from './plugins'
import type { Project } from './library'
import type { Desk } from './desk'

export type Recover = (copies: Copy[], asNew?: boolean) => void

export function RecoveryShelf({
  desk,
  plugins,
  projects,
  filter,
  locked,
  recover,
}: {
  desk: Desk
  plugins: Plugin[]
  projects: Project[]
  filter?: string
  locked: boolean
  recover: Recover
}) {
  const [index, set] = useState<Inventory>()
  const [problem, warn] = useState('')
  const [target, confirm] = useState<Copy>()
  const [busy, wait] = useState(false)
  const [nonce, change] = useState(0)
  useEffect(() => {
    let active = true
    void inventory()
      .then((rows) => {
        if (active) set(rows)
      })
      .catch(() => {
        if (active) warn('无法检查本机恢复草稿，请手动保存。')
      })
    return () => {
      active = false
    }
  }, [nonce, filter])
  const live = [...desk.slots.values()]
  const rows =
    index?.items
      .filter(
        ({ versions: [copy] }) =>
          !live.some((s) => s.draft?.current?.meta.id === copy.meta.id) &&
          (filter === undefined ||
            (copy.meta.scope.kind === 'project' ? copy.meta.scope.id : '') === filter),
      )
      .sort((a, b) => b.versions[0].savedAt - a.versions[0].savedAt) || []
  async function remove(copy: Copy) {
    wait(true)
    try {
      await desk.discardDraft(copy)
      change((n) => n + 1)
      confirm(undefined)
    } catch {
      warn('草稿仍保留。其他窗口正在编辑或已有更新，请核对后再试。')
      confirm(undefined)
      change((n) => n + 1)
    } finally {
      wait(false)
    }
  }
  if (!rows.length && !problem && !index?.damaged) return null
  return (
    <section className="wb-recovery" aria-label="本机恢复草稿">
      <div className="wb-list-top">
        <h2>恢复草稿</h2>
        <small>仅存本机 · 恢复后仍需保存</small>
      </div>
      {!!index?.damaged && <p role="alert">有草稿索引损坏，已保留原文件。可用的副本列在下方。</p>}
      {problem && <p role="alert">{problem}</p>}
      {rows.map(({ versions: [row, prior], damaged }) => {
        const { plugin, scope, version, id, origin } = row.meta
        const p = plugins.find((item) => item.id === plugin)
        const project =
          scope.kind === 'project' ? projects.find((a) => a.id === scope.id) : undefined
        const title =
          (scope.kind === 'project' ? project?.name || '原项目不可用' : '独立工作台') +
          ' · ' +
          (p?.name || plugin)
        const why =
          scope.kind === 'project' && !project
            ? '需要原项目'
            : !p?.installed
              ? '需要重新安装插件'
              : !forProject(p, project?.id)
                ? '需要启用插件'
                : p.digest !== row.package
                  ? '需要原版本的插件'
                  : live.some((s) => s.scope.id === scope.id && s.plugin.id === plugin)
                    ? '请先处理已打开的工程'
                    : ''
        const members = rows
          .filter((a) => !a.damaged)
          .map((a) => a.versions[0])
          .filter((c) => c.meta.scope.kind === scope.kind && c.meta.scope.id === scope.id)
        const group =
          members.length > 1 &&
          members[0] === row &&
          new Set(members.map((c) => c.meta.plugin)).size === members.length
        return (
          <div className="draft-line" key={id}>
            <ClockCounterClockwise />
            <div>
              <strong>{title}</strong>
              <small>
                第 {version} 版 · {new Date(row.savedAt).toLocaleString('zh-CN')}{' '}
                {why || (origin ? '· 恢复为副本，保留原文件' : '')}
              </small>
            </div>
            <div className="draft-actions">
              {group && !why && (
                <button className="text" disabled={locked || busy} onClick={() => recover(members)}>
                  恢复整组
                </button>
              )}
              {prior && !why && (
                <button
                  className="text"
                  disabled={locked || busy}
                  onClick={() => recover([prior], true)}
                >
                  恢复较早副本
                </button>
              )}
              {!why && (
                <button
                  className="outline"
                  disabled={locked || busy}
                  aria-label={'恢复草稿 ' + title}
                  onClick={() => recover([row], damaged)}
                >
                  恢复
                </button>
              )}
              {!damaged && (
                <button
                  className="icon"
                  disabled={locked || busy}
                  aria-label={'放弃草稿 ' + title}
                  title="放弃此草稿"
                  onClick={() => confirm(row)}
                >
                  <Trash />
                </button>
              )}
            </div>
          </div>
        )
      })}
      {target && (
        <Dialog title="放弃这份恢复草稿？" close={() => confirm(undefined)} locked={busy}>
          <p>此草稿及其较早副本将被删除。已保存的工程文件不受影响。</p>
          <div className="draft-actions">
            <button disabled={busy} className="outline" onClick={() => confirm(undefined)}>
              保留
            </button>
            <button disabled={busy} className="solid" onClick={() => void remove(target)}>
              确认放弃草稿
            </button>
          </div>
        </Dialog>
      )}
    </section>
  )
}

import type { JSONContent } from '@tiptap/react'
import type { Row } from './Research'
export type Link =
  { type: 'file'; path: string } | { type: 'note' | 'page' | 'document'; id: string }
export type Page = {
  id: string
  study: string
  parent: string | null
  title: string
  revision: number
  archived: number
  updated: number
  author: string
  chat: string | null
}
export type Draft = Page & { body: JSONContent; links: Link[] }
export type Revision = {
  revision: number
  title: string
  author: string
  chat?: string
  created: number
}
export type PageResponse = {
  page: Draft
  history: Revision[]
  mentions: { note: string; revision: number }[]
}
export type Study = { id: string; name: string; archived: number }
export type Index = {
  studies: Study[]
  current: string | null
  projects: string[]
  chats: string[]
  pages: Page[]
  notes: Row[]
  documents: { id: string; project: string; path: string; plugin: string }[]
  connected: boolean
  changes: { subject: string; operation: string; actor: string; at: number }[]
}
export type Target = { study: string; page?: string; revision?: number; label: string }
export const stamp = (n: number) =>
  new Date(n).toLocaleString('zh-CN', { dateStyle: 'medium', timeStyle: 'short' })
export const key = (link: Link) => link.type + '-' + (link.type === 'file' ? link.path : link.id)
export function label(info: Index, link: Link) {
  if (link.type === 'file') return link.path
  if (link.type === 'note')
    return info.notes.find((n) => n.id === link.id)?.text || '记录已撤销或移除'
  if (link.type === 'document') {
    const d = info.documents.find((d) => d.id === link.id)
    return d ? d.plugin + ' · ' + d.path : '工程已移除或不在当前课题'
  }
  return info.pages.find((p) => p.id === link.id)?.title || '找不到此页'
}

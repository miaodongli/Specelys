// Line transport only. One backend-owned bridge per conversation or login.
import { once } from 'node:events'
import { createInterface } from 'node:readline'
import { connections, savedCredential, credentialId, modelCapabilities } from './connections.mjs'
import { library, prepareContext, persistOutput, projectFile } from './library.mjs'
import { models, Account } from './codex/index.mjs'
import { PublicError } from './providers.mjs'
import { randomUUID } from 'node:crypto'
import { digest } from './research/records.mjs'
import { takeReferences } from './permissions/resources.mjs'
import { localBoard, workbenchScope } from './permissions/dispatch.mjs'
import { fault } from './permissions/policy.mjs'
import { Session, publicMessage } from './session.mjs'
import { guardBridge } from './platform/index.mjs'
guardBridge(shutdown)
const lines = createInterface({ input: process.stdin, crlfDelay: Infinity })
// Keep large local outputs bounded by the pipe, even when the page is slow.
let draining
function emit(payload) {
  if (!process.stdout.write(JSON.stringify(payload) + '\n'))
    draining ??= once(process.stdout, 'drain').then(() => {
      draining = undefined
    }, shutdown)
  return draining
}
const hostRequests = new Map()
function host(request) {
  const id = randomUUID()
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      hostRequests.delete(id)
      reject(fault('unavailable'))
    }, 120000).unref()
    hostRequests.set(id, (result) => {
      clearTimeout(timer)
      if (result?.ok) resolve(result.data)
      else reject(fault(result?.code ?? 'unavailable'))
    })
    emit({ kind: 'host', id, request })
  })
}
const session = new Session(emit)
const account = new Account()
async function receive(m) {
  switch (m.kind) {
    // One-shot bridge. Only a checked, complete snapshot follows the JSON
    // header. These bytes never enter a model stream or the chat library.
    case 'project-file': {
      try {
        const bytes = await projectFile(m.data)
        await emit({ kind: m.kind, size: bytes.length })
        process.stdout.write(bytes)
      } catch (e) {
        emit({ kind: m.kind, error: e instanceof PublicError ? e.message : '本机文件读取失败。' })
      }
      break
    }
    case 'connections':
    case 'persist':
    case 'library': {
      try {
        const data =
          m.kind === 'connections'
            ? await connections(m.data)
            : m.kind === 'persist'
              ? persistOutput(m.data)
              : library(
                  m.data,
                  m.data?.action === 'research' ||
                    m.data?.action === 'windowStatus' ||
                    (m.data?.action === 'space' && m.data.provider)
                    ? await credentialId(m.data.provider)
                    : undefined,
                  m.data?.action === 'windowStatus'
                    ? modelCapabilities(m.data.provider, m.data.model || models[m.data.provider])
                        .contextWindow
                    : undefined,
                )
        emit({ kind: m.kind, data })
      } catch (e) {
        emit({
          kind: m.kind,
          data: {
            error:
              e instanceof PublicError ? e.message : '本机存储操作失败，请检查可用空间和目录权限。',
          },
        })
      }
      break
    }
    case 'account': {
      try {
        emit({ kind: 'account', ...(await account.request(m.action)) })
      } catch (error) {
        emit({ kind: 'account', loggedIn: false, error: publicMessage(error) })
      }
      break
    }
    case 'host': {
      hostRequests.get(m.id)?.(m.result)
      hostRequests.delete(m.id)
      break
    }
    case 'turn': {
      // Never allow a browser to choose a runtime directory or inject model history.
      // Keys come from the local vault and stay out of the UI and chat records.
      const identity = await credentialId(m.provider)
      const requestDigest = typeof m.text === 'string' ? digest(m.text.trim()) : undefined
      let references
      const scope = workbenchScope(m.projectId, m.state?.scope)
      if (scope && typeof m.text === 'string') {
        const { text, refs } = takeReferences(m.text)
        references = refs
        m.text = text
        const { plugins } = await host({ action: 'registry' })
        m.state = localBoard(plugins, m.state, m.projectId)
      }
      const capabilities = modelCapabilities(m.provider, m.model || models[m.provider])
      const ctx = prepareContext(m, identity, capabilities.contextWindow)
      ctx.requestDigest = requestDigest
      if (scope) Object.assign(ctx, { references, host, scope, projectId: m.projectId || '' })
      // Only the local catalog can authorize a per-turn effort.
      Object.assign(ctx, capabilities)
      if (
        session.config &&
        (session.binding !== identity ||
          session.context?.work !== ctx.work ||
          session.context?.workIdentity !== ctx.workIdentity ||
          session.context?.scope?.id !== scope?.id ||
          session.context?.conversationId !== ctx.conversationId)
      )
        throw new PublicError('服务、账号或项目已更换，请重新发起对话。')
      let key
      if (process.env.SPS_TEST_RESPONSES_URL && m.key === 'sps-local-fixture') key = m.key
      else if (m.provider !== 'codex') {
        if (!identity) throw new PublicError('请在设置中接入 API 密钥。')
        if (session.config) key = session.config.key
        else {
          const row = await savedCredential(m.provider)
          if (row?.id !== identity) throw new PublicError('密钥已更换，请重试。')
          key = row.key
          if (row.baseUrl) ctx.baseUrl = row.baseUrl
        }
      }
      session.binding = identity
      await session.turn({ ...m, key }, ctx)
      break
    }
    case 'report':
      session.report(m)
      break
    case 'steer': {
      const ok = await session.steer(m.text, m.notice, m.board).catch(() => false)
      emit({ kind: 'steered', id: m.id, ok })
      break
    }
    default:
      throw Error()
  }
}
function shutdown() {
  session.close()
  account.close()
  process.exit(0)
}
lines.on('line', (line) => {
  let m
  try {
    m = JSON.parse(line)
  } catch {
    shutdown()
    return
  }
  receive(m).catch((error) => emit({ kind: 'error', text: publicMessage(error) }))
})
lines.once('close', shutdown)

// This store is local to the researcher's private library. Only the trusted
// host can create a grant. A record, chat transcript or tool argument cannot.
import { randomUUID } from 'node:crypto'
import { digest, invalidate, uuid } from '../research/records.mjs'
import { PublicError } from '../errors.mjs'

export const permissionSchema = `
CREATE TABLE IF NOT EXISTS permission_modes(project TEXT PRIMARY KEY, mode TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS permission_grants(
  id TEXT PRIMARY KEY, project TEXT NOT NULL, audience TEXT NOT NULL,
  purpose TEXT NOT NULL, binding TEXT NOT NULL, kind TEXT NOT NULL,
  label TEXT NOT NULL, target TEXT NOT NULL, duration TEXT NOT NULL,
  created INTEGER NOT NULL, expires INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS permission_lookup ON permission_grants(project,audience,binding);
CREATE TABLE IF NOT EXISTS permission_events(
  id INTEGER PRIMARY KEY, project TEXT NOT NULL, chat TEXT NOT NULL, task TEXT NOT NULL,
  actor TEXT NOT NULL, kind TEXT NOT NULL, plugin TEXT NOT NULL, target TEXT NOT NULL,
  result TEXT NOT NULL, source TEXT NOT NULL, time INTEGER NOT NULL);
`
const modes = ['restricted', 'auto', 'autonomous']
const invalid = () => {
  throw new PublicError('授权已更新或范围无效，请刷新后核对。')
}
export function modeFor(db, project) {
  const read = db.prepare('SELECT mode FROM permission_modes WHERE project=?')
  const defaultMode = read.get('*')?.mode ?? 'auto'
  const override = read.get(project)?.mode
  return { defaultMode, override, mode: override ?? defaultMode }
}
export function permissionSettings(
  db,
  { op, projectId: project = '', mode, global = false, id, duration },
) {
  if (project && (!uuid(project) || !db.prepare('SELECT 1 FROM projects WHERE id=?').get(project)))
    invalid()
  let retire = []
  if (op === 'mode') {
    if (typeof global !== 'boolean' || (!modes.includes(mode) && !(mode === 'inherit' && !global)))
      invalid()
    const previous = modeFor(db, project)
    const key = global ? '*' : project
    if (mode === 'inherit') db.prepare('DELETE FROM permission_modes WHERE project=?').run(key)
    else db.prepare('INSERT OR REPLACE INTO permission_modes VALUES(?,?)').run(key, mode)
    const next = modeFor(db, project)
    if (global ? previous.defaultMode !== next.defaultMode : previous.mode !== next.mode)
      retire = (
        global
          ? db
              .prepare(
                'SELECT id FROM chats WHERE projectId NOT IN (SELECT project FROM permission_modes)',
              )
              .all()
          : db.prepare('SELECT id FROM chats WHERE projectId=?').all(project)
      ).map((x) => x.id)
  } else if (op === 'revoke' || op === 'shorten') {
    if (!uuid(id)) invalid()
    const grant = db
      .prepare('SELECT * FROM permission_grants WHERE id=? AND project=?')
      .get(id, project)
    if (!grant) invalid()
    if (op === 'revoke') db.prepare('DELETE FROM permission_grants WHERE id=?').run(id)
    else {
      if (duration !== 'project' || grant.duration !== 'always') invalid()
      db.prepare("UPDATE permission_grants SET duration='project', expires=? WHERE id=?").run(
        Date.now() + projectTime,
        id,
      )
    }
    writeEvent(db, { projectId: project }, { kind: grant.kind, resource: id }, op, 'human', '')
    retire = db
      .prepare('SELECT id FROM chats WHERE projectId=?')
      .all(project)
      .map((x) => x.id)
  } else if (op !== 'view') invalid()
  if (retire.length) invalidate(db, retire)
  const grants = db
    .prepare(
      'SELECT id,kind,label,target,duration,created,expires FROM permission_grants WHERE project=? AND (expires=0 OR expires>?) ORDER BY created DESC',
    )
    .all(project, Date.now())
  const history = db
    .prepare(
      'SELECT kind,actor,plugin,target,result,source,time FROM permission_events WHERE project=? ORDER BY id DESC LIMIT 60',
    )
    .all(project)
  return { ...modeFor(db, project), grants, history, retire }
}
// The project option has a finite upper bound even for an unarchived study.
// Long-lived grants still belong to the same project, audience and purpose.
const projectTime = 30 * 24 * 3600 * 1000
function subject(ctx) {
  const s = ctx.research
  if (!s?.audience || !ctx.projectId) return
  return [ctx.projectId, s.audience, digest([ctx.workIdentity, s.study, s.phase, s.archived])]
}
function writeEvent(db, ctx, a, result, source, task) {
  db.prepare(
    'INSERT INTO permission_events(project,chat,task,actor,kind,plugin,target,result,source,time) VALUES(?,?,?,?,?,?,?,?,?,?)',
  ).run(
    ctx.projectId ?? '',
    ctx.conversationId ?? '',
    task,
    task ? 'agent' : 'human',
    a.kind,
    a.plugin || '',
    digest([a.resource, a.generation, a.digest, a.document]).slice(0, 12),
    result,
    source,
    Date.now(),
  )
  db.exec('DELETE FROM permission_events WHERE id <= (SELECT max(id)-1500 FROM permission_events)')
}
export function storeFor(use, validContext) {
  const access = (ctx, fn, write = false) =>
    use((db) => {
      if (ctx.research && !validContext(db, ctx.research))
        throw Object.assign(new Error('permission_expired'), { code: 'permission_expired' })
      return fn(db)
    }, write)
  return {
    mode: (ctx) => access(ctx, (db) => modeFor(db, ctx.projectId ?? '').mode),
    remembered(ctx, kind) {
      const who = subject(ctx)
      if (!who || !['source', 'external'].includes(kind)) return []
      return access(ctx, (db) =>
        db
          .prepare(
            'SELECT binding,target FROM permission_grants WHERE project=? AND audience=? AND purpose=? AND kind=? AND (expires=0 OR expires>?) ORDER BY created DESC LIMIT 32',
          )
          .all(...who, kind, Date.now()),
      )
    },
    find(ctx, key) {
      const who = subject(ctx)
      if (!who) return
      return access(ctx, (db) =>
        db
          .prepare(
            'SELECT id,expires FROM permission_grants WHERE project=? AND audience=? AND purpose=? AND binding=? AND (expires=0 OR expires>?) ORDER BY created DESC LIMIT 1',
          )
          .get(...who, key, Date.now()),
      )
    },
    grant(ctx, key, a, duration) {
      const who = subject(ctx)
      if (!who || !['project', 'always'].includes(duration)) invalid()
      return access(
        ctx,
        (db) => {
          const at = Date.now()
          db.prepare(
            'DELETE FROM permission_grants WHERE (project=? AND audience=? AND purpose=? AND binding=?) OR (expires>0 AND expires<=?)',
          ).run(...who, key, at)
          const expires = duration === 'always' ? 0 : at + projectTime
          db.prepare('INSERT INTO permission_grants VALUES(?,?,?,?,?,?,?,?,?,?,?)').run(
            randomUUID(),
            ...who,
            key,
            a.kind,
            a.label,
            a.target || a.plugin || '',
            duration,
            at,
            expires,
          )
          return { expires }
        },
        true,
      )
    },
    record: (ctx, a, result, source, task) =>
      access(ctx, (db) => writeEvent(db, ctx, a, result, source, task), true),
  }
}

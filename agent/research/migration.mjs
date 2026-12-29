import { locations } from '../platform/index.mjs'
import { DatabaseSync } from 'node:sqlite'
import { indexLegacyWindows } from '../window.mjs'
import { reject } from './records.mjs'

const additions = `
CREATE TABLE IF NOT EXISTS study_chats(
  study TEXT NOT NULL REFERENCES studies(id), chat TEXT NOT NULL REFERENCES chats(id),
  PRIMARY KEY(study,chat)
);
CREATE TABLE IF NOT EXISTS study_projects(
  study TEXT NOT NULL REFERENCES studies(id), project TEXT NOT NULL REFERENCES projects(id),
  PRIMARY KEY(study,project)
);
CREATE TABLE IF NOT EXISTS study_pages(
  id TEXT PRIMARY KEY, study TEXT NOT NULL REFERENCES studies(id), parent TEXT REFERENCES study_pages(id),
  revision INTEGER NOT NULL, title TEXT NOT NULL, updated INTEGER NOT NULL, archived INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS pages_study ON study_pages(study,updated DESC);
CREATE TABLE IF NOT EXISTS page_revisions(
  page TEXT NOT NULL REFERENCES study_pages(id), revision INTEGER NOT NULL, title TEXT NOT NULL,
  body TEXT NOT NULL, links TEXT NOT NULL, author TEXT NOT NULL,
  chat TEXT REFERENCES chats(id), created INTEGER NOT NULL, PRIMARY KEY(page,revision)
);
CREATE TABLE IF NOT EXISTS page_mentions(
  note TEXT NOT NULL REFERENCES research_notes(id) ON DELETE CASCADE, page TEXT NOT NULL REFERENCES study_pages(id),
  revision INTEGER NOT NULL, PRIMARY KEY(note,page)
);
CREATE TABLE IF NOT EXISTS study_changes(
  id INTEGER PRIMARY KEY,study TEXT NOT NULL REFERENCES studies(id),subject TEXT NOT NULL,operation TEXT NOT NULL,
  actor TEXT NOT NULL,at INTEGER NOT NULL,chat TEXT REFERENCES chats(id)
);
INSERT OR IGNORE INTO study_chats SELECT study,chat FROM research_sessions WHERE study IS NOT NULL;
INSERT OR IGNORE INTO study_chats SELECT study,chat FROM research_notes WHERE chat IS NOT NULL AND study IS NOT NULL;`

const version = (db) => db.prepare('PRAGMA user_version').get().user_version
export function migrate(db, schema) {
  const start = version(db)
  if (start === 20) return
  if (start > 20) reject('本机记录来自更新版本，请使用对应版本的 SPS。')
  const revision = db.prepare('PRAGMA data_version').get().data_version
  // SQLite copies the logical DB including any committed WAL, without copying
  // raw pages while another process might be changing them.
  if (db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='chats'").get()) {
    const path = locations.migrationCopy()
    db.prepare('VACUUM INTO ?').run(path)
    const backup = new DatabaseSync(path, { readOnly: true })
    try {
      if (
        version(backup) !== start ||
        backup.prepare('PRAGMA quick_check').get().quick_check !== 'ok'
      )
        reject('备份验证失败，尚未修改原库。')
    } finally {
      backup.close()
    }
  }
  db.exec('PRAGMA temp_store=MEMORY; PRAGMA foreign_keys=OFF; BEGIN IMMEDIATE')
  try {
    if (version(db) !== 20) {
      if (
        version(db) !== start ||
        db.prepare('PRAGMA data_version').get().data_version !== revision
      )
        reject('本机数据库正在变更，请关闭其他版本后重试。')
      const old = db
        .prepare("SELECT * FROM pragma_table_info('research_notes') WHERE name='chat'")
        .get()
      if (old?.notnull) {
        const columns =
          'id,chat,audience,study,kind,source,status,text,reason,previous,stamp,created,origin'
        // Keep all row IDs and dependent foreign keys. The old table is never
        // renamed (SQLite would redirect its children to the renamed table).
        db.exec(`CREATE TEMP TABLE prior_notes AS SELECT rowid AS sequence,${columns} FROM research_notes;
          DROP TABLE research_notes;`)
        db.exec(schema)
        db.exec(`INSERT INTO research_notes(rowid,${columns}) SELECT sequence,${columns} FROM prior_notes;
          DROP TABLE prior_notes;`)
      } else db.exec(schema)
      if (start < 19) db.exec(additions)
      if (start === 19) indexLegacyWindows(db)
      if (db.prepare('PRAGMA foreign_key_check').get())
        reject('数据库存在未解析的引用，已回退迁移。')
      db.exec('PRAGMA user_version=20')
    }
    db.exec('COMMIT')
  } catch (e) {
    db.exec('ROLLBACK')
    throw e
  } finally {
    db.exec('PRAGMA foreign_keys=ON')
  }
}

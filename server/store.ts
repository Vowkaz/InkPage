import Database from 'better-sqlite3'
import { gunzipSync, gzipSync } from 'node:zlib'
import type { Change, DocInfo, Finding, Message, Revision, Snapshot } from '../shared/types.ts'

const KEEP_REVISIONS = 200
const pack = (s: Snapshot) => gzipSync(JSON.stringify(s), { level: 3 })

export class Store {
  private db: Database.Database

  constructor(path: string) {
    this.db = new Database(path)
    this.db.pragma('journal_mode = WAL')
    this.db.pragma('foreign_keys = ON')
    // `base` is the .docx a document came from. It never changes: a version only has what is written on top of it.
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS docs (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, updated INTEGER NOT NULL, version INTEGER NOT NULL DEFAULT 1, base BLOB NOT NULL);
      CREATE TABLE IF NOT EXISTS media (doc INTEGER NOT NULL REFERENCES docs ON DELETE CASCADE, name TEXT NOT NULL, data BLOB NOT NULL, PRIMARY KEY (doc, name));
      CREATE TABLE IF NOT EXISTS revisions (id INTEGER PRIMARY KEY AUTOINCREMENT, doc INTEGER NOT NULL REFERENCES docs ON DELETE CASCADE,
        kind TEXT NOT NULL, label TEXT NOT NULL, changes TEXT NOT NULL, snapshot BLOB NOT NULL, created INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS revisions_doc ON revisions (doc, id);
      CREATE TABLE IF NOT EXISTS messages (id INTEGER PRIMARY KEY AUTOINCREMENT, doc INTEGER NOT NULL REFERENCES docs ON DELETE CASCADE,
        role TEXT NOT NULL, text TEXT NOT NULL, status TEXT NOT NULL, revision INTEGER, steps TEXT NOT NULL DEFAULT '[]', script TEXT, web TEXT, created INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS messages_doc ON messages (doc, id);`)
  }

  close() { this.db.close() }

  docs(): DocInfo[] { return this.db.prepare('SELECT id, name, updated AS updatedAt FROM docs ORDER BY updated DESC, id DESC').all() as DocInfo[] }
  doc(id: number): DocInfo & { version: number } | undefined { return this.db.prepare('SELECT id, name, updated AS updatedAt, version FROM docs WHERE id = ?').get(id) as never }
  base(id: number): Buffer { return (this.db.prepare('SELECT base FROM docs WHERE id = ?').get(id) as { base: Buffer }).base }

  create(name: string, base: Buffer, snap: Snapshot, label: string): number {
    return this.db.transaction(() => {
      const id = Number(this.db.prepare('INSERT INTO docs (name, updated, base) VALUES (?, ?, ?)').run(name, Date.now(), base).lastInsertRowid)
      this.addRevision(id, 'import', label, [], snap)
      return id
    })()
  }

  rename(id: number, name: string) { this.db.prepare('UPDATE docs SET name = ? WHERE id = ?').run(name, id) }
  delete(id: number) { this.db.prepare('DELETE FROM docs WHERE id = ?').run(id) }

  putMedia(doc: number, name: string, data: Buffer) { this.db.prepare('INSERT OR IGNORE INTO media (doc, name, data) VALUES (?, ?, ?)').run(doc, name, data) }
  media(doc: number, name: string): Buffer | undefined { return (this.db.prepare('SELECT data FROM media WHERE doc = ? AND name = ?').get(doc, name) as { data: Buffer } | undefined)?.data }

  private touch(doc: number) { this.db.prepare('UPDATE docs SET updated = ?, version = version + 1 WHERE id = ?').run(Date.now(), doc) }

  addRevision(doc: number, kind: Revision['kind'], label: string, changes: Change[], snap: Snapshot): number {
    return this.db.transaction(() => {
      const id = Number(this.db.prepare('INSERT INTO revisions (doc, kind, label, changes, snapshot, created) VALUES (?, ?, ?, ?, ?, ?)')
        .run(doc, kind, label.slice(0, 200), JSON.stringify(changes.slice(0, 2000)), pack(snap), Date.now()).lastInsertRowid)
      this.db.prepare('DELETE FROM revisions WHERE doc = ? AND id NOT IN (SELECT id FROM revisions WHERE doc = ? ORDER BY id DESC LIMIT ?)').run(doc, doc, KEEP_REVISIONS)
      this.touch(doc)
      return id
    })()
  }

  /** Goes on with the last revision, for someone who is still typing. */
  growRevision(doc: number, id: number, changes: Change[], snap: Snapshot) {
    this.db.transaction(() => {
      this.db.prepare('UPDATE revisions SET changes = ?, snapshot = ? WHERE id = ?').run(JSON.stringify(changes.slice(0, 2000)), pack(snap), id)
      this.touch(doc)
    })()
  }

  revisions(doc: number): Revision[] {
    const rows = this.db.prepare('SELECT id, kind, label, changes, created AS createdAt FROM revisions WHERE doc = ? ORDER BY id').all(doc) as (Omit<Revision, 'changes'> & { changes: string })[]
    return rows.map(r => ({ ...r, changes: JSON.parse(r.changes) }))
  }
  lastRevision(doc: number): { id: number; kind: Revision['kind']; createdAt: number } { return this.db.prepare('SELECT id, kind, created AS createdAt FROM revisions WHERE doc = ? ORDER BY id DESC LIMIT 1').get(doc) as never }

  /** Latest snapshot, or the one just before a given revision. */
  snapshot(doc: number, before = Number.MAX_SAFE_INTEGER): Snapshot | undefined {
    const row = this.db.prepare('SELECT snapshot FROM revisions WHERE doc = ? AND id < ? ORDER BY id DESC LIMIT 1').get(doc, before) as { snapshot: Buffer } | undefined
    return row && JSON.parse(gunzipSync(row.snapshot).toString())
  }

  addMessage(doc: number, m: Pick<Message, 'role' | 'text' | 'status' | 'revisionId'> & { steps?: string[]; script?: string | null; web?: Finding[] }) {
    this.db.prepare('INSERT INTO messages (doc, role, text, status, revision, steps, script, web, created) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(doc, m.role, m.text, m.status, m.revisionId, JSON.stringify(m.steps ?? []), m.script ?? null, m.web ? JSON.stringify(m.web) : null, Date.now())
  }

  messages(doc: number): Message[] {
    const rows = this.db.prepare('SELECT id, role, text, status, revision AS revisionId, steps, script, web, created AS createdAt FROM messages WHERE doc = ? ORDER BY id').all(doc) as (Omit<Message, 'steps' | 'web'> & { steps: string; web: string | null })[]
    return rows.map(m => ({ ...m, steps: JSON.parse(m.steps), web: m.web ? JSON.parse(m.web) : null }))
  }
}

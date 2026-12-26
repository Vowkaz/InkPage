import Database from 'better-sqlite3'
import { gunzipSync, gzipSync } from 'node:zlib'
import type { Author, Change, DocInfo, Finding, LinkRole, Message, Revision, Snapshot } from '../shared/types.ts'
import { Access } from './access.ts'
import { Accounts } from './accounts.ts'
import { Log } from './log.ts'

const KEEP_REVISIONS = 200
const pack = (s: Snapshot) => gzipSync(JSON.stringify(s), { level: 3 })

export class Store {
  private db: Database.Database
  readonly log: Log
  readonly accounts: Accounts
  readonly access: Access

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
      CREATE INDEX IF NOT EXISTS messages_doc ON messages (doc, id);
      CREATE TABLE IF NOT EXISTS links (doc INTEGER PRIMARY KEY REFERENCES docs ON DELETE CASCADE, key TEXT NOT NULL, role TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS visits (doc INTEGER NOT NULL REFERENCES links ON DELETE CASCADE, guest TEXT NOT NULL, PRIMARY KEY (doc, guest));
      CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);`)
    const add = (table: string, column: string, type: string) => { if (!(this.db.pragma(`table_info(${table})`) as { name: string }[]).some(c => c.name === column)) this.db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`) }
    add('revisions', 'authors', "TEXT NOT NULL DEFAULT '[]'")
    // Whose conversation it is: null for the owner's, or else a guest.
    add('messages', 'chat', 'TEXT')
    this.log = new Log(this.db)
    this.accounts = new Accounts(this.db, this.log)
    this.access = new Access(this.db)
  }

  close() { this.db.close() }
  get isOpen() { return this.db.open }

  docs(): DocInfo[] { return this.db.prepare('SELECT id, name, updated AS updatedAt FROM docs ORDER BY updated DESC, id DESC').all() as DocInfo[] }
  doc(id: number): DocInfo & { version: number } | undefined { return this.db.prepare('SELECT id, name, updated AS updatedAt, version FROM docs WHERE id = ?').get(id) as never }
  base(id: number): Buffer { return (this.db.prepare('SELECT base FROM docs WHERE id = ?').get(id) as { base: Buffer }).base }

  create(name: string, base: Buffer, snap: Snapshot, label: string, author?: Author): number {
    return this.db.transaction(() => {
      const id = Number(this.db.prepare('INSERT INTO docs (name, updated, base) VALUES (?, ?, ?)').run(name, Date.now(), base).lastInsertRowid)
      this.addRevision(id, 'import', label, [], snap, author ? [author] : [])
      return id
    })()
  }

  rename(id: number, name: string) { this.db.prepare('UPDATE docs SET name = ? WHERE id = ?').run(name, id) }
  delete(id: number) { this.db.prepare('DELETE FROM docs WHERE id = ?').run(id) }

  putMedia(doc: number, name: string, data: Buffer) { this.db.prepare('INSERT OR IGNORE INTO media (doc, name, data) VALUES (?, ?, ?)').run(doc, name, data) }
  media(doc: number, name: string): Buffer | undefined { return (this.db.prepare('SELECT data FROM media WHERE doc = ? AND name = ?').get(doc, name) as { data: Buffer } | undefined)?.data }

  mediaSize(doc: number): number { return (this.db.prepare('SELECT COALESCE(SUM(LENGTH(data)), 0) AS n FROM media WHERE doc = ?').get(doc) as { n: number }).n }

  private touch(doc: number) { this.db.prepare('UPDATE docs SET updated = ?, version = version + 1 WHERE id = ?').run(Date.now(), doc) }

  addRevision(doc: number, kind: Revision['kind'], label: string, changes: Change[], snap: Snapshot, authors: Author[] = []): number {
    return this.db.transaction(() => {
      const id = Number(this.db.prepare('INSERT INTO revisions (doc, kind, label, changes, snapshot, authors, created) VALUES (?, ?, ?, ?, ?, ?, ?)')
        .run(doc, kind, label.slice(0, 200), JSON.stringify(changes.slice(0, 2000)), pack(snap), JSON.stringify(authors), Date.now()).lastInsertRowid)
      this.db.prepare('DELETE FROM revisions WHERE doc = ? AND id NOT IN (SELECT id FROM revisions WHERE doc = ? ORDER BY id DESC LIMIT ?)').run(doc, doc, KEEP_REVISIONS)
      this.touch(doc)
      return id
    })()
  }

  /** Goes on with the last revision, for someone who is still typing. */
  growRevision(doc: number, id: number, changes: Change[], snap: Snapshot, authors: Author[]) {
    this.db.transaction(() => {
      this.db.prepare('UPDATE revisions SET changes = ?, snapshot = ?, authors = ? WHERE id = ?').run(JSON.stringify(changes.slice(0, 2000)), pack(snap), JSON.stringify(authors), id)
      this.touch(doc)
    })()
  }

  revisions(doc: number): Revision[] {
    const rows = this.db.prepare('SELECT id, kind, label, changes, authors, created AS createdAt FROM revisions WHERE doc = ? ORDER BY id').all(doc) as (Omit<Revision, 'changes' | 'authors'> & { changes: string; authors: string })[]
    return rows.map(r => ({ ...r, changes: JSON.parse(r.changes), authors: JSON.parse(r.authors) }))
  }
  lastRevision(doc: number): Pick<Revision, 'id' | 'kind' | 'createdAt' | 'authors'> {
    const row = this.db.prepare('SELECT id, kind, authors, created AS createdAt FROM revisions WHERE doc = ? ORDER BY id DESC LIMIT 1').get(doc) as { id: number; kind: Revision['kind']; createdAt: number; authors: string }
    return { ...row, authors: JSON.parse(row.authors) }
  }

  /** Latest snapshot, or the one just before a given revision. */
  snapshot(doc: number, before = Number.MAX_SAFE_INTEGER): Snapshot | undefined {
    const row = this.db.prepare('SELECT snapshot FROM revisions WHERE doc = ? AND id < ? ORDER BY id DESC LIMIT 1').get(doc, before) as { snapshot: Buffer } | undefined
    return row && JSON.parse(gunzipSync(row.snapshot).toString())
  }

  /* Links. Who came by one is in `visits`, and leaves with it. */

  link(doc: number): { key: string; role: LinkRole } | undefined { return this.db.prepare('SELECT key, role FROM links WHERE doc = ?').get(doc) as never }
  hasLinks(): boolean { return !!this.db.prepare('SELECT 1 FROM links LIMIT 1').get() }
  setLink(doc: number, link: { key: string; role: LinkRole } | null, renew = false) {
    this.db.transaction(() => {
      if (!link || renew) this.db.prepare('DELETE FROM links WHERE doc = ?').run(doc)
      if (link) this.db.prepare('INSERT INTO links (doc, key, role) VALUES (?, ?, ?) ON CONFLICT (doc) DO UPDATE SET role = excluded.role').run(doc, link.key, link.role)
    })()
  }
  visit(doc: number, guest: string) { this.db.prepare('INSERT OR IGNORE INTO visits (doc, guest) VALUES (?, ?)').run(doc, guest) }
  /** What a guest can do in a document, or in any of them. */
  guestRole(guest: string, doc: number | null = null): LinkRole | undefined {
    const roles = (this.db.prepare('SELECT role FROM visits JOIN links USING (doc) WHERE guest = ? AND (? IS NULL OR doc = ?)').all(guest, doc, doc) as { role: LinkRole }[]).map(r => r.role)
    return roles.includes('edit') ? 'edit' : roles[0]
  }
  sharePort(): number | null { const row = this.db.prepare("SELECT value FROM settings WHERE key = 'sharePort'").get() as { value: string } | undefined; return row ? Number(row.value) : null }
  setSharePort(port: number) { this.db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('sharePort', ?)").run(String(port)) }

  addMessage(doc: number, m: Pick<Message, 'role' | 'text' | 'status' | 'revisionId'> & { steps?: string[]; script?: string | null; web?: Finding[]; chat?: string | null }) {
    this.db.prepare('INSERT INTO messages (doc, role, text, status, revision, steps, script, web, chat, created) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(doc, m.role, m.text, m.status, m.revisionId, JSON.stringify(m.steps ?? []), m.script ?? null, m.web ? JSON.stringify(m.web) : null, m.chat ?? null, Date.now())
  }

  /** The last one in any conversation. */
  lastMessage(doc: number): { role: Message['role']; chat: string | null } | undefined { return this.db.prepare('SELECT role, chat FROM messages WHERE doc = ? ORDER BY id DESC LIMIT 1').get(doc) as never }

  /** One conversation. With `old`, also what was asked before team mode. */
  messages(doc: number, chat: string | null = null, old = false): Message[] {
    const rows = this.db.prepare('SELECT id, role, text, status, revision AS revisionId, steps, script, web, created AS createdAt FROM messages WHERE doc = ? AND (chat IS ? OR (? AND chat IS NULL)) ORDER BY id').all(doc, chat, old ? 1 : 0) as (Omit<Message, 'steps' | 'web'> & { steps: string; web: string | null })[]
    return rows.map(m => ({ ...m, steps: JSON.parse(m.steps), web: m.web ? JSON.parse(m.web) : null }))
  }
}

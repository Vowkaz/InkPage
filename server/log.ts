import type Database from 'better-sqlite3'
import type { LogEntry, LogEvent, Role } from '../shared/types.ts'

const KEPT = 365 * 24 * 3_600_000
interface Entry { who?: { id: number; name: string } | null; doc?: { id: number; name: string }; subject?: string; role?: Role | null; address?: string }

/** What happened in team mode, for administrators. Never passwords, keys or what is written.
 * Names are copied, because a document can be deleted and its number used again. */
export class Log {
  constructor(private db: Database.Database) {
    db.exec(`CREATE TABLE IF NOT EXISTS log (id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, event TEXT NOT NULL, account INTEGER, name TEXT, doc INTEGER, title TEXT, subject TEXT, role TEXT, address TEXT);
      CREATE INDEX IF NOT EXISTS log_at ON log (at);`)
  }

  add(event: LogEvent, { who, doc, subject, role, address }: Entry = {}) {
    const now = Date.now()
    this.db.prepare('DELETE FROM log WHERE at < ?').run(now - KEPT)
    this.db.prepare('INSERT INTO log (at, event, account, name, doc, title, subject, role, address) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(now, event, who?.id ?? null, who?.name ?? null, doc?.id ?? null, doc?.name ?? null, subject ?? null, role ?? null, address ?? null)
  }

  /** The newest first. */
  list(before: number, limit: number): LogEntry[] {
    const rows = this.db.prepare('SELECT * FROM log WHERE id < ? ORDER BY id DESC LIMIT ?').all(before, limit) as { id: number; at: number; event: LogEvent; account: number | null; name: string; doc: number | null; title: string; subject: string | null; role: Role | null; address: string | null }[]
    return rows.map(r => ({ id: r.id, at: r.at, event: r.event, who: r.account === null ? null : { id: r.account, name: r.name }, doc: r.doc === null ? null : { id: r.doc, name: r.title }, subject: r.subject, role: r.role, address: r.address }))
  }
}

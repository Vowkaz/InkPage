import type Database from 'better-sqlite3'
import { randomBytes } from 'node:crypto'
import type { AccessState, Account, LinkRole, Role } from '../shared/types.ts'
import { UserError } from './errors.ts'

const RANK: Record<Role, number> = { read: 1, edit: 2, manage: 3 }
export const covers = (has: Role, needs: Role) => RANK[has] >= RANK[needs]
/** Stands for every person of the team. No account has this number. */
const TEAM = 0

/** Who can open each document in team mode. Administrators open all of them, and are not written here. */
export class Access {
  constructor(private db: Database.Database) {
    db.exec(`CREATE TABLE IF NOT EXISTS grants (doc INTEGER NOT NULL REFERENCES docs ON DELETE CASCADE, account INTEGER NOT NULL, role TEXT NOT NULL, PRIMARY KEY (doc, account)) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS team_links (doc INTEGER PRIMARY KEY REFERENCES docs ON DELETE CASCADE, code TEXT NOT NULL UNIQUE, role TEXT NOT NULL)`)
  }

  private granted(doc: number, account: number) { return (this.db.prepare('SELECT role FROM grants WHERE doc = ? AND account = ?').get(doc, account) as { role: Role } | undefined)?.role ?? null }

  /** The higher of what the account and the whole team can do. An agent is not part of the team: it only has what it was given. */
  role(doc: number, who: Account): Role | null {
    if (who.admin) return 'manage'
    const own = this.granted(doc, who.id), team = who.kind === 'person' ? this.granted(doc, TEAM) : null
    return own && team ? (covers(own, team) ? own : team) : own ?? team
  }

  /** Says whether anything changed. Null takes the access away. An agent may follow text it reads, so it never decides who else comes in. */
  set(doc: number, who: Account | number | 'team', role: Role | null): boolean {
    if (typeof who === 'object' && who.admin) throw new UserError('Administrators can already open every document.')
    if (role === 'manage' && (who === 'team' || (typeof who === 'object' && who.kind === 'agent'))) throw new UserError('Only a person can manage a document.')
    const id = who === 'team' ? TEAM : typeof who === 'object' ? who.id : who
    if (this.granted(doc, id) === role) return false
    if (!role) this.db.prepare('DELETE FROM grants WHERE doc = ? AND account = ?').run(doc, id)
    else this.db.prepare('INSERT INTO grants (doc, account, role) VALUES (?, ?, ?) ON CONFLICT (doc, account) DO UPDATE SET role = excluded.role').run(doc, id, role)
    return true
  }

  /** The link that opens a document to whoever has it. The code is not a hash, because who manages the document sees it again. */
  link(doc: number) { return (this.db.prepare('SELECT code, role FROM team_links WHERE doc = ?').get(doc) as { code: string; role: LinkRole } | undefined) ?? null }

  /** The code stays when only the role changes. Null ends the link, and whoever came by it keeps what they have. */
  setLink(doc: number, role: LinkRole | null, renew = false) {
    const code = (!renew && this.link(doc)?.code) || randomBytes(32).toString('base64url')
    if (!role) this.db.prepare('DELETE FROM team_links WHERE doc = ?').run(doc)
    else this.db.prepare('INSERT INTO team_links (doc, code, role) VALUES (?, ?, ?) ON CONFLICT (doc) DO UPDATE SET code = excluded.code, role = excluded.role').run(doc, code, role)
  }

  /** Lets an account into the document of a link, and says which one and whether that gave them anything. It never takes away what the account already can do. */
  follow(code: string, who?: Account): { doc: number; gained: boolean } {
    const link = this.db.prepare('SELECT doc, role FROM team_links WHERE code = ?').get(code) as { doc: number; role: LinkRole } | undefined
    if (!link) throw new UserError('This link no longer works. Ask for a new one.', 404)
    const has = who && this.role(link.doc, who)
    const gained = !!who && !(has && covers(has, link.role))
    if (gained) this.set(link.doc, who, link.role)
    return { doc: link.doc, gained }
  }

  state(doc: number, accounts: Account[]): AccessState {
    return { link: this.link(doc), team: this.granted(doc, TEAM), accounts: accounts.filter(a => a.status !== 'cancelled').map(a => ({ id: a.id, name: a.name, kind: a.kind, admin: a.admin, role: a.admin ? 'manage' : this.granted(doc, a.id) })) }
  }
}

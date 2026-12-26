/** A piece of the document, in the JSON of ProseMirror. */
export interface Node { type: string; attrs?: Record<string, any>; content?: Node[]; marks?: Mark[]; text?: string }
export interface Mark { type: string; attrs?: Record<string, any> }

/** What changes from one version to the next. The file the document came from is kept apart and never changes. */
export interface Snapshot { body: Node; header: Node | null; footer: Node | null }
export type Part = keyof Snapshot

/** How a block changed. Positions count characters of the new text, and an image or a locked piece counts as one. */
export interface Change {
  id: string
  kind: 'added' | 'changed' | 'format' | 'removed' | 'moved'
  /** New text, as start and end. */
  ranges?: [number, number][]
  /** Text that is gone, and where it was. */
  gone?: { at: number; text: string }[]
  /** For a removed block: its text, and the block that was before it, or null at the start. */
  text?: string
  after?: string | null
}

/** Looks of a piece of text or a paragraph. Lengths are in points. */
export interface Css {
  font?: string; size?: number; bold?: boolean; italic?: boolean; underline?: boolean; strike?: boolean; caps?: boolean; smallCaps?: boolean; hidden?: boolean
  color?: string; fill?: string; script?: 'super' | 'sub'
  align?: 'left' | 'center' | 'right' | 'justify'
  before?: number; after?: number; left?: number; right?: number; first?: number
  /** A multiple of the size of the text, or an exact height. */
  line?: number; lineExact?: number
  /** Before this paragraph a new page starts. */
  pageBreak?: boolean
  /** Lines over and under the paragraph. */
  ruleTop?: string; ruleBottom?: string
}
export interface StyleLook { id: string; name: string; kind: 'paragraph' | 'character'; css: Css; level?: number; num?: string; numLevel?: number; next?: string }
export interface ListLevel { format: string; text: string; start: number; left: number; hanging: number }
/** `key` is shared by the lists that count together. */
export interface ListLook { key: string; levels: ListLevel[]; restart?: boolean }
export interface Look {
  page: { width: number; height: number; top: number; right: number; bottom: number; left: number }
  base: Css
  /** The style of a paragraph that names none. */
  normal: string
  styles: StyleLook[]
  lists: Record<string, ListLook>
  /** The fonts of the theme, by the name a run uses for them. */
  fonts: Record<string, string>
}

/** Who made a change. The id is the same for as long as the person uses the same browser. */
export interface Author { id: string; name: string }
/** Someone who has the document open. `n` tells them apart, and gives them a color. */
export interface Person extends Author { n: number; at?: Place }
/** Where the cursor of someone is, or what they have selected. */
export interface Place { part: Part; from: number; to: number }

/** Someone of the team, or a program with a key. The account stays after it is cancelled, for the history. */
export interface Account { id: number; name: string; kind: 'person' | 'agent'; admin: boolean; status: 'invited' | 'active' | 'cancelled' }
/** Whether there are accounts, and whose this one is. A `guest` came by the link of a document in personal mode. */
export interface SessionState { team: boolean; account: Account | null; guest?: true }

/** What someone can do with a document: open and export it, change it, or also decide who else can. */
export type Role = 'read' | 'edit' | 'manage'
/** What a link lets people do. */
export type LinkRole = 'read' | 'edit'
/** Who can open a document in team mode. `team` is every person, but not the agents. */
export interface AccessState { link: { code: string; role: LinkRole } | null; team: Role | null; accounts: (Pick<Account, 'id' | 'name' | 'kind' | 'admin'> & { role: Role | null })[] }
export type LogEvent = 'team-on' | 'team-off' | 'signed-in' | 'sign-in-failed' | 'key-failed' | 'signed-out' | 'joined' | 'password-changed'
  | 'account-added' | 'account-renewed' | 'account-cancelled' | 'access' | 'opened' | 'exported' | 'renamed' | 'deleted' | 'link' | 'linked'
/** `who` is null for the command on the computer and for whoever is not known. `subject` is the account that was changed, or the old name of a document.
 * In `access`, no subject is the whole team, and no role means it was taken away. In the events of accounts, `manage` is an administrator. */
export interface LogEntry { id: number; at: number; event: LogEvent; who: { id: number; name: string } | null; doc: { id: number; name: string } | null; subject: string | null; role: Role | null
  /** Only for what failed. */
  address: string | null }

export interface Address { ip: string; kind: 'network' | 'tailscale' }
export type ShareState = { on: false } | { on: true; key: string; role: LinkRole; port: number; addresses: Address[] }

export interface Revision {
  id: number
  kind: 'import' | 'claude' | 'manual' | 'undo'
  label: string
  changes: Change[]
  /** Everyone who wrote in it, when that is known. */
  authors: Author[]
  createdAt: number
}

/** What a web search brought back for one question. */
export interface Finding {
  question: string
  answer: string
  /** Something the person should know, such as sources that disagree. */
  note?: string
  sources: { title: string; url: string }[]
}

export interface Message {
  id: number
  role: 'user' | 'claude'
  text: string
  status: 'ok' | 'cancelled' | 'error'
  revisionId: number | null
  /** What changed, one line each. */
  steps: string[]
  script: string | null
  /** What was looked up on the web for this answer. */
  web: Finding[] | null
  createdAt: number
}

export interface DocInfo { id: number; name: string; updatedAt: number
  /** What this account can do with it, in the list of team mode. */
  role?: Role }

export interface DocState extends Omit<DocInfo, 'role'> {
  /** Goes up with every change to the content, and is kept when the app restarts. */
  version: number
  /** The page that wrote this version, which already shows it. */
  by: string | null
  messages: Message[]
  revisions: Revision[]
  turn: TurnState | null
  live: LiveAt | null
  /** The last changes could not be saved, and are only in the memory of the app. */
  unkept?: true
  /** What whoever asks can do. */
  role: 'owner' | Role
}
/** How many steps each part has had since `epoch` began, or null for a part that is not there. */
export type Versions = Record<Part, number | null>
export interface LiveAt { epoch: string; versions: Versions }
export interface DocContent extends Snapshot, LiveAt { version: number; look: Look }

/** Steps of ProseMirror that follow version `from` of a part, and the page that made each. */
export interface StepBatch { part: Part; from: number; steps: object[]; clients: string[] }

/** What the person has selected: the blocks it touches and the words, or only where the cursor is. */
export interface Selection { blocks: string[]; text: string }

export type Phase = 'writing' | 'searching' | 'running' | 'checking' | 'fixing'
/** `other` is a request of someone else, whose conversation is not shown. */
export interface TurnState { phase: Phase; other?: true }

export type ServerEvent =
  | { type: 'state'; state: DocState }
  | { type: 'phase'; phase: Phase }
  | { type: 'steps'; epoch: string; batches: StepBatch[] }
  /** Somebody added a header or a footer, still empty. */
  | { type: 'people'; people: Person[] }
  /** Which of them is this page. */
  | { type: 'you'; n: number; id: string }
  | { type: 'gone' }
  | { type: 'part'; epoch: string; part: Part; node: Node }

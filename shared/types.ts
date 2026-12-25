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

export interface Revision {
  id: number
  kind: 'import' | 'claude' | 'manual' | 'undo'
  label: string
  changes: Change[]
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

export interface DocInfo { id: number; name: string; updatedAt: number }

export interface DocState extends DocInfo {
  /** Goes up with every change to the content, and is kept when the app restarts. */
  version: number
  /** The page that wrote this version, which already shows it. */
  by: string | null
  messages: Message[]
  revisions: Revision[]
  turn: TurnState | null
}
export interface DocContent extends Snapshot { version: number; look: Look }

/** What the person has selected: the blocks it touches and the words, or only where the cursor is. */
export interface Selection { blocks: string[]; text: string }

export type Phase = 'writing' | 'searching' | 'running' | 'checking' | 'fixing'
export interface TurnState { phase: Phase }

export type ServerEvent =
  | { type: 'state'; state: DocState }
  | { type: 'phase'; phase: Phase }

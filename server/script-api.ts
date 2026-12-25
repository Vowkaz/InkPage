/** Runs inside the sandbox before the script. `__host` is the only door to the document. */
export const PRELUDE = `
const { blocks, get, find, replace, setText, insert, remove, move, format, table, styles, log, reply } = (() => {
  const host = globalThis.__host
  delete globalThis.__host
  const call = (name, ...args) => {
    const r = JSON.parse(host(name, JSON.stringify(args.map(a => (a === undefined ? null : a)))))
    if ('error' in r) throw new Error(r.error)
    return r.value
  }
  const many = v => (Array.isArray(v) ? v : [v]).map(x => (x && typeof x === 'object' && x.id ? x.id : x))
  const one = v => many(v)[0]
  return {
    blocks: (part = 'body') => call('blocks', part),
    get: id => call('get', one(id)),
    find: text => call('find', text instanceof RegExp ? { source: text.source, flags: text.flags } : text),
    replace: (text, to, id) => call('replace', text, to, id === undefined ? null : one(id)),
    setText: (id, content) => call('setText', one(id), content),
    insert: (where, what) => call('insert', where, (Array.isArray(what) ? what : [what]).map(b => (typeof b === 'string' ? { text: b } : b))),
    remove: ids => call('remove', many(ids)),
    move: (ids, where) => call('move', many(ids), where),
    format: (ids, looks, words) => call('format', many(ids), looks, words),
    styles: () => call('styles'),
    table: of => {
      const id = one(of)
      return {
        id,
        get rows() { return call('tableText', id).length },
        get: () => call('tableText', id),
        set: (row, column, content) => call('setCell', id, row, column, content),
        fill: (row, column, color) => call('fillCell', id, row, column, color),
        insertRow: (at, values = []) => call('insertRow', id, at, values),
        deleteRow: at => call('deleteRow', id, at),
        insertColumn: (at, values = []) => call('insertColumn', id, at, values),
        deleteColumn: at => call('deleteColumn', id, at),
        merge: (row, column, rows, columns) => call('mergeCells', id, row, column, rows, columns),
        split: (row, column) => call('splitCell', id, row, column),
        borders: (kind, color) => call('borders', id, kind, color),
      }
    },
    log: (...values) => call('log', values.map(v => (typeof v === 'string' ? v : JSON.stringify(v) ?? String(v))).join(' ')),
    reply: text => call('reply', String(text)),
  }
})()
const console = { log, warn: log, error: log }
`

export const API_DOC = `Every paragraph and table is a block with a fixed id, shown at the start of its line in <document>. An id keeps meaning the same block for the whole script, whatever moves around it.
Content is a string, or an array that mixes strings and { text, bold, italic, underline, strike, color: "#rrggbb", highlight: "yellow", size: points, font, script: "super" | "sub", link: "https://..." }. In that array, { field: "page" } is the number of the page and { field: "pages" } how many there are, which Word counts: ["Página ", { field: "page" }, " de ", { field: "pages" }], in the header or the footer. A \\n is a line break inside the paragraph. There is no Markdown or HTML: asterisks and tags would show as they are.

replace(text, to, id?)            changes words where they are and keeps how they look; in the whole document, header and footer included, or in one block. Returns how many times. Exact and case-sensitive. The best way to make a small change
setText(id, content)              rewrites a paragraph, keeping its style, alignment and font
insert(where, blocks)             adds one block or an array of them, in order, and returns their ids. where is { after: id }, { before: id }, { start: "body" }, { end: "body" }, or the same with "header" and "footer". An id of a paragraph in a cell adds inside that cell
    a paragraph: { text: content, style?, align?, list?, level?, bold?, lineSpacing?, ... }, or just a string
      style: one of styles in <document>, such as "heading 1"; without it, normal text
      list: "bullet", "number", or "clause" for a contract: 1., 1.1., 1.1.1., where all the clauses count together. With level 0 to 8. Never type the bullet or the number: the app writes them. A numbered item goes on with the list beside it; restart: true starts a new one
      A new paragraph looks like the closest one of the same style and kind of list. like: id makes it look like that one instead, bold and centering included: use it when titles or clauses are made with formatting and not with styles
    a table: { table: [["Item", "Price"], ["Pen", "10"]], widths?: [3, 1] }. The first row is the header, unless header: false. Cells take content
      lineSpacing: 1, 1.5...; spaceBefore, spaceAfter, indentLeft, indentRight and firstLine, in points (1 cm is 28.35)
    a line across the page: { rule: true }
    places to sign, two on each row, with the lines to write under each: { signatures: [["Ana Souza", "CPF 000.000.000-00"], ["[name]", "[document]"]] }. Use it instead of underscores
    a new page: { pageBreak: true }
remove(ids)
move(ids, where)
format(ids, { style, align: "left" | "center" | "right" | "justify", list: "bullet" | "number" | "clause" | null, level, lineSpacing, spaceBefore, spaceAfter, indentLeft, indentRight, firstLine, bold, italic, ... }, words?)     changes only what is given; null removes. With words, only that text inside the paragraphs, for the looks of text
table(id)                         rows and columns start at 0:
  t.rows, t.get()                 the number of rows, and the text of every cell as a 2D array
  t.set(row, column, content), t.fill(row, column, "#rrggbb")
  t.insertRow(before, values), t.deleteRow(row), t.insertColumn(before, values), t.deleteColumn(column)     a new row looks like the one above it
  t.merge(row, column, rows, columns), t.split(row, column)     here a merged cell counts for every row and column it covers. Rows merged whole become one
  t.borders("all" | "outline" | "horizontal" | "none", "#rrggbb"?)
blocks(part?)                     [{ id, type: "paragraph" | "table" | "locked", text, style, list, level, align, table, row, column }] of "body", "header" or "footer"; what is in a table has the id of its table and its place
get(id)                           one of those, with its whole text
find(text or /regex/g)            [{ id, text }] of the paragraphs that have it
styles()                          names of the styles
log(...values)                    shows you values when the result is checked
reply(text)                       only for requests that change nothing`

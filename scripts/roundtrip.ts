// Opens every .docx of a folder and checks that nothing is lost: npx tsx scripts/roundtrip.ts folder [folder for the edited copies]
import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { canon, readDocx } from '../server/docx-read.ts'
import { writeDocx } from '../server/docx-write.ts'
import { elements, Package, toXml } from '../server/docx-xml.ts'
import { walk } from '../shared/text.ts'
import type { Node, Snapshot } from '../shared/types.ts'

const [dir, out] = process.argv.slice(2)
const files = (readdirSync(dir, { recursive: true }) as string[]).filter(f => f.endsWith('.docx') && !basename(f).startsWith('~'))
const media = () => undefined
const anonymous = (n: Node): Node => ({ ...n, ...(n.attrs && { attrs: { ...n.attrs, ...('id' in n.attrs && { id: null }) } }), ...(n.content && { content: n.content.map(anonymous) }) })
/** A file that does not say how wide its columns are gets it said, because Word expects it. That is no loss. */
const unsized = (n: Node): boolean => (n.type === 'tableCell' && !n.attrs?.colwidth) || !!n.content?.some(unsized)
const noWidths = (n: Node): Node => ({ ...n, ...(n.type === 'tableCell' && { attrs: { ...n.attrs, colwidth: null, wide: null, cpr: String(n.attrs?.cpr ?? '').replace(/<w:tcW [^>]*>/g, '') } }), ...(n.content && { content: n.content.map(noWidths) }) })
const compared = (n: Node, original: Node) => canon(anonymous(unsized(original) ? noWidths(n) : n))
let bad = 0, refused = 0
for (const f of files) {
  const data = readFileSync(join(dir, f))
  try {
    let pkg, open
    try { pkg = await Package.open(data); open = await readDocx(pkg) } catch (e) { refused++; console.log(`refused  ${f}: ${(e as Error).message}`); continue }
    const main = await pkg.main(), before = await pkg.text(main)
    const say = (what: string) => { bad++; console.log(`WRONG    ${f}: ${what}`) }

    const same = await Package.open(await writeDocx(data, open.snapshot, media))
    if (await same.text(main) !== before) say('changed without an edit')

    const edited: Snapshot = structuredClone(open.snapshot)
    const target = [...walk(edited.body)].find(b => b.node.type === 'paragraph' && b.node.content?.some(n => n.type === 'text'))
    if (target) {
      target.node.content!.find(n => n.type === 'text')!.text += ' EDITED'
      const file = await writeDocx(data, edited, media)
      if (out) writeFileSync(join(out, f.replaceAll('/', '_')), file)
      const p = await Package.open(file), again = await readDocx(p)
      const [a, b] = [open.sources.body!.root, again.sources.body!.root].map(r => elements(r).map(toXml))
      const differ = a.filter((x, i) => x !== b[i]).length
      if (a.length !== b.length || differ !== 1) say(`an edit in one block changed ${differ} of ${a.length}, now ${b.length}`)
      if (compared(again.snapshot.body, edited.body) !== compared(edited.body, edited.body)) say('the edited text did not come back')
    }
    // Without ids nothing is found in the original, so every block is written from the model.
    const fresh = Object.fromEntries(Object.entries(open.snapshot).map(([k, v]) => [k, v && anonymous(v)])) as unknown as Snapshot
    let n = 0
    for (const part of [fresh.body, fresh.header, fresh.footer]) for (const b of walk(part)) b.node.attrs!.id = `new${n++}`
    const rebuilt = await writeDocx(data, fresh, media)
    if (out) writeFileSync(join(out, `rebuilt_${f.replaceAll('/', '_')}`), rebuilt)
    const back = await readDocx(await Package.open(rebuilt))
    for (const k of ['body', 'header', 'footer'] as const) {
      const [x, y] = [open.snapshot[k], back.snapshot[k]].map(s => s && compared(s, open.snapshot[k]!))
      if (x !== y) { let i = 0; while (x![i] === y![i]) i++; say(`${k} rebuilt differs: …${x!.slice(Math.max(0, i - 80), i + 120)}\n     became …${y!.slice(Math.max(0, i - 80), i + 120)}`) }
    }
  } catch (e) { bad++; console.log(`FAILED   ${f}: ${(e as Error).stack?.split('\n').slice(0, 4).join('\n')}`) }
}
console.log(`${files.length} files, ${refused} refused, ${bad} problems`)
process.exit(bad ? 1 : 0)

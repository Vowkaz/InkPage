// Checks that the installed `claude` can write and edit a document, on the subscription login.
//   npx tsx scripts/probe.ts [--web] [--file contract.docx] ["what to ask"]
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { perform } from '../server/agent.ts'
import { describe } from '../server/context.ts'
import { readDocx } from '../server/docx-read.ts'
import { writeDocx } from '../server/docx-write.ts'
import { Package } from '../server/docx-xml.ts'
import { blank } from '../server/template.ts'

const { values, positionals } = parseArgs({ options: { web: { type: 'boolean', default: false }, file: { type: 'string' }, out: { type: 'string' } }, allowPositionals: true })
async function main() {
  const base = values.file ? readFileSync(values.file) : await blank()
  const { snapshot, look } = await readDocx(await Package.open(base))
  const started = Date.now()
  const time = () => `${((Date.now() - started) / 1000).toFixed(1)}s`
  const res = await perform({
    text: positionals[0] ?? 'Write a short proposal for a website, with a title, two headings, a numbered list and a table of prices', model: 'sonnet', web: values.web, snapshot, look, history: [],
    cwd: mkdtempSync(join(tmpdir(), 'inkpage-probe-')), signal: new AbortController().signal, onPhase: p => console.log(time(), p),
  })
  console.log(time(), 'end')
  console.log(res.script)
  if (res.web) console.log(JSON.stringify(res.web, null, 1))
  if ('snapshot' in res && res.snapshot) {
    console.log(res.summary, describe(res.snapshot, look))
    if (values.out) writeFileSync(values.out, await writeDocx(base, res.snapshot, () => undefined))
  } else console.log(res)
  return 'error' in res ? 1 : 0
}
void main().then(code => process.exit(code))

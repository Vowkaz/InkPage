import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import JSZip from 'jszip'
import { UserError } from './docs.ts'

const LIMIT_MS = 90_000
const command = () => process.env.INKPAGE_SOFFICE_BIN || 'soffice'
const run = (args: string[], cwd?: string) => new Promise<boolean>(resolve => { execFile(command(), args, { timeout: LIMIT_MS, cwd }, e => resolve(!e)) })

let found = false
/** Whether LibreOffice is here to make PDFs. Only a yes is remembered: it can be installed while the app runs. */
export const hasPdf = async () => found ||= await run(['--version'])

/** Computers rarely have Archivo, the font of new documents. Word finds Arial by itself then, and LibreOffice has to be told. */
async function withFallback(docx: Buffer): Promise<Buffer> {
  const zip = await JSZip.loadAsync(docx)
  for (const f of zip.file(/^word\/[^/]+\.xml$/)) {
    const xml = await f.async('string')
    if (xml.includes('="Archivo"')) zip.file(f.name, xml.replaceAll('="Archivo"', '="Archivo;Arial"'))
  }
  return zip.generateAsync({ type: 'nodebuffer' })
}

/** Images and other files that a document only points to are not fetched: that would tell their owner it was opened. */
const OFFLINE = `<?xml version="1.0" encoding="UTF-8"?>
<oor:items xmlns:oor="http://openoffice.org/2001/registry" xmlns:xs="http://www.w3.org/2001/XMLSchema" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"><item oor:path="/org.openoffice.Office.Common/Security/Scripting"><prop oor:name="BlockUntrustedRefererLinks" oor:op="fuse"><value>true</value></prop></item></oor:items>`

let last: Promise<unknown> = Promise.resolve(), waiting = 0
/** One at a time, because each one is a whole LibreOffice. */
export async function toPdf(docx: Buffer): Promise<Buffer | null> {
  if (waiting >= 5) throw new UserError('Too many PDFs are being made. Try again in a moment.', 429)
  waiting++
  const mine = last.then(() => make(docx))
  last = mine.catch(() => {})
  try { return await mine } finally { waiting-- }
}

/** Makes a PDF with LibreOffice, in a folder and with a profile that last only for this. */
async function make(docx: Buffer): Promise<Buffer | null> {
  const dir = await mkdtemp(join(tmpdir(), 'inkpage-pdf-'))
  try {
    await mkdir(join(dir, 'profile', 'user'), { recursive: true })
    await writeFile(join(dir, 'profile', 'user', 'registrymodifications.xcu'), OFFLINE)
    await writeFile(join(dir, 'document.docx'), await withFallback(docx))
    await run(['--headless', '--norestore', `-env:UserInstallation=${pathToFileURL(join(dir, 'profile'))}`, '--convert-to', 'pdf', '--outdir', dir, join(dir, 'document.docx')], dir)
    return await readFile(join(dir, 'document.pdf')).catch(() => null)
  } finally { await rm(dir, { recursive: true, force: true }) }
}

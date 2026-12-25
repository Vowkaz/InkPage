import { execFile } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import JSZip from 'jszip'

const LIMIT_MS = 90_000
const command = () => process.env.INKPAGE_SOFFICE_BIN || 'soffice'
const run = (args: string[], cwd?: string) => new Promise<boolean>(resolve => { execFile(command(), args, { timeout: LIMIT_MS, cwd }, e => resolve(!e)) })

let found: Promise<boolean> | undefined
/** Whether LibreOffice is here to make PDFs. */
export const hasPdf = () => found ??= run(['--version'])

/** Computers rarely have Archivo, the font of new documents. Word finds Arial by itself then, and LibreOffice has to be told. */
async function withFallback(docx: Buffer): Promise<Buffer> {
  const zip = await JSZip.loadAsync(docx)
  for (const f of zip.file(/^word\/[^/]+\.xml$/)) {
    const xml = await f.async('string')
    if (xml.includes('="Archivo"')) zip.file(f.name, xml.replaceAll('="Archivo"', '="Archivo;Arial"'))
  }
  return zip.generateAsync({ type: 'nodebuffer' })
}

/** Makes a PDF with LibreOffice, in a folder and with a profile that last only for this. */
export async function toPdf(docx: Buffer): Promise<Buffer | null> {
  const dir = await mkdtemp(join(tmpdir(), 'inkpage-pdf-'))
  try {
    await writeFile(join(dir, 'document.docx'), await withFallback(docx))
    await run(['--headless', '--norestore', `-env:UserInstallation=${pathToFileURL(join(dir, 'profile'))}`, '--convert-to', 'pdf', '--outdir', dir, join(dir, 'document.docx')], dir)
    return await readFile(join(dir, 'document.pdf')).catch(() => null)
  } finally { await rm(dir, { recursive: true, force: true }) }
}

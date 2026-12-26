import { readFileSync, readdirSync } from 'node:fs'
import { expect, it } from 'vitest'
import { type Lang, texts, translate } from '../web/src/texts.ts'

const messages = [
  'The password needs at least 10 characters.',
  'Done.', 'Stopped. No changes were kept.', 'Only the owner of this InkPage can do that.', 'This link no longer works. Ask for a new one.', 'Sharing only works on the computer that runs InkPage.', 'No changes were kept.', 'Nothing needed to change.', 'Something went wrong in the app. No changes were kept.', 'The result still was not right after 4 tries.',
  'Opened a.docx', 'Created', 'Edited by hand', 'Undid: Edited by hand', 'A request to Claude', 'Undid: A request to Claude', 'Too many PDFs are being made. Try again in a moment.', 'Added 1 paragraph', 'Rewrote 2 paragraphs', 'Formatted 3 paragraphs', 'Moved 1 paragraph', 'Removed 4 paragraphs',
  'Your Claude subscription limit has been reached. It resets at 12/23/2026, 5:00:00 PM.', 'Claude stopped with an error: exit code 1', 'Claude needed to search the web again, and each request can search only once. Try asking for less at a time.\n\nNo changes were kept.',
]
/** The messages for the person, taken from the code, so that a new one cannot be forgotten. */
const written = readdirSync('server').flatMap(f => [...readFileSync(`server/${f}`, 'utf8').matchAll(/(?:UserError\(|new Error\()(?:x \? \w+ : )?'((?:This|That|Only|Claude|The request|No file|PDFs|LibreOffice|Signing|Sign in|Sharing|Could|In team|Administrators|The name|The current|Too many|There is already|Team mode)[^']*)'/g)].map(m => m[1])).filter(m => !/block|cell|table has/.test(m))

it('translates every message of the server', () => {
  expect(written.length).toBeGreaterThan(38)
  for (const lang of ['pt', 'zh', 'ru', 'ja'] as Lang[]) for (const m of [...messages, ...written]) {
    const said = translate(texts[lang], m)
    expect(said, `${lang}: ${m}`).not.toBe(m)
    expect(said, `${lang}: ${m}`).not.toMatch(/undefined|No changes/)
  }
})
it('leaves alone what Claude wrote', () => {
  const words = 'O prazo é de 10 dias.\nChanged my mind in the end.'
  expect(translate(texts.pt, words)).toBe(words)
})

#!/usr/bin/env node
// Stands in for the `claude` CLI: gives the answers in FAKE_REPLIES, one per call.
import { appendFileSync, existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createInterface } from 'node:readline'
const args = process.argv.slice(2)
// With FAKE_LOGIN, a file that exists once signed in. Its name plus `.browser` is a sign-in finished in the browser.
// A guest has a folder, and only counts as signed in by what is there.
const home = /[\\/](guests|accounts)[\\/]/.test(process.env.CLAUDE_CONFIG_DIR ?? '') ? process.env.CLAUDE_CONFIG_DIR : null
const signedIn = home ? `${home}/signed-in` : process.env.FAKE_LOGIN
if (args[0] === 'auth' && args[1] === 'login') {
  const done = () => { writeFileSync(signedIn, ''); process.exit(0) }
  const link = 'https://claude.ai/oauth/authorize?code=true&state=fake'
  process.stdout.write('Opening browser to sign in…\nIf the browser didn\'t open, visit:\n\x1b]8;;https://claude.ai/oauth/auth')
  await new Promise(r => setTimeout(r, 30))
  process.stdout.write(`orize?code=true&state=fake\x07${link}\x1b]8;;\x07\nPaste code here if prompted > `)
  setInterval(() => { if (existsSync(`${signedIn}.browser`)) done() }, 20)
  createInterface({ input: process.stdin }).on('line', l => { if (l === 'good#code') done(); if (l === 'slow#code') return; console.error("Couldn't log in: That code wasn't accepted."); process.exit(1) })
  await new Promise(() => {})
}
if (args[0] === 'auth' && args[1] === 'logout') { if (!existsSync(`${signedIn}.stuck`)) rmSync(signedIn, { force: true }); process.exit(0) }
if (args[0] === 'auth' && signedIn) { console.log(JSON.stringify(existsSync(signedIn) ? { loggedIn: true, email: 'ana@example.com', subscriptionType: 'max' } : { loggedIn: false })); process.exit(0) }
if (args[0] === 'auth') { console.log(JSON.stringify({ loggedIn: true })); process.exit(0) }
if (home && !existsSync(signedIn)) { console.error('Not logged in · Please run /login'); process.exit(1) }
let input = ''
for await (const d of process.stdin) input += d
const { FAKE_LOG: log, FAKE_REPLIES: replies } = process.env
const call = existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').length : 0
const at = args.indexOf('--resume')
appendFileSync(log, JSON.stringify({ input, session: at > 0 ? args[at + 1] : null, tools: args[args.indexOf('--tools') + 1], allowed: args.includes('--allowedTools') ? args[args.indexOf('--allowedTools') + 1] : null, ...(home && { home, leak: Object.keys(process.env).filter(k => /^(ANTHROPIC_(?!CONFIG_DIR)|CLAUDE_CODE_)/.test(k)) }) }) + '\n')
const reply = JSON.parse(readFileSync(replies, 'utf8'))[call]
const out = m => console.log(JSON.stringify(m))
out({ type: 'system', subtype: 'init', session_id: `session-${call}` })
if (reply?.hang) await new Promise(r => setTimeout(r, 60_000))
if (typeof reply !== 'string') { out({ type: 'result', is_error: true, result: reply?.fail ?? 'no reply left' }); process.exit(1) }
out({ type: 'result', is_error: false, result: reply })

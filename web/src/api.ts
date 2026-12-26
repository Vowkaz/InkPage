import { fromServer, t } from './lang.ts'
import { tabKey } from './me.ts'

export class ApiError extends Error { status: number; constructor(message: string, status: number) { super(message); this.status = status } }

/** Called when the server no longer knows who this is. `session.ts` sets it. */
export const onStranger = { run: () => {} }

async function call(method: string, url: string, body?: unknown): Promise<Response> {
  const form = body instanceof FormData
  let res: Response
  try {
    res = await fetch(`/api${url}`, { method, ...(body !== undefined && { body: form ? body : JSON.stringify(body) }), headers: { 'x-inkpage-tab': tabKey, ...(body !== undefined && !form && { 'content-type': 'application/json' }) } })
  } catch { throw new ApiError(t.value.notRunning, 0) }
  if (res.ok) return res
  // Coming in, and asking who this is, answer for themselves.
  if (res.status === 401 && url !== '/invite' && !(url === '/session' && method !== 'DELETE')) onStranger.run()
  const said = await res.json().catch(() => null) as { error?: string } | null
  throw new ApiError(said?.error ? fromServer(said.error) : t.value.errorCode(res.status), res.status)
}

export async function api<T = void>(method: string, url: string, body?: unknown): Promise<T> {
  const text = await (await call(method, url, body)).text()
  return (text ? JSON.parse(text) : undefined) as T
}

/** Fetched here, and not by a link, so that an error is shown in the page. */
export async function download(url: string, name: string) {
  const a = document.createElement('a')
  a.href = URL.createObjectURL(await (await call('GET', url)).blob())
  a.download = name
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 60_000)
}

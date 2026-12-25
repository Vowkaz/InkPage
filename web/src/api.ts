import { fromServer, t } from './lang.ts'

export class ApiError extends Error { status: number; constructor(message: string, status: number) { super(message); this.status = status } }

async function call(method: string, url: string, body?: unknown): Promise<Response> {
  const form = body instanceof FormData
  let res: Response
  try {
    res = await fetch(`/api${url}`, { method, ...(body !== undefined && { body: form ? body : JSON.stringify(body) }), headers: body !== undefined && !form ? { 'content-type': 'application/json' } : {} })
  } catch { throw new ApiError(t.value.notRunning, 0) }
  if (res.ok) return res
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

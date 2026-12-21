import { useEffect, useState } from 'react'
const storyRoute = /^\/stories\/([a-z0-9-]+)\/?$/i

export function readStoryId(pathname: string) {
  return storyRoute.exec(pathname)?.[1]
}

export function storyHref(id: string) {
  return `/stories/${encodeURIComponent(id)}`
}

export function storiesApi(id?: string) {
  return id ? `/api${storyHref(id)}` : '/api/stories'
}

export class StoryApiError extends Error {
  constructor(public readonly status: number, public readonly code?: string) {
    super('Story request failed')
  }
}

export async function requestStoryApi<T>(
  path: string,
  onUnauthorized: () => void,
  options: { method?: 'POST' | 'PATCH' | 'PUT' | 'DELETE'; body?: object; signal?: AbortSignal; userId?: string; cache?: 'no-store' } = {},
): Promise<T> {
  const { method, body, signal } = options
  const response = await fetch(path, {
    method,
    signal,
    cache: options.cache,
    headers: {
      ...(body !== undefined && { 'Content-Type': 'application/json' }),
      ...(options.userId && { 'X-Inku-User': options.userId }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  if (!response.ok) {
    if (response.status === 401 && !signal?.aborted) onUnauthorized()
    const body = await response.json().catch(() => undefined) as { error?: { code?: unknown } } | undefined
    const code = body?.error?.code
    throw new StoryApiError(response.status, typeof code === 'string' ? code : undefined)
  }
  return response.status === 204 ? undefined as T : response.json()
}

type Resource<T> =
  | { status: 'loading' }
  | { status: 'error'; notFound: boolean }
  | { status: 'ready'; data: T }

export function useStoryResource<T>(path: string, onUnauthorized: () => void, userId: string) {
  const [attempt, setAttempt] = useState(0)
  const [resource, setResource] = useState<Resource<T>>({ status: 'loading' })

  useEffect(() => {
    const controller = new AbortController()
    void requestStoryApi<T>(path, onUnauthorized, { signal: controller.signal, userId }).then(
      (data) => {
        if (!controller.signal.aborted) setResource({ status: 'ready', data })
      },
      (error: unknown) => {
        if (!controller.signal.aborted) {
          setResource({ status: 'error', notFound: error instanceof StoryApiError && error.status === 404 })
        }
      },
    )
    return () => controller.abort()
  }, [attempt, onUnauthorized, path, userId])

  function reload() {
    setResource({ status: 'loading' })
    setAttempt((value) => value + 1)
  }

  return { resource, setResource, reload }
}

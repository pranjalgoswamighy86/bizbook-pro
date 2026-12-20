/** Helpers for parsing chat-completions-compatible server-sent event streams. */

/**
 * Normalize SSE line endings without consuming a trailing CR that may be the
 * first half of a CRLF pair split across network chunks. Pass final=true when
 * the stream has ended and no additional chunk can complete the pair.
 */
export function normalizeSseNewlines(chunk: string, final = false): string {
  const normalized = chunk.replace(/\r\n/g, '\n').replace(/\r/g, '\n')
  if (!final && chunk.endsWith('\r')) {
    return `${normalized.slice(0, -1)}\r`
  }
  return normalized
}

export function splitSseFrames(buffer: string): { frames: string[]; remainder: string } {
  const parts = buffer.split('\n\n')
  return { frames: parts.slice(0, -1), remainder: parts[parts.length - 1] ?? '' }
}

export function getSseData(frame: string): string | null {
  const data = frame.split('\n')
    .filter(line => line.startsWith('data:'))
    .map(line => line.slice(5).replace(/^ /, ''))
    .join('\n')
  return !data || data === '[DONE]' ? null : data
}

/** Bound requested inference timeouts so callers cannot disable the watchdog. */
export function resolveLocalLLMTimeoutMs(requested: number | undefined, fallback = 90000): number {
  const value = Number(requested)
  const candidate = Number.isFinite(value) && value > 0 ? value : fallback
  return Math.min(Math.max(candidate, 15000), 120000)
}

/** Bound stream idle time separately from total inference time. */
export function resolveLocalLLMIdleTimeoutMs(requested: number | undefined, fallback = 15000): number {
  const value = Number(requested)
  const candidate = Number.isFinite(value) && value > 0 ? value : fallback
  return Math.min(Math.max(candidate, 5000), 30000)
}

/**
 * Forward an optional caller cancellation to an inference AbortController.
 * Returns a cleanup callback so completed requests do not retain listeners.
 */
export function relayAbortSignal(
  source: AbortSignal | undefined,
  target: AbortController,
): () => void {
  if (!source) return () => undefined
  const abortTarget = () => target.abort()
  if (source.aborted) {
    abortTarget()
  } else {
    source.addEventListener('abort', abortTarget, { once: true })
  }
  return () => source.removeEventListener('abort', abortTarget)
}

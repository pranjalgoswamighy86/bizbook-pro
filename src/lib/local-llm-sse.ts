/** Helpers for parsing OpenAI-compatible server-sent event streams. */
export function normalizeSseNewlines(chunk: string): string {
  return chunk.replace(/\r\n/g, '\n').replace(/\r/g, '\n')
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

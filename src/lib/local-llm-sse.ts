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

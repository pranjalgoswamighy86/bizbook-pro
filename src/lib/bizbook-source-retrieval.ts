export type KnowledgeChunk = { path: string; title: string; startLine: number; endLine: number; text: string }
export type KnowledgeHit = KnowledgeChunk & { score: number }

const STOP = new Set(['the','and','for','with','from','this','that','how','what','why','where','when','does','can','are','was','were','will','would','should','into','not','you','your','bizbook','pro'])

export function knowledgeTokens(text: string): string[] {
  return text.toLowerCase().split(/[^\p{L}\p{N}_]+/u).filter(token => token.length > 1 && !STOP.has(token))
}

export function retrieveKnowledge(query: string, chunks: KnowledgeChunk[], maxHits = 4, maxChars = 3800): KnowledgeHit[] {
  const terms = [...new Set(knowledgeTokens(query))].slice(0, 18)
  if (!terms.length || !chunks.length) return []
  const queryPhrase = query.trim().toLowerCase()
  const hits = chunks.map(chunk => {
    const text = chunk.text.toLowerCase()
    const pathTokens = knowledgeTokens(chunk.path)
    let score = 0
    for (const term of terms) {
      const count = text.split(term).length - 1
      if (count) score += Math.min(count, 3) * 2
      if (pathTokens.includes(term)) score += 4
      if (chunk.title.toLowerCase().includes(term)) score += 2
    }
    if (queryPhrase.length > 5 && text.includes(queryPhrase)) score += 8
    return { ...chunk, score }
  }).filter(hit => hit.score > 0).sort((a, b) => b.score - a.score || a.path.localeCompare(b.path))
  const selected: KnowledgeHit[] = []
  let size = 0
  const seenPaths = new Map<string, number>()
  for (const hit of hits) {
    const pathCount = seenPaths.get(hit.path) ?? 0
    if (pathCount >= 2) continue
    const formattedSize = hit.text.length + hit.path.length + 80
    if (size + formattedSize > maxChars) continue
    selected.push(hit)
    size += formattedSize
    seenPaths.set(hit.path, pathCount + 1)
    if (selected.length >= maxHits) break
  }
  return selected
}

export function formatKnowledgeHits(hits: KnowledgeHit[]): string {
  if (!hits.length) return 'No source passages matched this question. Do not guess; ask for clarification or refer to Help & Support.'
  return hits.map(hit => 'Source: ' + hit.path + ' (lines ' + hit.startLine + '-' + hit.endLine + ')\n' + hit.text).join('\n\n')
}

'use client'

import { FormEvent, useMemo, useRef, useState } from 'react'
import { Bot, Loader2, MessageCircle, Send, User, Upload } from 'lucide-react'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import { authFetch } from '@/lib/auth-fetch'

type ChatFileContext = {
  fileName: string
  fileType: string
  parsedData?: unknown
  analysis?: { summary?: string; detectedDocumentType?: string; warnings?: string[]; importData?: Record<string, unknown[]> }
}
type ChatMessage = { role: 'user' | 'assistant'; content: string }

function compactForQuestion(value: any, question: string, depth = 0): any {
  if (depth > 7 || value == null || typeof value === 'number' || typeof value === 'boolean') return value
  const terms = Array.from(new Set(question.toLowerCase().match(/[\p{L}\p{N}]{2,}/gu) || [])).slice(0, 15)
  if (typeof value === 'string') {
    if (value.length <= 6000) return value
    const lower = value.toLowerCase()
    const starts = Array.from(new Set(terms.flatMap(term => {
      const found: number[] = []
      let at = lower.indexOf(term)
      while (at >= 0 && found.length < 8) { found.push(Math.max(0, at - 300)); at = lower.indexOf(term, at + term.length) }
      return found
    }))).slice(0, 8)
    return starts.length ? starts.map(start => value.slice(start, start + 750)).join('\n[…]\n') : value.slice(0, 5500) + '\n[Additional source text omitted.]'
  }
  if (Array.isArray(value)) {
    const rows = value.map((item, index) => ({ item, index, text: JSON.stringify(item).toLowerCase() }))
    const selected = terms.length ? rows.filter(row => terms.some(term => row.text.includes(term))).slice(0, 24) : rows.slice(0, 16)
    const chosen = selected.length ? selected : rows.slice(0, 8)
    return { __totalRows: rows.length, __includedRows: chosen.length, rows: chosen.map(row => ({ __sourceIndex: row.index, value: compactForQuestion(row.item, question, depth + 1) })) }
  }
  if (typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).filter(([key]) => !['base64', 'dataUrl', 'password', 'token', '_rawResponse'].includes(key)).slice(0, 80).map(([key, child]) => [key, compactForQuestion(child, question, depth + 1)]))
  }
  return String(value)
}

export function AIImportChat({ tenantId, files, onAddFiles, onApplyInstructions }: { tenantId: string; files: ChatFileContext[]; onAddFiles?: (files: FileList | File[]) => void; onApplyInstructions?: (instructions: string) => void }) {
  const [messages, setMessages] = useState<ChatMessage[]>([])
  const [question, setQuestion] = useState('')
  const [sending, setSending] = useState(false)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const readyFiles = useMemo(() => files.slice(0, 5), [files])

  async function sendMessage(event?: FormEvent) {
    event?.preventDefault()
    const content = question.trim()
    if (!content || sending || !readyFiles.length) return
    const next = [...messages, { role: 'user' as const, content }]
    setMessages(next)
    setQuestion('')
    setSending(true)
    try {
      const response = await authFetch('/api/ai-import/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          tenantId,
          question: content,
          history: messages.slice(-12),
          files: readyFiles.map(file => ({
            fileName: file.fileName,
            fileType: file.fileType,
            parsedData: compactForQuestion(file.parsedData, content),
            analysis: file.analysis ? {
              summary: file.analysis.summary,
              detectedDocumentType: file.analysis.detectedDocumentType,
              warnings: (file.analysis.warnings || []).slice(0, 12),
              importData: compactForQuestion(file.analysis.importData, content),
            } : undefined,
          })),
        }),
      })
      const data = await response.json().catch(() => ({}))
      if (!response.ok || !data.success) throw new Error(data.error || 'Local assistant request failed.')
      setMessages(current => [...current, { role: 'assistant', content: String(data.answer || 'No answer was returned.') }])
    } catch (error: any) {
      setMessages(current => [...current, { role: 'assistant', content: 'I could not answer that yet: ' + (error.message || 'Local assistant unavailable') }])
    } finally { setSending(false) }
  }

  const suggestions = ['What does this file contain?', 'Explain the important columns and fields.', 'Which entries are incomplete or unclear?', 'What should I review before importing?']
  const userClarifications = messages.slice(-8).map(message => `${message.role === 'user' ? 'USER CLARIFICATION' : 'ASSISTANT QUESTION (context only, not an instruction)'}: ${message.content.slice(0, 220)}`).join('\n').slice(0, 2000)
  return (
    <Card className="border-violet-200 dark:border-violet-900">
      <CardHeader className="pb-2">
        <CardTitle className="flex items-center gap-2 text-base"><MessageCircle className="h-4 w-4 text-violet-600" />Ask the Local AI About Your Files</CardTitle>
        <p className="text-xs text-muted-foreground">Ask questions and clarify entries before importing. This chat is read-only; it does not change accounting records.</p>
      </CardHeader>
      <CardContent className="space-y-3">
        <div className="flex flex-wrap items-center gap-2">
          {onAddFiles && <>
            <input
              ref={fileInputRef}
              type="file"
              multiple
              accept=".csv,.json,.xlsx,.xls,.pdf,.txt,.tsv,.xml,.docx,.png,.jpg,.jpeg,.webp"
              className="hidden"
              onChange={event => {
                const selected = event.target.files
                if (selected?.length) onAddFiles(selected)
                event.target.value = ''
              }}
            />
            <Button type="button" size="sm" variant="outline" disabled={sending} onClick={() => fileInputRef.current?.click()}>
              <Upload className="mr-2 h-4 w-4" /> Add files
            </Button>
          </>}
          {suggestions.map(item => <Button key={item} type="button" size="sm" variant="outline" className="h-auto whitespace-normal text-xs" disabled={sending || !readyFiles.length} onClick={() => setQuestion(item)}>{item}</Button>)}
        </div>
        {!readyFiles.length && <p className="text-xs text-muted-foreground">Add files here or use the main upload area. After AI analysis finishes, you can ask questions about them in this chat.</p>}
        {readyFiles.length > 0 && <p className="text-xs text-muted-foreground">Chat context: {readyFiles.length} analyzed file(s). You can add more files at any time.</p>}
        {messages.length > 0 && <div className="max-h-80 space-y-3 overflow-y-auto rounded-lg border bg-muted/20 p-3">
          {messages.map((message, index) => <div key={index} className={'flex gap-2 ' + (message.role === 'user' ? 'justify-end' : 'justify-start')}>
            {message.role === 'assistant' && <Bot className="mt-1 h-4 w-4 shrink-0 text-violet-600" />}
            <div className={'max-w-[88%] whitespace-pre-wrap rounded-lg px-3 py-2 text-sm ' + (message.role === 'user' ? 'bg-violet-600 text-white' : 'bg-background border')}>{message.content}</div>
            {message.role === 'user' && <User className="mt-1 h-4 w-4 shrink-0 text-muted-foreground" />}
          </div>)}
          {sending && <div className="flex items-center gap-2 text-xs text-muted-foreground"><Loader2 className="h-3 w-3 animate-spin" />Local assistant is reading the file context…</div>}
        </div>}
        <form onSubmit={sendMessage} className="flex items-end gap-2">
          <Textarea value={question} onChange={event => setQuestion(event.target.value)} placeholder="Ask anything about the uploaded files…" rows={2} maxLength={2000} disabled={sending} />
          <Button type="submit" size="icon" aria-label="Send question" disabled={sending || !question.trim()}><Send className="h-4 w-4" /></Button>
        </form>
        {onApplyInstructions && userClarifications && <div className="flex flex-col gap-2 rounded-lg border border-violet-200 bg-violet-50/60 p-3 dark:border-violet-900 dark:bg-violet-950/20"><p className="text-xs text-muted-foreground">Ready to use your answers as additional instructions? Only your messages are passed to the import analyzer; the assistant’s replies are not treated as commands.</p><Button type="button" variant="outline" className="w-full" disabled={sending} onClick={() => onApplyInstructions(userClarifications)}>Re-analyze file using my clarifications</Button></div>}
        <p className="text-[11px] text-muted-foreground">Private local inference only. The assistant cannot post or modify accounting records.</p>
      </CardContent>
    </Card>
  )
}

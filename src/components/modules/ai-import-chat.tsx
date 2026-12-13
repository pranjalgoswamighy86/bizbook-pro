'use client'

import { FormEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Bot, CheckCircle2, Loader2, MessageCircle, Send, Upload, User } from 'lucide-react'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import { authFetch } from '@/lib/auth-fetch'
import {
  allowedModulesForAnswers,
  normalizeFreeTextAnswer,
  type ClarificationAnswer,
  type ClarificationQuestion,
} from '@/lib/ai-import-clarification'

type AssistantStatus = 'waiting' | 'checking' | 'clarifying' | 'applying' | 'ready' | 'error'
type ChatFileContext = {
  fileId: string
  fileName: string
  fileType: string
  analysisRevision?: number
  parsedData?: unknown
  analysis?: {
    summary?: string
    detectedDocumentType?: string
    confidence?: number
    warnings?: string[]
    importData?: Record<string, unknown[]>
    sourceReconciliation?: { ambiguous?: number }
  }
}
type Props = {
  tenantId: string
  files: ChatFileContext[]
  analysisReady: boolean
  hasFileErrors?: boolean
  onAddFiles?: (files: FileList | File[]) => void
  onApplyInstructions: (answers: ClarificationAnswer[]) => Promise<void>
  onStatusChange: (status: AssistantStatus) => void
  onReadyForPreview: () => void
}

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

function fileKey(file: ChatFileContext) {
  return file.fileId + ':' + String(file.analysisRevision || 0)
}

export function AIImportChat({
  tenantId,
  files,
  analysisReady,
  hasFileErrors = false,
  onAddFiles,
  onApplyInstructions,
  onStatusChange,
  onReadyForPreview,
}: Props) {
  const [summary, setSummary] = useState('')
  const [questions, setQuestions] = useState<ClarificationQuestion[]>([])
  const [answers, setAnswers] = useState<ClarificationAnswer[]>([])
  const [reply, setReply] = useState('')
  const [status, setStatus] = useState<AssistantStatus>('waiting')
  const [error, setError] = useState('')
  const [sending, setSending] = useState(false)
  const [clarificationRound, setClarificationRound] = useState(0)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const lastRequestKeyRef = useRef('')
  const lastReadySignatureRef = useRef('')
  const reviewedFilesRef = useRef(new Set<string>())
  const pendingQuestionFilesRef = useRef<string[]>([])
  const mappingAppliedRef = useRef(false)
  const readyFiles = useMemo(() => files, [files])
  const fileSignature = readyFiles.map(file => [
    file.fileId,
    file.analysisRevision || 0,
    file.analysis?.detectedDocumentType || '',
    file.analysis?.confidence || 0,
    file.analysis?.summary || '',
  ].join(':')).join('|')
  const activeQuestion = questions.find(question => !answers.some(answer => answer.fileId === question.fileId && answer.field === question.field))

  const setAssistantStatus = useCallback((next: AssistantStatus) => {
    setStatus(next)
    onStatusChange(next)
  }, [onStatusChange])

  const requestClarifications = useCallback(async (force = false) => {
    if (!analysisReady || readyFiles.length === 0) return
    const candidates = readyFiles.filter(file => !reviewedFilesRef.current.has(fileKey(file))).slice(0, 5)
    if (candidates.length === 0) {
      if (lastReadySignatureRef.current !== fileSignature) {
        lastReadySignatureRef.current = fileSignature
        setAssistantStatus('ready')
        onReadyForPreview()
      }
      return
    }

    const requestKey = fileSignature + ':' + clarificationRound
    if (!force && lastRequestKeyRef.current === requestKey) return
    lastRequestKeyRef.current = requestKey
    setError('')
    setSending(true)
    setAssistantStatus('checking')
    try {
      const response = await authFetch('/api/ai-import/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          mode: 'clarify',
          tenantId,
          files: candidates.map(file => ({
            fileId: file.fileId,
            fileName: file.fileName,
            fileType: file.fileType,
            parsedData: compactForQuestion(file.parsedData, 'module register party invoice stock closing balance valuation rate mrp gst tax ledger opening balance quantity'),
            analysis: file.analysis ? {
              summary: file.analysis.summary,
              detectedDocumentType: file.analysis.detectedDocumentType,
              confidence: file.analysis.confidence,
              warnings: (file.analysis.warnings || []).slice(0, 12),
              sourceReconciliation: file.analysis.sourceReconciliation,
              importData: compactForQuestion(file.analysis.importData, 'module register party invoice stock closing balance valuation rate mrp gst tax ledger opening balance quantity'),
            } : undefined,
          })),
        }),
      })
      const data = await response.json().catch(() => ({}))
      if (!response.ok || !data.success) throw new Error(data.error || 'Local clarification assistant is unavailable.')
      const generated = Array.isArray(data.questions) ? data.questions as ClarificationQuestion[] : []
      const askedIds = new Set(generated.map(question => question.fileId))
      const reviewedIds = new Set(Array.isArray(data.reviewedFileIds) ? data.reviewedFileIds.filter((id: unknown) => typeof id === 'string') : [])
      candidates.filter(file => reviewedIds.has(file.fileId)).forEach(file => reviewedFilesRef.current.add(fileKey(file)))
      pendingQuestionFilesRef.current = Array.from(askedIds)
      setSummary(String(data.summary || 'The analyzed files are ready for mapping review.'))
      setQuestions(generated)
      setAnswers([])
      setReply('')
      if (generated.length > 0) {
        setAssistantStatus('clarifying')
      } else {
        pendingQuestionFilesRef.current = []
        const moreUnreviewed = readyFiles.some(file => !reviewedFilesRef.current.has(fileKey(file)))
        if (moreUnreviewed) {
          setAssistantStatus('checking')
          setClarificationRound(round => round + 1)
        } else if (lastReadySignatureRef.current !== fileSignature) {
          lastReadySignatureRef.current = fileSignature
          setAssistantStatus('ready')
          onReadyForPreview()
        }
      }
    } catch (requestError: any) {
      setError(requestError?.message || 'Local clarification assistant is unavailable.')
      setAssistantStatus('error')
    } finally {
      setSending(false)
    }
  }, [analysisReady, readyFiles, fileSignature, clarificationRound, tenantId, setAssistantStatus, onReadyForPreview])

  useEffect(() => {
    if (hasFileErrors && !analysisReady) {
      setError('Retry or remove files with analysis errors before creating a preview.')
      setAssistantStatus('error')
      return
    }
    if (!analysisReady) {
      if (files.length > 0) setAssistantStatus('checking')
      else setAssistantStatus('waiting')
      return
    }
    if (mappingAppliedRef.current) {
      mappingAppliedRef.current = false
      pendingQuestionFilesRef.current.forEach(fileId => {
        const file = readyFiles.find(candidate => candidate.fileId === fileId)
        if (file) reviewedFilesRef.current.add(fileKey(file))
      })
      pendingQuestionFilesRef.current = []
      const moreUnreviewed = readyFiles.some(file => !reviewedFilesRef.current.has(fileKey(file)))
      if (moreUnreviewed) {
        setAssistantStatus('checking')
        setClarificationRound(round => round + 1)
      } else if (lastReadySignatureRef.current !== fileSignature) {
        lastReadySignatureRef.current = fileSignature
        setAssistantStatus('ready')
        onReadyForPreview()
      }
      return
    }
    void requestClarifications()
  }, [analysisReady, hasFileErrors, files.length, readyFiles, fileSignature, clarificationRound, requestClarifications, setAssistantStatus, onReadyForPreview])

  const submitAnswer = async (question: ClarificationQuestion, value: string, label: string) => {
    const file = readyFiles.find(candidate => candidate.fileId === question.fileId)
    if (!file || sending || status === 'applying') return
    const answer: ClarificationAnswer = {
      fileId: question.fileId,
      fileName: file.fileName,
      field: question.field,
      question: question.question,
      value,
      label,
    }
    const nextAnswers = [...answers.filter(item => !(item.fileId === answer.fileId && item.field === answer.field)), answer]
    const allowed = allowedModulesForAnswers(nextAnswers)
    if (allowed && allowed.length === 0) {
      setError('Those answers conflict about the target register. Choose a compatible option before continuing.')
      return
    }
    setAnswers(nextAnswers)
    setReply('')
    setError('')
    if (questions.every(item => nextAnswers.some(existing => existing.fileId === item.fileId && existing.field === item.field))) {
      setSending(true)
      setAssistantStatus('applying')
      mappingAppliedRef.current = true
      try {
        await onApplyInstructions(nextAnswers)
      } catch (applyError: any) {
        mappingAppliedRef.current = false
        pendingQuestionFilesRef.current = []
        setError(applyError?.message || 'The import preview could not be updated.')
        setAssistantStatus('error')
      } finally {
        setSending(false)
      }
    } else {
      setAssistantStatus('clarifying')
    }
  }

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault()
    if (!activeQuestion || !reply.trim()) return
    const answer = normalizeFreeTextAnswer(activeQuestion.field, reply)
    if (!answer) return
    if (answer.value.startsWith('free_text:') && ['targetModule', 'stockTreatment', 'accountingImpact'].includes(activeQuestion.field)) {
      setError('Use one of the suggested choices so the preview can route this file safely.')
      return
    }
    void submitAnswer(activeQuestion, answer.value, answer.label)
  }

  const retryClarification = () => {
    lastRequestKeyRef.current = ''
    void requestClarifications(true)
  }

  return (
    <Card className="border-violet-200 dark:border-violet-900">
      <CardHeader className="pb-2">
        <CardTitle className="flex items-center gap-2 text-base"><MessageCircle className="h-4 w-4 text-violet-600" />AI Import Assistant — Clarify Before Importing</CardTitle>
        <p className="text-xs text-muted-foreground">The Local LLM checks the mapping and asks only when a decision is unclear. Your answers update the preview; nothing is posted until you confirm the import.</p>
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
          {readyFiles.length > 0 && <span className="text-xs text-muted-foreground">{readyFiles.length} analyzed file(s)</span>}
        </div>

        {readyFiles.length === 0 && <p className="text-xs text-muted-foreground">Add files in the upload area. Once analysis completes, the assistant will check for unclear mappings.</p>}
        {readyFiles.length > 0 && status === 'checking' && <div className="flex items-center gap-2 rounded-lg border bg-muted/20 p-3 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" />{analysisReady ? 'The Local LLM is checking module, stock, price, tax and ledger mappings…' : 'Waiting for all file analyses to finish…'}</div>}

        {summary && <div className="flex gap-2 rounded-lg bg-violet-50/70 p-3 text-sm dark:bg-violet-950/20"><Bot className="mt-0.5 h-4 w-4 shrink-0 text-violet-600" /><p>{summary}</p></div>}

        {questions.map(question => {
          const answer = answers.find(item => item.fileId === question.fileId && item.field === question.field)
          const active = !answer && activeQuestion?.id === question.id
          return (
            <div key={question.id} className="space-y-2 rounded-lg border p-3">
              <div className="flex gap-2 text-sm"><Bot className="mt-0.5 h-4 w-4 shrink-0 text-violet-600" /><p>{question.question}</p></div>
              <div className="flex flex-wrap gap-2 pl-6">
                {question.choices.map(choice => <Button
                  key={choice.value}
                  type="button"
                  size="sm"
                  variant={answer?.value === choice.value ? 'default' : 'outline'}
                  className="h-auto whitespace-normal text-xs"
                  disabled={sending || (status !== 'clarifying' && status !== 'error')}
                  onClick={() => void submitAnswer(question, choice.value, choice.label)}
                >{choice.label}</Button>)}
              </div>
              {answer && <div className="flex items-center gap-2 pl-6 text-xs text-emerald-700 dark:text-emerald-400"><User className="h-3.5 w-3.5" />Confirmed: {answer.label}</div>}
            </div>
          )
        })}

        {activeQuestion && status === 'clarifying' && <form onSubmit={handleSubmit} className="flex items-end gap-2">
          <Textarea value={reply} onChange={event => setReply(event.target.value)} placeholder="Or type a short answer to the current question…" rows={2} maxLength={300} disabled={sending} />
          <Button type="submit" size="icon" aria-label="Send clarification answer" className="bg-emerald-600 hover:bg-emerald-700" disabled={sending || !reply.trim()}><Send className="h-4 w-4" /></Button>
        </form>}

        {status === 'applying' && <div className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" />Applying your confirmed mapping to the preview…</div>}
        {status === 'ready' && <div className="flex items-center gap-2 rounded-lg border border-emerald-200 bg-emerald-50/60 p-3 text-sm text-emerald-800 dark:border-emerald-900 dark:bg-emerald-950/20 dark:text-emerald-300"><CheckCircle2 className="h-4 w-4 shrink-0" />Review is complete. Check the preview, then confirm explicitly before importing.</div>}
        {error && <div className="flex items-start justify-between gap-3 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900 dark:border-amber-900 dark:bg-amber-950/20 dark:text-amber-200">
          <p>{error}</p>
          {status === 'error' && !hasFileErrors && <Button type="button" size="sm" variant="outline" onClick={retryClarification} disabled={sending}>Retry check</Button>}
        </div>}

        <p className="text-[11px] text-muted-foreground">Private local inference only. The assistant cannot post or modify accounting records.</p>
      </CardContent>
    </Card>
  )
}

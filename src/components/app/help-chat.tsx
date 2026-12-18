'use client'

/**
 * Help & Support — In-App AI Chat (v4.63)
 * ========================================
 * Replaces the "Contact Support" tab with an AI-powered chat agent.
 * The AI understands the user's query, optimizes it, and saves it
 * to the HelpSupportTicket table for admin review.
 *
 * Flow:
 *   1. User types their question/issue
 *   2. AI analyzes and provides an instant answer
 *   3. AI optimizes the query (summarizes, categorizes, adds context)
 *   4. The optimized query + AI response are saved as a ticket
 *   5. Super Admin sees all tickets in the Help & Support Management panel
 */

import { useState, useRef, useEffect } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Loader2, Send, Sparkles, MessageCircle, ChevronDown, ChevronRight, HelpCircle, Mail, Phone, BookOpen, Lightbulb } from 'lucide-react'
import { useToast } from '@/hooks/use-toast'
import { authFetch } from '@/lib/auth-fetch'
import { RESPONSE_LANGUAGE_OPTIONS, type ResponseLanguage } from '@/lib/indian-language-policy'

interface ChatMessage {
  role: 'user' | 'ai'
  content: string
  timestamp: string
  provider?: string  // v4.151: which AI provider answered
}

export function HelpChatTab({ tenantId }: { tenantId?: string }) {
  const { toast } = useToast()
  const [messages, setMessages] = useState<ChatMessage[]>([
    {
      role: 'ai',
      content: 'Hi! I\'m PranBhai, your BizBook Pro AI assistant. I can help with registration, OTP, payments, plans, GST, inventory, invoices, and more. How can I help you today?',
      timestamp: new Date().toISOString(),
    },
  ])
  const [input, setInput] = useState('')
  const [responseLanguage, setResponseLanguage] = useState<ResponseLanguage>('en')
  const [loading, setLoading] = useState(false)
  const chatContainerRef = useRef<HTMLDivElement>(null)
  const shouldAutoScrollRef = useRef(true)

  // Keep mobile browsers responsive: avoid repeated smooth-scroll animations
  // while streamed tokens are arriving. Only follow the stream if the user was
  // already near the bottom of the conversation.
  useEffect(() => {
    const container = chatContainerRef.current
    if (container && shouldAutoScrollRef.current) container.scrollTop = container.scrollHeight
  }, [messages])

  const handleChatScroll = () => {
    const container = chatContainerRef.current
    if (!container) return
    shouldAutoScrollRef.current = container.scrollHeight - container.scrollTop - container.clientHeight < 100
  }

  const sendMessage = async () => {
    if (!input.trim() || loading) return

    const submittedText = input.trim()
    const userMessage: ChatMessage = {
      role: 'user',
      content: submittedText,
      timestamp: new Date().toISOString(),
    }
    setMessages(prev => [...prev, userMessage])
    setLoading(true)

    try {
      const res = await authFetch('/api/help-chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          tenantId,
          message: submittedText,
          responseLanguage,
          history: messages.slice(-8).map(({ role, content }) => ({ role, content })),
        }),
      })

      if (!res.ok) {
        const errorText = await res.text().catch(() => '')
        let serverMessage = ''
        try {
          const parsed = JSON.parse(errorText)
          serverMessage = typeof parsed?.error === 'string' ? parsed.error : ''
        } catch {
          // Error responses may be plain text or an SSE error frame, not JSON.
          serverMessage = errorText.replace(/^event:\s*error\s*\n?/i, '').replace(/^data:\s*/i, '').slice(0, 500)
        }
        throw new Error(serverMessage || `Support request failed (${res.status})`)
      }
      const contentType = res.headers.get('content-type') || ''
      if (!contentType.toLowerCase().includes('text/event-stream')) {
        const responseText = await res.text().catch(() => '')
        let message = 'The support service returned an unexpected response format. Please retry.'
        try {
          const parsed = JSON.parse(responseText)
          if (typeof parsed?.error === 'string') message = parsed.error
        } catch {
          if (responseText.trim()) message = responseText.slice(0, 300)
        }
        throw new Error(message)
      }
      if (!res.body) throw new Error('Streaming response is unavailable. Please retry.')
      setInput('')
      const assistantTimestamp = new Date().toISOString()
      setMessages(prev => [...prev, { role: 'ai', content: '', timestamp: assistantTimestamp, provider: 'PranBhai' }])
      const reader = res.body.getReader()
      const decoder = new TextDecoder()
      let pending = '', streamed = '', metadata: any = null, fallback = false
      // Coalesce tiny SSE token chunks into at most 20 React updates per second.
      // This avoids a full message-list render for every token on mobile CPUs.
      let renderTimer: ReturnType<typeof setTimeout> | null = null
      const flushStreamedMessage = () => {
        if (renderTimer) clearTimeout(renderTimer)
        renderTimer = null
        const content = streamed
        setMessages(prev => prev.map(msg => msg.timestamp === assistantTimestamp ? { ...msg, content } : msg))
      }
      const scheduleStreamedMessage = () => {
        if (renderTimer) return
        renderTimer = setTimeout(flushStreamedMessage, 50)
      }
      const consumeEvent = (raw: string) => {
        const lines = raw.split('\n')
        const eventName = lines.find(line => line.startsWith('event:'))?.slice(6).trim()
        const dataLines = lines.filter(line => line.startsWith('data:')).map(line => line.slice(5).replace(/^ /, ''))
        if (!dataLines.length) return
        let payload: any
        try { payload = JSON.parse(dataLines.join('\n')) } catch {
          throw new Error('The support service sent a malformed streaming event. Please retry.')
        }
        if (eventName === 'token' && typeof payload.token === 'string') {
          streamed += payload.token
          scheduleStreamedMessage()
        } else if (eventName === 'fallback') {
          fallback = true
          streamed = payload.response || ''
          flushStreamedMessage()
          setMessages(prev => prev.map(msg => msg.timestamp === assistantTimestamp ? { ...msg, provider: 'Support fallback' } : msg))
        } else if (eventName === 'done') metadata = payload
        else if (eventName === 'error') throw new Error(payload.error || 'Support ticket could not be saved.')
      }
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        // Normalize CRLF and lone CR line endings before splitting SSE frames.
        pending += decoder.decode(value, { stream: true }).replace(/\r\n/g, '\n').replace(/\r/g, '\n')
        const frames = pending.split('\n\n')
        pending = frames.pop() || ''
        for (const frame of frames) consumeEvent(frame)
      }
      pending += decoder.decode()
      if (pending.trim()) consumeEvent(pending)
      if (!metadata) throw new Error('The response ended before the support ticket was confirmed.')
      flushStreamedMessage()
      setMessages(prev => prev.map(msg => msg.timestamp === assistantTimestamp ? { ...msg, provider: fallback ? 'Support fallback' : metadata.provider || 'PranBhai' } : msg))
      if (metadata.needsHumanSupport) {
        toast({ title: 'Forwarded to support team', description: 'Your message has been flagged for a team member to review.', duration: 5000 })
      }
    } catch (err: any) {
      // Keep the draft so the user can retry; do not silently discard a message.
      setInput(submittedText)
      const errorMessage: ChatMessage = {
        role: 'ai',
        content: err?.message || 'I\'m unable to send your message right now. Please check your connection and try again. Your message has not been confirmed as delivered.',
        timestamp: new Date().toISOString(),
      }
      setMessages(prev => [...prev, errorMessage])
    } finally {
      setLoading(false)
    }
  }

  const handleKeyPress = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault()
      sendMessage()
    }
  }

  return (
    <div className="flex flex-col h-[400px] sm:h-[450px]">
      {/* Chat messages */}
      <div ref={chatContainerRef} onScroll={handleChatScroll} className="flex-1 min-h-0 overflow-y-auto overscroll-contain space-y-3 p-2 sm:p-3 bg-slate-50 dark:bg-slate-900 rounded-lg border">
        {messages.map((msg, idx) => (
          <div
            key={idx}
            className={`flex ${msg.role === 'user' ? 'justify-end' : 'justify-start'}`}
          >
            <div
              className={`max-w-[85%] sm:max-w-[75%] px-3 py-2 rounded-lg text-xs sm:text-sm ${
                msg.role === 'user'
                  ? 'bg-emerald-600 text-white rounded-br-none'
                  : 'bg-white dark:bg-slate-800 border rounded-bl-none'
              }`}
            >
              {msg.role === 'ai' && (
                <div className="flex items-center justify-between gap-1 mb-1 text-[10px] sm:text-xs text-emerald-600 font-semibold">
                  <div className="flex items-center gap-1">
                    <Sparkles className="h-3 w-3" />
                    PranBhai
                  </div>
                  {msg.provider && msg.provider !== 'none' && (
                    <span className="text-[9px] px-1.5 py-0.5 bg-violet-100 dark:bg-violet-900 text-violet-700 dark:text-violet-300 rounded font-mono">
                      {msg.provider === 'Support fallback' ? 'Support ticket saved (Local LLM unavailable)' : msg.provider}
                    </span>
                  )}
                </div>
              )}
              <p className="whitespace-pre-wrap leading-relaxed">{msg.content}</p>
              <p className={`text-[9px] mt-1 ${msg.role === 'user' ? 'text-emerald-100' : 'text-muted-foreground'}`}>
                {new Date(msg.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
              </p>
            </div>
          </div>
        ))}
        {loading && (
          <div className="flex justify-start">
            <div className="bg-white dark:bg-slate-800 border rounded-lg rounded-bl-none px-3 py-2">
              <Loader2 className="h-4 w-4 animate-spin text-emerald-600" />
            </div>
          </div>
        )}
      </div>

      {/* Response language: English is the default; all 22 scheduled Indian languages are available. */}
      <div className="flex items-center gap-2 mt-2">
        <label htmlFor="help-chat-response-language" className="text-xs text-muted-foreground whitespace-nowrap">Response language</label>
        <select
          id="help-chat-response-language"
          aria-label="AI response language"
          value={responseLanguage}
          onChange={(event) => setResponseLanguage(event.target.value as ResponseLanguage)}
          disabled={loading}
          className="h-9 min-w-0 flex-1 rounded-md border border-input bg-background px-2 text-xs"
        >
          {RESPONSE_LANGUAGE_OPTIONS.map(language => (
            <option key={language.code} value={language.code}>{language.label}</option>
          ))}
        </select>
      </div>

      {/* Input */}
      <div className="flex gap-2 mt-2">
        <Input
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyPress={handleKeyPress}
          placeholder="Type your question..."
          disabled={loading}
          className="text-sm"
        />
        <Button
          onClick={sendMessage}
          disabled={loading || !input.trim()}
          className="bg-emerald-600 hover:bg-emerald-700 flex-shrink-0"
          size="icon"
        >
          {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
        </Button>
      </div>

      {/* Quick suggestions */}
      {messages.length <= 1 && (
        <div className="flex flex-wrap gap-1.5 mt-2">
          {[
            'How to register?',
            'OTP not received',
            'How to buy a plan?',
            'Payment not verified',
            'What is GSTR-9?',
            'How does AI Smart Import work?',
            'Pricing plans',
            'Forgot password',
          ].map(q => (
            <button
              key={q}
              onClick={() => setInput(q)}
              className="text-[11px] px-2 py-1 bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 text-emerald-700 rounded-full transition-colors"
            >
              {q}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/lib/db-soft-delete'
import { streamWithLocalAI } from '@/lib/multi-ai'
import { requireAuth, requireAuthAndTenant } from '@/lib/api-helpers'
import { checkPersistentRateLimit } from '@/lib/rate-limit-persistent'
import { APP_VERSION } from '@/lib/version'
import { HELP_FAQS, HELP_GUIDES } from '@/lib/help-knowledge'
import sourceIndex from '@/lib/bizbook-source-index.json'
import { BIZBOOK_SYSTEM_PROMPT } from '@/lib/bizbook-system-knowledge'
import { resolveResponseLanguage } from '@/lib/indian-language-policy'
import { retrieveKnowledge, formatKnowledgeHits, type KnowledgeChunk } from '@/lib/bizbook-source-retrieval'

type ChatHistoryMessage = {
  role: 'user' | 'ai'
  content: string
}

// ============================================================
// v6.30.8: AI Support Chat — improved ticket routing + context
// ============================================================
// PREVIOUS BUGS (v6.30.7 and earlier):
//   1. `needsHumanSupport: true` was hardcoded for EVERY chat — even when
//      the AI gave a complete, correct answer. The admin support queue
//      filled up with tickets that needed no human action.
//   2. `category: 'General'` was hardcoded — tickets could not be triaged
//      by module (GST, login, billing, import, etc.).
//   3. `optimizedQuery: message` just echoed the raw message — no
//      optimization for the admin queue's ticket-title column.
//   4. No rate limit — any authenticated user could fire unbounded AI
//      requests, burning provider credits (Gemini/OpenAI/DeepSeek).
//
// FIXES (v6.30.8):
//   • needsHumanSupport is now computed: true if (a) AI provider failed,
//     OR (b) the message contains an explicit escalation keyword
//     ("human", "agent", "manager", "call me", "talk to", "support team").
//   • category is auto-classified by keyword matching against 9 modules.
//   • optimizedQuery is a trimmed, single-line summary (≤80 chars) of the
//     message — suitable for the admin ticket list.
//   • Rate limit: 10 messages per minute per user (chat-specific bucket).
//   • System prompt now includes app version + feature list so the AI can
//     answer product questions accurately instead of guessing.
//   • APP_VERSION is imported from src/lib/version.ts (single source of
//     truth) so the chat prompt stays in sync with the deployed banner.
// ============================================================

const ESCALATION_KEYWORDS = [
  'human', 'agent', 'manager', 'support team', 'talk to',
  'call me', 'phone', 'callback', 'escalate', 'urgent',
  'lawyer', 'legal', 'complaint', 'speak to', 'customer care', 'help desk',
  'talk to a person', 'real person', 'insaan', 'support se baat', 'manager se baat',
  'किसी से बात', 'मानव सहायता', 'कॉल करें', 'फोन करें',
]

const CATEGORY_RULES: Array<{ category: string; keywords: string[] }> = [
  { category: 'Authentication', keywords: ['login', 'logout', 'password', 'otp', 'register', 'sign in', 'sign up', 'forgot', 'session', '2fa'] },
  { category: 'GST & Taxation', keywords: ['gst', 'cgst', 'sgst', 'igst', 'hsn', 'sac', 'e-invoice', 'einvoice', 'irn', 'gstr', 'tax', 'cess', 'eway', 'e-way', 'ewb', 'irp'] },
  { category: 'Sales', keywords: ['sale', 'invoice', 'bill', 'customer', 'party', 'quotation', 'receipt', 'debtor'] },
  { category: 'Purchases', keywords: ['purchase', 'vendor', 'supplier', 'creditor', 'grn'] },
  { category: 'Inventory', keywords: ['inventory', 'stock', 'product', 'item', 'bom', 'barcode'] },
  { category: 'Accounting', keywords: ['journal', 'ledger', 'trial balance', 'p&l', 'profit', 'loss', 'balance sheet', 'account', 'double-entry', 'gl'] },
  { category: 'AI Import', keywords: ['import', 'csv', 'excel', 'pdf', 'upload', 'ai import', 'smart import', 'bulk'] },
  { category: 'Subscription & Billing', keywords: ['subscription', 'plan', 'recharge', 'payment', 'razorpay', 'upi', 'free tier', 'wallet'] },
  { category: 'Backup & Export', keywords: ['backup', 'export', 'restore', 'drive'] },
]

function classifyCategory(message: string): string {
  const lower = message.toLowerCase()
  for (const rule of CATEGORY_RULES) {
    if (rule.keywords.some(kw => lower.includes(kw))) return rule.category
  }
  return 'General'
}

function detectEscalation(message: string): boolean {
  const lower = message.toLowerCase()
  return ESCALATION_KEYWORDS.some(kw => lower.includes(kw))
}

function buildOptimizedQuery(message: string): string {
  // Collapse whitespace, trim, cap at 80 chars for the ticket list.
  const cleaned = message.replace(/\s+/g, ' ').trim()
  if (cleaned.length <= 80) return cleaned
  return cleaned.slice(0, 77) + '...'
}

function buildHelpKnowledgeContext(message: string): string {
  const query = message.toLowerCase()
  const words = query.split(/[^\p{L}\p{N}]+/u).filter(word => word.length >= 2)
  const relevantFaqs = HELP_FAQS.map(faq => ({
    faq,
    score: faq.keywords.reduce((score, keyword) => score + (query.includes(keyword) ? 3 : words.some(word => keyword.includes(word) || word.includes(keyword)) ? 1 : 0), 0),
  })).filter(item => item.score > 0).sort((a, b) => b.score - a.score).slice(0, 3)
  const relevantGuides = HELP_GUIDES.map(guide => {
    const text = `${guide.title} ${guide.steps.join(' ')}`.toLowerCase()
    return { guide, score: words.reduce((score, word) => score + (text.includes(word) ? 1 : 0), 0) }
  }).filter(item => item.score > 0).sort((a, b) => b.score - a.score).slice(0, 1)

  const faqsToInclude = relevantFaqs.length > 0
    ? relevantFaqs
    : HELP_FAQS.slice(0, 2).map(faq => ({ faq, score: 0 }))
  const guidesToInclude = relevantGuides.length > 0
    ? relevantGuides
    : HELP_GUIDES.slice(0, 1).map(guide => ({ guide, score: 0 }))

  return [
    'Relevant in-app FAQs:',
    ...faqsToInclude.map(({ faq }) => `Q: ${faq.q}\nA: ${faq.a}`),
    'Relevant step-by-step guides:',
    ...guidesToInclude.map(({ guide }) => `${guide.title}: ${guide.steps.map((step, index) => `${index + 1}. ${step}`).join(' ')}`),
  ].join('\n\n')
}

const HUMAN_REVIEW_KEYWORDS = [
  'refund', 'chargeback', 'double charged', 'payment not credited',
  'payment not verified', 'account compromised', 'data loss',
  'restore failed', 'delete my account', 'gst return filing',
  'tax filing', 'wrong debit', 'unauthorized payment',
]

function requiresHumanReview(message: string): boolean {
  const lower = message.toLowerCase()
  return HUMAN_REVIEW_KEYWORDS.some(keyword => lower.includes(keyword))
}

export async function POST(req: NextRequest) {
  try {
    // Authenticate before consuming potentially large or malformed request bodies.
    const sessionAuth = await requireAuth(req)
    if (sessionAuth instanceof NextResponse) return sessionAuth

    const body = await req.json()
    const tenantId = typeof body?.tenantId === 'string' ? body.tenantId : ''
    const message = typeof body?.message === 'string' ? body.message.trim() : ''
    const responseLanguage = resolveResponseLanguage(body?.responseLanguage)

    if (!message || message.length > 4000 || responseLanguage === null) {
      return NextResponse.json(
        { error: 'Message must be 1–4,000 characters and responseLanguage must be a supported language code' },
        { status: 400 }
      )
    }

    const auth = await requireAuthAndTenant(req, tenantId)
    if (auth instanceof NextResponse) return auth

    // Shared PostgreSQL-backed limit: 10 messages per minute per user.
    // The atomic upsert keeps the cap consistent across Railway replicas and restarts.
    const rl = await checkPersistentRateLimit(`chat:${auth.userId}`, {
      maxRequests: 10,
      windowMs: 60 * 1000,
    })
    if (!rl.allowed) {
      const unavailable = rl.reason === 'db-unavailable'
      return NextResponse.json(
        {
          error: unavailable
            ? 'Support chat is temporarily unavailable. Please try again shortly.'
            : `You're sending messages too quickly. Please wait ${rl.retryAfterSeconds}s and try again.`,
          code: unavailable ? 'RATE_LIMIT_UNAVAILABLE' : 'RATE_LIMITED',
          retryAfterSeconds: rl.retryAfterSeconds,
        },
        {
          status: rl.statusCode,
          headers: { 'Retry-After': String(rl.retryAfterSeconds) },
        }
      )
    }

    const tenant = await db.tenant.findFirst({
      where: { id: auth.tenantId, isDeleted: false },
      select: { name: true },
    })
    if (!tenant) {
      return NextResponse.json({ error: 'Selected business was not found' }, { status: 404 })
    }

    const history: ChatHistoryMessage[] = Array.isArray(body?.history)
      ? body.history
          .filter((item: any) =>
            item &&
            (item.role === 'user' || item.role === 'ai') &&
            typeof item.content === 'string'
          )
          .slice(-2)
          .map((item: any) => ({
            role: item.role,
            content: item.content.slice(0, 350),
          }))
      : []

    // v6.30.8: Richer system prompt — tells the AI what BizBook Pro is,
    // what features exist, and what version is deployed. Lets the AI answer
    // product/version questions instead of guessing.
    const helpKnowledge = buildHelpKnowledgeContext(message).slice(0, 900)
    const sourceKnowledge = formatKnowledgeHits(retrieveKnowledge(message, sourceIndex as KnowledgeChunk[], 3, 1500))
    const prompt = [
      `App version: ${APP_VERSION}.`,
      'Relevant FAQs and guides:',
      helpKnowledge || 'No matching FAQ or guide found.',
      'Relevant source excerpts:',
      sourceKnowledge,
      ...(history.length ? ['Recent conversation:', ...history.map(item => `${item.role === 'user' ? 'Customer' : 'Assistant'}: ${item.content}`)] : []),
      `Customer question: ${message}`,
    ].join('\n')

    const category = classifyCategory(message)
    const escalationRequested = detectEscalation(message)
    const humanReviewRequested = requiresHumanReview(message)
    const optimizedQuery = buildOptimizedQuery(message)

    const encoder = new TextEncoder()
    const abortController = new AbortController()
    let streamCancelled = false
    const abortOnRequestSignal = () => abortController.abort()
    const removeRequestAbortListener = () => req.signal.removeEventListener('abort', abortOnRequestSignal)
    if (req.signal.aborted) abortController.abort()
    else req.signal.addEventListener('abort', abortOnRequestSignal, { once: true })

    const stream = new ReadableStream<Uint8Array>({
      // Do not return the async pump from start(): returning immediately lets
      // the stream invoke cancel() while inference is still in progress.
      start(controller) {
        let streamClosed = false
        const emit = (event: string, data: unknown): boolean => {
          if (streamCancelled || abortController.signal.aborted) return false
          try {
            controller.enqueue(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`))
            return true
          } catch {
            streamCancelled = true
            abortController.abort()
            return false
          }
        }
        const closeSafely = () => {
          if (streamCancelled || streamClosed) return
          streamClosed = true
          try { controller.close() } catch { /* The consumer may already be gone. */ }
        }

        void (async () => {
          let response = ''
          let provider = 'Local LLM'
          let aiFailed = false
          try {
            const result = await streamWithLocalAI(
              prompt,
              {
                maxTokens: 220,
                temperature: 0.1,
                systemPrompt: BIZBOOK_SYSTEM_PROMPT,
                responseLanguage,
                timeoutMs: 120000,
                idleTimeoutMs: 30000,
                signal: abortController.signal,
              },
              token => {
                response += token
                if (!emit('token', { token })) abortController.abort()
              }
            )
            provider = result.provider
            response = result.result
          } catch (aiError) {
            // A disconnected client is not an inference failure and must not
            // create a fallback support ticket or enqueue to a closed stream.
            if (streamCancelled || abortController.signal.aborted) return
            aiFailed = true
            provider = 'Support fallback'
            response = 'PranBhai is currently unavailable. Your message has been saved for support review. Please do not share passwords or OTPs in chat.'
            console.error('[HelpChat] Local LLM streaming failed:', aiError)
            if (!emit('fallback', { response })) return
          }

          if (streamCancelled || abortController.signal.aborted) return

          const needsHumanSupport = aiFailed || escalationRequested || humanReviewRequested
          try {
            if (streamCancelled || abortController.signal.aborted) return
            await db.helpSupportTicket.create({
              data: {
                userId: auth.userId, userEmail: auth.email, tenantName: tenant.name,
                userQuery: message, optimizedQuery, aiResponse: response, category,
                needsHumanSupport, status: needsHumanSupport ? 'OPEN' : 'AI_RESOLVED',
                tenantId: auth.tenantId,
              },
            })
            if (streamCancelled || abortController.signal.aborted) return
            emit('done', { success: true, provider, ticketCreated: true, aiFallback: aiFailed, category, needsHumanSupport, optimizedQuery })
          } catch (persistError) {
            if (streamCancelled || abortController.signal.aborted) return
            console.error('[HelpChat] Ticket persistence failed after response:', persistError)
            emit('error', { error: 'The response was generated, but ticket saving failed. Please contact support.' })
          }
        })()
          .catch(error => {
            if (!streamCancelled && !abortController.signal.aborted) {
              console.error('[HelpChat] Stream pump failed:', error)
            }
          })
          .finally(() => {
            removeRequestAbortListener()
            closeSafely()
          })
      },
      cancel() {
        streamCancelled = true
        abortController.abort()
        removeRequestAbortListener()
      },
    })
    return new Response(stream, { headers: {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      'Connection': 'keep-alive',
      'X-Accel-Buffering': 'no',
    } })
  } catch (error) {
    console.error('[HelpChat] Request failed:', error)
    return NextResponse.json({ error: 'Unable to send your support message right now' }, { status: 500 })
  }
}

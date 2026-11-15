import 'dotenv/config'
import crypto from 'node:crypto'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import express from 'express'
import rateLimit from 'express-rate-limit'

const number = (value, fallback) => {
  const parsed = Number(value)
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback
}

const port = number(process.env.PORT, 3000)
const llamaUrl = (process.env.LLAMA_URL || 'http://127.0.0.1:8080').replace(/\/$/, '')
const accessToken = process.env.ACCESS_TOKEN || ''
const modelName = process.env.MODEL_NAME || 'qwen3-4b'
const systemPrompt = process.env.SYSTEM_PROMPT || 'Ты дружелюбный помощник. Отвечай кратко и по делу.'
const maxTokens = number(process.env.MAX_TOKENS, 600)
const maxConcurrent = number(process.env.MAX_CONCURRENT, 2)
const perMinute = number(process.env.RATE_LIMIT_PER_MIN, 8)
const perDay = number(process.env.RATE_LIMIT_PER_DAY, 150)
const globalPerMinute = number(process.env.GLOBAL_LIMIT_PER_MIN, 30)
const trustProxy = number(process.env.TRUST_PROXY, 1)

if (accessToken && accessToken.length < 12) {
  console.error('ACCESS_TOKEN должен быть пустым или содержать минимум 12 символов')
  process.exit(1)
}

const authRequired = accessToken.length > 0
const expectedToken = Buffer.from(accessToken)
const publicDir = path.join(path.dirname(fileURLToPath(import.meta.url)), 'public')

const app = express()
app.disable('x-powered-by')
app.set('trust proxy', trustProxy)
app.use(express.json({ limit: '100kb' }))

const makeLimiter = (options) =>
  rateLimit({
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: 'rate_limited' },
    ...options
  })

const globalLimiter = makeLimiter({
  windowMs: 60_000,
  limit: globalPerMinute,
  keyGenerator: () => 'global'
})
const minuteLimiter = makeLimiter({ windowMs: 60_000, limit: perMinute })
const dayLimiter = makeLimiter({ windowMs: 86_400_000, limit: perDay })

const authorize = (req, res, next) => {
  if (!authRequired) {
    return next()
  }
  const given = Buffer.from(req.get('x-access-token') || '')
  const valid = given.length === expectedToken.length && crypto.timingSafeEqual(given, expectedToken)
  if (!valid) {
    return res.status(401).json({ error: 'unauthorized' })
  }
  next()
}

const validMessages = (messages) =>
  Array.isArray(messages) &&
  messages.length > 0 &&
  messages.length <= 40 &&
  messages.every(
    (item) =>
      item &&
      ['user', 'assistant'].includes(item.role) &&
      typeof item.content === 'string' &&
      item.content.length <= 4000
  ) &&
  messages.reduce((sum, item) => sum + item.content.length, 0) <= 12000

let active = 0

app.get('/api/health', (req, res) => {
  res.json({ ok: true })
})

app.get('/api/config', (req, res) => {
  res.json({ authRequired })
})

app.post('/api/chat', globalLimiter, minuteLimiter, dayLimiter, authorize, async (req, res) => {
  const { messages } = req.body || {}

  if (!validMessages(messages)) {
    return res.status(400).json({ error: 'bad_request' })
  }

  if (active >= maxConcurrent) {
    return res.status(503).json({ error: 'busy' })
  }

  active += 1
  let released = false
  const controller = new AbortController()

  res.on('close', () => {
    controller.abort()
    if (!released) {
      released = true
      active -= 1
    }
  })

  let upstream
  try {
    upstream = await fetch(`${llamaUrl}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: modelName,
        stream: true,
        temperature: 0.7,
        max_tokens: maxTokens,
        chat_template_kwargs: { enable_thinking: false },
        messages: [
          { role: 'system', content: systemPrompt },
          ...messages.map(({ role, content }) => ({ role, content }))
        ]
      }),
      signal: controller.signal
    })
  } catch {
    return res.status(502).json({ error: 'upstream_unavailable' })
  }

  if (!upstream.ok || !upstream.body) {
    return res.status(502).json({ error: 'upstream_error' })
  }

  res.status(200).set({
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no'
  })
  res.flushHeaders()

  try {
    for await (const chunk of upstream.body) {
      res.write(chunk)
    }
  } catch {
  } finally {
    res.end()
  }
})

app.use(express.static(publicDir))

app.get('*', (req, res, next) => {
  if (req.path.startsWith('/api/')) {
    return next()
  }
  res.sendFile(path.join(publicDir, 'index.html'), (error) => {
    if (error) {
      next()
    }
  })
})

app.use((error, req, res, next) => {
  if (res.headersSent) {
    return next(error)
  }
  res.status(error.status || 500).json({ error: 'server_error' })
})

app.listen(port, () => {
  console.log(`Сервер запущен на порту ${port}, доступ ${authRequired ? 'по токену' : 'без токена'}`)
})

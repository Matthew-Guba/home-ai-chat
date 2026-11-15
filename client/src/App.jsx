import { useEffect, useRef, useState } from 'react'
import { streamChat } from './api.js'

const readStorage = (key, fallback) => {
  try {
    const raw = localStorage.getItem(key)
    return raw ? JSON.parse(raw) : fallback
  } catch {
    return fallback
  }
}

const writeStorage = (key, value) => {
  try {
    localStorage.setItem(key, JSON.stringify(value))
  } catch {
  }
}

export default function App() {
  const [authRequired, setAuthRequired] = useState(null)
  const [token, setToken] = useState(() => readStorage('chat-token', ''))
  const [tokenInput, setTokenInput] = useState('')
  const [messages, setMessages] = useState(() => readStorage('chat-history', []))
  const [input, setInput] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const controllerRef = useRef(null)
  const bottomRef = useRef(null)

  useEffect(() => {
    fetch('/api/config')
      .then((response) => response.json())
      .then((data) => setAuthRequired(Boolean(data.authRequired)))
      .catch(() => setAuthRequired(false))
  }, [])

  useEffect(() => {
    writeStorage('chat-history', messages)
  }, [messages])

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ block: 'end' })
  }, [messages])

  const login = (event) => {
    event.preventDefault()
    const value = tokenInput.trim()
    if (!value) {
      return
    }
    writeStorage('chat-token', value)
    setToken(value)
    setTokenInput('')
    setError('')
  }

  const logout = () => {
    controllerRef.current?.abort()
    writeStorage('chat-token', '')
    setToken('')
  }

  const clearChat = () => {
    controllerRef.current?.abort()
    setMessages([])
    setError('')
  }

  const stop = () => {
    controllerRef.current?.abort()
  }

  const send = async () => {
    const text = input.trim()
    if (!text || busy) {
      return
    }

    const history = [...messages, { role: 'user', content: text }]
    setMessages([...history, { role: 'assistant', content: '' }])
    setInput('')
    setError('')
    setBusy(true)

    const controller = new AbortController()
    controllerRef.current = controller

    try {
      await streamChat(
        history.slice(-30),
        token,
        (delta) => {
          setMessages((current) => {
            const next = current.slice()
            const last = next[next.length - 1]
            next[next.length - 1] = { ...last, content: last.content + delta }
            return next
          })
        },
        controller.signal
      )
    } catch (caught) {
      if (caught.name !== 'AbortError') {
        setError(caught.message)
        if (caught.status === 401) {
          setAuthRequired(true)
          logout()
        }
      }
    } finally {
      setMessages((current) => {
        const last = current[current.length - 1]
        return last && last.role === 'assistant' && last.content === '' ? current.slice(0, -1) : current
      })
      setBusy(false)
      controllerRef.current = null
    }
  }

  const onKeyDown = (event) => {
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault()
      send()
    }
  }

  if (authRequired === null) {
    return (
      <main className="login">
        <p>Загрузка…</p>
      </main>
    )
  }

  if (authRequired && !token) {
    return (
      <main className="login">
        <form onSubmit={login}>
          <h1>Home AI Chat</h1>
          <p>Введите токен доступа к серверу</p>
          <input
            type="password"
            value={tokenInput}
            onChange={(event) => setTokenInput(event.target.value)}
            placeholder="Токен"
            autoFocus
          />
          <button type="submit">Войти</button>
          {error && <div className="error">{error}</div>}
        </form>
      </main>
    )
  }

  return (
    <div className="app">
      <header>
        <h1>Home AI Chat</h1>
        <div className="actions">
          <button type="button" onClick={clearChat}>Очистить</button>
          {authRequired && <button type="button" onClick={logout}>Выйти</button>}
        </div>
      </header>

      <main className="messages">
        {messages.length === 0 && <p className="empty">Напишите первое сообщение</p>}
        {messages.map((message, index) => (
          <div key={index} className={`message ${message.role}`}>
            {message.content || (busy && index === messages.length - 1 ? '…' : '')}
          </div>
        ))}
        <div ref={bottomRef} />
      </main>

      {error && <div className="error">{error}</div>}

      <footer>
        <textarea
          value={input}
          onChange={(event) => setInput(event.target.value)}
          onKeyDown={onKeyDown}
          placeholder="Сообщение"
          rows={1}
          maxLength={4000}
        />
        {busy ? (
          <button type="button" onClick={stop}>Стоп</button>
        ) : (
          <button type="button" onClick={send} disabled={!input.trim()}>Отправить</button>
        )}
      </footer>
    </div>
  )
}

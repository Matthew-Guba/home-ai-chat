const errorTexts = {
  401: 'Неверный токен доступа',
  429: 'Слишком много запросов, подождите минуту',
  502: 'Сервер модели недоступен',
  503: 'Сервер занят, попробуйте через несколько секунд'
}

export async function streamChat(messages, token, onDelta, signal) {
  const response = await fetch('/api/chat', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-access-token': token
    },
    body: JSON.stringify({ messages }),
    signal
  })

  if (!response.ok) {
    const message = errorTexts[response.status] || `Ошибка сервера (${response.status})`
    throw Object.assign(new Error(message), { status: response.status })
  }

  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''

  while (true) {
    const { done, value } = await reader.read()
    if (done) {
      break
    }

    buffer += decoder.decode(value, { stream: true })
    const lines = buffer.split('\n')
    buffer = lines.pop()

    for (const line of lines) {
      if (!line.startsWith('data:')) {
        continue
      }
      const payload = line.slice(5).trim()
      if (payload === '[DONE]') {
        return
      }
      try {
        const delta = JSON.parse(payload).choices?.[0]?.delta?.content
        if (delta) {
          onDelta(delta)
        }
      } catch {
      }
    }
  }
}

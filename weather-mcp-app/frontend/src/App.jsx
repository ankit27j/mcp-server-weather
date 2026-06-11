import { useEffect, useMemo, useRef, useState } from 'react'

// Call via local proxy to avoid browser CORS / network restrictions.
const ANTHROPIC_URL = '/api/claude'

const TOOL_DEFS = [
  {
    name: 'get_current_weather',
    description: 'Get current weather by city name.',
    input_schema: {
      type: 'object',
      properties: {
        city: { type: 'string', description: 'City name' },
      },
      required: ['city'],
    },
  },
  {
    name: 'get_weather_forecast',
    description: 'Get weather forecast for a city.',
    input_schema: {
      type: 'object',
      properties: {
        city: { type: 'string' },
        days: {
          type: 'number',
          description: 'Number of days 1-5',
          default: 5,
        },
      },
      required: ['city'],
    },
  },
  {
    name: 'get_weather_by_coordinates',
    description: 'Get current weather by coordinates.',
    input_schema: {
      type: 'object',
      properties: {
        lat: { type: 'number' },
        lon: { type: 'number' },
      },
      required: ['lat', 'lon'],
    },
  },
]

function extractTextBlocks(content) {
  if (!Array.isArray(content)) return ''
  return content
    .filter((b) => b && b.type === 'text' && typeof b.text === 'string')
    .map((b) => b.text)
    .join('')
    .trim()
}

function extractToolUses(content) {
  if (!Array.isArray(content)) return []
  return content.filter((b) => b && b.type === 'tool_use')
}

function mcpResultToText(mcpResult) {
  // mcpResult: { content: [{type:'text', text:'...'}], isError?: true }
  const blocks = mcpResult?.content
  if (!Array.isArray(blocks) || blocks.length === 0) return ''
  const texts = blocks
    .filter((b) => b && b.type === 'text')
    .map((b) => (typeof b.text === 'string' ? b.text : ''))
    .filter(Boolean)
  return texts.join('\n').trim()
}

async function callAnthropic({ system, messages, tools }) {
  // Quick health check so we can show a clear message if the proxy isn't running.
  try {
    const h = await fetch('/api/health')
    if (!h.ok) throw new Error('health not ok')
  } catch {
    throw new Error('Proxy server is not running (expected http://localhost:3001). Start it with: npm --prefix weather-mcp-app\\frontend run proxy')
  }

  const payload = {
    model: 'claude-sonnet-4-20250514',
    max_tokens: 1024,
    system,
    messages,
    tools,
  }

  const maxAttempts = 3
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const resp = await fetch(ANTHROPIC_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(payload),
    })

    if (resp.ok) {
      return resp.json()
    }

    // Auto-backoff on 429 using server-provided retry_after_ms.
    if (resp.status === 429 && attempt < maxAttempts) {
      let retryMs = 6000
      try {
        const data = await resp.json()
        if (data && typeof data.retry_after_ms === 'number') {
          retryMs = Math.max(1000, Math.min(data.retry_after_ms, 60000))
        }
      } catch {
        // ignore parse errors
      }
      await new Promise((r) => setTimeout(r, retryMs))
      continue
    }

    const text = await resp.text().catch(() => '')
    if (resp.status === 429) {
      throw new Error('Rate limited by Anthropic (429). Please wait a bit and try again.')
    }
    throw new Error(`Anthropic API error (${resp.status}): ${text || resp.statusText}`)
  }

  throw new Error('Anthropic request failed after retries.')
}

async function callToolProxy(tool_name, tool_input) {
  const resp = await fetch('/api/tool', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ tool_name, tool_input }),
  })

  if (!resp.ok) {
    const text = await resp.text().catch(() => '')
    throw new Error(`Tool proxy error (${resp.status}): ${text || resp.statusText}`)
  }

  return resp.json() // { result }
}

function TypingIndicator() {
  return (
    <div className="typing">
      <span className="dot" />
      <span className="dot" />
      <span className="dot" />
    </div>
  )
}

function CloudIcon() {
  return (
    <svg className="cloud" viewBox="0 0 24 24" aria-hidden="true">
      <path
        fill="currentColor"
        d="M19.36 10.04C18.67 6.59 15.64 4 12 4 9.11 4 6.6 5.64 5.35 8.04 2.34 8.36 0 10.9 0 14c0 3.31 2.69 6 6 6h13c2.76 0 5-2.24 5-5 0-2.64-2.05-4.78-4.64-4.96z"
      />
    </svg>
  )
}

export default function App() {
  const [uiMessages, setUiMessages] = useState([]) // { role, text }
  const [anthropicMessages, setAnthropicMessages] = useState([])
  const [input, setInput] = useState('')
  const [isTyping, setIsTyping] = useState(false)
  const [error, setError] = useState('')
  const bottomRef = useRef(null)

  const systemPrompt = useMemo(
    () =>
      'You are a helpful weather assistant. Use the available tools to answer weather questions accurately.',
    [],
  )

  function truncateHistory(history, maxTurns = 12) {
    // Keep last N messages (turns) to reduce token usage / rate-limit / 500 risk.
    if (!Array.isArray(history)) return []
    if (history.length <= maxTurns) return history
    return history.slice(history.length - maxTurns)
  }

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' })
  }, [uiMessages, isTyping])

  async function handleSend() {
    const text = input.trim()
    if (!text || isTyping) return

    setError('')
    setInput('')

    const userUi = { role: 'user', text }
    const userAnth = { role: 'user', content: [{ type: 'text', text }] }

    // optimistic append (UI only). We update the API conversation history exactly once, later.
    setUiMessages((prev) => [...prev, userUi])
    setIsTyping(true)

    try {
      // First Claude call
      const history1 = truncateHistory([...anthropicMessages, userAnth])
      const first = await callAnthropic({
        system: systemPrompt,
        messages: history1,
        tools: TOOL_DEFS,
      })

      const assistantContent1 = first?.content || []
      const toolUses = extractToolUses(assistantContent1)

      // Always store assistant tool_use turn in conversation history (even if not shown as text)
      const assistantMsg1 = { role: 'assistant', content: assistantContent1 }

      if (toolUses.length > 0) {
        // Execute tools
        const toolResults = await Promise.all(
          toolUses.map(async (tu) => {
            const name = tu.name
            const input = tu.input || {}
            const proxyResp = await callToolProxy(name, input)
            const mcpText = mcpResultToText(proxyResp.result)
            return {
              type: 'tool_result',
              tool_use_id: tu.id,
              content: mcpText || 'No result',
            }
          }),
        )

        // Follow-up message to Claude with tool_result blocks
        const toolResultMsg = { role: 'user', content: toolResults }

        const history2 = truncateHistory([...history1, assistantMsg1, toolResultMsg])

        const second = await callAnthropic({
          system: systemPrompt,
          messages: history2,
          tools: TOOL_DEFS,
        })

        const finalText = extractTextBlocks(second?.content)
        setAnthropicMessages([...history2, { role: 'assistant', content: second?.content || [] }])
        setUiMessages((prev) => [...prev, { role: 'assistant', text: finalText || '(No response)' }])
      } else {
        const textOut = extractTextBlocks(assistantContent1)
        setAnthropicMessages([...history1, assistantMsg1])
        setUiMessages((prev) => [...prev, { role: 'assistant', text: textOut || '(No response)' }])
      }
    } catch (e) {
      setError(e?.message || String(e))
    } finally {
      setIsTyping(false)
    }
  }

  function onKeyDown(e) {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault()
      handleSend()
    }
  }

  return (
    <div className="app">
      <header className="header">
        <div className="title">Weather Assistant</div>
        <div className="badge">Claude + MCP</div>
      </header>

      <main className="chat">
        {uiMessages.length === 0 && !isTyping ? (
          <div className="empty">
            <div className="emptyTitle">Ask me about the weather</div>
            <div className="emptyHints">
              <div>Try: What's the weather in Mumbai?</div>
              <div>Try: 5-day forecast for Delhi</div>
              <div>Try: Weather at coordinates 28.6, 77.2</div>
            </div>
          </div>
        ) : null}

        {uiMessages.map((m, idx) => (
          <div
            key={idx}
            className={m.role === 'user' ? 'row rowUser' : 'row rowAssistant'}
          >
            {m.role === 'assistant' ? (
              <div className="avatar">
                <CloudIcon />
              </div>
            ) : null}

            <div className={m.role === 'user' ? 'bubble bubbleUser' : 'bubble bubbleAssistant'}>
              {m.text}
            </div>
          </div>
        ))}

        {isTyping ? (
          <div className="row rowAssistant">
            <div className="avatar">
              <CloudIcon />
            </div>
            <div className="bubble bubbleAssistant">
              <TypingIndicator />
            </div>
          </div>
        ) : null}

        <div ref={bottomRef} />
      </main>

      <footer className="inputBar">
        <div className="inputWrap">
          <input
            className="input"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={onKeyDown}
            placeholder="Ask about weather (e.g., What's the weather in Mumbai?)"
            disabled={isTyping}
          />
          <button className="send" onClick={handleSend} disabled={isTyping || !input.trim()}>
            Send
          </button>
        </div>

        {error ? <div className="error">{error}</div> : null}
      </footer>
    </div>
  )
}

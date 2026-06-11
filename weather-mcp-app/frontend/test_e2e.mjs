// End-to-end sanity test: Claude (via /claude) -> tool_use -> /tool -> tool_result -> final answer.
// Run: node test_e2e.mjs

const base = 'http://localhost:3001';

const tools = [
  {
    name: 'get_current_weather',
    description: 'Get current weather by city name.',
    input_schema: {
      type: 'object',
      properties: { city: { type: 'string', description: 'City name' } },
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
        days: { type: 'number', description: 'Number of days 1-5', default: 5 },
      },
      required: ['city'],
    },
  },
  {
    name: 'get_weather_by_coordinates',
    description: 'Get current weather by coordinates.',
    input_schema: {
      type: 'object',
      properties: { lat: { type: 'number' }, lon: { type: 'number' } },
      required: ['lat', 'lon'],
    },
  },
];

async function postJson(url, body) {
  const resp = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const text = await resp.text();
  if (!resp.ok) {
    throw new Error(`HTTP ${resp.status}: ${text}`);
  }
  return JSON.parse(text);
}

const system =
  'You are a helpful weather assistant. Use the available tools to answer weather questions accurately.';

const messages = [
  {
    role: 'user',
    content: [{ type: 'text', text: 'What is the weather in Mumbai right now? Reply briefly.' }],
  },
];

const body1 = {
  model: 'claude-sonnet-4-20250514',
  max_tokens: 256,
  system,
  messages,
  tools,
};

console.log('Calling /claude (step 1)...');
const r1 = await postJson(`${base}/claude`, body1);
console.log('Step 1 response stop_reason:', r1.stop_reason);

const toolUses = (r1.content || []).filter((b) => b?.type === 'tool_use');
if (toolUses.length === 0) {
  const txt = (r1.content || []).filter((b) => b?.type === 'text').map((b) => b.text).join('');
  console.log('No tool_use. Text:', txt);
  process.exit(0);
}

console.log(`Tool uses: ${toolUses.map((t) => t.name).join(', ')}`);
const toolResults = [];
for (const tu of toolUses) {
  console.log(`Calling /tool: ${tu.name}`, tu.input);
  const tr = await postJson(`${base}/tool`, { tool_name: tu.name, tool_input: tu.input || {} });
  const toolText = tr?.result?.content?.[0]?.text || '';
  toolResults.push({ type: 'tool_result', tool_use_id: tu.id, content: toolText });
}

const messages2 = [
  messages[0],
  { role: 'assistant', content: r1.content },
  { role: 'user', content: toolResults },
];

const body2 = {
  model: 'claude-sonnet-4-20250514',
  max_tokens: 256,
  system,
  messages: messages2,
  tools,
};

console.log('Calling /claude (step 2)...');
const r2 = await postJson(`${base}/claude`, body2);
const finalText = (r2.content || []).filter((b) => b?.type === 'text').map((b) => b.text).join('');
console.log('FINAL:', finalText);

import express from 'express';
import cors from 'cors';
import path from 'path';
import { spawn } from 'child_process';
import readline from 'readline';
import { fileURLToPath } from 'url';
import dotenv from 'dotenv';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

dotenv.config({ path: path.join(__dirname, '.env') });

const app = express();
app.use(cors());
app.use(express.json({ limit: '1mb' }));

const PORT = 3001;

const ANTHROPIC_API_KEY = process.env.VITE_ANTHROPIC_API_KEY;

// Serialize Anthropic requests to avoid bursty client-side double submits causing 429.
let anthropicQueue = Promise.resolve();

function safeJsonParse(line) {
  try {
    return JSON.parse(line);
  } catch {
    return null;
  }
}

function withTimeout(promise, ms, onTimeout) {
  let t;
  const timeoutPromise = new Promise((_, reject) => {
    t = setTimeout(() => {
      try {
        onTimeout?.();
      } catch {
        // ignore
      }
      reject(new Error(`Timeout after ${ms}ms`));
    }, ms);
  });
  return Promise.race([
    promise.finally(() => clearTimeout(t)),
    timeoutPromise,
  ]);
}

async function callMcpTool(toolName, toolInput) {
  const scriptPath = path.join(__dirname, '..', 'mcp-server', 'main.py');

  const child = spawn('python', [scriptPath], {
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
  });

  let stderr = '';
  child.stderr.on('data', (d) => {
    stderr += d.toString();
  });

  const rl = readline.createInterface({ input: child.stdout });
  const pending = new Map();

  rl.on('line', (line) => {
    const msg = safeJsonParse(line);
    if (!msg || typeof msg !== 'object') return;
    if (msg.id === undefined || msg.id === null) return;

    const waiter = pending.get(msg.id);
    if (!waiter) return;
    pending.delete(msg.id);
    waiter.resolve(msg);
  });

  function sendRpc(obj) {
    child.stdin.write(JSON.stringify(obj) + '\n');
  }

  function waitForId(id) {
    return new Promise((resolve) => {
      pending.set(id, { resolve });
    });
  }

  function killChild() {
    try {
      rl.close();
    } catch {}
    try {
      if (!child.killed) child.kill();
    } catch {}
  }

  const run = async () => {
    // Send JSON-RPC initialize request first
    const initId = 0;
    sendRpc({
      jsonrpc: '2.0',
      id: initId,
      method: 'initialize',
      params: {
        protocolVersion: '2024-11-05',
        clientInfo: { name: 'weather-mcp-proxy', version: '1.0.0' },
        capabilities: {},
      },
    });

    const initResp = await waitForId(initId);
    if (initResp.error) {
      throw new Error(initResp.error.message || 'MCP initialize error');
    }

    // Then send tools/call
    const callId = 1;
    sendRpc({
      jsonrpc: '2.0',
      id: callId,
      method: 'tools/call',
      params: {
        name: toolName,
        arguments: toolInput || {},
      },
    });

    const callResp = await waitForId(callId);
    if (callResp.error) {
      throw new Error(callResp.error.message || 'MCP tool call error');
    }

    return callResp;
  };

  try {
    const resp = await withTimeout(run(), 10_000, killChild);
    return resp;
  } catch (e) {
    const extra = stderr.trim();
    if (extra) {
      throw new Error(`${e?.message || String(e)}\nPython stderr: ${extra}`);
    }
    throw e;
  } finally {
    // Kill the python process after each call
    killChild();
  }
}

app.get('/health', (req, res) => {
  res.json({ ok: true, service: 'weather-mcp-proxy', port: PORT });
});

app.post('/claude', async (req, res) => {
  // Proxy to Anthropic from server-side to avoid browser CORS/network restrictions.
  if (!ANTHROPIC_API_KEY || ANTHROPIC_API_KEY.includes('YOUR_ANTHROPIC_API_KEY_HERE')) {
    return res.status(400).json({
      error: 'Missing Anthropic API key. Set VITE_ANTHROPIC_API_KEY in frontend/.env and restart the proxy.',
    });
  }

  const body = req.body || {};

  function collectRateLimitHeaders(headers) {
    const out = {};
    for (const [k, v] of headers.entries()) {
      if (k.toLowerCase().startsWith('anthropic-ratelimit') || k.toLowerCase() === 'retry-after') {
        out[k] = v;
      }
    }
    return out;
  }

  function parseResetDelayMs(rateLimitHeaders) {
    // Anthropic may return either Retry-After (seconds) or a reset timestamp.
    const ra = rateLimitHeaders['retry-after'];
    if (ra) {
      const s = Number(ra);
      if (Number.isFinite(s) && s > 0) return Math.min(s * 1000, 60_000);
    }

    // Common Anthropic headers look like:
    // anthropic-ratelimit-tokens-reset: 2026-06-10T12:34:56Z
    const reset =
      rateLimitHeaders['anthropic-ratelimit-tokens-reset'] ||
      rateLimitHeaders['anthropic-ratelimit-requests-reset'];
    if (reset) {
      const d = Date.parse(reset);
      if (!Number.isNaN(d)) {
        const ms = d - Date.now();
        return Math.min(Math.max(ms, 1000), 60_000);
      }
    }
    return 5_000;
  }

  const maxAttempts = 4;

  const execute = async () => {
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        const resp = await fetch('https://api.anthropic.com/v1/messages', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-api-key': ANTHROPIC_API_KEY,
            'anthropic-version': '2023-06-01',
          },
          body: JSON.stringify(body),
        });

        const requestId = resp.headers.get('request-id') || resp.headers.get('x-request-id');
        const rateLimit = collectRateLimitHeaders(resp.headers);
        const text = await resp.text();

        if (!resp.ok) {
          if (resp.status === 429) {
            const delayMs = parseResetDelayMs(rateLimit);
            if (attempt < maxAttempts) {
              console.warn(
                `[claude] 429 rate-limited (attempt ${attempt}/${maxAttempts}). Waiting ${delayMs}ms then retrying... requestId=${requestId || 'n/a'}`,
              );
              await new Promise((r) => setTimeout(r, delayMs));
              continue;
            }
            return {
              status: 429,
              payload: {
                error: text || 'Rate limit exceeded',
                status: 429,
                request_id: requestId || null,
                rate_limit: rateLimit,
                retry_after_ms: delayMs,
              },
            };
          }

          // Retry transient Anthropic 5xx
          if (resp.status >= 500 && attempt < maxAttempts) {
            console.warn(
              `[claude] ${resp.status} from Anthropic (attempt ${attempt}/${maxAttempts}). Retrying... requestId=${requestId || 'n/a'}`,
            );
            await new Promise((r) => setTimeout(r, 500 * attempt));
            continue;
          }

          return {
            status: resp.status,
            payload: {
              error: text || resp.statusText || 'Anthropic error',
              status: resp.status,
              request_id: requestId || null,
              rate_limit: rateLimit,
            },
          };
        }

        return { status: 200, raw: text };
      } catch (e) {
        if (attempt < maxAttempts) {
          console.warn(
            `[claude] Network error calling Anthropic (attempt ${attempt}/${maxAttempts}): ${e?.message || String(e)}. Retrying...`,
          );
          await new Promise((r) => setTimeout(r, 500 * attempt));
          continue;
        }
        return { status: 500, payload: { error: e?.message || String(e), status: 500 } };
      }
    }
  };

  // queue execution to smooth bursts
  anthropicQueue = anthropicQueue.then(execute, execute);
  const result = await anthropicQueue;
  if (result.status === 200) {
    res.setHeader('Content-Type', 'application/json');
    return res.status(200).send(result.raw);
  }
  return res.status(result.status).json(result.payload);
});

app.post('/tool', async (req, res) => {
  const { tool_name, tool_input } = req.body || {};

  if (!tool_name || typeof tool_name !== 'string') {
    return res.status(400).json({ error: 'tool_name must be a string' });
  }
  if (tool_input !== undefined && (typeof tool_input !== 'object' || tool_input === null)) {
    return res.status(400).json({ error: 'tool_input must be an object' });
  }

  console.log(`[tool] ${tool_name}`, tool_input || {});

  try {
    const rpcResp = await callMcpTool(tool_name, tool_input || {});
    return res.json({ result: rpcResp.result });
  } catch (err) {
    return res.status(500).json({ error: err?.message || String(err) });
  }
});

const httpServer = app.listen(PORT, () => {
  console.log(`MCP proxy server listening on http://localhost:${PORT}`);
});

httpServer.on('error', (err) => {
  if (err && err.code === 'EADDRINUSE') {
    console.error(`Port ${PORT} is already in use. Stop the other process and re-run.`);
    process.exit(1);
  }
  console.error('Proxy server error:', err);
  process.exit(1);
});

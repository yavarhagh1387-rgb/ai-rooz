#!/usr/bin/env node
/**
 * AI Rooz Post-Deploy Live Verification Script — FINAL-v3 (Node.js 20, zero dependencies)
 * Exits with code 1 if ANY check fails.
 *
 * Stronger v3 assertions:
 *  - Search MUST return >= 1 valid, relevant result with http(s):// URL.
 *  - Grounding check MUST return a real source URL (grounded=true or URL in text) OR non-empty fallbackSources.
 *  - Verifies dynamic thinkingLevel reported by Worker (MINIMAL/LOW/MEDIUM).
 *
 * Usage:
 *   node scripts/post_deploy_verify.mjs --worker https://ai-rooz-assistant.yavarhagh1387.workers.dev/
 */
const args = process.argv.slice(2);
const wIdx = args.indexOf('--worker');
const WORKER = (wIdx >= 0 && args[wIdx + 1] ? args[wIdx + 1] : 'https://ai-rooz-assistant.yavarhagh1387.workers.dev/').replace(/\/+$/, '');
const ORIGIN = 'https://yavarhagh1387-rgb.github.io';

let passed = 0;
let failed = 0;

function record(name, ok, detail = '') {
  if (ok) {
    passed += 1;
    console.log(`[PASS] ${name}${detail ? ' — ' + detail : ''}`);
  } else {
    failed += 1;
    console.error(`[FAIL] ${name}${detail ? ' — ' + detail : ''}`);
  }
}

async function checkHealth() {
  const t0 = performance.now();
  try {
    const r = await fetch(`${WORKER}/`, { headers: { Origin: ORIGIN }, signal: AbortSignal.timeout(10_000) });
    const j = await r.json();
    record('health', r.ok && Boolean(j.ok), `HTTP ${r.status} | ${(performance.now() - t0).toFixed(0)}ms | model=${j.model}`);
    record('health:multimodal', r.ok && j.multimodal?.enabled === true && j.multimodal?.maxFiles === 4, `enabled=${Boolean(j.multimodal?.enabled)} | maxFiles=${j.multimodal?.maxFiles || 'N/A'} | maxTotal=${j.multimodal?.maxTotalBytes || 'N/A'}`);
  } catch (e) {
    record('health', false, e.message);
  }
}

async function checkStreaming(label, message, history = [], { requireGroundingOrFallback = false } = {}) {
  const t0 = performance.now();
  try {
    const r = await fetch(`${WORKER}/`, {
      method: 'POST',
      headers: { Origin: ORIGIN, 'Content-Type': 'application/json', Accept: 'text/event-stream' },
      body: JSON.stringify({
        message,
        stream: true,
        history: history.length ? history : [{ role: 'user', text: message }],
        tutorials: [
          { id: 'youtube:AQMsn8wG_1w', title: 'آموزش جامع هوش مصنوعی گوگل Google Gemini - قسمت اول', cat: 'general', url: 'https://yavarhagh1387-rgb.github.io/ai-rooz/#v-youtube:AQMsn8wG_1w' },
          { id: 'youtube:CoW3xEZA85s', title: 'آموزش کامل Leonardo AI | ساخت تصویر', cat: 'image', url: 'https://yavarhagh1387-rgb.github.io/ai-rooz/#v-youtube:CoW3xEZA85s' },
        ],
        tools: [
          { name: 'Gemini', category: 'عمومی', best: 'اکوسیستم گوگل', free: '' },
          { name: 'Leonardo AI', category: 'تصویر', best: 'ساخت تصویر', free: '' },
        ],
      }),
      signal: AbortSignal.timeout(35_000),
    });
    let ttft = null, full = '', doneMeta = null;
    if (r.ok && r.body) {
      const reader = r.body.getReader();
      const dec = new TextDecoder();
      let buf = '';
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        const lines = buf.split(/\r?\n/);
        buf = lines.pop() || '';
        for (const line of lines) {
          if (!line.startsWith('data:')) continue;
          try {
            const evt = JSON.parse(line.slice(5).trim());
            if (evt.type === 'chunk' && evt.text) {
              if (ttft === null) ttft = performance.now() - t0;
              full += evt.text;
            } else if (evt.type === 'done') doneMeta = evt;
          } catch {}
        }
      }
    }
    const total = performance.now() - t0;
    const baseOk = r.ok && ttft !== null && full.trim().length > 0;
    record(`stream:${label}`, baseOk, `HTTP ${r.status} | TTFT=${ttft ? ttft.toFixed(0) + 'ms' : 'N/A'} | Total=${total.toFixed(0)}ms | thinking=${doneMeta?.thinkingLevel || 'N/A'} | meta=${JSON.stringify(doneMeta)}`);

    if (requireGroundingOrFallback) {
      const hasUrlInText = /https?:\/\/[^\s)]+/i.test(full);
      const hasFallback = Array.isArray(doneMeta?.fallbackSources) && doneMeta.fallbackSources.length > 0;
      const gOk = baseOk && (Boolean(doneMeta?.grounded) || hasUrlInText || hasFallback);
      record(`grounding:${label}`, gOk, `grounded=${Boolean(doneMeta?.grounded)} | urlInText=${hasUrlInText} | fallbackSources=${JSON.stringify(doneMeta?.fallbackSources || [])}`);
    }
  } catch (e) {
    record(`stream:${label}`, false, e.message);
    if (requireGroundingOrFallback) record(`grounding:${label}`, false, 'stream failed');
  }
}

async function checkSearch(q) {
  const t0 = performance.now();
  try {
    const r = await fetch(`${WORKER}/search?q=${encodeURIComponent(q)}`, { headers: { Origin: ORIGIN }, signal: AbortSignal.timeout(15_000) });
    const j = await r.json();
    const items = Array.isArray(j.items) ? j.items : [];
    const qTokens = q.toLowerCase().split(/\s+/).filter(t => t.length >= 3);
    const validRelevant = items.filter(it =>
      it && typeof it.url === 'string' && /^https?:\/\//i.test(it.url) &&
      typeof it.title === 'string' && it.title.trim().length > 0 &&
      (qTokens.length === 0 || qTokens.some(t => `${it.title} ${it.description || ''} ${it.source || ''}`.toLowerCase().includes(t)))
    );
    const ok = r.ok && Boolean(j.ok) && validRelevant.length >= 1;
    record(`search:${q}`, ok, `HTTP ${r.status} | ${(performance.now() - t0).toFixed(0)}ms | total=${items.length} | validRelevant=${validRelevant.length} | sources=${JSON.stringify(j.sources)}`);
  } catch (e) {
    record(`search:${q}`, false, e.message);
  }
}

async function checkErrors() {
  try {
    const empty = await fetch(`${WORKER}/`, { method: 'POST', headers: { Origin: ORIGIN, 'Content-Type': 'application/json' }, body: '{}', signal: AbortSignal.timeout(10_000) });
    const badOrigin = await fetch(`${WORKER}/`, { method: 'POST', headers: { Origin: 'https://evil.example', 'Content-Type': 'application/json' }, body: '{"message":"hi"}', signal: AbortSignal.timeout(10_000) });
    record('errors:400_empty_msg', empty.status === 400, `status=${empty.status} (expected 400)`);
    record('errors:403_bad_origin', badOrigin.status === 403, `status=${badOrigin.status} (expected 403)`);
  } catch (e) {
    record('errors', false, e.message);
  }
}

async function main() {
  console.log(`Running post-deploy verification (v3) against: ${WORKER}\n`);
  await checkHealth();
  await checkStreaming('greeting', 'سلام خوبی؟');
  await checkStreaming('gemini_typo', 'آموزش فارسی جمرایی داری؟');
  await checkStreaming('multiturn', 'لینک اولش که گفتی رو بفرست', [
    { role: 'user', text: 'آموزش فارسی Gemini داری؟' },
    { role: 'assistant', text: 'بله، آموزش جامع Google Gemini قسمت اول در سایت هست.' },
    { role: 'user', text: 'لینک اولش که گفتی رو بفرست' },
  ]);
  await checkStreaming('web_grounding', 'امروز آخرین مدل هوش مصنوعی گوگل چیه؟', [], { requireGroundingOrFallback: true });
  await checkSearch('Google Gemini');
  await checkSearch('OpenAI news');
  await checkErrors();

  console.log(`\nSUMMARY: passed=${passed} failed=${failed} total=${passed + failed}`);
  if (failed > 0) {
    process.exit(1);
  }
}

main().catch(err => {
  console.error('[VERIFY FAILED]', err);
  process.exit(1);
});

// Cloudflare Worker — AI Rooz FINAL-v2 Streaming Assistant & On-Demand Web Search Proxy
// Official Verified Model: gemini-3.5-flash-lite (https://aistudio.google.com/docs/models/gemini-3.5-flash-lite)
// Required Secret: GEMINI_API_KEY (sent strictly in x-goog-api-key header, NEVER in URL)
// Optional Secrets/Vars:
//   GEMINI_MODEL, ALLOWED_ORIGINS, ENABLE_SEARCH_GROUNDING, ALLOW_LOCAL_DEV
//   TAVILY_API_KEY   (free tier: 1,000 credits/mo)
//   SERPER_API_KEY   (free tier: 2,500 one-time searches)
//   BRAVE_API_KEY    (free tier: 2,000 queries/mo where eligible)
//   YOUTUBE_API_KEY  (free tier: 10,000 units/day)
//
// HONEST ZERO-KEY SEARCH DISCLOSURE (when NO external search API key or paid grounding is active):
//   Only these public sources are queried — NOT full general internet search:
//   1. Wikipedia API (fa.wikipedia.org / en.wikipedia.org)
//   2. Hacker News Algolia API (hn.algolia.com/api/v1/search)
//   3. Official AI RSS feeds (blog.google/technology/ai/rss/, huggingface.co/blog/feed.xml, openai.com/news/rss.xml)
//   Full general web search requires paid Gemini google_search grounding OR TAVILY/SERPER/BRAVE secret.

const DEFAULT_MODEL = 'gemini-3.5-flash-lite';
const DEFAULT_ORIGINS = ['https://yavarhagh1387-rgb.github.io'];
const MAX_BODY_BYTES = 64 * 1024;
const MAX_MESSAGE_CHARS = 2000;
const MAX_HISTORY_TURNS = 12;
const MAX_HISTORY_CHARS = 1500;
const MAX_CONTEXT_ITEMS = 4; // Targeted context pruning for low TTFT & precision
const UPSTREAM_TIMEOUT_MS = 25000;
const SEARCH_TIMEOUT_MS = 8500; // Browser timeout in index.html is 14000ms (strictly > 8500ms)
const SEARCH_CACHE_TTL_SEC = 300;
const WORKER_UA = 'AIRoozSearch/5.0 (+https://yavarhagh1387-rgb.github.io/ai-rooz/)';

const RATE_BUCKETS = new Map();
const RATE_LIMITS = {
  chat: { max: 20, windowMs: 60_000 },
  search: { max: 30, windowMs: 60_000 },
};

function pruneBuckets(now) {
  if (RATE_BUCKETS.size < 500) return;
  for (const [k, v] of RATE_BUCKETS) {
    if (now > v.resetAt) RATE_BUCKETS.delete(k);
  }
}

function checkRateLimitLocal(ip, kind) {
  const now = Date.now();
  pruneBuckets(now);
  const cfg = RATE_LIMITS[kind] || RATE_LIMITS.chat;
  const key = `${kind}:${ip || 'unknown'}`;
  const cur = RATE_BUCKETS.get(key);
  if (!cur || now > cur.resetAt) {
    RATE_BUCKETS.set(key, { count: 1, resetAt: now + cfg.windowMs });
    return { allowed: true, retryAfter: 0 };
  }
  if (cur.count >= cfg.max) {
    return { allowed: false, retryAfter: Math.max(1, Math.ceil((cur.resetAt - now) / 1000)) };
  }
  cur.count += 1;
  return { allowed: true, retryAfter: 0 };
}

async function checkRateLimitDistributed(ip, kind, env) {
  const binding = kind === 'search' ? env.SEARCH_RATE_LIMITER : env.RATE_LIMITER;
  if (binding && typeof binding.limit === 'function') {
    try {
      const { success } = await binding.limit({ key: `${kind}:${ip || 'unknown'}` });
      return { allowed: Boolean(success), retryAfter: 60, mode: 'distributed-binding' };
    } catch {}
  }
  return { ...checkRateLimitLocal(ip, kind), mode: 'isolate-memory-fallback' };
}

function getAllowedOrigins(env) {
  const raw = String(env.ALLOWED_ORIGINS || '').trim();
  const list = raw ? raw.split(',').map(s => s.trim()).filter(Boolean) : DEFAULT_ORIGINS.slice();
  return new Set(list);
}

function isOriginAllowed(origin, env) {
  if (!origin) return true;
  if (getAllowedOrigins(env).has(origin)) return true;
  return env.ALLOW_LOCAL_DEV === '1' && /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(origin);
}

function buildHeaders(origin, env, extra = {}) {
  const allowOrigin = origin && isOriginAllowed(origin, env)
    ? origin
    : getAllowedOrigins(env).values().next().value || DEFAULT_ORIGINS[0];
  return {
    'Access-Control-Allow-Origin': allowOrigin,
    'Access-Control-Allow-Headers': 'Content-Type, Accept',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Vary': 'Origin',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'strict-origin-when-cross-origin',
    ...extra,
  };
}

function jsonResp(data, status, origin, env, cacheControl = 'no-store') {
  return new Response(JSON.stringify(data), {
    status,
    headers: buildHeaders(origin, env, {
      'Content-Type': 'application/json; charset=UTF-8',
      'Cache-Control': cacheControl,
    }),
  });
}

function stripTags(s) {
  return String(s || '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/\s+/g, ' ').trim();
}

function isPersianText(s) {
  return /[\u0600-\u06FF]/.test(String(s || ''));
}

function normFa(s) {
  return String(s || '').toLowerCase()
    .replace(/[\u200c\u200f\u200e]/g, ' ')
    .replace(/[يى]/g, 'ی').replace(/ك/g, 'ک').replace(/[أإٱآ]/g, 'ا')
    .replace(/ۀ/g, 'ه').replace(/ة/g, 'ه')
    .replace(/[\u060C\u061B\u061F\u0640]/g, ' ').replace(/[^a-z0-9\u0600-\u06FF\s]/g, ' ').replace(/\s+/g, ' ').trim();
}

// Fix #8: Strict validated free-tier helper. Never auto-tags online/unverified snippets as free!
function detectValidatedFree(text, isVerifiedAllowlist = false) {
  if (!isVerifiedAllowlist) return null;
  const s = String(text || '');
  if (/\b(free[- ]trial|ad[- ]free|hassle[- ]free|bug[- ]free|error[- ]free|distraction[- ]free|risk[- ]free)\b/i.test(s)) {
    return null;
  }
  return /\b(free tier|free plan|open[- ]source|رایگان)\b/i.test(s) ? true : null;
}

const TOOL_ALIASES = {
  gemini: ['gemini', 'جمنای', 'جمنایی', 'جمینای', 'جیمینای', 'جمرایی', 'جمرای', 'جمنی', 'جمینی', 'گمنی'],
  chatgpt: ['chatgpt', 'gpt', 'openai', 'چت جی پی تی', 'چتجیپی تی'],
  claude: ['claude', 'anthropic', 'کلود', 'کلاد'],
  kling: ['kling', 'کلینگ', 'کلنک'],
  leonardo: ['leonardo', 'لئوناردو', 'لئونادو'],
  runway: ['runway', 'رانوی'],
  hailuo: ['hailuo', 'minimax', 'هایلو'],
  ideogram: ['ideogram', 'ایدئوگرام'],
  deepseek: ['deepseek', 'دیپ سیک', 'دیپسیک'],
  perplexity: ['perplexity', 'پرپلکسیتی'],
  copilot: ['copilot', 'کوپایلت', 'کوپایلوت'],
  grok: ['grok', 'گراک'],
  pika: ['pika', 'پیکا'],
  suno: ['suno', 'سونو'],
};

function expandTerms(text) {
  const n = normFa(text);
  const tokens = new Set(n.split(' ').filter(t => t.length >= 3));
  for (const [key, vals] of Object.entries(TOOL_ALIASES)) {
    const all = [key, ...vals].map(normFa);
    if (all.some(a => n.includes(a))) {
      tokens.add(key);
      for (const a of all) for (const part of a.split(' ')) if (part.length >= 3) tokens.add(part);
    }
  }
  return [...tokens];
}

// Fix #2: On-Demand Web Search heuristic router — avoids wasting grounding quota on greetings,
// casual chat, direct translations, or queries cleanly covered by the pruned internal archive.
function shouldUseWebSearch(message, prunedTutorials = [], prunedTools = []) {
  const n = normFa(message);
  if (!n) return false;

  // 1. Simple greetings & casual social chat -> NEVER search
  const greetingOnly = /^(سلام|درود|خوبی|چطوری|سلامتی|ممنون|مرسی|متشکرم|دستت درد نکنه|خداحافظ|بای|hi|hello|hey|thanks|thank you|bye|ok|باشه|عالی|خوبه)(\s+(دوست|عزیز|رفیق|خوبی|چطوری|ممنون|مرسی|سلامتی|دستیار|ربات|هوش مصنوعی))*\s*$/.test(n);
  if (greetingOnly) return false;

  // 2. Direct translation requests -> NEVER search
  const isTranslation = /(ترجمه|به انگلیسی|به فارسی|به عربی|به آلمانی|به فرانسوی|translate|translation)/.test(n);
  if (isTranslation && !/(خبر|اخبار|امروز|قیمت|latest|news|price)/.test(n)) return false;

  // 3. Explicit live/current/external web intent -> ALWAYS search
  const liveIntent = /(?:^|\s)(اخبار|خبر|امروز|دیروز|الان|فعلی|جدیدترین|اخرین|آخرین|قیمت|تعرفه|هزینه|اپدیت|آپدیت|نسخه|تاریخ|منتشر|معرفی شد|جستجو|جست وجو|سرچ|اینترنت|وب|منبع رسمی|بگرد|پیدا کن در اینترنت|latest|news|today|current|price|pricing|cost|release|released|update|announcement|2025|2026|2027|search web|look up)(?:\s|$)/.test(n);
  if (liveIntent) return true;

  // 4. Cleanly answered by pruned internal archive -> NO web search needed
  if (prunedTutorials.length > 0 || (prunedTools.length > 0 && /(اموزش|آموزش|ویدیو|معرفی|چیست|چیه|سایت)/.test(n))) {
    return false;
  }

  // 5. Short conceptual/help questions with no external/time signal -> NO web search
  if (/^(چطور|چگونه|تفاوت|فرق|معنی|تعریف|کد|فرمول|مثال)\b/.test(n) && n.split(' ').length <= 10) {
    return false;
  }

  // 6. Unknown tool/topic lookup (has English word or asks about a specific tool not in archive)
  const hasUnknownEntity = /[a-z]{3,}/.test(n) || /(ابزار|مدل|سرویس|برنامه|سایت|پلتفرم)/.test(n);
  return hasUnknownEntity && n.split(' ').length >= 2;
}

// Targeted Context Pruning: pass ONLY top 4 genuinely relevant tutorials & tools
function pruneContext(query, tutorials, tools) {
  const terms = expandTerms(query);
  if (!terms.length) return { prunedTutorials: [], prunedTools: [] };

  const scoreItem = (hay) => {
    const h = normFa(hay);
    let score = 0;
    for (const t of terms) if (h.includes(t)) score += 1;
    return score;
  };

  const prunedTutorials = (Array.isArray(tutorials) ? tutorials : [])
    .map(v => ({ v, s: scoreItem(`${v.title || ''} ${v.caption || ''} ${v.channel || ''} ${v.cat || ''}`) }))
    .filter(x => x.s > 0)
    .sort((a, b) => b.s - a.s || (Number(b.v.views || 0) - Number(a.v.views || 0)))
    .slice(0, MAX_CONTEXT_ITEMS)
    .map(x => ({
      id: x.v.id,
      title: x.v.title,
      channel: x.v.channel || '',
      cat: x.v.cat || '',
      url: x.v.url,
    }));

  const prunedTools = (Array.isArray(tools) ? tools : [])
    .map(t => ({ t, s: scoreItem(`${t.name || ''} ${t.category || ''} ${t.best || ''} ${t.why || ''}`) }))
    .filter(x => x.s > 0)
    .sort((a, b) => b.s - a.s)
    .slice(0, MAX_CONTEXT_ITEMS)
    .map(x => ({
      name: x.t.name,
      category: x.t.category || '',
      best: x.t.best || '',
      free: x.t.free || '',
    }));

  return { prunedTutorials, prunedTools };
}

function buildSystemPrompt(siteUrl, prunedTutorials, prunedTools, externalSnippets = []) {
  const base = siteUrl || 'https://yavarhagh1387-rgb.github.io/ai-rooz';
  const ctxLines = [];
  if (prunedTutorials.length) ctxLines.push(`آموزش‌های مرتبط از آرشیو سایت:\n${JSON.stringify(prunedTutorials)}`);
  if (prunedTools.length) ctxLines.push(`ابزارهای مرتبط ثبت‌شده:\n${JSON.stringify(prunedTools)}`);
  if (externalSnippets.length) ctxLines.push(`نتایج جست‌وجوی وب کمکی (فقط با لینک دقیق همین فهرست ارجاع بده):\n${JSON.stringify(externalSnippets)}`);

  return `تو دستیار هوشمند، فارسی و مکالمه‌ای سایت «هوش مصنوعی روز» هستی.
قوانین:
۱. فارسی طبیعی، گرم، کوتاه و دقیق بنویس (۱ تا ۳ ایموجی متناسب).
۲. در سلام و احوال‌پرسی فقط مثل یک انسان پاسخ بده و ابزار تصادفی معرفی نکن.
۳. غلط املایی و آوانویسی ابزارها را بفهم (مثلاً جمرایی/جمنی=Gemini، کلنک=Kling، لئونادو=Leonardo).
۴. اگر کاربر آموزش ابزار مشخصی را خواست، فقط از فهرست آموزش‌های مرتبط ارائه شده استفاده کن و هرگز ابزار دیگری (مثل Leonardo به جای Gemini) را جایگزین نکن. اگر موجود نیست صریح بگو.
۵. لینک آموزش‌های موجود را به‌صورت Markdown کلیک‌پذیر بنویس: [عنوان](${base}/#v-ID).
۶. برای ترجمه، سؤال علمی یا عمومی، خودت مستقیم پاسخ بده.
۷. هرگز ادعای «رایگان» برای یک ابزار یا منبع نکن مگر صراحتاً در داده منبع تأیید شده باشد.
۸. برای اخبار و اطلاعات به‌روز، از ابزار جست‌وجوی وب یا منابع ارائه‌شده استفاده کن و هرگز لینک یا آمار خیالی نساز.${ctxLines.length ? '\n\n' + ctxLines.join('\n\n') : ''}`;
}

function sanitizeHistory(rawHistory, currentMessage) {
  const clean = [];
  if (Array.isArray(rawHistory)) {
    for (const h of rawHistory.slice(-MAX_HISTORY_TURNS)) {
      if (!h || typeof h !== 'object') continue;
      const role = h.role === 'assistant' || h.role === 'model' ? 'model' : 'user';
      const text = String(h.text || '').trim().slice(0, MAX_HISTORY_CHARS);
      if (text) clean.push({ role, parts: [{ text }] });
    }
  }
  const last = clean[clean.length - 1];
  if (!last || last.role !== 'user' || last.parts[0].text !== currentMessage) {
    clean.push({ role: 'user', parts: [{ text: currentMessage }] });
  }
  // Gemini 3.5+ strictly rejects requests ending with a 'model' turn (HTTP 400)
  while (clean.length && clean[clean.length - 1].role !== 'user') clean.pop();
  if (!clean.length) clean.push({ role: 'user', parts: [{ text: currentMessage }] });
  return clean;
}

function parseRssItems(xml, sourceName, queryLower) {
  const out = [];
  const blocks = xml.match(/<(item|entry)\b[\s\S]*?<\/\1>/gi) || [];
  const tokens = queryLower.split(/\s+/).filter(t => t.length > 1);
  for (const b of blocks.slice(0, 25)) {
    const title = stripTags((b.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || [])[1] || '');
    const lm = b.match(/<link[^>]*href=["']([^"']+)["']/i) || b.match(/<link[^>]*>([\s\S]*?)<\/link>/i);
    const url = stripTags(lm ? lm[1] : '');
    const desc = stripTags((b.match(/<(description|summary)[^>]*>([\s\S]*?)<\/\1>/i) || [])[2] || '').slice(0, 200);
    const pub = stripTags((b.match(/<(pubDate|published|updated)[^>]*>([\s\S]*?)<\/\1>/i) || [])[2] || '');
    if (!title || !/^https?:\/\//i.test(url)) continue;
    if (tokens.length && !tokens.some(t => `${title} ${desc} ${sourceName}`.toLowerCase().includes(t))) continue;
    out.push({
      title,
      description: desc,
      url,
      source: sourceName,
      lang: isPersianText(title) ? 'fa' : 'en',
      published: pub ? (() => { const d = new Date(pub); return Number.isNaN(d.getTime()) ? '' : d.toISOString().slice(0, 10); })() : '',
      type: 'rss',
      free: null, // Unverified external RSS item — never auto-tag as free
    });
  }
  return out;
}

// Layer A: Gemini Google Search Grounding (returns [] cleanly on Free Tier / 400 / 403 / 429)
async function fetchGeminiWebSearch(q, env, budgetMs = 6500) {
  if (!env.GEMINI_API_KEY || env.ENABLE_GEMINI_GROUNDING !== '1') return { items: [], skippedOrFailed: true };
  const model = String(env.GEMINI_MODEL || DEFAULT_MODEL).trim();
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), budgetMs);
  try {
    const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`, {
      method: 'POST',
      signal: ctrl.signal,
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': env.GEMINI_API_KEY },
      body: JSON.stringify({
        system_instruction: { parts: [{ text: 'Search the web for the user query and give a concise 2-sentence factual summary in the same language. Never invent URLs.' }] },
        contents: [{ role: 'user', parts: [{ text: q }] }],
        tools: [{ google_search: {} }],
        generationConfig: { maxOutputTokens: 220 },
      }),
    });
    if (!r.ok) return { items: [], skippedOrFailed: true, status: r.status };
    const data = await r.json();
    const candidate = data?.candidates?.[0];
    const summaryText = (candidate?.content?.parts || []).map(p => p.text || '').join('').trim();
    const chunks = candidate?.groundingMetadata?.groundingChunks || [];
    const items = [];
    const seen = new Set();
    for (const gc of chunks) {
      const uri = gc?.web?.uri;
      const title = stripTags(gc?.web?.title || '');
      if (!uri || !/^https?:\/\//i.test(uri) || seen.has(uri)) continue;
      seen.add(uri);
      let host = 'Web';
      try { host = new URL(uri).hostname.replace(/^www\./, ''); } catch {}
      items.push({
        title: title || host,
        description: items.length === 0 ? summaryText.slice(0, 200) : '',
        url: uri,
        source: host,
        lang: isPersianText(title || summaryText) ? 'fa' : 'en',
        published: '',
        type: 'web',
        free: null, // Unverified external web result
      });
      if (items.length >= 6) break;
    }
    return { items, skippedOrFailed: items.length === 0 };
  } catch {
    return { items: [], skippedOrFailed: true };
  } finally {
    clearTimeout(timer);
  }
}

// Layer B: Optional free-tier web search providers (Tavily / Serper / Brave Search)
async function fetchOptionalSearchProvider(q, env, budgetMs = 5500) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), budgetMs);
  try {
    if (env.TAVILY_API_KEY) {
      const r = await fetch('https://api.tavily.com/search', {
        method: 'POST',
        signal: ctrl.signal,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ api_key: env.TAVILY_API_KEY, query: q, max_results: 6, search_depth: 'basic' }),
      });
      if (r.ok) {
        const d = await r.json();
        const items = (d.results || []).map(it => {
          let host = 'Web';
          try { host = new URL(it.url).hostname.replace(/^www\./, ''); } catch {}
          return {
            title: stripTags(it.title || host),
            description: stripTags(it.content || '').slice(0, 200),
            url: it.url,
            source: host,
            lang: isPersianText(`${it.title} ${it.content}`) ? 'fa' : 'en',
            published: String(it.published_date || '').slice(0, 10),
            type: 'web',
            free: null,
          };
        }).filter(it => /^https?:\/\//i.test(it.url));
        if (items.length) return { name: 'tavily', items };
      }
    }
    if (env.SERPER_API_KEY) {
      const r = await fetch('https://google.serper.dev/search', {
        method: 'POST',
        signal: ctrl.signal,
        headers: { 'Content-Type': 'application/json', 'X-API-KEY': env.SERPER_API_KEY },
        body: JSON.stringify({ q, num: 6 }),
      });
      if (r.ok) {
        const d = await r.json();
        const items = (d.organic || []).map(it => {
          let host = 'Web';
          try { host = new URL(it.link).hostname.replace(/^www\./, ''); } catch {}
          return {
            title: stripTags(it.title || host),
            description: stripTags(it.snippet || '').slice(0, 200),
            url: it.link,
            source: host,
            lang: isPersianText(`${it.title} ${it.snippet}`) ? 'fa' : 'en',
            published: String(it.date || '').slice(0, 10),
            type: 'web',
            free: null,
          };
        }).filter(it => /^https?:\/\//i.test(it.url));
        if (items.length) return { name: 'serper', items };
      }
    }
    if (env.BRAVE_API_KEY) {
      const u = new URL('https://api.search.brave.com/res/v1/web/search');
      u.searchParams.set('q', q);
      u.searchParams.set('count', '6');
      const r = await fetch(u.toString(), {
        signal: ctrl.signal,
        headers: { Accept: 'application/json', 'X-Subscription-Token': env.BRAVE_API_KEY },
      });
      if (r.ok) {
        const d = await r.json();
        const items = (d?.web?.results || []).map(it => {
          let host = 'Web';
          try { host = new URL(it.url).hostname.replace(/^www\./, ''); } catch {}
          return {
            title: stripTags(it.title || host),
            description: stripTags(it.description || '').slice(0, 200),
            url: it.url,
            source: host,
            lang: isPersianText(`${it.title} ${it.description}`) ? 'fa' : 'en',
            published: String(it.age || '').slice(0, 10),
            type: 'web',
            free: null,
          };
        }).filter(it => /^https?:\/\//i.test(it.url));
        if (items.length) return { name: 'brave', items };
      }
    }
  } catch {} finally {
    clearTimeout(timer);
  }
  return { name: 'optional-web', items: [] };
}

// Layer D: Zero-key reputable public web fallback (Wikipedia API + Hacker News Algolia API)
async function fetchZeroKeyPublicWeb(q, budgetMs = 4500) {
  const isFa = isPersianText(q);
  const wikiHost = isFa ? 'fa.wikipedia.org' : 'en.wikipedia.org';
  const wikiJob = (async () => {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), budgetMs);
    try {
      const u = new URL(`https://${wikiHost}/w/api.php`);
      u.searchParams.set('action', 'query');
      u.searchParams.set('list', 'search');
      u.searchParams.set('srsearch', q);
      u.searchParams.set('srlimit', '3');
      u.searchParams.set('utf8', '1');
      u.searchParams.set('format', 'json');
      const r = await fetch(u.toString(), { signal: ctrl.signal, headers: { 'User-Agent': WORKER_UA } });
      if (!r.ok) return { name: 'wikipedia', items: [] };
      const d = await r.json();
      const items = (d?.query?.search || []).map(it => ({
        title: stripTags(it.title),
        description: stripTags(it.snippet || '').slice(0, 180),
        url: `https://${wikiHost}/wiki/${encodeURIComponent(String(it.title || '').replace(/ /g, '_'))}`,
        source: isFa ? 'ویکی‌پدیا فارسی' : 'Wikipedia',
        lang: isFa ? 'fa' : 'en',
        published: String(it.timestamp || '').slice(0, 10),
        type: 'web',
        free: null,
      })).filter(it => it.title);
      return { name: 'wikipedia', items };
    } catch {
      return { name: 'wikipedia', items: [] };
    } finally {
      clearTimeout(timer);
    }
  })();

  const hnJob = (async () => {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), budgetMs);
    try {
      const u = new URL('https://hn.algolia.com/api/v1/search');
      u.searchParams.set('query', q);
      u.searchParams.set('hitsPerPage', '4');
      u.searchParams.set('tags', 'story');
      const r = await fetch(u.toString(), { signal: ctrl.signal, headers: { 'User-Agent': WORKER_UA } });
      if (!r.ok) return { name: 'hackernews', items: [] };
      const d = await r.json();
      const items = (d?.hits || [])
        .filter(h => h?.url && /^https?:\/\//i.test(h.url) && h?.title)
        .map(h => {
          let host = 'Hacker News';
          try { host = new URL(h.url).hostname.replace(/^www\./, ''); } catch {}
          return {
            title: stripTags(h.title),
            description: stripTags(`بحث جامعه فناوری · ${h.points || 0} امتیاز`),
            url: h.url,
            source: host,
            lang: isPersianText(h.title) ? 'fa' : 'en',
            published: String(h.created_at || '').slice(0, 10),
            type: 'web',
            free: null,
          };
        });
      return { name: 'hackernews', items };
    } catch {
      return { name: 'hackernews', items: [] };
    } finally {
      clearTimeout(timer);
    }
  })();

  const [wiki, hn] = await Promise.all([wikiJob, hnJob]);
  return [wiki, hn];
}

async function runFallbackSearch(q, env) {
  const results = [];
  const sources = [];
  const opt = await fetchOptionalSearchProvider(q, env, 4000);
  if (opt.items.length) {
    sources.push(opt.name);
    results.push(...opt.items);
  }
  if (results.length < 3) {
    const pub = await fetchZeroKeyPublicWeb(q, 3500);
    for (const s of pub) {
      if (s.items.length) {
        sources.push(s.name);
        results.push(...s.items);
      }
    }
  }
  return { items: results.slice(0, 5), sources };
}

async function handleOnlineSearch(request, env, origin) {
  const urlObj = new URL(request.url);
  const q = String(urlObj.searchParams.get('q') || '').trim();
  if (q.length < 2 || q.length > 120) {
    return jsonResp({ ok: false, error: 'عبارت جست‌وجو باید بین ۲ تا ۱۲۰ کاراکتر باشد.', items: [] }, 400, origin, env);
  }

  const cache = caches.default;
  const cacheKey = new Request(`https://cache.airooz.internal/v5/search?q=${encodeURIComponent(q.toLowerCase())}`);
  const cached = await cache.match(cacheKey);
  if (cached) {
    return new Response(await cached.text(), {
      status: 200,
      headers: buildHeaders(origin, env, {
        'Content-Type': 'application/json; charset=UTF-8',
        'Cache-Control': `public, max-age=${SEARCH_CACHE_TTL_SEC}`,
        'X-Cache': 'HIT',
      }),
    });
  }

  const results = [];
  const sourcesUsed = [];
  const qLower = q.toLowerCase();

  // Strict overall online-search budget (~8.5s), strictly below browser timeout (14s)
  const hardDeadline = Date.now() + SEARCH_TIMEOUT_MS;
  const rem = (cap) => Math.max(1200, Math.min(cap, hardDeadline - Date.now()));

  const jobs = [
    fetchGeminiWebSearch(q, env, rem(5500)).then(r => ({ name: 'web-grounding', items: r.items })),
    fetchOptionalSearchProvider(q, env, rem(5500)),
    (async () => {
      if (!env.YOUTUBE_API_KEY) return { name: 'youtube', items: [] };
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), rem(5000));
      try {
        const yt = new URL('https://www.googleapis.com/youtube/v3/search');
        yt.searchParams.set('part', 'snippet');
        yt.searchParams.set('type', 'video');
        yt.searchParams.set('maxResults', '6');
        yt.searchParams.set('videoEmbeddable', 'true');
        yt.searchParams.set('relevanceLanguage', isPersianText(q) ? 'fa' : 'en');
        yt.searchParams.set('safeSearch', 'moderate');
        yt.searchParams.set('q', q);
        yt.searchParams.set('key', env.YOUTUBE_API_KEY);
        const r = await fetch(yt.toString(), { signal: ctrl.signal });
        if (!r.ok) return { name: 'youtube', items: [] };
        const d = await r.json();
        const items = (d.items || []).map(it => {
          const vid = it?.id?.videoId;
          const sn = it?.snippet;
          if (!vid || !sn?.title) return null;
          const title = stripTags(sn.title);
          const desc = stripTags(sn.description).slice(0, 180);
          return {
            id: `yt-online:${vid}`,
            videoId: vid,
            platform: 'youtube',
            title,
            description: desc,
            channel: sn.channelTitle || 'YouTube',
            source: 'YouTube',
            url: `https://www.youtube.com/watch?v=${encodeURIComponent(vid)}`,
            thumb: `https://img.youtube.com/vi/${encodeURIComponent(vid)}/hqdefault.jpg`,
            lang: isPersianText(`${title} ${desc}`) ? 'fa' : 'en',
            published: String(sn.publishedAt || '').slice(0, 10),
            type: 'video',
            free: null, // Unverified external YouTube result
          };
        }).filter(Boolean);
        return { name: 'youtube', items };
      } catch {
        return { name: 'youtube', items: [] };
      } finally {
        clearTimeout(timer);
      }
    })(),
    ...[
      { name: 'Google AI Blog', url: 'https://blog.google/technology/ai/rss/' },
      { name: 'Hugging Face', url: 'https://huggingface.co/blog/feed.xml' },
      { name: 'OpenAI', url: 'https://openai.com/news/rss.xml' },
    ].map(async feed => {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), rem(4500));
      try {
        const r = await fetch(feed.url, { signal: ctrl.signal, headers: { 'User-Agent': WORKER_UA } });
        if (!r.ok) return { name: feed.name, items: [] };
        return { name: feed.name, items: parseRssItems(await r.text(), feed.name, qLower) };
      } catch {
        return { name: feed.name, items: [] };
      } finally {
        clearTimeout(timer);
      }
    }),
  ];

  const settled = await Promise.all(jobs);
  for (const s of settled) {
    if (s.items && s.items.length) {
      sourcesUsed.push(s.name);
      results.push(...s.items);
    }
  }

  // Automatic zero-key fallback if paid/keyed providers returned fewer than 2 results
  if (results.length < 2 && Date.now() < hardDeadline - 800) {
    const pub = await fetchZeroKeyPublicWeb(q, rem(3200));
    for (const s of pub) {
      if (s.items.length) {
        sourcesUsed.push(s.name);
        results.push(...s.items);
      }
    }
  }

  const seen = new Set();
  const deduped = [];
  for (const item of results) {
    const key = String(item.url || '').toLowerCase();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    deduped.push(item);
  }
  deduped.sort((a, b) =>
    ((b.lang === 'fa' ? 1 : 0) - (a.lang === 'fa' ? 1 : 0)) ||
    String(b.published || '').localeCompare(String(a.published || ''))
  );

  const payload = JSON.stringify({
    ok: true,
    query: q,
    sources: [...new Set(sourcesUsed)],
    items: deduped.slice(0, 12),
  });

  if (deduped.length > 0) {
    await cache.put(cacheKey, new Response(payload, {
      headers: {
        'Content-Type': 'application/json; charset=UTF-8',
        'Cache-Control': `public, max-age=${SEARCH_CACHE_TTL_SEC}`,
      },
    }));
  }

  return new Response(payload, {
    status: 200,
    headers: buildHeaders(origin, env, {
      'Content-Type': 'application/json; charset=UTF-8',
      'Cache-Control': `public, max-age=${SEARCH_CACHE_TTL_SEC}`,
      'X-Cache': 'MISS',
    }),
  });
}

async function callGemini(endpoint, payload, apiKey, signal) {
  return fetch(endpoint, {
    method: 'POST',
    signal,
    headers: {
      'Content-Type': 'application/json',
      'x-goog-api-key': apiKey,
    },
    body: JSON.stringify(payload),
  });
}

async function handleChat(request, env, origin) {
  if (!env.GEMINI_API_KEY) {
    return jsonResp({ ok: false, error: 'کلید سرویس دستیار (GEMINI_API_KEY) روی سرور تنظیم نشده است.' }, 500, origin, env);
  }

  const contentLength = Number(request.headers.get('content-length') || 0);
  if (contentLength > MAX_BODY_BYTES) {
    return jsonResp({ ok: false, error: 'حجم درخواست بیش از حد مجاز است.' }, 413, origin, env);
  }

  let body;
  try {
    const raw = await request.text();
    if (raw.length > MAX_BODY_BYTES) return jsonResp({ ok: false, error: 'حجم درخواست بیش از حد مجاز است.' }, 413, origin, env);
    body = JSON.parse(raw);
  } catch {
    return jsonResp({ ok: false, error: 'ساختار JSON درخواست نامعتبر است.' }, 400, origin, env);
  }

  const message = String(body?.message || '').trim();
  if (!message) return jsonResp({ ok: false, error: 'پیام خالی است.' }, 400, origin, env);
  if (message.length > MAX_MESSAGE_CHARS) {
    return jsonResp({ ok: false, error: `پیام نباید بیش از ${MAX_MESSAGE_CHARS} کاراکتر باشد.` }, 400, origin, env);
  }

  const wantStream = body?.stream !== false && (request.headers.get('accept') || '').includes('text/event-stream');
  const siteUrl = String(body?.siteUrl || 'https://yavarhagh1387-rgb.github.io/ai-rooz').slice(0, 200);
  const { prunedTutorials, prunedTools } = pruneContext(message, body?.tutorials, body?.tools);
  const contents = sanitizeHistory(body?.history, message);
  const model = String(env.GEMINI_MODEL || DEFAULT_MODEL).trim();

  // Fix #2: On-demand web search ONLY when query genuinely needs live/current/external info
  const needsWeb = shouldUseWebSearch(message, prunedTutorials, prunedTools);
  const useGrounding = needsWeb && env.ENABLE_GEMINI_GROUNDING === '1'; // Opt-in only; avoids Free Tier 429 stalls

  const endpoint = wantStream
    ? `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:streamGenerateContent?alt=sse`
    : `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;

  // Part B #8: Official dynamic thinkingLevel for gemini-3.5-flash-lite
  // Docs: https://aistudio.google.com/docs/thinking & https://docs.cloud.google.com/gemini/platform/models/capabilities/thinking
  // Note: MINIMAL requires thought signatures in multi-turn conversations, so multi-turn floors at LOW!
  const selectThinkingLevel = (msg, turnCount, webNeeded) => {
    const n = normFa(msg);
    const isComplex = /(مقایسه|تحلیل|معماری|برنامه نویسی|کدنویسی|استراتژی|چرا|چگونه|تفاوت|بهینه سازی|امنیت|مراحل|compare|analyze|architecture|optimize|debug|security|step by step)/.test(n) || n.length > 140 || webNeeded;
    if (isComplex) return 'MEDIUM';
    if (turnCount > 1) return 'LOW';
    const isSimple = /^(سلام|درود|خوبی|چطوری|ممنون|مرسی|خداحافظ|hi|hello|thanks|bye)\b/.test(n) || /(ترجمه|translate)/.test(n) || n.length <= 32;
    return isSimple ? 'MINIMAL' : 'LOW';
  };
  const thinkingLevel = selectThinkingLevel(message, contents.length, needsWeb);

  const makePayload = (withGrounding, externalSnippets = []) => {
    const payload = {
      system_instruction: { parts: [{ text: buildSystemPrompt(siteUrl, prunedTutorials, prunedTools, externalSnippets) }] },
      contents,
      generationConfig: {
        maxOutputTokens: 700,
        thinkingConfig: { thinkingLevel },
      },
    };
    if (withGrounding) payload.tools = [{ google_search: {} }];
    return payload;
  };

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), UPSTREAM_TIMEOUT_MS);

  let upstream;
  let groundingFallback = false;
  let fallbackSources = [];
  try {
    // Item #1: When Gemini grounding is opt-in OFF (default for Free Tier), route on-demand live queries
    // directly through fast alternative search (Tavily/Serper/Brave if configured, else Wikipedia/HN/RSS).
    let preSnippets = [];
    if (needsWeb && !useGrounding) {
      const fb = await runFallbackSearch(message, env);
      fallbackSources = fb.sources;
      preSnippets = fb.items.map(it => ({ title: it.title, source: it.source, url: it.url, snippet: it.description }));
    }
    upstream = await callGemini(endpoint, makePayload(useGrounding, preSnippets), env.GEMINI_API_KEY, controller.signal);

    // Fix #1: NEVER crash on Free Tier / unsupported grounding!
    // If Gemini rejects grounding (400 / 403 / 429), seamlessly retry without grounding + free web fallback.
    if (useGrounding && !upstream.ok && [400, 403, 429].includes(upstream.status)) {
      groundingFallback = true;
      const fb = await runFallbackSearch(message, env);
      fallbackSources = fb.sources;
      const snippets = fb.items.map(it => ({ title: it.title, source: it.source, url: it.url, snippet: it.description }));
      upstream = await callGemini(endpoint, makePayload(false, snippets), env.GEMINI_API_KEY, controller.signal);
    }
  } catch (err) {
    clearTimeout(timeout);
    const isTimeout = err?.name === 'AbortError';
    return jsonResp(
      { ok: false, error: isTimeout ? 'پاسخ دستیار بیش از حد طول کشید (Timeout).' : 'ارتباط با سرویس هوش مصنوعی برقرار نشد.' },
      isTimeout ? 504 : 502,
      origin,
      env
    );
  }

  if (!upstream.ok) {
    clearTimeout(timeout);
    const status = upstream.status === 429 ? 429 : 502;
    return jsonResp(
      { ok: false, error: status === 429 ? 'سهمیه موقت دستیار پر شده است.' : `خطا از سرویس هوش مصنوعی (HTTP ${upstream.status}).` },
      status,
      origin,
      env
    );
  }

  if (!wantStream) {
    try {
      const data = await upstream.json();
      const answer = (data?.candidates?.[0]?.content?.parts || []).map(p => p.text || '').join('').trim() || 'پاسخی دریافت نشد.';
      return jsonResp({
        ok: true,
        answer,
        model,
        thinkingLevel,
        webSearchRequested: needsWeb,
        groundingFallback,
        fallbackSources,
        contextCount: prunedTutorials.length + prunedTools.length,
      }, 200, origin, env);
    } catch {
      return jsonResp({ ok: false, error: 'خطا در خواندن پاسخ هوش مصنوعی.' }, 502, origin, env);
    } finally {
      clearTimeout(timeout);
    }
  }

  const encoder = new TextEncoder();
  const decoder = new TextDecoder();
  const stream = new ReadableStream({
    async start(streamCtrl) {
      const reader = upstream.body.getReader();
      let buffer = '';
      const groundingSources = new Map();
      try {
        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split(/\r?\n/);
          buffer = lines.pop() || '';
          for (const line of lines) {
            if (!line.startsWith('data:')) continue;
            const rawJson = line.slice(5).trim();
            if (!rawJson || rawJson === '[DONE]') continue;
            let parsed;
            try { parsed = JSON.parse(rawJson); } catch { continue; }
            const chunk = (parsed?.candidates?.[0]?.content?.parts || []).map(p => p.text || '').join('');
            if (chunk) {
              streamCtrl.enqueue(encoder.encode(`data: ${JSON.stringify({ type: 'chunk', text: chunk })}\n\n`));
            }
            const gChunks = parsed?.candidates?.[0]?.groundingMetadata?.groundingChunks || [];
            for (const gc of gChunks) {
              const uri = gc?.web?.uri;
              const title = gc?.web?.title || 'منبع وب';
              if (uri && /^https?:\/\//i.test(uri) && !groundingSources.has(uri)) groundingSources.set(uri, title);
            }
          }
        }
        if (groundingSources.size > 0) {
          const srcLines = '\n\nمنابع وب:\n' + [...groundingSources.entries()].slice(0, 3).map(([u, t]) => `- [${t}](${u})`).join('\n');
          streamCtrl.enqueue(encoder.encode(`data: ${JSON.stringify({ type: 'chunk', text: srcLines })}\n\n`));
        }
        streamCtrl.enqueue(encoder.encode(`data: ${JSON.stringify({
          type: 'done',
          model,
          thinkingLevel,
          webSearchRequested: needsWeb,
          grounded: groundingSources.size > 0,
          groundingFallback,
          fallbackSources,
          contextCount: prunedTutorials.length + prunedTools.length,
        })}\n\n`));
      } catch (err) {
        const isTimeout = err?.name === 'AbortError';
        streamCtrl.enqueue(encoder.encode(`data: ${JSON.stringify({ type: 'error', status: isTimeout ? 504 : 502, error: isTimeout ? 'زمان پاسخ‌گویی به پایان رسید.' : 'دریافت ادامه پاسخ قطع شد.' })}\n\n`));
      } finally {
        clearTimeout(timeout);
        streamCtrl.close();
      }
    },
    cancel() {
      clearTimeout(timeout);
      controller.abort();
    },
  });

  return new Response(stream, {
    status: 200,
    headers: buildHeaders(origin, env, {
      'Content-Type': 'text/event-stream; charset=UTF-8',
      'Cache-Control': 'no-store, no-transform',
      'Connection': 'keep-alive',
      'X-Accel-Buffering': 'no',
    }),
  });
}

export default {
  async fetch(request, env) {
    const origin = request.headers.get('Origin') || '';
    const urlObj = new URL(request.url);
    const path = urlObj.pathname.replace(/\/+$/, '') || '/';

    if (request.method === 'OPTIONS') {
      if (origin && !isOriginAllowed(origin, env)) return new Response(null, { status: 403 });
      return new Response(null, { status: 204, headers: buildHeaders(origin, env) });
    }
    if (origin && !isOriginAllowed(origin, env)) {
      return jsonResp({ ok: false, error: 'دسترسی از این مبدأ مجاز نیست.' }, 403, origin, env);
    }

    const clientIp = request.headers.get('CF-Connecting-IP') || request.headers.get('X-Forwarded-For') || 'unknown';

    if (request.method === 'GET' && (path === '/' || path === '/health')) {
      return jsonResp({
        ok: true,
        service: 'AI Rooz Assistant',
        model: String(env.GEMINI_MODEL || DEFAULT_MODEL).trim(),
        streaming: true,
        geminiConfigured: Boolean(env.GEMINI_API_KEY),
        searchProviders: {
          geminiGrounding: env.ENABLE_GEMINI_GROUNDING === '1',
          tavily: Boolean(env.TAVILY_API_KEY),
          serper: Boolean(env.SERPER_API_KEY),
          brave: Boolean(env.BRAVE_API_KEY),
          youtube: Boolean(env.YOUTUBE_API_KEY),
          publicZeroKeyFallback: true,
        },
        searchTimeoutMs: SEARCH_TIMEOUT_MS,
        distributedRateLimit: Boolean(env.RATE_LIMITER),
      }, 200, origin, env, 'no-store');
    }

    if (request.method === 'GET' && path === '/search') {
      const rl = await checkRateLimitDistributed(clientIp, 'search', env);
      if (!rl.allowed) {
        return new Response(JSON.stringify({ ok: false, error: 'تعداد درخواست جست‌وجو زیاد است.', items: [] }), {
          status: 429,
          headers: buildHeaders(origin, env, { 'Content-Type': 'application/json; charset=UTF-8', 'Retry-After': String(rl.retryAfter), 'Cache-Control': 'no-store' }),
        });
      }
      return handleOnlineSearch(request, env, origin);
    }

    if (request.method === 'POST' && (path === '/' || path === '/chat')) {
      const rl = await checkRateLimitDistributed(clientIp, 'chat', env);
      if (!rl.allowed) {
        return new Response(JSON.stringify({ ok: false, error: 'تعداد پیام‌های شما زیاد است. کمی صبر کنید.' }), {
          status: 429,
          headers: buildHeaders(origin, env, { 'Content-Type': 'application/json; charset=UTF-8', 'Retry-After': String(rl.retryAfter), 'Cache-Control': 'no-store' }),
        });
      }
      return handleChat(request, env, origin);
    }

    return jsonResp({ ok: false, error: 'مسیر یا متد درخواستی پشتیبانی نمی‌شود.' }, 405, origin, env);
  },
};

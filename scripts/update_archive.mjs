#!/usr/bin/env node
/**
 * AI Rooz Expanding Daily Archive Updater — FINAL-v3 (Node.js 20, zero external dependencies)
 *
 * Part A — Expanding Video Archive:
 *  - Archive GROWS daily across runs (NO hard cap that discards older verified tutorials!).
 *  - Initial per-run collection target >= 20 Persian video-creation tutorials.
 *  - Multi-stage diverse queries covering Kling, Hailuo, Runway, Pika, Luma, Veo, Wan + image tools & news.
 *  - Explicit 3-tier pricing status (NO guessing):
 *      'unlimited_free' -> رایگان بدون محدودیت
 *      'limited_free'   -> رایگان با سهمیه محدود
 *      'paid'           -> پولی
 *      null             -> نامشخص / تأییدنشده (omitted in UI)
 *
 * Part B — Mandatory v2 Review Fixes:
 *  - Fix #2: Telegram reply_markup.inline_keyboard button ("▶️ مشاهده ویدیو در سایت") linking to ${SITE_URL}#v-${video.id}.
 *  - Fix #4: Strict Persian language filter — accepts genuinely Persian audio/title/desc, or English ONLY if
 *            Persian subtitles/captions ('fa') are explicitly confirmed via YouTube captions API.
 *  - Fix #5: Strict embeddable filter — rejects ANY video unless YouTube API explicitly confirms status.embeddable === true.
 *  - Fix #6: mergeVideos() NEVER preserves or carries forward legacy unverified `free: true` values.
 *  - Retains persistent retry queue (pending_telegram.json) and strict 7-day timestamp check for video news.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');
const DATA_PATH = path.join(ROOT_DIR, 'data.json');
const PENDING_TG_PATH = path.join(ROOT_DIR, 'pending_telegram.json');
const USER_AGENT = 'AIRoozArchiveBot/5.0 (+https://yavarhagh1387-rgb.github.io/ai-rooz/)';

// Per-run collection targets (growing archive: existing verified videos are KEPT, not truncated!)
export const PER_RUN_TARGETS = { video: 28, image: 20, news: 15, general: 16 };
const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;

// 3-tier verified pricing labels (used ONLY when verified from explicit allowlist/source)
export const PRICING_TIER_LABELS = {
  unlimited_free: 'رایگان نامحدود',
  limited_free: 'رایگان با اعتبار محدود',
  paid: 'پولی',
};

// Multi-stage diverse queries explicitly covering Kling, Hailuo, Runway, Pika, Luma, Veo, Wan
export const YOUTUBE_QUERIES = {
  video: [
    ['آموزش ساخت ویدیو با هوش مصنوعی فارسی', 'fa'],
    ['آموزش Kling AI فارسی ساخت ویدیو', 'fa'],
    ['آموزش Hailuo AI فارسی Minimax', 'fa'],
    ['آموزش Runway AI فارسی ساخت ویدیو', 'fa'],
    ['آموزش Pika Labs هوش مصنوعی فارسی', 'fa'],
    ['آموزش Luma Dream Machine فارسی', 'fa'],
    ['آموزش Google Veo فارسی ساخت ویدیو', 'fa'],
    ['آموزش Wan AI ویدیو هوش مصنوعی فارسی', 'fa'],
    ['Kling Hailuo Runway Pika Luma Veo Wan tutorial', 'en'], // allowed ONLY if Persian captions confirmed
  ],
  image: [
    ['آموزش ساخت عکس با هوش مصنوعی فارسی', 'fa'],
    ['آموزش Leonardo AI فارسی', 'fa'],
    ['آموزش Ideogram فارسی ساخت تصویر', 'fa'],
    ['آموزش Flux ساخت عکس هوش مصنوعی فارسی', 'fa'],
  ],
  news: [
    ['اخبار هوش مصنوعی جدید فارسی', 'fa'],
    ['آخرین اخبار هوش مصنوعی', 'fa'],
    ['معرفی مدل جدید هوش مصنوعی گوگل OpenAI', 'fa'],
  ],
  general: [
    ['آموزش فارسی هوش مصنوعی گوگل جمنای Gemini', 'fa'],
    ['آموزش ChatGPT فارسی', 'fa'],
    ['آموزش Claude هوش مصنوعی فارسی', 'fa'],
  ],
};

const RSS_FEEDS = [
  ['Google AI Blog', 'https://blog.google/technology/ai/rss/', 'مدل‌ها'],
  ['OpenAI', 'https://openai.com/news/rss.xml', 'صنعت'],
  ['Hugging Face', 'https://huggingface.co/blog/feed.xml', 'مدل‌ها'],
];

const BLOCK_TERMS = [
  'crypto', 'betting', 'casino', 'forex', 'trading bot', 'minecraft', 'fortnite', 'gta',
  'شرط بندی', 'قمار', 'ارز دیجیتال', 'پرایس اکشن', 'سیگنال ترید', 'آهنگ', 'موزیک ویدیو',
];
const AI_TERMS = [
  'ai', 'artificial intelligence', 'gemini', 'chatgpt', 'openai', 'claude', 'kling',
  'leonardo', 'ideogram', 'runway', 'hailuo', 'minimax', 'pika', 'luma', 'veo', 'wan',
  'flux', 'midjourney', 'sora', 'deepseek', 'هوش مصنوعی', 'جمنای', 'جمنایی', 'چت جی پی تی',
  'کلینگ', 'هایلو', 'رانوی', 'پیکا', 'لوما', 'لئوناردو', 'ایدئوگرام',
];

const isPersian = s => /[\u0600-\u06FF]/.test(String(s || ''));
const cleanText = s => String(s || '')
  .replace(/<[^>]+>/g, ' ')
  .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
  .replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/\s+/g, ' ').trim();

export function isRelevantAI(title, desc) {
  const hay = `${title} ${desc}`.toLowerCase();
  if (BLOCK_TERMS.some(b => hay.includes(b))) return false;
  return AI_TERMS.some(t => hay.includes(t));
}

export function isWithinLast7Days(isoDateOrTimestamp, nowMs = Date.now()) {
  const ts = Date.parse(String(isoDateOrTimestamp || ''));
  if (Number.isNaN(ts)) return false;
  return ts >= nowMs - SEVEN_DAYS_MS && ts <= nowMs + 24 * 60 * 60 * 1000;
}

export function isVideoEmbeddable(videoMeta) {
  // Fix #5: strictly reject unless YouTube API explicitly confirms status.embeddable === true
  return Boolean(videoMeta && videoMeta.status && videoMeta.status.embeddable === true);
}

// Item #5: Hardened Persian language filter.
// Explicitly rejects an English video with a Persian title unless Persian captions are confirmed!
export function persianRatio(s) {
  const letters = String(s || '').match(/[A-Za-z\u0600-\u06FF]/g) || [];
  if (!letters.length) return 0;
  const fa = letters.filter(ch => /[\u0600-\u06FF]/.test(ch)).length;
  return fa / letters.length;
}
export function passesPersianPolicy({ title, desc = '', defaultAudioLanguage = '', defaultLanguage = '', hasPersianCaptions = false }) {
  const audioLang = String(defaultAudioLanguage || '').toLowerCase();
  const defLang = String(defaultLanguage || '').toLowerCase();
  const declaredLang = audioLang || defLang;

  // 1. Explicitly confirmed Persian audio -> ACCEPT
  if (audioLang.startsWith('fa')) return { ok: true, lang: 'fa', reason: 'audio_fa' };

  // 2. Explicitly non-Persian audio/language (e.g., English video with Persian title!) -> REJECT unless Persian captions confirmed
  if (declaredLang && !declaredLang.startsWith('fa') && !declaredLang.startsWith('und') && !declaredLang.startsWith('zxx')) {
    if (hasPersianCaptions === true) return { ok: true, lang: 'en', reason: 'captions_fa' };
    return { ok: false, lang: declaredLang.slice(0, 2) || 'en', reason: 'non_fa_audio_rejected' };
  }

  // 3. Unknown audio metadata: require STRONG Persian signal in BOTH title AND description
  //    (prevents English videos wearing a translated Persian title from slipping through)
  const titleFa = persianRatio(title);
  const descLen = String(desc || '').trim().length;
  const descFa = persianRatio(desc);
  if (titleFa >= 0.35 && descLen >= 25 && descFa >= 0.45) {
    return { ok: true, lang: 'fa', reason: 'strong_title_and_desc_fa' };
  }

  // 4. Fallback: explicitly confirmed Persian captions
  if (hasPersianCaptions === true) {
    return { ok: true, lang: 'en', reason: 'captions_fa' };
  }
  return { ok: false, lang: 'en', reason: 'insufficient_persian_signal' };
}

function parseIsoDate(raw) {
  const m = String(raw || '').match(/\d{4}-\d{2}-\d{2}/);
  if (m) return m[0];
  const d = new Date(raw || '');
  return Number.isNaN(d.getTime()) ? new Date().toISOString().slice(0, 10) : d.toISOString().slice(0, 10);
}

async function loadPendingTelegram() {
  try {
    const raw = await fs.readFile(PENDING_TG_PATH, 'utf8');
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

async function savePendingTelegram(list) {
  await fs.writeFile(PENDING_TG_PATH, JSON.stringify(list, null, 2) + '\n', 'utf8');
}

export function buildTelegramPayload(item, chatId, siteUrl) {
  const base = String(siteUrl || 'https://yavarhagh1387-rgb.github.io/ai-rooz').replace(/\/+$/, '');
  const idPart = item.id || `youtube:${item.videoId}`;
  const siteLink = `${base}/#v-${idPart}`;
  const ytLink = item.videoId ? `https://www.youtube.com/watch?v=${encodeURIComponent(item.videoId)}` : (item.url || siteLink);
  const shortDesc = cleanText(item.caption || '').slice(0, 180);
  const pricingLabel = item.pricingTier ? PRICING_TIER_LABELS[item.pricingTier] : '';
  const lines = [
    `🎬 ${item.title}`,
    shortDesc ? `\n${shortDesc}` : '',
    pricingLabel ? `\nمدل هزینه: ${pricingLabel}` : '',
    `منبع: ${item.channel || item.source || 'YouTube'}`,
    `▶️ ویدیو: ${ytLink}`,
  ].filter(Boolean);
  const caption = lines.join('\n').slice(0, 1020);
  // Fix #2: real Telegram inline_keyboard button pointing directly to ${SITE_URL}#v-${video.id}
  const reply_markup = {
    inline_keyboard: [[{ text: '▶️ مشاهده ویدیو در سایت', url: siteLink }]],
  };
  return { chat_id: chatId, caption, reply_markup, siteLink };
}

export async function sendTelegramBatch(itemsToSend, token, chatId, siteUrl, { dryRun = false, fetchFn = fetch } = {}) {
  const sent = [];
  const failed = [];
  const seen = new Set();

  for (const item of itemsToSend) {
    const key = String(item.videoId || item.id || '').trim();
    if (!key || seen.has(key)) continue;
    seen.add(key);

    const { caption, reply_markup, siteLink } = buildTelegramPayload(item, chatId, siteUrl);
    const thumb = item.thumb || (item.videoId ? `https://img.youtube.com/vi/${encodeURIComponent(item.videoId)}/hqdefault.jpg` : '');

    if (dryRun) {
      console.log(`[TELEGRAM:DRY-RUN] ${thumb ? 'sendPhoto' : 'sendMessage'} ${key} | button="${reply_markup.inline_keyboard[0][0].text}" -> ${siteLink}`);
      sent.push({ key, method: thumb ? 'sendPhoto' : 'sendMessage', dryRun: true, buttonUrl: siteLink });
      continue;
    }

    let ok = false;
    if (thumb) {
      try {
        const r = await fetchFn(`https://api.telegram.org/bot${token}/sendPhoto`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'User-Agent': USER_AGENT },
          body: JSON.stringify({ chat_id: chatId, photo: thumb, caption, reply_markup }),
          signal: AbortSignal.timeout(10_000),
        });
        if (r.ok) {
          ok = true;
          sent.push({ key, method: 'sendPhoto', buttonUrl: siteLink });
        } else {
          console.warn(`[WARN] sendPhoto HTTP ${r.status} for ${key}; falling back to sendMessage`);
        }
      } catch (e) {
        console.warn(`[WARN] sendPhoto failed for ${key} (${e.message}); falling back to sendMessage`);
      }
    }

    if (!ok) {
      try {
        const r = await fetchFn(`https://api.telegram.org/bot${token}/sendMessage`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'User-Agent': USER_AGENT },
          body: JSON.stringify({ chat_id: chatId, text: caption, reply_markup, disable_web_page_preview: false }),
          signal: AbortSignal.timeout(10_000),
        });
        if (r.ok) {
          ok = true;
          sent.push({ key, method: 'sendMessage', buttonUrl: siteLink });
        } else {
          console.warn(`[WARN] sendMessage HTTP ${r.status} for ${key}`);
        }
      } catch (e) {
        console.warn(`[WARN] sendMessage failed for ${key}: ${e.message}`);
      }
    }

    if (ok) {
      item.posted = true;
    } else {
      item.posted = false;
      failed.push({
        id: item.id,
        videoId: item.videoId,
        title: item.title,
        caption: item.caption || '',
        channel: item.channel || '',
        thumb,
        pricingTier: item.pricingTier || null,
        attempts: Number(item.attempts || 0) + 1,
        lastErrorAt: new Date().toISOString(),
      });
    }
  }
  return { sent, failed };
}

async function checkPersianCaptions(apiKey, videoId) {
  try {
    const u = new URL('https://www.googleapis.com/youtube/v3/captions');
    u.searchParams.set('part', 'snippet');
    u.searchParams.set('videoId', videoId);
    u.searchParams.set('key', apiKey);
    const r = await fetch(u, { headers: { 'User-Agent': USER_AGENT }, signal: AbortSignal.timeout(8_000) });
    if (!r.ok) return false;
    const d = await r.json();
    return (d.items || []).some(c => String(c?.snippet?.language || '').toLowerCase().startsWith('fa'));
  } catch {
    return false;
  }
}

async function fetchYouTubeCategory(apiKey, cat, targetCount) {
  const found = [];
  const seen = new Set();
  const nowMs = Date.now();
  const today = new Date(nowMs).toISOString().slice(0, 10);
  const sevenDaysAgoIso = new Date(nowMs - SEVEN_DAYS_MS).toISOString();

  for (const [query, prefLang] of YOUTUBE_QUERIES[cat] || []) {
    if (found.length >= targetCount) break;
    const url = new URL('https://www.googleapis.com/youtube/v3/search');
    url.searchParams.set('part', 'snippet');
    url.searchParams.set('type', 'video');
    url.searchParams.set('maxResults', '15');
    url.searchParams.set('videoEmbeddable', 'true');
    url.searchParams.set('order', cat === 'news' ? 'date' : 'relevance');
    url.searchParams.set('relevanceLanguage', prefLang);
    url.searchParams.set('safeSearch', 'moderate');
    if (cat === 'news') url.searchParams.set('publishedAfter', sevenDaysAgoIso);
    url.searchParams.set('q', query);
    url.searchParams.set('key', apiKey);

    let data;
    try {
      const r = await fetch(url, { headers: { 'User-Agent': USER_AGENT }, signal: AbortSignal.timeout(12_000) });
      if (!r.ok) { console.warn(`[WARN] YouTube HTTP ${r.status} for '${query}'`); continue; }
      data = await r.json();
    } catch (e) {
      console.warn(`[WARN] YouTube failed for '${query}': ${e.message}`);
      continue;
    }

    const batch = [];
    for (const item of data.items || []) {
      const vid = item?.id?.videoId;
      const sn = item?.snippet;
      if (!vid || seen.has(vid) || !sn?.title) continue;
      const title = cleanText(sn.title);
      const desc = cleanText(sn.description);
      if (!isRelevantAI(title, desc)) continue;
      if (cat === 'news' && !isWithinLast7Days(sn.publishedAt, nowMs)) continue;
      seen.add(vid);
      batch.push({ vid, title, desc, sn });
    }
    if (!batch.length) continue;

    // Fix #5: strictly fetch status & snippet audioLanguage; reject any video if call fails!
    const metaMap = new Map();
    try {
      const sUrl = new URL('https://www.googleapis.com/youtube/v3/videos');
      sUrl.searchParams.set('part', 'statistics,status,snippet');
      sUrl.searchParams.set('id', batch.map(b => b.vid).slice(0, 50).join(','));
      sUrl.searchParams.set('key', apiKey);
      const sr = await fetch(sUrl, { headers: { 'User-Agent': USER_AGENT }, signal: AbortSignal.timeout(10_000) });
      if (!sr.ok) continue;
      const sj = await sr.json();
      for (const it of sj.items || []) metaMap.set(it.id, it);
    } catch {
      continue;
    }

    for (const { vid, title, desc, sn } of batch) {
      const meta = metaMap.get(vid);
      // Fix #5: strict embeddable check — reject unknown or false!
      if (!isVideoEmbeddable(meta)) continue;

      const defaultAudioLanguage = meta?.snippet?.defaultAudioLanguage || '';
      const defaultLanguage = meta?.snippet?.defaultLanguage || '';
      let langCheck = passesPersianPolicy({ title, desc, defaultAudioLanguage, defaultLanguage, hasPersianCaptions: false });
      if (!langCheck.ok) {
        const hasFaCap = await checkPersianCaptions(apiKey, vid);
        langCheck = passesPersianPolicy({ title, desc, defaultAudioLanguage, defaultLanguage, hasPersianCaptions: hasFaCap });
      }
      if (!langCheck.ok) continue;

      found.push({
        id: `youtube:${vid}`,
        videoId: vid,
        platform: 'youtube',
        title,
        channel: cleanText(sn.channelTitle || 'YouTube'),
        cat,
        lang: langCheck.lang,
        hasPersianCaptions: langCheck.reason === 'captions_fa',
        free: null,        // Fix #6: NEVER auto-tag as free without verified pricing proof
        pricingTier: null, // 'unlimited_free' | 'limited_free' | 'paid' | null
        caption: desc.length > 180 ? `${desc.slice(0, 180)}…` : desc,
        thumb: `https://img.youtube.com/vi/${vid}/hqdefault.jpg`,
        added: today,
        published: String(sn.publishedAt || '').slice(0, 10) || today,
        views: Number(meta?.statistics?.viewCount || 0),
        embeddable: true,
        posted: false,
      });
    }
  }
  return found;
}

async function fetchRssNews(limit = 15) {
  const out = [];
  const seenUrls = new Set();
  for (const [source, feedUrl, category] of RSS_FEEDS) {
    let xml = '';
    try {
      const r = await fetch(feedUrl, { headers: { 'User-Agent': USER_AGENT }, signal: AbortSignal.timeout(10_000) });
      if (!r.ok) continue;
      xml = await r.text();
    } catch (e) {
      console.warn(`[WARN] RSS skipped (${source}): ${e.message}`);
      continue;
    }

    const blocks = xml.match(/<(item|entry)\b[\s\S]*?<\/\1>/gi) || [];
    for (const b of blocks) {
      const title = cleanText((b.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || [])[1] || '');
      const lm = b.match(/<link[^>]*href=["']([^"']+)["']/i) || b.match(/<link[^>]*>([\s\S]*?)<\/link>/i);
      const url = cleanText(lm ? lm[1] : '');
      const summary = cleanText((b.match(/<(description|summary)[^>]*>([\s\S]*?)<\/\1>/i) || [])[2] || '').slice(0, 220);
      const pub = cleanText((b.match(/<(pubDate|published|updated)[^>]*>([\s\S]*?)<\/\1>/i) || [])[2] || '');
      if (!title || !/^https?:\/\//i.test(url) || seenUrls.has(url.toLowerCase())) continue;
      if (!isRelevantAI(title, summary)) continue;
      seenUrls.add(url.toLowerCase());
      out.push({
        id: `rss-${source.toLowerCase().replace(/\s+/g, '-')}-${parseIsoDate(pub)}-${out.length}`,
        title,
        summary,
        category,
        source,
        lang: isPersian(title) ? 'fa' : 'en',
        free: null,
        url,
        date: parseIsoDate(pub),
        pinned: false,
      });
      if (out.length >= limit) return out;
    }
  }
  return out;
}

// Fix #6: NEVER carry forward legacy unverified `free: true` flags.
// Part A: Expanding archive — do NOT truncate tutorial categories at 20! Only expire old news videos (>7 days).
export function mergeVideos(existing, incoming, nowMs = Date.now()) {
  const byId = new Map();
  for (const item of [...existing, ...incoming]) {
    const vid = String(item.videoId || item.id || '').trim();
    if (!vid) continue;
    if (item.cat === 'news' && item.published && !isWithinLast7Days(item.published, nowMs)) continue;

    // Strip any unverified legacy `free: true` unless explicitly paired with verified pricingTier
    const verifiedTier = (item.pricingTier && PRICING_TIER_LABELS[item.pricingTier]) ? item.pricingTier : null;
    const normalized = {
      ...item,
      pricingTier: verifiedTier,
      free: verifiedTier === 'unlimited_free' || verifiedTier === 'limited_free' ? true : null,
    };

    if (byId.has(vid)) {
      const prev = byId.get(vid);
      prev.views = Math.max(Number(prev.views || 0), Number(normalized.views || 0));
      if (!prev.pricingTier && normalized.pricingTier) {
        prev.pricingTier = normalized.pricingTier;
        prev.free = normalized.free;
      }
      if (normalized.embeddable === true) prev.embeddable = true;
    } else {
      byId.set(vid, normalized);
    }
  }
  const merged = [...byId.values()];
  merged.sort((a, b) =>
    ((b.lang === 'fa' ? 1 : 0) - (a.lang === 'fa' ? 1 : 0)) ||
    String(b.added || '').localeCompare(String(a.added || '')) ||
    (Number(b.views || 0) - Number(a.views || 0)) ||
    String(b.published || '').localeCompare(String(a.published || ''))
  );
  return merged;
}

function mergeNews(existing, incoming, cap = 30) {
  const seen = new Set();
  const out = [];
  for (const n of [...existing, ...incoming]) {
    const u = String(n.url || '').trim().toLowerCase();
    if (!u || seen.has(u)) continue;
    seen.add(u);
    out.push(n);
  }
  out.sort((a, b) =>
    ((b.pinned ? 1 : 0) - (a.pinned ? 1 : 0)) ||
    ((b.lang === 'fa' ? 1 : 0) - (a.lang === 'fa' ? 1 : 0)) ||
    String(b.date || '').localeCompare(String(a.date || ''))
  );
  return out.slice(0, cap);
}


async function enqueueTelegramApproval(items, contentApiUrl, ingestSecret, siteUrl) {
  if (!items.length) return { inserted: 0 };
  const base = String(contentApiUrl || '').replace(/\/+$/, '');
  if (!base || !ingestSecret) return { inserted: 0, skipped: true };
  const candidates = items.map(item => {
    const built = buildTelegramPayload(item, '', siteUrl);
    return {
      item_key: String(item.videoId || item.id || ''),
      title: item.title || '',
      caption: built.caption,
      thumb: item.thumb || (item.videoId ? `https://img.youtube.com/vi/${encodeURIComponent(item.videoId)}/hqdefault.jpg` : ''),
      site_url: built.siteLink,
    };
  }).filter(x => x.item_key);
  const r = await fetch(`${base}/api/ingest/telegram`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Ingest-Secret': ingestSecret },
    body: JSON.stringify({ items: candidates }),
    signal: AbortSignal.timeout(15_000),
  });
  if (!r.ok) throw new Error(`Approval queue HTTP ${r.status}: ${(await r.text()).slice(0,300)}`);
  return await r.json();
}

async function main() {
  const args = new Set(process.argv.slice(2));
  const dryRun = args.has('--dry-run');
  const fetchRssFlag = args.has('--fetch-rss');

  const raw = await fs.readFile(DATA_PATH, 'utf8');
  const current = JSON.parse(raw);
  const existingItems = Array.isArray(current.items) ? current.items : [];
  const existingNews = Array.isArray(current.news) ? current.news : [];
  const existingIds = new Set(existingItems.map(x => String(x.videoId || x.id)));
  const pendingQueue = await loadPendingTelegram();

  const ytKey = (process.env.YOUTUBE_API_KEY || '').trim();
  let incomingVideos = [];
  if (ytKey) {
    for (const [cat, target] of Object.entries(PER_RUN_TARGETS)) {
      incomingVideos.push(...await fetchYouTubeCategory(ytKey, cat, target));
    }
  } else {
    console.log('[INFO] YOUTUBE_API_KEY not set; keeping existing video archive intact.');
  }

  const incomingNews = (ytKey || fetchRssFlag) ? await fetchRssNews(15) : [];
  const mergedItems = mergeVideos(existingItems, incomingVideos);
  const mergedNews = mergeNews(existingNews, incomingNews, 30);
  const newItems = mergedItems.filter(x => !existingIds.has(String(x.videoId || x.id)));

  const counts = Object.fromEntries(Object.keys(PER_RUN_TARGETS).map(c => [c, mergedItems.filter(x => x.cat === c).length]));
  console.log(`[SUMMARY] videos=${mergedItems.length} ${JSON.stringify(counts)} | news=${mergedNews.length} | newly_added=${newItems.length} | pending_tg=${pendingQueue.length}`);

  const toNotify = [...pendingQueue, ...newItems];

  if (dryRun) {
    console.log(`[DRY-RUN] ${toNotify.length} item(s) would be queued for manager approval; no live Telegram messages sent.`);
    return;
  }

  // انتشار مستقیم به کانال عمداً غیرفعال است. هر مورد ابتدا وارد صف تأیید مدیر می‌شود.
  let nextPending = [];
  const contentApiUrl = (process.env.CONTENT_API_URL || '').trim();
  const ingestSecret = (process.env.CONTENT_INGEST_SECRET || '').trim();
  if (toNotify.length && contentApiUrl && ingestSecret) {
    try {
      const result = await enqueueTelegramApproval(toNotify, contentApiUrl, ingestSecret, process.env.SITE_URL);
      console.log(`[TELEGRAM-APPROVAL] queued=${result.inserted || 0}; direct publishing disabled.`);
    } catch (e) {
      console.warn(`[WARN] Approval queue failed: ${e.message}`);
      nextPending = toNotify;
    }
  } else if (toNotify.length) {
    console.log('[INFO] CONTENT_API_URL / CONTENT_INGEST_SECRET not configured; keeping items in local pending queue.');
    nextPending = toNotify;
  }

  await savePendingTelegram(nextPending);
  const output = {
    updated: new Date().toISOString().slice(0, 10),
    items: mergedItems,
    news: mergedNews,
  };
  await fs.writeFile(DATA_PATH, JSON.stringify(output, null, 2) + '\n', 'utf8');
  console.log(`[OK] Wrote ${DATA_PATH} (pending_tg=${nextPending.length})`);
}

const isDirectRun = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isDirectRun) {
  main().catch(err => {
    console.error('[ERROR]', err);
    process.exit(1);
  });
}

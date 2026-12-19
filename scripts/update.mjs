// اجرا روی Node 20+ (بدون نیاز به نصب پکیج)
import fs from 'node:fs';

const env = k => (process.env[k] || '').trim();
const YT_KEY       = env('YOUTUBE_API_KEY');
const TG_TOKEN     = env('TELEGRAM_BOT_TOKEN');
const TG_CHAT      = env('TELEGRAM_CHAT_ID');          // مثل @mychannel
const GEMINI_KEY   = env('GEMINI_API_KEY');            // اختیاری
const GEMINI_MODEL = env('GEMINI_MODEL') || 'gemini-2.0-flash';
const SITE_URL     = env('SITE_URL').replace(/\/+$/, ''); // مثل https://name.github.io/repo

const DATA_FILE    = 'data.json';
const PER_CATEGORY = 2;     // هر روز حداکثر چند ویدیو از هر دسته
const MAX_ITEMS    = 80;    // حداکثر آیتم نگه‌داری‌شده
const MIN_VIEWS    = 100;
const MIN_SEC      = 150;   // حذف شورت‌ها و کلیپ‌های خیلی کوتاه
const MAX_SEC      = 5400;

const TOPICS = {
  video: ['آموزش ساخت ویدیو با هوش مصنوعی رایگان',
          'آموزش ساخت ویدیو با هوش مصنوعی بدون هزینه',
          'ساخت کلیپ با هوش مصنوعی رایگان آموزش فارسی'],
  image: ['آموزش ساخت عکس با هوش مصنوعی رایگان',
          'آموزش ساخت تصویر با هوش مصنوعی بدون هزینه',
          'آموزش میدجرنی و ابزار رایگان تولید عکس فارسی'],
};

const today  = new Date().toISOString().slice(0, 10);
const isFa   = s => /[\u0600-\u06FF]/.test(s || '');
const sleep  = ms => new Promise(r => setTimeout(r, ms));
const escHtml = s => String(s).replace(/[&<>]/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;'}[c]));
const decode = s => String(s || '').replace(/&amp;/g,'&').replace(/&#39;/g,"'").replace(/&quot;/g,'"').replace(/&lt;/g,'<').replace(/&gt;/g,'>');

function durSec(d) {
  const m = /^PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/.exec(d || '');
  if (!m) return 0;
  return (+m[1] || 0) * 3600 + (+m[2] || 0) * 60 + (+m[3] || 0);
}

async function yt(path, params) {
  const url = new URL('https://www.googleapis.com/youtube/v3/' + path);
  for (const [k, v] of Object.entries({ ...params, key: YT_KEY })) url.searchParams.set(k, v);
  const r = await fetch(url);
  if (!r.ok) throw new Error(`YouTube ${path} → ${r.status}: ${await r.text()}`);
  return r.json();
}

async function findVideos(cat, known) {
  // اگر در ۳۰ روز اخیر کم بود، بازه را بازتر می‌کنیم
  for (const days of [30, 120, 365]) {
    const after = new Date(Date.now() - days * 864e5).toISOString();
    const ids = new Set();
    for (const q of TOPICS[cat]) {
      try {
        const j = await yt('search', {
          part: 'snippet', type: 'video', q, maxResults: 25,
          relevanceLanguage: 'fa', videoEmbeddable: 'true', videoDuration: 'medium',
          order: 'viewCount', publishedAfter: after,
        });
        for (const it of j.items || []) {
          const t = decode(it.snippet?.title);
          if (isFa(t) && !known.has(it.id.videoId)) ids.add(it.id.videoId);
        }
      } catch (e) { console.warn('search failed:', e.message); }
    }
    if (!ids.size) continue;

    const list = [...ids];
    const found = [];
    for (let i = 0; i < list.length; i += 50) {
      const j = await yt('videos', { part: 'snippet,contentDetails,statistics,status', id: list.slice(i, i + 50).join(',') });
      for (const v of j.items || []) {
        const sec = durSec(v.contentDetails?.duration);
        const views = +v.statistics?.viewCount || 0;
        if (v.snippet?.liveBroadcastContent !== 'none') continue;
        if (v.status?.embeddable === false) continue;
        if (sec < MIN_SEC || sec > MAX_SEC || views < MIN_VIEWS) continue;
        if (!isFa(v.snippet.title)) continue;
        found.push({
          id: v.id, title: decode(v.snippet.title), channel: decode(v.snippet.channelTitle),
          desc: decode(v.snippet.description).slice(0, 600),
          published: v.snippet.publishedAt?.slice(0, 10), views, cat,
        });
      }
    }
    found.sort((a, b) => b.views - a.views);
    if (found.length >= PER_CATEGORY || days === 365) return found;
  }
  return [];
}

async function makeCaption(v) {
  const label = v.cat === 'video' ? 'ساخت ویدیو' : 'ساخت عکس';
  const fallback = `در این آموزش فارسی یاد می‌گیرید چطور با ابزارهای رایگان هوش مصنوعی ${label} کنید. از کانال «${v.channel}» ✨`;
  if (!GEMINI_KEY) return fallback;
  try {
    const prompt =
`برای یک کانال تلگرامی آموزش هوش مصنوعی، یک کپشن فارسی کوتاه (۲ تا ۳ جمله، حداکثر ۲۸۰ کاراکتر)، صمیمی و جذاب بنویس.
بگو بیننده چه چیزی یاد می‌گیرد. حداکثر ۲ ایموجی بگذار. هشتگ و لینک نگذار و فقط خودِ متن را برگردان.
عنوان ویدیو: ${v.title}
کانال: ${v.channel}
موضوع: ${label} با هوش مصنوعی رایگان
توضیحات: ${v.desc}`;
    const r = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent?key=${GEMINI_KEY}`,
      { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ contents: [{ parts: [{ text: prompt }] }] }) });
    const j = await r.json();
    const t = j?.candidates?.[0]?.content?.parts?.[0]?.text?.trim();
    return t ? t.slice(0, 500) : fallback;
  } catch { return fallback; }
}

async function tg(method, body) {
  const r = await fetch(`https://api.telegram.org/bot${TG_TOKEN}/${method}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const j = await r.json();
  if (!j.ok) throw new Error(j.description);
  return j;
}

async function postToTelegram(v) {
  const label = v.cat === 'video' ? '🎬 آموزش ساخت ویدیو' : '🖼 آموزش ساخت عکس';
  const text =
`${label}

<b>${escHtml(v.title)}</b>

${escHtml(v.caption)}

👇 برای دیدن ویدیو وارد سایت شوید
#هوش_مصنوعی #آموزش`;
  const markup = { inline_keyboard: [[{ text: '▶️ مشاهده ویدیو در سایت', url: `${SITE_URL}/#v-${v.id}` }]] };
  try {
    await tg('sendPhoto', {
      chat_id: TG_CHAT, photo: `https://img.youtube.com/vi/${v.id}/hqdefault.jpg`,
      caption: text.slice(0, 1024), parse_mode: 'HTML', reply_markup: markup });
  } catch (e) {
    console.warn('sendPhoto failed, trying sendMessage:', e.message);
    await tg('sendMessage', { chat_id: TG_CHAT, text, parse_mode: 'HTML', reply_markup: markup });
  }
}

/* ------------------------------ اجرای اصلی ------------------------------ */
let data = { updated: null, items: [] };
try { data = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8')); } catch {}
data.items ||= [];
const known = new Set(data.items.map(i => i.id));

if (!YT_KEY) {
  console.warn('YOUTUBE_API_KEY تنظیم نشده؛ جست‌وجوی جدید انجام نمی‌شود.');
} else {
  for (const cat of Object.keys(TOPICS)) {
    const picks = (await findVideos(cat, known)).slice(0, PER_CATEGORY);
    for (const v of picks) {
      const caption = await makeCaption(v);
      data.items.unshift({
        id: v.id, title: v.title, channel: v.channel, cat: v.cat,
        caption, added: today, published: v.published, views: v.views, posted: false,
      });
      known.add(v.id);
      console.log('NEW', cat, v.id, v.title);
    }
  }
  data.items = data.items.slice(0, MAX_ITEMS);
  data.updated = today;
}
fs.writeFileSync(DATA_FILE, JSON.stringify(data, null, 2));

// ارسال به تلگرام (فقط آیتم‌های ارسال‌نشده‌ی ۲ روز اخیر)
if (TG_TOKEN && TG_CHAT && SITE_URL) {
  const limit = new Date(Date.now() - 2 * 864e5).toISOString().slice(0, 10);
  for (const v of data.items.filter(i => !i.posted && i.added >= limit).reverse()) {
    try { await postToTelegram(v); v.posted = true; console.log('Telegram OK', v.id); }
    catch (e) { console.warn('Telegram failed:', v.id, e.message); }
    await sleep(2000);
  }
  fs.writeFileSync(DATA_FILE, JSON.stringify(data, null, 2));
} else {
  console.warn('تنظیمات تلگرام یا SITE_URL کامل نیست؛ پیامی ارسال نشد.');
}

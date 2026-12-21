# راهنمای انتشار نسخه نهایی «هوش مصنوعی روز» (`ai-rooz-FINAL-v2`)

## ۱. فایل‌های سایت و GitHub Actions
محتوای این پوشه (شامل `assets/arman.webp`) را در مخزن `yavarhagh1387-rgb/ai-rooz` قرار دهید و Push کنید.
- **وضعیت فعلی Supabase:** مقدارهای `supabaseUrl` و `supabaseAnonKey` در `config.js` فعلاً خالی هستند؛ بنابراین **ورود با ایمیل/گوگل و همگام‌سازی ابری علاقه‌مندی‌ها غیرفعال است** تا زمانی که اطلاعات پروژه Supabase خود را وارد کنید (`SERVICE_ROLE_KEY` هرگز نباید در فرانت‌اند قرار گیرد).

## ۲. انتشار Cloudflare Worker
در پوشه پروژه اجرا کنید:
```bash
npx wrangler secret put GEMINI_API_KEY
npx wrangler deploy
```
مدل رسمی تنظیم‌شده در `wrangler.toml`: **`gemini-3.5-flash-lite`** (بدون پارامترهای منسوخ `temperature`/`top_p`/`top_k` و با ترتیب اجباری پایان پیام `user`).

### کلیدهای اختیاری رایگان برای جست‌وجوی وب
جست‌وجوی وب **به‌صورت On-Demand** فقط زمانی فعال می‌شود که سؤال واقعاً به اطلاعات زنده یا خارجی نیاز داشته باشد. اگر Gemini روی پلن رایگان باشد یا grounding خطای `400/403/429` بدهد، Worker بدون کرش به پاسخ معمولی + جست‌وجوی کمکی سوئیچ می‌کند:
- `TAVILY_API_KEY` (اختیاری — حدود ۱٬۰۰۰ اعتبار رایگان ماهانه)
- `SERPER_API_KEY` (اختیاری — حدود ۲٬۵۰۰ جست‌وجوی رایگان یک‌باره)
- `BRAVE_API_KEY` (اختیاری — حدود ۲٬۰۰۰ درخواست رایگان ماهانه در مناطق مجاز)
- `YOUTUBE_API_KEY` (اختیاری — حدود ۱۰٬۰۰۰ واحد سهمیه رایگان روزانه)
- **بدون هیچ کلیدی:** fallback خودکار به Wikipedia API (فارسی و انگلیسی)، Hacker News Algolia و RSS رسمی Google AI / OpenAI / Hugging Face فعال است.

## ۳. تنظیمات GitHub Actions و تلگرام
در مسیر `Settings → Secrets and variables → Actions` مخزن، این کلیدها را ثبت کنید تا `scripts/update_archive.mjs` به‌صورت خودکار ویدیوهای قابل Embed و اخبار ۷ روز اخیر را جمع‌آوری و با تصویر (`sendPhoto` و fallback به `sendMessage`) در تلگرام ارسال کند:
- `YOUTUBE_API_KEY`
- `TELEGRAM_BOT_TOKEN`
- `TELEGRAM_CHAT_ID`

ویدیوهای ناموفق در `pending_telegram.json` ذخیره و در اجرای بعدی به‌طور خودکار دوباره ارسال می‌شوند.

## ۴. راستی‌آزمایی واقعی پس از انتشار
بلافاصله پس از deploy اجرا کنید (در صورت شکست هر آزمون با `exit code 1` متوقف می‌شود):
```bash
node scripts/post_deploy_verify.mjs --worker https://ai-rooz-assistant.yavarhagh1387.workers.dev/
```


## ۵. قابلیت‌های جدید دستیار صوتی و مدل پشتیبان

### پاسخ صوتی فارسی و چندزبانه
- مسیر جدید Worker: `POST /tts`
- مدل: `gemini-3.8-flash-lite-tts`
- همان Secret موجود `GEMINI_API_KEY` استفاده می‌شود؛ کلید جدیدی لازم نیست.
- متن پاسخ به WAV تبدیل می‌شود و دکمه «شنیدن پاسخ» تا پایان پخش فعال می‌ماند؛ با «توقف پخش» می‌توان آن را قطع کرد.
- مدل TTS زبان ورودی را تشخیص می‌دهد و فارسی ایران را در میان ۱۰۳ زبان پشتیبانی می‌کند. جدول رسمی Gemini API برای Free Tier قیمت ورودی/خروجی این مدل را رایگان اعلام می‌کند، اما سهمیه و نرخ درخواست محدود و وابسته به پروژه است. محتوای Free Tier ممکن است برای بهبود محصولات گوگل استفاده شود؛ متن‌های محرمانه را برای TTS نفرست. [قیمت رسمی](https://ai.google.dev/gemini-api/docs/pricing)
- فایل صوتی تولیدشده در مرورگر ذخیره دائمی نمی‌شود.

### ورودی صوتی فارسی
- دکمه میکروفون به‌جای اتکا به SpeechRecognition مرورگر، صدای واقعی را با MediaRecorder ضبط می‌کند.
- فایل ضبط‌شده در مرورگر به WAV تبدیل و برای تحلیل به Gemini ارسال می‌شود.
- دستیار باید زبان واقعی گوینده را تشخیص دهد و اگر گفتار فارسی بود، فارسی پاسخ بدهد.
- مجوز میکروفون و HTTPS لازم است.

### مدل پشتیبان Qwen
- در `wrangler.toml` اتصال `AI` برای Workers AI اضافه شده است.
- مدل پشتیبان متن: `@cf/qwen/qwen3.8-27b`
- اگر Gemini برای پیام متنی شکست بخورد و Workers AI در دسترس باشد، Worker به Qwen سوئیچ می‌کند.
- این fallback برای درخواست‌های دارای فایل فعال نیست؛ فایل‌ها همچنان به Gemini ارسال می‌شوند.
- Cloudflare در پلن Free روزانه ۱۰٬۰۰۰ Neurons رایگان دارد. مصرف مدل‌ها از همین سهمیه مشترک کم می‌شود؛ بعد از سقف، در پلن Free درخواست‌ها متوقف می‌شوند و در پلن Paid مصرف مازاد هزینه دارد. Qwen نامحدود و کاملاً رایگان نیست.

### پس از تغییرات این نسخه
در ریشه پروژه:
```bash
npx wrangler deploy
```
اگر `GEMINI_API_KEY` از قبل روی Worker تنظیم شده، نیازی به ثبت دوباره آن نیست. اگر تنظیم نشده:
```bash
npx wrangler secret put GEMINI_API_KEY
npx wrangler deploy
```

بعد از Deploy این دو آدرس را بررسی کنید:
- سلامت Worker: `https://ai-rooz-assistant.yavarhagh1387.workers.dev/health`
- تولید صدا: از دکمه «شنیدن پاسخ» در سایت استفاده کنید؛ مسیر `/tts` برای فراخوانی مستقیم طراحی شده و متن JSON می‌گیرد.

در خروجی `/health` باید `ttsConfigured: true` و `qwenFallbackConfigured: true` دیده شود. اگر `qwenFallbackConfigured` برابر false بود، بررسی کنید که بخش `[ai] binding = "AI"` در Worker منتشر شده باشد.

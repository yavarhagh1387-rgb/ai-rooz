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

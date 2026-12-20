هوش مصنوعی روز — راه‌اندازی نسخه جدید

آنچه بدون تنظیم اضافه کار می‌کند:
- ظاهر اصلی سایت و Three.js
- تبلیغ کانال @PremierePro_Tricks با عکس آرمان
- جست‌وجو داخل سایت
- پیشنهاد شخصی روی همان مرورگر با localStorage
- پخش YouTube و Aparat داخل سایت
- آموزش‌های فارسی رایگان + اخبار ویدیویی از data.json
- فوتر: طراحی و مدیریت: آرمان

برای اجرای روزانه GitHub Actions، Secrets اصلی:
YOUTUBE_API_KEY
TELEGRAM_BOT_TOKEN
TELEGRAM_CHAT_ID
SITE_URL
GEMINI_API_KEY

اختیاری:
APARAT_ENABLED=1

ورود و ثبت‌نام واقعی (Supabase):
1) یک پروژه Supabase بساز.
2) فایل supabase.sql را در SQL Editor اجرا کن.
3) Project URL و anon public key را در config.js بگذار.
4) برای ورود Google، Provider گوگل را در Supabase Auth فعال کن.

دستیار هوش مصنوعی:
1) فایل worker-ai.js را در Cloudflare Worker قرار بده.
2) Secret با نام GEMINI_API_KEY بساز.
3) آدرس Worker را در config.js داخل aiApiUrl بگذار.

ایمیل شخصی‌سازی‌شده (اختیاری):
Secrets زیر را در GitHub اضافه کن:
SUPABASE_URL
SUPABASE_SERVICE_ROLE_KEY
RESEND_API_KEY
RESEND_FROM

نکته امنیتی: SERVICE ROLE KEY و GEMINI_API_KEY و RESEND_API_KEY هرگز داخل index.html یا config.js قرار نگیرند.

SMS:
در این نسخه عمداً فعال نشده، چون سرویس پیامک عمومی و قابل اتکای دائماً رایگان وجود ندارد. ایمیل و تلگرام گزینه‌های رایگان‌تر هستند.

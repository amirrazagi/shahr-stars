# راهنمای تنظیم Secrets

**قانون قطعی:** هیچ توکن، کلید یا رمز محرمانه‌ای در GitHub (و در فایل `wrangler.toml` یا کد) قرار **نمی‌گیرد**. تمام Secrets فقط در **Cloudflare** مدیریت می‌شوند.

## Secrets مورد نیاز

| نام Secret | توضیح | الزامی |
|------------|--------|--------|
| `TELEGRAM_BOT_TOKEN` | توکن ربات تلگرام از @BotFather | ✅ |
| `TELEGRAM_WEBHOOK_SECRET` | سرّ اعتبارسنجی webhook (مقدار تصادفی) | ✅ |
| `ADMIN_TELEGRAM_ID` | آیدی عددی تلگرام **مدیر تنها** (دستورهای مدیریتی ربات فقط برای این آیدی) | ✅ (برای دستورهای ربات) |
| `ADMIN_BOOTSTRAP_PASSWORD` | رمز عبور اولیه مدیر (برای پنل وب) | ✅ |
| `ADMIN_API_TOKEN` | (اختیاری) توکن ثابت برای API پنل | — |

## نحوه افزودن Secrets

هر Secret را با دستور زیر در Cloudflare ثبت کنید:

```bash
wrangler secret put TELEGRAM_BOT_TOKEN
# از شما خواسته می‌شود مقدار را وارد کنید (مقدارซ่อน می‌شود)

wrangler secret put TELEGRAM_WEBHOOK_SECRET
wrangler secret put ADMIN_TELEGRAM_ID
wrangler secret put ADMIN_BOOTSTRAP_PASSWORD
```

## مدیر تنها (تک‌نفر)

فروشگاه فقط **یک مدیر** دارد: همان شخصی که آیدی عددی تلگرامش در سکرت
`ADMIN_TELEGRAM_ID` ثبت شده است. دستورهای مدیریتی داخل ربات — مثل `/admin`،
`/orders`، `/pending`، `/gram`، `/setgram`، `/fragment` و `/logs` — **فقط** برای
این آیدی کار می‌کنند. بقیهٔ کاربران هیچ دسترسی‌ای ندارند و پیام مدیریتی هم
دریافت نمی‌کنند.

- آیدی عددی خود را با پیام دادن به `@userinfobot` یا `@getidsbot` بگیرید.
- آیدی را فقط در Cloudflare به‌عنوان Secret بگذارید؛ در کد، لاگ یا پنل وب
  نمایش داده نمی‌شود.
- در `admin_logs`، اقدامات انجام‌شده از تلگرام با برچسب `tg:<آیدی>` ثبت می‌شوند.
- پنل وب (رمز عبور + session) دست‌نخورده باقی می‌ماند؛ این سکرت مخصوص دستورهای
  ربات است.

##生成 رمزهای تصادفی

برای Secret webhook و رمز مدیر، یک مقدار لتند تصادفی تولید کنید:

```bash
# از terminal:
openssl rand -hex 32
```

مقدار حاصل را هم برای `TELEGRAM_WEBHOOK_SECRET` در Cloudflare و هم در فراخوانی `setWebhook` تلگرام استفاده کنید.

## احراز هویت مدیر

- رمز مدیر با **PBKDF2-SHA256** (۱۲۰۰۰۰ تکرار) هاش و در دیتابیس ذخیره می‌شود.
- `ADMIN_BOOTSTRAP_PASSWORD` فقط یک بار استفاده می‌شود؛ پس از اولین درخواست، هاش در `settings` ذخیره می‌شود و Secret اصلی دیگر brukt نمی‌شود.
- برای تغییر رمز، از پنل مدیریت (در آینده) یا با تغییر رمز در دیتابیس انجام دهید.

## احراز هویت API پنل

دو روش:

1. **Cookie session** (پیش‌فرض): پس از ورود، Token در Cookie `admin_session` قرار می‌گیرد (HttpOnly).
2. **Bearer/API token**: اگر `ADMIN_API_TOKEN` تنظیم شده باشد، يمكن است با header `X-Admin-Token` یا `Authorization: Bearer <token>` احراز هویت کرد.

## نکات امنیتی

- `.env` و `.env.local` در `.gitignore` هستند و هرگز commit نمی‌شوند.
- فایل `.env.example` فقط نمونه بدون مقادیر واقعی است.
- از قرار دادن توکن در URL، لاگ‌ها یا پرسش‌های مشتری پرهیز کنید.
- دسترسی پنل مدیریت را محدود نگه دارید (Cloudflare Access می‌تواند اضافه شود).
- تمامی فعالیت‌های مدیر در جدول `admin_logs` ثبت می‌شود.

# راهنمای راه‌اندازی (Setup)

راهنمای کامل برای راه‌اندازی فروشگاه Shahr Stars روی Cloudflare Workers.

## پیش‌نیازها

- یک اکانت **Cloudflare**
- Node.js ۲۰ یا جدیدتر
- یک **ربات تلگرام** (از @BotFather دریافت کنید)

## ۱. دریافت منابع Cloudflare

موارد زیر از پنل Cloudflare شما باید آماده باشد (مقادیر از پروژه owner گرفته شده):

- **KV Namespace**: `shahr-stars` — ID: `ce2dc54ee2624417adc834081bb807f5`
- **D1 Database**: `shahre-stars` — ID: `02c98f7b-05d3-4ac8-8622-42bb69b53579`

اگر هنوز ایجاد نشده‌اند:

**KV:**
```bash
wrangler kv namespace create shahr-stars
```

**D1:**
```bash
wrangler d1 create shahre-stars
```

سپس IDهای حاصل را در `wrangler.toml` قرار دهید (در این مخزن از نظر پروژه، IDها پیش‌تنظیم شده‌اند).

## ۲. نصب پروژه

```bash
git clone <repository-url> shahr-stars
cd shahr-stars
npm install
```

## ۳. ورود به Cloudflare

```bash
wrangler login
```

## ۴. ایجاد ساختار دیتابیس

```bash
npm run db:migrate:remote
```

این دستور ساختار کامل دیتابیس (`migrations/0001_init.sql`) را روی D1 اعمال می‌کند و دسته‌بندی‌ها و تنظیمات اولیه را می‌نویسد.

## ۵. تنظیم Secrets (مهم)

تمام کلیدهای محرمانه فقط در Cloudflare قرار می‌گیرند. به راهنمای **[تنظیم Secrets](SECRETS.md)** مراجعه کنید.

## ۶. انتشار (Deploy)

```bash
npm run deploy
```

بسته به نام Workers شما، آدرس از این شکل خواهد بود:
`https://<worker-name>.<subdomain>.workers.dev`

## ۷. تنظیم Webhook ربات

1. آدرس webhookWorker خود را مشخص کنید:
   ```
   https://<worker-name>.<subdomain>.workers.dev/webhook
   ```
2. Secret webhook را به Secret `TELEGRAM_WEBHOOK_SECRET` در Cloudflare اضافه کنید (مقداری لتند و تصادفی).
3. ربات را با این آدرس تنظیم کنید:

   ```bash
   # دسترسی به worker و تنظیم webhook (ویلکور):
   curl -X POST "https://api.telegram.org/bot<YOUR_BOT_TOKEN>/setWebhook" \
     -H "Content-Type: application/json" \
     -d '{"url":"https://<worker-name>.<subdomain>.workers.dev/webhook","secret_token":"<SAME_SECRET>"}'
   ```

   یا از پنل مدیریت، دکمه تنظیم webhook را استفاده کنید.

## ۸. ورود به پنل مدیریت

1. آدرس پنل: `https://<worker-name>.<subdomain>.workers.dev/`
2. رمز عبور مدیر را از Secret `ADMIN_BOOTSTRAP_PASSWORD` وارد کنید (هنگام اولین درخواست، هاش رمز در دیتابیس ذخیره می‌شود).
3. پس از ورود، تنظیمات فروشگاه، محصولات و قیمت را کامل کنید.

## ۹. تأیید خرید از Fragment

- خرید از Fragment نیازمند **تأیید مدیر** است.
- قیمت‌ها را از Fragment بررسی کرده و در پنل مدیریت وارد کنید (در صورت عدم دسترسی API).
- برای محصولات با دریافت خودکار، دکمه به‌روزرسانی را فعال کنید.

## ۱۰. آزمون

- آدرس `/api/health` باید `{ ok: true }` برجای بگذارد.
- آدرس `/api/public/catalog` لیست محصولات فعال را برمی‌گرداند.
- با ربات `/start` را امتحان کنید.

## نکات

- پنل مدیریت با SPA fallback سرو می‌شود؛ مسیرهای `/api/*` و `/webhook` توسط Workers پردازش می‌شوند.
- Cron هر ۵ دقیقه نرخ گرام و قیمت Fragment را به‌روزرسانی می‌کند (تغییر بازه از پنل امکان‌پذیر است).
- backup دیتابیس را از پنل Cloudflare D1 انجام دهید.

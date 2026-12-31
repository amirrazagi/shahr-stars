# راهنمای Deploy

انتشار پروژه Shahr Stars روی Cloudflare Workers و اتصال GitHub به Cloudflare برای انتشار خودکار.

## روش ۱: انتشار دستی

```bash
npm install
npm run db:migrate:remote
npm run deploy
```

## روش ۲: انتشار خودکار از GitHub (توصیه‌شده)

Cloudflare Workers supports اتصال مستقیم به GitHub و انتشار خودکار هر زمان که به `main` push شد.

### مراحل:

1. **وارد پنل Cloudflare شوید** → بخش **Workers & Pages**.
2. از منوی، **Create** → **Worker** را انتخاب کنید.
3. در صفحه创建، روی **Connect to Git** (یا Direct Upload option) کلیک کنید.
4. **GitHub** را चुنید و仓库 `amirrazagi/shahr-stars` را 授权 کنید.
5. در تنظیمات Workers:
   - **Worker Name**: `shahr-stars`
   - **Configuration file**: `wrangler.toml`
   - **Build command**: (احتمالاً لازم نیست؛ wrangler handle TypeScript)
6. مخزن را **Connect** کنید.
7. Cloudflare به‌صورت خودکار wrangler.toml را می‌خواند و Workers، D1 و KV را بر اساس آن می‌سازد.

### تنظیم خودکار Secrets در GitHub Actions/Cloudflare

Cloudflare Workers می‌تواند Secrets را از طریق **Cloudflare Secrets** مدیریت کند. کافی است Secrets را یک بار با `wrangler secret put` تنظیم کنید (مانند [SECRETS.md](SECRETS.md)); پس از آن، انتشارات خودکار از GitHub همان Secrets را استفاده می‌کنند.

> Cloudflare پیشنهاد می‌کند Secrets را مستقیماً در پنل Cloudflare (نه GitHub Actions variables) تعریف کنید تا هرگز در مخزن نمانند.

## تنظیم منابع در wrangler.toml

فایل `wrangler.toml` به‌صورت کامل و با مقادیر پروژه prepare شده است:

- **D1**: `DB` → `shahre-stars` (`02c98f7b-05d3-4ac8-8622-42bb69b53579`)
- **KV**: `CACHE` → `shahr-stars` (`ce2dc54ee2624417adc834081bb807f5`)

اگر از اتصال GitHub استفاده می‌کنید، این فایل را تغییر ندهید؛ Cloudflare از همان متغیرها استفاده می‌کند.

## اجرای Migrations

Migrations دیتابیس را با این دستور اجرا کنید:

```bash
npm run db:migrate:remote
```

این دستور `migrations/0001_init.sql` را روی D1 دوربري اجرا می‌کند و ساختار tables، indeks‌ها و داده‌های اولیه (دسته‌بندی‌ها و تنظیمات) را ایجاد می‌کند.

## پنل مدیریت

پنل مدیریت داخل ربات تلگرام است (فقط برای `ADMIN_TELEGRAM_ID`). مسیرهای Worker:

- `/api/public/*` — API عمومی (کاتالوگ و قیمت)
- `/api/health` — health check
- `/webhook` — Telegram webhook

## بررسی صحت انتشار

1. `curl https://<worker-name>.<subdomain>.workers.dev/api/health` → باید `{"ok":true,...}` برجای بگذارد.
2. با حساب مدیر در ربات `/admin` را بفرستید.
3. از «🛠 پنل مدیریت» ← قیمت استارز، قیمت فروش و هزینه خرید هر استارز را ثبت کنید. در صورت نیاز، «📣 کانال اجباری» را تنظیم کنید (ربات باید ادمین کانال باشد).
4. با ربات تلگرام `/start` را بفرستید.

## نسخه‌برداری (Backup)

- از بخش **D1** در پنล Cloudflare، بک‌اپ دیتابیس را دوره‌ای انجام دهید.
- KV برای داده‌های موقت است؛ برای داده‌های حیاتی از D1 استفاده می‌کنیم.

## rollback

Cloudflare deployهای قبلی را نگه می‌دارد. از پنل Workers می‌توانید به هر نسخه قبلی بازگشت کنید.

# STUDIUM Support Bot

Telegram feedback inbox for the STUDIUM website.

## Stack
- GitHub: source code
- Cloudflare Workers: webhook runtime
- Cloudflare D1: users, conversations, and message-routing metadata
- Telegram Bot API: user/admin messaging

## Create database
```bash
npx wrangler d1 create studium-support-db
```
Copy the returned database_id into wrangler.toml, then:
```bash
npx wrangler d1 execute studium-support-db --remote --file=./schema.sql
``

## Configure secrets
Do not commit credentials to GitHub.
```bash
npx wrangler secret put TELEGRAM_BOT_TOKEN
npx wrangler secret put TELEGRAM_WEBHOOK_SECRET
npx wrangler secret put ADMIN_CHAT_ID
``
ADMIN_CHAT_ID is your private numeric Telegram chat ID. Start the bot from your account first.

## Deploy
```bash
npm install
npx wrangler deploy
``

## Set Telegram webhook
Substitute values locally; do not save the real token in Git:
```bash
curl -X POST "https://api.telegram.org/bot<TELEGRAM_BOT_TOKEN>/setWebhook" ^
  -d "url=https://<WORKER_NAME>.<SUBDOMAIN>.workers.dev/telegram/webhook" ^
  -d "secret_token=<TELEGRAM_WEBHOOK_SECRET>" ^
  -d "allowed_updates=[\"message\"]"
``

## Use
Users send text or media to @studiumsupport_bot. The Worker creates/reuses an open conversation, logs the message metadata, and sends an admin notification plus the original message to the configured admin chat. Reply to either message to send a response to that user.

Users must press Start before the bot can initiate a private conversation. Telegram media is forwarded in Telegram; the bot stores Telegram file IDs and metadata, not media binaries. Free platform quotas apply and do not guarantee absolute uptime.

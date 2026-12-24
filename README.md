# STUDIUM Support Bot

Telegram feedback inbox for the STUDIUM website.

## Stack
- GitHub: source code only; never store real credentials here
- Cloudflare Workers: webhook runtime
- Cloudflare D1: users, conversations, and message-routing metadata
- Telegram Bot API: user/admin messaging

## Create database
```bash
npx wrangler d1 create studium-support-db
```
Copy the returned `database_id` into `wrangler.toml`, then:
```bash
npx wrangler d1 execute studium-support-db --remote --file=./schema.sql
```

## Configure secrets
Set all three values as **Cloudflare Worker secrets** (not GitHub files and not plain-text variables):
```bash
npx wrangler secret put TELEGRAM_BOT_TOKEN
npx wrangler secret put TELEGRAM_WEBHOOK_SECRET
npx wrangler secret put ADMIN_CHAT_ID
```

For local development, copy `.dev.vars.example` to `.dev.vars` and replace the placeholders. The real `.dev.vars` file is ignored by Git. Never commit real tokens, webhook secrets, or private chat IDs.

If a bot token or webhook secret was ever committed or shared, rotate it immediately. Removing it from the latest file does not erase it from Git history.

## Deploy
```bash
npm install
npx wrangler deploy
```

## Set Telegram webhook
Use the exact same secret value for Cloudflare's `TELEGRAM_WEBHOOK_SECRET` and Telegram's `secret_token`. Run this locally; do not commit the real token or secret. Replace the placeholders before running:

```bash
curl -X POST "https://api.telegram.org/bot<TELEGRAM_BOT_TOKEN>/setWebhook" \\
  -d "url=https://<WORKER_NAME>.<SUBDOMAIN>.workers.dev/telegram/webhook" \\
  --data-urlencode "secret_token=<TELEGRAM_WEBHOOK_SECRET>" \\
  --data-urlencode 'allowed_updates=["message"]'
```

Check the Worker health endpoint at `https://<WORKER_NAME>.<SUBDOMAIN>.workers.dev/health`. It only confirms that the Worker is running; it does not test Telegram authentication or D1 connectivity.
s
## Use
Users send text or media to @studiumsupport_bot. The Worker creates/reuses an open conversation, logs the message metadata, and sends an admin notification plus the original message to the configured admin chat. Reply to either message to send a response to that user.

The administrator must start the bot first so Telegram can deliver private messages. Telegram media is forwarded in Telegram; the bot stores Telegram file IDs and metadata, not media binaries. Free platform quotas apply and do not guarantee absolute uptime.

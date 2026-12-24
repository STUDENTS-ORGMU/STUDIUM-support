const API = "https://api.telegram.org";
const WEBHOOK_SECRET_HEADER = "X-Telegram-Bot-Api-Secret-Token";
const VK_BRIDGE_URL = "https://studium-vk-support-bot.d3mon228.workers.dev/telegram/reply";
const VK_NOTIFY_HEADER = "X-VK-Bridge-Secret";
const VK_GROUP_ID = 244511504;
const VK_CONFIRMATION_CODE = "b975dbb5";

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (url.pathname === "/internal/vk-notify" && request.method === "POST") {
      return handleVkNotify(request, env);
    }

    if (url.pathname === "/vk/callback" && request.method === "POST") {
      return handleVkConfirmation(request);
    }

    const expectedSecret = normalizeSecret(env.TELEGRAM_WEBHOOK_SECRET);
    const providedSecret = normalizeSecret(request.headers.get(WEBHOOK_SECRET_HEADER));

    // Public, non-sensitive diagnostic: confirms whether Production has the secret
    // and whether the supplied Telegram header matches, without revealing either value.
    if (url.pathname === "/health") {
      return json({
        ok: true,
        service: "studium-support-bot",
        webhookSecretConfigured: Boolean(expectedSecret),
        authHeaderPresent: Boolean(providedSecret),
        authMatches: Boolean(expectedSecret && providedSecret && providedSecret === expectedSecret)
      });
    }

    if (url.pathname !== "/telegram/webhook" || request.method !== "POST") {
      return new Response("Not found", { status: 404 });
    }

    if (!expectedSecret || !providedSecret || providedSecret !== expectedSecret) {
      console.warn("Webhook authentication rejected", {
        secretConfigured: Boolean(expectedSecret),
        authHeaderPresent: Boolean(providedSecret),
        configuredSecretLength: expectedSecret.length,
        receivedHeaderLength: providedSecret.length
      });
      return new Response("Unauthorized", { status: 401 });
    }

    let update;
    try {
      update = await request.json();
    } catch {
      return new Response("Invalid JSON", { status: 400 });
    }

    try {
      if (update.message) await handleMessage(update.message, env);
      return json({ ok: true });
    } catch (error) {
      console.error("Update handling failed:", error?.stack || error);
      // A non-2xx response lets Telegram retry the update instead of silently losing it.
      return json({ ok: false, error: "Update handling failed" }, 500);
    }
  }
};

function normalizeSecret(value) {
  return typeof value === "string" ? value.trim() : "";
}


async function handleVkNotify(request, env) {
  const providedSecret = request.headers.get(VK_NOTIFY_HEADER) || "";
  if (!env.VK_BRIDGE_SECRET || providedSecret !== env.VK_BRIDGE_SECRET) {
    return new Response("Unauthorized", { status: 401 });
  }

  let payload;
  try {
    payload = await request.json();
  } catch {
    return json({ ok: false, error: "Invalid JSON" }, 400);
  }

  if (String(payload.chat_id) !== String(env.ADMIN_CHAT_ID)) {
    return json({ ok: false, error: "Invalid destination" }, 403);
  }

  try {
    const notice = await send(env, env.ADMIN_CHAT_ID, String(payload.text || "Новое обращение STUDIUM"));
    const messageIds = [notice.message_id];

    const photoUrls = Array.isArray(payload.photo_urls) ? payload.photo_urls.slice(0, 5) : [];
    for (const photoUrl of photoUrls) {
      if (typeof photoUrl !== "string" || !/^https:\/\//i.test(photoUrl)) continue;
      try {
        const photo = await telegram(env, "sendPhoto", {
          chat_id: env.ADMIN_CHAT_ID,
          photo: photoUrl,
          caption: "Вложение из обращения VK"
        });
        messageIds.push(photo.message_id);
      } catch (error) {
        console.warn("Could not send VK photo to Telegram:", error?.message || error);
      }
    }

    return json({ ok: true, message_ids: messageIds });
  } catch (error) {
    console.error("VK notification delivery failed:", error?.stack || error);
    return json({ ok: false, error: "Telegram notification failed" }, 502);
  }
}

async function forwardVkReply(message, env) {
  const replyText = String(message.text || message.caption || "").trim();
  if (!replyText) {
    return send(env, message.chat.id, "Пока отвечай на обращения VK текстовым сообщением через Reply.");
  }

  if (!env.VK_BRIDGE_SECRET) {
    return send(env, message.chat.id, "Связь с VK пока не настроена: отсутствует секрет моста.");
  }

  try {
    const response = await fetch(VK_BRIDGE_URL, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        [VK_NOTIFY_HEADER]: env.VK_BRIDGE_SECRET
      },
      body: JSON.stringify({
        admin_chat_id: message.chat.id,
        reply_to_message_id: message.reply_to_message.message_id,
        text: replyText
      })
    });
    const result = await response.json();
    if (!response.ok || !result.ok) {
      console.error("VK reply bridge failed:", result);
      return send(env, message.chat.id, "Не удалось отправить ответ в VK. Проверь уведомление и попробуй ещё раз.");
    }
    return send(env, message.chat.id, "✅ Ответ отправлен пользователю VK.");
  } catch (error) {
    console.error("VK reply bridge request failed:", error?.stack || error);
    return send(env, message.chat.id, "Не удалось связаться с VK. Попробуй ещё раз позже.");
  }
}

async function handleVkConfirmation(request) {
  let event;
  try {
    event = await request.json();
  } catch {
    return new Response("Invalid JSON", { status: 400 });
  }

  if (event.type === "confirmation") {
    if (Number(event.group_id) !== VK_GROUP_ID) {
      return new Response("Forbidden", { status: 403 });
    }
    return new Response(VK_CONFIRMATION_CODE, {
      status: 200,
      headers: { "content-type": "text/plain; charset=utf-8" }
    });
  }

  // Message processing will be enabled after VK credentials and admin routing are configured.
  return new Response("ok", {
    status: 200,
    headers: { "content-type": "text/plain; charset=utf-8" }
  });
}

async function handleMessage(m, env) {
  if (!m.chat?.id || !m.from) return;
  if (String(m.chat.id) === String(env.ADMIN_CHAT_ID)) return handleAdmin(m, env);
  return handleUser(m, env);
}

async function handleUser(m, env) {
  const u = m.from;
  await env.DB.prepare(`INSERT INTO users (telegram_user_id, username, first_name, last_name, updated_at)
    VALUES (?, ?, ?, ?, datetime('now'))
    ON CONFLICT(telegram_user_id) DO UPDATE SET username=excluded.username,
    first_name=excluded.first_name, last_name=excluded.last_name, updated_at=datetime('now')`)
    .bind(u.id, u.username || null, u.first_name || null, u.last_name || null).run();

  if (m.text === "/start") {
    return send(env, m.chat.id, "Здравствуйте! Это поддержка STUDIUM. Отправьте описание проблемы или скриншот бага. После вашего обращения администрация ответит вам как можно скорее.");
  }

  const conv = await openConversation(env, u.id);
  const type = contentType(m);
  await env.DB.prepare(`INSERT INTO messages (conversation_id, sender_type, telegram_message_id, content_type, text_content, file_id)
    VALUES (?, 'user', ?, ?, ?, ?)`)
    .bind(conv.id, m.message_id, type, m.text || m.caption || null, fileId(m)).run();

  const name = [u.first_name, u.last_name].filter(Boolean).join(" ") || "Без имени";
  const typeLabels = {
    text: "текст",
    photo: "фото",
    video: "видео",
    document: "документ",
    voice: "голосовое сообщение",
    audio: "аудио",
    animation: "анимация",
    video_note: "видеосообщение",
    sticker: "стикер",
    location: "геопозиция",
    other: "сообщение"
  };
  const description = m.text || m.caption || "";
  const caption = [
    "🆕 Новое обращение STUDIUM",
    "Обращение #" + conv.id,
    "От: " + name + (u.username ? " (@" + u.username + ")" : ""),
    "Telegram ID: " + u.id,
    "Тип: " + (typeLabels[type] || type),
    description ? "Описание: " + description : ""
  ].filter(Boolean).join("\n");

  const notice = await send(env, env.ADMIN_CHAT_ID, caption);
  await route(env, notice.message_id, u.id, conv.id, m.message_id);
  const forwarded = await telegram(env, "forwardMessage", { chat_id: env.ADMIN_CHAT_ID, from_chat_id: m.chat.id, message_id: m.message_id });
  await route(env, forwarded.message_id, u.id, conv.id, m.message_id);
  await send(env, m.chat.id, "✅ Ваше обращение отправлено, ожидайте ответа.");
}

async function handleAdmin(m, env) {
  if (m.text === "/start" && !m.reply_to_message) {
    return send(env, m.chat.id, "Панель администратора STUDIUM Support готова. Чтобы ответить пользователю, используйте Reply на уведомлении или пересланном сообщении.");
  }
  if (!m.reply_to_message) return;
  const r = await env.DB.prepare("SELECT user_id, conversation_id FROM message_routes WHERE admin_chat_id=? AND admin_message_id=?")
    .bind(String(m.chat.id), m.reply_to_message.message_id).first();
  if (!r) return forwardVkReply(m, env);

  const sent = await telegram(env, "copyMessage", { chat_id: r.user_id, from_chat_id: m.chat.id, message_id: m.message_id });
  await env.DB.prepare(`INSERT INTO messages (conversation_id, sender_type, telegram_message_id, content_type, text_content, file_id)
    VALUES (?, 'admin', ?, ?, ?, ?)`)
    .bind(r.conversation_id, sent.message_id, contentType(m), m.text || m.caption || null, fileId(m)).run();
  await send(env, m.chat.id, "✅ Ответ отправлен пользователю (обращение #" + r.conversation_id + ").");
}

async function openConversation(env, userId) {
  const row = await env.DB.prepare("SELECT id FROM conversations WHERE user_id=? AND status='open' ORDER BY id DESC LIMIT 1").bind(userId).first();
  if (row) return row;
  const created = await env.DB.prepare("INSERT INTO conversations (user_id) VALUES (?)").bind(userId).run();
  return { id: created.meta.last_row_id };
}
async function route(env, adminMessageId, userId, conversationId, originalMessageId) {
  await env.DB.prepare(`INSERT OR REPLACE INTO message_routes (admin_chat_id, admin_message_id, user_id, conversation_id, original_message_id)
    VALUES (?, ?, ?, ?, ?)`).bind(String(env.ADMIN_CHAT_ID), adminMessageId, userId, conversationId, originalMessageId).run();
}
function contentType(m) {
  for (const k of ["photo","video","document","voice","audio","animation","video_note","sticker","location"]) if (m[k]) return k;
  return m.text ? "text" : "other";
}
function fileId(m) {
  if (m.photo?.length) return m.photo.at(-1).file_id;
  for (const k of ["video","document","voice","audio","animation","video_note"]) if (m[k]?.file_id) return m[k].file_id;
  return null;
}
async function telegram(env, method, payload) {
  const res = await fetch(API + "/bot" + env.TELEGRAM_BOT_TOKEN + "/" + method, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(payload)
  });
  const data = await res.json();
  if (!res.ok || !data.ok) throw new Error("Telegram " + method + " failed: " + (data.description || res.status));
  return data.result;
}
function send(env, chatId, text) { return telegram(env, "sendMessage", { chat_id: chatId, text }); }
function json(value, status=200) { return new Response(JSON.stringify(value), { status, headers: { "content-type": "application/json; charset=utf-8" } }); }

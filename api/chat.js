import { neon } from '@neondatabase/serverless';

const connectionString =
  process.env.DATABASE_URL ||
  process.env.POSTGRES_URL ||
  process.env.POSTGRES_URL_NON_POOLING;

const VALID_SENDERS = {
  dad: { name: '명호', emoji: '👨', color: '#2563eb' },
  mom: { name: '현정', emoji: '👩', color: '#e11d48' },
  suin: { name: '수인', emoji: '👦', color: '#059669' },
  eunsu: { name: '은수', emoji: '👧', color: '#d97706' },
  tablet: { name: '거실 태블릿', emoji: '📺', color: '#64748b' }
};

const MAX_MESSAGE_LENGTH = 500;
const MAX_STORED_MESSAGES = 300;
const ALLOWED_REACTION_EMOJIS = ['❤️', '👍', '😂', '😮', '👏'];

let chatSchemaEnsured = false;

function sanitizeReactions(raw) {
  const clean = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return clean;
  }
  for (const emoji of ALLOWED_REACTION_EMOJIS) {
    const list = raw[emoji];
    if (!Array.isArray(list)) continue;
    const uniqueUsers = Array.from(
      new Set(
        list
          .map(u => String(u || '').trim())
          .filter(u => u in VALID_SENDERS)
      )
    );
    if (uniqueUsers.length > 0) {
      clean[emoji] = uniqueUsers;
    }
  }
  return clean;
}

function toggleReactionMap(rawReactions, emoji, userId) {
  const next = sanitizeReactions(rawReactions);
  const current = Array.isArray(next[emoji]) ? [...next[emoji]] : [];
  const idx = current.indexOf(userId);
  if (idx >= 0) {
    current.splice(idx, 1);
  } else {
    current.push(userId);
  }
  if (current.length > 0) {
    next[emoji] = current;
  } else {
    delete next[emoji];
  }
  return next;
}

async function ensureChatTable(sql) {
  if (chatSchemaEnsured) return;
  await sql`
    CREATE TABLE IF NOT EXISTS family_chat_messages (
      id BIGSERIAL PRIMARY KEY,
      sender_id TEXT NOT NULL,
      sender_name TEXT NOT NULL,
      sender_emoji TEXT NOT NULL,
      sender_color TEXT NOT NULL,
      message TEXT NOT NULL,
      reactions JSONB NOT NULL DEFAULT '{}'::jsonb,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `;
  await sql`
    ALTER TABLE family_chat_messages
    ADD COLUMN IF NOT EXISTS reactions JSONB NOT NULL DEFAULT '{}'::jsonb;
  `;
  chatSchemaEnsured = true;
}

export default async function handler(req, res) {
  if (!connectionString) {
    return res.status(500).json({ error: 'Neon DB 환경 변수(DATABASE_URL)가 없습니다.' });
  }

  const sql = neon(connectionString);

  try {
    await ensureChatTable(sql);

    if (req.method === 'GET') {
      const rawLimit = Number(req.query?.limit) || 60;
      const limit = Math.min(100, Math.max(10, Math.floor(rawLimit)));

      const rows = await sql`
        SELECT id, sender_id, sender_name, sender_emoji, sender_color, message, reactions, created_at
        FROM (
          SELECT id, sender_id, sender_name, sender_emoji, sender_color, message, reactions, created_at
          FROM family_chat_messages
          ORDER BY id DESC
          LIMIT ${limit}
        ) recent
        ORDER BY id ASC
      `;

      const messages = rows.map(row => ({
        id: Number(row.id),
        senderId: row.sender_id,
        senderName: row.sender_name,
        senderEmoji: row.sender_emoji,
        senderColor: row.sender_color,
        message: row.message,
        reactions: sanitizeReactions(row.reactions),
        createdAt: row.created_at instanceof Date ? row.created_at.toISOString() : String(row.created_at)
      }));

      res.setHeader('Cache-Control', 'no-store');
      return res.status(200).json({ messages });
    }

    if (req.method === 'POST') {
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      const senderId = String(body.senderId || 'tablet').trim();
      const senderMeta = VALID_SENDERS[senderId] || VALID_SENDERS.tablet;
      const message = String(body.message || '').trim().slice(0, MAX_MESSAGE_LENGTH);

      if (!message) {
        return res.status(400).json({ error: '메시지를 입력해 주세요.' });
      }

      const [inserted] = await sql`
        INSERT INTO family_chat_messages (sender_id, sender_name, sender_emoji, sender_color, message, reactions)
        VALUES (${senderId in VALID_SENDERS ? senderId : 'tablet'}, ${senderMeta.name}, ${senderMeta.emoji}, ${senderMeta.color}, ${message}, '{}'::jsonb)
        RETURNING id, sender_id, sender_name, sender_emoji, sender_color, message, reactions, created_at
      `;

      // 오래된 메시지는 최대 보관 개수를 넘기면 자동 정리
      await sql`
        DELETE FROM family_chat_messages
        WHERE id NOT IN (
          SELECT id FROM family_chat_messages
          ORDER BY id DESC
          LIMIT ${MAX_STORED_MESSAGES}
        )
      `;

      res.setHeader('Cache-Control', 'no-store');
      return res.status(201).json({
        message: {
          id: Number(inserted.id),
          senderId: inserted.sender_id,
          senderName: inserted.sender_name,
          senderEmoji: inserted.sender_emoji,
          senderColor: inserted.sender_color,
          message: inserted.message,
          reactions: sanitizeReactions(inserted.reactions),
          createdAt: inserted.created_at instanceof Date ? inserted.created_at.toISOString() : String(inserted.created_at)
        }
      });
    }

    if (req.method === 'PATCH') {
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      const id = Number(body.id);
      const emoji = String(body.emoji || '').trim();
      const rawUserId = String(body.userId || '').trim();
      const userId = rawUserId in VALID_SENDERS ? rawUserId : '';

      if (!Number.isFinite(id) || id <= 0) {
        return res.status(400).json({ error: '리액션 대상 메시지 ID가 올바르지 않습니다.' });
      }
      if (!ALLOWED_REACTION_EMOJIS.includes(emoji)) {
        return res.status(400).json({ error: '지원하지 않는 리액션 이모지입니다.' });
      }
      if (!userId) {
        return res.status(400).json({ error: '사용자 정보가 올바르지 않습니다.' });
      }

      const [existing] = await sql`
        SELECT id, reactions
        FROM family_chat_messages
        WHERE id = ${id}
        LIMIT 1
      `;

      if (!existing) {
        return res.status(404).json({ error: '메시지를 찾을 수 없습니다.' });
      }

      const nextReactions = toggleReactionMap(existing.reactions, emoji, userId);

      const [updated] = await sql`
        UPDATE family_chat_messages
        SET reactions = ${JSON.stringify(nextReactions)}::jsonb
        WHERE id = ${id}
        RETURNING id, reactions
      `;

      res.setHeader('Cache-Control', 'no-store');
      return res.status(200).json({
        ok: true,
        id: Number(updated.id),
        reactions: sanitizeReactions(updated.reactions)
      });
    }

    if (req.method === 'DELETE') {
      const id = Number(req.query?.id || req.body?.id);
      if (!Number.isFinite(id) || id <= 0) {
        return res.status(400).json({ error: '삭제할 메시지 ID가 올바르지 않습니다.' });
      }
      await sql`DELETE FROM family_chat_messages WHERE id = ${id}`;
      return res.status(200).json({ ok: true });
    }

    res.setHeader('Allow', 'GET, POST, PATCH, DELETE');
    return res.status(405).json({ error: 'Method not allowed' });
  } catch (error) {
    return res.status(500).json({ error: error.message });
  }
}

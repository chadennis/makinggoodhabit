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

export default async function handler(req, res) {
  if (!connectionString) {
    return res.status(500).json({ error: 'Neon DB 환경 변수(DATABASE_URL)가 없습니다.' });
  }

  const sql = neon(connectionString);

  try {
    await sql`
      CREATE TABLE IF NOT EXISTS family_chat_messages (
        id BIGSERIAL PRIMARY KEY,
        sender_id TEXT NOT NULL,
        sender_name TEXT NOT NULL,
        sender_emoji TEXT NOT NULL,
        sender_color TEXT NOT NULL,
        message TEXT NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `;

    if (req.method === 'GET') {
      const rawLimit = Number(req.query?.limit) || 60;
      const limit = Math.min(100, Math.max(10, Math.floor(rawLimit)));

      const rows = await sql`
        SELECT id, sender_id, sender_name, sender_emoji, sender_color, message, created_at
        FROM (
          SELECT id, sender_id, sender_name, sender_emoji, sender_color, message, created_at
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
        INSERT INTO family_chat_messages (sender_id, sender_name, sender_emoji, sender_color, message)
        VALUES (${senderId in VALID_SENDERS ? senderId : 'tablet'}, ${senderMeta.name}, ${senderMeta.emoji}, ${senderMeta.color}, ${message})
        RETURNING id, sender_id, sender_name, sender_emoji, sender_color, message, created_at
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

      return res.status(201).json({
        message: {
          id: Number(inserted.id),
          senderId: inserted.sender_id,
          senderName: inserted.sender_name,
          senderEmoji: inserted.sender_emoji,
          senderColor: inserted.sender_color,
          message: inserted.message,
          createdAt: inserted.created_at instanceof Date ? inserted.created_at.toISOString() : String(inserted.created_at)
        }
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

    res.setHeader('Allow', 'GET, POST, DELETE');
    return res.status(405).json({ error: 'Method not allowed' });
  } catch (error) {
    return res.status(500).json({ error: error.message });
  }
}

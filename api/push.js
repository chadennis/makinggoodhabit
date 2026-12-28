import { neon } from '@neondatabase/serverless';
import webpush from 'web-push';

const connectionString =
  process.env.DATABASE_URL ||
  process.env.POSTGRES_URL ||
  process.env.POSTGRES_URL_NON_POOLING;

function getVapidConfig() {
  const publicKey = String(process.env.VAPID_PUBLIC_KEY || '').trim();
  const privateKey = String(process.env.VAPID_PRIVATE_KEY || '').trim();
  const subject = String(process.env.VAPID_SUBJECT || 'mailto:myeongho.cha@gmail.com').trim();
  const missingEnvVars = [];
  if (!publicKey) missingEnvVars.push('VAPID_PUBLIC_KEY');
  if (!privateKey) missingEnvVars.push('VAPID_PRIVATE_KEY');
  return {
    configured: missingEnvVars.length === 0,
    publicKey,
    privateKey,
    subject,
    missingEnvVars
  };
}

async function ensurePushTable(sql) {
  await sql`
    CREATE TABLE IF NOT EXISTS push_subscriptions (
      endpoint TEXT PRIMARY KEY,
      p256dh TEXT NOT NULL,
      auth TEXT NOT NULL,
      device_name TEXT NOT NULL DEFAULT '가족 기기',
      user_id TEXT NOT NULL DEFAULT '',
      created_at TIMESTAMPTZ DEFAULT NOW(),
      updated_at TIMESTAMPTZ DEFAULT NOW()
    );
  `;
}

function parseJsonBody(rawBody) {
  if (rawBody && typeof rawBody === 'object') return rawBody;
  if (typeof rawBody === 'string') {
    try {
      return JSON.parse(rawBody);
    } catch {
      return null;
    }
  }
  return null;
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0');
  res.setHeader('Pragma', 'no-cache');

  const vapid = getVapidConfig();

  // GET /api/push?action=key — 공개키 및 설정 상태 반환 (미설정 시에도 에러 없이 안전 반환)
  if (req.method === 'GET') {
    const action = String(req.query?.action || 'key');
    if (action !== 'key' && action !== 'status') {
      return res.status(400).json({ ok: false, error: '지원하지 않는 action입니다.' });
    }

    let devices = [];
    if (connectionString) {
      try {
        const sql = neon(connectionString);
        await ensurePushTable(sql);
        const rows = await sql`
          SELECT device_name, user_id, updated_at
          FROM push_subscriptions
          ORDER BY updated_at DESC
          LIMIT 30
        `;
        devices = rows.map(r => ({
          deviceName: r.device_name,
          userId: r.user_id || '',
          updatedAt: r.updated_at
        }));
      } catch {
        devices = [];
      }
    }

    if (!vapid.configured) {
      return res.status(200).json({
        ok: true,
        configured: false,
        publicKey: null,
        missingEnvVars: vapid.missingEnvVars,
        devices,
        message: 'Vercel 환경 변수에 VAPID_PUBLIC_KEY와 VAPID_PRIVATE_KEY를 등록하면 웹 푸시 알림이 활성화됩니다.'
      });
    }

    return res.status(200).json({
      ok: true,
      configured: true,
      publicKey: vapid.publicKey,
      missingEnvVars: [],
      devices
    });
  }

  if (req.method !== 'POST') {
    return res.status(405).json({ ok: false, error: 'Method not allowed' });
  }

  const body = parseJsonBody(req.body);
  if (!body || typeof body !== 'object') {
    return res.status(400).json({ ok: false, error: '잘못된 요청 형식입니다.' });
  }

  const action = String(body.action || '').trim();

  // 환경 변수 미설정 시에도 대시보드 기능이 깨지지 않도록 안전하게 안내 반환
  if (!vapid.configured) {
    return res.status(200).json({
      ok: false,
      configured: false,
      missingEnvVars: vapid.missingEnvVars,
      sent: 0,
      message: 'VAPID 환경 변수(VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY)가 아직 등록되지 않았습니다.'
    });
  }

  if (!connectionString) {
    return res.status(200).json({
      ok: false,
      configured: true,
      sent: 0,
      message: 'Neon DB 환경 변수(DATABASE_URL)가 없어 푸시 구독을 저장할 수 없습니다.'
    });
  }

  const sql = neon(connectionString);

  try {
    await ensurePushTable(sql);

    if (action === 'subscribe') {
      const sub = body.subscription;
      const endpoint = typeof sub?.endpoint === 'string' ? sub.endpoint.trim() : '';
      const p256dh = typeof sub?.keys?.p256dh === 'string' ? sub.keys.p256dh.trim() : '';
      const auth = typeof sub?.keys?.auth === 'string' ? sub.keys.auth.trim() : '';
      if (!endpoint || !p256dh || !auth) {
        return res.status(400).json({ ok: false, error: '유효한 푸시 구독 정보(subscription)가 필요합니다.' });
      }

      const deviceName = String(body.deviceName || '가족 기기').trim().slice(0, 40) || '가족 기기';
      const userId = String(body.userId || '').trim().slice(0, 20);

      await sql`
        INSERT INTO push_subscriptions (endpoint, p256dh, auth, device_name, user_id, updated_at)
        VALUES (${endpoint}, ${p256dh}, ${auth}, ${deviceName}, ${userId}, NOW())
        ON CONFLICT (endpoint) DO UPDATE
        SET p256dh = EXCLUDED.p256dh,
            auth = EXCLUDED.auth,
            device_name = EXCLUDED.device_name,
            user_id = EXCLUDED.user_id,
            updated_at = NOW()
      `;

      return res.status(200).json({
        ok: true,
        configured: true,
        subscribed: true,
        deviceName
      });
    }

    if (action === 'unsubscribe') {
      const endpoint = typeof body.endpoint === 'string' ? body.endpoint.trim() : '';
      if (!endpoint) {
        return res.status(400).json({ ok: false, error: '해제할 endpoint가 필요합니다.' });
      }
      await sql`DELETE FROM push_subscriptions WHERE endpoint = ${endpoint}`;
      return res.status(200).json({ ok: true, unsubscribed: true });
    }

    if (action === 'send') {
      const title = String(body.title || '우리 가족 대시보드').trim().slice(0, 100);
      const messageBody = String(body.body || '').trim().slice(0, 300);
      const url = typeof body.url === 'string' && body.url.startsWith('/') ? body.url : '/';
      const tag = String(body.tag || 'family-dashboard').trim().slice(0, 60);
      const excludeEndpoint = typeof body.excludeEndpoint === 'string' ? body.excludeEndpoint.trim() : '';
      const includeSelf = Boolean(body.includeSelf);

      if (!messageBody) {
        return res.status(400).json({ ok: false, error: '알림 내용(body)을 입력해 주세요.' });
      }

      webpush.setVapidDetails(vapid.subject, vapid.publicKey, vapid.privateKey);

      const rows = await sql`
        SELECT endpoint, p256dh, auth, device_name
        FROM push_subscriptions
      `;

      const targets = rows.filter(r => includeSelf || !excludeEndpoint || r.endpoint !== excludeEndpoint);
      if (targets.length === 0) {
        return res.status(200).json({
          ok: true,
          configured: true,
          sent: 0,
          failed: 0,
          cleaned: 0,
          total: 0,
          message: rows.length === 0
            ? '알림을 구독한 기기가 아직 없습니다.'
            : '알림을 받을 다른 기기가 없습니다.'
        });
      }

      const payload = JSON.stringify({
        title,
        body: messageBody,
        url,
        tag,
        icon: '/icon-192.png',
        badge: '/icon-192.png'
      });

      let sent = 0;
      let failed = 0;
      const expiredEndpoints = [];

      await Promise.allSettled(
        targets.map(async row => {
          const pushSubscription = {
            endpoint: row.endpoint,
            keys: {
              p256dh: row.p256dh,
              auth: row.auth
            }
          };
          try {
            await webpush.sendNotification(pushSubscription, payload, { TTL: 60 * 60 });
            sent += 1;
          } catch (err) {
            failed += 1;
            const status = Number(err?.statusCode);
            if (status === 410 || status === 404) {
              expiredEndpoints.push(row.endpoint);
            }
          }
        })
      );

      // 만료(410/404)된 구독 자동 정리
      if (expiredEndpoints.length > 0) {
        for (const ep of expiredEndpoints) {
          await sql`DELETE FROM push_subscriptions WHERE endpoint = ${ep}`;
        }
      }

      return res.status(200).json({
        ok: true,
        configured: true,
        sent,
        failed,
        cleaned: expiredEndpoints.length,
        total: targets.length
      });
    }

    return res.status(400).json({ ok: false, error: '알 수 없는 action입니다. (subscribe, unsubscribe, send)' });
  } catch (error) {
    return res.status(500).json({ ok: false, error: error.message });
  }
}

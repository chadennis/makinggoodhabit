import { neon } from '@neondatabase/serverless';

const connectionString =
  process.env.DATABASE_URL ||
  process.env.POSTGRES_URL ||
  process.env.POSTGRES_URL_NON_POOLING;

const defaultState = {
  family: [
    { id: 'dad', name: '명호 (아빠)', emoji: '👨', status: '외출 중', eta: '18:30', memo: '운동 후 귀가 예정' },
    { id: 'mom', name: '현정 (엄마)', emoji: '👩', status: '집', eta: '-', memo: '작업 중' },
    { id: 'suin', name: '수인', emoji: '👦', status: '학교/학원', eta: '17:00', memo: '수영 수업 후' },
    { id: 'eunsu', name: '은수', emoji: '👧', status: '유치원/집', eta: '16:00', memo: '' }
  ],
  activeKid: 'suin',
  kids: {
    suin: {
      name: '수인',
      stars: 12,
      habits: [
        { id: 's1', title: '양치질 꼼꼼히 하기', done: false },
        { id: 's2', title: '구몬 숙제 끝내기', done: false },
        { id: 's3', title: '책 20분 읽기', done: false },
        { id: 's4', title: '스스로 가방 정리', done: false }
      ]
    },
    eunsu: {
      name: '은수',
      stars: 9,
      habits: [
        { id: 'e1', title: '장난감 스스로 정리', done: false },
        { id: 'e2', title: '양치질 잘 하기', done: false },
        { id: 'e3', title: '밥 골고루 먹기', done: false }
      ]
    }
  }
};

export default async function handler(req, res) {
  if (!connectionString) {
    return res.status(500).json({ error: 'Neon DB 환경 변수(DATABASE_URL)가 없습니다.' });
  }

  const sql = neon(connectionString);

  try {
    // 테이블이 없으면 자동 생성
    await sql`
      CREATE TABLE IF NOT EXISTS family_dashboard_state (
        id TEXT PRIMARY KEY,
        data JSONB NOT NULL,
        updated_at TIMESTAMPTZ DEFAULT NOW()
      );
    `;

    if (req.method === 'GET') {
      const rows = await sql`SELECT data FROM family_dashboard_state WHERE id = 'main'`;
      if (rows.length === 0) {
        await sql`
          INSERT INTO family_dashboard_state (id, data)
          VALUES ('main', ${JSON.stringify(defaultState)}::jsonb)
          ON CONFLICT (id) DO NOTHING
        `;
        return res.status(200).json(defaultState);
      }
      return res.status(200).json(rows[0].data);
    }

    if (req.method === 'POST') {
      const nextState = req.body;
      await sql`
        INSERT INTO family_dashboard_state (id, data, updated_at)
        VALUES ('main', ${JSON.stringify(nextState)}::jsonb, NOW())
        ON CONFLICT (id) DO UPDATE
        SET data = EXCLUDED.data, updated_at = NOW()
      `;
      return res.status(200).json({ ok: true });
    }

    return res.status(405).json({ error: 'Method not allowed' });
  } catch (error) {
    return res.status(500).json({ error: error.message });
  }
}

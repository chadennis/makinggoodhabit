import { neon } from '@neondatabase/serverless';

const connectionString =
  process.env.DATABASE_URL ||
  process.env.POSTGRES_URL ||
  process.env.POSTGRES_URL_NON_POOLING;

function getKstDateKey(date = new Date()) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Seoul',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).formatToParts(date);
  const map = Object.fromEntries(parts.map(p => [p.type, p.value]));
  return `${map.year}-${map.month}-${map.day}`;
}

const defaultRewards = [
  { id: 'r1', title: '게임 30분', cost: 5 },
  { id: 'r2', title: '간식 고르기', cost: 3 },
  { id: 'r3', title: '늦게 자기', cost: 8 }
];

function createDefaultState(todayKey = getKstDateKey()) {
  return {
    lastResetDate: todayKey,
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
    },
    rewards: defaultRewards.map(item => ({ ...item })),
    rewardLogs: []
  };
}

function applyDailyReset(rawState, updatedAt, todayKey) {
  const state = rawState && typeof rawState === 'object'
    ? JSON.parse(JSON.stringify(rawState))
    : createDefaultState(todayKey);
  let changed = false;

  if (!Array.isArray(state.rewards)) {
    state.rewards = defaultRewards.map(item => ({ ...item }));
    changed = true;
  }
  if (!Array.isArray(state.rewardLogs)) {
    state.rewardLogs = [];
    changed = true;
  }

  const effectiveLastDate =
    typeof state.lastResetDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(state.lastResetDate)
      ? state.lastResetDate
      : (updatedAt ? getKstDateKey(new Date(updatedAt)) : todayKey);

  if (effectiveLastDate < todayKey) {
    if (state.kids && typeof state.kids === 'object') {
      Object.values(state.kids).forEach(kid => {
        if (kid && Array.isArray(kid.habits)) {
          kid.habits.forEach(habit => {
            if (habit && habit.done) {
              habit.done = false;
            }
          });
        }
      });
    }
    state.lastResetDate = todayKey;
    changed = true;
  } else if (state.lastResetDate !== effectiveLastDate) {
    state.lastResetDate = effectiveLastDate;
    changed = true;
  }

  return { state, changed };
}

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
      const todayKey = getKstDateKey();
      const rows = await sql`SELECT data, updated_at FROM family_dashboard_state WHERE id = 'main'`;
      if (rows.length === 0) {
        const initialState = createDefaultState(todayKey);
        await sql`
          INSERT INTO family_dashboard_state (id, data)
          VALUES ('main', ${JSON.stringify(initialState)}::jsonb)
          ON CONFLICT (id) DO NOTHING
        `;
        return res.status(200).json(initialState);
      }

      const { state, changed } = applyDailyReset(rows[0].data, rows[0].updated_at, todayKey);
      if (changed) {
        await sql`
          UPDATE family_dashboard_state
          SET data = ${JSON.stringify(state)}::jsonb, updated_at = NOW()
          WHERE id = 'main'
        `;
      }
      return res.status(200).json(state);
    }

    if (req.method === 'POST') {
      const nextState = req.body;
      if (!nextState || typeof nextState !== 'object') {
        return res.status(400).json({ error: '잘못된 요청 데이터입니다.' });
      }
      if (!nextState.lastResetDate) {
        nextState.lastResetDate = getKstDateKey();
      }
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

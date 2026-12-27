import { neon } from '@neondatabase/serverless';

const connectionString =
  process.env.DATABASE_URL ||
  process.env.POSTGRES_URL ||
  process.env.POSTGRES_URL_NON_POOLING;

const SCHEMA_VERSION = 2;
const CLOCK_LOCATIONS = ['집', '회사/작업', '학교/학원', '운동/수영', '이동 중', '외출 중'];

function getKstDateInfo(date = new Date()) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Seoul',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    weekday: 'short'
  }).formatToParts(date);
  const map = Object.fromEntries(parts.map(p => [p.type, p.value]));
  return {
    dateKey: `${map.year}-${map.month}-${map.day}`,
    weekday: map.weekday,
    isSunday: map.weekday === 'Sun'
  };
}

function getPreviousRoutineDateKey(dateKey) {
  const [y, m, d] = dateKey.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d - 1, 12, 0, 0));
  if (dt.getUTCDay() === 0) {
    dt.setUTCDate(dt.getUTCDate() - 1);
  }
  const yy = dt.getUTCFullYear();
  const mm = String(dt.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(dt.getUTCDate()).padStart(2, '0');
  return `${yy}-${mm}-${dd}`;
}

function isStreakStillAlive(lastCompletedDate, todayKey) {
  if (typeof lastCompletedDate !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(lastCompletedDate)) {
    return false;
  }
  if (lastCompletedDate === todayKey) return true;
  return lastCompletedDate === getPreviousRoutineDateKey(todayKey);
}

function mapLegacyLocation(rawLocation, rawStatus) {
  const candidate = String(rawLocation || rawStatus || '').trim();
  if (CLOCK_LOCATIONS.includes(candidate)) return candidate;
  if (candidate.includes('집') || candidate.includes('도착')) return '집';
  if (candidate.includes('회사') || candidate.includes('작업') || candidate.includes('근무')) return '회사/작업';
  if (candidate.includes('학교') || candidate.includes('학원') || candidate.includes('유치원')) return '학교/학원';
  if (candidate.includes('운동') || candidate.includes('수영')) return '운동/수영';
  if (candidate.includes('이동') || candidate.includes('귀가')) return '이동 중';
  return '외출 중';
}

function createDefaultFamily() {
  return [
    { id: 'dad', name: '명호 (아빠)', shortName: '명호', initial: '명', emoji: '👨', color: '#2563eb', location: '회사/작업', eta: '18:30', memo: '' },
    { id: 'mom', name: '현정 (엄마)', shortName: '현정', initial: '현', emoji: '👩', color: '#e11d48', location: '집', eta: '', memo: '' },
    { id: 'suin', name: '수인', shortName: '수인', initial: '수', emoji: '👦', color: '#059669', location: '학교/학원', eta: '17:00', memo: '' },
    { id: 'eunsu', name: '은수', shortName: '은수', initial: '은', emoji: '👧', color: '#d97706', location: '집', eta: '16:00', memo: '' }
  ];
}

function createDefaultKids() {
  return {
    suin: {
      name: '수인',
      streak: 0,
      lastCompletedDate: null,
      prevCompletedDate: null,
      habits: [
        { id: 's1', title: '구몬한자 5장', done: false },
        { id: 's2', title: '영단어 DAY 1', done: false },
        { id: 's3', title: '수학문제집 1장', done: false },
        { id: 's4', title: '책 읽기', done: false }
      ]
    },
    eunsu: {
      name: '은수',
      streak: 0,
      lastCompletedDate: null,
      prevCompletedDate: null,
      habits: [
        { id: 'e1', title: '책 읽기', done: false }
      ]
    }
  };
}

function createDefaultState(todayKey = getKstDateInfo().dateKey) {
  return {
    schemaVersion: SCHEMA_VERSION,
    lastResetDate: todayKey,
    family: createDefaultFamily(),
    activeKid: 'suin',
    kids: createDefaultKids()
  };
}

function sanitizeAndApplyDailyReset(rawState, updatedAt, todayKey) {
  if (!rawState || typeof rawState !== 'object') {
    return { state: createDefaultState(todayKey), changed: true };
  }

  const state = JSON.parse(JSON.stringify(rawState));
  let changed = false;

  const isLegacySchema = Number(state.schemaVersion) !== SCHEMA_VERSION;

  // Remove deprecated star/reward fields
  if ('rewards' in state) {
    delete state.rewards;
    changed = true;
  }
  if ('rewardLogs' in state) {
    delete state.rewardLogs;
    changed = true;
  }

  // Normalize family members for Weasley clock 6 locations
  const defaultFamily = createDefaultFamily();
  const existingById = new Map(
    Array.isArray(state.family) ? state.family.map(m => [m.id, m]) : []
  );
  const normalizedFamily = defaultFamily.map(def => {
    const prev = existingById.get(def.id);
    if (!prev) {
      changed = true;
      return { ...def };
    }
    const location = mapLegacyLocation(prev.location, prev.status);
    const eta = typeof prev.eta === 'string' && prev.eta !== '-' ? prev.eta : '';
    const memo = typeof prev.memo === 'string' ? prev.memo : '';
    const updatedBy = typeof prev.updatedBy === 'string' ? prev.updatedBy.slice(0, 20) : '';
    const updatedAt = typeof prev.updatedAt === 'string' ? prev.updatedAt.slice(0, 40) : '';
    if (
      prev.location !== location ||
      prev.color !== def.color ||
      prev.shortName !== def.shortName ||
      prev.initial !== def.initial ||
      'status' in prev
    ) {
      changed = true;
    }
    return {
      id: def.id,
      name: prev.name || def.name,
      shortName: def.shortName,
      initial: def.initial,
      emoji: prev.emoji || def.emoji,
      color: def.color,
      location,
      eta,
      memo,
      updatedBy,
      updatedAt
    };
  });
  state.family = normalizedFamily;

  // Normalize kids & migrate v1 defaults cleanly to v2 Mon-Sat routines
  const defaultKids = createDefaultKids();
  if (isLegacySchema || !state.kids || typeof state.kids !== 'object') {
    state.kids = defaultKids;
    changed = true;
  } else {
    for (const [kidKey, defKid] of Object.entries(defaultKids)) {
      const existingKid = state.kids[kidKey];
      if (!existingKid || typeof existingKid !== 'object') {
        state.kids[kidKey] = defKid;
        changed = true;
        continue;
      }
      if ('stars' in existingKid) {
        delete existingKid.stars;
        changed = true;
      }
      if (!Array.isArray(existingKid.habits)) {
        existingKid.habits = defKid.habits;
        changed = true;
      }
      if (typeof existingKid.streak !== 'number' || !Number.isFinite(existingKid.streak) || existingKid.streak < 0) {
        existingKid.streak = 0;
        changed = true;
      }
      if (existingKid.lastCompletedDate === undefined) {
        existingKid.lastCompletedDate = null;
        changed = true;
      }
      if (existingKid.prevCompletedDate === undefined) {
        existingKid.prevCompletedDate = null;
        changed = true;
      }
    }
  }

  if (!state.activeKid || !state.kids[state.activeKid]) {
    state.activeKid = 'suin';
    changed = true;
  }

  if (isLegacySchema) {
    state.schemaVersion = SCHEMA_VERSION;
    changed = true;
  }

  // Daily KST reset for habit done states & streak liveness check (Sunday skipped)
  const effectiveLastDate =
    typeof state.lastResetDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(state.lastResetDate)
      ? state.lastResetDate
      : (updatedAt ? getKstDateInfo(new Date(updatedAt)).dateKey : todayKey);

  if (effectiveLastDate < todayKey) {
    Object.values(state.kids).forEach(kid => {
      if (kid && Array.isArray(kid.habits)) {
        kid.habits.forEach(habit => {
          if (habit && habit.done) {
            habit.done = false;
          }
        });
      }
      kid.prevCompletedDate = null;
      if (!isStreakStillAlive(kid.lastCompletedDate, todayKey)) {
        kid.streak = 0;
      }
    });
    state.lastResetDate = todayKey;
    changed = true;
  } else {
    if (state.lastResetDate !== effectiveLastDate) {
      state.lastResetDate = effectiveLastDate;
      changed = true;
    }
    Object.values(state.kids).forEach(kid => {
      if (kid && kid.streak > 0 && !isStreakStillAlive(kid.lastCompletedDate, todayKey)) {
        kid.streak = 0;
        changed = true;
      }
    });
  }

  return { state, changed };
}

export default async function handler(req, res) {
  if (!connectionString) {
    return res.status(500).json({ error: 'Neon DB 환경 변수(DATABASE_URL)가 없습니다.' });
  }

  const sql = neon(connectionString);

  try {
    await sql`
      CREATE TABLE IF NOT EXISTS family_dashboard_state (
        id TEXT PRIMARY KEY,
        data JSONB NOT NULL,
        updated_at TIMESTAMPTZ DEFAULT NOW()
      );
    `;

    const todayKey = getKstDateInfo().dateKey;

    if (req.method === 'GET') {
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

      const { state, changed } = sanitizeAndApplyDailyReset(rows[0].data, rows[0].updated_at, todayKey);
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
      const incoming = req.body;
      if (!incoming || typeof incoming !== 'object') {
        return res.status(400).json({ error: '잘못된 요청 데이터입니다.' });
      }
      const { state: cleanState } = sanitizeAndApplyDailyReset(incoming, null, todayKey);
      await sql`
        INSERT INTO family_dashboard_state (id, data, updated_at)
        VALUES ('main', ${JSON.stringify(cleanState)}::jsonb, NOW())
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

import { neon } from '@neondatabase/serverless';

const connectionString =
  process.env.DATABASE_URL ||
  process.env.POSTGRES_URL ||
  process.env.POSTGRES_URL_NON_POOLING;

const SCHEMA_VERSION = 2;
const KST_OFFSET_MS = 9 * 60 * 60 * 1000;
const CLOCK_LOCATIONS = ['집', '회사/작업', '학교/학원', '어린이집', '운동/수영', '이동 중', '외출 중', '여행/캠핑'];
const ALL_ROUTINE_DAYS = [1, 2, 3, 4, 5, 6]; // 월(1)~토(6)

function getKstDateInfo(date = new Date()) {
  const safeDate = date instanceof Date && !Number.isNaN(date.getTime()) ? date : new Date();
  const kst = new Date(safeDate.getTime() + KST_OFFSET_MS);
  const year = kst.getUTCFullYear();
  const month = String(kst.getUTCMonth() + 1).padStart(2, '0');
  const day = String(kst.getUTCDate()).padStart(2, '0');
  const dayOfWeek = kst.getUTCDay(); // 0=Sun, 1=Mon, ..., 6=Sat
  const weekdays = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  return {
    dateKey: `${year}-${month}-${day}`,
    weekday: weekdays[dayOfWeek],
    dayOfWeek,
    isSunday: dayOfWeek === 0
  };
}

function sanitizeHabitDays(rawDays) {
  if (!Array.isArray(rawDays)) return [...ALL_ROUTINE_DAYS];
  const unique = Array.from(
    new Set(
      rawDays
        .map(d => Number(d))
        .filter(d => Number.isInteger(d) && d >= 1 && d <= 6)
    )
  ).sort((a, b) => a - b);
  return unique.length > 0 ? unique : [...ALL_ROUTINE_DAYS];
}

function hasHabitsOnDay(habits, dayOfWeek) {
  if (dayOfWeek === 0) return false;
  if (!Array.isArray(habits) || habits.length === 0) return true;
  return habits.some(h => sanitizeHabitDays(h?.days).includes(dayOfWeek));
}

function sanitizePackingTips(rawTips) {
  if (!Array.isArray(rawTips)) return [];
  const cleaned = [];
  for (const item of rawTips) {
    if (cleaned.length >= 7) break;
    if (typeof item === 'string') {
      const text = item.trim().slice(0, 120);
      if (text) cleaned.push({ text, checked: false });
    } else if (item && typeof item === 'object' && typeof item.text === 'string') {
      const text = item.text.trim().slice(0, 120);
      if (text) cleaned.push({ text, checked: Boolean(item.checked) });
    }
  }
  return cleaned;
}

function createDefaultTravelMode() {
  return {
    enabled: false,
    destination: '',
    startDate: '',
    endDate: '',
    lat: null,
    lon: null,
    packingTips: []
  };
}

function sanitizeTravelMode(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return createDefaultTravelMode();
  }
  const enabled = Boolean(raw.enabled);
  const destination = typeof raw.destination === 'string' ? raw.destination.trim().slice(0, 40) : '';
  const startDate = typeof raw.startDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(raw.startDate)
    ? raw.startDate
    : '';
  const endDate = typeof raw.endDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(raw.endDate)
    ? raw.endDate
    : '';
  const hasLat = raw.lat !== null && raw.lat !== undefined && raw.lat !== '';
  const parsedLat = hasLat ? Number(raw.lat) : NaN;
  const lat = Number.isFinite(parsedLat) && parsedLat >= -90 && parsedLat <= 90
    ? Math.round(parsedLat * 10000) / 10000
    : null;
  const hasLon = raw.lon !== null && raw.lon !== undefined && raw.lon !== '';
  const parsedLon = hasLon ? Number(raw.lon) : NaN;
  const lon = Number.isFinite(parsedLon) && parsedLon >= -180 && parsedLon <= 180
    ? Math.round(parsedLon * 10000) / 10000
    : null;
  const packingTips = sanitizePackingTips(raw.packingTips);
  return { enabled, destination, startDate, endDate, lat, lon, packingTips };
}

function createDefaultBriefingCache() {
  return { date: '', text: '' };
}

function sanitizeBriefingCache(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return createDefaultBriefingCache();
  }
  const date = typeof raw.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(raw.date)
    ? raw.date
    : '';
  const text = typeof raw.text === 'string' ? raw.text.trim().slice(0, 320) : '';
  return { date, text };
}

function isDateInTravelMode(dateKey, travelMode) {
  if (!travelMode || travelMode.enabled !== true) return false;
  if (typeof dateKey !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(dateKey)) return false;
  if (typeof travelMode.startDate !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(travelMode.startDate)) return false;
  if (typeof travelMode.endDate !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(travelMode.endDate)) return false;
  if (travelMode.startDate > travelMode.endDate) return false;
  return dateKey >= travelMode.startDate && dateKey <= travelMode.endDate;
}

function getPreviousRoutineDateKey(dateKey, habits = null, travelMode = null) {
  const [y, m, d] = dateKey.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d - 1, 12, 0, 0));
  for (let step = 0; step < 60; step += 1) {
    const yy = dt.getUTCFullYear();
    const mm = String(dt.getUTCMonth() + 1).padStart(2, '0');
    const dd = String(dt.getUTCDate()).padStart(2, '0');
    const stepKey = `${yy}-${mm}-${dd}`;
    const dow = dt.getUTCDay();
    if (
      dow !== 0 &&
      !isDateInTravelMode(stepKey, travelMode) &&
      (!Array.isArray(habits) || habits.length === 0 || hasHabitsOnDay(habits, dow))
    ) {
      return stepKey;
    }
    dt.setUTCDate(dt.getUTCDate() - 1);
  }
  const yy = dt.getUTCFullYear();
  const mm = String(dt.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(dt.getUTCDate()).padStart(2, '0');
  return `${yy}-${mm}-${dd}`;
}

function isStreakStillAlive(lastCompletedDate, todayKey, habits = null, travelMode = null) {
  if (typeof lastCompletedDate !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(lastCompletedDate)) {
    return false;
  }
  if (lastCompletedDate === todayKey) return true;
  if (lastCompletedDate > todayKey) return false;
  const prevRoutineKey = getPreviousRoutineDateKey(todayKey, habits, travelMode);
  return lastCompletedDate >= prevRoutineKey;
}

function mapLegacyLocation(rawLocation, rawStatus) {
  const candidate = String(rawLocation || rawStatus || '').trim();
  if (CLOCK_LOCATIONS.includes(candidate)) return candidate;
  if (candidate.includes('집') || candidate.includes('도착')) return '집';
  if (candidate.includes('어린이집') || candidate.includes('등원') || candidate.includes('유치원')) return '어린이집';
  if (candidate.includes('캠핑') || candidate.includes('여행') || candidate.includes('나들이')) return '여행/캠핑';
  if (candidate.includes('회사') || candidate.includes('작업') || candidate.includes('근무')) return '회사/작업';
  if (candidate.includes('운동') || candidate.includes('수영') || candidate.includes('러닝') || candidate.includes('야구') || candidate.includes('축구') || candidate.includes('태권도')) return '운동/수영';
  if (candidate.includes('학교') || candidate.includes('학원') || candidate.includes('방과후') || candidate.includes('돌봄') || candidate.includes('구몬')) return '학교/학원';
  if (candidate.includes('이동') || candidate.includes('귀가')) return '이동 중';
  return '외출 중';
}

const MAX_PHOTO_DATA_URL_LENGTH = 48000;

function sanitizePhotoDataUrl(raw) {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > MAX_PHOTO_DATA_URL_LENGTH) return '';
  if (!/^data:image\/(?:jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(trimmed)) return '';
  return trimmed;
}

function sanitizeGender(raw, fallback = 'male') {
  if (raw === 'male' || raw === 'female') return raw;
  return fallback === 'female' ? 'female' : 'male';
}

function sanitizeIsoDate(raw, fallback = '') {
  if (typeof raw === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(raw.trim())) {
    return raw.trim();
  }
  return fallback;
}

function createDefaultAnniversaries() {
  return [
    { id: 'wedding', title: '결혼기념일', date: '2016-01-09', icon: '💍' }
  ];
}

function sanitizeAnniversaries(raw) {
  if (raw === undefined || raw === null) {
    return createDefaultAnniversaries();
  }
  if (!Array.isArray(raw)) {
    return createDefaultAnniversaries();
  }
  const cleaned = [];
  const seenIds = new Set();
  for (let i = 0; i < raw.length && cleaned.length < 20; i += 1) {
    const item = raw[i];
    if (!item || typeof item !== 'object') continue;
    const title = typeof item.title === 'string' ? item.title.trim().slice(0, 40) : '';
    const date = sanitizeIsoDate(item.date, '');
    if (!title || !date) continue;
    let id = typeof item.id === 'string' && item.id.trim()
      ? item.id.trim().replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 40)
      : `ann_${i + 1}`;
    if (!id || seenIds.has(id)) {
      id = `ann_${i + 1}_${cleaned.length}`;
    }
    seenIds.add(id);
    const icon = typeof item.icon === 'string' && item.icon.trim()
      ? item.icon.trim().slice(0, 8)
      : '🎉';
    cleaned.push({ id, title, date, icon });
  }
  return cleaned;
}

function createDefaultFamily() {
  return [
    { id: 'dad', name: '명호 (아빠)', shortName: '명호', emoji: '👨', color: '#2563eb', gender: 'male', birthday: '1987-03-05', photo: '', location: '회사/작업', eta: '18:30', memo: '', updatedBy: '', updatedAt: '', manualOverride: null },
    { id: 'mom', name: '현정 (엄마)', shortName: '현정', emoji: '👩', color: '#e11d48', gender: 'female', birthday: '1983-08-28', photo: '', location: '집', eta: '', memo: '', updatedBy: '', updatedAt: '', manualOverride: null },
    { id: 'suin', name: '수인', shortName: '수인', emoji: '👦', color: '#059669', gender: 'male', birthday: '2017-08-22', photo: '', location: '학교/학원', eta: '17:00', memo: '', updatedBy: '', updatedAt: '', manualOverride: null },
    { id: 'eunsu', name: '은수', shortName: '은수', emoji: '👧', color: '#d97706', gender: 'female', birthday: '2021-03-31', photo: '', location: '집', eta: '16:00', memo: '', updatedBy: '', updatedAt: '', manualOverride: null }
  ];
}

function createDefaultKids() {
  return {
    suin: {
      name: '수인',
      streak: 0,
      lastCompletedDate: null,
      prevCompletedDate: null,
      notifiedDate: null,
      praiseMessage: '',
      praiseDate: null,
      weeklyHistory: {},
      dailyHistory: {},
      habits: [
        { id: 's1', title: '구몬한자 5장', done: false, days: [...ALL_ROUTINE_DAYS] },
        { id: 's2', title: '영단어 DAY 1', done: false, days: [...ALL_ROUTINE_DAYS] },
        { id: 's3', title: '수학문제집 1장', done: false, days: [...ALL_ROUTINE_DAYS] },
        { id: 's4', title: '책 읽기', done: false, days: [...ALL_ROUTINE_DAYS] }
      ]
    },
    eunsu: {
      name: '은수',
      streak: 0,
      lastCompletedDate: null,
      prevCompletedDate: null,
      notifiedDate: null,
      praiseMessage: '',
      praiseDate: null,
      weeklyHistory: {},
      dailyHistory: {},
      habits: [
        { id: 'e1', title: '책 읽기', done: false, days: [...ALL_ROUTINE_DAYS] }
      ]
    }
  };
}

function createDefaultState(todayKey = getKstDateInfo().dateKey) {
  return {
    schemaVersion: SCHEMA_VERSION,
    revision: 1,
    lastResetDate: todayKey,
    family: createDefaultFamily(),
    anniversaries: createDefaultAnniversaries(),
    activeKid: 'suin',
    kids: createDefaultKids(),
    travelMode: createDefaultTravelMode(),
    briefingCache: createDefaultBriefingCache()
  };
}

function sanitizeManualOverride(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const untilMs = Number(raw.untilMs);
  if (!Number.isFinite(untilMs) || untilMs <= 0) return null;
  return {
    untilMs,
    eventId: typeof raw.eventId === 'string' ? raw.eventId.slice(0, 200) : ''
  };
}

const HISTORY_RETENTION_DAYS = 100;

function sanitizeWeeklyHistory(rawHistory, fallbackCompletedDate = null) {
  const clean = {};
  if (rawHistory && typeof rawHistory === 'object' && !Array.isArray(rawHistory)) {
    const validKeys = Object.keys(rawHistory)
      .filter(k => /^\d{4}-\d{2}-\d{2}$/.test(k) && Boolean(rawHistory[k]))
      .sort()
      .slice(-HISTORY_RETENTION_DAYS);
    for (const k of validKeys) {
      clean[k] = true;
    }
  }
  if (fallbackCompletedDate && /^\d{4}-\d{2}-\d{2}$/.test(fallbackCompletedDate) && !clean[fallbackCompletedDate]) {
    clean[fallbackCompletedDate] = true;
  }
  return clean;
}

function sanitizeDailyHistory(rawDaily) {
  const clean = {};
  if (!rawDaily || typeof rawDaily !== 'object' || Array.isArray(rawDaily)) {
    return clean;
  }
  const validEntries = [];
  for (const k of Object.keys(rawDaily)) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(k)) continue;
    const val = rawDaily[k];
    if (val === true) {
      validEntries.push([k, true]);
    } else if (Array.isArray(val)) {
      const ids = Array.from(
        new Set(
          val
            .filter(id => typeof id === 'string' && id.trim())
            .map(id => id.trim().slice(0, 60))
        )
      ).slice(0, 30);
      if (ids.length > 0) {
        validEntries.push([k, ids]);
      }
    }
  }
  validEntries
    .sort((a, b) => a[0].localeCompare(b[0]))
    .slice(-HISTORY_RETENTION_DAYS)
    .forEach(([k, val]) => {
      clean[k] = val;
    });
  return clean;
}

function sanitizeFamilyMember(prev, def) {
  const location = mapLegacyLocation(prev.location, prev.status);
  const eta = typeof prev.eta === 'string' && prev.eta !== '-' ? prev.eta : '';
  const memo = typeof prev.memo === 'string' ? prev.memo : '';
  const gender = sanitizeGender(prev.gender, def.gender);
  const birthday = prev.birthday === '' ? '' : sanitizeIsoDate(prev.birthday, def.birthday);
  const photo = sanitizePhotoDataUrl(prev.photo);
  const updatedBy = typeof prev.updatedBy === 'string' ? prev.updatedBy.slice(0, 30) : '';
  const updatedAt = typeof prev.updatedAt === 'string' ? prev.updatedAt.slice(0, 40) : '';
  const manualOverride = sanitizeManualOverride(prev.manualOverride);
  const mutated =
    prev.location !== location ||
    prev.color !== def.color ||
    prev.shortName !== def.shortName ||
    'status' in prev;

  return {
    mutated,
    member: {
      id: def.id,
      name: prev.name || def.name,
      shortName: def.shortName,
      emoji: prev.emoji || def.emoji,
      color: def.color,
      gender,
      birthday,
      photo,
      location,
      eta,
      memo,
      updatedBy,
      updatedAt,
      manualOverride
    }
  };
}

function sanitizeKidEntry(existingKid, defKid) {
  if (!existingKid || typeof existingKid !== 'object') {
    return { mutated: true, kid: JSON.parse(JSON.stringify(defKid)) };
  }
  let mutated = false;
  const habits = Array.isArray(existingKid.habits)
    ? existingKid.habits
        .filter(h => h && typeof h === 'object' && typeof h.title === 'string')
        .map((h, idx) => ({
          id: typeof h.id === 'string' && h.id ? h.id : `h_${idx}`,
          title: h.title.trim().slice(0, 120),
          done: Boolean(h.done),
          days: sanitizeHabitDays(h.days)
        }))
    : (mutated = true, JSON.parse(JSON.stringify(defKid.habits)));

  const streak =
    typeof existingKid.streak === 'number' && Number.isFinite(existingKid.streak) && existingKid.streak >= 0
      ? Math.floor(existingKid.streak)
      : (mutated = true, 0);

  const lastCompletedDate =
    typeof existingKid.lastCompletedDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(existingKid.lastCompletedDate)
      ? existingKid.lastCompletedDate
      : null;

  const prevCompletedDate =
    typeof existingKid.prevCompletedDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(existingKid.prevCompletedDate)
      ? existingKid.prevCompletedDate
      : null;

  const notifiedDate =
    typeof existingKid.notifiedDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(existingKid.notifiedDate)
      ? existingKid.notifiedDate
      : null;

  const praiseMessage =
    typeof existingKid.praiseMessage === 'string'
      ? existingKid.praiseMessage.trim().slice(0, 220)
      : '';

  const praiseDate =
    typeof existingKid.praiseDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(existingKid.praiseDate)
      ? existingKid.praiseDate
      : null;

  const weeklyHistory = sanitizeWeeklyHistory(existingKid.weeklyHistory, lastCompletedDate);
  const dailyHistory = sanitizeDailyHistory(existingKid.dailyHistory);

  if ('stars' in existingKid || existingKid.lastCompletedDate === undefined || existingKid.prevCompletedDate === undefined) {
    mutated = true;
  }

  return {
    mutated,
    kid: {
      name: typeof existingKid.name === 'string' && existingKid.name.trim() ? existingKid.name.trim() : defKid.name,
      streak,
      lastCompletedDate,
      prevCompletedDate,
      notifiedDate,
      praiseMessage,
      praiseDate,
      weeklyHistory,
      dailyHistory,
      habits
    }
  };
}

function sanitizeAndApplyDailyReset(rawState, updatedAt, todayKey, options = {}) {
  const { skipDailyReset = false } = options;
  if (!rawState || typeof rawState !== 'object') {
    return { state: createDefaultState(todayKey), changed: true };
  }

  const state = JSON.parse(JSON.stringify(rawState));
  let changed = false;

  const isLegacySchema = Number(state.schemaVersion) !== SCHEMA_VERSION;

  if ('rewards' in state) {
    delete state.rewards;
    changed = true;
  }
  if ('rewardLogs' in state) {
    delete state.rewardLogs;
    changed = true;
  }

  const defaultFamily = createDefaultFamily();
  const existingById = new Map(
    Array.isArray(state.family) ? state.family.map(m => [m.id, m]) : []
  );
  state.family = defaultFamily.map(def => {
    const prev = existingById.get(def.id);
    if (!prev) {
      changed = true;
      return { ...def };
    }
    const { member, mutated } = sanitizeFamilyMember(prev, def);
    if (mutated) changed = true;
    return member;
  });

  const defaultKids = createDefaultKids();
  if (isLegacySchema || !state.kids || typeof state.kids !== 'object') {
    state.kids = defaultKids;
    changed = true;
  } else {
    const cleanKids = {};
    for (const [kidKey, defKid] of Object.entries(defaultKids)) {
      const { kid, mutated } = sanitizeKidEntry(state.kids[kidKey], defKid);
      if (mutated) changed = true;
      cleanKids[kidKey] = kid;
    }
    state.kids = cleanKids;
  }

  if (!state.activeKid || !state.kids[state.activeKid]) {
    state.activeKid = 'suin';
    changed = true;
  }

  // Normalize travelMode, briefingCache & anniversaries in-memory without marking legacy rows as changed on GET
  state.travelMode = sanitizeTravelMode(state.travelMode);
  state.briefingCache = sanitizeBriefingCache(state.briefingCache);
  state.anniversaries = sanitizeAnniversaries(state.anniversaries);

  if (isLegacySchema) {
    state.schemaVersion = SCHEMA_VERSION;
    changed = true;
  }

  const rev = Number(state.revision);
  if (!Number.isFinite(rev) || rev < 1) {
    state.revision = 1;
  } else {
    state.revision = Math.floor(rev);
  }

  const effectiveLastDate =
    typeof state.lastResetDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(state.lastResetDate)
      ? state.lastResetDate
      : (updatedAt ? getKstDateInfo(new Date(updatedAt)).dateKey : todayKey);

  if (!skipDailyReset && effectiveLastDate < todayKey) {
    Object.values(state.kids).forEach(kid => {
      if (kid && Array.isArray(kid.habits)) {
        const prevDoneIds = kid.habits
          .filter(habit => habit && habit.done && typeof habit.id === 'string' && habit.id)
          .map(habit => habit.id);
        if (prevDoneIds.length > 0 && /^\d{4}-\d{2}-\d{2}$/.test(effectiveLastDate)) {
          if (!kid.dailyHistory || typeof kid.dailyHistory !== 'object') {
            kid.dailyHistory = {};
          }
          kid.dailyHistory[effectiveLastDate] = prevDoneIds;
          kid.dailyHistory = sanitizeDailyHistory(kid.dailyHistory);
        }
        kid.habits.forEach(habit => {
          if (habit && habit.done) {
            habit.done = false;
          }
        });
      }
      kid.prevCompletedDate = null;
      kid.praiseMessage = '';
      kid.praiseDate = null;
      if (!isStreakStillAlive(kid.lastCompletedDate, todayKey, kid.habits, state.travelMode)) {
        kid.streak = 0;
      }
    });
    state.lastResetDate = todayKey;
    changed = true;
  } else {
    if (skipDailyReset) {
      // Explicit save for today: guarantee lastResetDate is at least todayKey
      state.lastResetDate = effectiveLastDate > todayKey ? effectiveLastDate : todayKey;
    } else if (state.lastResetDate !== effectiveLastDate) {
      state.lastResetDate = effectiveLastDate;
      changed = true;
    }
    Object.values(state.kids).forEach(kid => {
      if (kid && kid.streak > 0 && !isStreakStillAlive(kid.lastCompletedDate, todayKey, kid.habits, state.travelMode)) {
        kid.streak = 0;
        changed = true;
      }
    });
  }

  return { state, changed };
}

function mergeScopedUpdate(baseState, incomingState, scope, targetId, todayKey) {
  const merged = JSON.parse(JSON.stringify(baseState));
  const defaultFamily = createDefaultFamily();
  const defaultKids = createDefaultKids();

  if (scope === 'kids' && incomingState.kids && typeof incomingState.kids === 'object') {
    const keysToMerge = targetId && defaultKids[targetId]
      ? [targetId]
      : Object.keys(defaultKids);
    for (const kidKey of keysToMerge) {
      if (incomingState.kids[kidKey]) {
        merged.kids[kidKey] = sanitizeKidEntry(incomingState.kids[kidKey], defaultKids[kidKey]).kid;
      }
    }
    if (incomingState.activeKid && merged.kids[incomingState.activeKid]) {
      merged.activeKid = incomingState.activeKid;
    }
    merged.lastResetDate = todayKey;
  } else if (scope === 'family' && Array.isArray(incomingState.family)) {
    const incomingById = new Map(incomingState.family.map(m => [m.id, m]));
    merged.family = defaultFamily.map(def => {
      const existing = merged.family.find(m => m.id === def.id) || { ...def };
      if (targetId && def.id !== targetId) {
        return existing;
      }
      const inc = incomingById.get(def.id);
      if (!inc) return existing;
      return sanitizeFamilyMember(inc, def).member;
    });
    merged.lastResetDate = todayKey;
  } else if (scope === 'travel') {
    merged.travelMode = sanitizeTravelMode(incomingState.travelMode);
    merged.lastResetDate = todayKey;
  } else if (scope === 'briefing') {
    merged.briefingCache = sanitizeBriefingCache(incomingState.briefingCache);
    merged.lastResetDate = todayKey;
  } else if (scope === 'anniversaries') {
    merged.anniversaries = sanitizeAnniversaries(incomingState.anniversaries);
    merged.lastResetDate = todayKey;
  } else {
    // Full-state replacement (legacy clients or daily reset sync)
    const { state: cleanIncoming } = sanitizeAndApplyDailyReset(incomingState, null, todayKey, { skipDailyReset: true });
    return {
      ...cleanIncoming,
      lastResetDate: todayKey,
      revision: Math.max(Number(baseState.revision) || 1, Number(cleanIncoming.revision) || 1) + 1
    };
  }

  merged.schemaVersion = SCHEMA_VERSION;
  merged.revision = (Number(baseState.revision) || 1) + 1;
  return merged;
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0');
  res.setHeader('Pragma', 'no-cache');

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

      const rowUpdatedAt = rows[0].updated_at;
      const { state, changed } = sanitizeAndApplyDailyReset(rows[0].data, rowUpdatedAt, todayKey);
      if (changed) {
        state.revision = (Number(state.revision) || 1) + 1;
        // Optimistic guard: never overwrite a concurrent POST that landed after our SELECT
        await sql`
          UPDATE family_dashboard_state
          SET data = ${JSON.stringify(state)}::jsonb, updated_at = NOW()
          WHERE id = 'main' AND updated_at = ${rowUpdatedAt}
        `;
      }
      return res.status(200).json(state);
    }

    if (req.method === 'POST') {
      let body = req.body;
      if (typeof body === 'string') {
        try {
          body = JSON.parse(body);
        } catch {
          return res.status(400).json({ error: 'JSON 파싱에 실패했습니다.' });
        }
      }
      if (!body || typeof body !== 'object') {
        return res.status(400).json({ error: '잘못된 요청 데이터입니다.' });
      }

      const isScopedPayload = Boolean(body.state && typeof body.state === 'object' && typeof body.scope === 'string');
      const incomingState = isScopedPayload ? body.state : body;
      const scope = isScopedPayload ? body.scope : 'full';
      const targetId = isScopedPayload && typeof body.targetId === 'string' ? body.targetId : null;

      // Always load current DB state and apply KST rollover first so partial updates never clobber other sections
      const rows = await sql`SELECT data, updated_at FROM family_dashboard_state WHERE id = 'main'`;
      const baseState = rows.length > 0
        ? sanitizeAndApplyDailyReset(rows[0].data, rows[0].updated_at, todayKey).state
        : createDefaultState(todayKey);

      const finalState = mergeScopedUpdate(baseState, incomingState, scope, targetId, todayKey);

      await sql`
        INSERT INTO family_dashboard_state (id, data, updated_at)
        VALUES ('main', ${JSON.stringify(finalState)}::jsonb, NOW())
        ON CONFLICT (id) DO UPDATE
        SET data = EXCLUDED.data, updated_at = NOW()
      `;
      return res.status(200).json({ ok: true, state: finalState });
    }

    return res.status(405).json({ error: 'Method not allowed' });
  } catch (error) {
    return res.status(500).json({ error: error.message });
  }
}

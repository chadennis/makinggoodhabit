const CALENDAR_SOURCES = [
  { key: 'dad', label: '명호', envVar: 'CAL_URL_DAD' },
  { key: 'mom', label: '현정', envVar: 'CAL_URL_MOM' },
  { key: 'family', label: '가족', envVar: 'CAL_URL_FAMILY' },
  { key: 'suin', label: '수인', envVar: 'CAL_URL_SUIN' },
  { key: 'eunsu', label: '은수', envVar: 'CAL_URL_EUNSU' }
];

const KST_OFFSET_MS = 9 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const WEEKDAY_MAP = { SU: 0, MO: 1, TU: 2, WE: 3, TH: 4, FR: 5, SA: 6 };

function getKstParts(date) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Seoul',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false
  }).formatToParts(date);
  const map = Object.fromEntries(parts.map(p => [p.type, p.value]));
  const hour = map.hour === '24' ? '00' : map.hour;
  return {
    dateKey: `${map.year}-${map.month}-${map.day}`,
    time: `${hour}:${map.minute}`
  };
}

function addDaysToDateKey(dateKey, days) {
  const [y, m, d] = dateKey.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + days, 12, 0, 0));
  const yy = dt.getUTCFullYear();
  const mm = String(dt.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(dt.getUTCDate()).padStart(2, '0');
  return `${yy}-${mm}-${dd}`;
}

function dateKeyToKstStartMs(dateKey) {
  const [y, m, d] = dateKey.split('-').map(Number);
  return Date.UTC(y, m - 1, d, 0, 0, 0) - KST_OFFSET_MS;
}

function unescapeIcsText(str) {
  return String(str || '')
    .replace(/\\n/gi, '\n')
    .replace(/\\,/g, ',')
    .replace(/\\;/g, ';')
    .replace(/\\\\/g, '\\')
    .trim();
}

function getTimeZoneOffsetMs(timeZone, utcGuessMs) {
  try {
    const dt = new Date(utcGuessMs);
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false
    }).formatToParts(dt);
    const map = Object.fromEntries(parts.map(p => [p.type, p.value]));
    const hour = map.hour === '24' ? 0 : Number(map.hour);
    const asUtc = Date.UTC(
      Number(map.year),
      Number(map.month) - 1,
      Number(map.day),
      hour,
      Number(map.minute),
      Number(map.second)
    );
    return asUtc - utcGuessMs;
  } catch {
    return KST_OFFSET_MS;
  }
}

function parseIcsDate(rawValue, params = {}) {
  const value = String(rawValue || '').trim();
  const valueType = (params.VALUE || '').toUpperCase();

  // All-day date: YYYYMMDD
  if (valueType === 'DATE' || /^\d{8}$/.test(value)) {
    const m = value.match(/^(\d{4})(\d{2})(\d{2})$/);
    if (!m) return null;
    const dateKey = `${m[1]}-${m[2]}-${m[3]}`;
    return {
      allDay: true,
      dateKey,
      ms: dateKeyToKstStartMs(dateKey)
    };
  }

  // Date-time: YYYYMMDDTHHMMSS(Z)?
  const m = value.match(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})?(Z)?$/i);
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  const hour = Number(m[4]);
  const minute = Number(m[5]);
  const second = Number(m[6] || 0);
  const isUtc = Boolean(m[7]);

  if (isUtc) {
    return {
      allDay: false,
      ms: Date.UTC(year, month - 1, day, hour, minute, second)
    };
  }

  const tzid = params.TZID || 'Asia/Seoul';
  const utcWallMs = Date.UTC(year, month - 1, day, hour, minute, second);
  const offset1 = getTimeZoneOffsetMs(tzid, utcWallMs);
  const approxUtc = utcWallMs - offset1;
  const offset2 = getTimeZoneOffsetMs(tzid, approxUtc);
  return {
    allDay: false,
    ms: utcWallMs - offset2
  };
}

function parseRRule(rawRule) {
  if (!rawRule) return null;
  const rule = {};
  for (const part of rawRule.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim().toUpperCase();
    const val = part.slice(idx + 1).trim();
    rule[key] = val;
  }
  if (!rule.FREQ) return null;
  return {
    freq: rule.FREQ.toUpperCase(),
    interval: Math.max(1, Number(rule.INTERVAL) || 1),
    count: rule.COUNT ? Math.max(1, Number(rule.COUNT) || 1) : null,
    untilMs: rule.UNTIL ? parseIcsDate(rule.UNTIL, {})?.ms ?? null : null,
    byDay: rule.BYDAY
      ? rule.BYDAY.split(',')
          .map(token => token.trim().replace(/^[+-]?\d+/, '').toUpperCase())
          .filter(code => code in WEEKDAY_MAP)
          .map(code => WEEKDAY_MAP[code])
      : null
  };
}

function expandEventInstances(rawEvent, windowStartMs, windowEndMs) {
  const start = rawEvent.start;
  if (!start) return [];

  const durationMs = rawEvent.end && rawEvent.end.ms > start.ms
    ? rawEvent.end.ms - start.ms
    : (start.allDay ? DAY_MS : 60 * 60 * 1000);

  const exDateKeys = new Set(rawEvent.exDates || []);

  if (!rawEvent.rrule) {
    const endMs = start.ms + durationMs;
    if (endMs <= windowStartMs || start.ms > windowEndMs) return [];
    return [{ startMs: start.ms, endMs, allDay: start.allDay }];
  }

  const rrule = parseRRule(rawEvent.rrule);
  if (!rrule) {
    const endMs = start.ms + durationMs;
    if (endMs <= windowStartMs || start.ms > windowEndMs) return [];
    return [{ startMs: start.ms, endMs, allDay: start.allDay }];
  }

  const results = [];
  const maxUntilMs = rrule.untilMs !== null ? Math.min(rrule.untilMs, windowEndMs) : windowEndMs;
  if (start.ms > maxUntilMs) return [];

  // Use KST wall-clock components to step recurring instances cleanly
  const startKst = new Date(start.ms + KST_OFFSET_MS);
  const startYear = startKst.getUTCFullYear();
  const startMonth = startKst.getUTCMonth();
  const startDay = startKst.getUTCDate();
  const startHour = startKst.getUTCHours();
  const startMin = startKst.getUTCMinutes();
  const startSec = startKst.getUTCSeconds();

  const pushIfInWindow = (occStartMs) => {
    if (occStartMs < start.ms || occStartMs > maxUntilMs) return;
    const occEndMs = occStartMs + durationMs;
    if (occEndMs <= windowStartMs || occStartMs > windowEndMs) return;
    const occKstKey = getKstParts(new Date(occStartMs)).dateKey;
    if (exDateKeys.has(occKstKey)) return;
    results.push({ startMs: occStartMs, endMs: occEndMs, allDay: start.allDay });
  };

  if (rrule.freq === 'DAILY') {
    const stepMs = rrule.interval * DAY_MS;
    let firstIndex = 0;
    if (!rrule.count && windowStartMs - durationMs > start.ms) {
      firstIndex = Math.max(0, Math.floor((windowStartMs - durationMs - start.ms) / stepMs));
    }
    const maxIndex = rrule.count ? rrule.count - 1 : firstIndex + 30;
    for (let i = firstIndex; i <= maxIndex; i++) {
      const occMs = start.ms + i * stepMs;
      if (occMs > maxUntilMs) break;
      pushIfInWindow(occMs);
    }
  } else if (rrule.freq === 'WEEKLY') {
    const targetDays = rrule.byDay && rrule.byDay.length > 0
      ? [...new Set(rrule.byDay)].sort((a, b) => a - b)
      : [startKst.getUTCDay()];
    const startDow = startKst.getUTCDay();
    const weekStartMs = Date.UTC(startYear, startMonth, startDay - startDow, startHour, startMin, startSec) - KST_OFFSET_MS;
    const weekStepMs = rrule.interval * 7 * DAY_MS;
    let startWeek = 0;
    if (!rrule.count && windowStartMs - durationMs > weekStartMs) {
      startWeek = Math.max(0, Math.floor((windowStartMs - durationMs - weekStartMs) / weekStepMs) - 1);
    }
    let emittedCount = 0;
    const maxWeeks = rrule.count ? Math.ceil(rrule.count / targetDays.length) + 2 : startWeek + 6;
    for (let w = startWeek; w <= maxWeeks; w++) {
      const baseMs = weekStartMs + w * weekStepMs;
      if (baseMs > maxUntilMs + 7 * DAY_MS) break;
      for (const dow of targetDays) {
        const occMs = baseMs + dow * DAY_MS;
        if (occMs < start.ms) continue;
        if (occMs > maxUntilMs) break;
        emittedCount += 1;
        if (rrule.count && emittedCount > rrule.count) break;
        pushIfInWindow(occMs);
      }
      if (rrule.count && emittedCount >= rrule.count) break;
    }
  } else if (rrule.freq === 'MONTHLY') {
    const windowStartKst = new Date(windowStartMs + KST_OFFSET_MS);
    const monthsDiff = (windowStartKst.getUTCFullYear() - startYear) * 12 + (windowStartKst.getUTCMonth() - startMonth);
    let firstIndex = 0;
    if (!rrule.count && monthsDiff > 1) {
      firstIndex = Math.max(0, Math.floor((monthsDiff - 1) / rrule.interval));
    }
    const maxIndex = rrule.count ? rrule.count - 1 : firstIndex + 4;
    for (let i = firstIndex; i <= maxIndex; i++) {
      const totalMonths = startMonth + i * rrule.interval;
      const targetYear = startYear + Math.floor(totalMonths / 12);
      const targetMonth = ((totalMonths % 12) + 12) % 12;
      const daysInTargetMonth = new Date(Date.UTC(targetYear, targetMonth + 1, 0)).getUTCDate();
      if (startDay > daysInTargetMonth) continue;
      const occMs = Date.UTC(targetYear, targetMonth, startDay, startHour, startMin, startSec) - KST_OFFSET_MS;
      if (occMs > maxUntilMs) break;
      pushIfInWindow(occMs);
    }
  } else if (rrule.freq === 'YEARLY') {
    const windowStartKst = new Date(windowStartMs + KST_OFFSET_MS);
    const yearsDiff = windowStartKst.getUTCFullYear() - startYear;
    let firstIndex = 0;
    if (!rrule.count && yearsDiff > 1) {
      firstIndex = Math.max(0, Math.floor((yearsDiff - 1) / rrule.interval));
    }
    const maxIndex = rrule.count ? rrule.count - 1 : firstIndex + 3;
    for (let i = firstIndex; i <= maxIndex; i++) {
      const targetYear = startYear + i * rrule.interval;
      const daysInTargetMonth = new Date(Date.UTC(targetYear, startMonth + 1, 0)).getUTCDate();
      if (startDay > daysInTargetMonth) continue;
      const occMs = Date.UTC(targetYear, startMonth, startDay, startHour, startMin, startSec) - KST_OFFSET_MS;
      if (occMs > maxUntilMs) break;
      pushIfInWindow(occMs);
    }
  }

  return results;
}

function parseIcsFeed(icsText, source, windowStartMs, windowEndMs, todayKey) {
  const unfolded = String(icsText || '')
    .replace(/\r\n[ \t]/g, '')
    .replace(/\n[ \t]/g, '');
  const lines = unfolded.split(/\r\n|\n|\r/);

  const rawEvents = [];
  let current = null;

  for (const line of lines) {
    if (line === 'BEGIN:VEVENT') {
      current = { exDates: [] };
      continue;
    }
    if (line === 'END:VEVENT') {
      if (current && current.start && current.status !== 'CANCELLED') {
        rawEvents.push(current);
      }
      current = null;
      continue;
    }
    if (!current) continue;

    const colonIdx = line.indexOf(':');
    if (colonIdx === -1) continue;
    const left = line.slice(0, colonIdx);
    const value = line.slice(colonIdx + 1);
    const [rawName, ...paramTokens] = left.split(';');
    const name = rawName.trim().toUpperCase();
    const params = {};
    for (const token of paramTokens) {
      const eqIdx = token.indexOf('=');
      if (eqIdx !== -1) {
        params[token.slice(0, eqIdx).trim().toUpperCase()] = token.slice(eqIdx + 1).trim();
      }
    }

    if (name === 'UID') current.uid = value.trim();
    else if (name === 'SUMMARY') current.title = unescapeIcsText(value);
    else if (name === 'LOCATION') current.location = unescapeIcsText(value);
    else if (name === 'STATUS') current.status = value.trim().toUpperCase();
    else if (name === 'RRULE') current.rrule = value.trim();
    else if (name === 'DTSTART') current.start = parseIcsDate(value, params);
    else if (name === 'DTEND') current.end = parseIcsDate(value, params);
    else if (name === 'EXDATE') {
      for (const item of value.split(',')) {
        const parsed = parseIcsDate(item.trim(), params);
        if (parsed) {
          current.exDates.push(parsed.dateKey || getKstParts(new Date(parsed.ms)).dateKey);
        }
      }
    }
  }

  const events = [];
  for (const rawEvent of rawEvents) {
    const instances = expandEventInstances(rawEvent, windowStartMs, windowEndMs);
    for (const inst of instances) {
      const startKst = getKstParts(new Date(inst.startMs));
      const endDisplayMs = inst.allDay ? Math.max(inst.startMs, inst.endMs - 1000) : inst.endMs;
      const endKst = getKstParts(new Date(endDisplayMs));
      const effectiveStartDate = startKst.dateKey < todayKey ? todayKey : startKst.dateKey;

      events.push({
        id: `${source.key}-${rawEvent.uid || rawEvent.title || 'evt'}-${inst.startMs}`,
        calendarKey: source.key,
        calendarLabel: source.label,
        title: rawEvent.title || '(제목 없음)',
        location: rawEvent.location || '',
        allDay: inst.allDay,
        startDate: effectiveStartDate,
        originalStartDate: startKst.dateKey,
        endDate: endKst.dateKey,
        startTime: inst.allDay ? '' : startKst.time,
        endTime: inst.allDay ? '' : endKst.time,
        startMs: inst.startMs
      });
    }
  }

  return events;
}

export default async function handler(req, res) {
  if (req.method !== 'GET') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const todayKey = getKstParts(new Date()).dateKey;
  const endDateKey = addDaysToDateKey(todayKey, 7);
  const windowStartMs = dateKeyToKstStartMs(todayKey);
  const windowEndMs = dateKeyToKstStartMs(addDaysToDateKey(todayKey, 8)) - 1;

  const configuredSources = [];
  const missingEnvVars = [];

  for (const src of CALENDAR_SOURCES) {
    const rawUrl = (process.env[src.envVar] || '').trim();
    if (!rawUrl) {
      missingEnvVars.push(src.envVar);
      continue;
    }
    const normalizedUrl = rawUrl.replace(/^webcal:\/\//i, 'https://');
    if (!/^https?:\/\//i.test(normalizedUrl)) {
      missingEnvVars.push(src.envVar);
      continue;
    }
    configuredSources.push({ ...src, url: normalizedUrl });
  }

  if (configuredSources.length === 0) {
    return res.status(200).json({
      events: [],
      configured: [],
      missingEnvVars,
      range: { start: todayKey, end: endDateKey },
      errors: []
    });
  }

  const results = await Promise.allSettled(
    configuredSources.map(async src => {
      const response = await fetch(src.url, {
        headers: { 'User-Agent': 'makinggoodhabit-family-dashboard/1.0' },
        signal: AbortSignal.timeout(8000)
      });
      if (!response.ok) {
        throw new Error(`${src.label} 캘린더 응답 오류 (${response.status})`);
      }
      const icsText = await response.text();
      return parseIcsFeed(icsText, src, windowStartMs, windowEndMs, todayKey);
    })
  );

  const allEvents = [];
  const errors = [];

  results.forEach((result, idx) => {
    const src = configuredSources[idx];
    if (result.status === 'fulfilled') {
      allEvents.push(...result.value);
    } else {
      errors.push({
        calendarKey: src.key,
        calendarLabel: src.label,
        message: result.reason?.message || '캘린더를 불러오지 못했습니다.'
      });
    }
  });

  allEvents.sort((a, b) => {
    if (a.startDate !== b.startDate) return a.startDate.localeCompare(b.startDate);
    if (a.allDay !== b.allDay) return a.allDay ? -1 : 1;
    return a.startMs - b.startMs;
  });

  res.setHeader('Cache-Control', 's-maxage=120, stale-while-revalidate=300');
  return res.status(200).json({
    events: allEvents,
    configured: configuredSources.map(s => s.key),
    missingEnvVars,
    range: { start: todayKey, end: endDateKey },
    errors
  });
}

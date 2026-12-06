const UTC_DATE_ID_RE = /^\d{4}-\d{2}-\d{2}$/;

export const utcDateIdFromMs = (ms) => {
  if (!Number.isSafeInteger(ms)) return null;
  const date = new Date(ms);
  const year = date.getUTCFullYear();
  if (!Number.isInteger(year) || year < 0 || year > 9999) return null;
  return date.toISOString().slice(0, 10);
};

export const parseUtcDateIdStartMs = (dateId) => {
  if (typeof dateId !== 'string' || !UTC_DATE_ID_RE.test(dateId)) return null;
  const startMs = Date.parse(dateId + 'T00:00:00.000Z');
  return utcDateIdFromMs(startMs) === dateId ? startMs : null;
};

export const isUtcDateId = (dateId) => parseUtcDateIdStartMs(dateId) !== null;

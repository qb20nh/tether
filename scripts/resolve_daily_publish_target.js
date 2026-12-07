import { utcDateIdFromMs, parseUtcDateIdStartMs } from '../src/shared/utc_date.js';

const DAY_MS = 86400000;

// Keep the reserve bounded, including for tiny test pools.
export const resolveDailyPublishWindow = ({ nowMs = Date.now(), maxSlots = 30000 } = {}) => {
  const currentDate = utcDateIdFromMs(nowMs);
  if (!currentDate) throw new Error('Invalid publish clock');
  if (!Number.isInteger(maxSlots) || maxSlots < 1) throw new Error('Invalid pool size');
  const start = parseUtcDateIdStartMs(currentDate);
  const dates = Array.from({ length: Math.min(3, maxSlots) }, (_, index) => {
    const ms = start + index * DAY_MS;
    const id = utcDateIdFromMs(ms);
    if (!id || !utcDateIdFromMs(ms + DAY_MS)) throw new Error('Publish window outside supported range');
    return id;
  });
  return { currentDate, dates };
};

import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { utcDateIdFromMs, parseUtcDateIdStartMs } from '../src/shared/utc_date.js';

export const resolveDailyPublishTarget = ({
  nowMs = Date.now(),
  event = '',
  schedule = '',
} = {}) => {
  const id = utcDateIdFromMs(nowMs);
  if (!id) throw new Error('Invalid publish clock');
  const now = new Date(nowMs);
  // Only the primary scheduled run can publish tomorrow, and only within
  // the existing one-minute prepublication window. Manual recovery and
  // periodic reconciliation always target the current UTC date.
  const prepublish = event === 'schedule'
    && schedule === '53 23 * * *'
    && now.getUTCHours() === 23 && now.getUTCMinutes() === 59;
  const today = parseUtcDateIdStartMs(id);
  const targetMs = today + Number(prepublish) * 86400000;
  const publishDate = utcDateIdFromMs(targetMs);
  if (!publishDate) throw new Error('Publish date outside supported range');
  return {
    publishDate,
    publishMs: targetMs + 1000,
    currentMs: today + 1000,
  };
};

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const target = resolveDailyPublishTarget({
    event: process.env.DAILY_EVENT,
    schedule: process.env.DAILY_SCHEDULE,
  });
  console.log(`publish_date=${target.publishDate}\npublish_ms=${target.publishMs}\ncurrent_ms=${target.currentMs}`);
}

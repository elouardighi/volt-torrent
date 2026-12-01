'use strict';

/** "HH:MM" -> minutes since midnight */
function toMinutes(hhmm) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(hhmm || ''));
  if (!m) return null;
  return Number(m[1]) * 60 + Number(m[2]);
}

/** Is `now` inside [start, end) where the window may wrap past midnight? */
function inWindow(nowMin, start, end) {
  if (start === null || end === null) return false;
  if (start === end) return true;
  return start < end
    ? nowMin >= start && nowMin < end
    : nowMin >= start || nowMin < end;
}

/**
 * Returns { down, up, label } for the current time, or null when the
 * scheduler is disabled.
 */
function currentLimits(settings, now = new Date()) {
  const sched = settings.scheduler;
  if (!sched || !sched.enabled) return null;
  const nowMin = now.getHours() * 60 + now.getMinutes();
  const dayStart = toMinutes(sched.day.start);
  const dayEnd = toMinutes(sched.day.end);
  const isDay = inWindow(nowMin, dayStart, dayEnd);
  const win = isDay ? sched.day : sched.night;
  return {
    down: Number(win.down) || 0,
    up: Number(win.up) || 0,
    label: isDay ? 'Day schedule' : 'Night schedule'
  };
}

module.exports = { currentLimits, inWindow, toMinutes };

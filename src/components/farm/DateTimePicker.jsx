'use client';

/**
 * DateTimePicker: the app's own calendar and time picker (no browser date
 * input). Works in the brand's timezone, so "Saturday 9:00 AM" means 9 AM
 * where the brand is, not where your laptop is.
 *
 * value / onChange use an ISO timestamp. Optional `marks` is a map of
 * 'YYYY-MM-DD' -> number of posts already on that day, shown as dots.
 *
 * Path: src/components/farm/DateTimePicker.jsx
 */

import { useEffect, useMemo, useState } from 'react';
import { Icon, Select, Segmented } from '@/components/ui';
import { localToUTC, utcToLocal, todayLocal, addDays, weekdayKey, formatTime12 } from '@/lib/content-farm/cadence';
import { tzLabel } from './shared';

const WEEK = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const HOURS = Array.from({ length: 12 }, (_, i) => ({ value: String(i + 1), label: String(i + 1) }));
const MINUTES = ['00', '05', '10', '15', '20', '25', '30', '35', '40', '45', '50', '55'].map(m => ({ value: m, label: `:${m}` }));

function to12(time) {
  const [h, m] = time.split(':').map(Number);
  return { hour: String(h % 12 === 0 ? 12 : h % 12), minute: String(Math.round(m / 5) * 5 % 60).padStart(2, '0'), ampm: h >= 12 ? 'PM' : 'AM' };
}
function to24(hour, minute, ampm) {
  let h = Number(hour) % 12;
  if (ampm === 'PM') h += 12;
  return `${String(h).padStart(2, '0')}:${minute}`;
}
function monthLabel(y, m) {
  return new Date(Date.UTC(y, m, 15)).toLocaleDateString('en-US', { timeZone: 'UTC', month: 'long', year: 'numeric' });
}

export default function DateTimePicker({ value, onChange, timezone, activeDays, marks = {}, defaultTime = '12:00' }) {
  const today = todayLocal(timezone);
  const initial = value ? utcToLocal(value, timezone) : { date: addDays(today, 1), time: defaultTime };
  const [date, setDate] = useState(initial.date);
  const [time, setTime] = useState(initial.time);
  const [view, setView] = useState(() => ({ y: Number(initial.date.slice(0, 4)), m: Number(initial.date.slice(5, 7)) - 1 }));
  const t12 = to12(time);

  useEffect(() => { onChange(localToUTC(date, time, timezone).toISOString()); }, [date, time, timezone]);

  const cells = useMemo(() => {
    const first = `${view.y}-${String(view.m + 1).padStart(2, '0')}-01`;
    const lead = new Date(`${first}T12:00:00Z`).getUTCDay();
    const start = addDays(first, -lead);
    return Array.from({ length: 42 }, (_, i) => addDays(start, i));
  }, [view]);

  const shift = (n) => setView(v => { const d = new Date(Date.UTC(v.y, v.m + n, 1)); return { y: d.getUTCFullYear(), m: d.getUTCMonth() }; });
  const isPast = (d) => d < today;
  const chosenMs = localToUTC(date, time, timezone).getTime();
  const tooSoon = chosenMs < Date.now() + 60000;

  return (
    <div style={{ display: 'flex', gap: 18, flexWrap: 'wrap', alignItems: 'flex-start' }}>
      <div style={{ width: 300, flexShrink: 0 }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 10 }}>
          <button type="button" className="cf-icon-btn" onClick={() => shift(-1)} aria-label="Previous month"><Icon name="chevronLeft" size={16} /></button>
          <div style={{ fontWeight: 650, fontSize: 14 }}>{monthLabel(view.y, view.m)}</div>
          <button type="button" className="cf-icon-btn" onClick={() => shift(1)} aria-label="Next month"><Icon name="chevronRight" size={16} /></button>
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(7, 1fr)', gap: 3 }}>
          {WEEK.map(d => <div key={d} style={{ fontSize: 11, color: 'var(--tx-dim)', textAlign: 'center', padding: '2px 0 6px' }}>{d}</div>)}
          {cells.map(d => {
            const inMonth = Number(d.slice(5, 7)) - 1 === view.m;
            const sel = d === date;
            const past = isPast(d);
            const active = !activeDays || activeDays.includes(weekdayKey(d));
            const count = marks[d] || 0;
            return (
              <button
                key={d}
                type="button"
                disabled={past}
                onClick={() => setDate(d)}
                title={active ? undefined : 'Not a regular posting day (you can still pick it)'}
                style={{
                  position: 'relative', height: 36, borderRadius: 8, border: `1px solid ${sel ? 'var(--cyan)' : d === today ? 'var(--bd-strong)' : 'transparent'}`,
                  background: sel ? 'var(--cyan)' : 'transparent', color: sel ? '#04121A' : past ? 'var(--tx-dim)' : inMonth ? 'var(--tx)' : 'var(--tx-dim)',
                  opacity: past ? 0.35 : inMonth ? 1 : 0.55, cursor: past ? 'not-allowed' : 'pointer', fontSize: 13, fontWeight: sel || d === today ? 700 : 500,
                  fontVariantNumeric: 'tabular-nums', textDecoration: !active && !past && !sel ? 'none' : undefined,
                }}
              >
                {Number(d.slice(8, 10))}
                {count > 0 && <span style={{ position: 'absolute', bottom: 4, left: '50%', transform: 'translateX(-50%)', display: 'flex', gap: 2 }}>
                  {Array.from({ length: Math.min(count, 3) }).map((_, i) => <span key={i} style={{ width: 4, height: 4, borderRadius: '50%', background: sel ? '#04121A' : 'var(--cyan)' }} />)}
                </span>}
                {!active && !past && !sel && <span style={{ position: 'absolute', top: 4, right: 5, width: 4, height: 4, borderRadius: '50%', background: 'var(--tx-dim)' }} />}
              </button>
            );
          })}
        </div>
        <div style={{ display: 'flex', gap: 14, marginTop: 10, fontSize: 11.5, color: 'var(--tx-dim)' }}>
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}><span style={{ width: 5, height: 5, borderRadius: '50%', background: 'var(--cyan)' }} />Posts already that day</span>
          {activeDays && <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}><span style={{ width: 5, height: 5, borderRadius: '50%', background: 'var(--tx-dim)' }} />Off day</span>}
        </div>
      </div>

      <div style={{ flex: '1 1 200px', minWidth: 200 }}>
        <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--tx-muted)', marginBottom: 8 }}>Time</div>
        <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
          <Select value={t12.hour} onChange={h => setTime(to24(h, t12.minute, t12.ampm))} options={HOURS} width={74} />
          <Select value={t12.minute} onChange={m => setTime(to24(t12.hour, m, t12.ampm))} options={MINUTES} width={84} />
          <Segmented value={t12.ampm} onChange={a => setTime(to24(t12.hour, t12.minute, a))} options={['AM', 'PM']} />
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 6, marginTop: 10, maxWidth: 260 }}>
          {['09:00', '12:00', '15:00', '18:00'].map(t => (
            <button key={t} type="button" className={`cf-mini-chip ${time === t ? 'is-on' : ''}`} onClick={() => setTime(t)}>{formatTime12(t)}</button>
          ))}
        </div>
        <div style={{ marginTop: 16, padding: '12px 14px', borderRadius: 10, background: 'var(--s2)', border: `1px solid ${tooSoon ? 'rgba(248,113,113,.35)' : 'var(--bd)'}` }}>
          <div style={{ fontSize: 11.5, color: 'var(--tx-dim)' }}>Goes out</div>
          <div style={{ fontSize: 14.5, fontWeight: 650, marginTop: 2 }}>
            {new Date(`${date}T12:00:00Z`).toLocaleDateString('en-US', { timeZone: 'UTC', weekday: 'long', month: 'long', day: 'numeric' })} at {formatTime12(time)}
          </div>
          <div style={{ fontSize: 11.5, color: tooSoon ? 'var(--red)' : 'var(--tx-dim)', marginTop: 2 }}>
            {tooSoon ? 'That time has already passed. Pick a later time or use Post Now.' : tzLabel(timezone)}
          </div>
        </div>
      </div>
    </div>
  );
}

export function isTooSoon(iso) {
  return !iso || Date.parse(iso) < Date.now() + 60000;
}

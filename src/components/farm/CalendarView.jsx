'use client';

/**
 * CalendarView: a month calendar for one brand. Shows what went out (with
 * thumbnails), what is scheduled, pinned posts, posts waiting for review and
 * failures, plus off days. Click a day to see it on the right and add a post
 * there; drag a scheduled post onto another day to move it.
 *
 * Path: src/components/farm/CalendarView.jsx
 */

import { useEffect, useMemo, useState } from 'react';
import { Btn, Icon, toast } from '@/components/ui';
import { normalizeCadence, todayLocal, addDays, weekdayKey, localToUTC, utcToLocal, formatTime12 } from '@/lib/content-farm/cadence';
import { api, fmtTime, localDateKey, tzOf, tzLabel, previewSrc, StatusPill, PinnedPill, PostThumb, SCHEDULABLE } from './shared';

const WEEK = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

function kindOf(p, live) {
  if (p.status === 'posted') return 'posted';
  if (p.status === 'failed') return 'failed';
  if (p.status === 'scheduled') return 'review';
  if (p.schedule_locked) return 'pinned';
  if (!live) return 'paused';
  return 'scheduled';
}

const KIND_LABEL = { posted: 'Posted', scheduled: 'Scheduled', pinned: 'Pinned', review: 'Needs Review', failed: 'Failed', paused: 'Waiting (paused)' };
const KIND_COLOR = { posted: 'var(--green)', scheduled: 'var(--cyan)', pinned: 'var(--purple)', review: 'var(--orange)', failed: 'var(--red)', paused: 'var(--tx-dim)' };

export default function CalendarView({ b, version, openPost, schedulePost, newPost }) {
  const tz = tzOf(b);
  const cad = normalizeCadence(b);
  const live = b.auto_post === true;
  const today = todayLocal(tz);
  const [view, setView] = useState(() => ({ y: Number(today.slice(0, 4)), m: Number(today.slice(5, 7)) - 1 }));
  const [rows, setRows] = useState(null);
  const [selected, setSelected] = useState(today);
  const [dragOver, setDragOver] = useState(null);

  const cells = useMemo(() => {
    const first = `${view.y}-${String(view.m + 1).padStart(2, '0')}-01`;
    const lead = new Date(`${first}T12:00:00Z`).getUTCDay();
    const start = addDays(first, -lead);
    return Array.from({ length: 42 }, (_, i) => addDays(start, i));
  }, [view]);

  useEffect(() => {
    let alive = true;
    setRows(null);
    const from = localToUTC(cells[0], '00:00', tz).toISOString();
    const to = localToUTC(addDays(cells[41], 1), '00:00', tz).toISOString();
    api(`/api/uploads?business_id=${b.id}&from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}&limit=2000`)
      .then(d => alive && setRows(d.uploads || []))
      .catch(e => { if (alive) { toast(e.message, 'error'); setRows([]); } });
    return () => { alive = false; };
  }, [b.id, cells, version]);

  const byDay = useMemo(() => {
    const m = {};
    for (const p of rows || []) {
      const when = p.status === 'posted' ? p.posted_at : p.scheduled_for;
      if (!when) continue;
      const k = localDateKey(when, tz);
      (m[k] ||= []).push({ ...p, _when: when, _kind: kindOf(p, live) });
    }
    for (const k of Object.keys(m)) m[k].sort((a, c) => new Date(a._when) - new Date(c._when));
    return m;
  }, [rows, tz, live]);

  const shift = (n) => setView(v => { const d = new Date(Date.UTC(v.y, v.m + n, 1)); return { y: d.getUTCFullYear(), m: d.getUTCMonth() }; });
  const goToday = () => { setView({ y: Number(today.slice(0, 4)), m: Number(today.slice(5, 7)) - 1 }); setSelected(today); };
  const monthName = new Date(Date.UTC(view.y, view.m, 15)).toLocaleDateString('en-US', { timeZone: 'UTC', month: 'long', year: 'numeric' });

  const onDrop = (e, day) => {
    e.preventDefault();
    setDragOver(null);
    const id = e.dataTransfer.getData('text/plain');
    const post = (rows || []).find(r => r.id === id);
    if (!post || day < today) return;
    const time = utcToLocal(post.scheduled_for || new Date().toISOString(), tz).time;
    schedulePost(post, 'pick', localToUTC(day, time, tz).toISOString());
  };

  const dayItems = byDay[selected] || [];
  const selActive = cad.activeDays.includes(weekdayKey(selected));
  const selPast = selected < today;
  const openSlots = selActive && !selPast
    ? cad.times.filter(t => {
        const at = localToUTC(selected, t, tz).getTime();
        if (at < Date.now()) return false;
        return !dayItems.some(p => !p.schedule_locked && p.status !== 'posted' && Math.abs(new Date(p.scheduled_for).getTime() - at) < 60000);
      })
    : [];
  const defaultAt = (() => {
    const t = cad.times.find(x => localToUTC(selected, x, tz).getTime() > Date.now() + 5 * 60000) || cad.times[0];
    const iso = localToUTC(selected, t, tz);
    return iso.getTime() > Date.now() + 60000 ? iso.toISOString() : null;
  })();

  return (
    <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) 320px', gap: 14, alignItems: 'start' }} className="cf-cal-layout">
      <div>
        <div className="cf-toolbar" style={{ marginBottom: 12 }}>
          <button className="cf-icon-btn" onClick={() => shift(-1)} aria-label="Previous month"><Icon name="chevronLeft" size={16} /></button>
          <div style={{ fontSize: 16, fontWeight: 700, minWidth: 150, textAlign: 'center' }}>{monthName}</div>
          <button className="cf-icon-btn" onClick={() => shift(1)} aria-label="Next month"><Icon name="chevronRight" size={16} /></button>
          <Btn size="sm" variant="ghost" onClick={goToday}>Today</Btn>
          <div className="cf-spacer" />
          <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', fontSize: 11.5, color: 'var(--tx-muted)' }}>
            {['posted', 'scheduled', 'pinned', 'review', 'failed'].map(k => (
              <span key={k} style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}><span style={{ width: 8, height: 8, borderRadius: 2, background: KIND_COLOR[k] }} />{KIND_LABEL[k]}</span>
            ))}
          </div>
        </div>

        <div className="cf-cal" style={{ opacity: rows === null ? 0.6 : 1, transition: 'opacity .15s' }}>
          {WEEK.map(d => <div key={d} className="cf-cal-head">{d}</div>)}
          {cells.map(day => {
            const items = byDay[day] || [];
            const inMonth = Number(day.slice(5, 7)) - 1 === view.m;
            const off = !cad.activeDays.includes(weekdayKey(day));
            return (
              <div
                key={day}
                className={`cf-cal-cell ${inMonth ? '' : 'is-out'} ${off ? 'is-off' : ''} ${day === today ? 'is-today' : ''} ${day === selected ? 'is-sel' : ''}`}
                onClick={() => setSelected(day)}
                onDragOver={e => { if (day >= today) { e.preventDefault(); setDragOver(day); } }}
                onDragLeave={() => setDragOver(d => (d === day ? null : d))}
                onDrop={e => onDrop(e, day)}
                style={dragOver === day ? { background: 'var(--cyan-dim)' } : undefined}
              >
                <div className="cf-cal-num">{Number(day.slice(8, 10))}</div>
                {items.slice(0, 3).map(p => {
                  const src = previewSrc(p);
                  const movable = SCHEDULABLE.includes(p.status) && p.status !== 'failed' && p.instagram_caption;
                  return (
                    <div
                      key={p.id}
                      className={`cf-cal-item is-${p._kind}`}
                      draggable={!!movable}
                      onDragStart={e => { e.dataTransfer.setData('text/plain', p.id); e.dataTransfer.effectAllowed = 'move'; }}
                      onClick={e => { e.stopPropagation(); openPost(p); }}
                      title={`${KIND_LABEL[p._kind]} at ${fmtTime(p._when, tz)}${movable ? '. Drag to another day to move it.' : ''}`}
                      style={{ cursor: movable ? 'grab' : 'pointer' }}
                    >
                      {src ? <img src={src} alt="" loading="lazy" /> : <span className="cf-cal-ph" />}
                      <span style={{ color: KIND_COLOR[p._kind], fontWeight: 650, fontVariantNumeric: 'tabular-nums' }}>{fmtTime(p._when, tz).replace(':00', '')}</span>
                      {p.schedule_locked && p.status !== 'posted' && <Icon name="pin" size={10} style={{ color: 'var(--purple)' }} />}
                    </div>
                  );
                })}
                {items.length > 3 && <div style={{ fontSize: 11, color: 'var(--tx-muted)', paddingLeft: 3 }}>+{items.length - 3} more</div>}
              </div>
            );
          })}
        </div>
        <div style={{ fontSize: 11.5, color: 'var(--tx-dim)', marginTop: 8 }}>Striped days are off days on the regular schedule. Drag a scheduled post onto another day to move it. All times are {tzLabel(tz)}.</div>
      </div>

      {/* Day panel */}
      <div className="cf-card cf-card-pad" style={{ position: 'sticky', top: 120 }}>
        <div style={{ fontSize: 15, fontWeight: 700 }}>{new Date(`${selected}T12:00:00Z`).toLocaleDateString('en-US', { timeZone: 'UTC', weekday: 'long', month: 'long', day: 'numeric' })}</div>
        <div style={{ fontSize: 12, color: 'var(--tx-muted)', marginTop: 2, marginBottom: 14 }}>
          {selected === today ? 'Today. ' : ''}{selActive ? `Regular posting day at ${cad.times.map(formatTime12).join(', ')}` : 'Off day on the regular schedule'}
        </div>

        {!dayItems.length && !openSlots.length && <div style={{ fontSize: 13, color: 'var(--tx-dim)', marginBottom: 14 }}>Nothing on this day.</div>}

        {dayItems.map(p => (
          <div key={p.id} style={{ display: 'flex', gap: 10, padding: '9px 0', borderBottom: '1px solid var(--bd)' }}>
            <PostThumb post={p} width={40} onClick={() => openPost(p)} />
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                <span style={{ fontSize: 13, fontWeight: 650 }}>{fmtTime(p._when, tz)}</span>
                {p.status === 'posted' ? <StatusPill status="posted" /> : p._kind === 'paused' ? <span className="cf-pill is-paused">Waits for Publishing</span> : <StatusPill status={p.status} />}
                <PinnedPill post={p} />
              </div>
              <div style={{ fontSize: 12, color: 'var(--tx-muted)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', marginTop: 2, cursor: 'pointer' }} onClick={() => openPost(p)}>{p.instagram_caption || p.filename}</div>
              {SCHEDULABLE.includes(p.status) && p.instagram_caption && (
                <div style={{ display: 'flex', gap: 4, marginTop: 6 }}>
                  <Btn size="sm" variant="ghost" onClick={() => schedulePost(p, 'now')}><Icon name="send" size={12} />Post Now</Btn>
                  <Btn size="sm" variant="ghost" onClick={() => schedulePost(p, 'pick')}><Icon name="calendar" size={12} />Move</Btn>
                </div>
              )}
              {p.status === 'posted' && p.ig_permalink && <a href={p.ig_permalink} target="_blank" rel="noopener noreferrer" style={{ fontSize: 12, display: 'inline-flex', gap: 4, alignItems: 'center', marginTop: 4 }}><Icon name="instagram" size={12} />View on Instagram</a>}
            </div>
          </div>
        ))}

        {openSlots.map(t => (
          <div key={t} style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '9px 0', borderBottom: '1px solid var(--bd)', color: 'var(--tx-dim)', fontSize: 12.5 }}>
            <div style={{ width: 40, height: 50, borderRadius: 8, border: '1.5px dashed var(--bd-strong)', flexShrink: 0 }} />
            <span style={{ flex: 1 }}>{formatTime12(t)} open slot on the regular schedule.</span>
          </div>
        ))}

        {!selPast && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginTop: 14 }}>
            <Btn variant="primary" onClick={() => newPost(defaultAt)}><Icon name="plus" size={14} />New Post on This Day</Btn>
          </div>
        )}
      </div>
    </div>
  );
}

'use client';

/**
 * BrandDashboard: the home screen for one brand. Everything about that
 * brand at a glance: is it live, what goes out next, what just went out and
 * how it did, the posting schedule, and anything that needs attention.
 *
 * Path: src/components/farm/BrandDashboard.jsx
 */

import { useEffect, useMemo, useState } from 'react';
import { Btn, Icon, Switch, toast } from '@/components/ui';
import { normalizeCadence, describeCadence, formatTime12, todayLocal, addDays, weekdayKey, WEEK_ORDER } from '@/lib/content-farm/cadence';
import {
  api, compact, fmtDate, fmtTime, fmtDateTime, relativeDay, timeAgo, tzOf, localDateKey,
  StatusPill, PinnedPill, PostThumb, previewSrc, isVideo, SCHEDULABLE, tzLabel,
} from './shared';

const DAY_LABEL = { mon: 'Mon', tue: 'Tue', wed: 'Wed', thu: 'Thu', fri: 'Fri', sat: 'Sat', sun: 'Sun' };

function Tile({ label, value, sub, tone }) {
  return (
    <div className="cf-card cf-stat">
      <div className="cf-stat-label">{label}</div>
      <div className="cf-stat-value" style={{ color: tone || 'var(--tx)', fontSize: 20 }}>{value}</div>
      {sub && <div style={{ fontSize: 12, color: 'var(--tx-dim)', marginTop: 2 }}>{sub}</div>}
    </div>
  );
}

function RecentTile({ p, tz, onOpen }) {
  const [broken, setBroken] = useState(false);
  const src = previewSrc(p);
  const m = p.metrics;
  return (
    <div className="cf-card cf-tile" onClick={onOpen}>
      <div className="cf-tile-media" style={{ aspectRatio: '4 / 4.4' }}>
        {src && !broken ? <img src={src} alt="" loading="lazy" onError={() => setBroken(true)} /> : <div className="cf-thumb-empty"><Icon name={isVideo(p) ? 'play' : 'image'} size={20} /></div>}
        <div className="cf-tile-top">
          <span className="cf-tile-chip">{relativeDay(p.posted_at, tz)}</span>
          {isVideo(p) && <span className="cf-tile-chip"><Icon name="play" size={10} />Reel</span>}
        </div>
      </div>
      <div className="cf-tile-body" style={{ gap: 6, padding: '10px 12px 12px' }}>
        <div className="cf-tile-caption" style={{ WebkitLineClamp: 2, minHeight: 36 }}>{p.instagram_caption || p.filename}</div>
        {m ? (
          <div className="cf-metrics" style={{ gap: 10 }}>
            <span className="cf-metric" title="Views"><Icon name="eye" size={12} />{compact(m.views)}</span>
            <span className="cf-metric" title="Likes"><Icon name="heart" size={12} />{compact(m.likes)}</span>
            <span className="cf-metric" title="Shares"><Icon name="share" size={12} />{compact(m.shares)}</span>
          </div>
        ) : <div className="cf-metrics" style={{ color: 'var(--tx-dim)' }}>Metrics in 24 hours</div>}
        <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
          {p.links?.instagram && <a href={p.links.instagram} target="_blank" rel="noopener noreferrer" onClick={e => e.stopPropagation()} title="Open on Instagram" style={{ color: 'var(--tx-muted)', display: 'grid' }}><Icon name="instagram" size={15} /></a>}
          {p.links?.facebook && <a href={p.links.facebook} target="_blank" rel="noopener noreferrer" onClick={e => e.stopPropagation()} title="Open on Facebook" style={{ color: 'var(--tx-muted)', display: 'grid' }}><Icon name="facebook" size={15} /></a>}
          {p.fb_error && <span title={`Facebook failed: ${p.fb_error}`} style={{ color: 'var(--red)', display: 'grid' }}><Icon name="alert" size={14} /></span>}
          <span style={{ marginLeft: 'auto', fontSize: 11.5, color: 'var(--tx-dim)' }}>{fmtTime(p.posted_at, tz)}</span>
        </div>
      </div>
    </div>
  );
}

export default function BrandDashboard({ b, version, refreshBiz, onNavigate, openPost, schedulePost, newPost }) {
  const [rows, setRows] = useState(null);
  const [recent, setRecent] = useState(null);
  const [toggling, setToggling] = useState(false);
  const tz = tzOf(b);
  const cad = normalizeCadence(b);
  const live = b.auto_post === true;
  const s = b.stats || {};

  useEffect(() => {
    let alive = true;
    api(`/api/uploads?business_id=${b.id}&statuses=scheduled,approved,posting,publishing_video,failed&limit=2000`)
      .then(d => alive && setRows(d.uploads || [])).catch(() => alive && setRows([]));
    api(`/api/history?business_id=${b.id}&status=posted&limit=8`)
      .then(d => alive && setRecent(d.posts || [])).catch(() => alive && setRecent([]));
    return () => { alive = false; };
  }, [b.id, version]);

  const inflight = (rows || []).filter(r => ['posting', 'publishing_video'].includes(r.status));
  const failed = (rows || []).filter(r => r.status === 'failed');
  const upcoming = useMemo(() => (rows || [])
    .filter(r => ['scheduled', 'approved'].includes(r.status) && r.scheduled_for && new Date(r.scheduled_for).getTime() > Date.now() - 90 * 60000)
    .sort((a, c) => new Date(a.scheduled_for) - new Date(c.scheduled_for)), [rows]);

  // Seven-day strip: how many posts are planned on each of the next 7 days.
  const week = useMemo(() => {
    const today = todayLocal(tz);
    const counts = {};
    for (const r of upcoming) { const k = localDateKey(r.scheduled_for, tz); counts[k] = (counts[k] || 0) + 1; }
    return Array.from({ length: 7 }, (_, i) => { const d = addDays(today, i); return { d, n: counts[d] || 0, wd: weekdayKey(d), active: cad.activeDays.includes(weekdayKey(d)) }; });
  }, [upcoming, tz, b.updated_at]);

  const togglePublishing = async (on) => {
    setToggling(true);
    try {
      await api('/api/businesses', { business_id: b.id, auto_post: on });
      toast(on ? `Publishing is on for ${b.name}` : `Publishing paused for ${b.name}. Pinned posts and Post Now still go out.`, 'success');
      await refreshBiz();
    } catch (e) { toast(e.message, 'error'); }
    setToggling(false);
  };

  const cadText = describeCadence(b);
  const nextAt = s.next_post_at;

  return (
    <>
      {!live && (
        <div className="cf-banner">
          <Icon name="power" size={16} style={{ color: 'var(--orange)' }} />
          <span className="cf-banner-text"><strong>Publishing is paused.</strong> The regular schedule will not post until you turn it on. Post Now and pinned posts still go out.</span>
          <Btn size="sm" variant="success" onClick={() => togglePublishing(true)} disabled={toggling}>Turn On Publishing</Btn>
        </div>
      )}

      <div className="cf-grid cf-grid-4" style={{ marginBottom: 14 }}>
        <Tile label="Next Post" value={nextAt ? `${relativeDay(nextAt, tz)}, ${fmtTime(nextAt, tz)}` : 'Nothing scheduled'} sub={nextAt ? (s.next_is_pinned ? 'Pinned time' : 'Regular schedule') : live ? 'Upload or add a post' : 'Publishing is paused'} tone={nextAt ? 'var(--cyan)' : 'var(--tx-muted)'} />
        <Tile label="Queued" value={`${(s.approved || 0) + (s.pinned || 0)} approved`} sub={s.needs_review ? `${s.needs_review} waiting for review` : (s.pinned ? `${s.pinned} pinned to a date` : 'Nothing waiting for review')} />
        <Tile label="Posted, Last 30 Days" value={s.posted_30d ?? 0} sub={s.last_post_at ? `Last post ${timeAgo(s.last_post_at)}` : 'No posts yet'} />
        <Tile label="Needs Attention" value={(s.failed || 0) + (s.needs_review || 0)} sub={s.failed ? `${s.failed} failed, ${s.needs_review || 0} to review` : s.needs_review ? `${s.needs_review} to review` : 'All clear'} tone={s.failed ? 'var(--red)' : s.needs_review ? 'var(--orange)' : 'var(--green)'} />
      </div>

      <div className="cf-dash">
        {/* Up next */}
        <div className="cf-card cf-card-pad">
          <div className="cf-card-head">
            <div>
              <div className="cf-card-title">Up Next</div>
              <div className="cf-card-sub">{upcoming.length ? `${upcoming.length} scheduled, last one ${fmtDate(upcoming[upcoming.length - 1].scheduled_for, tz)}` : 'Nothing scheduled yet'}</div>
            </div>
            <div style={{ display: 'flex', gap: 6 }}>
              <Btn size="sm" variant="ghost" onClick={() => onNavigate('calendar')}><Icon name="calendar" size={14} />Calendar</Btn>
              <Btn size="sm" variant="ghost" onClick={() => onNavigate('queue')}><Icon name="list" size={14} />Full Queue</Btn>
            </div>
          </div>

          {inflight.map(p => (
            <div key={p.id} className="cf-row" style={{ borderColor: 'rgba(34,211,238,.3)' }}>
              <PostThumb post={p} width={40} onClick={() => openPost(p)} />
              <div className="cf-row-body"><div className="cf-row-caption" style={{ WebkitLineClamp: 1 }}>{p.instagram_caption || p.filename}</div></div>
              <span className="cf-pill is-info"><span className="cf-spinner" style={{ width: 11, height: 11, borderWidth: 2 }} />Publishing now</span>
            </div>
          ))}

          {rows === null ? <div className="cf-skeleton" style={{ height: 260 }} /> : !upcoming.length ? (
            <div className="cf-empty" style={{ padding: '36px 20px' }}>
              <div className="cf-empty-title">Nothing Scheduled</div>
              <div style={{ marginBottom: 14 }}>Make a single post or upload a batch to fill the schedule.</div>
              <div style={{ display: 'flex', gap: 8, justifyContent: 'center' }}>
                <Btn variant="primary" onClick={() => newPost()}><Icon name="plus" size={14} />New Post</Btn>
                <Btn onClick={() => onNavigate('upload')}><Icon name="upload" size={14} />Upload a Batch</Btn>
              </div>
            </div>
          ) : upcoming.slice(0, 6).map(p => {
            const willWait = !live && !p.schedule_locked;
            return (
              <div key={p.id} className="cf-row" style={{ opacity: willWait ? 0.6 : 1 }}>
                <PostThumb post={p} width={40} onClick={() => openPost(p)} />
                <div style={{ width: 140, flexShrink: 0, cursor: 'pointer' }} onClick={() => openPost(p)}>
                  <div style={{ fontSize: 13, fontWeight: 650 }}>{relativeDay(p.scheduled_for, tz)}</div>
                  <div style={{ fontSize: 12, color: 'var(--tx-muted)' }}>{fmtTime(p.scheduled_for, tz)}</div>
                </div>
                <div className="cf-row-body" style={{ cursor: 'pointer' }} onClick={() => openPost(p)}>
                  <div className="cf-row-caption" style={{ WebkitLineClamp: 1 }}>{p.instagram_caption || p.filename}</div>
                  <div className="cf-row-tags">
                    {p.status === 'scheduled' && <StatusPill status="scheduled" />}
                    <PinnedPill post={p} />
                    {willWait && <span className="cf-pill is-paused">Waits for Publishing</span>}
                  </div>
                </div>
                <div className="cf-row-actions">
                  <Btn size="sm" variant="ghost" onClick={() => schedulePost(p, 'now')} title="Post this right now"><Icon name="send" size={13} />Post Now</Btn>
                  <Btn size="sm" variant="ghost" icon onClick={() => schedulePost(p, 'pick')} title="Pick a date and time"><Icon name="calendar" size={14} /></Btn>
                </div>
              </div>
            );
          })}
          {upcoming.length > 6 && <button className="cf-link" style={{ fontSize: 12.5, marginTop: 6 }} onClick={() => onNavigate('queue')}>See all {upcoming.length} scheduled posts</button>}
        </div>

        {/* Schedule and health */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          <div className="cf-card cf-card-pad">
            <div className="cf-card-head">
              <div>
                <div className="cf-card-title">Posting Schedule</div>
                <div className="cf-card-sub">{cadText.text}</div>
              </div>
              <Btn size="sm" onClick={() => onNavigate('settings')}><Icon name="edit" size={13} />Edit</Btn>
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: 12, padding: '10px 12px', borderRadius: 10, background: 'var(--s2)', marginBottom: 14 }}>
              <div style={{ flex: 1 }}>
                <div style={{ fontSize: 13, fontWeight: 650 }}>Publishing {live ? 'On' : 'Paused'}</div>
                <div style={{ fontSize: 12, color: 'var(--tx-muted)' }}>{live ? 'Approved posts go out on schedule' : 'The regular schedule is on hold'}</div>
              </div>
              <Switch on={live} onChange={togglePublishing} label="Publishing" />
            </div>

            <dl className="cf-kv">
              <dt>Times</dt>
              <dd style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>{cad.times.map(t => <span key={t} className="cf-mini-chip is-on" style={{ cursor: 'default' }}>{formatTime12(t)}</span>)}</dd>
              <dt>Days</dt>
              <dd style={{ display: 'grid', gridTemplateColumns: 'repeat(7, minmax(0, 1fr))', gap: 3 }}>{WEEK_ORDER.map(d => <span key={d} className={`cf-mini-chip ${cad.activeDays.includes(d) ? 'is-on' : ''}`} style={{ cursor: 'default', padding: '4px 0', textAlign: 'center', fontSize: 11.5, opacity: cad.activeDays.includes(d) ? 1 : 0.45 }}>{DAY_LABEL[d]}</span>)}</dd>
              <dt>Timezone</dt>
              <dd>{tzLabel(tz)}</dd>
              <dt>Publishes To</dt>
              <dd>{b.publish_to === 'instagram' ? 'Instagram only' : b.publish_to === 'facebook' ? 'Facebook only' : 'Instagram and Facebook'}</dd>
            </dl>

            <div style={{ fontSize: 12, color: 'var(--tx-dim)', margin: '16px 0 8px' }}>Next 7 Days</div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(7, 1fr)', gap: 4 }}>
              {week.map(w => (
                <button key={w.d} type="button" onClick={() => onNavigate('calendar')} title={`${w.n} planned`} style={{ padding: '7px 0', borderRadius: 8, border: '1px solid var(--bd)', background: w.n ? 'var(--cyan-dim)' : 'var(--s2)', cursor: 'pointer', opacity: w.active || w.n ? 1 : 0.5 }}>
                  <div style={{ fontSize: 10.5, color: 'var(--tx-dim)' }}>{DAY_LABEL[w.wd]}</div>
                  <div style={{ fontSize: 15, fontWeight: 700, color: w.n ? 'var(--cyan)' : 'var(--tx-dim)' }}>{w.n}</div>
                </button>
              ))}
            </div>
          </div>

          <div className="cf-card cf-card-pad">
            <div className="cf-card-title" style={{ marginBottom: 10 }}>Health</div>
            {failed.length === 0 && !s.needs_review ? (
              <div style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 13, color: 'var(--tx-muted)' }}><Icon name="checkCircle" size={15} style={{ color: 'var(--green)' }} />Nothing needs attention.</div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                {s.needs_review > 0 && (
                  <div style={{ display: 'flex', alignItems: 'center', gap: 10, fontSize: 13 }}>
                    <Icon name="eye" size={15} style={{ color: 'var(--orange)' }} />
                    <span style={{ flex: 1 }}>{s.needs_review} {s.needs_review === 1 ? 'post is' : 'posts are'} waiting for review</span>
                    <Btn size="sm" onClick={() => onNavigate('review')}>Review</Btn>
                  </div>
                )}
                {failed.slice(0, 3).map(p => (
                  <div key={p.id} style={{ display: 'flex', alignItems: 'center', gap: 10, fontSize: 13 }}>
                    <PostThumb post={p} width={28} onClick={() => openPost(p)} />
                    <span style={{ flex: 1, minWidth: 0 }}>
                      <span style={{ color: 'var(--red)', fontWeight: 600 }}>Failed</span>
                      <span style={{ display: 'block', fontSize: 11.5, color: 'var(--tx-dim)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{p.error_log || p.filename}</span>
                    </span>
                    {p.instagram_caption && SCHEDULABLE.includes(p.status) && <Btn size="sm" onClick={() => schedulePost(p, 'now')}>Retry Now</Btn>}
                  </div>
                ))}
                {failed.length > 3 && <button className="cf-link" style={{ fontSize: 12.5, textAlign: 'left' }} onClick={() => onNavigate('queue')}>See all {failed.length} failed posts</button>}
              </div>
            )}
          </div>
        </div>
      </div>

      <div className="cf-section-title" style={{ marginTop: 26 }}>
        Recent Posts
        <span className="cf-spacer" />
        <button className="cf-link" style={{ textTransform: 'none', letterSpacing: 0, fontSize: 12.5 }} onClick={() => onNavigate('history')}>See all history</button>
      </div>
      {recent === null ? (
        <div className="cf-grid cf-grid-4">{Array.from({ length: 4 }).map((_, i) => <div key={i} className="cf-skeleton" style={{ aspectRatio: '4 / 6' }} />)}</div>
      ) : !recent.length ? (
        <div className="cf-empty" style={{ padding: '30px 20px' }}><div className="cf-empty-title">No Posts Yet</div>Posts show up here as soon as they go out.</div>
      ) : (
        <div className="cf-grid cf-grid-4">
          {recent.slice(0, recent.length >= 8 ? 8 : 4).map(p => <RecentTile key={p.id} p={p} tz={tz} onOpen={() => openPost(p)} />)}
        </div>
      )}
    </>
  );
}

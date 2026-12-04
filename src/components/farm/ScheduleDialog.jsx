'use client';

/**
 * ScheduleDialog: one place to decide when a post goes out.
 *
 *   Post Now                 publishes immediately (even if the brand is
 *                            paused; does not use up the day's regular slot)
 *   Pick A Date And Time     pins it to an exact moment on the calendar;
 *                            the regular schedule works around it
 *   Regular Schedule         back in the queue, next in line or at the end
 *
 * Path: src/components/farm/ScheduleDialog.jsx
 */

import { useEffect, useState } from 'react';
import { Btn, Icon, Segmented, toast } from '@/components/ui';
import { normalizeCadence } from '@/lib/content-farm/cadence';
import DateTimePicker, { isTooSoon } from './DateTimePicker';
import { api, uploadsAction, fmtDateTime, localDateKey, tzOf, PostThumb } from './shared';

export async function runPostNow(post) {
  const d = await api('/api/publish', { upload_id: post.id });
  return d;
}

export function describePublishResult(d) {
  if (d.status === 'posted') return { tone: 'success', text: 'Posted. It is live now.' };
  if (d.status === 'publishing_video' || d.status === 'posting') return { tone: 'info', text: d.message || 'Instagram is still processing the video. It will finish on its own within about 5 minutes.' };
  return { tone: 'error', text: d.error || 'Posting failed' };
}

export default function ScheduleDialog({ post, business, initialMode = 'pick', initialAt = null, onClose, onDone }) {
  const tz = tzOf(business);
  const cad = normalizeCadence(business || {});
  const [mode, setMode] = useState(initialMode);
  const [at, setAt] = useState(initialAt || (post?.schedule_locked ? post.scheduled_for : null));
  const [position, setPosition] = useState('end');
  const [marks, setMarks] = useState({});
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState(null);
  const paused = business?.auto_post !== true;

  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape' && !busy) onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [busy, onClose]);

  useEffect(() => {
    if (!business?.id) return;
    api(`/api/uploads?business_id=${business.id}&statuses=approved,scheduled&limit=2000`).then(d => {
      const m = {};
      for (const u of d.uploads || []) {
        if (!u.scheduled_for || u.id === post?.id) continue;
        const k = localDateKey(u.scheduled_for, tz);
        m[k] = (m[k] || 0) + 1;
      }
      setMarks(m);
    }).catch(() => {});
  }, [business?.id]);

  if (!post) return null;
  const platforms = business?.publish_to === 'instagram' ? 'Instagram' : business?.publish_to === 'facebook' ? 'Facebook' : 'Instagram and Facebook';
  const isVid = !!post.media_type?.includes('video');

  const submit = async () => {
    setBusy(true);
    try {
      if (mode === 'now') {
        setProgress(isVid ? 'Sending the video to Instagram. Instagram usually needs 20 to 60 seconds to process a reel, so hang tight.' : 'Posting');
        const d = await runPostNow(post);
        const r = describePublishResult(d);
        toast(r.text, r.tone);
        onDone?.({ ...post, status: d.status === 'posted' ? 'posted' : d.status });
        onClose();
      } else if (mode === 'pick') {
        if (isTooSoon(at)) { toast('Pick a time at least a minute from now, or use Post Now.', 'info'); setBusy(false); return; }
        const d = await uploadsAction({ action: 'pin', upload_id: post.id, at });
        toast(`Pinned for ${fmtDateTime(d.scheduled_for, tz)}`, 'success');
        onDone?.({ ...post, status: 'approved', schedule_locked: true, scheduled_for: d.scheduled_for });
        onClose();
      } else {
        const d = await uploadsAction({ action: 'queue', upload_id: post.id, position });
        toast(d.scheduled_for ? `On the regular schedule: ${fmtDateTime(d.scheduled_for, tz)}` : 'Back on the regular schedule', 'success');
        onDone?.({ ...post, status: 'approved', schedule_locked: false, scheduled_for: d.scheduled_for });
        onClose();
      }
    } catch (e) {
      toast(e.message, 'error');
      setBusy(false);
      setProgress(null);
    }
  };

  const label = mode === 'now' ? `Post Now to ${platforms}` : mode === 'pick' ? 'Pin to This Time' : position === 'next' ? 'Make It Next in Line' : 'Add to the End of the Queue';

  return (
    <div className="cf-overlay" onClick={() => !busy && onClose()}>
      <div className="cf-card" onClick={e => e.stopPropagation()} role="dialog" aria-modal="true" style={{ width: '100%', maxWidth: 640, padding: 22, maxHeight: '92vh', overflowY: 'auto' }}>
        <div style={{ display: 'flex', gap: 14, alignItems: 'center', marginBottom: 18 }}>
          <PostThumb post={post} width={48} />
          <div style={{ flex: 1, minWidth: 0 }}>
            <div style={{ fontSize: 16, fontWeight: 700 }}>When Should This Post Go Out?</div>
            <div style={{ fontSize: 12.5, color: 'var(--tx-muted)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{post.instagram_caption || post.filename}</div>
          </div>
          <button className="cf-icon-btn" onClick={() => !busy && onClose()} aria-label="Close"><Icon name="x" size={16} /></button>
        </div>

        <Segmented value={mode} onChange={v => !busy && setMode(v)} options={[
          { value: 'now', label: 'Post Now' },
          { value: 'pick', label: 'Pick a Date and Time' },
          { value: 'queue', label: 'Regular Schedule' },
        ]} />

        <div style={{ marginTop: 18, minHeight: 120 }}>
          {mode === 'now' && (
            <div style={{ fontSize: 13.5, lineHeight: 1.6, color: 'var(--tx-muted)' }}>
              Publishes to <strong style={{ color: 'var(--tx)' }}>{platforms}</strong> right away.
              {paused && <div style={{ marginTop: 8 }}>Publishing is paused for {business.name}, but Post Now still goes out because you are asking for it directly.</div>}
              <div style={{ marginTop: 8 }}>It does not use up the regular schedule, so the next scheduled post still goes out on time.</div>
              {progress && <div className="cf-banner is-info" style={{ marginTop: 14, marginBottom: 0 }}><div className="cf-spinner" style={{ width: 16, height: 16 }} /><span className="cf-banner-text">{progress}</span></div>}
            </div>
          )}

          {mode === 'pick' && (
            <>
              <DateTimePicker value={at} onChange={setAt} timezone={tz} activeDays={cad.activeDays} marks={marks} defaultTime={cad.times[0]} />
              <div style={{ fontSize: 12.5, color: 'var(--tx-muted)', marginTop: 14, lineHeight: 1.55 }}>
                Pinned posts go out at exactly this time, on top of the regular schedule, and the schedule will never move them.
                {paused && <> They go out even while Publishing is paused.</>}
              </div>
            </>
          )}

          {mode === 'queue' && (
            <div>
              <div style={{ fontSize: 13.5, color: 'var(--tx-muted)', marginBottom: 12, lineHeight: 1.6 }}>
                Puts this post back on the regular schedule ({cad.times.length} a day on the active days) and lets the schedule pick its time.
                {paused && <> Publishing is paused for {business.name}, so it will wait until Publishing is turned on.</>}
              </div>
              <div className="cf-grid cf-grid-2" style={{ gap: 10 }}>
                {[{ v: 'next', t: 'Next in Line', d: 'Takes the very next open slot. Everything else moves back one.' }, { v: 'end', t: 'End of the Queue', d: 'Goes after everything already scheduled.' }].map(o => (
                  <button key={o.v} type="button" onClick={() => setPosition(o.v)} className={`cf-choice ${position === o.v ? 'is-on' : ''}`}>
                    <div style={{ fontWeight: 650, fontSize: 13.5 }}>{o.t}</div>
                    <div style={{ fontSize: 12, color: 'var(--tx-muted)', marginTop: 3 }}>{o.d}</div>
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>

        <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end', marginTop: 20, paddingTop: 16, borderTop: '1px solid var(--bd)' }}>
          <Btn variant="ghost" onClick={onClose} disabled={busy}>Cancel</Btn>
          <Btn variant={mode === 'now' ? 'success' : 'primary'} onClick={submit} disabled={busy || (mode === 'pick' && isTooSoon(at))}>
            {busy ? (mode === 'now' ? 'Posting' : 'Saving') : label}
          </Btn>
        </div>
      </div>
    </div>
  );
}

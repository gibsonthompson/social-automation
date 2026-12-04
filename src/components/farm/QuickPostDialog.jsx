'use client';

/**
 * QuickPostDialog: make one post from scratch in a single screen.
 *   1. Pick a photo or video (uploads right away, with progress)
 *   2. Write the caption yourself, or have the AI write it and then edit it
 *   3. Post Now, pin it to a date and time, or add it to the regular schedule
 *
 * Path: src/components/farm/QuickPostDialog.jsx
 */

import { useEffect, useRef, useState } from 'react';
import { Btn, Icon, Segmented, confirmDialog, toast } from '@/components/ui';
import { normalizeCadence } from '@/lib/content-farm/cadence';
import DateTimePicker, { isTooSoon } from './DateTimePicker';
import { runPostNow, describePublishResult } from './ScheduleDialog';
import { api, uploadsAction, fmtDateTime, tzOf, DO_URL } from './shared';

function uploadWithProgress(file, slug, onProgress) {
  return new Promise((resolve, reject) => {
    const fd = new FormData();
    fd.append('file', file);
    fd.append('slug', slug || 'default');
    const xhr = new XMLHttpRequest();
    xhr.open('POST', `${DO_URL}/api/media/upload`);
    xhr.upload.onprogress = (e) => { if (e.lengthComputable) onProgress(Math.round((e.loaded / e.total) * 100)); };
    xhr.onload = () => {
      try {
        const data = JSON.parse(xhr.responseText);
        if (xhr.status >= 400 || data.error) reject(new Error(data.error || `Upload failed (${xhr.status})`));
        else resolve(data);
      } catch { reject(new Error(`Upload failed (${xhr.status})`)); }
    };
    xhr.onerror = () => reject(new Error('Could not reach the media server'));
    xhr.send(fd);
  });
}

export default function QuickPostDialog({ business, initialAt = null, onClose, onDone }) {
  const tz = tzOf(business);
  const cad = normalizeCadence(business || {});
  const [file, setFile] = useState(null);
  const [preview, setPreview] = useState(null);
  const [pct, setPct] = useState(0);
  const [upload, setUpload] = useState(null);
  const [uploadErr, setUploadErr] = useState(null);
  const [caption, setCaption] = useState('');
  const [tags, setTags] = useState('');
  const [fbOn, setFbOn] = useState(false);
  const [fbCaption, setFbCaption] = useState('');
  const [aiBusy, setAiBusy] = useState(false);
  const [mode, setMode] = useState(initialAt ? 'pick' : 'now');
  const [at, setAt] = useState(initialAt);
  const [position, setPosition] = useState('end');
  const [busy, setBusy] = useState(false);
  const [drag, setDrag] = useState(false);
  const fileRef = useRef(null);
  const done = useRef(false);
  const uploadRef = useRef(null);
  uploadRef.current = upload;

  const isVid = !!file?.type?.startsWith('video/');
  const platforms = business?.publish_to === 'instagram' ? 'Instagram' : business?.publish_to === 'facebook' ? 'Facebook' : 'Instagram and Facebook';

  useEffect(() => () => { if (preview) URL.revokeObjectURL(preview); }, [preview]);

  const discard = async () => {
    const u = uploadRef.current;
    if (u && !done.current) { try { await uploadsAction({ action: 'delete', upload_id: u.id }); } catch { /* best effort */ } }
  };

  const close = async () => {
    if (busy) return;
    if (upload && !done.current && (caption || upload)) {
      const ok = await confirmDialog({ title: 'Discard This Post?', body: 'The file you uploaded will be removed.', confirmLabel: 'Discard', danger: true });
      if (!ok) return;
    }
    await discard();
    onClose();
  };

  const pick = async (f) => {
    if (!f) return;
    if (!f.type.startsWith('image/') && !f.type.startsWith('video/')) { toast('Pick a photo or a video', 'info'); return; }
    if (upload) await discard();
    setUpload(null); setUploadErr(null); setPct(0);
    setFile(f); setPreview(URL.createObjectURL(f));
    try {
      const data = await uploadWithProgress(f, business.slug, setPct);
      const created = await uploadsAction({ business_id: business.id, batch_id: `quick-${Date.now()}`, files: [data] });
      setUpload(created.uploads?.[0] || null);
    } catch (e) { setUploadErr(e.message); }
  };

  const writeWithAi = async () => {
    if (!upload) return;
    setAiBusy(true);
    try {
      const d = await api('/api/uploads', { action: 'process', upload_id: upload.id });
      const c = d.result?.caption || {};
      setCaption(c.instagram_caption || '');
      setTags((c.hashtags || []).join(' '));
      if (c.facebook_caption) { setFbCaption(c.facebook_caption); }
      toast('Caption written. Edit anything you like.', 'success');
    } catch (e) { toast(`AI caption failed: ${e.message}`, 'error'); }
    setAiBusy(false);
  };

  const submitLabel = mode === 'now' ? `Post Now to ${platforms}` : mode === 'pick' ? (at && !isTooSoon(at) ? `Schedule for ${fmtDateTime(at, tz)}` : 'Pick a Time') : position === 'next' ? 'Add as Next in Line' : 'Add to the End of the Queue';
  const ready = !!upload && caption.trim().length > 0 && !aiBusy && !(mode === 'pick' && isTooSoon(at));

  const submit = async () => {
    if (!ready) return;
    setBusy(true);
    try {
      await uploadsAction({ action: 'finalize', upload_id: upload.id, instagram_caption: caption, facebook_caption: fbOn ? fbCaption : '', hashtags: tags });
      done.current = true;
      if (mode === 'now') {
        const d = await runPostNow({ ...upload });
        const r = describePublishResult(d);
        toast(r.text, r.tone);
      } else if (mode === 'pick') {
        const d = await uploadsAction({ action: 'pin', upload_id: upload.id, at });
        toast(`Scheduled for ${fmtDateTime(d.scheduled_for, tz)}`, 'success');
      } else {
        const d = await uploadsAction({ action: 'queue', upload_id: upload.id, position });
        toast(d.scheduled_for ? `Added to the schedule: ${fmtDateTime(d.scheduled_for, tz)}` : 'Added to the schedule', 'success');
      }
      onDone?.();
      onClose();
    } catch (e) {
      toast(e.message, 'error');
      setBusy(false);
    }
  };

  return (
    <div className="cf-overlay" onClick={close}>
      <div className="cf-card" onClick={e => e.stopPropagation()} role="dialog" aria-modal="true" style={{ width: '100%', maxWidth: 980, padding: 0, maxHeight: '94vh', display: 'flex', flexDirection: 'column' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '16px 20px', borderBottom: '1px solid var(--bd)' }}>
          <span className="cf-biz-dot" style={{ background: business.primary_color || 'var(--cyan)', width: 10, height: 10 }} />
          <div style={{ fontSize: 16, fontWeight: 700, flex: 1 }}>New Post for {business.name}</div>
          <button className="cf-icon-btn" onClick={close} aria-label="Close"><Icon name="x" size={16} /></button>
        </div>

        <div style={{ display: 'flex', gap: 22, padding: 20, overflowY: 'auto', flexWrap: 'wrap' }}>
          {/* Media */}
          <div style={{ width: 250, flexShrink: 0 }}>
            <div
              onClick={() => !busy && fileRef.current?.click()}
              onDragOver={e => { e.preventDefault(); setDrag(true); }}
              onDragLeave={() => setDrag(false)}
              onDrop={e => { e.preventDefault(); setDrag(false); pick(e.dataTransfer.files?.[0]); }}
              style={{ aspectRatio: '9 / 16', borderRadius: 14, overflow: 'hidden', position: 'relative', cursor: 'pointer', background: preview ? '#000' : drag ? 'var(--cyan-dim)' : 'var(--s2)', border: `1.5px dashed ${drag ? 'var(--cyan)' : preview ? 'transparent' : 'var(--bd-strong)'}`, display: 'grid', placeItems: 'center' }}
            >
              <input ref={fileRef} type="file" accept="image/*,video/*" style={{ display: 'none' }} onChange={e => { pick(e.target.files?.[0]); e.target.value = ''; }} />
              {preview ? (
                isVid ? <video src={preview} muted playsInline autoPlay loop style={{ width: '100%', height: '100%', objectFit: 'cover' }} /> : <img src={preview} alt="" style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
              ) : (
                <div style={{ textAlign: 'center', padding: 18, color: 'var(--tx-muted)' }}>
                  <Icon name="upload" size={26} />
                  <div style={{ fontWeight: 600, marginTop: 10, color: 'var(--tx)' }}>Drop a Reel or Photo</div>
                  <div style={{ fontSize: 12, marginTop: 4 }}>or click to choose</div>
                </div>
              )}
              {file && !upload && !uploadErr && (
                <div style={{ position: 'absolute', left: 10, right: 10, bottom: 10, background: 'rgba(7,9,14,.85)', borderRadius: 8, padding: '8px 10px' }}>
                  <div style={{ fontSize: 11.5, marginBottom: 6 }}>Uploading {pct}%</div>
                  <div style={{ height: 4, background: 'var(--s3)', borderRadius: 2 }}><div style={{ height: '100%', width: `${pct}%`, background: 'var(--cyan)', borderRadius: 2, transition: 'width .2s' }} /></div>
                </div>
              )}
              {upload && <div style={{ position: 'absolute', top: 10, left: 10 }}><span className="cf-pill is-live"><Icon name="check" size={11} />Uploaded</span></div>}
            </div>
            {uploadErr && <div style={{ color: 'var(--red)', fontSize: 12.5, marginTop: 8 }}>{uploadErr}. <button className="cf-link" onClick={() => pick(file)}>Try again</button></div>}
            {file && <div style={{ fontSize: 11.5, color: 'var(--tx-dim)', marginTop: 8, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{file.name} {!busy && <button className="cf-link" onClick={() => fileRef.current?.click()}>Change</button>}</div>}
          </div>

          {/* Caption and timing */}
          <div style={{ flex: '1 1 420px', minWidth: 300, display: 'flex', flexDirection: 'column', gap: 16 }}>
            <div>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8 }}>
                <div style={{ fontSize: 13, fontWeight: 650 }}>Caption</div>
                <Btn size="sm" onClick={writeWithAi} disabled={!upload || aiBusy || busy}><Icon name="sparkle" size={13} />{aiBusy ? 'Writing' : caption ? 'Rewrite With AI' : 'Write It With AI'}</Btn>
              </div>
              <textarea className="cf-textarea" style={{ minHeight: 150 }} value={caption} onChange={e => setCaption(e.target.value)} placeholder={upload ? 'Write the caption, or let the AI write it from the video' : 'Upload a file first, or start typing'} />
              <input className="cf-input" style={{ marginTop: 8 }} value={tags} onChange={e => setTags(e.target.value)} placeholder="Hashtags, separated by spaces" />
              <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12.5, color: 'var(--tx-muted)', marginTop: 10, cursor: 'pointer' }}>
                <input type="checkbox" checked={fbOn} onChange={e => setFbOn(e.target.checked)} style={{ accentColor: 'var(--cyan)' }} />
                Use a different caption on Facebook
              </label>
              {fbOn && <textarea className="cf-textarea" style={{ minHeight: 90, marginTop: 8 }} value={fbCaption} onChange={e => setFbCaption(e.target.value)} placeholder="Facebook caption" />}
            </div>

            <div>
              <div style={{ fontSize: 13, fontWeight: 650, marginBottom: 8 }}>When</div>
              <Segmented value={mode} onChange={setMode} options={[{ value: 'now', label: 'Post Now' }, { value: 'pick', label: 'Pick a Date and Time' }, { value: 'queue', label: 'Regular Schedule' }]} />
              <div style={{ marginTop: 14 }}>
                {mode === 'now' && <div style={{ fontSize: 13, color: 'var(--tx-muted)', lineHeight: 1.6 }}>Goes to {platforms} as soon as you hit the button.{business.auto_post !== true && ' Publishing is paused for this brand, but this still goes out because you are posting it by hand.'} It does not use up the regular schedule.</div>}
                {mode === 'pick' && <DateTimePicker value={at} onChange={setAt} timezone={tz} activeDays={cad.activeDays} defaultTime={cad.times[0]} />}
                {mode === 'queue' && (
                  <div className="cf-grid cf-grid-2" style={{ gap: 10 }}>
                    {[{ v: 'next', t: 'Next in Line', d: 'Takes the next open slot on the schedule.' }, { v: 'end', t: 'End of the Queue', d: 'Goes after everything already scheduled.' }].map(o => (
                      <button key={o.v} type="button" onClick={() => setPosition(o.v)} className={`cf-choice ${position === o.v ? 'is-on' : ''}`}>
                        <div style={{ fontWeight: 650, fontSize: 13.5 }}>{o.t}</div>
                        <div style={{ fontSize: 12, color: 'var(--tx-muted)', marginTop: 3 }}>{o.d}</div>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '14px 20px', borderTop: '1px solid var(--bd)' }}>
          <div style={{ flex: 1, fontSize: 12.5, color: 'var(--tx-dim)' }}>
            {!file ? 'Start by adding a photo or video.' : !upload ? (uploadErr ? 'Upload failed.' : 'Uploading') : !caption.trim() ? 'Add a caption to continue.' : busy && mode === 'now' && isVid ? 'Instagram is processing the reel, this can take up to a minute.' : ''}
          </div>
          <Btn variant="ghost" onClick={close} disabled={busy}>Cancel</Btn>
          <Btn variant={mode === 'now' ? 'success' : 'primary'} onClick={submit} disabled={!ready || busy}>{busy ? (mode === 'now' ? 'Posting' : 'Saving') : submitLabel}</Btn>
        </div>
      </div>
    </div>
  );
}

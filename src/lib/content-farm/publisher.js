/**
 * Publisher
 *
 * Everything that actually puts a post on Instagram and Facebook lives here,
 * so the 5-minute cron and the "Post Now" button use the exact same code.
 *
 *   publishUpload(row, source)  claim the row, make sure the media file is
 *                               reachable, then publish. Images finish in one
 *                               call. Videos create an Instagram container
 *                               (status publishing_video) that pollVideo()
 *                               finishes once Instagram has processed it.
 *   pollVideo(row)              check one publishing_video row and finish it.
 *   cadenceVerdict(row)         may the regular schedule publish this now?
 *   autoPostsOnDay(...)         how many SCHEDULED posts a brand made that day.
 *   releaseStuckPosts()         rows stuck in 'posting' over 30 min -> failed.
 *
 * post_source records how each post went out:
 *   schedule  the regular cadence (null on older rows means the same)
 *   pinned    a post pinned by hand to an exact date and time
 *   post_now  the Post Now button
 * Only 'schedule' posts count toward the daily limit, so posting something
 * by hand never eats the regular schedule's slot.
 *
 * Path: src/lib/content-farm/publisher.js
 */

import { createClient } from '@supabase/supabase-js';
import { publishPost } from './poster';
import { normalizeCadence, utcToLocal, addDays, localToUTC } from './cadence';

const supabase = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL,
  process.env.SUPABASE_SERVICE_ROLE_KEY
);

const GRAPH_API = 'https://graph.facebook.com/v22.0';
export const OVERDUE_LIMIT_MS = 90 * 60 * 1000;
const STUCK_POSTING_MS = 30 * 60 * 1000;
const DO_BASE = () => (process.env.RENDER_SERVICE_URL || 'https://urchin-app-bqb4i.ondigitalocean.app').replace('/api/content-render', '');

export const PUBLISHABLE_BY_HAND = ['captioned', 'scheduled', 'approved', 'failed'];

// ── Helpers ─────────────────────────────────────────────────────

function wantsPlatform(business, platform) {
  const p = business.publish_to;
  if (!p) return true;
  return p === platform || p === 'both';
}

async function getToken(businessId, platform) {
  const { data } = await supabase
    .from('cf_platform_tokens')
    .select('*')
    .eq('business_id', businessId)
    .eq('platform', platform)
    .eq('status', 'active')
    .maybeSingle();
  return data || null;
}

function describeGraphError(err) {
  if (!err) return null;
  const parts = [];
  if (err.message) parts.push(err.message);
  if (err.type) parts.push(`type=${err.type}`);
  if (err.code != null) parts.push(`code=${err.code}`);
  if (err.error_subcode != null) parts.push(`subcode=${err.error_subcode}`);
  if (err.error_user_title) parts.push(`title=${err.error_user_title}`);
  if (err.error_user_msg) parts.push(`user_msg=${err.error_user_msg}`);
  if (err.fbtrace_id) parts.push(`trace=${err.fbtrace_id}`);
  return parts.join(' | ');
}

async function fetchPermalink(mediaId, accessToken) {
  if (!mediaId || !accessToken) return null;
  try {
    const r = await fetch(`${GRAPH_API}/${mediaId}?fields=permalink&access_token=${encodeURIComponent(accessToken)}`);
    const j = await r.json();
    return j.permalink || null;
  } catch { return null; }
}

async function notifyPostPublished(businessName, caption, permalink, fbError) {
  const apiKey = process.env.TELNYX_API_KEY;
  const from = process.env.TELNYX_FROM_NUMBER;
  const to = process.env.NOTIFY_PHONE_NUMBER;
  if (!apiKey || !from || !to) return;

  const preview = (caption || '').split('\n')[0].slice(0, 60);
  let body = `${businessName} posted\n"${preview}"${permalink ? `\n${permalink}` : ''}`;
  if (fbError) body += `\nFACEBOOK FAILED: ${String(fbError).slice(0, 120)}`;

  try {
    await fetch('https://api.telnyx.com/v2/messages', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
      body: JSON.stringify({ from, to, text: body }),
    });
  } catch (e) { console.log('[SMS] Notification failed (non-fatal):', e.message); }
}

// Make sure the media file is reachable; restore it from the backup if not.
async function resolveMediaUrl(row) {
  let mediaUrl = row.media_url;
  let reachable = false;
  try {
    const head = await fetch(mediaUrl, { method: 'HEAD' });
    reachable = head.ok;
  } catch { reachable = false; }
  if (reachable || !row.backup_url) return mediaUrl;

  console.log(`[PUBLISH] Media missing for ${row.filename}, restoring from backup`);
  try {
    const resp = await fetch(`${DO_BASE()}/api/media/restore`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ storage_path: row.storage_path, backup_url: row.backup_url }),
    });
    const data = await resp.json();
    if (data.restored && data.url) return data.url;
    console.error(`[PUBLISH] Restore failed: ${data.error || 'unknown'}`);
  } catch (e) { console.error(`[PUBLISH] Restore failed: ${e.message}`); }
  return mediaUrl;
}

// ── Publish one row ─────────────────────────────────────────────

/**
 * row must include cf_businesses. source: 'schedule' | 'pinned' | 'post_now'.
 * Returns { status: 'posted' | 'publishing_video' | 'failed' | 'skipped', ... }
 */
export async function publishUpload(row, source) {
  const business = row.cf_businesses;
  const isVideo = !!row.media_type?.includes('video');
  const allowed = source === 'post_now' ? PUBLISHABLE_BY_HAND : ['approved'];

  // Claim it. The status filter makes this atomic: if the cron and the
  // Post Now button race for the same row, only one of them gets it.
  const { data: claimed, error: claimErr } = await supabase
    .from('cf_content_uploads')
    .update({ status: 'posting', post_source: source, error_log: null, updated_at: new Date().toISOString() })
    .eq('id', row.id)
    .in('status', allowed)
    .select('id');

  if (claimErr) throw new Error(`Claim failed: ${claimErr.message}`);
  if (!claimed?.length) return { status: 'skipped', reason: 'already being published or not publishable' };

  console.log(`[PUBLISH] ${source}: "${row.filename}" for ${business.name} (${isVideo ? 'video' : 'image'})`);
  const mediaUrl = await resolveMediaUrl(row);
  const caption = row.instagram_caption || '';
  const hashtags = row.hashtags || [];

  try {
    if (isVideo) {
      const state = await createVideoContainers(row, business, caption, hashtags, mediaUrl);
      await supabase.from('cf_content_uploads').update({
        status: 'publishing_video',
        publish_state: state,
        fb_post_id: state.fb_post_id || null,
        fb_error: state.fb_error || null,
        error_log: null,
        updated_at: new Date().toISOString(),
      }).eq('id', row.id);

      if (state.fb_error) console.error(`[PUBLISH] FACEBOOK FAILED for ${row.filename}: ${state.fb_error}`);
      return {
        status: 'publishing_video',
        id: row.id,
        facebook: state.fb_post_id ? 'published' : (state.fb_error || state.fb_skipped || 'not attempted'),
      };
    }

    const result = await publishPost({
      business_id: business.id,
      render_output_url: mediaUrl,
      render_output_type: 'image/png',
      caption,
      facebook_caption: row.facebook_caption || '',
      hashtags,
      platform: business.publish_to || 'both',
    });
    const details = result.details || {};
    const igId = details.instagram || null;
    const fbId = details.facebook || null;
    const fbErr = details.facebook_error || null;

    let permalink = null;
    if (igId) {
      const igToken = await getToken(business.id, 'instagram');
      permalink = await fetchPermalink(igId, igToken?.access_token);
    }

    await supabase.from('cf_content_uploads').update({
      status: 'posted',
      platform_post_id: result.platform_post_id,
      ig_permalink: permalink,
      fb_post_id: fbId,
      fb_error: fbErr,
      error_log: details.instagram_error ? `instagram: ${details.instagram_error}` : null,
      posted_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    }).eq('id', row.id);

    await notifyPostPublished(business.name, caption, permalink || (fbId ? `https://www.facebook.com/${fbId}` : null), fbErr);
    return { status: 'posted', id: row.id, platform_post_id: result.platform_post_id, permalink, facebook: fbId || fbErr };
  } catch (err) {
    console.error(`[PUBLISH] Failed: ${err.message}`);
    await supabase.from('cf_content_uploads').update({
      status: 'failed',
      error_log: err.message,
      updated_at: new Date().toISOString(),
    }).eq('id', row.id);
    return { status: 'failed', id: row.id, error: err.message };
  }
}

// ── Video: create IG container, publish to FB ───────────────────

async function createVideoContainers(post, business, caption, hashtags, mediaUrl) {
  const tagLine = hashtags.map(h => (String(h).startsWith('#') ? h : '#' + h)).join(' ');
  const fullCaption = tagLine ? `${caption}\n\n${tagLine}` : caption;
  const videoUrl = mediaUrl || post.media_url;
  const state = {};

  if (wantsPlatform(business, 'instagram')) {
    const token = await getToken(business.id, 'instagram');
    if (!token) {
      state.ig_skipped = 'no active instagram token row';
    } else {
      const resp = await fetch(`${GRAPH_API}/${token.ig_user_id}/media`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          video_url: videoUrl,
          caption: fullCaption,
          media_type: 'REELS',
          // Studio videos design frame 0 as the cover; everything else keeps 3s in.
          thumb_offset: post.studio_context ? 0 : 3000,
          share_to_feed: true,
          access_token: token.access_token,
        }),
      });
      const container = await resp.json();
      if (container.error) throw new Error(`IG container failed: ${describeGraphError(container.error)}`);
      state.ig_container_id = container.id;
      state.ig_user_id = token.ig_user_id;
    }
  }

  if (wantsPlatform(business, 'facebook')) {
    const token = await getToken(business.id, 'facebook');
    if (!token) {
      state.fb_skipped = 'no active facebook token row';
    } else if (!token.fb_page_id) {
      state.fb_skipped = 'facebook token row has no fb_page_id';
    } else {
      try {
        // Page publishing needs a Page access token. Request ONLY
        // access_token: asking for tasks with a System User token fails.
        const pageTokenResp = await fetch(
          `${GRAPH_API}/${token.fb_page_id}?fields=access_token&access_token=${encodeURIComponent(token.access_token)}`
        );
        const pageTokenData = await pageTokenResp.json();

        if (pageTokenData.error) {
          state.fb_error = `page token lookup failed: ${describeGraphError(pageTokenData.error)}`;
        } else if (!pageTokenData.access_token) {
          state.fb_error = `no page access token returned for page ${token.fb_page_id}`;
        } else {
          const fbCaption = post.facebook_caption || caption;
          const description = tagLine ? `${fbCaption}\n\n${tagLine}` : fbCaption;
          const form = new URLSearchParams();
          form.set('file_url', videoUrl);
          form.set('description', description);
          form.set('access_token', pageTokenData.access_token);

          const fbResp = await fetch(`${GRAPH_API}/${token.fb_page_id}/videos`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body: form.toString(),
          });
          const rawBody = await fbResp.text();
          let fbResult;
          try { fbResult = JSON.parse(rawBody); }
          catch { fbResult = { error: { message: `non-JSON response (HTTP ${fbResp.status}): ${rawBody.slice(0, 300)}` } }; }

          if (fbResult.error) {
            state.fb_error = describeGraphError(fbResult.error);
            state.fb_http_status = fbResp.status;
          } else if (fbResult.id) {
            state.fb_post_id = fbResult.id;
          } else {
            state.fb_error = `unexpected response (HTTP ${fbResp.status}): ${rawBody.slice(0, 300)}`;
          }
        }
      } catch (fbErr) {
        state.fb_error = `exception: ${fbErr.message}`;
      }
    }
  }

  return state;
}

// ── Finish a video whose Instagram container is processing ──────

export async function pollVideo(pending) {
  try {
    let state = pending.publish_state;
    if (!state && pending.error_log) {
      try { state = JSON.parse(pending.error_log); } catch { state = {}; }
    }
    state = state || {};

    const fbPostId = pending.fb_post_id || state.fb_post_id || null;
    const fbError = pending.fb_error || state.fb_error || null;
    const bizName = pending.cf_businesses?.name || 'Unknown';

    if (!state.ig_container_id) {
      await supabase.from('cf_content_uploads').update({
        status: fbPostId ? 'posted' : 'failed',
        platform_post_id: fbPostId,
        fb_post_id: fbPostId,
        fb_error: fbError,
        posted_at: fbPostId ? new Date().toISOString() : null,
        error_log: fbPostId ? null : (fbError || 'no instagram container and no facebook post'),
        publish_state: null,
        updated_at: new Date().toISOString(),
      }).eq('id', pending.id);

      if (fbPostId) await notifyPostPublished(bizName, pending.instagram_caption, `https://www.facebook.com/${fbPostId}`, fbError);
      return { processed: true, id: pending.id, status: fbPostId ? 'posted' : 'failed' };
    }

    const igToken = await getToken(pending.business_id, 'instagram');
    if (!igToken) throw new Error('no active instagram token row while polling container');

    const checkResp = await fetch(
      `${GRAPH_API}/${state.ig_container_id}?fields=status_code,status&access_token=${encodeURIComponent(igToken.access_token)}`
    );
    const check = await checkResp.json();
    if (check.error) throw new Error(`container status check failed: ${describeGraphError(check.error)}`);
    const status = check.status_code;

    if (status === 'FINISHED') {
      // Claim the finish so the cron and Post Now never both publish it.
      const { data: mine } = await supabase
        .from('cf_content_uploads')
        .update({ status: 'posting', updated_at: new Date().toISOString() })
        .eq('id', pending.id)
        .eq('status', 'publishing_video')
        .select('id');
      if (!mine?.length) return { processed: false, id: pending.id, reason: 'being_finished_elsewhere' };

      const publishResp = await fetch(`${GRAPH_API}/${state.ig_user_id}/media_publish`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ creation_id: state.ig_container_id, access_token: igToken.access_token }),
      });
      const published = await publishResp.json();
      if (published.error) throw new Error(`IG publish failed: ${describeGraphError(published.error)}`);

      const platformPostId = published.id;
      const permalink = await fetchPermalink(platformPostId, igToken.access_token);

      await supabase.from('cf_content_uploads').update({
        status: 'posted',
        platform_post_id: platformPostId,
        ig_permalink: permalink,
        fb_post_id: fbPostId,
        fb_error: fbError,
        posted_at: new Date().toISOString(),
        publish_state: null,
        error_log: fbError ? `facebook: ${fbError}` : null,
        updated_at: new Date().toISOString(),
      }).eq('id', pending.id);

      await notifyPostPublished(bizName, pending.instagram_caption, permalink, fbError);
      return { processed: true, id: pending.id, status: 'posted', platform_post_id: platformPostId, permalink };
    }

    if (status === 'ERROR' || status === 'EXPIRED') {
      await supabase.from('cf_content_uploads').update({
        status: 'failed',
        publish_state: null,
        fb_post_id: fbPostId,
        fb_error: fbError,
        error_log: `IG container ${status}${check.status ? ` (${check.status})` : ''}${fbError ? ` | facebook: ${fbError}` : ''}`,
        updated_at: new Date().toISOString(),
      }).eq('id', pending.id);
      return { processed: true, id: pending.id, status: 'failed', error: `IG container ${status}` };
    }

    return { processed: false, id: pending.id, reason: 'video_still_processing', status };
  } catch (err) {
    console.error(`[PUBLISH] Video container check failed: ${err.message}`);
    await supabase.from('cf_content_uploads').update({
      status: 'failed',
      publish_state: null,
      error_log: err.message,
      updated_at: new Date().toISOString(),
    }).eq('id', pending.id);
    return { processed: true, id: pending.id, status: 'failed', error: err.message };
  }
}

// ── Cadence (regular schedule only) ─────────────────────────────

export const isScheduleSource = (s) => !s || s === 'schedule';

/** Scheduled (not hand-posted) posts a brand made on a local calendar day. */
export async function autoPostsOnDay(businessId, dateStr, tz) {
  const dayStart = localToUTC(dateStr, '00:00', tz).toISOString();
  const dayEnd = localToUTC(addDays(dateStr, 1), '00:00', tz).toISOString();
  const { data } = await supabase
    .from('cf_content_uploads')
    .select('id, status, post_source')
    .eq('business_id', businessId)
    .or(`and(status.eq.posted,posted_at.gte.${dayStart},posted_at.lt.${dayEnd}),status.eq.publishing_video,status.eq.posting`);
  return (data || []).filter(r => isScheduleSource(r.post_source)).length;
}

export async function cadenceVerdict(post) {
  const business = post.cf_businesses;
  const cad = normalizeCadence(business);
  const now = Date.now();
  const due = new Date(post.scheduled_for).getTime();

  if (now - due > OVERDUE_LIMIT_MS) {
    return { ok: false, reason: `overdue by ${Math.round((now - due) / 60000)} min` };
  }

  // Judge by the local day the post was scheduled for, so an 11:55 PM slot
  // picked up at 12:02 AM still counts against the right day.
  const local = utcToLocal(due, cad.timezone);
  if (!cad.activeDays.includes(local.weekday)) {
    return { ok: false, reason: `${local.weekday} is not an active day` };
  }

  const count = await autoPostsOnDay(business.id, local.date, cad.timezone);
  if (count >= cad.postsPerDay) {
    return { ok: false, reason: `daily limit reached (${count}/${cad.postsPerDay})` };
  }
  return { ok: true };
}

// ── Stuck rows ──────────────────────────────────────────────────

export async function releaseStuckPosts() {
  const cutoff = new Date(Date.now() - STUCK_POSTING_MS).toISOString();
  const { data } = await supabase
    .from('cf_content_uploads')
    .update({ status: 'failed', error_log: 'Stuck in posting for over 30 minutes. The publish call never finished, check the account before retrying.', updated_at: new Date().toISOString() })
    .eq('status', 'posting')
    .lt('updated_at', cutoff)
    .select('id');
  if (data?.length) console.log(`[PUBLISH] Released ${data.length} stuck posting row(s)`);
  return data?.length || 0;
}

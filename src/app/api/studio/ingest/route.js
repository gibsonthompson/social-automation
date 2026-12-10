/**
 * Studio Ingest: how the VoiceAI Studio hands a finished video to the Farm.
 *
 * Every call needs "Authorization: Bearer <STUDIO_INGEST_TOKEN>". The token
 * lives only in Vercel's env and in the studio's .env.
 *
 * POST { action: "upload_urls", business_slug, video_id, files: [{ name, content_type }] }
 *   Returns one signed upload URL per file in the content-media bucket. The
 *   studio PUTs each file straight to storage (videos are too big to pass
 *   through a Vercel function).
 *
 * POST { business_slug, video: { storage_path, cover_path, duration_s, width, height, size_bytes },
 *        studio: { video_id, format, pillar, hook_pattern, test, hook, one_idea, script,
 *                  claims: [{ claim, proof }], cta, audience, send_to, voice, banned_words },
 *        replace }
 *   Creates the post: checks the files are really in storage, writes the
 *   captions from the studio block only, saves the block on the upload
 *   (studio_context), puts it on the business's calendar in the next open
 *   slot and leaves it waiting for approval in Review. Never auto-approves.
 *   A video_id that is already in the Farm returns 409, unless replace is
 *   true and the old one hasn't posted.
 *
 *   Hand-written captions (no AI call): also send
 *     captions: { instagram_caption, facebook_caption, hashtags: [...] }
 *   and the Farm uses them exactly as given, after basic checks. Then the
 *   studio block only needs video_id (title, format, youtube_title and
 *   linkedin_text are kept on the post for reference). approve: true skips
 *   Review and puts the post straight on the schedule as approved, for
 *   posts Gibson has already checked himself.
 *
 * GET ?video_id=...&business_slug=...
 *   Where that video is now: status, scheduled time, permalink, captions.
 *
 * Path: src/app/api/studio/ingest/route.js
 */

import { NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';
import { bearerMatches } from '@/lib/auth';
import { generateStudioCaption, farmPillarFor, farmTypeFor } from '@/lib/content-farm/studio';
import { scheduleUploads, approvePost } from '@/lib/content-farm/scheduler';

export const dynamic = 'force-dynamic';
export const fetchCache = 'force-no-store';
export const maxDuration = 60;

const supabase = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL,
  process.env.SUPABASE_SERVICE_ROLE_KEY
);

const BUCKET = 'content-media';
const UNPOSTED = ['uploaded', 'analyzing', 'captioned', 'scheduled', 'approved', 'failed'];
const REQUIRED_STUDIO = ['video_id', 'format', 'hook', 'one_idea', 'script', 'cta'];
const ALLOWED_TYPES = { 'video/mp4': 'mp4', 'image/png': 'png', 'image/jpeg': 'jpg' };

const json = (body, status = 200) => NextResponse.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
const safeId = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9-]/g, '-').replace(/-+/g, '-').slice(0, 80);

function unauthorized(request) {
  if (!process.env.STUDIO_INGEST_TOKEN) return json({ error: 'Studio ingest is not set up. Add STUDIO_INGEST_TOKEN in Vercel.' }, 503);
  if (!bearerMatches(request, process.env.STUDIO_INGEST_TOKEN)) return json({ error: 'Unauthorized' }, 401);
  return null;
}

async function businessBySlug(slug) {
  if (!slug) return null;
  const { data } = await supabase.from('cf_businesses').select('*').eq('slug', slug).maybeSingle();
  return data;
}

function publicUrl(path) {
  return supabase.storage.from(BUCKET).getPublicUrl(path).data?.publicUrl || null;
}

async function existsInStorage(path) {
  const url = publicUrl(path);
  if (!url) return false;
  try { return (await fetch(url, { method: 'HEAD', cache: 'no-store' })).ok; } catch { return false; }
}

// ── GET: where is this video? ───────────────────────────────────

export async function GET(request) {
  const denied = unauthorized(request);
  if (denied) return denied;

  const { searchParams } = new URL(request.url);
  const videoId = searchParams.get('video_id');
  const business = await businessBySlug(searchParams.get('business_slug') || 'voiceai-connect');
  if (!videoId) return json({ error: 'video_id required' }, 400);
  if (!business) return json({ error: 'Unknown business_slug' }, 404);

  const { data, error } = await supabase
    .from('cf_content_uploads')
    .select('id, status, scheduled_for, posted_at, ig_permalink, fb_post_id, platform_post_id, error_log, instagram_caption, facebook_caption, hashtags, created_at')
    .eq('business_id', business.id)
    .eq('studio_context->>video_id', videoId)
    .order('created_at', { ascending: false });
  if (error) return json({ error: error.message }, 500);
  return json({ video_id: videoId, uploads: data || [] });
}

// ── POST ────────────────────────────────────────────────────────

export async function POST(request) {
  const denied = unauthorized(request);
  if (denied) return denied;

  let body;
  try { body = await request.json(); } catch { return json({ error: 'Invalid JSON' }, 400); }

  if (body.action === 'upload_urls') return handleUploadUrls(body);
  return handleIngest(body);
}

async function handleUploadUrls(body) {
  const business = await businessBySlug(body.business_slug);
  if (!business) return json({ error: 'Unknown business_slug' }, 404);
  const videoId = safeId(body.video_id);
  if (!videoId) return json({ error: 'video_id required' }, 400);
  const files = Array.isArray(body.files) ? body.files : [];
  if (!files.length || files.length > 4) return json({ error: 'files[] needs 1 to 4 entries' }, 400);

  const folder = `studio/${safeId(business.slug)}/${videoId}-${Date.now()}`;
  const out = [];
  for (const f of files) {
    const ext = ALLOWED_TYPES[f.content_type];
    if (!ext) return json({ error: `Unsupported content_type ${f.content_type}. Use video/mp4, image/png or image/jpeg.` }, 400);
    const name = `${safeId(String(f.name || 'file').replace(/\.[^.]+$/, ''))}.${ext}`;
    const path = `${folder}/${name}`;
    const { data, error } = await supabase.storage.from(BUCKET).createSignedUploadUrl(path);
    if (error) return json({ error: `Could not create an upload URL: ${error.message}` }, 500);
    out.push({ name: f.name, path, content_type: f.content_type, signed_url: data.signedUrl, public_url: publicUrl(path) });
  }
  return json({ uploads: out });
}

async function handleIngest(body) {
  const business = await businessBySlug(body.business_slug);
  if (!business) return json({ error: 'Unknown business_slug' }, 404);
  if (!business.active) return json({ error: `${business.name} is not active in the Farm.` }, 400);

  const video = body.video || {};
  const studio = body.studio || {};
  const manual = body.captions && typeof body.captions === 'object';

  // 1. Either hand-written captions, or a block with everything a caption needs.
  if (manual) {
    if (!String(studio.video_id || '').trim()) return json({ error: 'studio.video_id required' }, 400);
    const problems = checkManualCaptions(body.captions);
    if (problems.length) return json({ error: `Captions not accepted: ${problems.join(' | ')}` }, 400);
  } else {
    const missing = REQUIRED_STUDIO.filter(k => !String(studio[k] || '').trim());
    if (missing.length) return json({ error: `studio block is missing: ${missing.join(', ')}` }, 400);
    if (!Array.isArray(studio.claims) || studio.claims.some(c => !c?.claim || !c?.proof)) {
      return json({ error: 'studio.claims must list every claim with its proof.' }, 400);
    }
  }
  if (!video.storage_path || !video.storage_path.startsWith('studio/')) {
    return json({ error: 'video.storage_path must be a path returned by upload_urls.' }, 400);
  }

  // 2. The files are really there.
  if (!(await existsInStorage(video.storage_path))) return json({ error: 'The video file is not in storage. Upload it first.' }, 400);
  if (video.cover_path && !(await existsInStorage(video.cover_path))) return json({ error: 'The cover image is not in storage. Upload it first.' }, 400);

  // 3. One post per video_id, unless replacing one that hasn't posted.
  const { data: existing } = await supabase
    .from('cf_content_uploads')
    .select('id, status')
    .eq('business_id', business.id)
    .eq('studio_context->>video_id', studio.video_id);
  const live = (existing || []).filter(r => r.status !== 'failed');
  if (live.length) {
    const posted = live.find(r => !UNPOSTED.includes(r.status));
    if (!body.replace || posted) {
      return json({
        error: posted
          ? `${studio.video_id} has already gone out (${posted.status}). Give the new version a new video_id.`
          : `${studio.video_id} is already in the Farm. Send replace: true to swap it.`,
        existing: live,
      }, 409);
    }
    const { error: delErr } = await supabase.from('cf_content_uploads').delete().in('id', live.map(r => r.id));
    if (delErr) return json({ error: `Could not remove the old version: ${delErr.message}` }, 500);
  }

  // 4. Captions: hand-written ones as given (no AI call), otherwise from the studio block.
  const { caption, issues, attempts } = manual
    ? { caption: manualCaption(body.captions), issues: [], attempts: 0 }
    : await generateStudioCaption(studio, business);

  // 5. Create the post, then schedule it. Scheduling leaves it in Review.
  const batchId = `studio-${safeId(studio.video_id)}-${Date.now()}`;
  const now = new Date().toISOString();
  const studioContext = {
    ...studio,
    received_at: now,
    caption_attempts: attempts,
    caption_issues: issues,
    caption_fallback: Boolean(caption.fallback),
    caption_source: manual ? 'hand' : 'ai',
    duration_s: video.duration_s ?? null,
  };

  const { data: row, error: insErr } = await supabase.from('cf_content_uploads').insert({
    business_id: business.id,
    batch_id: batchId,
    filename: `${safeId(studio.video_id)}.mp4`,
    media_type: 'video/mp4',
    media_url: publicUrl(video.storage_path),
    storage_path: video.storage_path,
    file_size_bytes: Number(video.size_bytes) || null,
    thumbnail_url: video.cover_path ? publicUrl(video.cover_path) : null,
    status: 'captioned',
    ai_analysis: { source: 'studio' },
    content_description: studio.one_idea || studio.title || caption.instagram_caption.split('\n')[0],
    text_in_image: studio.hook || studio.title || null,
    content_pillar: farmPillarFor(studio.pillar, studio.format),
    content_type: farmTypeFor(studio.format),
    visual_mode: 'dark',
    mood: 'professional',
    industry_target: 'agency',
    has_statistic: /\d/.test(`${studio.hook || studio.title || ''} ${studio.one_idea || ''}`),
    instagram_caption: caption.instagram_caption,
    facebook_caption: caption.facebook_caption,
    hashtags: caption.hashtags,
    error_log: issues.length ? `Caption checks (used a safe fallback caption): ${issues.join(' | ')}` : null,
    studio_context: studioContext,
    created_at: now,
    updated_at: now,
  }).select('id').single();
  if (insErr) return json({ error: `Could not create the post: ${insErr.message}` }, 500);

  const schedule = await scheduleUploads(batchId);
  if (body.approve === true) await approvePost(row.id);
  const { data: saved } = await supabase
    .from('cf_content_uploads')
    .select('id, status, scheduled_for, instagram_caption, facebook_caption, hashtags')
    .eq('id', row.id)
    .single();

  return json({
    upload_id: row.id,
    status: saved?.status,
    scheduled_for: saved?.scheduled_for || null,
    waiting_for: body.approve === true ? 'its time slot (already approved)' : 'approval in the Farm Review screen',
    caption: saved ? { instagram: saved.instagram_caption, facebook: saved.facebook_caption, hashtags: saved.hashtags } : null,
    caption_issues: issues,
    schedule,
  });
}

// ── Hand-written captions ───────────────────────────────────────

const MAX_IG_CAPTION = 2200;

function cleanHashtags(tags) {
  return (Array.isArray(tags) ? tags : [])
    .map(t => String(t).trim().replace(/^#/, '').replace(/[^A-Za-z0-9_]/g, ''))
    .filter(Boolean);
}

function checkManualCaptions(c) {
  const problems = [];
  const ig = String(c.instagram_caption || '');
  const fb = String(c.facebook_caption || '');
  const tags = cleanHashtags(c.hashtags);
  if (!ig.trim()) problems.push('instagram_caption is empty');
  if (/[\u2014\u2013]/.test(`${ig}\n${fb}`)) problems.push('contains an em dash or en dash');
  if (/(^|\s)#[A-Za-z]/.test(`${ig}\n${fb}`)) problems.push('hashtags belong in the hashtags array, not in the caption text');
  const tagText = tags.length ? `\n\n${tags.map(t => '#' + t).join(' ')}` : '';
  if ((ig + tagText).length > MAX_IG_CAPTION) problems.push(`Instagram caption plus hashtags is over ${MAX_IG_CAPTION} characters`);
  if (tags.length > 30) problems.push('more than 30 hashtags');
  return problems;
}

function manualCaption(c) {
  const ig = String(c.instagram_caption).trim();
  return {
    instagram_caption: ig,
    facebook_caption: String(c.facebook_caption || '').trim() || ig,
    hashtags: cleanHashtags(c.hashtags),
  };
}

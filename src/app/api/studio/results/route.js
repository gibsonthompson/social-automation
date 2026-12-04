/**
 * Studio Results: what every studio video did, for the studio's weekly loop
 * (brain/weekly-loop.md, step 1). Read only.
 *
 * GET ?business_slug=voiceai-connect&days=30
 *   Needs "Authorization: Bearer <STUDIO_INGEST_TOKEN>".
 *   Returns each studio post with its studio block (format, pillar, hook
 *   pattern, test) and its metrics rows (48h and 7d windows, per platform).
 *
 * Path: src/app/api/studio/results/route.js
 */

import { NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';
import { bearerMatches } from '@/lib/auth';

export const dynamic = 'force-dynamic';
export const fetchCache = 'force-no-store';

const supabase = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL,
  process.env.SUPABASE_SERVICE_ROLE_KEY
);

const json = (body, status = 200) => NextResponse.json(body, { status, headers: { 'Cache-Control': 'no-store' } });

const METRIC_FIELDS = 'upload_id, platform, metric_window, pull_window, pulled_at, views, reach, plays, likes, comments, saves, shares, shares_sends, avg_watch_time_ms, completion_rate, share_to_reach, save_to_reach, followers_gained, profile_visits';

export async function GET(request) {
  if (!process.env.STUDIO_INGEST_TOKEN) return json({ error: 'Studio ingest is not set up. Add STUDIO_INGEST_TOKEN in Vercel.' }, 503);
  if (!bearerMatches(request, process.env.STUDIO_INGEST_TOKEN)) return json({ error: 'Unauthorized' }, 401);

  const { searchParams } = new URL(request.url);
  const slug = searchParams.get('business_slug') || 'voiceai-connect';
  const days = Math.min(Math.max(parseInt(searchParams.get('days') || '30', 10) || 30, 1), 365);

  const { data: business } = await supabase.from('cf_businesses').select('id, name, slug').eq('slug', slug).maybeSingle();
  if (!business) return json({ error: 'Unknown business_slug' }, 404);

  const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();
  const { data: uploads, error } = await supabase
    .from('cf_content_uploads')
    .select('id, status, scheduled_for, posted_at, ig_permalink, fb_post_id, studio_context, created_at')
    .eq('business_id', business.id)
    .not('studio_context', 'is', null)
    .gte('created_at', since)
    .order('created_at', { ascending: false });
  if (error) return json({ error: error.message }, 500);

  const ids = (uploads || []).map(u => u.id);
  let metrics = [];
  if (ids.length) {
    const { data: m, error: mErr } = await supabase
      .from('cf_content_performance')
      .select(METRIC_FIELDS)
      .in('upload_id', ids)
      .order('pulled_at', { ascending: true });
    if (mErr) return json({ error: mErr.message }, 500);
    metrics = m || [];
  }

  const byUpload = {};
  for (const row of metrics) (byUpload[row.upload_id] ||= []).push(row);

  return json({
    business: business.slug,
    days,
    posts: (uploads || []).map(u => {
      const s = u.studio_context || {};
      return {
        upload_id: u.id,
        video_id: s.video_id,
        format: s.format,
        pillar: s.pillar,
        hook_pattern: s.hook_pattern,
        hook: s.hook,
        test: s.test,
        status: u.status,
        scheduled_for: u.scheduled_for,
        posted_at: u.posted_at,
        ig_permalink: u.ig_permalink,
        metrics: byUpload[u.id] || [],
      };
    }),
  });
}

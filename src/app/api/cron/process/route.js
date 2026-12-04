/**
 * Process Cron - v5
 *
 * Called every 5 min by cron-job.org. One publish per run.
 *
 *   1. Rows stuck in 'posting' over 30 min are marked failed.
 *   2. One video waiting on Instagram processing is checked and finished.
 *   3. PINNED posts (schedule_locked) that are due go out first. A pinned
 *      post is one you set to an exact date and time by hand, so it ignores
 *      the cadence and goes out even if the brand's Publishing is paused.
 *   4. Otherwise the next due post on the REGULAR schedule goes out, only for
 *      brands with Publishing on, and only if the cadence allows it (active
 *      day, daily limit, not more than 90 minutes late). If not, the queue is
 *      re-flowed onto the cadence instead of posting.
 *
 * The actual publishing code lives in src/lib/content-farm/publisher.js and
 * is shared with the Post Now button.
 *
 * Path: src/app/api/cron/process/route.js
 */

import { NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';
import { publishUpload, pollVideo, cadenceVerdict, releaseStuckPosts } from '@/lib/content-farm/publisher';
import { rescheduleQueue } from '@/lib/content-farm/scheduler';

export const maxDuration = 60;
export const dynamic = 'force-dynamic';
export const fetchCache = 'force-no-store';

const supabase = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL,
  process.env.SUPABASE_SERVICE_ROLE_KEY
);

export async function GET(request) {
  const authHeader = request.headers.get('authorization');
  if (authHeader !== `Bearer ${process.env.CRON_SECRET}`) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  try {
    await releaseStuckPosts();

    // ── Videos waiting on Instagram ──
    const { data: pending } = await supabase
      .from('cf_content_uploads')
      .select('*, cf_businesses(*)')
      .eq('status', 'publishing_video')
      .order('updated_at', { ascending: true })
      .limit(1)
      .maybeSingle();

    let videoResult = null;
    if (pending) {
      videoResult = await pollVideo(pending);
      if (videoResult.processed) return NextResponse.json({ step: 'video', ...videoResult });
    }

    const nowIso = new Date().toISOString();

    // ── Pinned posts: exact time, no cadence, publish even if paused ──
    const { data: pinned, error: pinErr } = await supabase
      .from('cf_content_uploads')
      .select('*, cf_businesses(*)')
      .eq('status', 'approved')
      .eq('schedule_locked', true)
      .lte('scheduled_for', nowIso)
      .order('scheduled_for', { ascending: true })
      .limit(1)
      .maybeSingle();

    if (pinErr) throw new Error(`Fetch error: ${pinErr.message}`);
    if (pinned) {
      const result = await publishUpload(pinned, 'pinned');
      return NextResponse.json({ step: 'pinned', business: pinned.cf_businesses?.name, ...result });
    }

    // ── Regular schedule: Publishing on, cadence enforced ──
    const { data: nextPost, error: fetchErr } = await supabase
      .from('cf_content_uploads')
      .select('*, cf_businesses!inner(*)')
      .eq('status', 'approved')
      .eq('schedule_locked', false)
      .eq('cf_businesses.auto_post', true)
      .lte('scheduled_for', nowIso)
      .order('scheduled_for', { ascending: true })
      .limit(1)
      .maybeSingle();

    if (fetchErr) throw new Error(`Fetch error: ${fetchErr.message}`);
    if (!nextPost) return NextResponse.json({ processed: false, reason: 'no_due_posts', video: videoResult?.status || null });

    const verdict = await cadenceVerdict(nextPost);
    if (!verdict.ok) {
      const flow = await rescheduleQueue(nextPost.business_id);
      console.log(`[PROCESS] Cadence guard held ${nextPost.filename} for ${nextPost.cf_businesses.name}: ${verdict.reason}. Queue re-flowed (${flow.rescheduled} moved).`);
      return NextResponse.json({ processed: false, reason: 'cadence_guard', detail: verdict.reason, rescheduled: flow });
    }

    const result = await publishUpload(nextPost, 'schedule');
    return NextResponse.json({ step: 'schedule', business: nextPost.cf_businesses?.name, ...result });
  } catch (err) {
    console.error('[PROCESS] Error:', err.message);
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}

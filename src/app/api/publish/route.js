/**
 * Post Now
 *
 * POST /api/publish { upload_id }
 *
 * Publishes one post immediately, whatever its schedule. Works even when the
 * brand's Publishing is paused (you asked for it by hand) and does not count
 * toward the regular schedule's daily limit.
 *
 * Images finish right away. For videos Instagram needs time to process the
 * file, so this waits up to about 45 seconds and finishes the post itself;
 * if Instagram is still working after that, the 5-minute cron finishes it and
 * the response says so.
 *
 * Path: src/app/api/publish/route.js
 */

import { NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';
import { publishUpload, pollVideo, PUBLISHABLE_BY_HAND } from '@/lib/content-farm/publisher';

export const maxDuration = 60;
export const dynamic = 'force-dynamic';
export const fetchCache = 'force-no-store';

const supabase = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL,
  process.env.SUPABASE_SERVICE_ROLE_KEY
);

const wait = (ms) => new Promise(r => setTimeout(r, ms));

export async function POST(request) {
  let body;
  try { body = await request.json(); } catch { return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 }); }
  const { upload_id } = body;
  if (!upload_id) return NextResponse.json({ error: 'upload_id required' }, { status: 400 });

  const { data: row, error } = await supabase
    .from('cf_content_uploads')
    .select('*, cf_businesses(*)')
    .eq('id', upload_id)
    .maybeSingle();

  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  if (!row) return NextResponse.json({ error: 'Post not found' }, { status: 404 });
  if (row.status === 'posted') return NextResponse.json({ error: 'This post already went out.' }, { status: 400 });
  if (['posting', 'publishing_video'].includes(row.status)) return NextResponse.json({ error: 'This post is already publishing.' }, { status: 409 });
  if (!PUBLISHABLE_BY_HAND.includes(row.status)) return NextResponse.json({ error: `This post is still ${row.status}. Wait for its caption first.` }, { status: 400 });
  if (!row.instagram_caption?.trim()) return NextResponse.json({ error: 'Add a caption before posting.' }, { status: 400 });

  const started = Date.now();
  const result = await publishUpload(row, 'post_now');

  if (result.status === 'skipped') return NextResponse.json({ error: 'This post is already being published.' }, { status: 409 });
  if (result.status === 'failed') return NextResponse.json({ status: 'failed', error: result.error }, { status: 502 });
  if (result.status === 'posted') return NextResponse.json({ status: 'posted', permalink: result.permalink || null, facebook: result.facebook || null });

  // Video: give Instagram time to process, then finish it here.
  while (Date.now() - started < 48000) {
    await wait(5000);
    const { data: fresh } = await supabase
      .from('cf_content_uploads')
      .select('*, cf_businesses(*)')
      .eq('id', upload_id)
      .maybeSingle();
    if (!fresh) return NextResponse.json({ error: 'Post disappeared while publishing' }, { status: 500 });
    if (fresh.status === 'posting') continue; // the cron is finishing it right now
    if (fresh.status !== 'publishing_video') {
      return NextResponse.json({ status: fresh.status, permalink: fresh.ig_permalink || null, error: fresh.status === 'failed' ? fresh.error_log : undefined });
    }
    const polled = await pollVideo(fresh);
    if (polled.processed) {
      if (polled.status === 'failed') return NextResponse.json({ status: 'failed', error: polled.error }, { status: 502 });
      return NextResponse.json({ status: polled.status, permalink: polled.permalink || null });
    }
  }

  return NextResponse.json({
    status: 'publishing_video',
    message: 'Instagram is still processing the video. It will finish on its own within about 5 minutes.',
  });
}

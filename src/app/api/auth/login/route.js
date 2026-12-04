/**
 * POST /api/auth/login  { password }
 * Sets the signed session cookie when the password matches FARM_PASSWORD.
 *
 * Path: src/app/api/auth/login/route.js
 */

import { NextResponse } from 'next/server';
import { SESSION_COOKIE, authConfigured, createSessionValue, safeEqual } from '@/lib/auth';

export const dynamic = 'force-dynamic';

export async function POST(request) {
  if (!authConfigured()) {
    return NextResponse.json({ error: 'Login is not set up yet. Add FARM_PASSWORD and FARM_SESSION_SECRET in Vercel, then redeploy.' }, { status: 503 });
  }

  let body = {};
  try { body = await request.json(); } catch { /* empty */ }

  if (!safeEqual(body.password || '', process.env.FARM_PASSWORD)) {
    // A short pause makes guessing slow without bothering a real person.
    await new Promise(r => setTimeout(r, 800));
    return NextResponse.json({ error: 'That password is not right.' }, { status: 401 });
  }

  const session = await createSessionValue();
  const res = NextResponse.json({ ok: true });
  res.cookies.set(SESSION_COOKIE, session.value, {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax',
    path: '/',
    expires: session.expires,
  });
  return res;
}

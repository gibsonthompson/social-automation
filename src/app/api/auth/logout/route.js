/**
 * POST /api/auth/logout
 * Clears the session cookie.
 *
 * Path: src/app/api/auth/logout/route.js
 */

import { NextResponse } from 'next/server';
import { SESSION_COOKIE } from '@/lib/auth';

export const dynamic = 'force-dynamic';

export async function POST() {
  const res = NextResponse.json({ ok: true });
  res.cookies.set(SESSION_COOKIE, '', { httpOnly: true, path: '/', expires: new Date(0) });
  return res;
}

/**
 * Locks the whole Farm.
 *
 * Before this, every page and API route was open: anyone with the URL could
 * approve, reschedule, delete or re-caption posts for every business.
 *
 * Who gets in now:
 *   /login and /api/auth/*   open (the login form and its endpoints)
 *   /api/cron/*              only with "Authorization: Bearer CRON_SECRET"
 *                            (Vercel Cron sends this itself when CRON_SECRET is
 *                            set; external schedulers already send it). The old
 *                            "x-vercel-cron" header shortcut is gone: anyone
 *                            can send that header.
 *   /api/studio/*            open here, checked inside the route with
 *                            STUDIO_INGEST_TOKEN
 *   everything else          only with a valid signed session cookie
 *
 * If FARM_PASSWORD or FARM_SESSION_SECRET is missing, nothing gets in except
 * the cron and studio routes. It fails closed, never open.
 *
 * Path: src/middleware.js
 */

import { NextResponse } from 'next/server';
import { SESSION_COOKIE, verifySessionValue, bearerMatches } from '@/lib/auth';

export const config = {
  // Everything except Next's own static files and the site icons, so the
  // browser tab icon also shows on the login page.
  matcher: ['/((?!_next/static|_next/image|favicon.ico|icon.svg|apple-icon.png).*)'],
};

function deny(request, status, message) {
  if (request.nextUrl.pathname.startsWith('/api/')) {
    return NextResponse.json({ error: message }, { status });
  }
  const url = request.nextUrl.clone();
  url.pathname = '/login';
  url.search = '';
  return NextResponse.redirect(url);
}

export async function middleware(request) {
  const { pathname } = request.nextUrl;

  if (pathname === '/login' || pathname.startsWith('/api/auth/')) return NextResponse.next();

  if (pathname.startsWith('/api/cron/')) {
    return bearerMatches(request, process.env.CRON_SECRET)
      ? NextResponse.next()
      : NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  if (pathname.startsWith('/api/studio/')) return NextResponse.next();

  const ok = await verifySessionValue(request.cookies.get(SESSION_COOKIE)?.value);
  return ok ? NextResponse.next() : deny(request, 401, 'Sign in required');
}

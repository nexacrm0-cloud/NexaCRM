import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';

// SECURITY D3: Web Crypto (available in Edge runtime) — `node:crypto` is
// not, so we use `crypto.getRandomValues` instead of `crypto.randomBytes`.
function generateNonce(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i] as number);
  }
  return btoa(binary);
}

const PUBLIC_PATHS = [
  '/',
  '/login',
  '/register',
  '/accept-invitation',
  '/forgot-password',
  '/reset-password',
  '/two-factor',
  '/pricing',
  '/automation/pro',
  '/automatizaciones/pro',
  // Fixed public demo link (opens a new 7 day demo per visit).
  '/probar',
];

function buildCsp(nonce: string): string {
  const isDev = process.env.NODE_ENV === 'development';
  const sentryHost = process.env.NEXT_PUBLIC_SENTRY_HOST || 'sentry.io';
  // Hardcoded here (and not imported from next.config.js) because
  // next.config.js's `headers()` callback runs at build time, not per
  // request, so we cannot reuse its builder function here.
  const apiOrigin = (() => {
    const defaultApiBase =
      process.env.NODE_ENV === 'production'
        ? 'https://nexa.nexacrm.dpdns.org'
        : 'http://localhost:4000';
    return new URL(process.env.API_URL || defaultApiBase).origin;
  })();
  const turnstileHosts = 'https://challenges.cloudflare.com https://*.turnstile.cloudflare.com';
  if (isDev) {
    return [
      `default-src 'self'`,
      `script-src 'self' 'unsafe-eval' 'unsafe-inline' ${turnstileHosts}`,
      `style-src 'self' 'unsafe-inline'`,
      `img-src 'self' data: blob: https://avatars.githubusercontent.com http://localhost`,
      `connect-src 'self' ${apiOrigin} https://*.githubusercontent.com https://${sentryHost} ${turnstileHosts}`,
      `font-src 'self'`,
      `object-src 'none'`,
      `frame-ancestors 'none'`,
      `base-uri 'self'`,
      `form-action 'self'`,
      `frame-src 'self' ${turnstileHosts}`,
    ].join('; ');
  }
  // Production: script-src allows 'unsafe-inline' because Next.js 14 emits
  // hydration scripts (__next_f.push) that don't carry our nonce. Per the
  // CSP spec, having BOTH 'nonce-...' AND 'unsafe-inline' disables the
  // 'unsafe-inline' (browsers ignore it when a nonce is present), so we
  // omit the nonce entirely and rely on the inline allowance for hydration.
  //
  // The proper fix is upgrading to Next.js 15+ where nonce propagation
  // works natively (tracked as decision D1). Until then, this is the
  // only working configuration for Next.js 14.
  //
  // D3 (nonce-based CSP) is therefore partially reverted for script-src
  // only. The nonce is still issued per request and exposed via the
  // x-nonce response header for any future script that wants to opt in.
  // style-src keeps 'unsafe-inline' for the same Next.js reason.
  return [
    `default-src 'self'`,
    `script-src 'self' 'unsafe-inline' ${turnstileHosts}`,
    `style-src 'self' 'unsafe-inline'`,
    `img-src 'self' data: blob: https://avatars.githubusercontent.com http://localhost`,
    `connect-src 'self' ${apiOrigin} https://*.githubusercontent.com https://${sentryHost} ${turnstileHosts}`,
    `font-src 'self'`,
    `object-src 'none'`,
    `frame-ancestors 'none'`,
    `base-uri 'self'`,
    `form-action 'self'`,
    `frame-src 'self' ${turnstileHosts}`,
  ].join('; ');
}

export function middleware(request: NextRequest) {
  const nonce = generateNonce();

  // Clone request headers and attach the nonce so server components rendered
  // downstream can read it via `headers().get('x-nonce')`.
  const requestHeaders = new Headers(request.headers);
  requestHeaders.set('x-nonce', nonce);

  const response = NextResponse.next({ request: { headers: requestHeaders } });

  // SECURITY D3: emit the CSP with the per-request nonce. This replaces the
  // static CSP set by next.config.js for any response that flows through
  // the middleware (i.e. everything except static assets).
  response.headers.set('content-security-policy', buildCsp(nonce));
  response.headers.set('x-nonce', nonce);

  const { pathname } = request.nextUrl;
  const isPublic = PUBLIC_PATHS.some((p) => pathname === p || pathname.startsWith('/api/'));
  const refreshCookie =
    request.cookies.get('__Host-refresh_token')?.value ||
    request.cookies.get('refresh_token')?.value;

  if (!refreshCookie && !isPublic) {
    // Auth gating happens client-side; we still need the nonce on the response.
    return response;
  }

  return response;
}

export const config = {
  matcher: ['/((?!_next/static|_next/image|favicon.ico|.*\\.).*)'],
};

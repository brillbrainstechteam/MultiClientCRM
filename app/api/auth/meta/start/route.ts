import { randomBytes } from 'node:crypto';
import { NextResponse } from 'next/server';
import { cookies } from 'next/headers';
import { getSessionUser } from '@/lib/auth/session';
import { prisma } from '@/lib/db';
import { metaConfig } from '@/lib/meta/config';
import { launchExtras } from '@/lib/meta/embedded-signup';
import { publicOrigin } from '@/lib/http/origin';

/** The redirect_uri we own — must be identical here and in the exchange. */
export function metaRedirectUri(origin: string): string {
  return `${origin.replace(/\/+$/, '')}/api/auth/meta/callback`;
}

/**
 * Start Embedded Signup as a server-side redirect (not the JS-SDK popup).
 * We choose the redirect_uri, so the callback can exchange the code with the
 * exact same value — making OAuthException 36008 (redirect_uri mismatch)
 * structurally impossible.
 */
export async function GET(req: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.redirect(new URL('/login', publicOrigin(req)));
  if (!metaConfig.appId || !metaConfig.configId) {
    return NextResponse.json({ error: 'Meta app is not configured on the server.' }, { status: 500 });
  }

  const url = new URL(req.url);
  const path = url.searchParams.get('path') ?? 'existing';
  const state = randomBytes(16).toString('base64url');

  // Record progress so the client can resume if they abandon the Meta dialog.
  await prisma.onboardingSession
    .upsert({
      where: { tenantId: user.tenantId },
      create: { tenantId: user.tenantId, status: 'meta_launched', strategy: path },
      update: { status: 'meta_launched', strategy: path, errorMessage: null },
    })
    .catch(() => undefined);

  const store = await cookies();
  const cookieOpts = { httpOnly: true, sameSite: 'lax' as const, secure: process.env.NODE_ENV === 'production', path: '/', maxAge: 600 };
  store.set('meta_oauth_state', state, cookieOpts);
  // Preserve the chosen strategy across the redirect so the callback can skip
  // number registration for coexistence.
  store.set('meta_oauth_path', path, cookieOpts);

  // Version-correct extras — see lib/meta/embedded-signup.ts for why
  // sessionInfoVersion must not be sent on v4.
  const extras = launchExtras(path);

  const dialog = new URL(`https://www.facebook.com/${metaConfig.graphVersion}/dialog/oauth`);
  dialog.searchParams.set('client_id', metaConfig.appId);
  dialog.searchParams.set('config_id', metaConfig.configId);
  dialog.searchParams.set('response_type', 'code');
  dialog.searchParams.set('override_default_response_type', 'true');
  // publicOrigin, never url.origin: behind nginx the request's own URL is the
  // container's bind address, so this sent Meta
  // https://0.0.0.0:3000/api/auth/meta/callback and Meta refused it as
  // un-whitelisted. Every Google OAuth route here already used publicOrigin;
  // these two Meta routes were the ones that did not.
  dialog.searchParams.set('redirect_uri', metaRedirectUri(publicOrigin(req)));
  dialog.searchParams.set('state', state);
  dialog.searchParams.set('extras', JSON.stringify(extras));

  return NextResponse.redirect(dialog.toString());
}

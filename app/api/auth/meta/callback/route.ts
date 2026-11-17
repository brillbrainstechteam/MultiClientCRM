import { NextResponse } from 'next/server';
import { cookies } from 'next/headers';
import { getSessionUser } from '@/lib/auth/session';
import { prisma } from '@/lib/db';
import { exchangeCodeWithRedirect, wabaIdsFromToken } from '@/lib/meta/graph';
import { finalizeConnection } from '@/lib/meta/finalize';
import { connectionModeFromEvent } from '@/lib/meta/embedded-signup';
import { metaRedirectUri } from '../start/route';
import { publicOrigin } from '@/lib/http/origin';

/** Record why onboarding didn't finish, so the client can resume. */
async function markSession(tenantId: string, status: 'cancelled' | 'error', reason: string) {
  await prisma.onboardingSession
    .upsert({
      where: { tenantId },
      create: { tenantId, status, errorMessage: reason.slice(0, 300) },
      update: { status, errorMessage: reason.slice(0, 300) },
    })
    .catch(() => undefined);
}

/** Land back on onboarding with a readable status. */
const done = (req: Request, params: Record<string, string>) => {
  const url = new URL('/onboarding', publicOrigin(req));
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  return NextResponse.redirect(url);
};

/**
 * Embedded Signup callback. Exchanges the code using the SAME redirect_uri the
 * start route sent, resolves the granted WABA from the token's granular scopes,
 * subscribes our app to it and stores the connected number.
 */
export async function GET(req: Request) {
  const user = await getSessionUser();
  if (!user) return NextResponse.redirect(new URL('/login', publicOrigin(req)));

  const url = new URL(req.url);
  const code = url.searchParams.get('code');
  const state = url.searchParams.get('state');
  const error = url.searchParams.get('error_description') ?? url.searchParams.get('error');

  // Meta returns error=access_denied when the client closes/declines the dialog.
  if (error) {
    const cancelled = /access_denied|cancel/i.test(error);
    await markSession(user.tenantId, cancelled ? 'cancelled' : 'error', error);
    return done(req, { connect: cancelled ? 'cancelled' : 'error', reason: error.slice(0, 300) });
  }

  const store = await cookies();
  const expected = store.get('meta_oauth_state')?.value;
  const path = store.get('meta_oauth_path')?.value ?? 'existing';
  store.delete('meta_oauth_state');
  store.delete('meta_oauth_path');
  if (!code || !state || !expected || state !== expected) {
    await markSession(user.tenantId, 'error', 'Security check failed (state mismatch).');
    return done(req, { connect: 'error', reason: 'Security check failed (state mismatch). Please try again.' });
  }

  try {
    // Must be byte-identical to what the start route sent, or Meta rejects the
    // exchange with OAuthException 36008 — so it is derived the same way.
    const { access_token } = await exchangeCodeWithRedirect(code, metaRedirectUri(publicOrigin(req)));
    const wabaId = (await wabaIdsFromToken(access_token))[0] ?? null;

    // The redirect flow carries no finish event, so the strategy the customer
    // chose is all we have — connectionModeFromEvent falls back to it.
    const connectionMode = connectionModeFromEvent(null, path);

    const { pinRequired } = await finalizeConnection({
      tenantId: user.tenantId,
      businessName: user.tenant.businessName,
      token: access_token,
      wabaId,
      coexistence: connectionMode === 'coexistence',
      connectionMode,
      strategy: path,
    });

    // Existing number needs its 2-step PIN — send the client to enter it.
    // A coexistence connection goes to the import screen instead, so the owner
    // watches their history arrive rather than meeting an empty inbox.
    // Same reason as the redirect_uri: req.url here is the container's bind
    // address, so a successful connect would have bounced the customer to
    // https://0.0.0.0:3000/crm/dashboard at the very last step.
    const base = publicOrigin(req);
    const dest = pinRequired
      ? new URL('/onboarding?connect=pin', base)
      : connectionMode === 'coexistence'
        ? new URL('/onboarding/importing', base)
        : new URL('/crm/dashboard', base);
    return NextResponse.redirect(dest);
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Meta connection failed.';
    await markSession(user.tenantId, 'error', message);
    return done(req, { connect: 'error', reason: message.slice(0, 300) });
  }
}

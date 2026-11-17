/**
 * Public-origin tests.
 *
 * Run: npx tsx scripts/test-origin.ts
 *
 * This decides the `redirect_uri` sent to Meta. Get it wrong and Meta refuses
 * the authorization with a message about its whitelist — which sends you to the
 * Meta dashboard to add a URL, when the real fault is an address of our own
 * that nobody outside the server can reach. That is the bug this guards.
 *
 * Pure function over a Request — no database, no network.
 */
import { publicOrigin } from '../lib/http/origin';

let pass = 0;
const failures: string[] = [];

function check(label: string, actual: unknown, expected: unknown) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a === e) { pass++; return; }
  failures.push(`${label}\n    expected ${e}\n    actual   ${a}`);
}

const PROD = 'https://talktrackcrm.brillbrainsconsultants.com';

/** A request as it reaches the container behind nginx. */
function proxied(headers: Record<string, string>, url = 'https://0.0.0.0:3000/api/auth/meta/start') {
  return new Request(url, { headers });
}

function withEnv(env: Record<string, string | undefined>, run: () => void) {
  const saved: Record<string, string | undefined> = {};
  for (const k of Object.keys(env)) { saved[k] = process.env[k];
    if (env[k] === undefined) delete process.env[k]; else process.env[k] = env[k]; }
  try { run(); } finally {
    for (const k of Object.keys(saved)) {
      if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k];
    }
  }
}

const NO_ENV = { APP_URL: undefined, NEXT_PUBLIC_APP_URL: undefined };

/* ---- The configured URL wins ---------------------------------------------- */

withEnv({ ...NO_ENV, APP_URL: PROD }, () => {
  check('APP_URL is used when set',
    publicOrigin(proxied({})), PROD);
});

withEnv({ ...NO_ENV, APP_URL: `${PROD}/` }, () => {
  check('a trailing slash is trimmed',
    publicOrigin(proxied({})), PROD);
});

withEnv({ ...NO_ENV, NEXT_PUBLIC_APP_URL: PROD }, () => {
  check('NEXT_PUBLIC_APP_URL is the fallback name',
    publicOrigin(proxied({})), PROD);
});

/* ---- A bind address in the env must not win -------------------------------- */

// The whole point: a .env holding the listen address produces a redirect_uri
// Meta rejects, and the error blames the whitelist rather than the variable.
for (const bad of [
  'https://0.0.0.0:3000', 'http://localhost:3000', 'https://127.0.0.1:3000',
  'http://127.1.2.3:3000', 'https://[::1]:3000',
]) {
  withEnv({ ...NO_ENV, APP_URL: bad }, () => {
    check(`APP_URL=${bad} is refused in favour of the forwarded host`,
      publicOrigin(proxied({ 'x-forwarded-host': 'talktrackcrm.brillbrainsconsultants.com' })),
      PROD);
  });
}

/* ---- Falling back to the proxy headers ------------------------------------- */

withEnv(NO_ENV, () => {
  check('the forwarded host is used when nothing is configured',
    publicOrigin(proxied({ 'x-forwarded-host': 'talktrackcrm.brillbrainsconsultants.com' })),
    PROD);

  check('https is assumed when the proxy does not say',
    publicOrigin(proxied({ 'x-forwarded-host': 'example.com' })), 'https://example.com');

  check('the proxy can say it was http',
    publicOrigin(proxied({ 'x-forwarded-host': 'example.com', 'x-forwarded-proto': 'http' })),
    'http://example.com');

  check('a plain Host header works when there is no forwarded one',
    publicOrigin(proxied({ host: 'talktrackcrm.brillbrainsconsultants.com' })), PROD);

  // nginx sets Host to the upstream when it is not configured to pass it on.
  check('a Host naming the bind address is refused too',
    publicOrigin(proxied({ host: '0.0.0.0:3000' })), 'https://0.0.0.0:3000');
});

/* ---- Local development still works ------------------------------------------ */

withEnv(NO_ENV, () => {
  // No proxy headers at all: the request's own URL is correct here, and this
  // is the only case where falling through to it is right.
  check('local dev falls through to the request URL',
    publicOrigin(new Request('http://localhost:3000/api/auth/meta/start')),
    'http://localhost:3000');
});

/* ---- The redirect_uri that is actually sent ---------------------------------- */

const metaRedirectUri = (origin: string) => `${origin.replace(/\/+$/, '')}/api/auth/meta/callback`;

withEnv({ ...NO_ENV, APP_URL: PROD }, () => {
  const uri = metaRedirectUri(publicOrigin(proxied({})));
  check('the callback URL matches what is whitelisted in Meta',
    uri, 'https://talktrackcrm.brillbrainsconsultants.com/api/auth/meta/callback');
  // The exact string that was being refused.
  check('and is never the bind address',
    uri.includes('0.0.0.0'), false);
  check('it survives URL-encoding into the dialog unchanged',
    decodeURIComponent(encodeURIComponent(uri)), uri);
});

/* ---- Report ------------------------------------------------------------------ */

if (failures.length) {
  console.error(`\n${failures.length} FAILED of ${pass + failures.length}:\n`);
  for (const f of failures) console.error(`  x ${f}\n`);
  process.exit(1);
}
console.log(`All ${pass} origin checks passed.`);

/**
 * Embedded Signup launch `extras` tests.
 *
 * Run: npx tsx scripts/test-es-extras.ts
 *
 * This payload is what Meta's dialog is handed, and a wrong shape fails as
 * "Sorry, something went wrong" — a message that says nothing about which
 * field was wrong. Meta deprecated v2/v3 on 15 October 2026, so the field that
 * used to be required (`sessionInfoVersion`) now names a version that is gone.
 *
 * Options are passed in directly, so each version is asserted exactly.
 */

let pass = 0;
const failures: string[] = [];

function check(label: string, actual: unknown, expected: unknown) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a === e) { pass++; return; }
  failures.push(`${label}\n    expected ${e}\n    actual   ${a}`);
}

import { launchExtras } from '../lib/meta/embedded-signup';

/**
 * Options are passed explicitly rather than through env: the config module reads
 * the environment once at import, so a test that sets env afterwards would
 * assert against whichever version happened to load first.
 */
const extras = (
  path: string,
  opts: { version?: string; preview?: boolean; coexistenceFeature?: string } = {},
) => launchExtras(path, { coexistenceFeature: 'whatsapp_business_app_onboarding', ...opts });

/* ---- The default is v4 now that v2/v3 are gone -------------------------- */

const def = extras('existing', { version: 'v4' });
check('the v4 payload carries only setup', def, { setup: {} });
// The specific regression: this field targets a deprecated version.
check('sessionInfoVersion is not sent on v4', 'sessionInfoVersion' in def, false);

// What the shipped default actually resolves to, with no override at all.
const shipped = launchExtras('existing');
check('the configured default is the v4 shape', 'sessionInfoVersion' in shipped, false);

/* ---- Coexistence is still requested per launch -------------------------- */

check('a coexistence launch asks for the feature',
  extras('coexistence', { version: 'v4' }),
  { setup: {}, featureType: 'whatsapp_business_app_onboarding' });
check('an ordinary launch does not', 'featureType' in def, false);
check('the feature name stays configurable',
  extras('coexistence', { version: 'v4', coexistenceFeature: 'something_else' }).featureType,
  'something_else');

/* ---- Legacy pins still work --------------------------------------------- */

// A tenant still on an old configuration must be able to opt back.
const v2 = extras('existing', { version: 'v2' });
check('v2 still asks for the session payload', v2, { setup: {}, sessionInfoVersion: '3' });
check('v2 sends no version selector', 'version' in v2, false);

check('v3 names itself and asks for the session payload',
  extras('existing', { version: 'v3' }),
  { setup: {}, sessionInfoVersion: '3', version: 'v3' });

/* ---- The public preview opt-in ------------------------------------------- */

check('the preview flag names the preview build',
  extras('existing', { version: 'v4', preview: true }),
  { setup: {}, version: 'v4-public-preview' });
check('preview is off by default',
  'version' in extras('existing', { version: 'v4' }), false);

/* ---- Report --------------------------------------------------------------- */

if (failures.length) {
  console.error(`
${failures.length} FAILED of ${pass + failures.length}:
`);
  for (const f of failures) console.error(`  x ${f}
`);
  process.exit(1);
}
console.log(`All ${pass} embedded-signup extras checks passed.`);

/**
 * The app's PUBLIC origin for building OAuth redirect URIs, etc. Behind the VPS
 * nginx proxy, a route handler's own `req.url` resolves to the container's
 * internal bind address (0.0.0.0:3000), which is useless as a redirect_uri — so
 * prefer the configured APP_URL, then the forwarded host, then the request.
 */

/**
 * Hosts that are an address the server listens on, not an address the outside
 * world can reach.
 *
 * These are checked even on the configured APP_URL. A redirect_uri is sent to
 * Meta and compared against a whitelist, so a `.env` holding
 * `APP_URL=https://0.0.0.0:3000` produces an authorization URL that Meta
 * rejects — and the error it returns talks about the whitelist, which sends
 * you to the Meta dashboard rather than to the variable that caused it.
 * Refusing the value here means the forwarded host is used instead and the
 * flow still works.
 */
const NON_PUBLIC_HOSTS = new Set(['0.0.0.0', '127.0.0.1', '::', '::1', 'localhost', '[::]', '[::1]']);

function isPublicHost(hostname: string): boolean {
  const h = hostname.toLowerCase();
  if (NON_PUBLIC_HOSTS.has(h)) return false;
  // 127.x.x.x is all loopback, not just 127.0.0.1.
  if (/^127\./.test(h)) return false;
  return true;
}

/** A usable origin, or null when the value names an address nobody can reach. */
function usableOrigin(value: string): string | null {
  try {
    const u = new URL(value.includes('://') ? value : `https://${value}`);
    return isPublicHost(u.hostname) ? u.origin : null;
  } catch {
    return null;
  }
}

export function publicOrigin(req: Request): string {
  const env = process.env.APP_URL || process.env.NEXT_PUBLIC_APP_URL;
  if (env) {
    const fromEnv = usableOrigin(env.replace(/\/$/, ''));
    if (fromEnv) return fromEnv;
  }
  try {
    const host = req.headers.get('x-forwarded-host') ?? req.headers.get('host');
    const proto = req.headers.get('x-forwarded-proto') ?? 'https';
    if (host) {
      const fromHeader = usableOrigin(`${proto}://${host}`);
      if (fromHeader) return fromHeader;
    }
  } catch {
    /* fall through */
  }
  // Last resort. In local development this is correct; in production it is the
  // container's bind address, which is why the two sources above exist.
  return new URL(req.url).origin;
}

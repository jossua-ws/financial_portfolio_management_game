/**
 * Who may talk to this server.
 *
 * It runs on the player's own machine, where every web page open in the browser can reach
 * 127.0.0.1, and where other local servers serve pages too (another project in development, a
 * notebook, a documentation preview). Being served from this machine is therefore not enough to be
 * trusted: only the game's own interface is, by its exact origin (Vite on 127.0.0.1:5173 in
 * development, which proxies /api and /ws here and forwards both headers as is).
 */

/** `127.0.0.1` or `localhost`, with an optional port. Lower case only: that is how browsers serialise it. */
const LOCAL_AUTHORITY = /^(?:127\.0\.0\.1|localhost)(?::\d{1,5})?$/;

const HTTP = "http://";

/** The origins of the game's interface: the Vite development server, under both names of the loopback address. */
export const DEFAULT_ALLOWED_ORIGINS: readonly string[] = ["http://127.0.0.1:5173", "http://localhost:5173"];

/**
 * True for an origin of this machine written exactly as a browser sends it: `http://127.0.0.1[:port]`
 * or `http://localhost[:port]`, lower case, no path, no default port (80 is never written), no
 * leading zero. Anything else could be listed without ever matching a real `Origin` header.
 */
export function isLoopbackHttpOrigin(origin: string): boolean {
  if (!origin.startsWith(HTTP) || !LOCAL_AUTHORITY.test(origin.slice(HTTP.length))) return false;
  try {
    // Rejects a port above 65535, and any spelling the browser would normalise.
    return new URL(origin).origin === origin;
  } catch {
    return false;
  }
}

/**
 * Reads the `ALLOWED_ORIGINS` environment variable: exact origins separated by commas, added to the
 * default ones (for an interface served on another local port). Only `http://` origins of the
 * loopback address are accepted: a foreign origin can never be allowed by configuration.
 *
 * Throws when an entry is not one, so that a typo stops the server instead of silently allowing nothing.
 */
export function parseAllowedOrigins(value: string | undefined): string[] {
  const origins = [...DEFAULT_ALLOWED_ORIGINS];
  for (const entry of (value ?? "").split(",")) {
    const origin = entry.trim();
    if (origin === "") continue;
    if (!isLoopbackHttpOrigin(origin)) {
      throw new Error(
        `ALLOWED_ORIGINS: "${origin}" is not an origin of this machine. Expected http://127.0.0.1:<port> or http://localhost:<port>, separated by commas.`,
      );
    }
    if (!origins.includes(origin)) origins.push(origin);
  }
  return origins;
}

/**
 * Checks the `Origin` header of a WebSocket upgrade or of a state-changing request against the exact
 * list of allowed origins. A page served from another port of this machine is refused like any
 * foreign page, and so is the opaque origin "null" (file://, sandboxed frames).
 *
 * Browsers always send the header on those requests, so a request without one does not come from a
 * web page (curl, a script, a test): it is let through.
 */
export function isAllowedOrigin(
  originHeader: string | undefined,
  allowedOrigins: readonly string[] = DEFAULT_ALLOWED_ORIGINS,
): boolean {
  return originHeader === undefined || allowedOrigins.includes(originHeader);
}

/**
 * Checks the `Host` header of any request. A page that re-points its own domain name at 127.0.0.1
 * (DNS rebinding) is same-origin with this server as far as the browser is concerned, so it sends
 * no `Origin` on a GET; its `Host` header still carries the foreign name.
 */
export function isLocalHost(hostHeader: string | undefined): boolean {
  return hostHeader !== undefined && LOCAL_AUTHORITY.test(hostHeader);
}

/** True for `application/json`, with or without parameters such as `; charset=utf-8`. */
export function isJsonContentType(contentTypeHeader: string | undefined): boolean {
  if (contentTypeHeader === undefined) return false;
  const mediaType = contentTypeHeader.split(";", 1)[0] ?? "";
  return mediaType.trim().toLowerCase() === "application/json";
}

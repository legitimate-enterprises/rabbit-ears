// The one join of the server's origin with a path the server sent. A URL that may carry the
// device's token or a stream key comes only from here, so a path naming another host never
// takes either there.

declare const onServer: unique symbol;

/** An absolute URL on the server's own origin; only serverUrl makes one. */
export type ServerUrl = string & { readonly [onServer]: true };

// Anything a parser could read differently: control characters and whitespace (Unicode's too)
// and the backslash, which WHATWG reads as a slash in http(s) URLs.
const UNSAFE =
  // eslint-disable-next-line no-control-regex -- matching control characters is the point
  /[\u0000-\u0020\u007f-\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff\\]/;
// In the path: a second leading or inner slash, user info's "@", and an escape a later
// decoder (a proxy, a native player) could turn into a slash, backslash, "@", dot segment or
// control character. The server sends none of these in a path.
const UNSAFE_PATH = /\/\/|@|%(?:[01][0-9a-f]|2[0ef]|40|5c|7f)/i;

/**
 * base's origin followed by path, or undefined unless path is exactly one "/" and a path on it
 * (query and fragment free-form), so the result cannot leave base's origin. base is an http(s)
 * URL without user info; only its origin is kept.
 */
export function serverUrl(
  base: string | undefined,
  path: string | null | undefined,
): ServerUrl | undefined {
  if (!base || !path || path[0] !== "/" || UNSAFE.test(path)) return undefined;
  if (UNSAFE_PATH.test(path.split(/[?#]/, 1)[0])) return undefined;
  let origin: URL, url: URL;
  try {
    origin = new URL(base);
    url = new URL(path, origin.origin);
  } catch {
    return undefined;
  }
  if (!/^https?:$/.test(origin.protocol) || origin.username || origin.password) return undefined;
  return url.origin === origin.origin ? (url.href as ServerUrl) : undefined;
}

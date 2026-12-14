/**
 * Where a legacy hash address now lives: `#/movie/x?y` is `/movie/x?y`, and `#/admin/x` is the
 * admin app's `/admin/x`. Undefined for any other fragment, such as a sign-on's `#sso=`.
 */
export function fromLegacyHash(hash: string): { path: string; admin: boolean } | undefined {
  const m = /^#\/(.*)$/.exec(hash);
  if (!m) return undefined;
  const path = `/${m[1]}`;
  return {
    path,
    admin: path === "/admin" || path.startsWith("/admin/") || path.startsWith("/admin?"),
  };
}

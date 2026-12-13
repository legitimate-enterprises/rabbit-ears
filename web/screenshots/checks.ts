// The checks `make screenshots` makes before it starts and on each image it writes.

/** The store screenshot size: 1440×900 at 2×. */
export const VIEWPORT = { width: 1440, height: 900 };
export const SCALE = 2;

/** The named variables' values; throws naming every one unset. */
export function requireEnv<K extends string>(
  names: readonly K[],
  env: Record<string, string | undefined> = process.env,
): Record<K, string> {
  const missing = names.filter((n) => !env[n]);
  if (missing.length)
    throw new Error(
      `make screenshots needs ${missing.join(", ")}; set them in .envrc.local (see .envrc.local.sample)`,
    );
  return Object.fromEntries(names.map((n) => [n, env[n]!])) as Record<K, string>;
}

/** A PNG's pixel size, from its IHDR chunk. */
export function pngSize(png: Uint8Array) {
  const sig = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  if (png.length < 24 || sig.some((b, i) => png[i] !== b)) throw new Error("not a PNG");
  const v = new DataView(png.buffer, png.byteOffset, png.byteLength);
  return { width: v.getUint32(16), height: v.getUint32(20) };
}

/** Each account whose device count grew from `before` to `after`, as "account: 3 -> 5". */
export function grownDevices(before: Record<string, number>, after: Record<string, number>) {
  return Object.keys(after)
    .filter((k) => after[k] > (before[k] ?? 0))
    .map((k) => `${k}: ${before[k] ?? 0} -> ${after[k]}`);
}

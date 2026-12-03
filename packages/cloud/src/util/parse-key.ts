/**
 * Helpers for credential profile management.
 *
 * Two distinct things called "key prefix" historically:
 *   - the masked display form (first 15 chars + "...") for showing in
 *     `auth status` output without leaking the full key
 *   - the tenant-id segment encoded in the key shape
 *     `crismo_<tenantPrefix>_<secret>`
 *
 * `parseKeyPrefix` (in auth.ts) keeps the first meaning for backwards-compat.
 * `parseTenantPrefix` here returns the tenant-id segment.
 */

/**
 * Extract the tenant-id segment from an API key shaped like
 * `crismo_<tenantPrefix>_<secret>`.
 *
 * Falls back to the whole key (sans `crismo_`) when the second underscore
 * is missing — graceful degradation for unknown future key formats.
 */
export function parseTenantPrefix(apiKey: string): string {
  const stripped = apiKey.startsWith('crismo_') ? apiKey.slice(7) : apiKey;
  const underscore = stripped.indexOf('_');
  if (underscore < 0) return stripped;
  return stripped.slice(0, underscore);
}

/**
 * Convert a tenant `displayName` into a shell-friendly profile slug.
 *
 * Rules:
 *   - lowercase
 *   - strip diacritics (NFKD decompose, drop combining marks)
 *   - drop apostrophes (so "Fabian's" → "fabians", not "fabian-s")
 *   - replace remaining non-alphanumeric runs with a single "-"
 *   - trim leading/trailing "-"
 *   - fall back to "tenant" when the result would be empty (e.g. CJK-only)
 */
export function slugify(name: string): string {
  return (
    name
      .toLowerCase()
      .normalize('NFKD')
      .replace(/[\u0300-\u036f]/g, '')
      // eslint-disable-next-line no-irregular-whitespace
      .replace(/[''`´]/g, '')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'tenant'
  );
}

/**
 * Disambiguate a slug against existing slugs by appending an env suffix,
 * then `-2`, `-3`, … Returns the first slug not already in `existing`.
 *
 * Examples:
 *   disambiguateSlug("acme-inc",  "production", new Set([])) === "acme-inc"
 *   disambiguateSlug("acme-inc",  "production", new Set(["acme-inc"])) === "acme-inc-production"
 *   disambiguateSlug("acme-inc",  "production", new Set(["acme-inc","acme-inc-production"])) === "acme-inc-2"
 */
export function disambiguateSlug(
  slug: string,
  environment: string,
  existing: Set<string>,
): string {
  if (!existing.has(slug)) return slug;
  const envSuffixed = `${slug}-${environment}`;
  if (!existing.has(envSuffixed)) return envSuffixed;
  let n = 2;
  while (existing.has(`${slug}-${n}`)) n++;
  return `${slug}-${n}`;
}

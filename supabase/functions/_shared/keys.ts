// The project's API keys, read the new way with the legacy one as fallback.
//
// Supabase hands every function SUPABASE_SECRET_KEYS / SUPABASE_PUBLISHABLE_KEYS
// (JSON, keyed by name) beside the legacy SUPABASE_SERVICE_ROLE_KEY /
// SUPABASE_ANON_KEY. Once the legacy keys are switched off in the dashboard
// those two stop working, so every function reads through here: the new key
// when it is there, the legacy one only while it still is.

function fromJson(name: string): string {
  try { return String((JSON.parse(Deno.env.get(name) || '{}') || {})['default'] || '') }
  catch (_) { return '' }
}

/** Bypasses row level security. Server only. */
export function secretKey(): string {
  return fromJson('SUPABASE_SECRET_KEYS') || Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || ''
}

/** What a browser holds. Row level security applies. */
export function publishableKey(): string {
  return fromJson('SUPABASE_PUBLISHABLE_KEYS') || Deno.env.get('SUPABASE_ANON_KEY') || ''
}

/** Headers for one of our functions calling another with the secret key.
 *  A new key is not a JWT, so it goes on apikey only; a legacy key also
 *  rides on Authorization, which is what the receiving side used to read. */
export function secretHeaders(): Record<string, string> {
  const k = secretKey()
  const h: Record<string, string> = { apikey: k }
  if (k.startsWith('eyJ')) h['Authorization'] = 'Bearer ' + k
  return h
}

/** True when a request carries the secret key (new or legacy). */
export function carriesSecret(req: Request): boolean {
  const keys = [fromJson('SUPABASE_SECRET_KEYS'), Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || ''].filter(k => k.length > 0)
  const api = req.headers.get('apikey') || ''
  const auth = req.headers.get('Authorization') || ''
  return keys.some(k => api === k || auth === 'Bearer ' + k)
}

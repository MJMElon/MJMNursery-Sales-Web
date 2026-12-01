// Who is calling an Edge Function — asked the same way by every function
// that must not answer just anybody.
//
// The anon key ships in the web page, and with "verify JWT" on a function
// still accepts it: it IS a valid JWT. So "it came with a token" proves
// nothing. These two questions are what decide.

import { createClient } from "https://esm.sh/@supabase/supabase-js@2"
import { carriesSecret, publishableKey } from "./keys.ts"

/** Another of our own functions, calling with the service key (the Billplz
 *  webhook and verify do this to send the paid email). Never true for a
 *  browser: the service key is only in the functions' secrets. */
export function isServiceCall(req: Request): boolean {
  return carriesSecret(req)
}

/** A signed-in Sales Web staff member: the database's own is_salesweb_admin()
 *  asked as the caller, so it is the rule every table already uses. */
export async function isSalesStaff(req: Request): Promise<boolean> {
  const url = Deno.env.get('SUPABASE_URL') || ''
  const anon = publishableKey()
  const auth = req.headers.get('Authorization') || ''
  if (!url || !anon || !auth) return false
  const asCaller = createClient(url, anon, { global: { headers: { Authorization: auth } } })
  const { data: who } = await asCaller.auth.getUser()
  if (!who || !who.user) return false
  const { data: ok } = await asCaller.rpc('is_salesweb_admin')
  return ok === true
}

import { createClient } from '@supabase/supabase-js';

// Same Supabase project as every other MJM app (and as the static pages
// still living in public/). Defaults are the public client config; env
// vars allow pointing a build at a different project if ever needed.
export const SUPABASE_URL =
  import.meta.env.VITE_SUPABASE_URL || 'https://kibqjztozokohqmhqqqf.supabase.co';
export const SUPABASE_ANON_KEY =
  import.meta.env.VITE_SUPABASE_ANON_KEY ||
  'sb_publishable_Eqa20kX-1ZsH4BC9xRmSbg_7iFcjPWo';

// Default client options match the CDN setup the static pages use, so the
// stored session (sb-*-auth-token in localStorage) is shared between
// migrated React pages and not-yet-migrated static pages.
export const supabase = createClient(SUPABASE_URL, SUPABASE_ANON_KEY);

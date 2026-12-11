-- THE NELOS CASE FORM ON A SALES WEB MESSAGE OFFERS ONLY ITS OWN TITLES
--
-- It offered every active case category in NELOS, the FC Portal and audit
-- ones included (Request Drone Flight, Seal, Audit Plot and the rest),
-- which nobody raises from a customer message. A title is raised from a
-- system when its From System list (raise_modules) names that system or
-- reads any system. The Sales Web is no NELOS system of its own, so it is
-- offered the titles open to any system, plus any that names salesweb.
-- A title with an empty From System list is one the system opens by
-- itself and is never offered. Today that is Order Issue and Others.
--
-- Safe to run twice. A good result is one row listing the titles offered.

CREATE OR REPLACE FUNCTION public.salesweb_nelos_options()
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE v JSONB;
BEGIN
  IF NOT public.salesweb_is_message_staff() THEN
    RAISE EXCEPTION 'Staff only' USING ERRCODE = '42501';
  END IF;
  SELECT jsonb_build_object(
    'modules', COALESCE((SELECT jsonb_agg(jsonb_build_object('key', m.key, 'label', m.label) ORDER BY m.sort_order, m.label)
                           FROM public.nelos_modules m WHERE COALESCE(m.active, TRUE)), '[]'::jsonb),
    'categories', COALESCE((SELECT jsonb_agg(jsonb_build_object('name', c.name, 'module', c.module_key,
                                    'pic_seat_no', c.pic_seat_no, 'pic_user_id', c.pic_user_id,
                                    'default_days', c.default_days, 'default_priority', c.default_priority)
                                    ORDER BY c.sort_order, c.name)
                              FROM public.nelos_categories c
                             WHERE COALESCE(c.active, TRUE)
                               AND (c.raise_modules IS NULL
                                    OR '*' = ANY (c.raise_modules)
                                    OR 'salesweb' = ANY (c.raise_modules))), '[]'::jsonb),
    'people', COALESCE((SELECT jsonb_agg(jsonb_build_object('id', p.id,
                                    'name', COALESCE(NULLIF(btrim(p.full_name), ''), p.email), 'email', p.email,
                                    'module', h.primary_module, 'seat_no', h.seat_no)
                                    ORDER BY COALESCE(NULLIF(btrim(p.full_name), ''), p.email))
                          FROM mjm_private.nelos_assignable_users() p
                          LEFT JOIN public.nelos_handlers h ON h.user_id = p.id), '[]'::jsonb)
  ) INTO v;
  RETURN v;
END $function$;

NOTIFY pgrst, 'reload schema';

SELECT 'offered: ' || COALESCE(string_agg(c.name, ', ' ORDER BY c.sort_order, c.name), 'nothing') AS result
  FROM public.nelos_categories c
 WHERE COALESCE(c.active, TRUE)
   AND (c.raise_modules IS NULL OR '*' = ANY (c.raise_modules) OR 'salesweb' = ANY (c.raise_modules));

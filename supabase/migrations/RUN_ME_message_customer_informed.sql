-- Customer informed: a tick and a date in the Notes card of a Messages case.
-- The admin page saves it as its own event, kind informed, with the day
-- (YYYY-MM-DD) as the body, or an empty body when the tick is taken off.
-- Until now staff could insert only kind note, so the tick was refused.
-- This lets staff insert note or informed, and nothing else changes.
-- Safe to run twice.
--
-- A good result is one row reading:  note, informed  |  OK

DROP POLICY IF EXISTS salesweb_message_events_staff_note ON public.salesweb_message_events;
CREATE POLICY salesweb_message_events_staff_note ON public.salesweb_message_events
  FOR INSERT TO authenticated
  WITH CHECK (public.salesweb_is_message_staff()
              AND kind IN ('note', 'informed')
              AND actor_id = auth.uid());

NOTIFY pgrst, 'reload schema';

SELECT CASE WHEN pg_get_expr(polwithcheck, polrelid) LIKE '%informed%' THEN 'note, informed' ELSE 'note only' END AS staff_may_insert,
       CASE WHEN pg_get_expr(polwithcheck, polrelid) LIKE '%informed%' THEN 'OK' ELSE 'NOT OK' END AS result
FROM pg_policy
WHERE polrelid = 'public.salesweb_message_events'::regclass
  AND polname = 'salesweb_message_events_staff_note';

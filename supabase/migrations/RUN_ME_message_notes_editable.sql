-- Messages, section 5 Notes: a note can be edited by the person who wrote it,
-- and by nobody else. Safe to run twice.
--
-- What it does:
--   1. adds edited_at to salesweb_message_events, so an edited note says so
--   2. lets staff UPDATE an event only where it is a note and they wrote it
--   3. a trigger lets an edit change the body and nothing else, and stamps edited_at
-- Nothing is backfilled and no row is changed.
--
-- A good result is one row reading:  OK | OK | OK

ALTER TABLE public.salesweb_message_events ADD COLUMN IF NOT EXISTS edited_at TIMESTAMPTZ;

DROP POLICY IF EXISTS salesweb_message_events_own_note_edit ON public.salesweb_message_events;
CREATE POLICY salesweb_message_events_own_note_edit ON public.salesweb_message_events
  FOR UPDATE TO authenticated
  USING (public.salesweb_is_message_staff() AND kind = 'note' AND actor_id = auth.uid())
  WITH CHECK (public.salesweb_is_message_staff() AND kind = 'note' AND actor_id = auth.uid());

CREATE OR REPLACE FUNCTION public.salesweb_message_note_edit_guard()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.kind IS DISTINCT FROM OLD.kind
     OR NEW.actor_id IS DISTINCT FROM OLD.actor_id
     OR NEW.actor_name IS DISTINCT FROM OLD.actor_name
     OR NEW.message_id IS DISTINCT FROM OLD.message_id
     OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'Only the text of a note can be edited';
  END IF;
  IF NEW.body IS DISTINCT FROM OLD.body THEN
    NEW.edited_at := NOW();
  END IF;
  RETURN NEW;
END
$$;

DROP TRIGGER IF EXISTS salesweb_message_note_edit_guard ON public.salesweb_message_events;
CREATE TRIGGER salesweb_message_note_edit_guard
  BEFORE UPDATE ON public.salesweb_message_events
  FOR EACH ROW EXECUTE FUNCTION public.salesweb_message_note_edit_guard();

NOTIFY pgrst, 'reload schema';

SELECT
  CASE WHEN EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'salesweb_message_events' AND column_name = 'edited_at') THEN 'OK' ELSE 'NOT OK' END AS edited_at_column,
  CASE WHEN EXISTS (SELECT 1 FROM pg_policy WHERE polrelid = 'public.salesweb_message_events'::regclass AND polname = 'salesweb_message_events_own_note_edit') THEN 'OK' ELSE 'NOT OK' END AS edit_own_note_policy,
  CASE WHEN EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = 'public.salesweb_message_events'::regclass AND tgname = 'salesweb_message_note_edit_guard') THEN 'OK' ELSE 'NOT OK' END AS guard_trigger;

-- ORDER ISSUE: NELOS CASE NUMBERS ARE KEYED, NOT OPENED FROM HERE
--
-- The office took the Open a NELOS case form off the Order Issue card.
-- Step 2 is now a list of NELOS case numbers keyed by hand. A number that
-- matches a case in NELOS links to it (title, status, solved) and the
-- case is followed exactly like one opened here. A number NELOS does not
-- have is kept as typed and links by itself once such a case exists.
-- More than one number may be keyed, and each can be taken off again.
--
-- A number is matched on its letters and digits, so NLS-0280, nls0280
-- and NLS 0280 are one case. Digits alone (280) match the case with that
-- number.
--
-- And the office, the same day: an internal remark or note may be edited
-- or deleted by the person who wrote it, and nobody else. So the remark
-- remembers its author by login (issue_remark_by_id), only that login may
-- change or clear it, and a note may be deleted by its author. The notes
-- the decision writes (Order issue REJECTED and the rest) are not
-- deletable, because the reject reason the customer reads is one of them.
--
-- Safe to run twice. A good result is one row reading
--   case numbers column yes . link yes . unlink yes . list yes . follow yes . remark author yes . note delete yes

ALTER TABLE public.salesweb_messages ADD COLUMN IF NOT EXISTS nelos_case_nos TEXT[] NOT NULL DEFAULT '{}';

CREATE OR REPLACE FUNCTION public.salesweb_nelos_key(p TEXT)
 RETURNS TEXT
 LANGUAGE sql
 IMMUTABLE
AS $function$
  SELECT upper(translate(btrim(COALESCE(p, '')), ' -./_#', ''))
$function$;

CREATE OR REPLACE FUNCTION public.salesweb_nelos_find(p TEXT)
 RETURNS BIGINT
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  k  TEXT := public.salesweb_nelos_key(p);
  v  BIGINT;
BEGIN
  IF k = '' THEN RETURN NULL; END IF;
  SELECT c.id INTO v FROM public.nelos_cases c WHERE public.salesweb_nelos_key(c.case_no) = k ORDER BY c.id LIMIT 1;
  IF v IS NULL AND translate(k, '0123456789', '') = '' THEN
    SELECT c.id INTO v FROM public.nelos_cases c
     WHERE ltrim(translate(public.salesweb_nelos_key(c.case_no), 'ABCDEFGHIJKLMNOPQRSTUVWXYZ', ''), '0') = ltrim(k, '0')
       AND ltrim(k, '0') <> ''
     ORDER BY c.id LIMIT 1;
  END IF;
  RETURN v;
END $function$;

CREATE OR REPLACE FUNCTION public.salesweb_link_nelos_case(p_id uuid, p_no text)
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  m      public.salesweb_messages%ROWTYPE;
  v_who  TEXT;
  v_case BIGINT;
  v_no   TEXT;
BEGIN
  IF NOT public.salesweb_is_message_staff() THEN
    RAISE EXCEPTION 'Staff only' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO m FROM public.salesweb_messages WHERE salesweb_messages.id = p_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Case not found'; END IF;
  IF public.salesweb_nelos_key(p_no) = '' THEN RAISE EXCEPTION 'Key the NELOS case number'; END IF;
  IF m.subject = 'Order Issue' AND m.issue_decision IS NULL AND NULLIF(btrim(COALESCE(m.issue_remark, '')), '') IS NULL THEN
    RAISE EXCEPTION 'Write the remark first, then add the NELOS case number.';
  END IF;
  v_case := public.salesweb_nelos_find(p_no);
  IF v_case IS NOT NULL THEN
    SELECT upper(c.case_no) INTO v_no FROM public.nelos_cases c WHERE c.id = v_case;
  ELSE
    v_no := upper(btrim(p_no));
  END IF;
  IF EXISTS (SELECT 1 FROM unnest(m.nelos_case_nos) x WHERE public.salesweb_nelos_key(x) = public.salesweb_nelos_key(v_no)) THEN
    RAISE EXCEPTION 'NELOS case % is already on this case', v_no;
  END IF;
  SELECT COALESCE(NULLIF(btrim(full_name), ''), email) INTO v_who FROM public.shared_profiles WHERE shared_profiles.id = auth.uid();
  UPDATE public.salesweb_messages
     SET nelos_case_nos = array_append(nelos_case_nos, v_no),
         nelos_solved_at = NULL, nelos_solved_by = NULL,
         status = CASE WHEN status = 'New' THEN 'In Progress' ELSE status END
   WHERE salesweb_messages.id = p_id;
  INSERT INTO public.salesweb_message_events (message_id, kind, body, actor_id, actor_name)
  VALUES (p_id, 'nelos', 'NELOS case ' || v_no || CASE WHEN v_case IS NULL THEN ' added (not found in NELOS yet)' ELSE ' linked' END,
          auth.uid(), v_who);
  RETURN v_no;
END $function$;

CREATE OR REPLACE FUNCTION public.salesweb_unlink_nelos_case(p_id uuid, p_no text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  m      public.salesweb_messages%ROWTYPE;
  v_who  TEXT;
BEGIN
  IF NOT public.salesweb_is_message_staff() THEN
    RAISE EXCEPTION 'Staff only' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO m FROM public.salesweb_messages WHERE salesweb_messages.id = p_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Case not found'; END IF;
  SELECT COALESCE(NULLIF(btrim(full_name), ''), email) INTO v_who FROM public.shared_profiles WHERE shared_profiles.id = auth.uid();
  UPDATE public.salesweb_messages
     SET nelos_case_nos = ARRAY(SELECT x FROM unnest(m.nelos_case_nos) x
                                 WHERE public.salesweb_nelos_key(x) <> public.salesweb_nelos_key(p_no))
   WHERE salesweb_messages.id = p_id;
  INSERT INTO public.salesweb_message_events (message_id, kind, body, actor_id, actor_name)
  VALUES (p_id, 'nelos', 'NELOS case ' || upper(btrim(p_no)) || ' taken off', auth.uid(), v_who);
END $function$;

GRANT EXECUTE ON FUNCTION public.salesweb_link_nelos_case(uuid, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.salesweb_unlink_nelos_case(uuid, text) TO authenticated;

CREATE OR REPLACE FUNCTION public.salesweb_message_nelos_cases(p_id uuid)
 RETURNS TABLE(id bigint, case_no text, title text, status text, solved_at timestamp with time zone, solved_by text, created_at timestamp with time zone)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
BEGIN
  IF NOT public.salesweb_is_message_staff() THEN
    RAISE EXCEPTION 'Staff only' USING ERRCODE = '42501';
  END IF;
  RETURN QUERY
    WITH m AS (SELECT * FROM public.salesweb_messages WHERE salesweb_messages.id = p_id),
    keyed AS (
      SELECT k.no, k.ord, public.salesweb_nelos_find(k.no) AS cid
        FROM m, unnest(m.nelos_case_nos) WITH ORDINALITY AS k(no, ord)
    ),
    old AS (
      SELECT c.id AS cid FROM public.nelos_cases c, m
       WHERE c.id = m.nelos_case_id OR (c.source_module = 'salesweb' AND c.source_ref = m.ref)
    )
    SELECT c.id::BIGINT, COALESCE(c.case_no, k.no)::TEXT, c.title::TEXT,
           COALESCE(c.status, 'not_found')::TEXT,
           (CASE WHEN c.status IN ('resolved', 'closed') THEN COALESCE(c.resolved_at, c.closed_at) END)::TIMESTAMPTZ,
           (CASE WHEN c.status IN ('resolved', 'closed') THEN COALESCE(c.resolved_by, c.closed_by) END)::TEXT,
           c.created_at::TIMESTAMPTZ
      FROM keyed k LEFT JOIN public.nelos_cases c ON c.id = k.cid
    UNION ALL
    SELECT c.id::BIGINT, c.case_no::TEXT, c.title::TEXT, c.status::TEXT,
           (CASE WHEN c.status IN ('resolved', 'closed') THEN COALESCE(c.resolved_at, c.closed_at) END)::TIMESTAMPTZ,
           (CASE WHEN c.status IN ('resolved', 'closed') THEN COALESCE(c.resolved_by, c.closed_by) END)::TEXT,
           c.created_at::TIMESTAMPTZ
      FROM old o JOIN public.nelos_cases c ON c.id = o.cid
     WHERE NOT EXISTS (SELECT 1 FROM keyed k WHERE k.cid = o.cid);
END $function$;

CREATE OR REPLACE FUNCTION public.salesweb_follow_nelos()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE v_msg UUID; v_ref TEXT; v_left INT;
BEGIN
  FOR v_msg, v_ref IN
    SELECT m.id, m.ref FROM public.salesweb_messages m
     WHERE m.nelos_case_id = NEW.id
        OR (NEW.source_module = 'salesweb' AND m.ref = NEW.source_ref)
        OR public.salesweb_nelos_key(NEW.case_no) IN (SELECT public.salesweb_nelos_key(x) FROM unnest(m.nelos_case_nos) x)
  LOOP
    IF NEW.status IN ('resolved', 'closed') AND OLD.status NOT IN ('resolved', 'closed') THEN
      INSERT INTO public.salesweb_message_events (message_id, kind, body, actor_name)
      VALUES (v_msg, 'nelos', 'NELOS case ' || COALESCE(NEW.case_no, NEW.id::TEXT) || ' solved'
                              || COALESCE(' by ' || COALESCE(NEW.resolved_by, NEW.closed_by), '')
                              || COALESCE(': ' || NULLIF(btrim(COALESCE(NEW.resolution, NEW.close_remark)), ''), ''),
              COALESCE(NEW.resolved_by, NEW.closed_by, 'NELOS'));
      SELECT count(*) INTO v_left FROM public.salesweb_message_nelos_cases_all(v_msg) c
       WHERE c.id IS DISTINCT FROM NEW.id
         AND c.status NOT IN ('resolved', 'closed');
      IF v_left = 0 THEN
        UPDATE public.salesweb_messages
           SET nelos_solved_at = COALESCE(NEW.resolved_at, NEW.closed_at, NOW()),
               nelos_solved_by = COALESCE(NEW.resolved_by, NEW.closed_by)
         WHERE id = v_msg;
      END IF;
    ELSIF NEW.status NOT IN ('resolved', 'closed') AND OLD.status IN ('resolved', 'closed') THEN
      UPDATE public.salesweb_messages SET nelos_solved_at = NULL, nelos_solved_by = NULL WHERE id = v_msg;
      INSERT INTO public.salesweb_message_events (message_id, kind, body, actor_name)
      VALUES (v_msg, 'nelos', 'NELOS case ' || COALESCE(NEW.case_no, NEW.id::TEXT) || ' reopened', 'NELOS');
    END IF;
  END LOOP;
  RETURN NEW;
END $function$;

CREATE OR REPLACE FUNCTION public.salesweb_message_nelos_cases_all(p_id uuid)
 RETURNS TABLE(id bigint, status text)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  WITH m AS (SELECT * FROM public.salesweb_messages WHERE salesweb_messages.id = p_id)
  SELECT c.id::BIGINT, COALESCE(c.status, 'not_found')::TEXT
    FROM m, unnest(m.nelos_case_nos) k(no)
    LEFT JOIN public.nelos_cases c ON c.id = public.salesweb_nelos_find(k.no)
  UNION
  SELECT c.id::BIGINT, c.status::TEXT
    FROM public.nelos_cases c, m
   WHERE c.id = m.nelos_case_id OR (c.source_module = 'salesweb' AND c.source_ref = m.ref)
$function$;

ALTER TABLE public.salesweb_messages ADD COLUMN IF NOT EXISTS issue_remark_by_id UUID;

CREATE OR REPLACE FUNCTION public.salesweb_save_issue_remark(p_id uuid, p_remark text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  m      public.salesweb_messages%ROWTYPE;
  v_who  TEXT;
  v_rem  TEXT := NULLIF(btrim(COALESCE(p_remark, '')), '');
BEGIN
  IF NOT public.salesweb_is_message_staff() THEN
    RAISE EXCEPTION 'Staff only' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO m FROM public.salesweb_messages WHERE salesweb_messages.id = p_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Case not found'; END IF;
  IF m.subject <> 'Order Issue' THEN RAISE EXCEPTION 'Only an Order Issue has a remark'; END IF;
  IF m.issue_decision IS NOT NULL THEN RAISE EXCEPTION 'The case is already decided'; END IF;
  IF v_rem IS NULL THEN RAISE EXCEPTION 'Write the remark'; END IF;
  IF NULLIF(btrim(COALESCE(m.issue_remark, '')), '') IS NOT NULL
     AND m.issue_remark_by_id IS DISTINCT FROM auth.uid() THEN
    RAISE EXCEPTION 'Only the person who wrote the remark can change it' USING ERRCODE = '42501';
  END IF;
  SELECT COALESCE(NULLIF(btrim(full_name), ''), email) INTO v_who FROM public.shared_profiles WHERE shared_profiles.id = auth.uid();
  UPDATE public.salesweb_messages
     SET issue_remark = v_rem, issue_remark_by = v_who, issue_remark_by_id = auth.uid(), issue_remark_at = NOW(),
         status = CASE WHEN status = 'New' THEN 'In Progress' ELSE status END
   WHERE salesweb_messages.id = p_id;
END $function$;

CREATE OR REPLACE FUNCTION public.salesweb_clear_issue_remark(p_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  m  public.salesweb_messages%ROWTYPE;
BEGIN
  IF NOT public.salesweb_is_message_staff() THEN
    RAISE EXCEPTION 'Staff only' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO m FROM public.salesweb_messages WHERE salesweb_messages.id = p_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Case not found'; END IF;
  IF m.issue_decision IS NOT NULL THEN RAISE EXCEPTION 'The case is already decided'; END IF;
  IF m.issue_remark_by_id IS DISTINCT FROM auth.uid() THEN
    RAISE EXCEPTION 'Only the person who wrote the remark can delete it' USING ERRCODE = '42501';
  END IF;
  UPDATE public.salesweb_messages
     SET issue_remark = NULL, issue_remark_by = NULL, issue_remark_by_id = NULL, issue_remark_at = NULL
   WHERE salesweb_messages.id = p_id;
END $function$;

GRANT EXECUTE ON FUNCTION public.salesweb_clear_issue_remark(uuid) TO authenticated;

DROP POLICY IF EXISTS salesweb_message_events_own_note_delete ON public.salesweb_message_events;
CREATE POLICY salesweb_message_events_own_note_delete ON public.salesweb_message_events
  FOR DELETE TO authenticated
  USING (public.salesweb_is_message_staff() AND kind = 'note' AND actor_id = auth.uid()
         AND left(COALESCE(body, ''), 12) <> 'Order issue ');
GRANT DELETE ON public.salesweb_message_events TO authenticated;

NOTIFY pgrst, 'reload schema';

SELECT 'case numbers column ' ||
       CASE WHEN EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public'
                          AND table_name = 'salesweb_messages' AND column_name = 'nelos_case_nos') THEN 'yes' ELSE 'NO' END ||
       ' . link ' || CASE WHEN to_regprocedure('public.salesweb_link_nelos_case(uuid,text)') IS NOT NULL THEN 'yes' ELSE 'NO' END ||
       ' . unlink ' || CASE WHEN to_regprocedure('public.salesweb_unlink_nelos_case(uuid,text)') IS NOT NULL THEN 'yes' ELSE 'NO' END ||
       ' . list ' || CASE WHEN position('nelos_case_nos' IN pg_get_functiondef('public.salesweb_message_nelos_cases(uuid)'::regprocedure)) > 0 THEN 'yes' ELSE 'NO' END ||
       ' . follow ' || CASE WHEN position('nelos_case_nos' IN pg_get_functiondef('public.salesweb_follow_nelos()'::regprocedure)) > 0 THEN 'yes' ELSE 'NO' END ||
       ' . remark author ' || CASE WHEN to_regprocedure('public.salesweb_clear_issue_remark(uuid)') IS NOT NULL THEN 'yes' ELSE 'NO' END ||
       ' . note delete ' || CASE WHEN EXISTS (SELECT 1 FROM pg_policy WHERE polname = 'salesweb_message_events_own_note_delete') THEN 'yes' ELSE 'NO' END
       AS result;

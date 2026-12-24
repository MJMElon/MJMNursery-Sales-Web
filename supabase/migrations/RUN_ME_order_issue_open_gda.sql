-- Order Issue decision: Approved, then Open one of three.
--   1. An Exchange AL (EA-)   salesweb_decide_order_issue, unchanged
--   2. A GDA                  salesweb_approve_order_issue_gda, below. It opens
--      the GDA itself, off the DO the case names, numbered GDA- plus the DO
--      number, the same row the GDA page (operation_gda.html) writes. One DO
--      has one GDA, so a DO that already has one is refused.
--   3. No action required     salesweb_approve_order_issue_no_al, note reworded
--
-- Safe to run twice. Paste the whole file and press Run.
-- A good result reads: gda function = 1, lines function = 1, both granted = true.

ALTER TABLE public.salesweb_messages ADD COLUMN IF NOT EXISTS issue_gda TEXT;

-- The lines of the DO a case names, for the decision form to tick.
CREATE OR REPLACE FUNCTION public.salesweb_issue_do_lines(p_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
AS $fn$
DECLARE
  m   public.salesweb_messages%ROWTYPE;
  d   public.shared_do_records%ROWTYPE;
  g   TEXT;
  out JSONB := '[]'::jsonb;
  i   INT;
  dj  JSONB;
BEGIN
  IF NOT public.salesweb_is_message_staff() THEN
    RAISE EXCEPTION 'Staff only' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO m FROM public.salesweb_messages WHERE salesweb_messages.id = p_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Case not found'; END IF;
  IF NULLIF(btrim(COALESCE(m.do_number, '')), '') IS NULL THEN
    RETURN jsonb_build_object('do_number', NULL, 'found', false, 'lines', out);
  END IF;
  SELECT * INTO d FROM public.shared_do_records
   WHERE upper(btrim(do_number)) = upper(btrim(m.do_number))
   ORDER BY created_at DESC LIMIT 1;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('do_number', m.do_number, 'found', false, 'lines', out);
  END IF;
  SELECT gda_number INTO g FROM public.shared_gda WHERE upper(do_number) = upper(d.do_number) LIMIT 1;
  dj := to_jsonb(d);
  FOR i IN 1..5 LOOP
    IF COALESCE(dj ->> ('plot_' || i), '') <> '' OR COALESCE(dj ->> ('breed_' || i), '') <> ''
       OR COALESCE(NULLIF(dj ->> ('qty_' || i), '')::numeric, 0) <> 0 THEN
      out := out || jsonb_build_array(jsonb_build_object(
        'line', i, 'plot', dj ->> ('plot_' || i), 'breed', dj ->> ('breed_' || i),
        'batch', dj ->> ('batch_' || i), 'qty', COALESCE(NULLIF(dj ->> ('qty_' || i), '')::numeric, 0)));
    END IF;
  END LOOP;
  RETURN jsonb_build_object(
    'do_number', d.do_number, 'found', true,
    'cancelled', (COALESCE(d.status, '') ILIKE '%cancel%' OR COALESCE(d.remark, '') ILIKE '%[CANCELLED]%'),
    'gda_number', g, 'lines', out);
END $fn$;

-- 2. Approve and open the GDA.
CREATE OR REPLACE FUNCTION public.salesweb_approve_order_issue_gda(
  p_id UUID, p_lines JSONB, p_note TEXT)
RETURNS TEXT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $fn$
DECLARE
  m      public.salesweb_messages%ROWTYPE;
  d      public.shared_do_records%ROWTYPE;
  dj     JSONB;
  v_who  TEXT;
  v_note TEXT := NULLIF(btrim(COALESCE(p_note, '')), '');
  v_gda  TEXT;
  v_tot  INT := 0;
  v_lines JSONB := '[]'::jsonb;
  l      JSONB;
  v_line INT;
  v_qty  INT;
BEGIN
  IF NOT public.salesweb_is_message_staff() THEN
    RAISE EXCEPTION 'Staff only' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO m FROM public.salesweb_messages WHERE salesweb_messages.id = p_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Case not found'; END IF;
  IF m.subject <> 'Order Issue' THEN RAISE EXCEPTION 'Only an Order Issue can be approved or rejected'; END IF;
  IF m.issue_decision = 'approved' THEN RAISE EXCEPTION 'Already approved'; END IF;
  IF m.issue_decision IS NULL AND NULLIF(btrim(COALESCE(m.issue_remark, '')), '') IS NULL THEN
    RAISE EXCEPTION 'Write the remark first, then decide.';
  END IF;
  IF NULLIF(btrim(COALESCE(m.do_number, '')), '') IS NULL THEN
    RAISE EXCEPTION 'This case names no DO, so a GDA cannot be opened';
  END IF;
  SELECT * INTO d FROM public.shared_do_records
   WHERE upper(btrim(do_number)) = upper(btrim(m.do_number))
   ORDER BY created_at DESC LIMIT 1 FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'DO % is not in the system', m.do_number; END IF;
  IF COALESCE(d.status, '') ILIKE '%cancel%' OR COALESCE(d.remark, '') ILIKE '%[CANCELLED]%' THEN
    RAISE EXCEPTION 'DO % is cancelled', d.do_number;
  END IF;
  v_gda := 'GDA-' || btrim(d.do_number);
  PERFORM pg_advisory_xact_lock(hashtext('shared_gda:' || upper(v_gda)));
  IF EXISTS (SELECT 1 FROM public.shared_gda WHERE upper(do_number) = upper(d.do_number)) THEN
    RAISE EXCEPTION 'DO % already has a GDA. One DO has one GDA.', d.do_number;
  END IF;

  dj := to_jsonb(d);
  IF jsonb_typeof(p_lines) <> 'array' OR jsonb_array_length(p_lines) = 0 THEN
    RAISE EXCEPTION 'Tick at least one DO line and key its quantity';
  END IF;
  FOR l IN SELECT * FROM jsonb_array_elements(p_lines) LOOP
    v_line := NULLIF(l ->> 'line', '')::int;
    v_qty  := round(NULLIF(l ->> 'qty', '')::numeric)::int;
    IF v_line IS NULL OR v_line < 1 OR v_line > 5
       OR (COALESCE(dj ->> ('plot_' || v_line), '') = '' AND COALESCE(dj ->> ('breed_' || v_line), '') = '') THEN
      RAISE EXCEPTION 'DO % has no line %', d.do_number, COALESCE(v_line::text, '?');
    END IF;
    IF v_qty IS NULL OR v_qty < 1 THEN
      RAISE EXCEPTION 'Key the quantity for line %', v_line;
    END IF;
    IF v_lines @> jsonb_build_array(jsonb_build_object('line', v_line)) THEN
      RAISE EXCEPTION 'Line % is ticked twice', v_line;
    END IF;
    v_lines := v_lines || jsonb_build_array(jsonb_build_object('line', v_line, 'qty', v_qty));
    v_tot := v_tot + v_qty;
  END LOOP;

  SELECT COALESCE(NULLIF(btrim(full_name), ''), email) INTO v_who
    FROM public.shared_profiles WHERE shared_profiles.id = auth.uid();

  INSERT INTO public.shared_gda (gda_number, do_number, al_number, lines, total_qty, remark, created_by)
  VALUES (v_gda, d.do_number, NULLIF(btrim(COALESCE(d.al_number, '')), ''), v_lines, v_tot,
          'Shortage balance from DO No. ' || d.do_number || ' — Supplied. No additional stock deduction or billing.',
          v_who);

  UPDATE public.salesweb_messages
     SET issue_decision = 'approved', issue_decided_at = NOW(), issue_decided_by = v_who,
         issue_qty = v_tot, ex_al_number = NULL, issue_note = v_note, issue_gda = v_gda,
         status = CASE WHEN status = 'New' THEN 'In Progress' ELSE status END
   WHERE salesweb_messages.id = p_id;

  INSERT INTO public.salesweb_message_events (message_id, kind, body, actor_id, actor_name)
  VALUES (p_id, 'note',
          'Order issue APPROVED: ' || v_tot || ' seedlings. ' || v_gda || ' opened off DO ' || d.do_number
            || '. Solve the case once the GDA is signed.' || COALESCE(' Remark: ' || v_note, ''),
          auth.uid(), v_who);
  RETURN v_gda;
END $fn$;

-- 3. Approve, no action required. Nothing is opened.
CREATE OR REPLACE FUNCTION public.salesweb_approve_order_issue_no_al(
  p_id UUID, p_qty INTEGER, p_gda TEXT, p_note TEXT)
RETURNS TEXT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $fn$
DECLARE
  m      public.salesweb_messages%ROWTYPE;
  v_who  TEXT;
  v_note TEXT := NULLIF(btrim(COALESCE(p_note, '')), '');
  v_gda  TEXT := NULLIF(upper(btrim(COALESCE(p_gda, ''))), '');
BEGIN
  IF NOT public.salesweb_is_message_staff() THEN
    RAISE EXCEPTION 'Staff only' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO m FROM public.salesweb_messages WHERE salesweb_messages.id = p_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Case not found'; END IF;
  IF m.subject <> 'Order Issue' THEN RAISE EXCEPTION 'Only an Order Issue can be approved or rejected'; END IF;
  IF m.issue_decision = 'approved' THEN RAISE EXCEPTION 'Already approved'; END IF;
  IF m.issue_decision IS NULL AND NULLIF(btrim(COALESCE(m.issue_remark, '')), '') IS NULL THEN
    RAISE EXCEPTION 'Write the remark first, then decide.';
  END IF;
  IF p_qty IS NOT NULL AND p_qty < 1 THEN
    RAISE EXCEPTION 'The seedlings approved must be 1 or more, or left empty';
  END IF;
  SELECT COALESCE(NULLIF(btrim(full_name), ''), email) INTO v_who
    FROM public.shared_profiles WHERE shared_profiles.id = auth.uid();

  UPDATE public.salesweb_messages
     SET issue_decision = 'approved', issue_decided_at = NOW(), issue_decided_by = v_who,
         issue_qty = p_qty, ex_al_number = NULL, issue_note = v_note, issue_gda = v_gda,
         status = CASE WHEN status = 'New' THEN 'In Progress' ELSE status END
   WHERE salesweb_messages.id = p_id;

  INSERT INTO public.salesweb_message_events (message_id, kind, body, actor_id, actor_name)
  VALUES (p_id, 'note',
          'Order issue APPROVED. No action required.'
            || COALESCE(' GDA number ' || v_gda || '.', '')
            || COALESCE(' Remark: ' || v_note, ''),
          auth.uid(), v_who);
  RETURN COALESCE(v_gda, '');
END $fn$;

REVOKE ALL ON FUNCTION public.salesweb_issue_do_lines(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.salesweb_issue_do_lines(UUID) TO authenticated;
REVOKE ALL ON FUNCTION public.salesweb_approve_order_issue_gda(UUID, JSONB, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.salesweb_approve_order_issue_gda(UUID, JSONB, TEXT) TO authenticated;
REVOKE ALL ON FUNCTION public.salesweb_approve_order_issue_no_al(UUID, INTEGER, TEXT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.salesweb_approve_order_issue_no_al(UUID, INTEGER, TEXT, TEXT) TO authenticated;

NOTIFY pgrst, 'reload schema';

SELECT
  (SELECT count(*) FROM pg_proc WHERE proname = 'salesweb_approve_order_issue_gda') AS "gda function",
  (SELECT count(*) FROM pg_proc WHERE proname = 'salesweb_issue_do_lines') AS "lines function",
  has_function_privilege('authenticated', 'public.salesweb_approve_order_issue_gda(uuid,jsonb,text)', 'EXECUTE')
    AND has_function_privilege('authenticated', 'public.salesweb_issue_do_lines(uuid)', 'EXECUTE') AS "both granted";

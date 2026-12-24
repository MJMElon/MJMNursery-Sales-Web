-- Approve an Order Issue WITHOUT opening a replacement AL.
--
-- The usual approval (salesweb_decide_order_issue) creates an EA- AL for the
-- seedlings to replace. Sometimes the office settles the case with a GDA
-- instead, so this approves the case, records the seedlings and the GDA
-- number, and creates NO AL. The case is then closed with Solve Case once
-- the GDA is done, because no DO will ever solve it by itself.
--
-- Safe to run twice. Paste the whole file and press Run.
-- A good result reads: column issue_gda = 1, function = 1, granted = true.

ALTER TABLE public.salesweb_messages ADD COLUMN IF NOT EXISTS issue_gda TEXT;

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
  IF m.issue_decision = 'approved' THEN
    RAISE EXCEPTION 'Already approved';
  END IF;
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
          'Order issue APPROVED without a replacement AL'
            || COALESCE(': ' || p_qty || ' seedlings', '')
            || COALESCE('. GDA number ' || v_gda, '. A GDA will be opened')
            || '. Solve the case once the GDA is done.'
            || COALESCE(' Remark: ' || v_note, ''),
          auth.uid(), v_who);
  RETURN COALESCE(v_gda, '');
END $fn$;

REVOKE ALL ON FUNCTION public.salesweb_approve_order_issue_no_al(UUID, INTEGER, TEXT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.salesweb_approve_order_issue_no_al(UUID, INTEGER, TEXT, TEXT) TO authenticated;

NOTIFY pgrst, 'reload schema';

SELECT
  (SELECT count(*) FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'salesweb_messages' AND column_name = 'issue_gda') AS "column issue_gda",
  (SELECT count(*) FROM pg_proc WHERE proname = 'salesweb_approve_order_issue_no_al') AS "function",
  has_function_privilege('authenticated', 'public.salesweb_approve_order_issue_no_al(uuid,integer,text,text)', 'EXECUTE') AS "granted";

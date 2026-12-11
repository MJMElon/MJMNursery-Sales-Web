-- ORDER ISSUE: THE CUSTOMER SEES THE APPROVAL AND HOW IT WAS SOLVED
--
-- The customer case card shows the same two things the staff card shows:
--   1. the approval, with who approved it and when
--   2. how it was solved, which is the note saved with Solve Case (or the
--      note written when the case solved itself on collection), the same
--      note the staff card marks HOW IT WAS SOLVED
--
-- salesweb_my_messages now returns decided_by and decided_at, and its
-- solved_note is that note instead of the NELOS resolution text, read only
-- while the case is Resolved.
--
-- Safe to run twice. The check at the foot should read
-- "my_messages returns decided_by 1 of 1".

DROP FUNCTION IF EXISTS public.salesweb_my_messages();
CREATE FUNCTION public.salesweb_my_messages()
 RETURNS TABLE(ref text, subject text, kind text, message text, order_number text, has_photo boolean, status text, assigned_name text, assigned_phone text, created_at timestamp with time zone, resolved_at timestamp with time zone, issue_decision text, ex_al_number text, issue_qty integer, reject_reason text, booking_date date, booking_start text, booking_status text, collected_at timestamp with time zone, photo_paths text[], decision_note text, solved_note text, ex_dos jsonb, decided_by text, decided_at timestamp with time zone)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  SELECT m.ref::TEXT, m.subject::TEXT, m.kind::TEXT, m.message::TEXT, m.order_number::TEXT,
         (m.photo_path IS NOT NULL OR COALESCE(array_length(m.photo_paths, 1), 0) > 0)::BOOLEAN,
         m.status::TEXT, m.assigned_name::TEXT, m.assigned_phone::TEXT,
         m.created_at::TIMESTAMPTZ, m.resolved_at::TIMESTAMPTZ,
         m.issue_decision::TEXT, m.ex_al_number::TEXT, m.issue_qty::INTEGER,
         CASE WHEN m.issue_decision = 'rejected' THEN COALESCE(NULLIF(btrim(m.issue_note), ''), (
           SELECT substr(e.body, length('Order issue REJECTED. ') + 1)
             FROM public.salesweb_message_events e
            WHERE e.message_id = m.id AND left(e.body, length('Order issue REJECTED. ')) = 'Order issue REJECTED. '
            ORDER BY e.created_at DESC LIMIT 1)) END::TEXT,
         b.booking_date::DATE, b.start_time::TEXT, b.status::TEXT,
         m.collected_at::TIMESTAMPTZ,
         (CASE WHEN COALESCE(array_length(m.photo_paths, 1), 0) > 0 THEN m.photo_paths
               WHEN m.photo_path IS NOT NULL THEN ARRAY[m.photo_path] END)::TEXT[],
         COALESCE(NULLIF(btrim(m.issue_note), ''),
           CASE WHEN m.issue_decision = 'approved' THEN (
             SELECT NULLIF(btrim(substr(e.body, position(' Remark: ' IN e.body) + length(' Remark: '))), '')
               FROM public.salesweb_message_events e
              WHERE e.message_id = m.id
                AND left(e.body, length('Order issue APPROVED')) = 'Order issue APPROVED'
                AND position(' Remark: ' IN e.body) > 0
              ORDER BY e.created_at DESC LIMIT 1) END)::TEXT,
         (SELECT n.body
            FROM public.salesweb_message_events st
            JOIN public.salesweb_message_events n
              ON n.message_id = st.message_id
             AND n.kind IN ('note', 'nelos')
             AND n.created_at <= st.created_at + interval '1 second'
             AND n.created_at > st.created_at - interval '60 seconds'
           WHERE st.message_id = m.id
             AND st.kind = 'status'
             AND right(COALESCE(st.body, ''), length('Resolved')) = 'Resolved'
             AND m.status = 'Resolved'
           ORDER BY st.created_at DESC, n.created_at DESC
           LIMIT 1)::TEXT,
         (SELECT jsonb_agg(jsonb_build_object(
                   'do_number', d.do_number, 'delivery_date', d.delivery_date, 'total_qty', d.total_qty,
                   'status', d.status, 'created_at', d.created_at, 'image_url', d.image_url,
                   'seal_ranges', d.seal_ranges, 'seal_qty', d.seal_qty,
                   'signed_url', NULLIF(btrim(COALESCE(d.manual_signed_url, '')), ''),
                   'pdf_path', (SELECT o.name FROM storage.objects o
                                 WHERE o.bucket_id = 'order-attachments'
                                   AND o.name = 'do-pdfs/' || d.al_number || '/' || replace(replace(d.do_number, '/', '_'), chr(92), '_') || '.pdf'
                                 LIMIT 1))
                   ORDER BY d.created_at)
            FROM public.shared_do_records d
           WHERE m.ex_al_number IS NOT NULL
             AND upper(btrim(d.al_number)) = upper(btrim(m.ex_al_number))
             AND COALESCE(d.status, '') <> 'Cancelled'
             AND position('[CANCELLED]' IN COALESCE(d.remark, '')) = 0),
         m.issue_decided_by::TEXT, m.issue_decided_at::TIMESTAMPTZ
    FROM public.salesweb_messages m
    LEFT JOIN LATERAL (
      SELECT cb.booking_date, cb.start_time, cb.status
        FROM public.shared_collection_bookings cb
       WHERE m.ex_al_number IS NOT NULL
         AND upper(btrim(cb.al_number)) = upper(btrim(m.ex_al_number))
         AND lower(COALESCE(cb.status, '')) <> 'cancelled'
       ORDER BY cb.booking_date DESC, cb.created_at DESC
       LIMIT 1) b ON TRUE
   WHERE auth.uid() IS NOT NULL
     AND m.user_id = auth.uid()
   ORDER BY m.created_at DESC
$function$;
GRANT EXECUTE ON FUNCTION public.salesweb_my_messages() TO anon, authenticated;

NOTIFY pgrst, 'reload schema';

SELECT 'my_messages returns decided_by ' ||
       (SELECT count(*) FROM pg_proc WHERE proname = 'salesweb_my_messages' AND 'decided_by' = ANY (proargnames))
       || ' of 1' AS result;

/* ═══════════════════════════════════════════════════════════════════
   admin-messages.js — the Messages tab: Contact Us enquiries & complaints

   Where a message comes from
     The storefront Contact Us form → salesweb_submit_message() → a row in
     salesweb_messages with a reference like MSG-00042. A logged-in
     customer also sees it, and its status, under My Account → Messages.

   What the office does with it here
     1. Assign it to a PIC and press Assign & Notify. Settings ⚙ keeps the
        list of people who can be assigned, with their email and the
        WhatsApp number each one uses.
     2. Assign & Notify emails the PIC the case, and the customer who will
        contact them and from which number (edge function
        message-notify), and sends the customer the same on WhatsApp
        from the nursery number (edge function whatsapp, set up on the
        WhatsApp tab).
     3. The PIC contacts the customer from their OWN WhatsApp (the
        "WhatsApp customer" button), and records what happened as a
        note. Notes are never shown to the customer.
     4. Solve Case closes it off and tells the customer, and the people
        ticked for "Case solved". Status moves New → In Progress →
        Solved (stored as Resolved); nobody picks it by hand.

   The history (status changes, assignments, WhatsApp sends) is written by
   a database trigger, not by this file, so it is the same however the
   row was changed. Settings ⚙ also keeps who is told when a new case
   comes in and when one is solved.

   SQL: supabase/migrations/contact_messages.sql
   ═══════════════════════════════════════════════════════════════════ */

var MSG_ROWS = [];
var MSG_VIEW = 'open';          // open | New | In Progress | Resolved | Closed | all
var MSG_HANDLERS = [];        // the people on the Settings list (salesweb_message_assignees)
var MSG_CURRENT = null;         // the message open in the modal
var MSG_PHOTO_BUCKET = 'contact-message-photos';

// Malaysian numbers as WhatsApp wants them: digits only, country code
// first. Same rule as waNumber() in supabase/functions/message-notify and
// supabase/functions/whatsapp
// and pWaNumber() in the storefront — change all three.
function waNumber(raw) {
  var d = String(raw || '').replace(/\D/g, '');
  if (!d) return '';
  if (d.indexOf('60') === 0) return d;
  if (d.charAt(0) === '0') return '6' + d;
  if (d.charAt(0) === '1' && d.length >= 9 && d.length <= 10) return '60' + d;
  return d;
}

function msgStatusBadge(s) {
  return { 'New': 'badge-amber', 'In Progress': 'badge-blue', 'Resolved': 'badge-green', 'Closed': 'badge-grey' }[s] || 'badge-grey';
}

function msgWhen(d) {
  if (!d) return '—';
  var t = new Date(d);
  return t.toLocaleDateString('en-MY', { day: '2-digit', month: 'short', year: 'numeric' }) + ' ' +
         t.toLocaleTimeString('en-MY', { hour: '2-digit', minute: '2-digit' });
}

function msgAgo(d) {
  var mins = Math.floor((Date.now() - new Date(d).getTime()) / 60000);
  if (mins < 60) return Math.max(mins, 1) + 'm ago';
  var h = Math.floor(mins / 60);
  if (h < 48) return h + 'h ago';
  return Math.floor(h / 24) + 'd ago';
}

function msgIsOpen(m) { return m.status === 'New' || m.status === 'In Progress'; }

// Whole days since the case came in. A solved case shows how many days
// it took. An open one goes red from 3 days.
function msgRaisedDays(m) {
  var day = 86400000;
  if (!msgIsOpen(m) && m.resolved_at) {
    var took = Math.floor((new Date(m.resolved_at) - new Date(m.created_at)) / day);
    return '<span style="color:var(--ink4);font-size:12px;">took ' + (took < 1 ? 'under a day' : took + ' day' + (took === 1 ? '' : 's')) + '</span>';
  }
  var d = Math.floor((Date.now() - new Date(m.created_at).getTime()) / day);
  var txt = d < 1 ? 'Today' : d + ' day' + (d === 1 ? '' : 's');
  return '<span style="font-weight:700;' + (d >= 3 && msgIsOpen(m) ? 'color:var(--red);' : '') + '">' + txt + '</span>';
}

// The DO tracker (Admin Portal only, the customer never sees it). A case
// naming a DO carries that DO date (do_date, filled by a trigger). Two
// rules hang off it: the case should be SUBMITTED within 7 days of the DO
// date, and SOLVED within 14 days of it. Days are Malaysian calendar days.
var MSG_SUBMIT_WITHIN = 7, MSG_SOLVE_WITHIN = 14;
function msgMyDay(ts) { return ts ? new Date(ts).toLocaleDateString('en-CA', { timeZone: 'Asia/Kuala_Lumpur' }) : ''; }
function msgDayNo(ymd) { var p = String(ymd || '').slice(0, 10).split('-'); return p.length === 3 ? Date.UTC(+p[0], +p[1] - 1, +p[2]) / 86400000 : NaN; }
function msgDayText(ymd) { var n = msgDayNo(ymd); return isNaN(n) ? '—' : new Date(n * 86400000).toLocaleDateString('en-MY', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'UTC' }); }
function msgDoTrack(m) {
  if (!m || !m.do_date) return null;
  var doN = msgDayNo(m.do_date);
  if (isNaN(doN)) return null;
  var lag = msgDayNo(msgMyDay(m.created_at)) - doN;
  var dueN = doN + MSG_SOLVE_WITHIN;
  var solved = (m.status === 'Resolved' || m.status === 'Closed');
  var endDay = solved ? msgMyDay(m.resolved_at || m.collected_at) : '';
  var t = { doDate: m.do_date, lag: lag, inWindow: lag <= MSG_SUBMIT_WITHIN, due: new Date(dueN * 86400000).toISOString().slice(0, 10), solved: solved };
  if (solved && endDay) { t.solvedLate = msgDayNo(endDay) - dueN; t.onTime = t.solvedLate <= 0; }
  else { t.left = dueN - msgDayNo(msgMyDay(Date.now())); }
  return t;
}
function msgDoTrackChips(m) {
  var t = msgDoTrack(m);
  if (!t) return '<span style="color:var(--ink4);">—</span>';
  var sub = t.inWindow
    ? '<span class="badge badge-green msg-do-in" title="Submitted ' + t.lag + ' day(s) after the DO date">Within ' + MSG_SUBMIT_WITHIN + ' days</span>'
    : '<span class="badge badge-red msg-do-late" title="Submitted ' + t.lag + ' days after the DO date">Late · ' + t.lag + ' days</span>';
  var dl;
  if (t.solved && t.onTime !== undefined) dl = t.onTime ? '<span class="badge badge-green msg-do-due">Solved on time</span>' : '<span class="badge badge-red msg-do-due">Solved ' + t.solvedLate + ' day' + (t.solvedLate === 1 ? '' : 's') + ' late</span>';
  else if (t.solved) dl = '<span class="badge badge-gray msg-do-due">Solved</span>';
  else if (t.left < 0) dl = '<span class="badge badge-red msg-do-due">Overdue ' + (-t.left) + ' day' + (t.left === -1 ? '' : 's') + '</span>';
  else dl = '<span class="badge ' + (t.left <= 3 ? 'badge-amber' : 'badge-blue') + ' msg-do-due">' + (t.left === 0 ? 'Due today' : t.left + ' day' + (t.left === 1 ? '' : 's') + ' left') + '</span>';
  return '<div style="font-size:11px;color:var(--ink3);white-space:nowrap;">DO ' + msgDayText(t.doDate) + '</div>' +
    '<div style="display:flex;gap:4px;flex-wrap:wrap;margin-top:2px;">' + sub + dl + '</div>';
}

function msgMissingTable(err) {
  var host = document.getElementById('messages-table');
  host.innerHTML =
    '<div style="padding:1.2rem;background:#fef2f2;border:1px solid #fecaca;border-radius:12px;font-size:13px;line-height:1.6;">' +
    '<strong style="color:#dc2626;">The Messages tables are not set up yet.</strong><br>' +
    'Run <code>supabase/migrations/contact_messages.sql</code> in the Supabase SQL Editor, then refresh this page.' +
    '<div style="font-size:11px;color:var(--ink4);margin-top:.5rem;">' + esc(err && err.message || '') + '</div></div>';
}

// ── List ────────────────────────────────────────────────────────────
async function loadMessages() {
  var host = document.getElementById('messages-table');
  if (!host) return;
  if (!MSG_ROWS.length) host.innerHTML = '<div class="loading">Loading messages...</div>';
  var res = await sb.from('salesweb_messages')
    .select('*')
    .order('created_at', { ascending: false })
    .limit(1000);
  if (res.error) { msgMissingTable(res.error); return; }
  MSG_ROWS = res.data || [];
  renderMessageStats();
  renderMessagesTable();
  updateMessagesBadge();
}

function renderMessageStats() {
  var el = document.getElementById('message-stats');
  if (!el) return;
  var now = new Date(), monthStart = new Date(now.getFullYear(), now.getMonth(), 1);
  var cNew = 0, cProg = 0, cComp = 0, cDone = 0;
  MSG_ROWS.forEach(function (m) {
    if (m.status === 'New') cNew++;
    if (m.status === 'In Progress') cProg++;
    if (m.kind === 'complaint' && msgIsOpen(m)) cComp++;
    if ((m.status === 'Resolved' || m.status === 'Closed') && m.resolved_at && new Date(m.resolved_at) >= monthStart) cDone++;
  });
  el.innerHTML =
    '<div class="stat-box"><div class="stat-body"><div class="stat-label">New</div><div class="stat-val" style="color:var(--amber);">' + cNew + '</div></div></div>' +
    '<div class="stat-box"><div class="stat-body"><div class="stat-label">In Progress</div><div class="stat-val" style="color:#1d4ed8;">' + cProg + '</div></div></div>' +
    '<div class="stat-box"><div class="stat-body"><div class="stat-label">Open Order Issues</div><div class="stat-val" style="color:var(--red);">' + cComp + '</div></div></div>' +
    '<div class="stat-box"><div class="stat-body"><div class="stat-label">Solved This Month</div><div class="stat-val green">' + cDone + '</div></div></div>';

  var setCount = function (id, n) { var c = document.getElementById(id); if (!c) return; if (n) { c.textContent = n; c.setAttribute('data-count', n); } else { c.textContent = ''; c.removeAttribute('data-count'); } };
  setCount('msg-count-open', cNew + cProg);
  setCount('msg-count-new', cNew);
}

function setMessageView(v) {
  MSG_VIEW = v;
  document.querySelectorAll('[data-msg-view]').forEach(function (b) {
    b.classList.toggle('active', b.getAttribute('data-msg-view') === v);
  });
  renderMessagesTable();
}

function renderMessagesTable() {
  var host = document.getElementById('messages-table');
  if (!host) return;
  var q = ((document.getElementById('message-search') || {}).value || '').trim().toLowerCase();
  var kind = (document.getElementById('message-kind') || {}).value || '';

  var rows = MSG_ROWS.filter(function (m) {
    if (MSG_VIEW === 'open' && !msgIsOpen(m)) return false;
    if (MSG_VIEW !== 'open' && MSG_VIEW !== 'all' && m.status !== MSG_VIEW) return false;
    // The topic filter. Old messages carry the two topics the form had
    // before (Order Matters, Other Enquiries), so those still filter.
    if (kind && m.subject !== kind) return false;
    if (q) {
      var hay = [m.ref, m.name, m.email, m.phone, m.subject, m.order_number, m.message, m.assigned_name].join(' ').toLowerCase();
      if (hay.indexOf(q) < 0) return false;
    }
    return true;
  });

  // Open complaints stay on top until somebody resolves them, so they
  // cannot be buried under a pile of enquiries.
  rows.sort(function (a, b) {
    var pa = (a.kind === 'complaint' && msgIsOpen(a)) ? 0 : 1;
    var pb = (b.kind === 'complaint' && msgIsOpen(b)) ? 0 : 1;
    if (pa !== pb) return pa - pb;
    return new Date(b.created_at) - new Date(a.created_at);
  });

  var countEl = document.getElementById('messages-count');
  if (countEl) countEl.textContent = rows.length + ' message' + (rows.length === 1 ? '' : 's');

  if (!rows.length) {
    host.innerHTML = '<div class="loading">' + (MSG_ROWS.length ? 'No messages match.' : 'No messages yet. Messages sent from the Contact Us page will appear here.') + '</div>';
    return;
  }

  // width:0 + min-width:100% lets the table scroll inside its card on a
  // phone instead of widening the whole page.
  host.innerHTML =
    '<div style="overflow-x:auto;width:0;min-width:100%;"><table class="data-table msg-table"><thead><tr>' +
      '<th style="width:14px;"></th><th>Ref</th><th>Received</th><th>From</th><th>Subject</th><th>Assigned To</th><th>Raised Days</th><th>DO Tracker</th><th>Status</th>' +
    '</tr></thead><tbody>' +
    rows.map(function (m) {
      var unread = !m.read_at;
      var isComp = m.kind === 'complaint';
      var preview = (m.message || '').replace(/\s+/g, ' ');
      if (preview.length > 70) preview = preview.slice(0, 70) + '…';
      return '<tr class="msg-row' + (unread ? ' msg-unread' : '') + (isComp && msgIsOpen(m) ? ' msg-complaint' : '') + '" onclick="openMessage(\'' + m.id + '\')" style="cursor:pointer;">' +
        '<td>' + (unread ? '<span class="msg-dot" title="Not opened yet"></span>' : '') + '</td>' +
        '<td style="font-weight:700;white-space:nowrap;">' + esc(m.ref) + '</td>' +
        '<td style="white-space:nowrap;font-size:12px;">' + fmtDate(m.created_at) + '<div style="font-size:11px;color:var(--ink4);">' + msgAgo(m.created_at) + '</div></td>' +
        '<td><div style="font-weight:600;">' + esc(m.name) + (m.user_id ? ' <span class="badge badge-blue" title="Sent while logged in to a customer account">member</span>' : '') + '</div>' +
          '<div style="font-size:11px;color:var(--ink4);">' + esc(m.phone || m.email) + '</div></td>' +
        '<td>' + (isComp ? '<span class="badge badge-red">' + esc(m.subject) + '</span> ' : '<span style="font-weight:600;">' + esc(m.subject) + '</span>') +
          (m.photo_path ? ' <span title="Photo attached">📷' + ((m.photo_paths || []).length > 1 ? (m.photo_paths || []).length : '') + '</span>' : '') +
          (m.subject === 'Order Issue' ? msgIssueChip(m) : '') +
          '<div style="font-size:11px;color:var(--ink4);max-width:340px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">' + esc(preview) + '</div></td>' +
        '<td style="font-size:12px;">' + (m.assigned_name ? esc(m.assigned_name) : '<span style="color:var(--ink4);">—</span>') + '</td>' +
        '<td style="white-space:nowrap;">' + msgRaisedDays(m) + '</td>' +
        '<td class="msg-do-cell">' + msgDoTrackChips(m) + '</td>' +
        '<td><span class="badge ' + msgStatusBadge(m.status) + '">' + esc(msgStatusLabel(m.status)) + '</span></td>' +
      '</tr>';
    }).join('') +
    '</tbody></table></div>';
}

// Sidebar badge: how many are still New. Refreshed on boot, on every
// list load, and every two minutes while the portal is open.
async function updateMessagesBadge() {
  var el = document.getElementById('sb-messages-count');
  if (!el) return;
  var n;
  if (MSG_ROWS.length) n = MSG_ROWS.filter(function (m) { return m.status === 'New'; }).length;
  else {
    var r = await sb.from('salesweb_messages').select('id', { count: 'exact', head: true }).eq('status', 'New');
    if (r.error) { el.style.display = 'none'; return; }
    n = r.count || 0;
  }
  el.textContent = n;
  el.style.display = n ? '' : 'none';
}

var _msgBadgeTimer = null;
function startMessagesBadge() {
  if (typeof canSeeTab === 'function' && !canSeeTab('messages')) return;
  updateMessagesBadge();
  if (_msgBadgeTimer) clearInterval(_msgBadgeTimer);
  _msgBadgeTimer = setInterval(function () {
    var tab = document.getElementById('tab-messages');
    if (tab && tab.classList.contains('active')) loadMessages(); else { MSG_ROWS = []; updateMessagesBadge(); }
  }, 120000);
}

// ── Case pop-up ─────────────────────────────────────────────────────
// Title row: case number, topic, and the status badge at the right.
// Then one section under the other: ① customer (name, phone, email,
// order # with View), ② the message, ③ case handling (Assigned To +
// Assign & Notify, which emails the PIC and the customer), ④ the four
// milestones across (Case Received, Assigned PIC, Solving, Solved), ⑤
// notes, with Save Note and every note listed under it. Solve Case sits
// at the bottom right, where Close was.
// The status is not picked by hand: Assign & Notify moves a New case to
// In Progress, Solve Case moves it to Solved (stored as Resolved), and a
// solved case can be reopened from the title row.
// The database trigger still records status, assignment, order and
// first-opened entries, and message-notify records who was emailed.
var MSG_NOTIFY_FN = 'message-notify';
// The events of the case on screen, so Solve Case can see the notes saved.
var MSG_EVENTS = [];

function msgStatusLabel(s) { return s === 'Resolved' ? 'Solved' : s; }

async function openMessage(id) {
  var m = MSG_ROWS.find(function (r) { return r.id === id; });
  if (!m) return;
  MSG_CURRENT = m;
  MSG_REMARK_EDIT = false;
  document.getElementById('mmsg-title').textContent = m.ref + ' · ' + m.subject;
  document.getElementById('mmsg-status-slot').innerHTML = '';
  document.getElementById('mmsg-body').innerHTML = '<div class="loading">Loading…</div>';
  document.getElementById('mmsg-foot').innerHTML = '';
  openModal('modal-message');

  if (!m.read_at) {
    var now = new Date().toISOString();
    m.read_at = now;
    await sb.from('salesweb_messages').update({ read_at: now }).eq('id', id);
    renderMessagesTable(); updateMessagesBadge();
  }
  await loadMessageHandlers();
  await renderMessageDetail();
}

// Something typed in Notes, or a person picked and not sent, is unsaved.
function msgUnsaved() {
  var note = document.getElementById('mmsg-note');
  var h = document.getElementById('mmsg-handler');
  var m = MSG_CURRENT;
  if (note && note.value.trim()) return true;
  var rem = document.getElementById('mmsg-issue-remark');
  if (rem && m && rem.value.trim() !== String(m.issue_remark || '').trim()) return true;
  var why = document.getElementById('mmsg-issue-note');
  if (why && why.value.trim()) return true;
  if (h && m && h.value !== '__keep' && (h.value || null) !== (m.assigned_user_id || null)) return true;
  return false;
}

function closeMessageModal() {
  if (msgUnsaved() && !confirm('You have changes that are not saved. Close without saving?')) return;
  closeModal('modal-message');
}

// Assigned To changed: the button says what pressing it will do.
function msgHandlerChanged() {
  var m = MSG_CURRENT; if (!m) return;
  var sel = document.getElementById('mmsg-handler');
  var btn = document.getElementById('mmsg-send');
  if (!sel || !btn) return;
  var v = sel.value;
  if (v === '__keep') { btn.textContent = 'Notify Again'; btn.disabled = false; return; }
  if (!v) { btn.textContent = m.assigned_name ? 'Unassign' : 'Assign & Notify'; btn.disabled = !m.assigned_name; return; }
  btn.disabled = false;
  btn.textContent = v === m.assigned_user_id ? 'Notify Again' : 'Assign & Notify';
}

function msgDur(ms) {
  if (ms == null || isNaN(ms) || ms < 0) return '';
  var m = Math.round(ms / 60000);
  if (m < 60) return m + 'm';
  var h = Math.floor(m / 60);
  if (h < 48) return h + 'h' + (m % 60 ? ' ' + (m % 60) + 'm' : '');
  var d = Math.floor(h / 24);
  return d + 'd' + (h % 24 ? ' ' + (h % 24) + 'h' : '');
}

// The four milestones, left to right. Each lights up with its date the
// moment it happens. Solving is the first note saved, so it means
// somebody has started on it. A reopened case goes back to not solved.
function msgMilestonesHtml(m, events) {
  var t0 = new Date(m.created_at).getTime();
  var assigned = events.filter(function (e) { return e.kind === 'assign' && e.body !== 'Unassigned'; })[0];
  var firstNote = events.find(function (e) { return e.kind === 'note'; });
  var solvedEv = m.resolved_at ? events.filter(function (e) { return e.kind === 'status' && /Resolved$/.test(e.body || ''); }).slice(-1)[0] : null;
  var steps = [
    { label: 'Case Received', at: m.created_at, who: m.name },
    { label: 'Assigned PIC', at: assigned ? assigned.created_at : m.assigned_at, who: m.assigned_name || (assigned ? assigned.body.replace(/^Assigned to /, '').replace(/ \(.*\)$/, '') : '') },
    m.subject === 'Order Issue'
      ? { label: 'Solving (NELOS)', at: m.nelos_solved_at, who: m.nelos_case_no ? m.nelos_case_no + (m.nelos_solved_by ? ' · ' + m.nelos_solved_by : '') : '' }
      : (function () {
          // The tick in Notes. A case answered before the tick existed
          // still lights the step off its old "[Replied by ...]" note.
          var inf = msgInformed(events);
          if (inf) return { label: 'Customer Informed', at: inf.on + 'T00:00:00', dateOnly: true, who: inf.by };
          var rep = events.find(function (e) { return e.kind === 'note' && msgReplyChannel(e.body); });
          return rep ? { label: 'Customer Informed', at: rep.created_at, who: (rep.actor_name ? rep.actor_name + ' · ' : '') + msgReplyChannel(rep.body) }
                     : { label: 'Customer Informed', at: null, who: '' };
        })(),
    { label: m.status === 'Closed' ? 'Closed' : 'Solved', at: m.resolved_at, who: solvedEv && solvedEv.actor_name },
  ];
  // A step only counts once every step before it has happened.
  var reached = true;
  return '<div class="msg-mile">' + steps.map(function (st, i) {
    var done = reached && !!st.at;
    if (!done) reached = false;
    var after = done && i > 0 ? msgDur(new Date(st.at).getTime() - t0) : '';
    return '<div class="msg-mile-step' + (done ? ' done' : '') + '">' +
      '<div class="msg-mile-dot">' + (done ? '✓' : (i + 1)) + '</div>' +
      '<div class="msg-mile-label">' + st.label + '</div>' +
      '<div class="msg-mile-when">' + (done ? (st.dateOnly ? msgDay(st.at) : msgWhen(st.at)) : 'Not yet') + '</div>' +
      (done && (st.who || after) ? '<div class="msg-mile-who">' + esc(st.who || '') + (after ? (st.who ? ' · ' : '') + '+' + after : '') + '</div>' : '') +
    '</div>';
  }).join('') + '</div>';
}

// Every note on the case, above the box, oldest first so the newest sits
// right above where the next one is typed. The note saved with Solve
// Case is marked as how the case was solved.
function msgNotesHtml(events) {
  var notes = events.filter(function (e) { return e.kind === 'note' || e.kind === 'nelos'; });
  if (!notes.length) return '<div class="msg-notes-empty">No notes yet.</div>';
  // For each time it was solved, the last note saved just before it.
  var solution = [];
  events.forEach(function (e) {
    if (e.kind !== 'status' || !/Resolved$/.test(e.body || '')) return;
    var x = new Date(e.created_at).getTime(), best = null;
    notes.forEach(function (n) { var t = new Date(n.created_at).getTime(); if (t <= x + 1000 && x - t < 60000) best = n; });
    if (best) solution.push(best);
  });
  return '<div class="msg-notes">' + notes.map(function (n) {
    var isSolution = solution.indexOf(n) >= 0;
    return '<div class="msg-note-item' + (isSolution ? ' solution' : '') + '">' +
      '<div class="msg-note-head">' + msgWhen(n.created_at) + ' · ' + esc(n.actor_name || 'Staff') +
        (n.edited_at ? ' <span class="msg-note-edited" title="Edited ' + esc(msgWhen(n.edited_at)) + '">(edited)</span>' : '') +
        (isSolution ? ' <span class="badge badge-green">How it was solved</span>' : '') +
        (msgMayEditNote(n) ? ' <span class="msg-icon-row">' + msgIconBtn('edit', 'editMessageNote(' + n.id + ')', 'Edit your note') + msgIconBtn('del', 'deleteMessageNote(' + n.id + ')', 'Delete your note') + '</span>' : '') + '</div>' +
      '<div class="msg-note-body" id="mmsg-note-body-' + (n.id || '') + '">' + (msgReplyChannel(n.body)
        ? '<span class="badge badge-blue">Replied by ' + esc(msgReplyChannel(n.body)) + '</span> ' + esc(msgNoteText(n.body))
        : esc(n.body)) + '</div></div>';
  }).join('') + '</div>';
}

async function renderMessageDetail() {
  var m = MSG_CURRENT;
  if (!m) return;
  var evq = function (cols) { return sb.from('salesweb_message_events').select(cols).eq('message_id', m.id).order('created_at', { ascending: true }).order('id', { ascending: true }); };
  var ev = await evq('id,kind,body,actor_id,actor_name,created_at,edited_at');
  if (ev.error) ev = await evq('id,kind,body,actor_id,actor_name,created_at');
  var events = ev.data || [];
  MSG_EVENTS = events;

  // A half-typed note, or a person picked and not sent, survives a redraw.
  var keepNote = document.getElementById('mmsg-note'); keepNote = keepNote ? keepNote.value : '';
  var keepH = document.getElementById('mmsg-handler'); keepH = keepH ? keepH.value : null;

  var waCust = waNumber(m.phone);
  var solved = m.status === 'Resolved' || m.status === 'Closed';
  // Assigned To lists the people on the Settings list. Somebody taken off
  // the list stays shown on the cases already assigned to them.
  var current = MSG_HANDLERS.find(function (h) { return h.user_id === m.assigned_user_id; });
  var orphan = m.assigned_name && !current;
  var handlerOpts = '<option value="">— Not assigned —</option>' +
    (orphan ? '<option value="__keep" selected>' + esc(m.assigned_name) + ' — no longer on the list</option>' : '') +
    MSG_HANDLERS.map(function (h) {
      return '<option value="' + h.user_id + '"' + (current && h.user_id === current.user_id ? ' selected' : '') + '>' + esc(h.name) + '</option>';
    }).join('');
  var greeting = 'Hi ' + m.name + ', this is ' + (m.assigned_name || 'MJM Nursery') + ' from MJM Nursery regarding your case ' + m.ref + ' (' + m.subject + ').';
  var lastEmail = events.filter(function (e) { return e.kind === 'email'; }).slice(-1)[0];
  // What happened to the customer WhatsApp on the last Assign & Notify.
  var waLine = '';
  var byHand = waCust && m.assigned_name ? ' <a href="https://wa.me/' + waCust + '?text=' + encodeURIComponent('Hi ' + m.name + ', thank you for contacting MJM Nursery. Your case ' + m.ref + ' has been assigned to ' + m.assigned_name + ', who will contact you on WhatsApp' + (m.assigned_phone ? ' from +' + waNumber(m.assigned_phone) : '') + ' shortly.') + '" target="_blank" rel="noopener">Send it by hand</a>' : '';
  if (m.wa_status === 'sent') waLine = '<div class="msg-wa msg-wa-ok">✓ WhatsApp sent to the customer (' + msgWhen(m.wa_sent_at) + ')</div>';
  else if (m.wa_status === 'not_configured') waLine = '<div class="msg-wa msg-wa-warn">WhatsApp is not connected yet, so the customer was not messaged on WhatsApp.' + byHand + '</div>';
  else if (m.wa_status === 'disabled') waLine = '<div class="msg-wa msg-wa-warn">The case assigned WhatsApp is switched off on the WhatsApp tab.' + byHand + '</div>';
  else if (m.wa_status === 'failed') waLine = '<div class="msg-wa msg-wa-err">WhatsApp to the customer failed: ' + esc(m.wa_detail || '') + '.' + byHand + '</div>';

  var row = function (k, v) { return '<div class="msg-kv"><span>' + k + '</span><div>' + v + '</div></div>'; };

  document.getElementById('mmsg-status-slot').innerHTML =
    '<span class="badge ' + msgStatusBadge(m.status) + ' msg-status-big">' + esc(msgStatusLabel(m.status)) + '</span>' +
    (solved ? '<a href="#" class="msg-reopen" onclick="reopenMessageCase();return false;">Reopen</a>' : '');

  document.getElementById('mmsg-body').innerHTML =
    '<div class="msg-grid">' +
      '<div class="msg-col">' +
        // ① Customer
        '<div class="msg-card">' +
          '<div class="msg-section-title"><span class="msg-num">1</span> Customer Details</div>' +
          row('Name', esc(m.name) + (m.user_id ? ' <span class="badge badge-blue">member</span>' : '')) +
          row('Contact', esc(m.phone || '—')) +
          row('Email', m.email ? '<a href="mailto:' + esc(m.email) + '?subject=' + encodeURIComponent('Re: ' + m.ref + ' ' + m.subject) + '">' + esc(m.email) + '</a>' : '—') +
          row('Order #', '<div class="msg-order">' +
            (m.order_number
              ? '<strong>#' + esc(m.order_number) + '</strong> <button class="btn btn-outline btn-sm msg-view-order" onclick="viewCaseOrder()">View</button> <a href="#" onclick="toggleOrderPicker();return false;" style="font-size:11px;">change</a>'
              : '<span style="color:var(--ink4);">—</span> <a href="#" onclick="toggleOrderPicker();return false;" style="font-size:11px;">Link order</a>') +
            '<div class="msg-order-pick" id="mmsg-order-pick" style="display:none;">' +
              '<input class="form-input" id="mmsg-order-q" placeholder="Type a name or order number" autocomplete="off" oninput="searchMessageOrders()">' +
              '<div class="msg-order-list" id="mmsg-order-list"></div>' +
              (m.order_number ? '<a href="#" onclick="setMessageOrder(null);return false;" style="font-size:11px;color:var(--red);">Remove order number</a>' : '') +
            '</div></div>') +
          '<div style="display:flex;gap:.4rem;flex-wrap:wrap;margin-top:.6rem;">' +
            (waCust ? '<a class="btn btn-primary btn-sm msg-wa-btn" href="https://wa.me/' + waCust + '?text=' + encodeURIComponent(greeting) + '" target="_blank" rel="noopener">WhatsApp Customer</a>' : '') +
            (m.email ? '<a class="btn btn-outline btn-sm" href="mailto:' + esc(m.email) + '?subject=' + encodeURIComponent('Re: ' + m.ref + ' ' + m.subject) + '">Email</a>' : '') +
          '</div>' +
        '</div>' +
        // ② Message
        '<div class="msg-card">' +
          '<div class="msg-section-title"><span class="msg-num">2</span> Message</div>' +
          '<div style="margin-bottom:.5rem;"><span class="badge ' + (m.kind === 'complaint' ? 'badge-red' : 'badge-blue') + '">' + esc(m.subject) + '</span>' +
            ' <span style="font-size:11px;color:var(--ink4);">' + msgWhen(m.created_at) + '</span></div>' +
          (m.do_number ? '<div style="font-size:12px;margin-bottom:.4rem;"><span style="color:var(--ink4);">DO number:</span> <strong>' + esc(m.do_number) + '</strong></div>' : '') +
          '<div class="msg-text">' + esc(m.message) + '</div>' +
          '<div id="mmsg-photo"></div>' +
        '</div>' +
      '</div>' +
      '<div class="msg-col">' +
        // ③ Case handling
        '<div class="msg-card">' +
          '<div class="msg-section-title"><span class="msg-num">3</span> Case Handling</div>' +
          '<label class="msg-field-label" for="mmsg-handler">Assigned To</label>' +
          '<div class="msg-assign-row">' +
            '<select class="form-input" id="mmsg-handler" onchange="msgHandlerChanged()">' + handlerOpts + '</select>' +
            '<button class="btn btn-primary" id="mmsg-send" onclick="sendMessageCase()">Assign & Notify</button>' +
          '</div>' +
          (MSG_HANDLERS_ERR ? '<div style="font-size:11px;color:var(--red);margin-top:.3rem;">Could not load the list of staff: ' + esc(MSG_HANDLERS_ERR) + '</div>'
            : MSG_HANDLERS.length ? '' : '<div style="font-size:11px;color:var(--ink4);margin-top:.3rem;">Nobody on the list yet. Add people in ⚙ on the Messages tab.</div>') +
          (lastEmail ? '<div class="msg-wa ' + (/Not emailed:/.test(lastEmail.body) ? 'msg-wa-warn' : 'msg-wa-ok') + '">' + esc(lastEmail.body) + ' <span style="opacity:.7;">(' + msgWhen(lastEmail.created_at) + ')</span></div>' : '') +
          waLine +
        '</div>' +
        (m.subject === 'Order Issue' ? msgIssueCardHtml(m) : '') +
        // ④ Timeline
        '<div class="msg-card">' +
          '<div class="msg-section-title"><span class="msg-num">4</span> Case Timeline</div>' +
          msgMilestonesHtml(m, events) +
        '</div>' +
        // ⑤ Notes
        '<div class="msg-card">' +
          '<div class="msg-section-title"><span class="msg-num">5</span> Notes <span class="badge badge-gray" style="font-size:10px;">Internal only</span></div>' +
          msgNotesHtml(events) +
          (m.subject === 'Order Issue' ? '' :
            msgInformedHtml(events)) +
          '<textarea class="form-input" id="mmsg-note" rows="3" placeholder="' + (m.subject === 'Order Issue' ? 'What was done or agreed, e.g. Called customer, replacing 50 seedlings on Friday' : 'Remarks for our own view: what action was taken, e.g. Sent the invoice again') + '"></textarea>' +
          '<div class="msg-note-actions">' +
            '<button class="btn btn-outline" id="mmsg-save-note" onclick="saveMessageNote()">Save Note</button>' +
          '</div>' +
        '</div>' +
      '</div>' +
    '</div>';

  if (keepNote) document.getElementById('mmsg-note').value = keepNote;
  var nl = document.querySelector('#mmsg-body .msg-notes'); if (nl) nl.scrollTop = nl.scrollHeight;
  var hs = document.getElementById('mmsg-handler');
  if (keepH !== null && hs.querySelector('option[value="' + keepH + '"]')) hs.value = keepH;
  msgHandlerChanged();

  document.getElementById('mmsg-foot').innerHTML =
    (window.__SW_IS_ADMIN__ ? '<button class="btn btn-outline btn-sm" style="color:var(--red);border-color:var(--red);margin-right:auto;" onclick="deleteMessage()">Delete Message</button>' : '<span style="margin-right:auto;"></span>') +
    (solved ? '<button class="btn btn-outline" onclick="closeMessageModal()">Close</button>'
            : '<button class="btn btn-primary msg-solve-btn" id="mmsg-solve" onclick="solveMessageCase()">✓ Solve Case</button>');

  if (m.subject === 'Order Issue') msgFillNelosList(m);

  var paths = msgPhotoPaths(m);
  if (paths.length) {
    var ph = document.getElementById('mmsg-photo');
    var urls = await Promise.all(paths.map(function (pth) {
      return sb.storage.from(MSG_PHOTO_BUCKET).createSignedUrl(pth, 3600).then(function (r) { return r.data && r.data.signedUrl; }, function () { return null; });
    }));
    if (ph && MSG_CURRENT === m) {
      ph.innerHTML = '<div class="msg-photos">' + urls.map(function (u, i) {
        return u ? '<a href="' + u + '" target="_blank" rel="noopener"><img src="' + u + '" alt="Photo ' + (i + 1) + ' from customer" class="msg-photo"></a>'
                 : '<div style="font-size:12px;color:var(--red);">Photo ' + (i + 1) + ' could not be loaded</div>';
      }).join('') + '</div>';
    }
  }
}

async function reloadCurrentMessage() {
  if (!MSG_CURRENT) return;
  var r = await sb.from('salesweb_messages').select('*').eq('id', MSG_CURRENT.id).maybeSingle();
  if (r.data) {
    var i = MSG_ROWS.findIndex(function (x) { return x.id === r.data.id; });
    if (i >= 0) MSG_ROWS[i] = r.data;
    MSG_CURRENT = r.data;
  }
  renderMessageStats();
  renderMessagesTable();
  updateMessagesBadge();
  await renderMessageDetail();
}

// Calls message-notify and says in a toast who was emailed. The function
// also writes the same thing into the timeline.
async function msgNotify(event) {
  var m = MSG_CURRENT; if (!m) return;
  try {
    var r = await sb.functions.invoke(MSG_NOTIFY_FN, { body: { event: event, id: m.id } });
    if (r.error) {
      var ctx = r.error.context;
      if (ctx && ctx.status === 404) { toast('Saved, but no email was sent: the message-notify function is not in Supabase yet', 'error'); return; }
      var msg = r.error.message || 'failed';
      if (ctx && typeof ctx.json === 'function') { try { var j = await ctx.json(); if (j && j.error) msg = j.error; } catch (e) {} }
      toast('Saved, but the emails failed: ' + msg, 'error');
      return;
    }
    var d = r.data || {};
    var sent = (d.sent || []).join(', ');
    var off = (d.skipped && d.skipped.length) ? ' (' + d.skipped.join('; ') + ')' : '';
    if (d.failed && d.failed.length) toast((sent ? 'Emailed ' + sent + '. ' : '') + 'Not emailed: ' + d.failed.join('; ') + off, 'error');
    else if (sent || off) toast((sent ? 'Emailed ' + sent : 'Nobody emailed') + off);
  } catch (e) {
    toast('Saved, but the emails failed: ' + (e.message || e), 'error');
  }
}

// The customer WhatsApp, through the whatsapp edge function. The function
// records the outcome on the case (wa_status), which the line under
// Assigned To shows, so only a real failure needs a toast here.
async function msgWhatsapp() {
  var m = MSG_CURRENT; if (!m) return;
  try {
    var r = await sb.functions.invoke('whatsapp', { body: { action: 'send_case', id: m.id } });
    if (r.error) {
      var ctx = r.error.context;
      if (ctx && ctx.status === 404) { toast('WhatsApp not sent: the whatsapp function is not in Supabase yet', 'error'); return; }
      var msg = r.error.message || 'failed';
      if (ctx && typeof ctx.json === 'function') { try { var j = await ctx.json(); if (j && j.error) msg = j.error; } catch (e) {} }
      toast('WhatsApp not sent: ' + msg, 'error');
      return;
    }
    var d = r.data || {};
    if (d.ok) toast('Customer notified on WhatsApp');
    else if (!d.not_configured && !d.disabled) toast('WhatsApp not sent: ' + (d.error || 'failed'), 'error');
  } catch (e) {
    toast('WhatsApp not sent: ' + (e.message || e), 'error');
  }
}

// ③ Assign & Notify: assign (or notify again), then email the PIC and the
// customer. Picking nobody unassigns and sends nothing.
async function sendMessageCase() {
  var m = MSG_CURRENT; if (!m) return;
  var btn = document.getElementById('mmsg-send');
  var v = document.getElementById('mmsg-handler').value;

  if (v === '__keep' || (v && v === m.assigned_user_id)) {
    if (!confirm('Notify ' + m.assigned_name + ' and the customer about ' + m.ref + ' again?')) return;
    btn.disabled = true; btn.textContent = 'Sending…';
    await msgNotify('assigned');
    await msgWhatsapp();
    await reloadCurrentMessage();
    return;
  }

  var h = MSG_HANDLERS.find(function (x) { return x.user_id === v; });
  if (!v) {
    if (!m.assigned_name || !confirm('Take ' + m.ref + ' off ' + m.assigned_name + '? Nobody is emailed.')) return;
  } else if (!h) { toast('Pick somebody from the list', 'error'); return; }
  else if (!h.phone && !confirm(h.name + ' has no WhatsApp number in ⚙ Settings, so the customer will not be given a number to expect. Send anyway?')) return;

  var upd = {
    assigned_user_id: h ? h.user_id : null, handler_id: null,
    assigned_name: h ? h.name : null, assigned_phone: h ? (h.phone || null) : null,
  };
  if (h && m.status === 'New') upd.status = 'In Progress';
  btn.disabled = true; btn.textContent = h ? 'Sending…' : 'Saving…';
  var r = await sb.from('salesweb_messages').update(upd).eq('id', m.id);
  if (r.error) { toast('Error: ' + r.error.message, 'error'); msgHandlerChanged(); return; }
  if (h) { toast('Assigned to ' + h.name); await msgNotify('assigned'); await msgWhatsapp(); }
  else toast('Unassigned');
  await reloadCurrentMessage();
}

async function insertMessageNote(m, text) {
  var nameEl = document.getElementById('admin-name');
  return sb.from('salesweb_message_events').insert({
    message_id: m.id, kind: 'note', body: text,
    actor_id: window.__SW_USER_ID__, actor_name: nameEl ? nameEl.textContent : null,
  });
}

// ⑤ Save Note: the everyday entry. Nothing else changes.
async function saveMessageNote() {
  var m = MSG_CURRENT; if (!m) return;
  var el = document.getElementById('mmsg-note');
  var text = (el.value || '').trim();
  if (!text) { toast('Write the note first', 'error'); el.focus(); return; }
  var btn = document.getElementById('mmsg-save-note'); btn.disabled = true; btn.textContent = 'Saving…';
  var n = await insertMessageNote(m, text);
  if (n.error) { toast('Error: ' + n.error.message, 'error'); btn.disabled = false; btn.textContent = 'Save Note'; return; }
  el.value = '';
  toast('Note saved');
  await reloadCurrentMessage();
}

// ⑤ Solve Case: the note says how it was solved, then the case is closed
// off and the customer and the "Case solved" people are emailed.
async function solveMessageCase() {
  var m = MSG_CURRENT; if (!m) return;
  var el = document.getElementById('mmsg-note');
  var text = (el.value || '').trim();
  // A note already saved is enough: the box only has to be filled when
  // the case has no note at all.
  var hasNote = (MSG_EVENTS || []).some(function (e) { return e.kind === 'note' && e.body; });
  if (!text && !hasNote) { toast('Write in Notes how the case was solved, then press Solve Case', 'error'); el.scrollIntoView({ block: 'center' }); el.focus(); return; }
  if (!confirm('Mark ' + m.ref + ' as solved?\n\nThe customer' + (m.email ? ' (' + m.email + ')' : '') + ' and the people ticked for "Case solved" will be told.')) return;
  var btn = document.getElementById('mmsg-solve'); btn.disabled = true; btn.textContent = 'Solving…';
  if (text) {
    var n = await insertMessageNote(m, text);
    if (n.error) { toast('Error: ' + n.error.message, 'error'); btn.disabled = false; btn.textContent = '✓ Solve Case'; return; }
    el.value = '';
  }
  var r = await sb.from('salesweb_messages').update({ status: 'Resolved' }).eq('id', m.id);
  if (r.error) { toast('Note saved, but the case is not solved: ' + r.error.message, 'error'); await reloadCurrentMessage(); return; }
  toast(m.ref + ' solved');
  await reloadCurrentMessage();
  await msgNotify('solved');
  await reloadCurrentMessage();
}

async function reopenMessageCase() {
  var m = MSG_CURRENT; if (!m) return;
  if (!confirm('Reopen ' + m.ref + '? It goes back to In Progress. Nobody is emailed.')) return;
  var r = await sb.from('salesweb_messages').update({ status: 'In Progress' }).eq('id', m.id);
  if (r.error) { toast('Error: ' + r.error.message, 'error'); return; }
  toast(m.ref + ' reopened');
  await reloadCurrentMessage();
}

async function deleteMessage() {
  var m = MSG_CURRENT; if (!m) return;
  if (!confirm('Delete ' + m.ref + ' from ' + m.name + '?\n\nThe message and its timeline are removed for good. To keep a record, solve it instead.')) return;
  var r = await sb.from('salesweb_messages').delete().eq('id', m.id).select('id');
  if (r.error) { toast('Error: ' + r.error.message, 'error'); return; }
  if (!r.data || !r.data.length) { toast('Only a salesweb admin can delete messages', 'error'); return; }
  if (m.photo_path) sb.storage.from(MSG_PHOTO_BUCKET).remove([m.photo_path]);
  closeModal('modal-message');
  MSG_CURRENT = null;
  MSG_ROWS = MSG_ROWS.filter(function (x) { return x.id !== m.id; });
  renderMessageStats(); renderMessagesTable(); updateMessagesBadge();
  toast('Deleted');
}

// ── View the linked order, and come back ────────────────────────────
// The case is hidden, not closed, so whatever was typed in it is still
// there when "Back to case" brings it back.
async function viewCaseOrder() {
  var m = MSG_CURRENT; if (!m || !m.order_number) return;
  var r = await sb.from('salesweb_customer_orders').select('id').eq('order_number', m.order_number).limit(1);
  var o = r.data && r.data[0];
  if (!o) { toast('No order #' + m.order_number + ' found. Use change to link the right one.', 'error'); return; }
  if (typeof viewOrder !== 'function') { toast('The order screen is not loaded', 'error'); return; }
  closeModal('modal-message');
  await viewOrder(o.id);
  var back = '<button class="btn btn-primary msg-back-btn" onclick="backToCase()">← Back to case ' + esc(m.ref) + '</button>';
  var body = document.getElementById('mo-body');
  if (body) body.insertAdjacentHTML('afterbegin', '<div class="msg-back-bar"><span>Viewing the order for case <strong>' + esc(m.ref) + '</strong></span>' + back + '</div>');
  var foot = document.getElementById('mo-foot');
  if (foot) foot.insertAdjacentHTML('afterbegin', '<button class="btn btn-outline" style="margin-right:auto;" onclick="backToCase()">← Back to case</button>');
}

function backToCase() {
  closeModal('modal-order');
  if (MSG_CURRENT) openModal('modal-message');
}

// ── Link an order: a small search under Order # ────────────────────
// Type a customer name, billing name or order number and pick a row. It
// is saved straight away and the database trigger writes "Order linked:
// #K3M7B0" into the timeline.
function toggleOrderPicker() {
  var box = document.getElementById('mmsg-order-pick'); if (!box) return;
  var open = box.style.display === 'none';
  box.style.display = open ? 'block' : 'none';
  if (open) {
    var q = document.getElementById('mmsg-order-q');
    if (q && !q.value && MSG_CURRENT) q.value = MSG_CURRENT.order_number || MSG_CURRENT.name || '';
    if (q) { q.focus(); q.select(); }
    searchMessageOrders();
  }
}

var _msgOrderTimer = null, _msgOrderSeq = 0;
function searchMessageOrders() {
  clearTimeout(_msgOrderTimer);
  _msgOrderTimer = setTimeout(runMessageOrderSearch, 250);
}

async function runMessageOrderSearch() {
  var list = document.getElementById('mmsg-order-list'); if (!list) return;
  // PostgREST or() filters are comma separated, so commas, brackets and
  // wildcards are taken out of what was typed before it goes in one.
  var raw = (document.getElementById('mmsg-order-q').value || '').trim();
  var q = raw.replace(/^#/, '').replace(/[,()%*:"\\]/g, ' ').trim();
  var seq = ++_msgOrderSeq;
  list.innerHTML = '<div class="msg-order-empty">Searching…</div>';
  var query = sb.from('salesweb_customer_orders')
    .select('id,order_number,customer_name,billing_name,total,status,created_at')
    .order('created_at', { ascending: false }).limit(15);
  if (q) query = query.or('order_number.ilike.*' + q + '*,customer_name.ilike.*' + q + '*,billing_name.ilike.*' + q + '*,customer_email.ilike.*' + q + '*');
  var r = await query;
  if (seq !== _msgOrderSeq) return;   // a later keystroke already answered
  if (r.error) { list.innerHTML = '<div class="msg-order-empty" style="color:var(--red);">' + esc(r.error.message) + '</div>'; return; }
  var rows = (r.data || []).filter(function (o) { return o.order_number; });
  if (!rows.length) { list.innerHTML = '<div class="msg-order-empty">No orders match.</div>'; return; }
  list.innerHTML = rows.map(function (o) {
    var who = o.customer_name || o.billing_name || '—';
    return '<div class="msg-order-row" onclick="setMessageOrder(\'' + esc(o.order_number) + '\')">' +
      '<div><strong>#' + esc(o.order_number) + '</strong> · ' + esc(who) +
        (o.billing_name && o.billing_name !== o.customer_name ? ' <span style="color:var(--ink4);">(' + esc(o.billing_name) + ')</span>' : '') + '</div>' +
      '<div class="msg-order-sub">' + fmtDate(o.created_at) + ' · ' + esc(o.status || '') +
        (o.total != null ? ' · RM ' + Number(o.total).toLocaleString('en-MY', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : '') + '</div>' +
    '</div>';
  }).join('');
}

async function setMessageOrder(orderNumber) {
  var m = MSG_CURRENT; if (!m) return;
  var v = orderNumber || null;
  if (v === (m.order_number || null)) { toggleOrderPicker(); return; }
  if (!v && !confirm('Remove order #' + m.order_number + ' from ' + m.ref + '?')) return;
  var r = await sb.from('salesweb_messages').update({ order_number: v }).eq('id', m.id);
  if (r.error) { toast('Error: ' + r.error.message, 'error'); return; }
  toast(v ? 'Order #' + v + ' linked' : 'Order number removed');
  await reloadCurrentMessage();
}

// ── Settings: the people who handle cases ──────────────────────────
// One list. Everybody on it can be picked in Assigned To, and each one
// has three ticks: told when a case is assigned to them, when a new case
// comes in, and when a case is solved. People are added from everybody
// with admin portal access.
// Nothing is written until the one Save at the bottom: added and removed
// people, WhatsApp numbers and ticks all go together.
// A failure here must SAY so: an empty Assigned To list looks exactly
// like "nobody added yet", which sends people to the wrong fix.
var MSG_HANDLERS_ERR = '';
var MSG_PORTAL_STAFF = [];    // salesweb_portal_staff()
var MSG_SET = null;           // { rows, orig, hasAssignedCol, err }
var MSG_PIC_PICK = null;      // the name picked in the search, not yet added

async function loadMessageHandlers() {
  var r = await sb.rpc('salesweb_message_assignees');
  MSG_HANDLERS = r.data || [];
  MSG_HANDLERS_ERR = r.error ? (r.error.message || String(r.error)) : '';
  if (r.error) console.error('salesweb_message_assignees:', r.error);
}

async function openMessageSettings() {
  document.getElementById('mms-body').innerHTML = '<div class="loading">Loading…</div>';
  document.getElementById('mms-foot').innerHTML = '';
  openModal('modal-message-settings');
  await loadMessageSettings();
}

async function loadMessageSettings() {
  var res = await Promise.all([
    loadMessageHandlers(),
    sb.from('salesweb_message_pics').select('*'),
    sb.rpc('salesweb_portal_staff'),
  ]);
  var pics = {};
  var picRows = (res[1] && res[1].data) || [];
  picRows.forEach(function (p) { pics[p.user_id] = p; });
  MSG_PORTAL_STAFF = (res[2] && res[2].data) || [];
  // Upon assigned is on unless somebody turned it off. Before
  // contact_messages_part6.sql adds the column it reads as on and is
  // not written.
  var hasCol = picRows.length ? ('notify_assigned' in picRows[0]) : true;
  var rows = MSG_HANDLERS.map(function (h) {
    var p = pics[h.user_id] || {};
    return { user_id: h.user_id, name: h.name, email: h.email, phone: h.phone || '', phone_source: h.phone_source,
             notify_assigned: p.notify_assigned !== false, notify_new: !!p.notify_new, notify_solved: !!p.notify_solved };
  });
  MSG_SET = {
    rows: rows, removed: [], hasAssignedCol: hasCol,
    orig: JSON.stringify(rows),
    err: MSG_HANDLERS_ERR || (res[1] && res[1].error && res[1].error.message) || (res[2] && res[2].error && res[2].error.message) || '',
  };
  MSG_PIC_PICK = null;
  renderMessageSettings();
}

function msgSetDirty() {
  return !!MSG_SET && (MSG_SET.removed.length > 0 || JSON.stringify(MSG_SET.rows) !== MSG_SET.orig);
}

function msgSetRefreshFoot() {
  var b = document.getElementById('mms-save'); if (!b) return;
  var dirty = msgSetDirty();
  b.disabled = !dirty;
  b.textContent = dirty ? 'Save' : 'Saved';
  var w = document.getElementById('mms-dirty'); if (w) w.style.display = dirty ? '' : 'none';
}

function renderMessageSettings() {
  var S = MSG_SET; if (!S) return;
  var tick = function (r, key) {
    if (key === 'notify_assigned' && !S.hasAssignedCol) return '<input type="checkbox" checked disabled title="Run contact_messages_part6.sql to turn this off">';
    return '<input type="checkbox"' + (r[key] ? ' checked' : '') + ' onchange="setPicField(\'' + r.user_id + '\',\'' + key + '\',this.checked)">';
  };
  document.getElementById('mms-body').innerHTML =
    '<div class="msg-section-title">Who Can Be Assigned</div>' +
    '<div class="msg-pic-search">' +
      '<div class="msg-pic-add">' +
        '<input class="form-input" id="mms-pic-q" placeholder="Search a name to add…" autocomplete="off" oninput="MSG_PIC_PICK=null;searchPortalStaff()" onkeydown="if(event.key===\'Enter\'&&MSG_PIC_PICK)addPic()">' +
        '<button class="btn btn-primary" id="mms-pic-add" onclick="addPic()" disabled>Add</button>' +
      '</div>' +
      '<div class="msg-pic-results" id="mms-pic-results" style="display:none;"></div>' +
    '</div>' +
    (S.err ? '<div style="font-size:12px;color:var(--red);padding:.4rem 0;">Could not load: ' + esc(S.err) + '</div>' : '') +
    (S.rows.length
      ? '<div class="msg-pic-table-wrap"><table class="msg-pic-table"><thead><tr><th>Name</th><th>Email</th><th>WhatsApp number</th><th class="c">Upon assigned</th><th class="c">New case</th><th class="c">Case solved</th><th></th></tr></thead><tbody>' +
        S.rows.map(function (r) {
          return '<tr class="msg-staff-row" data-user="' + r.user_id + '">' +
            '<td><strong>' + esc(r.name) + '</strong>' + (r.isNew ? ' <span class="msg-pending">new</span>' : '') + '</td>' +
            '<td class="msg-pic-email">' + esc(r.email || '—') + '</td>' +
            '<td><input class="form-input msg-pic-phone" id="mms-ph-' + r.user_id + '" type="tel" value="' + esc(r.phone) + '" placeholder="e.g. 012-345 6789" oninput="setPicField(\'' + r.user_id + '\',\'phone\',this.value)" style="' + (r.phone ? '' : 'border-color:var(--amber);') + '"></td>' +
            '<td class="c">' + tick(r, 'notify_assigned') + '</td>' +
            '<td class="c">' + tick(r, 'notify_new') + '</td>' +
            '<td class="c">' + tick(r, 'notify_solved') + '</td>' +
            '<td><button class="btn btn-outline btn-sm" style="color:var(--red);" title="Take off the list" onclick="removePic(\'' + r.user_id + '\')">Remove</button></td>' +
          '</tr>';
        }).join('') + '</tbody></table></div>'
      : (S.err ? '' : '<div style="font-size:12px;color:var(--ink4);padding:.6rem 0;">Nobody yet. Search a name above to add them.</div>'));

  document.getElementById('mms-foot').innerHTML =
    '<span id="mms-dirty" class="msg-pending" style="display:none;margin-right:auto;align-self:center;">Unsaved changes</span>' +
    '<button class="btn btn-outline" onclick="closeMessageSettings()">Close</button>' +
    '<button class="btn btn-primary" id="mms-save" onclick="saveMessageSettings()" disabled>Saved</button>';
  msgSetRefreshFoot();
}

// The list only shows once something is typed.
function searchPortalStaff() {
  var box = document.getElementById('mms-pic-results'); if (!box) return;
  var add = document.getElementById('mms-pic-add'); if (add) add.disabled = !MSG_PIC_PICK;
  var q = (document.getElementById('mms-pic-q').value || '').trim().toLowerCase();
  if (!q) { box.style.display = 'none'; box.innerHTML = ''; return; }
  var rows = MSG_PORTAL_STAFF.filter(function (s) {
    if (MSG_SET.rows.some(function (r) { return r.user_id === s.user_id; })) return false;
    return (s.name + ' ' + (s.email || '')).toLowerCase().indexOf(q) >= 0;
  }).slice(0, 12);
  box.style.display = '';
  box.innerHTML = rows.length ? rows.map(function (s) {
    return '<div class="msg-order-row" onclick="pickPic(\'' + s.user_id + '\')"><strong>' + esc(s.name) + '</strong>' +
      '<div class="msg-order-sub">' + esc(s.email || '') + ' · ' + esc(s.level) + '</div></div>';
  }).join('') : '<div class="msg-order-empty">Nobody with admin portal access matches, or they are already on the list.</div>';
}

function pickPic(userId) {
  var s = MSG_PORTAL_STAFF.find(function (x) { return x.user_id === userId; });
  if (!s) return;
  MSG_PIC_PICK = userId;
  document.getElementById('mms-pic-q').value = s.name;
  document.getElementById('mms-pic-results').style.display = 'none';
  var add = document.getElementById('mms-pic-add'); add.disabled = false; add.focus();
}

// Add puts the person on the list here. Save writes it.
function addPic() {
  var s = MSG_PORTAL_STAFF.find(function (x) { return x.user_id === MSG_PIC_PICK; });
  if (!s) { toast('Search and pick a name first', 'error'); return; }
  MSG_SET.removed = MSG_SET.removed.filter(function (id) { return id !== s.user_id; });
  MSG_SET.rows.push({ user_id: s.user_id, name: s.name, email: s.email, phone: '', phone_source: 'none',
                      notify_assigned: true, notify_new: false, notify_solved: false, isNew: true });
  MSG_PIC_PICK = null;
  renderMessageSettings();
  var ph = document.getElementById('mms-ph-' + s.user_id); if (ph) ph.focus();
}

function removePic(userId) {
  var r = MSG_SET.rows.find(function (x) { return x.user_id === userId; }); if (!r) return;
  var open = MSG_ROWS.filter(function (m) { return m.assigned_user_id === userId && msgIsOpen(m); }).length;
  if (open && !confirm(r.name + ' still has ' + open + ' open case' + (open === 1 ? '' : 's') + ', which stay assigned to them. Take them off the list?')) return;
  MSG_SET.rows = MSG_SET.rows.filter(function (x) { return x.user_id !== userId; });
  if (!r.isNew) MSG_SET.removed.push(userId);
  renderMessageSettings();
}

function setPicField(userId, key, value) {
  var r = MSG_SET.rows.find(function (x) { return x.user_id === userId; }); if (!r) return;
  r[key] = key === 'phone' ? String(value) : !!value;
  msgSetRefreshFoot();
}

function closeMessageSettings() {
  if (msgSetDirty() && !confirm('You have changes that are not saved. Close without saving?')) return;
  closeModal('modal-message-settings');
}

// The one Save. A WhatsApp number typed here is kept for the Messages
// tab only and wins over the profile phone; clearing it goes back to the
// profile phone.
async function saveMessageSettings() {
  var S = MSG_SET; if (!S || !msgSetDirty()) return;
  var orig = {}; JSON.parse(S.orig).forEach(function (r) { orig[r.user_id] = r; });
  for (var i = 0; i < S.rows.length; i++) {
    var ph = S.rows[i].phone.trim();
    if (ph && (!orig[S.rows[i].user_id] || ph !== orig[S.rows[i].user_id].phone)) {
      var d = waNumber(ph);
      if (d.length < 10 || d.length > 15) { toast('Check the WhatsApp number for ' + S.rows[i].name, 'error'); document.getElementById('mms-ph-' + S.rows[i].user_id).focus(); return; }
    }
  }
  var btn = document.getElementById('mms-save'); btn.disabled = true; btn.textContent = 'Saving…';
  var nameEl = document.getElementById('admin-name');
  var who = nameEl ? nameEl.textContent : null;
  var fail = function (what, err) { toast('Not saved (' + what + '): ' + err.message, 'error'); msgSetRefreshFoot(); };

  if (S.removed.length) {
    var del = await sb.from('salesweb_message_pics').delete().in('user_id', S.removed);
    if (del.error) return fail('remove', del.error);
  }
  var picRows = S.rows.filter(function (r) {
    var o = orig[r.user_id];
    return r.isNew || !o || o.notify_assigned !== r.notify_assigned || o.notify_new !== r.notify_new || o.notify_solved !== r.notify_solved;
  }).map(function (r) {
    var row = { user_id: r.user_id, notify_new: r.notify_new, notify_solved: r.notify_solved };
    if (S.hasAssignedCol) row.notify_assigned = r.notify_assigned;
    if (r.isNew) row.added_by = who;
    return row;
  });
  if (picRows.length) {
    var up = await sb.from('salesweb_message_pics').upsert(picRows, { onConflict: 'user_id' });
    if (up.error) return fail('list', up.error);
  }
  for (var j = 0; j < S.rows.length; j++) {
    var r = S.rows[j], o = orig[r.user_id], phone = r.phone.trim();
    if (o ? phone === (o.phone || '') : !phone) continue;
    var w = phone
      ? await sb.from('salesweb_message_staff_phone').upsert({ user_id: r.user_id, phone: phone, updated_at: new Date().toISOString() }, { onConflict: 'user_id' })
      : await sb.from('salesweb_message_staff_phone').delete().eq('user_id', r.user_id);
    if (w.error) return fail('WhatsApp number for ' + r.name, w.error);
  }
  toast('Settings saved');
  await loadMessageSettings();
}

// Close the name search when clicking anywhere else.
document.addEventListener('click', function (e) {
  var box = document.getElementById('mms-pic-results');
  if (box && box.style.display !== 'none' && !e.target.closest('.msg-pic-search')) box.style.display = 'none';
});


// ── Order Issue: NELOS, approve or reject, the EX replacement AL ─────
// The rules live in the database (supabase/migrations/order_issue_cases.sql):
// salesweb_open_nelos_case, salesweb_decide_order_issue, and the triggers
// that tick the NELOS step and solve the case once the EX AL is collected.
// This file only draws them and calls them.

function msgPhotoPaths(m) {
  var list = (m.photo_paths && m.photo_paths.length) ? m.photo_paths.slice() : (m.photo_path ? [m.photo_path] : []);
  return list.filter(function (x, i) { return x && list.indexOf(x) === i; });
}

function msgIssueChip(m) {
  if (m.issue_decision === 'approved' && !m.ex_al_number) return ' <span class="badge badge-green" title="' + (m.issue_gda ? 'GDA opened' : 'No action required') + '">' + esc(m.issue_gda || 'Approved') + '</span>';
  if (m.issue_decision === 'approved') return ' <span class="badge badge-green" title="Replacement AL">' + esc(m.ex_al_number || 'Approved') + (m.collected_at ? ' ✓' : '') + '</span>';
  if (m.issue_decision === 'rejected') return ' <span class="badge badge-gray">Rejected</span>';
  return '';
}

function msgIssueCardHtml(m) {
  return msgDoTrackCardHtml(m) + msgIssueCardHtmlInner(m);
}
function msgDoTrackCardHtml(m) {
  var t = msgDoTrack(m);
  if (!t) return m.do_number ? '<div class="msg-card msg-do-track"><div class="msg-section-title">DO Tracker</div><div style="font-size:12px;color:var(--ink4);">DO ' + esc(m.do_number) + ' · its date is not known yet.</div></div>' : '';
  return '<div class="msg-card msg-do-track"><div class="msg-section-title">DO Tracker</div>' +
    '<div class="msg-kv"><span>DO</span><div>' + esc(m.do_number || '') + ' · ' + msgDayText(t.doDate) + '</div></div>' +
    '<div class="msg-kv"><span>Submitted</span><div>' + msgDayText(msgMyDay(m.created_at)) + ' · ' + t.lag + ' day' + (t.lag === 1 ? '' : 's') + ' after the DO</div></div>' +
    '<div class="msg-kv"><span>Solve by</span><div>' + msgDayText(t.due) + ' (' + MSG_SOLVE_WITHIN + ' days from the DO date)</div></div>' +
    '<div style="margin-top:.4rem;">' + msgDoTrackChips(m) + '</div></div>';
}
function msgIssueCardHtmlInner(m) {
  // THREE STEPS, IN THE OFFICE ORDER: a Remark (internal, the customer
  // never sees it), then NELOS may be opened, then the Decision. Approved
  // asks how many seedlings, Rejected rejects the whole case and asks the
  // Reason. The customer reads only the decision, the quantity approved and
  // the reject reason (salesweb_my_messages). The database asks for the
  // remark before NELOS and before a decision too
  // (supabase/migrations/RUN_ME_order_issue_remark_first.sql).
  var decided = m.issue_decision === 'approved' || m.issue_decision === 'rejected';
  var remark = String(m.issue_remark || '').trim();
  var hasRemark = !!remark || decided;
  var step = function (n, done, title, body) {
    return '<div class="msg-issue-row"><span class="msg-issue-tick' + (done ? ' done' : '') + '">' + (done ? '✓' : n) + '</span>' +
      '<div style="flex:1;min-width:0;"><strong>' + title + '</strong>' + body + '</div></div>';
  };
  var hint = function (t) { return '<div style="font-size:11px;color:var(--ink4);margin-top:.2rem;">' + t + '</div>'; };

  // 1. Remark
  var rem;
  if (decided || (remark && !MSG_REMARK_EDIT)) {
    rem = step(1, !!remark, 'Remark <span class="badge badge-gray" style="font-size:10px;">Internal</span>',
      '<div id="mmsg-issue-remark-text" style="font-size:13px;white-space:pre-wrap;margin-top:.2rem;">' + (remark ? esc(remark) : '<span style="color:var(--ink4);">No remark was written.</span>') + '</div>' +
      (remark ? hint((m.issue_remark_by ? esc(m.issue_remark_by) + ' · ' : '') + (m.issue_remark_at ? msgWhen(m.issue_remark_at) : '')) : '') +
      (!decided && remark && msgRemarkMine(m) ? '<div class="msg-icon-row" style="margin-top:.3rem;">' + msgIconBtn('edit', 'editIssueRemark()', 'Edit your remark') + msgIconBtn('del', 'deleteIssueRemark()', 'Delete your remark') + '</div>' : ''));
  } else {
    rem = step(1, false, 'Remark <span class="badge badge-gray" style="font-size:10px;">Internal</span>',
      '<textarea class="form-input" id="mmsg-issue-remark" rows="2" placeholder="e.g. 30 seedlings broken on arrival, photos checked" style="margin-top:.3rem;">' + esc(remark) + '</textarea>' +
      '<div style="display:flex;gap:.4rem;margin-top:.3rem;">' +
        (remark ? '<button class="btn btn-outline btn-sm" onclick="cancelIssueRemark()">Cancel</button>' : '') +
        '<button class="btn btn-primary btn-sm" id="mmsg-remark-save" onclick="saveIssueRemark()">Save remark</button></div>' +
      '');
  }

  // 2. NELOS case numbers, keyed by hand. One NELOS knows links to it.
  var nelos = hasRemark
    ? '<div class="msg-issue-row msg-nelos-block"><span class="msg-issue-tick' + (m.nelos_solved_at ? ' done' : '') + '">' + (m.nelos_solved_at ? '✓' : '2') + '</span>' +
        '<div style="flex:1;min-width:0;"><strong>NELOS case number</strong>' +
        '<div id="mmsg-nelos-list" style="margin-top:.3rem;font-size:12px;color:var(--ink3);">Loading…</div>' +
        '<div style="display:flex;gap:.4rem;margin-top:.35rem;flex-wrap:wrap;">' +
          '<input class="form-input" id="mmsg-nelos-no" placeholder="e.g. NLS-0280" style="max-width:180px;" onkeydown="if(event.key===\'Enter\'){event.preventDefault();addNelosCaseNo();}">' +
          '<button class="btn btn-outline btn-sm" id="mmsg-nelos-add" onclick="addNelosCaseNo()">Add</button></div>' +
        '</div></div>'
    : step(2, false, '<span style="color:var(--ink4);">NELOS case number</span>', '');

  // 3. Decision
  var dec;
  var seen = '<span class="badge badge-green" style="font-size:10px;">Customer sees</span>';
  if (m.issue_decision === 'approved' && !m.ex_al_number) {
    // Approved with a GDA opened off the case DO, or with no action at all.
    // Neither creates an AL, so the case is closed with Solve Case.
    var who = (m.issue_decided_by ? esc(m.issue_decided_by) : '') + (m.issue_decided_by && m.issue_decided_at ? ' · ' : '') + (m.issue_decided_at ? msgWhen(m.issue_decided_at) : '');
    dec = step(3, true, (m.issue_gda ? 'Approved — GDA opened ' : 'Approved — No action required ') + seen,
      (m.issue_gda && m.issue_qty ? '<div style="font-size:13px;margin-top:.2rem;"><strong>' + Number(m.issue_qty).toLocaleString('en-MY') + '</strong> seedlings · GDA <strong>' + esc(m.issue_gda) + '</strong></div>' : '') +
      (m.issue_note ? '<div style="font-size:12.5px;margin-top:.2rem;white-space:pre-wrap;">' + esc(m.issue_note) + '</div>' : '') +
      (who ? hint(who) : ''));
  } else if (m.issue_decision === 'approved') {
    dec = step(3, true, 'Approved ' + seen,
      '<div style="font-size:13px;margin-top:.2rem;">Replace <strong>' + Number(m.issue_qty || 0).toLocaleString('en-MY') + '</strong> seedlings</div>' +
      (m.issue_note ? '<div style="font-size:12.5px;margin-top:.2rem;white-space:pre-wrap;">' + esc(m.issue_note) + '</div>' : '') +
      '<div style="font-size:12px;color:var(--ink3);">Replacement AL <strong>' + esc(m.ex_al_number || '') + '</strong>' +
      (m.issue_decided_by ? ' · ' + esc(m.issue_decided_by) : '') + (m.issue_decided_at ? ' · ' + msgWhen(m.issue_decided_at) : '') + '</div>' +
      '<div style="font-size:12px;margin-top:.2rem;' + (m.collected_at ? 'color:var(--green);' : 'color:var(--amber);') + '">' +
      (m.collected_at ? 'Collected ' + fmtDate(m.collected_at) : 'Waiting for collection') + '</div>');
  } else if (m.issue_decision === 'rejected') {
    var why = msgRejectReason();
    dec = '<div class="msg-issue-row"><span class="msg-issue-tick rej">✕</span><div style="flex:1;"><strong>Rejected</strong> ' + seen +
      '<div style="font-size:13px;margin-top:.2rem;">Reason: ' + (why ? esc(why) : '—') + '</div>' +
      hint((m.issue_decided_by ? esc(m.issue_decided_by) + ' · ' : '') + (m.issue_decided_at ? msgWhen(m.issue_decided_at) : '')) + '</div></div>';
  } else if (!hasRemark) {
    dec = step(3, false, '<span style="color:var(--ink4);">Decision</span>', '');
  } else {
    dec = step(3, false, 'Decision',
      '<div class="msg-issue-decide" style="margin-top:.3rem;">' +
        '<div style="display:flex;gap:1rem;flex-wrap:wrap;">' +
          '<label style="display:flex;gap:.35rem;align-items:center;cursor:pointer;"><input type="radio" name="mmsg-dec" value="approved" onchange="msgDecisionPicked()"> Approved</label>' +
          '<label style="display:flex;gap:.35rem;align-items:center;cursor:pointer;"><input type="radio" name="mmsg-dec" value="rejected" onchange="msgDecisionPicked()"> Rejected</label>' +
        '</div>' +
        '<div id="mmsg-dec-approved" style="display:none;margin-top:.4rem;">' +
          '<label class="msg-field-label">Open</label>' +
          '<div style="display:flex;flex-direction:column;gap:.3rem;margin-bottom:.4rem;">' +
            '<label style="display:flex;gap:.35rem;align-items:center;cursor:pointer;"><input type="radio" name="mmsg-ap-mode" value="ea" checked onchange="msgApModePicked()"> An Exchange AL (EA-)</label>' +
            '<label style="display:flex;gap:.35rem;align-items:center;cursor:pointer;"><input type="radio" name="mmsg-ap-mode" value="gda" onchange="msgApModePicked()"> A Goods Delivery Acknowledgement (GDA)</label>' +
            '<label style="display:flex;gap:.35rem;align-items:center;cursor:pointer;"><input type="radio" name="mmsg-ap-mode" value="none" onchange="msgApModePicked()"> No action required</label>' +
          '</div>' +
          '<div id="mmsg-ap-ea">' +
            '<label class="msg-field-label">Seedlings approved</label>' +
            '<input class="form-input" id="mmsg-issue-qty" type="number" min="1" step="1" placeholder="Seedlings to replace" style="max-width:190px;"></div>' +
          '<div id="mmsg-ap-gda" style="display:none;"><label class="msg-field-label">Seedlings short, by DO line</label><div id="mmsg-gda-lines" style="font-size:12.5px;">Loading…</div></div>' +
          '<label class="msg-field-label" style="margin-top:.4rem;">Details to Customer (optional)</label>' +
          '<textarea class="form-input" id="mmsg-issue-approve-note" rows="2" placeholder="What is approved, for the customer"></textarea></div>' +
        '<div id="mmsg-dec-rejected" style="display:none;margin-top:.4rem;">' +
          '<label class="msg-field-label">Reason</label>' +
          '<textarea class="form-input" id="mmsg-issue-note" rows="2" placeholder="Why the whole case is rejected"></textarea></div>' +
        '<button class="btn btn-primary btn-sm" id="mmsg-decide" style="margin-top:.5rem;display:none;" onclick="decideOrderIssue()">Submit decision</button>' +
      '</div>');
  }
  var waC = decided ? waNumber(m.phone) : '';
  if (waC) dec += '<div style="margin:.3rem 0 0 2rem;"><a class="btn btn-outline btn-sm" href="https://wa.me/' + waC + '?text=' + encodeURIComponent(msgIssueWaText(m)) + '" target="_blank" rel="noopener">WhatsApp the decision</a></div>';
  return '<div class="msg-card">' +
    '<div class="msg-section-title"><span class="msg-num">!</span> Order Issue — Solving</div>' +
    rem + nelos + dec +
  '</div>';
}

var MSG_REMARK_EDIT = false;
// The reject reason is the newest note the decision wrote, the same text
// salesweb_my_messages hands the customer.
function msgRejectReason() {
  var pre = 'Order issue REJECTED. ';
  var e = (MSG_EVENTS || []).filter(function (x) { return x.kind === 'note' && String(x.body || '').indexOf(pre) === 0; }).slice(-1)[0];
  return e ? String(e.body).slice(pre.length) : '';
}
// The remark is changed or deleted by the person who wrote it, nobody else.
// A remark saved before its author was recorded by login can be changed by
// anybody, which is what the database allows too.
function msgRemarkMine(m) {
  return !m.issue_remark_by_id || (window.__SW_USER_ID__ && m.issue_remark_by_id === window.__SW_USER_ID__);
}
function editIssueRemark() { MSG_REMARK_EDIT = true; renderMessageDetail(); }
async function deleteIssueRemark() {
  var m = MSG_CURRENT; if (!m) return;
  if (!msgRemarkMine(m)) { toast('Only the person who wrote the remark can delete it', 'error'); return; }
  if (!confirm('Delete the remark?')) return;
  var r = await sb.rpc('salesweb_clear_issue_remark', { p_id: m.id });
  if (r.error) { toast('Error: ' + r.error.message, 'error'); return; }
  toast('Remark deleted');
  await reloadCurrentMessage();
}
function cancelIssueRemark() { MSG_REMARK_EDIT = false; renderMessageDetail(); }
async function saveIssueRemark() {
  var m = MSG_CURRENT; if (!m) return;
  var el = document.getElementById('mmsg-issue-remark');
  var text = el ? el.value.trim() : '';
  if (!text) { toast('Write the remark', 'error'); if (el) el.focus(); return; }
  var btn = document.getElementById('mmsg-remark-save'); if (btn) { btn.disabled = true; btn.textContent = 'Saving…'; }
  var r = await sb.rpc('salesweb_save_issue_remark', { p_id: m.id, p_remark: text });
  if (r.error) {
    toast(/salesweb_save_issue_remark|schema cache|does not exist/i.test(r.error.message || '')
      ? 'Not saved: run RUN_ME_order_issue_remark_first.sql in Supabase first' : 'Error: ' + r.error.message, 'error');
    if (btn) { btn.disabled = false; btn.textContent = 'Save remark'; }
    return;
  }
  MSG_REMARK_EDIT = false;
  toast('Remark saved');
  await reloadCurrentMessage();
}
function msgApMode() { return (document.querySelector('input[name="mmsg-ap-mode"]:checked') || {}).value || 'ea'; }
function msgApModePicked() {
  var v = msgApMode();
  document.getElementById('mmsg-ap-ea').style.display = v === 'ea' ? '' : 'none';
  document.getElementById('mmsg-ap-gda').style.display = v === 'gda' ? '' : 'none';
  if (v === 'gda') msgLoadGdaLines();
}
// The GDA is opened off the case DO, line by line, the way the GDA page in
// the AI system writes it. The database reads the DO (staff only).
var MSG_GDA = null;
async function msgLoadGdaLines() {
  var m = MSG_CURRENT; var box = document.getElementById('mmsg-gda-lines');
  if (!m || !box) return;
  if (MSG_GDA && MSG_GDA.id === m.id) { msgDrawGdaLines(); return; }
  box.textContent = 'Loading…';
  var r = await sb.rpc('salesweb_issue_do_lines', { p_id: m.id });
  if (MSG_CURRENT !== m) return;
  if (r.error) {
    box.innerHTML = '<span style="color:var(--red,#b91c1c);">' + esc(/could not find the function|schema cache/i.test(r.error.message || '') ? 'Run RUN_ME_order_issue_open_gda.sql in Supabase first.' : r.error.message) + '</span>';
    MSG_GDA = null; return;
  }
  MSG_GDA = { id: m.id, d: r.data || {} };
  msgDrawGdaLines();
}
function msgDrawGdaLines() {
  var box = document.getElementById('mmsg-gda-lines'); if (!box || !MSG_GDA) return;
  var d = MSG_GDA.d, bad = function (t) { return '<span style="color:var(--red,#b91c1c);">' + esc(t) + '</span>'; };
  if (!d.do_number) { box.innerHTML = bad('This case names no DO, so no GDA can be opened off it.'); return; }
  if (!d.found) { box.innerHTML = bad('DO ' + d.do_number + ' is not in the system.'); return; }
  if (d.cancelled) { box.innerHTML = bad('DO ' + d.do_number + ' is cancelled.'); return; }
  if (d.gda_number) { box.innerHTML = bad('DO ' + d.do_number + ' already has ' + d.gda_number + '. One DO has one GDA.'); return; }
  var lines = d.lines || [];
  if (!lines.length) { box.innerHTML = bad('DO ' + d.do_number + ' has no lines.'); return; }
  var one = lines.length === 1;
  box.innerHTML = '<div style="color:var(--ink3);margin-bottom:.25rem;">DO <strong>' + esc(d.do_number) + '</strong></div>' + lines.map(function (l) {
    var label = [l.plot, l.breed, l.batch ? 'Batch ' + l.batch : ''].filter(Boolean).map(esc).join(' · ');
    return '<div class="mmsg-gda-line" data-line="' + l.line + '" style="display:flex;gap:.5rem;align-items:center;padding:.2rem 0;flex-wrap:wrap;">' +
      '<label style="display:flex;gap:.35rem;align-items:center;cursor:pointer;flex:1;min-width:180px;"><input type="checkbox" class="mmsg-gda-tick"' + (one ? ' checked' : '') + ' onchange="msgGdaTick(this)"> ' + label + ' <span style="color:var(--ink4);">(DO ' + Number(l.qty || 0).toLocaleString('en-MY') + ')</span></label>' +
      '<input class="form-input mmsg-gda-qty" type="number" min="1" step="1" placeholder="Qty short" style="max-width:120px;"' + (one ? '' : ' disabled') + '></div>';
  }).join('');
}
function msgGdaTick(cb) {
  var q = cb.closest('.mmsg-gda-line').querySelector('.mmsg-gda-qty');
  q.disabled = !cb.checked; if (cb.checked) q.focus(); else q.value = '';
}
function msgDecisionPicked() {
  var v = (document.querySelector('input[name="mmsg-dec"]:checked') || {}).value;
  document.getElementById('mmsg-dec-approved').style.display = v === 'approved' ? '' : 'none';
  document.getElementById('mmsg-dec-rejected').style.display = v === 'rejected' ? '' : 'none';
  document.getElementById('mmsg-decide').style.display = v ? '' : 'none';
  var f = document.getElementById(v === 'approved' ? 'mmsg-issue-qty' : 'mmsg-issue-note'); if (f) f.focus();
}

// Every NELOS case opened from this message, oldest first, each with
// whether it is solved. A database without the list function falls back to
// the one case the message names.
async function msgFillNelosList(m) {
  var box = document.getElementById('mmsg-nelos-list');
  if (!box) return;
  var rows = [];
  var r = await sb.rpc('salesweb_message_nelos_cases', { p_id: m.id });
  if (!r.error) rows = r.data || [];
  else if (m.nelos_case_id) rows = [{ case_no: m.nelos_case_no, status: m.nelos_solved_at ? 'resolved' : 'open', solved_at: m.nelos_solved_at, solved_by: m.nelos_solved_by }];
  if (MSG_CURRENT !== m || !document.body.contains(box)) return;
  if (!rows.length) { box.textContent = 'None added yet.'; return; }
  var key = function (x) { return String(x || '').toUpperCase().replace(/[^A-Z0-9]/g, ''); };
  var keyed = (m.nelos_case_nos || []).map(key);
  box.innerHTML = rows.map(function (c) {
    var none = c.status === 'not_found' || c.id == null;
    var done = c.status === 'resolved' || c.status === 'closed';
    var mine = keyed.indexOf(key(c.case_no)) >= 0;
    return '<div style="display:flex;gap:.4rem;align-items:center;padding:.15rem 0;">' +
      '<span style="color:' + (none ? 'var(--ink4)' : done ? 'var(--green)' : 'var(--amber)') + ';font-weight:700;">' + (none ? '?' : done ? '✓' : '…') + '</span>' +
      '<span style="flex:1;min-width:0;">' + (none ? '<strong style="color:var(--ink1,inherit);">' + esc(c.case_no || '') + '</strong>'
        : '<a href="https://ai.mjmnursery.com/nelos/nelos_case.html?id=' + encodeURIComponent(c.id) + '" target="_blank" rel="noopener" title="Open this case in NELOS" style="font-weight:700;color:var(--green-dark,#1b4332);text-decoration:underline;">' + esc(c.case_no || String(c.id)) + ' ↗</a>') +
      (none ? ' · not found in NELOS yet. It links by itself once that case exists.'
        : (c.title ? ' · ' + esc(c.title) : '') + ' · ' +
          (done ? 'Solved ' + msgWhen(c.solved_at) + (c.solved_by ? ' by ' + esc(c.solved_by) : '') : 'Open in NELOS, not solved yet')) +
      '</span>' + (mine ? msgIconBtn('del', 'removeNelosCaseNo(\'' + esc(String(c.case_no).replace(/'/g, '')) + '\')', 'Take this case number off') : '') + '</div>';
  }).join('');
}

async function addNelosCaseNo() {
  var m = MSG_CURRENT; if (!m) return;
  var el = document.getElementById('mmsg-nelos-no');
  var no = el ? el.value.trim() : '';
  if (!no) { toast('Key the NELOS case number', 'error'); if (el) el.focus(); return; }
  var btn = document.getElementById('mmsg-nelos-add'); if (btn) { btn.disabled = true; btn.textContent = 'Adding…'; }
  var r = await sb.rpc('salesweb_link_nelos_case', { p_id: m.id, p_no: no });
  if (r.error) {
    toast(/salesweb_link_nelos_case|schema cache|does not exist/i.test(r.error.message || '')
      ? 'Not added: run RUN_ME_order_issue_nelos_case_numbers.sql in Supabase first' : 'Error: ' + r.error.message, 'error');
    if (btn) { btn.disabled = false; btn.textContent = 'Add'; }
    return;
  }
  toast('NELOS case ' + r.data + ' added');
  await reloadCurrentMessage();
}
async function removeNelosCaseNo(no) {
  var m = MSG_CURRENT; if (!m) return;
  if (!confirm('Take NELOS case ' + no + ' off this case?')) return;
  var r = await sb.rpc('salesweb_unlink_nelos_case', { p_id: m.id, p_no: no });
  if (r.error) { toast('Error: ' + r.error.message, 'error'); return; }
  toast('Taken off');
  await reloadCurrentMessage();
}

// What the customer is told about the decision. Same wording as
// issueOutcome() in supabase/functions/whatsapp/index.ts, change both.
function msgIssueOutcome(m) {
  var qty = Number(m.issue_qty || 0).toLocaleString('en-MY');
  if (m.ex_al_number) return qty + ' seedlings will be replaced. Book your collection with Order No. ' + m.ex_al_number + ' at collect.mjmnursery.com';
  if (m.issue_qty && m.order_number) return qty + ' seedlings approved. Book your collection with Order No. ' + m.order_number + ' at collect.mjmnursery.com';
  if (m.issue_qty) return qty + ' seedlings approved. Our team will contact you to arrange this';
  return 'No further action is needed';
}
function msgIssueWaText(m) {
  if (m.issue_decision === 'rejected') {
    var why = msgRejectReason();
    return 'Hi ' + (m.name || '') + ', your case ' + m.ref + ' with MJM Nursery has been reviewed and was not approved.' + (why ? ' Reason: ' + why + '.' : '') + ' Please contact us if you have any questions.';
  }
  return 'Hi ' + (m.name || '') + ', your case ' + m.ref + ' with MJM Nursery has been approved. ' + msgIssueOutcome(m) + '.' +
    (m.issue_note ? ' Details: ' + String(m.issue_note).trim().replace(/[.!?]*$/, '.') : '') + ' Thank you for choosing MJM Nursery.';
}
// The decision goes to the customer on WhatsApp by itself, through the
// whatsapp edge function. It writes its own line in the case history, so
// only a real failure needs a toast.
async function msgWhatsappDecision(id) {
  try {
    var r = await sb.functions.invoke('whatsapp', { body: { action: 'send_issue_decision', id: id } });
    if (r.error) {
      var ctx = r.error.context, msg = r.error.message || 'failed';
      if (ctx && typeof ctx.json === 'function') { try { var j = await ctx.json(); if (j && j.error) msg = j.error; } catch (e) {} }
      toast('Decision saved. WhatsApp not sent: ' + msg, 'error'); return;
    }
    var d = r.data || {};
    if (d.ok) toast('Customer told on WhatsApp');
    else if (!d.not_configured && !d.disabled) toast('Decision saved. WhatsApp not sent: ' + (d.error || 'failed'), 'error');
  } catch (e) { toast('Decision saved. WhatsApp not sent: ' + (e.message || e), 'error'); }
}

async function decideOrderIssue(decision) {
  var m = MSG_CURRENT; if (!m) return;
  decision = decision || (document.querySelector('input[name="mmsg-dec"]:checked') || {}).value;
  if (!decision) { toast('Choose Approved or Rejected', 'error'); return; }
  var qtyEl = document.getElementById('mmsg-issue-qty');
  var noteEl = document.getElementById('mmsg-issue-note');
  var qty = qtyEl ? parseInt(qtyEl.value, 10) : NaN;
  var note = noteEl ? noteEl.value.trim() : '';
  var apNoteEl = document.getElementById('mmsg-issue-approve-note');
  var apNote = apNoteEl ? apNoteEl.value.trim() : '';
  var mode = decision === 'approved' ? msgApMode() : '';
  if (mode === 'gda') {
    var picked = [], bad = null;
    document.querySelectorAll('.mmsg-gda-line').forEach(function (row) {
      if (!row.querySelector('.mmsg-gda-tick').checked) return;
      var qEl = row.querySelector('.mmsg-gda-qty'), q = parseInt(qEl.value, 10);
      if (!(q > 0)) { bad = bad || qEl; return; }
      picked.push({ line: Number(row.getAttribute('data-line')), qty: q });
    });
    if (bad) { toast('Key the seedlings short on each ticked line', 'error'); bad.focus(); return; }
    if (!picked.length) { toast('Tick the DO line that was short and key how many', 'error'); return; }
    var tot = picked.reduce(function (t, x) { return t + x.qty; }, 0);
    var doNo = (MSG_GDA && MSG_GDA.d && MSG_GDA.d.do_number) || m.do_number || '';
    if (!confirm('Approve ' + m.ref + ' and open GDA-' + doNo + ' for ' + tot + ' seedlings?\n\nNo AL is created. It cannot be undone from here.')) return;
    var b1 = document.getElementById('mmsg-decide'); if (b1) { b1.disabled = true; b1.textContent = 'Saving…'; }
    var r1 = await sb.rpc('salesweb_approve_order_issue_gda', { p_id: m.id, p_lines: picked, p_note: apNote || null });
    if (r1.error) {
      toast('Error: ' + (/could not find the function|schema cache/i.test(r1.error.message) ? 'Run RUN_ME_order_issue_open_gda.sql in Supabase first.' : r1.error.message), 'error');
      MSG_GDA = null; await reloadCurrentMessage(); return;
    }
    MSG_GDA = null;
    toast('Approved. ' + r1.data + ' opened');
  await msgWhatsappDecision(m.id);
    await reloadCurrentMessage();
    return;
  }
  if (mode === 'none') {
    if (!confirm('Approve ' + m.ref + ' with no action required?\n\nNo AL and no GDA is opened. It cannot be undone from here.')) return;
    var b0 = document.getElementById('mmsg-decide'); if (b0) { b0.disabled = true; b0.textContent = 'Saving…'; }
    var r0 = await sb.rpc('salesweb_approve_order_issue_no_al', { p_id: m.id, p_qty: null, p_gda: null, p_note: apNote || null });
    if (r0.error) {
      toast('Error: ' + (/could not find the function|schema cache/i.test(r0.error.message) ? 'Run RUN_ME_order_issue_approve_without_al.sql in Supabase first.' : r0.error.message), 'error');
      await reloadCurrentMessage(); return;
    }
    toast('Approved. No action required');
  await msgWhatsappDecision(m.id);
    await reloadCurrentMessage();
    return;
  }
  if (decision === 'approved') {
    if (!(qty > 0)) { toast('Key how many seedlings to replace', 'error'); if (qtyEl) qtyEl.focus(); return; }
    if (!confirm('Approve ' + m.ref + '?\n\nA replacement AL for ' + qty + ' seedlings will be created for this customer. It cannot be undone from here.')) return;
  } else {
    if (!note) { toast('Write the reason it is rejected', 'error'); if (noteEl) noteEl.focus(); return; }
    if (!confirm('Reject the whole of ' + m.ref + '?\n\nThe customer will see the reason.')) return;
  }
  var btn = document.getElementById('mmsg-decide');
  if (btn) { btn.disabled = true; btn.textContent = 'Saving…'; }
  var r = await sb.rpc('salesweb_decide_order_issue', { p_id: m.id, p_decision: decision, p_qty: decision === 'approved' ? qty : null, p_note: decision === 'rejected' ? note : (apNote || null) });
  if (r.error) { toast('Error: ' + r.error.message, 'error'); await reloadCurrentMessage(); return; }
  toast(decision === 'approved' ? 'Approved. Replacement AL ' + r.data + ' created' : 'Rejected');
  await msgWhatsappDecision(m.id);
  await reloadCurrentMessage();
}

// Small icon buttons for edit and delete, drawn the same everywhere.
var MSG_ICON_EDIT = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg>';
var MSG_ICON_DEL = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 6h18"/><path d="M8 6V4h8v2"/><path d="M19 6l-1 14H6L5 6"/></svg>';
function msgIconBtn(kind, onclick, title) {
  return '<button type="button" class="msg-icon-btn' + (kind === 'del' ? ' del' : '') + '" onclick="' + onclick + '" title="' + esc(title) + '" aria-label="' + esc(title) + '">' + (kind === 'del' ? MSG_ICON_DEL : MSG_ICON_EDIT) + '</button>';
}

// ── Customer informed (every topic but Order Issue) ─────────────────
// A tick and a date in Notes: "I have told the customer, on this day".
// It is its own event (kind 'informed', body the YYYY-MM-DD day, an empty
// body when the tick is taken off) and the newest one is the answer, so
// the notes stay remarks for our own view. A note from before this, with
// "[Replied by WhatsApp]" in front, still shows its badge.
function msgTodayIso() {
  var d = new Date();
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
}
function msgDay(d) {
  if (!d) return '—';
  return new Date(d).toLocaleDateString('en-MY', { day: '2-digit', month: 'short', year: 'numeric' });
}
// The body is the day, and where somebody records it for another
// person, "YYYY-MM-DD|Their name". actor_name is who RECORDED it.
function msgInformed(events) {
  var last = (events || []).filter(function (e) { return e.kind === 'informed'; }).slice(-1)[0];
  if (!last) return null;
  var body = String(last.body || ''), cut = body.indexOf('|');
  var day = cut >= 0 ? body.slice(0, cut) : body;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return null;
  var rec = last.actor_name || '';
  var who = cut >= 0 ? body.slice(cut + 1).trim() : '';
  return { on: day, by: who || rec, rec: rec, onBehalf: !!who && who !== rec, at: last.created_at };
}
// The people who may have told the customer: the case handlers on the
// Settings list, plus whoever else is named in the box.
function msgInformerOpts(inf) {
  var me = (document.getElementById('admin-name') || {}).textContent || '';
  var names = [];
  MSG_HANDLERS.forEach(function (h) { if (h.name && h.name !== me && names.indexOf(h.name) < 0) names.push(h.name); });
  var cur = inf && inf.onBehalf ? inf.by : '';
  var other = cur && names.indexOf(cur) < 0;
  return '<option value="">Myself' + (me ? ' (' + esc(me) + ')' : '') + '</option>' +
    names.map(function (n) { return '<option value="' + esc(n) + '"' + (n === cur ? ' selected' : '') + '>' + esc(n) + '</option>'; }).join('') +
    (other ? '<option value="' + esc(cur) + '" selected>' + esc(cur) + '</option>' : '') +
    '<option value="__other">Someone else…</option>';
}
function msgInformedHtml(events) {
  var inf = msgInformed(events);
  return '<div class="msg-informed' + (inf ? ' on' : '') + '" id="mmsg-informed">' +
    '<label class="msg-informed-tick"><input type="checkbox" id="mmsg-informed-on"' + (inf ? ' checked' : '') + ' onchange="saveMessageInformed()"> Customer informed</label>' +
    '<span class="msg-informed-date"><span>on</span><input type="date" class="form-input" id="mmsg-informed-date" value="' + (inf ? inf.on : msgTodayIso()) + '" max="' + msgTodayIso() + '" onchange="msgInformedChanged()"></span>' +
    '<span class="msg-informed-date"><span>by</span><select class="form-input" id="mmsg-informed-by" onfocus="this.dataset.was=this.value" onchange="msgInformedChanged(this)">' + msgInformerOpts(inf) + '</select></span>' +
    (inf ? '<span class="msg-informed-who">' + (inf.onBehalf ? 'Recorded by ' + esc(inf.rec || 'Staff') + ' for ' + esc(inf.by) : 'Ticked by ' + esc(inf.by || 'Staff')) + ' · ' + msgWhen(inf.at) + '</span>' : '') +
  '</div>';
}
function msgInformedChanged(sel) {
  if (sel && sel.value === '__other') {
    var n = (prompt('Who informed the customer?') || '').replace(/\|/g, ' ').trim();
    // Cancelled: put the box back and save nothing.
    if (!n) { sel.value = sel.dataset.was || ''; return; } else {
      var o = document.createElement('option'); o.value = n; o.textContent = n;
      sel.insertBefore(o, sel.querySelector('option[value="__other"]')); sel.value = n;
    }
  }
  if (sel) sel.dataset.was = sel.value;
  if (document.getElementById('mmsg-informed-on').checked) saveMessageInformed();
}
async function saveMessageInformed() {
  var m = MSG_CURRENT; if (!m) return;
  var on = document.getElementById('mmsg-informed-on');
  var dateEl = document.getElementById('mmsg-informed-date');
  var byEl = document.getElementById('mmsg-informed-by');
  var day = on.checked ? (dateEl.value || '') : '';
  if (on.checked && !/^\d{4}-\d{2}-\d{2}$/.test(day)) { toast('Pick the date the customer was informed', 'error'); on.checked = false; dateEl.focus(); return; }
  if (day && day > msgTodayIso()) { toast('The date cannot be in the future', 'error'); on.checked = false; return; }
  var nameEl = document.getElementById('admin-name');
  var me = nameEl ? nameEl.textContent : null;
  var who = byEl && byEl.value && byEl.value !== '__other' ? byEl.value : '';
  if (who && who === me) who = '';
  on.disabled = true; dateEl.disabled = true; if (byEl) byEl.disabled = true;
  var r = await sb.from('salesweb_message_events').insert({
    message_id: m.id, kind: 'informed', body: day ? (who ? day + '|' + who : day) : '',
    actor_id: window.__SW_USER_ID__, actor_name: me,
  });
  if (r.error) { toast('Error: ' + r.error.message, 'error'); on.checked = !on.checked; on.disabled = false; dateEl.disabled = false; if (byEl) byEl.disabled = false; return; }
  toast(day ? 'Customer informed on ' + msgDay(day + 'T00:00:00') + (who ? ' by ' + who : '') : 'Tick taken off');
  await reloadCurrentMessage();
}

// ── A note can be edited by the person who wrote it, and nobody else ──
// The database holds the same rule: staff may update a note only where
// actor_id is their own login, and only its body.
function msgMayEditNote(n) {
  // The notes the Order Issue decision writes are not yours to change: the
  // reject reason the customer reads is one of them.
  return !!(n && n.kind === 'note' && n.id && n.actor_id && window.__SW_USER_ID__ && n.actor_id === window.__SW_USER_ID__ &&
    String(n.body || '').indexOf('Order issue ') !== 0);
}
async function deleteMessageNote(id) {
  var n = (MSG_EVENTS || []).find(function (e) { return e.id === id; });
  if (!msgMayEditNote(n)) { toast('Only the person who wrote this note can delete it', 'error'); return; }
  if (!confirm('Delete this note?')) return;
  var r = await sb.from('salesweb_message_events').delete().eq('id', id).eq('actor_id', window.__SW_USER_ID__).select('id');
  if (r.error || !r.data || !r.data.length) {
    toast(r.error ? 'Error: ' + r.error.message : 'Not deleted: the database does not allow it yet (run RUN_ME_order_issue_nelos_case_numbers.sql)', 'error');
    return;
  }
  toast('Note deleted');
  await reloadCurrentMessage();
}
function msgNoteText(body) {
  var b = String(body || '');
  return msgReplyChannel(b) ? b.slice(b.indexOf(']') + 1).trim() : b;
}
function editMessageNote(id) {
  var n = (MSG_EVENTS || []).find(function (e) { return e.id === id; });
  if (!msgMayEditNote(n)) { toast('Only the person who wrote this note can edit it', 'error'); return; }
  var box = document.getElementById('mmsg-note-body-' + id); if (!box) return;
  box.innerHTML = '<textarea class="form-input" rows="3" id="mmsg-note-edit-' + id + '"></textarea>' +
    '<div class="msg-note-actions"><button class="btn btn-outline btn-sm" onclick="reloadCurrentMessage()">Cancel</button>' +
    '<button class="btn btn-primary btn-sm" id="mmsg-note-save-' + id + '" onclick="saveEditedNote(' + id + ')">Save</button></div>';
  var ta = document.getElementById('mmsg-note-edit-' + id);
  ta.value = msgNoteText(n.body); ta.focus();
}
async function saveEditedNote(id) {
  var n = (MSG_EVENTS || []).find(function (e) { return e.id === id; });
  if (!msgMayEditNote(n)) { toast('Only the person who wrote this note can edit it', 'error'); return; }
  var ta = document.getElementById('mmsg-note-edit-' + id);
  var text = (ta.value || '').trim();
  if (!text) { toast('A note cannot be empty', 'error'); ta.focus(); return; }
  var ch = msgReplyChannel(n.body);
  var body = ch ? '[Replied by ' + ch + '] ' + text : text;
  var btn = document.getElementById('mmsg-note-save-' + id); btn.disabled = true; btn.textContent = 'Saving…';
  var r = await sb.from('salesweb_message_events').update({ body: body }).eq('id', id).eq('actor_id', window.__SW_USER_ID__).select('id');
  if (r.error || !r.data || !r.data.length) {
    toast(r.error ? 'Error: ' + r.error.message : 'Not saved: the database does not allow editing notes yet (run RUN_ME_message_notes_editable.sql)', 'error');
    btn.disabled = false; btn.textContent = 'Save'; return;
  }
  toast('Note updated');
  await reloadCurrentMessage();
}
function msgReplyChannel(body) {
  var b = String(body || '');
  if (b.indexOf('[Replied by ') !== 0) return '';
  var end = b.indexOf(']');
  return end > 0 ? b.slice(12, end) : '';
}

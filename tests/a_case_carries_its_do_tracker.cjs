// The DO tracker on the Admin Portal messages page: submitted within 7 days
// of the DO date, and solved within 14. Admin only, never the customer page.
const fs = require('fs'), path = require('path');
const src = fs.readFileSync(path.join(__dirname, '../public/admin-messages.js'), 'utf8');
const shop = fs.readFileSync(path.join(__dirname, '../src/pages/shop/main.js'), 'utf8');
let pass = 0, fail = 0;
const check = (n, ok, got) => { if (ok) pass++; else { fail++; console.log('FAIL', n, got === undefined ? '' : '-> ' + got); } };
const start = src.indexOf('var MSG_SUBMIT_WITHIN'), end = src.indexOf('function msgMissingTable');
check('the tracker helpers are in the admin page', start > 0 && end > start);
let api = {};
try {
  const esc = s => String(s), body = src.slice(start, end);
  api = new Function('esc', body + '; return { msgDoTrack, msgDoTrackChips };')(esc);
} catch (e) { check('helpers evaluate', false, e.message); }
const T = api.msgDoTrack || (() => null), C = api.msgDoTrackChips || (() => '');
const day = n => new Date(Date.now() + n * 86400000).toLocaleDateString('en-CA', { timeZone: 'Asia/Kuala_Lumpur' });
const at = n => new Date(Date.now() + n * 86400000).toISOString();
let t = T({ do_date: day(-5), created_at: at(-1), status: 'New' });
check('submitted 4 days after the DO is within 7', t && t.inWindow && t.lag === 4, JSON.stringify(t));
check('9 days left to solve', t && t.left === 9, t && t.left);
t = T({ do_date: day(-20), created_at: at(-10), status: 'New' });
check('submitted 10 days after is late', t && !t.inWindow && t.lag === 10);
check('6 days overdue', t && t.left === -6 && /Overdue 6 days/.test(C({ do_date: day(-20), created_at: at(-10), status: 'New' })));
t = T({ do_date: day(-30), created_at: at(-28), status: 'Resolved', resolved_at: at(-20) });
check('solved on day 10 is on time', t && t.onTime === true);
t = T({ do_date: day(-30), created_at: at(-28), status: 'Resolved', resolved_at: at(-10) });
check('solved on day 20 is 6 days late', t && t.solvedLate === 6 && /Solved 6 days late/.test(C({ do_date: day(-30), created_at: at(-28), status: 'Resolved', resolved_at: at(-10) })));
check('no DO date draws a dash', T({}) === null && /—/.test(C({})));
check('the table has a DO Tracker column', /<th>DO Tracker<\/th>/.test(src) && /msgDoTrackChips\(m\)/.test(src));
check('the case detail carries it', /msgDoTrackCardHtml\(m\) \+ msgIssueCardHtmlInner\(m\)/.test(src));
check('the customer page shows no tracker', !/do_date|DO Tracker|Within 7 days/.test(shop));
console.log(pass + ' passed, ' + fail + ' failed'); process.exit(fail ? 1 : 0);

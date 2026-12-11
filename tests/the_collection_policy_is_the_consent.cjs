/* The Customer Collection Policy tab IS the consent the customer signs.
 *
 * The office: the Sales Web shows the same 11 terms the Admin Portal asks the
 * customer to tick, in English. src/pages/shop/consentTerms.js is a word for
 * word copy of Mobile/src/lib/consentTerms.js; where the Mobile repository is
 * checked out beside this one the two are compared.
 *
 * Run: node tests/the_collection_policy_is_the_consent.cjs
 */
const fs = require('fs');
const path = require('path');
let fails = 0;
const is = (got, want, msg) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fails++; console.log((ok ? 'pass  ' : 'FAIL  ') + msg + (ok ? '' : '\n        got  ' + JSON.stringify(got) + '\n        want ' + JSON.stringify(want))); };
const root = path.join(__dirname, '..');
const termsFile = path.join(root, 'src', 'pages', 'shop', 'consentTerms.js');
const page = fs.readFileSync(path.join(root, 'src', 'pages', 'shop', 'InformationPage.jsx'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
(async () => {
  let T = null;
  try { T = await import(termsFile); } catch (e) { is('threw: ' + e.message, 'loads', 'consentTerms.js loads'); }
  if (T) {
    is(T.CONSENT_TERMS.length, 11, 'eleven terms');
    is(T.CONSENT_TERMS.map((t, i) => (t.warn ? i + 1 : 0)).filter(Boolean), [4], 'Seal Retention is the one marked');
  }
  is(/from '\.\/consentTerms\.js'/.test(page) && /CONSENT_TERMS\.map\(/.test(page), true, 'the Collection tab draws the consent terms');
  is(/t\.title\.en/.test(page) && /t\.body\.en/.test(page) && !/t\.title\[|t\.body\[/.test(page), true, 'in English only');
  is(/CONSENT_DECLARATION\.en/.test(page), true, 'with the customer declaration');
  is(/t\.warn|#dc2626|#b91c1c/.test(page), false, 'no term is set in red on the website');
  is(/Loading Accuracy|Finality of Sale/.test(page), false, 'the old five terms are gone');
  const mobile = path.join(root, '..', 'Mobile', 'src', 'lib', 'consentTerms.js');
  if (fs.existsSync(mobile)) is(fs.readFileSync(mobile, 'utf8') === fs.readFileSync(termsFile, 'utf8'), true, 'word for word the Admin Portal copy');
  else console.log('skip  the Mobile repository is not beside this one');
  console.log(fails ? '\n' + fails + ' failed' : '\nall good');
  process.exit(fails ? 1 : 0);
})();

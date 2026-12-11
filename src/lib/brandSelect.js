// Branded dropdown for a native <select>.
//
// A native select's open list cannot be styled: hover and selected colours
// are ignored by Chrome, Safari and iOS. So the select stays in the form,
// hidden from sight but still the ONE source of truth, and a button plus a
// listbox are drawn over it:
//   - picking an option sets select.value and fires a bubbling "change",
//     so React onChange, the form code (which reads select.value) and its
//     validation run exactly as they did;
//   - a form reset, or code setting the value, is picked up again (sync on
//     reset and whenever the list opens);
//   - the options are read off the select, never copied, so the list of
//     topics is still decided in one place.
// Keyboard: Enter, Space, Alt+Down open; Up/Down/Home/End move; Enter picks;
// Esc closes; typing a letter jumps to the next option starting with it.

let seq = 0;

export function enhanceSelect(sel) {
  if (!sel || sel.dataset.brandSelect) return null;
  sel.dataset.brandSelect = '1';
  const id = 'bsel-' + (++seq);

  const wrap = document.createElement('div');
  wrap.className = 'bsel';
  sel.parentNode.insertBefore(wrap, sel);
  wrap.appendChild(sel);
  sel.classList.add('bsel-native');
  sel.tabIndex = -1;
  sel.setAttribute('aria-hidden', 'true');

  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'bsel-btn';
  btn.id = id + '-btn';
  btn.setAttribute('aria-haspopup', 'listbox');
  btn.setAttribute('aria-expanded', 'false');
  btn.setAttribute('aria-controls', id + '-list');
  btn.innerHTML = '<span class="bsel-value"></span>' +
    '<svg class="bsel-arrow" viewBox="0 0 20 20" aria-hidden="true"><path d="M5.5 7.5 10 12l4.5-4.5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>';
  wrap.appendChild(btn);

  // The existing <label for="..."> names the button too.
  const label = sel.id && document.querySelector('label[for="' + sel.id + '"]');
  if (label) {
    if (!label.id) label.id = id + '-label';
    btn.setAttribute('aria-labelledby', label.id + ' ' + btn.id);
    label.addEventListener('click', (e) => { e.preventDefault(); btn.focus(); });
  }

  const list = document.createElement('ul');
  list.className = 'bsel-list';
  list.id = id + '-list';
  list.setAttribute('role', 'listbox');
  list.tabIndex = -1;
  if (label) list.setAttribute('aria-labelledby', label.id);
  wrap.appendChild(list);

  let active = -1;
  const valueEl = btn.querySelector('.bsel-value');
  const opts = () => Array.prototype.slice.call(sel.options);

  // "Order Issue (Missing seedlings, ...)" is shown as a title with its
  // description under it. Visual only: the option and its value are unchanged.
  function split(text) {
    const i = text.indexOf(' (');
    if (i > 0 && text.endsWith(')')) return [text.slice(0, i), text.slice(i + 2, -1)];
    return [text, ''];
  }
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

  function render() {
    list.innerHTML = opts().map((o, i) => {
      const [t, d] = split(o.text);
      const placeholder = o.value === '';
      return '<li role="option" id="' + id + '-o' + i + '" data-i="' + i + '"' +
        ' aria-selected="' + (o.selected && !placeholder ? 'true' : 'false') + '"' +
        (o.disabled ? ' aria-disabled="true"' : '') +
        ' class="bsel-opt' + (placeholder ? ' is-placeholder' : '') + '">' +
        '<span class="bsel-opt-title">' + esc(t) + '</span>' +
        (d ? '<span class="bsel-opt-desc">' + esc(d) + '</span>' : '') +
        '<svg class="bsel-check" viewBox="0 0 20 20" aria-hidden="true"><path d="m5 10.5 3.2 3.2L15 7" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>' +
        '</li>';
    }).join('');
  }

  function sync() {
    const o = sel.options[sel.selectedIndex];
    const empty = !o || o.value === '';
    valueEl.textContent = o ? split(o.text)[0] : '';
    btn.classList.toggle('is-empty', empty);
    btn.disabled = sel.disabled;
  }

  function setActive(i, scroll) {
    const items = list.children;
    if (!items.length) return;
    i = Math.max(0, Math.min(items.length - 1, i));
    if (items[active]) items[active].classList.remove('is-active');
    active = i;
    items[i].classList.add('is-active');
    btn.setAttribute('aria-activedescendant', items[i].id);
    list.setAttribute('aria-activedescendant', items[i].id);
    if (scroll) items[i].scrollIntoView({ block: 'nearest' });
  }

  function isOpen() { return wrap.classList.contains('is-open'); }

  function open() {
    if (isOpen() || sel.disabled) return;
    render();
    // Always opens downwards: upwards would slide under the site's sticky
    // header. With little room below, the field is scrolled up first, and
    // the list never runs past the foot of the window.
    let r = btn.getBoundingClientRect();
    if (window.innerHeight - r.bottom < 220) {
      btn.scrollIntoView({ block: 'center' });
      r = btn.getBoundingClientRect();
    }
    list.style.maxHeight = Math.max(160, Math.min(320, window.innerHeight - r.bottom - 16)) + 'px';
    wrap.classList.add('is-open');
    btn.setAttribute('aria-expanded', 'true');
    setActive(sel.selectedIndex > 0 ? sel.selectedIndex : (sel.options[0] && sel.options[0].value === '' ? 1 : 0), true);
    document.addEventListener('pointerdown', outside, true);
  }

  function close(focusBtn) {
    if (!isOpen()) return;
    wrap.classList.remove('is-open');
    btn.setAttribute('aria-expanded', 'false');
    btn.removeAttribute('aria-activedescendant');
    document.removeEventListener('pointerdown', outside, true);
    if (focusBtn) btn.focus();
  }

  function outside(e) { if (!wrap.contains(e.target)) close(false); }

  function pick(i) {
    const o = sel.options[i];
    if (!o || o.disabled) return;
    if (sel.selectedIndex !== i) {
      sel.selectedIndex = i;
      sel.dispatchEvent(new Event('input', { bubbles: true }));
      sel.dispatchEvent(new Event('change', { bubbles: true }));
    }
    sync();
    close(true);
  }

  let typed = '', typedAt = 0;
  function typeAhead(ch) {
    const now = Date.now();
    typed = (now - typedAt > 700 ? '' : typed) + ch.toLowerCase();
    typedAt = now;
    const all = opts();
    const start = typed.length === 1 ? active + 1 : active;
    for (let k = 0; k < all.length; k++) {
      const i = (start + k) % all.length;
      if (all[i].value !== '' && all[i].text.toLowerCase().startsWith(typed)) return i;
    }
    return -1;
  }

  btn.addEventListener('click', () => (isOpen() ? close(true) : open()));
  btn.addEventListener('keydown', (e) => {
    const k = e.key;
    if (!isOpen()) {
      if (k === 'ArrowDown' || k === 'ArrowUp' || k === 'Enter' || k === ' ') { e.preventDefault(); open(); }
      else if (k.length === 1 && /\S/.test(k)) { const i = typeAhead(k); if (i > -1) { e.preventDefault(); pick(i); btn.focus(); } }
      return;
    }
    const n = list.children.length;
    if (k === 'ArrowDown') { e.preventDefault(); setActive(active + 1, true); }
    else if (k === 'ArrowUp') { e.preventDefault(); setActive(active - 1, true); }
    else if (k === 'Home') { e.preventDefault(); setActive(0, true); }
    else if (k === 'End') { e.preventDefault(); setActive(n - 1, true); }
    else if (k === 'Enter' || k === ' ') { e.preventDefault(); pick(active); }
    else if (k === 'Escape') { e.preventDefault(); close(true); }
    else if (k === 'Tab') { close(false); }
    else if (k.length === 1 && /\S/.test(k)) { const i = typeAhead(k); if (i > -1) setActive(i, true); }
  });

  list.addEventListener('mousedown', (e) => e.preventDefault()); // keep focus on the button
  list.addEventListener('click', (e) => {
    const li = e.target.closest('li[data-i]');
    if (li) pick(Number(li.dataset.i));
  });
  list.addEventListener('mousemove', (e) => {
    const li = e.target.closest('li[data-i]');
    if (li && Number(li.dataset.i) !== active) setActive(Number(li.dataset.i), false);
  });

  // Anything that focuses the hidden select (validation, code) lands on the button.
  sel.addEventListener('focus', () => btn.focus());
  sel.addEventListener('change', sync);
  if (sel.form) sel.form.addEventListener('reset', () => setTimeout(sync, 0));

  sync();
  return { sync, open, close };
}

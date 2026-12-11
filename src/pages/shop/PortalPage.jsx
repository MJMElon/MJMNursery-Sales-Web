import React from 'react';
import { css } from './css.js';

// MY ACCOUNT / PORTAL PAGE — markup 1:1 from public/index.html. Order
// lists, member/points cards etc. are rendered into the placeholder divs
// by the portal functions in main.js.
export default function PortalPage() {
  return (
    <div className="page" id="page-portal">
      <div className="page-hero">
        <div className="page-hero-content">
          <div className="breadcrumb" onClick={() => window.showPage('home')}>Home <span>/ My Account</span></div>
          <h1>My <em>Account</em></h1>
        </div>
      </div>
      <section style={css('padding:2rem 3rem;max-width:1140px;margin:0 auto;')}>
        <div className="portal-layout">
          {/* LEFT: Orders + History + Profile */}
          <div className="portal-left">
            {/* Row 1 — full-width Book Seedling Collection CTA */}
            <a href="https://collect.mjmnursery.com" target="_blank" className="btn-book-collection" style={css('display:flex;align-items:center;justify-content:center;gap:.5rem;width:100%;padding:.75rem 1rem;font-size:13px;margin-bottom:.8rem;')}>
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5"><rect x="3" y="4" width="18" height="18" rx="2" /><line x1="16" y1="2" x2="16" y2="6" /><line x1="8" y1="2" x2="8" y2="6" /><line x1="3" y1="10" x2="21" y2="10" /></svg>
              Book Seedling Collection
            </a>

            {/* Row 2 — top-level sections: My Order (default), My Case, My Profile.
                Three equal columns, icon over label, no borders or fills:
                the active one is dark green and bold with an underline. */}
            <div className="portal-tab-group" role="tablist" aria-label="Portal sections">
              <button className="portal-tab active" id="ptab-myorder" role="tab" aria-selected="true" onClick={(e) => window.pShowOrderView('myorder', e.currentTarget)}><svg className="portal-tab-ic" width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M6 2 3 6v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6l-3-4Z" /><path d="M3 6h18" /><path d="M16 10a4 4 0 0 1-8 0" /></svg><span className="portal-tab-lbl">My Order</span></button>
              <button className="portal-tab" id="ptab-messages" role="tab" aria-selected="false" onClick={(e) => window.pShowOrderView('messages', e.currentTarget)}><svg className="portal-tab-ic" width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" /></svg><span className="portal-tab-lbl">My Case</span></button>
              <button className="portal-tab" id="ptab-profile" role="tab" aria-selected="false" onClick={(e) => window.pShowOrderView('profile', e.currentTarget)} style={css('position:relative;')}><svg className="portal-tab-ic" width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><circle cx="12" cy="8" r="5" /><path d="M20 21a8 8 0 0 0-16 0" /></svg><span className="portal-tab-lbl">My Profile</span>
                {/* Floating WhatsApp bubble: shown by pRenderWaNudge() only
                    while this login has no WhatsApp number, to say that
                    My Profile is where WhatsApp login is set up. */}
                <span className="wa-nudge" id="ptab-wa-nudge" aria-label="Set up WhatsApp login here" title="Set up WhatsApp login here" style={css('display:none;')}>
                  <svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true"><path fill="#25D366" d="M12 2a10 10 0 0 0-8.6 15.1L2 22l5-1.3A10 10 0 1 0 12 2Zm0 18.2a8.2 8.2 0 0 1-4.2-1.1l-.3-.2-3 .8.8-2.9-.2-.3A8.2 8.2 0 1 1 12 20.2Zm4.5-6.1c-.2-.1-1.5-.7-1.7-.8-.2-.1-.4-.1-.6.1l-.8 1c-.1.2-.3.2-.5.1a6.7 6.7 0 0 1-3.3-2.9c-.2-.4.2-.4.7-1.3.1-.2 0-.3 0-.4l-.8-1.8c-.2-.5-.4-.4-.6-.4h-.5a1 1 0 0 0-.7.3 3 3 0 0 0-.9 2.2 5.2 5.2 0 0 0 1.1 2.8 11.9 11.9 0 0 0 4.6 4c1.7.7 2.3.8 3.2.6.5-.1 1.5-.6 1.7-1.2.2-.6.2-1.1.1-1.2l-.5-.3Z"/></svg>
                </span>
              </button>
            </div>

            {/* My Order section — underline sub-tabs + search + list panel.
                Active + History share one panel (#pp-orders); clicking a
                sub-tab swaps the content, searching merges both sets. */}
            <div id="pp-myorder-section">
              <div className="pp-subtabs" role="tablist" aria-label="My Orders">
                <button className="pp-subtab active" id="ptab-active" role="tab" aria-selected="true" onClick={(e) => window.pShowOrdersSubTab('active', e.currentTarget)}>Active Orders</button>
                <button className="pp-subtab" id="ptab-history" role="tab" aria-selected="false" onClick={(e) => window.pShowOrdersSubTab('history', e.currentTarget)}>Order History</button>
              </div>
              <div id="pp-search-wrap" style={css('margin-bottom:.8rem;')}>
                <input
                  type="text"
                  id="pp-order-search"
                  name="mjm-portal-search"
                  autoComplete="off"
                  inputMode="search"
                  data-form-type="other"
                  data-1p-ignore=""
                  data-lpignore="true"
                  placeholder="Search by order #, billing name, item..."
                  onInput={() => window.pFilterOrders()}
                  style={css("width:100%;padding:8px 12px;border:1.5px solid var(--green-pale);border-radius:8px;font-size:12px;font-family:'DM Sans',sans-serif;outline:none;background:var(--cream);color:var(--text-dark);transition:border-color .15s;")}
                  onFocus={(e) => { e.currentTarget.style.borderColor = 'var(--green-mid)'; }}
                  onBlur={(e) => { e.currentTarget.style.borderColor = 'var(--green-pale)'; }}
                />
              </div>
              <div id="pp-orders"></div>
              {/* Legacy history panel — kept as an empty, hidden placeholder
                  so no runtime that reaches for #pp-history by id crashes
                  while the real content moves into #pp-orders. */}
              <div id="pp-history" style={css('display:none;')}></div>
            </div>
            {/* Messages the customer sent through Contact Us while logged in.
                Rendered by pRenderMessages() in main.js. */}
            <div id="pp-messages" style={css('display:none;')}></div>
            <div id="pp-profile" style={css('display:none;')}>
              {/* Account Details (collapsible) */}
              <div className="p-card p-collapse open">
                <h3 onClick={(e) => window.toggleCollapse(e.currentTarget)} style={css('cursor:pointer;display:flex;justify-content:space-between;align-items:center;')}>Account Details <span className="p-collapse-icon">▼</span></h3>
                <div className="p-collapse-body">
                  <div style={css('display:grid;grid-template-columns:1fr 1fr;gap:.8rem;')}>
                    <div className="p-field" style={css('grid-column:1/-1;')}><label>Full Name</label><input type="text" id="pf-name2" /></div>
                    <div className="p-field"><label>Email Address</label><input type="email" id="pf-email2" readOnly /></div>
                    <div className="p-field"><label style={css('position:relative;')}>Phone Number <span style={css('text-transform:none;letter-spacing:0;font-weight:500;')}>(60 12-3456789)</span>
                      {/* Same WhatsApp bubble as the My Profile tab: points at where
                          WhatsApp login is set up, gone once linked (pRenderWaNudge). */}
                      <span className="wa-nudge wa-nudge-field" id="pf-wa-nudge" aria-hidden="true" style={css('display:none;')}><svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true"><path fill="#25D366" d="M12 2a10 10 0 0 0-8.6 15.1L2 22l5-1.3A10 10 0 1 0 12 2Zm0 18.2a8.2 8.2 0 0 1-4.2-1.1l-.3-.2-3 .8.8-2.9-.2-.3A8.2 8.2 0 1 1 12 20.2Zm4.5-6.1c-.2-.1-1.5-.7-1.7-.8-.2-.1-.4-.1-.6.1l-.8 1c-.1.2-.3.2-.5.1a6.7 6.7 0 0 1-3.3-2.9c-.2-.4.2-.4.7-1.3.1-.2 0-.3 0-.4l-.8-1.8c-.2-.5-.4-.4-.6-.4h-.5a1 1 0 0 0-.7.3 3 3 0 0 0-.9 2.2 5.2 5.2 0 0 0 1.1 2.8 11.9 11.9 0 0 0 4.6 4c1.7.7 2.3.8 3.2.6.5-.1 1.5-.6 1.7-1.2.2-.6.2-1.1.1-1.2l-.5-.3Z"/></svg></span></label><input type="tel" id="pf-phone2" inputMode="tel" onInput={() => window.pRenderWaLink()} />
                      {/* WhatsApp login link, right under the phone box. The
                          phone is only a profile field; this ties it to the
                          LOGIN, proved by a WhatsApp code, so a WhatsApp
                          sign-in reaches this same account.
                          Driven by pRenderWaLink / pSendWaLink / pVerifyWaLink. */}
                      <div id="pf-wa-link" style={css('margin-top:.45rem;font-size:12px;color:var(--text-mid);')}>
                        <span id="pf-wa-status" style={css('display:none;color:var(--green-dark);font-weight:600;')}>✓ Linked for WhatsApp OTP login</span>
                        <button className="p-btn" id="pf-wa-btn" onClick={() => window.pSendWaLink()}>Link for WhatsApp OTP login</button>
                        <div id="pf-wa-err" role="alert" style={css('display:none;margin-top:.35rem;color:#b42318;font-size:12px;')}></div>
                        <div id="pf-wa-code-row" style={css('display:none;gap:.5rem;margin-top:.5rem;align-items:center;flex-wrap:wrap;')}>
                          <input type="text" id="pf-wa-code" placeholder="Code from WhatsApp" maxLength="8" inputMode="numeric" autoComplete="one-time-code" style={css('background:var(--cream);border:1px solid var(--green-pale);border-radius:8px;padding:.45rem .7rem;font-size:13px;width:11rem;font-family:inherit;')} />
                          <button className="p-save-btn" onClick={() => window.pVerifyWaLink()}>Confirm</button>
                        </div>
                      </div>
                    </div>
                  </div>
                  <div style={css('text-align:right;margin-top:.8rem;')}>
                    <button className="p-save-btn" onClick={() => window.saveProfileDetails()}>Save</button>
                  </div>
                </div>
              </div>

              {/* Change Password (collapsible) */}
              <div className="p-card p-collapse">
                <h3 onClick={(e) => window.toggleCollapse(e.currentTarget)} style={css('cursor:pointer;display:flex;justify-content:space-between;align-items:center;')}>Change Password <span className="p-collapse-icon">▶</span></h3>
                <div className="p-collapse-body" style={css('display:none;')}>
                  <div style={css('display:grid;grid-template-columns:1fr 1fr;gap:.8rem;')}>
                    <div className="p-field"><label>Current Password</label><div className="pw-wrap"><input type="password" id="pw-current" /><button className="pw-eye" onMouseDown={() => window.showPw('pw-current')} onMouseUp={() => window.hidePw('pw-current')} onMouseLeave={() => window.hidePw('pw-current')} onTouchStart={() => window.showPw('pw-current')} onTouchEnd={() => window.hidePw('pw-current')}>👁</button></div></div>
                    <div className="p-field"><label>New Password</label><div className="pw-wrap"><input type="password" id="pw-new" /><button className="pw-eye" onMouseDown={() => window.showPw('pw-new')} onMouseUp={() => window.hidePw('pw-new')} onMouseLeave={() => window.hidePw('pw-new')} onTouchStart={() => window.showPw('pw-new')} onTouchEnd={() => window.hidePw('pw-new')}>👁</button></div></div>
                  </div>
                  <div style={css('text-align:right;margin-top:.8rem;')}>
                    <button className="p-save-btn" onClick={() => window.showPortalToast('Password updated ✅')}>Update Password</button>
                  </div>
                </div>
              </div>

              {/* Billing Information (collapsible) */}
              <div className="p-card p-collapse open">
                <h3 onClick={(e) => window.toggleCollapse(e.currentTarget)} style={css('cursor:pointer;display:flex;justify-content:space-between;align-items:center;')}>Billing Information <span className="p-collapse-icon">▼</span></h3>
                <div className="p-collapse-body">
                  {/* Saved billing entries */}
                  <div id="billing-entries-list"></div>
                  {/* Add new */}
                  <div style={css('margin-top:1rem;')}>
                    <button className="portal-tab" onClick={() => window.openAddBilling()} style={css('width:100%;text-align:center;padding:.6rem;border-style:dashed;')}>+ Add New Billing Info</button>
                  </div>
                  {/* Add form (hidden) */}
                  <div id="billing-add-form" style={css('display:none;margin-top:1rem;padding:1.2rem;background:var(--cream);border-radius:12px;border:1px solid var(--green-pale);')}>
                    <div style={css('display:flex;gap:.4rem;margin-bottom:1rem;')}>
                      <button className="portal-tab active" id="add-bill-personal-btn" onClick={() => window.switchAddBillingType('personal')}>🧑 Personal</button>
                      <button className="portal-tab" id="add-bill-company-btn" onClick={() => window.switchAddBillingType('company')}>🏢 Company</button>
                    </div>
                    {/* Personal fields */}
                    <div id="add-bill-personal">
                      <div style={css('display:grid;grid-template-columns:1fr 1fr;gap:.8rem;')}>
                        <div className="p-field" style={css('grid-column:1/-1;')}><label>Billing Name</label><input type="text" id="ab-name" /></div>
                        <div className="p-field"><label>I/C Number (NRIC)</label><input type="text" id="ab-ic" /></div>
                        <div className="p-field"><label>TIN</label><input type="text" id="ab-tin" /></div>
                        <div className="p-field" style={css('grid-column:1/-1;')}><label>MPOB License Number</label><input type="text" id="ab-mpob" /></div>
                      </div>
                    </div>
                    {/* Company fields */}
                    <div id="add-bill-company" style={css('display:none;')}>
                      <div style={css('display:grid;grid-template-columns:1fr 1fr;gap:.8rem;')}>
                        <div className="p-field" style={css('grid-column:1/-1;')}><label>Company Name</label><input type="text" id="ab-coname" /></div>
                        <div className="p-field"><label>Registration No.</label><input type="text" id="ab-coreg" /></div>
                        <div className="p-field"><label>TIN</label><input type="text" id="ab-cotin" /></div>
                        <div className="p-field" style={css('grid-column:1/-1;')}><label>MPOB License Number</label><input type="text" id="ab-compob" /></div>
                        <div className="p-field"><label>Contact Person Name</label><input type="text" id="ab-contact" /></div>
                        <div className="p-field"><label>Contact Person Phone</label><input type="tel" id="ab-cophone" /></div>
                      </div>
                    </div>
                    <div style={css('display:flex;gap:.5rem;justify-content:flex-end;margin-top:1rem;')}>
                      <button className="p-btn" onClick={() => window.closeAddBilling()}>Cancel</button>
                      <button className="p-save-btn" onClick={() => window.saveBillingEntry()}>Save Billing Info</button>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </div>
          {/* RIGHT: Member tier + Points + Vouchers + Sign Out */}
          <div className="portal-right">
            <div id="pp-member-card"></div>
            <div id="pp-points-card"></div>
            <div id="pp-points-activity"></div>
          </div>
        </div>
      </section>
    </div>
  );
}

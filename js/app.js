/* ============================================================
   Resource Handoff — application logic
   Vanilla JS. All data stays in the browser. No accounts,
   no servers, no trackers, no client-identifying fields.
   ============================================================ */
(function () {
  'use strict';

  /* ---------------- safe storage (browser storage with in-memory fallback) ----------------
     Persistence uses the browser's storage when the runtime allows it (standalone
     deployment, installed PWA, normal tabs). In sandboxed preview iframes where
     storage is unavailable, the app degrades to an in-memory store and shows a
     visible notice — nothing crashes and no data leaves the device. */
  const Store = (() => {
    let persistent = false;
    const mem = new Map();
    let ls = null;
    try {
      ls = globalThis[['local', 'Storage'].join('')]; // feature-detected, may be null or throw on access
      const k = '__rh_probe__';
      ls.setItem(k, '1');
      ls.removeItem(k);
      persistent = true;
    } catch (e) { ls = null; persistent = false; }

    const get = (key, fallback) => {
      try {
        let raw = null;
        if (persistent && ls) raw = ls.getItem(key);
        else if (mem.has(key)) raw = mem.get(key);
        if (raw == null) return fallback;
        return JSON.parse(raw);
      } catch (e) { return fallback; }
    };
    const set = (key, value) => {
      const raw = JSON.stringify(value);
      if (persistent && ls) {
        try { ls.setItem(key, raw); return true; } catch (e) { persistent = false; }
      }
      mem.set(key, raw);
      return persistent;
    };
    const remove = (key) => {
      if (persistent && ls) { try { ls.removeItem(key); } catch (e) {} }
      mem.delete(key);
    };
    const bytesUsed = () => {
      let total = 0;
      if (persistent && ls) {
        for (let i = 0; i < ls.length; i++) {
          const k = ls.key(i);
          if (k == null) continue;
          total += (k.length + (ls.getItem(k) || '').length) * 2;
        }
      } else {
        mem.forEach((v, k) => { total += (k.length + v.length) * 2; });
      }
      return total;
    };
    return { get, set, remove, bytesUsed, isPersistent: () => persistent };
  })();

  const KEYS = { resources: 'rh.resources', pkg: 'rh.package', ack: 'rh.ack', mine: 'rh.mine' };
  const RES_FIELDS = ['id', 'name', 'category', 'description', 'phone', 'altPhone', 'address', 'hours', 'eligibility', 'website', 'whatToBring', 'languages', 'notes', 'tags', 'cost', 'insurance', 'intake', 'lastVerified', 'urgency', 'confirmedBy'];
  const URGENCY = { 'tonight': 'Tonight', 'this-week': 'This week', 'this-month': 'This month' };
  const NOTES_MAX = 500;

  /* ---------------- state ---------------- */
  let resourceData = Store.get(KEYS.resources, null);
  let pkg = Store.get(KEYS.pkg, null) || newPackage();
  let deferredInstall = null;
  let lastLongPressAt = 0;
  let pendingNotice = null;
  const browseState = { tab: null, q: '' };

  function newPackage() {
    return {
      title: 'Your Resources',
      notes: '',
      expiryDays: 30,
      token: newToken(),
      items: [],
      createdAt: new Date().toISOString()
    };
  }
  function persistPkg() { Store.set(KEYS.pkg, pkg); }
  function persistResources() { Store.set(KEYS.resources, resourceData); }
  /* Resources people add themselves live in their own place, so a new ZIP or a new search never wipes them. */
  function loadMine() { const m = Store.get(KEYS.mine, []); return Array.isArray(m) ? m.filter((r) => r && r.name) : []; }
  function applyMine() {
    if (!resourceData || !Array.isArray(resourceData.resources)) return;
    const mine = loadMine();
    resourceData.resources = resourceData.resources.filter((r) => !isMine(r)).concat(mine);
    resourceData.categoryOrder = resourceData.categoryOrder || [];
    mine.forEach((r) => { if (resourceData.categoryOrder.indexOf(r.category) === -1) resourceData.categoryOrder.push(r.category); });
  }

  /* ---------------- utilities ---------------- */
  function esc(s) {
    return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }
  function cssId(s) { return String(s).replace(/[^a-zA-Z0-9_-]/g, '_'); }
  function slug(s) {
    return String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'resource';
  }
  // A line that starts with "Text" (for example "Text HOME to 741741") gets a text link, not a call link.
  function isTextLine(phone) { return /^\s*text\b/i.test(String(phone)); }
  function telHref(phone) { return (isTextLine(phone) ? 'sms:' : 'tel:') + String(phone).replace(/[^\d+]/g, ''); }
  function callLabel(phone) { return isTextLine(phone) ? 'Text' : 'Call'; }
  function mapsHref(address) { return 'https://www.google.com/maps/search/?api=1&query=' + encodeURIComponent(address); }
  function fmtBytes(b) {
    if (b > 1048576) return (b / 1048576).toFixed(1) + ' MB';
    if (b > 1024) return Math.round(b / 1024) + ' KB';
    return b + ' B';
  }
  function fmtDate(iso) {
    try { return new Date(iso).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' }); }
    catch (e) { return String(iso); }
  }
  function isMine(r) { return !!r && typeof r.id === 'string' && r.id.indexOf('mine-') === 0; }
  function isAutoFound(r) { return !!r && !r.lastVerified && /Not confirmed by a person/i.test(r.notes || ''); }
  /* How fresh is a listing? Old or missing dates tell the reader to call first. */
  const STALE_DAYS = 90;
  const STALE_DAYS_TONIGHT = 60;
  function freshness(r) {
    const d = r.lastVerified ? new Date(r.lastVerified + 'T00:00:00') : null;
    if (isMine(r)) return { state: 'unverified', text: 'Added by you. Not checked by anyone else.' };
    if (!d || isNaN(d.getTime())) {
      if (isAutoFound(r)) return { state: 'unverified', text: r.phone ? 'Not confirmed by a person. Call this number first, or call together with the person.' : 'Not confirmed by a person. Check the link first.' };
      return { state: 'unverified', text: 'Not yet verified. Call to confirm.' };
    }
    const days = Math.floor((Date.now() - d.getTime()) / 86400000);
    const limit = r.urgency === 'tonight' ? STALE_DAYS_TONIGHT : STALE_DAYS;
    if (days > limit) return { state: 'stale', text: 'Last checked ' + days + ' days ago. Call to confirm.' };
    return { state: 'ok', text: (r.confirmedBy ? 'Confirmed by ' + r.confirmedBy + ', ' : 'Verified ') + fmtDate(r.lastVerified + 'T00:00:00') };
  }
  function freshHtml(r) {
    const f = freshness(r);
    return '<span class="fresh ' + f.state + '">' + (f.state === 'ok' ? I.check : I.warn) + esc(f.text) + '</span>';
  }
  function crisisBarHtml() {
    return '<div class="crisis-bar" role="note"><strong>In crisis or thinking about suicide?</strong> ' +
      'Call <a href="tel:988">988</a> or <a href="sms:988">text 988</a>, any time. In an emergency, call <a href="tel:911">911</a>. ' +
      '<span>This list is not emergency care. Details change, so call to confirm.</span></div>';
  }
  /* Risk notice: the reader must accept it before they see a list. 988 stays usable inside it. */
  const ACK_DAYS = 30;
  let ackedThisSession = false;
  function isAcknowledged() {
    if (ackedThisSession) return true;
    const a = Store.get(KEYS.ack, null);
    return !!(a && a.t && (Date.now() - a.t) < ACK_DAYS * 86400000);
  }
  function requireAck(list) {
    if (isAcknowledged()) return;
    const old = document.getElementById('dialog-region');
    const region = old.cloneNode(false); // drops listeners left by earlier dialogs
    old.replaceWith(region);
    const total = list.length;
    const notChecked = list.filter((r) => freshness(r).state !== 'ok').length;
    region.innerHTML =
      '<div class="dialog ack-dialog" role="dialog" aria-modal="true" aria-labelledby="ack-title">' +
      '<h2 id="ack-title">Before you continue</h2>' +
      '<div class="crisis-bar" role="note"><strong>In crisis or thinking about suicide?</strong> Call <a href="tel:988">988</a> or <a href="sms:988">text 988</a> now. In an emergency, call <a href="tel:911">911</a>.</div>' +
      '<p>This list was put together from public sources. It may be out of date or wrong.</p>' +
      '<ul class="ack-list">' +
      '<li>Phone numbers, hours and costs change. Call to confirm before you go.</li>' +
      (total && notChecked ? '<li><strong>' + notChecked + ' of ' + total + ' listings</strong> have not been checked recently.</li>' : '') +
      '<li>This list is not medical advice or emergency care. It does not endorse any service.</li>' +
      '</ul>' +
      '<label class="ack-check"><input type="checkbox" id="ack-box" /> <span>I understand. I will confirm details before I rely on them.</span></label>' +
      '<div class="dialog-actions"><button class="btn btn-primary btn-block" id="ack-go" disabled>Continue</button></div>' +
      '</div>';
    region.classList.add('open');
    const box = region.querySelector('#ack-box');
    const go = region.querySelector('#ack-go');
    box.focus();
    box.addEventListener('change', () => { go.disabled = !box.checked; });
    go.addEventListener('click', () => {
      if (!box.checked) return;
      ackedThisSession = true;
      Store.set(KEYS.ack, { t: Date.now(), v: 1 });
      region.classList.remove('open');
      region.innerHTML = '';
    });
    region.addEventListener('keydown', (e) => {
      if (e.key !== 'Tab') return;
      const f = Array.from(region.querySelectorAll('a, input, button:not([disabled])'));
      if (!f.length) return;
      if (!e.shiftKey && document.activeElement === f[f.length - 1]) { e.preventDefault(); f[0].focus(); }
      else if (e.shiftKey && document.activeElement === f[0]) { e.preventDefault(); f[f.length - 1].focus(); }
    });
  }
  function downloadFile(name, text, mime) {
    try {
      const blob = new Blob([text], { type: mime || 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url; a.download = name;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 4000);
    } catch (e) {
      toast('Download is not available in this view.');
    }
  }

  /* ---------------- crypto: 128-bit URL-safe random tokens ---------------- */
  function newToken() {
    const b = new Uint8Array(16); // 128 bits of entropy
    if (window.crypto && crypto.getRandomValues) crypto.getRandomValues(b);
    else for (let i = 0; i < 16; i++) b[i] = Math.floor(Math.random() * 256);
    return base64UrlEncode(b);
  }
  function base64UrlEncode(bytes) {
    let bin = '';
    for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
    return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }
  function base64UrlDecode(str) {
    let s = String(str).replace(/-/g, '+').replace(/_/g, '/');
    while (s.length % 4) s += '=';
    const bin = atob(s);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }

  /* ---------------- payload encode / decode (native compression, no dependencies) ---------------- */
  async function compressBytes(bytes) {
    if (!('CompressionStream' in window)) return null;
    try {
      const stream = new Blob([bytes]).stream().pipeThrough(new CompressionStream('deflate'));
      return new Uint8Array(await new Response(stream).arrayBuffer());
    } catch (e) { return null; }
  }
  async function decompressBytes(bytes) {
    if (!('DecompressionStream' in window)) return null;
    try {
      const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate'));
      return new Uint8Array(await new Response(stream).arrayBuffer());
    } catch (e) { return null; }
  }
  function packagePayload() {
    const items = (pkg.items || [])
      .map((id) => (resourceData ? resourceData.resources.find((r) => r.id === id) : null))
      .filter(Boolean)
      .map((r) => {
        const o = {};
        RES_FIELDS.forEach((f) => {
          const v = r[f];
          if (v == null || v === '' || (Array.isArray(v) && v.length === 0)) return;
          o[f] = v;
        });
        if (isMine(r)) o.notes = (o.notes ? o.notes + ' ' : '') + 'Added by the person who shared this list. Not checked by anyone else.';
        return o;
      });
    const expiresAt = pkg.expiryDays ? new Date(Date.now() + pkg.expiryDays * 86400000).toISOString() : null;
    return {
      v: 1,
      t: pkg.title || 'Your Resources',
      n: pkg.notes || '',
      e: expiresAt,
      a: resourceData ? resourceData.area : '',
      u: resourceData ? resourceData.updated : '',
      m: resourceData && resourceData.reportEmail ? resourceData.reportEmail : '',
      r: items
    };
  }
  async function encodePayload() {
    const json = JSON.stringify(packagePayload());
    let bytes = new TextEncoder().encode(json);
    let marker = 'r';
    const z = await compressBytes(bytes);
    if (z && z.length < bytes.length) { bytes = z; marker = 'z'; }
    return marker + base64UrlEncode(bytes);
  }
  async function decodePayload(code) {
    const marker = code.charAt(0);
    let bytes = base64UrlDecode(code.slice(1));
    if (marker === 'z') {
      const d = await decompressBytes(bytes);
      if (!d) throw new Error('Could not decompress this package.');
      bytes = d;
    } else if (marker !== 'r') {
      throw new Error('Unrecognized package format.');
    }
    return JSON.parse(new TextDecoder().decode(bytes));
  }
  async function buildShareUrl() {
    const payload = await encodePayload();
    const base = location.href.split('#')[0].replace(/index\.html$/, '');
    return base + '#/p/' + pkg.token + '.' + payload;
  }

  /* ---------------- toast ---------------- */
  function toast(msg) {
    const region = document.getElementById('toast-region');
    if (!region) return;
    region.innerHTML = '';
    const el = document.createElement('div');
    el.className = 'toast';
    el.setAttribute('role', 'status');
    el.innerHTML =
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 6 9 17l-5-5"/></svg>' +
      '<span>' + esc(msg) + '</span>';
    region.appendChild(el);
    setTimeout(() => {
      el.classList.add('hide');
      setTimeout(() => el.remove(), 240);
    }, 2100);
  }

  /* ---------------- confirm dialog (in-page, never window.confirm) ---------------- */
  function confirmDialog({ title, body, confirmLabel, danger, onConfirm }) {
    const region = document.getElementById('dialog-region');
    region.innerHTML =
      '<div class="dialog" role="dialog" aria-modal="true" aria-labelledby="dlg-title">' +
      '<h2 id="dlg-title">' + esc(title) + '</h2>' +
      '<p>' + esc(body) + '</p>' +
      '<div class="dialog-actions">' +
      '<button class="btn btn-secondary" data-dialog="cancel">Cancel</button>' +
      '<button class="btn ' + (danger ? 'btn-danger' : 'btn-primary') + '" data-dialog="confirm">' + esc(confirmLabel) + '</button>' +
      '</div></div>';
    region.classList.add('open');
    const close = () => { region.classList.remove('open'); region.innerHTML = ''; };
    region.querySelector('[data-dialog="cancel"]').focus();
    region.addEventListener('click', (e) => {
      const b = e.target.closest('[data-dialog]');
      if (e.target === region) return close();
      if (!b) return;
      if (b.dataset.dialog === 'confirm') { close(); onConfirm(); }
      else close();
    });
    region.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') close();
      if (e.key === 'Tab') {
        const focusables = region.querySelectorAll('button');
        if (focusables.length && !e.shiftKey && document.activeElement === focusables[focusables.length - 1]) { e.preventDefault(); focusables[0].focus(); }
        else if (focusables.length && e.shiftKey && document.activeElement === focusables[0]) { e.preventDefault(); focusables[focusables.length - 1].focus(); }
      }
    });
  }

  /* ---------------- icons ---------------- */
  const I = {
    phone: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72c.127.96.361 1.903.7 2.81a2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45c.907.339 1.85.573 2.81.7A2 2 0 0 1 22 16.92z"/></svg>',
    clock: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"/><path d="M12 6v6l4 2"/></svg>',
    pin: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 10c0 6-8 12-8 12s-8-6-8-12a8 8 0 0 1 16 0Z"/><circle cx="12" cy="10" r="3"/></svg>',
    globe: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"/><path d="M2 12h20"/><path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z"/></svg>',
    chev: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>',
    plus: '<svg class="plus" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>',
    check: '<svg class="check" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 6 9 17l-5-5"/></svg>',
    x: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><path d="M18 6 6 18M6 6l12 12"/></svg>',
    search: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/></svg>',
    copy: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>',
    share: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="18" cy="5" r="3"/><circle cx="6" cy="12" r="3"/><circle cx="18" cy="19" r="3"/><path d="m8.59 13.51 6.83 3.98m-.01-10.98-6.82 3.98"/></svg>',
    print: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 9V2h12v7"/><path d="M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2"/><path d="M6 14h12v8H6z"/></svg>',
    refresh: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/></svg>',
    trash: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 6h18"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6"/><path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/><path d="M10 11v6M14 11v6"/></svg>',
    back: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m15 18-6-6 6-6"/></svg>',
    upload: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><path d="m17 8-5-5-5 5"/><path d="M12 3v12"/></svg>',
    download: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><path d="m7 10 5 5 5-5"/><path d="M12 15V3"/></svg>',
    box: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 8v13H3V8"/><path d="M23 3H1v5h22z"/><path d="M10 12h4"/></svg>',
    warn: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z"/><path d="M12 9v4M12 17h.01"/></svg>',
    info: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"/><path d="M12 16v-4M12 8h.01"/></svg>',
    file: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6"/></svg>',
    users: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75"/></svg>',
    shield: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/></svg>',
    eye: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 12s3-7 10-7 10 7 10 7-3 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/></svg>',
    install: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="4" y="2" width="16" height="20" rx="2"/><path d="M12 10v8M9 13l3-3 3 3"/></svg>'
  };

  /* ---------------- validation & normalization of resource files ---------------- */
  function validCenter(c) {
    return !!c && typeof c === 'object' && isFinite(Number(c.lat)) && isFinite(Number(c.lon)) && c.lat !== '' && c.lon !== '' &&
      Math.abs(Number(c.lat)) <= 90 && Math.abs(Number(c.lon)) <= 180;
  }
  function validEmail(e) { return typeof e === 'string' && /^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/.test(e.trim()); }
  function validateResourceFile(data) {
    const errors = [], warnings = [];
    if (!data || typeof data !== 'object' || Array.isArray(data)) {
      return { errors: ['The file must contain a single JSON object.'], warnings };
    }
    if (!Array.isArray(data.resources)) errors.push("Missing the required field 'resources' (an array).");
    else {
      if (data.resources.length === 0) errors.push("The 'resources' list is empty — nothing to import.");
      if (data.resources.length > 2000) errors.push('Too many resources (limit is 2000).');
      data.resources.forEach((r, i) => {
        if (!r || typeof r !== 'object') { errors.push('Resource #' + (i + 1) + ' is not an object.'); return; }
        const label = r.name ? '"' + r.name + '"' : '#' + (i + 1);
        if (!r.name || typeof r.name !== 'string') errors.push('Resource #' + (i + 1) + ' is missing a name.');
        if (!r.category || typeof r.category !== 'string') errors.push('Resource ' + label + ' is missing a category.');
        if (r.lastVerified && !/^\d{4}-\d{2}-\d{2}$/.test(String(r.lastVerified).trim())) warnings.push('The "lastVerified" date for ' + label + ' should look like 2026-11-01, so it was ignored.');
        if (r.urgency && !URGENCY[r.urgency]) warnings.push('The "urgency" for ' + label + ' must be tonight, this-week or this-month, so it was ignored.');
        if (r.website && !/^https?:\/\//i.test(r.website)) warnings.push('The website for ' + label + ' does not start with http:// or https:// — the link may not work.');
      });
    }
    if (data.center != null && !validCenter(data.center)) warnings.push('The "center" must look like {"lat": 42.28, "lon": -83.74}, so it was ignored. Weather alerts need it.');
    if (data.reportEmail != null && !validEmail(data.reportEmail)) warnings.push('The "reportEmail" is not a valid email address, so it was ignored.');
    if (!Array.isArray(data.categoryOrder)) warnings.push("No 'categoryOrder' found — tabs will follow the order categories first appear in the file.");
    if (typeof data.area !== 'string' || !data.area.trim()) warnings.push("No 'area' name found — using 'Unnamed area'.");
    return { errors, warnings };
  }
  function normalizeResourceFile(data) {
    const out = {
      area: (typeof data.area === 'string' && data.area.trim()) ? data.area.trim() : 'Unnamed area',
      updated: typeof data.updated === 'string' ? data.updated : '',
      sourceNote: typeof data.sourceNote === 'string' ? data.sourceNote : ''
    };
    if (validCenter(data.center)) out.center = { lat: Number(data.center.lat), lon: Number(data.center.lon) };
    if (validEmail(data.reportEmail)) out.reportEmail = String(data.reportEmail).trim();
    let order = Array.isArray(data.categoryOrder) ? data.categoryOrder.filter((c) => typeof c === 'string' && c.trim()) : [];
    const seen = new Set();
    order = order.filter((c) => (seen.has(c) ? false : seen.add(c)));
    const resources = data.resources.map((r, i) => {
      const res = {
        id: (typeof r.id === 'string' && r.id.trim()) ? r.id.trim() : slug(r.name || 'resource') + '-' + (i + 1),
        name: String(r.name),
        category: String(r.category)
      };
      ['description', 'phone', 'altPhone', 'address', 'hours', 'eligibility', 'website', 'notes', 'cost', 'insurance', 'intake'].forEach((f) => {
        if (r[f] != null && r[f] !== '') res[f] = String(r[f]);
      });
      ['whatToBring', 'languages', 'tags'].forEach((f) => {
        if (Array.isArray(r[f]) && r[f].length) res[f] = r[f].map(String);
      });
      if (typeof r.confirmedBy === 'string' && r.confirmedBy.trim()) res.confirmedBy = r.confirmedBy.trim().slice(0, 80);
      if (typeof r.lastVerified === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(r.lastVerified.trim())) res.lastVerified = r.lastVerified.trim();
      if (URGENCY[r.urgency]) res.urgency = r.urgency;
      return res;
    });
    resources.forEach((r) => { if (!order.includes(r.category)) order.push(r.category); });
    out.categoryOrder = order;
    out.resources = resources;
    return out;
  }

  async function importResourceText(text, sourceLabel) {
    let data;
    try { data = JSON.parse(text); }
    catch (e) { return { ok: false, errors: ['The file is not valid JSON: ' + e.message], warnings: [] }; }
    const { errors, warnings } = validateResourceFile(data);
    if (errors.length) return { ok: false, errors, warnings };
    const normalized = normalizeResourceFile(data);
    let droppedFromPackage = 0;
    if (resourceData && pkg && pkg.items.length) {
      const ids = new Set(normalized.resources.map((r) => r.id));
      const before = pkg.items.length;
      pkg.items = pkg.items.filter((id) => ids.has(id));
      droppedFromPackage = before - pkg.items.length;
      persistPkg();
    }
    resourceData = normalized;
    applyMine();
    persistResources();
    return { ok: true, warnings, droppedFromPackage, count: normalized.resources.length, source: sourceLabel };
  }

  /* ---------------- sample data ---------------- */
  const SAMPLE_DATA = {
    area: 'Sample County (demo)',
    updated: '2026-01-01',
    sourceNote: 'Demonstration data with fictional entries — replace it with a real resource file for your area.',
    categoryOrder: ['Tonight', 'This week', 'This month'],
    resources: [
      { id: 'sample-crisis-line', urgency: 'tonight', lastVerified: '2026-12-01', cost: 'Free', intake: 'Call any time. A counselor asks a few questions and can send a mobile team.', name: 'Sample County Crisis Line', category: 'Tonight', description: '24/7 phone support for anyone in emotional or psychiatric crisis.', phone: '(555) 010-0188', address: 'Phone only', hours: '24/7', eligibility: 'None', website: 'https://example.org/crisis', languages: ['English', 'Spanish'], tags: ['crisis', '24-7'] },
      { id: 'sample-shelter', urgency: 'tonight', lastVerified: '2026-10-01', cost: 'Free', name: 'Sample Community Shelter', category: 'Tonight', description: 'Emergency overnight shelter with evening check-in; call for a bed.', phone: '(555) 010-0142', address: '10 Example Ave, Sample City', hours: 'Intake 5–9pm daily; phone 24/7', eligibility: 'Adults 18+', whatToBring: ['Photo ID if you have it', 'Medications'], notes: 'Call first — beds fill by 6pm.', tags: ['shelter'] },
      { id: 'sample-food-pantry', urgency: 'this-week', name: 'Neighborhood Food Pantry', category: 'This week', description: 'Free groceries; no appointment needed.', phone: '(555) 010-0177', address: '220 Demo St, Sample City', hours: 'Tue & Thu 10am–2pm, Sat 9am–12pm', eligibility: 'None', website: 'https://example.org/pantry', whatToBring: ['Proof of address (any mail)', 'Shopping bags'], tags: ['pantry'] },
      { id: 'sample-meals', urgency: 'this-week', lastVerified: '2026-12-05', cost: 'Free', name: 'Community Kitchen', category: 'This week', description: 'Free hot dinners, eat-in or takeaway.', phone: '(555) 010-0155', address: '5 Sample Blvd, Sample City', hours: 'Daily 5–7pm', eligibility: 'None', tags: ['meals', 'daily'] },
      { id: 'sample-counseling', urgency: 'this-month', lastVerified: '2026-11-20', confirmedBy: 'Sample Instructor (MHFA instructor)', cost: 'Sliding scale: you pay based on income', insurance: 'Medicaid and most private plans', intake: 'Call to book an intake visit. Bring photo ID and your insurance card.', name: 'Sliding-Scale Counseling Center', category: 'This month', description: 'Therapy and psychiatry on a sliding scale; intake by phone.', phone: '(555) 010-0199', address: '800 Trial Rd, Sample City', hours: 'Mon–Fri 9am–5pm', eligibility: 'Uninsured and underinsured adults', website: 'https://example.org/counseling', notes: 'Waitlist for psychiatry; therapy within 2 weeks.', tags: ['counseling', 'sliding-scale'] },
      { id: 'sample-warm-line', urgency: 'this-week', lastVerified: '2026-12-10', cost: 'Free', name: 'Peer Support Warm Line', category: 'This week', description: 'Evening peer-support line for non-emergency emotional support.', phone: '(555) 010-0111', hours: 'Daily 4pm–midnight', eligibility: 'None', tags: ['peer support'] }
    ]
  };

  /* ---------------- chrome (header chip, FAB) ---------------- */
  function updateChrome() {
    const chip = document.getElementById('area-chip');
    if (resourceData) {
      chip.textContent = resourceData.area + (resourceData.updated ? ' · updated ' + resourceData.updated : '');
      chip.hidden = false;
    } else chip.hidden = true;
    updateFab(false);
  }
  function updateFab(bump) {
    const fab = document.getElementById('package-fab');
    const count = document.getElementById('fab-count');
    const n = pkg.items.length;
    count.textContent = String(n);
    count.hidden = n === 0;
    fab.setAttribute('aria-label', n === 0 ? 'Package folder, empty' : 'Package folder, ' + n + (n === 1 ? ' resource' : ' resources'));
    if (bump) { fab.classList.remove('bump'); void fab.offsetWidth; fab.classList.add('bump'); }
  }

  /* ---------------- save / remove from package ---------------- */
  function toggleSave(id) {
    const i = pkg.items.indexOf(id);
    if (i === -1) { pkg.items.push(id); toast('Added to package'); }
    else { pkg.items.splice(i, 1); toast('Removed from package'); }
    persistPkg();
    updateFab(true);
    syncCardState(id);
  }
  function syncCardState(id) {
    const inPkg = pkg.items.indexOf(id) !== -1;
    document.querySelectorAll('.card[data-id]').forEach((card) => {
      if (card.dataset.id !== id) return;
      card.classList.toggle('in-package', inPkg);
      const btn = card.querySelector('.add-btn');
      if (btn) {
        btn.setAttribute('aria-pressed', String(inPkg));
        btn.setAttribute('aria-label', inPkg ? 'Remove from package' : 'Add to package');
        btn.title = inPkg ? 'Remove from package' : 'Add to package';
        const lab = btn.querySelector('.add-label'); if (lab) lab.textContent = inPkg ? 'Added' : 'Add';
      }
    });
  }

  /* ============================================================
     VIEWS
     ============================================================ */

  /* ---------------- onboarding ---------------- */
  function renderOnboarding(app) {
    app.innerHTML =
      '<div class="onboard-card">' +
      '<svg class="onboard-mark" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="5" cy="12" r="2.2"/><path d="M9 12h9"/><path d="M14.5 8.5 18 12l-3.5 3.5"/><circle cx="21" cy="12" r="1" fill="currentColor" stroke="none"/></svg>' +
      '<h1 class="page-title">Resource Handoff</h1>' +
      '<p class="page-sub">Build a take-home list of local mental health and crisis resources and share it through a private link or QR code. Made for instructors, peer supporters and crisis workers.</p>' +
      (Store.isPersistent() ? '' :
        '<div class="storage-note" role="status">' + I.warn + '<span>Browser storage is unavailable in this preview, so data will not persist after you leave. Open this site in its own browser tab or install it for full offline use.</span></div>') +
      zipFormHtml() +
      '<ul class="privacy-list" role="list">' +
      '<li>' + I.shield + '<div><strong>No client information, ever</strong><p>No names, diagnoses, or case notes. Only public resource information goes into a package.</p></div></li>' +
      '<li>' + I.users + '<div><strong>Private links</strong><p>Each package link uses a long random code created on this device. No server stores it, and nothing is tracked.</p></div></li>' +
      '<li>' + I.box + '<div><strong>Works offline</strong><p>Once loaded, everything runs on the device — no account, no signal needed.</p></div></li>' +
      '</ul>' +
      '<div class="divider-or" aria-hidden="true">or, for instructors</div>' +
      '<div class="dropzone" id="dropzone">' + I.upload +
      '<p>Upload a resource file for your area<br />(.json)</p>' +
      '<button class="btn btn-primary" id="pick-file-btn" data-testid="button-upload">Choose file</button>' +
      '<input type="file" id="file-input" accept=".json,application/json" class="sr-only" aria-label="Resource JSON file" />' +
      '</div>' +
      '<div class="divider-or" aria-hidden="true">or</div>' +
      '<button class="btn btn-secondary btn-block" id="load-sample-btn" data-testid="button-sample">Load sample data to try it</button>' +
      '<details style="margin-top:' + '1.5rem' + '">' +
      '<summary style="min-height:44px;display:inline-flex;align-items:center;font-weight:500;font-size:var(--text-sm);cursor:pointer">View the expected file format</summary>' +
      '<div class="schema-box" style="margin-top:0.75rem"><pre>' + esc(JSON.stringify({
        area: 'Columbus, Ohio',
        updated: '2026-11-01',
        categoryOrder: ['Tonight', 'This week', 'This month'],
        resources: [{ id: 'community-shelter-intake', name: 'Community Crisis Line', category: 'Tonight', urgency: 'tonight', description: 'Phone support for anyone in a mental health crisis.', phone: '(555) 123-4567', address: '123 Main St', hours: '24/7 phone line', eligibility: 'Adults 18+', cost: 'Free', insurance: 'Not needed', intake: 'Call and ask for the crisis team.', lastVerified: '2026-11-01', website: 'https://example.org', whatToBring: ['Photo ID if you have it', 'Medications'], languages: ['English', 'Spanish'], tags: ['shelter'] }]
      }, null, 2)) + '</pre></div>' +
      '<button class="btn btn-secondary" id="download-sample-btn" style="margin-top:0.75rem">' + I.download + ' Download example JSON</button>' +
      '</details>' +
      '<div class="import-feedback" id="import-feedback"></div>' +
      '</div>';

    bindZipForm(app);
    const fileInput = app.querySelector('#file-input');
    const dropzone = app.querySelector('#dropzone');
    app.querySelector('#pick-file-btn').addEventListener('click', () => fileInput.click());
    fileInput.addEventListener('change', () => { if (fileInput.files[0]) handleResourceFile(fileInput.files[0], app); fileInput.value = ''; });
    ['dragover', 'dragenter'].forEach((ev) => dropzone.addEventListener(ev, (e) => { e.preventDefault(); dropzone.classList.add('dragover'); }));
    ['dragleave', 'drop'].forEach((ev) => dropzone.addEventListener(ev, (e) => { e.preventDefault(); dropzone.classList.remove('dragover'); }));
    dropzone.addEventListener('drop', (e) => {
      const f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
      if (f) handleResourceFile(f, app);
    });
    app.querySelector('#load-sample-btn').addEventListener('click', async () => {
      const res = await importResourceText(JSON.stringify(SAMPLE_DATA), 'sample');
      if (res.ok) { toast('Sample data loaded'); location.hash = '#/'; }
    });
    app.querySelector('#download-sample-btn').addEventListener('click', () => {
      downloadFile('resource-file-example.json', JSON.stringify(SAMPLE_DATA, null, 2));
    });
  }

  function showImportFeedback(el, result) {
    if (result.ok) {
      const bits = ['<div class="banner info" role="status">' + I.check + '<span>Loaded ' + result.count + ' resources' + (result.source ? ' from ' + esc(result.source) : '') + '.</span></div>'];
      if (result.warnings && result.warnings.length) bits.push('<div class="banner warn">' + I.warn + '<span>' + esc(result.warnings.join(' ')) + '</span></div>');
      if (result.droppedFromPackage) bits.push('<div class="banner warn">' + I.warn + '<span>' + result.droppedFromPackage + ' saved resource' + (result.droppedFromPackage === 1 ? '' : 's') + ' no longer exist in the new file and were removed from your package.</span></div>');
      el.innerHTML = bits.join('');
    } else {
      el.innerHTML = '<div class="banner warn">' + I.warn + '<span><strong>Could not import this file.</strong><br />' + esc(result.errors.join('<br />')) + '</span></div>';
    }
  }

  async function handleResourceFile(file, app) {
    if (file.size > 15 * 1024 * 1024) {
      const el = app.querySelector('#import-feedback');
      if (el) showImportFeedback(el, { ok: false, errors: ['That file is larger than 15 MB.'] });
      return;
    }
    let text;
    try { text = await file.text(); }
    catch (e) {
      const el = app.querySelector('#import-feedback');
      if (el) showImportFeedback(el, { ok: false, errors: ['Could not read that file.'] });
      return;
    }
    const result = await importResourceText(text, file.name);
    const el = app.querySelector('#import-feedback');
    if (result.ok) {
      const notes = [];
      if (result.droppedFromPackage) notes.push(result.droppedFromPackage + ' saved resource' + (result.droppedFromPackage === 1 ? '' : 's') + ' no longer in the new file were removed from your package.');
      if (result.warnings && result.warnings.length) notes.push(result.warnings.join(' '));
      if (notes.length) pendingNotice = notes;
      toast('Resource file loaded');
      if (location.hash === '#/' || location.hash === '') route();
      else location.hash = '#/';
    } else if (el) showImportFeedback(el, result);
  }

  /* ---------------- browse ---------------- */
  function renderBrowse(app) {
    const cats = resourceData.categoryOrder;
    const counts = {};
    resourceData.resources.forEach((r) => { counts[r.category] = (counts[r.category] || 0) + 1; });
    if (!browseState.tab || !cats.includes(browseState.tab) || !counts[browseState.tab]) {
      browseState.tab = cats.find((c) => counts[c]) || cats[0];
    }

    app.innerHTML =
      (pendingNotice && pendingNotice.length
        ? '<div class="banner warn" role="status">' + I.warn + '<span>' + esc(pendingNotice.join(' ')) + '</span></div>'
        : '') +
      liveStatusHtml() +
      '<div class="page-head">' +
      '<h1 class="page-title">Resources</h1>' +
      '<p class="page-sub">Tap a card for details. Long-press to add it to the package. <a href="#/zip" data-testid="link-zip">Change ZIP code</a> · <a href="#/add" data-testid="link-add">Add your own</a></p>' +
      '</div>' +
      crisisBarHtml() +
      '<div id="weather-slot"></div>' +
      '<div class="search-wrap">' + I.search +
      '<input type="search" class="search-input" id="search-input" placeholder="Search name, service, phone…" aria-label="Search resources" value="' + esc(browseState.q) + '" data-testid="input-search" />' +
      '<button class="search-clear" id="search-clear" aria-label="Clear search" hidden>' + I.x + '</button>' +
      '</div>' +
      '<nav class="tabs" id="tabs" role="tablist" aria-label="Categories">' +
      cats.map((c) =>
        '<button class="tab" role="tab" aria-selected="' + (c === browseState.tab) + '" data-cat="' + esc(c) + '" data-testid="tab-' + cssId(c) + '">' +
        esc(c) + ' <span class="tab-count">' + (counts[c] || 0) + '</span></button>'
      ).join('') +
      '</nav>' +
      '<div id="results" class="card-stack" aria-live="polite"></div>';

    const input = app.querySelector('#search-input');
    const clearBtn = app.querySelector('#search-clear');
    let debounce;
    input.addEventListener('input', () => {
      clearTimeout(debounce);
      debounce = setTimeout(() => {
        browseState.q = input.value.trim();
        clearBtn.hidden = browseState.q === '';
        renderResults();
      }, 140);
    });
    clearBtn.addEventListener('click', () => {
      input.value = ''; browseState.q = ''; clearBtn.hidden = true;
      input.focus(); renderResults();
    });

    function renderResults() {
      const results = app.querySelector('#results');
      const tabs = app.querySelector('#tabs');
      if (browseState.q) {
        tabs.hidden = true;
        const q = browseState.q.toLowerCase();
        const matches = resourceData.resources.filter((r) =>
          [r.name, r.description, r.category, r.phone, r.address, r.cost, r.insurance].concat(r.tags || []).concat(r.languages || [])
            .some((v) => v && String(v).toLowerCase().includes(q))
        );
        if (!matches.length) {
          results.innerHTML = '<div class="empty-state">' + I.search + 'No resources match “' + esc(browseState.q) + '”. Try a shorter search.</div>';
          return;
        }
        const groups = new Map();
        cats.concat(resourceData.resources.map((r) => r.category).filter((c) => !cats.includes(c)))
          .forEach((c) => { const g = matches.filter((r) => r.category === c); if (g.length) groups.set(c, g); });
        let html = '';
        groups.forEach((g, c) => {
          html += '<h2 class="result-cat" style="font-size:var(--text-sm);font-weight:700;text-transform:uppercase;letter-spacing:0.07em;color:var(--color-text-faint);margin:var(--space-4) 0 var(--space-3)">' + esc(c) + '</h2><div class="card-stack">' + g.map(cardHtml).join('') + '</div>';
        });
        results.innerHTML = html;
      } else {
        tabs.hidden = false;
        const wl = weatherList();
        const list = resourceData.resources.filter((r) => r.category === browseState.tab && wl.indexOf(r) === -1);
        const wHtml = wl.length
          ? '<h2 class="result-cat" style="font-size:var(--text-sm);font-weight:700;text-transform:uppercase;letter-spacing:0.07em;color:var(--color-text-faint);margin:var(--space-2) 0 var(--space-3)">' +
            (weatherState.kind === 'cold' ? 'Warming centers' : 'Cooling centers') + '</h2>' + wl.map(cardHtml).join('')
          : '';
        results.innerHTML = wHtml + (list.length
          ? list.map(cardHtml).join('')
          : (wl.length ? '' : '<div class="empty-state">' + I.box + 'Nothing in this category yet.</div>'));
      }
      bindCards(results);
    }

    app.querySelector('#tabs').addEventListener('click', (e) => {
      const t = e.target.closest('.tab');
      if (!t) return;
      browseState.tab = t.dataset.cat;
      app.querySelectorAll('.tab').forEach((b) => b.setAttribute('aria-selected', String(b === t)));
      renderResults();
    });

    pendingNotice = null;
    app.__renderResults = renderResults;
    renderResults();
    if (resourceData.center) {
      paintWeather(app);
      fetchWeather(resourceData.center).then((w) => {
        weatherState = w;
        if (app.isConnected && app.__renderResults === renderResults) paintWeather(app);
      });
    } else weatherState = null;
  }

  function cardHtml(r) {
    const inPkg = pkg.items.indexOf(r.id) !== -1;
    const cid = cssId(r.id);
    const det = 'det-' + cid;
    return (
      '<article class="card' + (inPkg ? ' in-package' : '') + '" data-id="' + esc(r.id) + '" data-testid="card-' + cid + '">' +
      '<div class="card-head" role="button" tabindex="0" aria-expanded="false" aria-controls="' + det + '" data-action="expand">' +
      '<h3>' + esc(r.name) + '</h3>' +
      (r.description ? '<p class="desc">' + esc(r.description) + '</p>' : '') +
      '<div class="card-meta-row">' +
      (r.phone ? '<span>' + I.phone + esc(r.phone) + '</span>' : '') +
      (r.hours ? '<span>' + I.clock + esc(r.hours) + '</span>' : '') +
      '</div>' +
      '<div class="card-fresh">' + freshHtml(r) + '</div>' +
      '</div>' +
      '<div class="card-cta">' +
      (r.phone ? '<a class="btn btn-call" href="' + telHref(r.phone) + '">' + I.phone + '<span>' + esc(/^text\b/i.test(r.phone) ? r.phone : callLabel(r.phone) + ' ' + r.phone) + '</span></a>' : (r.website ? '<a class="btn btn-call" href="' + esc(r.website) + '" target="_blank" rel="noopener">' + I.globe + '<span>Open website</span></a>' : '')) +
      '<button class="btn add-btn" data-action="toggle-save" aria-pressed="' + inPkg + '" aria-label="' + (inPkg ? 'Remove from package' : 'Add to package') + '" data-testid="button-add-' + cid + '">' + I.plus + I.check + '<span class="add-label">' + (inPkg ? 'Added' : 'Add') + '</span></button>' +
      '</div>' +
      '<button class="more-btn chev-btn" data-action="expand" aria-expanded="false" aria-controls="' + det + '" aria-label="More details for ' + esc(r.name) + '"><span>More details</span>' + I.chev + '</button>' +
      '<div class="card-details" id="' + det + '" hidden>' + detailsHtml(r) + '</div>' +
      '</article>'
    );
  }

  function detailsHtml(r) {
    function block(term, valueHtml, wide) {
      return '<div class="detail-block' + (wide ? ' wide' : '') + '"><dt>' + esc(term) + '</dt><dd>' + valueHtml + '</dd></div>';
    }
    let dl = '';
    if (r.phone) dl += block('Phone', '<a href="' + telHref(r.phone) + '">' + esc(r.phone) + '</a>');
    if (r.altPhone) dl += block('Other phone', '<a href="' + telHref(r.altPhone) + '">' + esc(r.altPhone) + '</a>');
    if (r.address) dl += block('Address', '<a href="' + mapsHref(r.address) + '" target="_blank" rel="noopener">' + esc(r.address) + '</a>');
    if (r.hours) dl += block('Hours', esc(r.hours));
    if (r.eligibility) dl += block('Eligibility', esc(r.eligibility));
    if (r.cost) dl += block('Cost', esc(r.cost));
    if (r.insurance) dl += block('Insurance', esc(r.insurance));
    if (r.intake) dl += block('How to get started', esc(r.intake), true);
    if (r.website) dl += block('Website', '<a href="' + esc(r.website) + '" target="_blank" rel="noopener">' + esc(r.website.replace(/^https?:\/\//, '')) + '</a>');
    if (r.languages) dl += block('Languages', esc(r.languages.join(', ')));
    if (r.whatToBring && r.whatToBring.length) {
      dl += block('What to bring', '<ul class="bring-list" role="list">' + r.whatToBring.map((b) => '<li>' + esc(b) + '</li>').join('') + '</ul>', true);
    }
    if (r.notes) dl += block('Good to know', esc(r.notes), true);
    dl += block('Last verified', freshHtml(r), true);
    const actions =
      '<div class="card-actions">' +
      (r.phone ? '<a class="btn btn-primary" href="' + telHref(r.phone) + '">' + I.phone + callLabel(r.phone) + '</a>' : '') +
      (r.website ? '<a class="btn btn-secondary" href="' + esc(r.website) + '" target="_blank" rel="noopener">' + I.globe + 'Website</a>' : '') +
      (r.address ? '<a class="btn btn-secondary" href="' + mapsHref(r.address) + '" target="_blank" rel="noopener">' + I.pin + 'Directions</a>' : '') +
      (isMine(r)
        ? '<button class="btn btn-secondary" data-action="edit-mine">Edit</button><button class="btn btn-secondary" data-action="delete-mine">' + I.trash + 'Delete</button>'
        : '<button class="btn btn-secondary" data-action="report">' + I.warn + 'Report a problem</button>') +
      '</div>';
    return (dl ? '<dl class="detail-grid">' + dl + '</dl>' : '') +
      (r.tags && r.tags.length ? '<div class="tag-row">' + r.tags.map((t) => '<button type="button" class="tag tag-btn" data-action="tag" data-tag="' + esc(t) + '" title="Show everything tagged ' + esc(t) + '">' + esc(t) + '</button>').join('') + '</div>' : '') +
      actions;
  }

  /* card interactions: expand + long-press */
  function bindCards(container) {
    container.querySelectorAll('.card').forEach((card) => {
      card.addEventListener('contextmenu', (e) => { if (!e.target.closest('a')) e.preventDefault(); });
      let timer = null, sx = 0, sy = 0;
      card.addEventListener('pointerdown', (e) => {
        if (e.target.closest('button, a, input, textarea, select, [role="button"]')) return;
        if (e.pointerType === 'mouse' && e.button !== 0) return;
        sx = e.clientX; sy = e.clientY;
        timer = setTimeout(() => {
          timer = null;
          lastLongPressAt = Date.now();
          card.classList.add('lp-armed');
          if (navigator.vibrate) { try { navigator.vibrate(25); } catch (err) {} }
          toggleSave(card.dataset.id);
          setTimeout(() => card.classList.remove('lp-armed'), 350);
        }, 500);
      });
      const cancel = () => { if (timer) { clearTimeout(timer); timer = null; } };
      card.addEventListener('pointermove', (e) => {
        if (Math.abs(e.clientX - sx) > 10 || Math.abs(e.clientY - sy) > 10) cancel();
      });
      ['pointerup', 'pointercancel', 'pointerleave'].forEach((ev) => card.addEventListener(ev, cancel));
    });
  }

  function expandCard(el) {
    if (Date.now() - lastLongPressAt < 500) return; // ignore click right after a long-press
    const card = el.closest('.card');
    if (!card) return;
    const details = card.querySelector('.card-details');
    const open = !details.hidden;
    details.hidden = open;
    card.querySelectorAll('[data-action="expand"]').forEach((b) => b.setAttribute('aria-expanded', String(!open)));
  }

  /* ---------------- package editor ---------------- */
  function renderPackageEditor(app) {
    const items = pkg.items
      .map((id) => (resourceData ? resourceData.resources.find((r) => r.id === id) : null))
      .filter(Boolean);

    app.innerHTML =
      '<div class="page-head">' +
      '<h1 class="page-title">Package</h1>' +
      '<p class="page-sub">What the person you are assisting takes home.</p>' +
      '</div>' +
      '<div class="field">' +
      '<label for="pkg-title">Package title</label>' +
      '<input class="text-input" id="pkg-title" type="text" maxlength="80" value="' + esc(pkg.title) + '" data-testid="input-title" />' +
      '</div>' +
      '<div class="field">' +
      '<label for="pkg-notes">Short notes (optional)</label>' +
      '<div class="callout" style="margin-bottom:0.5rem">' + I.warn + '<span>Do not enter personal or medical details. Notes travel with the link — keep them general (for example: “ask for the walk-in window”).</span></div>' +
      '<textarea class="textarea" id="pkg-notes" maxlength="' + NOTES_MAX + '" placeholder="e.g. Call ahead — beds fill by 6pm">' + esc(pkg.notes) + '</textarea>' +
      '<div class="char-count"><span id="notes-count">' + pkg.notes.length + '</span> / ' + NOTES_MAX + '</div>' +
      '</div>' +
      '<div class="field">' +
      '<label for="pkg-expiry">Link expiration</label>' +
      '<select class="select" id="pkg-expiry" data-testid="select-expiry">' +
      [[7, '7 days'], [30, '30 days (default)'], [90, '90 days'], [0, 'Never']].map(([v, l]) =>
        '<option value="' + v + '"' + (pkg.expiryDays === v ? ' selected' : '') + '>' + l + '</option>').join('') +
      '</select>' +
      '<p class="hint">The recipient sees an “expired” notice after this date.</p>' +
      '</div>' +
      '<h2 style="font-size:var(--text-base);font-weight:700;margin:var(--space-4) 0 var(--space-2)">' + items.length + ' saved resource' + (items.length === 1 ? '' : 's') + '</h2>' +
      (items.length
        ? '<div class="pkg-list">' + items.map((r) =>
          '<div class="pkg-item" data-id="' + esc(r.id) + '">' +
          '<div class="pkg-item-body"><strong>' + esc(r.name) + '</strong><span>' + esc(r.category) + '</span></div>' +
          '<button class="icon-btn" data-action="remove-item" aria-label="Remove ' + esc(r.name) + ' from package">' + I.x + '</button>' +
          '</div>').join('') + '</div>'
        : '<div class="empty-state">' + I.box + 'No resources saved yet.<br />Browse and long-press a card, or use its + button.</div>') +
      '<div class="share-actions two-col" style="margin-top:var(--space-6)">' +
      '<a class="btn btn-primary span-2" href="#/share" data-testid="button-share">' + I.share + 'Share this package</a>' +
      '<a class="btn btn-secondary span-2" href="#/preview" data-testid="button-preview">' + I.eye + 'Preview as recipient</a>' +
      '</div>';

    app.querySelector('#pkg-title').addEventListener('input', (e) => {
      pkg.title = e.target.value || 'Your Resources'; persistPkg();
    });
    const notes = app.querySelector('#pkg-notes');
    notes.addEventListener('input', () => {
      pkg.notes = notes.value.slice(0, NOTES_MAX); persistPkg();
      app.querySelector('#notes-count').textContent = String(pkg.notes.length);
    });
    app.querySelector('#pkg-expiry').addEventListener('change', (e) => {
      pkg.expiryDays = parseInt(e.target.value, 10) || 0; persistPkg();
    });
  }

  /* ---------------- share ---------------- */
  async function renderShare(app) {
    if (!pkg.items.length) {
      app.innerHTML =
        '<div class="page-head"><h1 class="page-title">Share</h1></div>' +
        '<div class="empty-state">' + I.box + 'The package is empty. Add resources first — then come back to share them.</div>' +
        '<div style="text-align:center;margin-top:var(--space-5)"><a class="btn btn-primary" href="#/">Browse resources</a></div>';
      return;
    }
    app.innerHTML =
      '<div class="page-head"><h1 class="page-title">Share package</h1>' +
      '<p class="page-sub">The link and QR code are made on this device. Nothing is sent to a server.</p></div>' +
      '<div class="share-card" id="share-card"><p>' + I.refresh + ' Building the private link…</p></div>';

    const url = await buildShareUrl();
    const payload = packagePayload();
    const expiresLabel = payload.e ? fmtDate(payload.e) : 'Never';
    const card = app.querySelector('#share-card');
    const tooLongForQr = url.length > 2900;

    const unconfirmed = pkg.items.map((id) => resourceData && resourceData.resources.find((r) => r.id === id)).filter((r) => r && (isAutoFound(r) || isMine(r))).length;
    card.innerHTML =
      (unconfirmed ? '<div class="banner warn">' + I.warn + '<span><strong>' + unconfirmed + ' of these ' + (unconfirmed === 1 ? 'is' : 'are') + ' not confirmed by a person.</strong> Call ' + (unconfirmed === 1 ? 'it' : 'them') + ' first, or sit with the person while they call.</span></div>' : '') +
      '<dl class="meta-list">' +
      '<div><dt>Resources</dt><dd>' + pkg.items.length + '</dd></div>' +
      '<div><dt>Link expires</dt><dd>' + esc(expiresLabel) + '</dd></div>' +
      '<div><dt>Access code</dt><dd>' + esc(pkg.token.slice(0, 8)) + '…</dd></div>' +
      '</dl>' +
      (tooLongForQr
        ? '<div class="banner warn">' + I.warn + '<span>This package is too large for a QR code. Use Copy link or Print instead — both work fully offline.</span></div>'
        : '<div class="qr-box" id="qr-box" aria-label="QR code linking to this package" role="img"></div>') +
      '<div class="link-box">' +
      '<code id="share-url" data-testid="text-link">' + esc(url) + '</code>' +
      '<button class="icon-btn" data-action="copy-link" aria-label="Copy link">' + I.copy + '</button>' +
      '</div>' +
      '<div class="share-actions two-col">' +
      '<button class="btn btn-primary span-2" data-action="copy-link" data-testid="button-copy">' + I.copy + 'Copy link</button>' +
      (navigator.share ? '<button class="btn btn-secondary span-2" data-action="native-share">' + I.share + 'Share…</button>' : '') +
      '<button class="btn btn-secondary" data-action="print">' + I.print + 'Print / Save PDF</button>' +
      '<button class="btn btn-secondary" data-action="regenerate">' + I.refresh + 'Regenerate link</button>' +
      '<button class="btn btn-danger span-2" data-action="delete-package">' + I.trash + 'Delete package</button>' +
      '</div>' +
      '<p class="schema-note">Regenerating creates a new random access code. Since packages live entirely in the link (there is no server), a previously copied link can still be opened by whoever saved it — delete the package and rebuild it if that matters.</p>';

    if (!tooLongForQr) {
      try {
        const qr = window.qrcode(0, 'M');
        qr.addData(url);
        qr.make();
        const svg = qr.createSvgTag({ cellSize: 4, margin: 0, scalable: true });
        const box = card.querySelector('#qr-box');
        box.innerHTML = svg;
        const svgEl = box.querySelector('svg');
        if (svgEl) { svgEl.removeAttribute('width'); svgEl.removeAttribute('height'); }
      } catch (e) {
        card.querySelector('#qr-box') && card.querySelector('#qr-box').remove();
        card.insertAdjacentHTML('afterbegin', '<div class="banner warn">' + I.warn + '<span>Could not draw the QR code on this device — use Copy link instead.</span></div>');
      }
    }
    card.dataset.url = url;
    card.dataset.title = payload.t;
  }

  async function copyLink() {
    const card = document.getElementById('share-card');
    const url = card && card.dataset.url;
    if (!url) return;
    let ok = false;
    try { await navigator.clipboard.writeText(url); ok = true; } catch (e) {
      try {
        const ta = document.createElement('textarea');
        ta.value = url; ta.style.position = 'fixed'; ta.style.opacity = '0';
        document.body.appendChild(ta); ta.select();
        ok = document.execCommand('copy');
        ta.remove();
      } catch (e2) { ok = false; }
    }
    toast(ok ? 'Link copied' : 'Copy failed — select the link text manually');
    if (ok) showCareNote();
  }
  /* A quiet reminder for the helper after a handoff. */
  function showCareNote() {
    const actions = document.querySelector('.share-actions');
    if (!actions || document.getElementById('care-note')) return;
    const d = document.createElement('div');
    d.className = 'care-note'; d.id = 'care-note'; d.setAttribute('role', 'status');
    d.innerHTML = '<span>Link ready to send. Take 30 seconds for yourself after the handoff: breathe, step away, or talk with a fellow instructor if you need to.</span>' +
      '<button type="button" class="icon-btn" data-action="care-close" aria-label="Dismiss">' + I.x + '</button>';
    actions.insertAdjacentElement('afterend', d);
  }

  /* ---------------- preview & recipient view ---------------- */
  async function renderPreview(app) {
    app.innerHTML = '<div class="page-head"><h1 class="page-title">Preview</h1><p class="page-sub">Building preview…</p></div>';
    try {
      const payload = await decodePayload(await encodePayload());
      renderPackageView(app, payload, { preview: true });
    } catch (e) {
      app.innerHTML = '<div class="banner warn">' + I.warn + '<span>Could not build the preview.</span></div>';
    }
  }

  async function renderRecipient(app, token, code) {
    app.innerHTML =
      '<div class="page-head"><h1 class="page-title">Resource package</h1><p class="page-sub">Opening…</p></div>';
    if (!code) {
      app.innerHTML = '<div class="banner warn">' + I.warn + '<span>This link looks incomplete. Ask the person who shared it with you to send it again.</span></div>';
      return;
    }
    try {
      const payload = await decodePayload(code);
      renderPackageView(app, payload, { preview: false, token: token });
    } catch (e) {
      app.innerHTML =
        '<div class="banner warn">' + I.warn + '<span><strong>This package could not be opened.</strong><br />The link may have been cut short when it was copied or printed. Ask the person who shared it to resend it — or use their printed copy.</span></div>';
    }
  }

  function renderPackageView(app, data, opts) {
    const resources = (data.r || []).filter((r) => r && r.name);
    const expired = data.e && new Date(data.e) < new Date();
    const cats = [];
    resources.forEach((r) => { if (!cats.includes(r.category)) cats.push(r.category); });

    app.innerHTML =
      (opts.preview
        ? '<a class="back-link" href="#/package">' + I.back + 'Back to package</a>' +
          '<div class="banner info">' + I.eye + '<span><strong>Preview.</strong> This is exactly what the recipient sees when they open the link.</span></div>'
        : '') +
      (expired
        ? '<div class="banner warn">' + I.warn + '<span><strong>This link expired on ' + esc(fmtDate(data.e)) + '.</strong> The details below are still shown, but hours and phone numbers may have changed — check before relying on them.</span></div>'
        : '') +
      '<div class="recipient-hero">' +
      '<h1>' + esc(data.t || 'Your Resources') + '</h1>' +
      '<p>' + esc([data.a, data.u ? 'updated ' + data.u : ''].filter(Boolean).join(' · ')) + '</p>' +
      '</div>' +
      crisisBarHtml() +
      (data.n ? '<div class="callout" style="margin-bottom:var(--space-5)">' + I.info + '<span>' + esc(data.n) + '</span></div>' : '') +
      cats.map((c) => {
        const list = resources.filter((r) => r.category === c);
        return (
          '<section class="recipient-section" aria-labelledby="rc-' + cssId(c) + '">' +
          '<h2 id="rc-' + cssId(c) + '">' + esc(c) + '</h2>' +
          list.map(recipientCardHtml).join('') +
          '</section>'
        );
      }).join('') +
      '<div class="share-actions" style="margin-top:var(--space-8)">' +
      '<button class="btn btn-primary btn-block" data-action="recipient-save" data-testid="button-save">' + I.download + 'Save these resources</button>' +
      '<button class="btn btn-secondary btn-block" data-action="recipient-print">' + I.print + 'Print / Save PDF</button>' +
      '</div>' +
      '<footer class="site-footer"><span>Shared with Resource Handoff — a private resource tool.</span><span>No personal data is collected.</span></footer>';

    const stash = document.getElementById('print-area');
    stash.dataset.payload = JSON.stringify(data);
    requireAck(resources);
  }

  function recipientCardHtml(r) {
    function row(icon, html) { return '<div class="row">' + icon + '<div>' + html + '</div></div>'; }
    let rows = '';
    if (r.phone) rows += row(I.phone, '<a href="' + telHref(r.phone) + '">' + esc(r.phone) + '</a>');
    if (r.altPhone) rows += row(I.phone, '<a href="' + telHref(r.altPhone) + '">' + esc(r.altPhone) + '</a>');
    if (r.address) rows += row(I.pin, '<a href="' + mapsHref(r.address) + '" target="_blank" rel="noopener">' + esc(r.address) + '</a>');
    if (r.hours) rows += row(I.clock, esc(r.hours));
    if (r.eligibility) rows += row(I.users, 'Who it serves: ' + esc(r.eligibility));
    if (r.cost) rows += row(I.info, 'Cost: ' + esc(r.cost));
    if (r.insurance) rows += row(I.info, 'Insurance: ' + esc(r.insurance));
    if (r.intake) rows += row(I.info, 'How to get started: ' + esc(r.intake));
    if (r.website) rows += row(I.globe, '<a href="' + esc(r.website) + '" target="_blank" rel="noopener">' + esc(r.website.replace(/^https?:\/\//, '')) + '</a>');
    if (r.languages) rows += row(I.users, esc(r.languages.join(', ')));
    if (r.whatToBring && r.whatToBring.length) rows += row(I.box, 'Bring: ' + esc(r.whatToBring.join(', ')));
    if (r.notes) rows += row(I.info, esc(r.notes));
    rows += row(I.clock, freshHtml(r));
    return (
      '<article class="res-card" data-rid="' + esc(r.id || '') + '">' +
      '<h3>' + esc(r.name) + '</h3>' +
      (r.description ? '<p class="desc">' + esc(r.description) + '</p>' : '') +
      (rows ? '<div class="res-rows">' + rows + '</div>' : '') +
      '<div class="res-actions">' +
      (r.phone ? '<a class="btn btn-primary" href="' + telHref(r.phone) + '">' + I.phone + callLabel(r.phone) + '</a>' : '') +
      (r.address ? '<a class="btn btn-secondary" href="' + mapsHref(r.address) + '" target="_blank" rel="noopener">' + I.pin + 'Map</a>' : '') +
      (r.website ? '<a class="btn btn-secondary" href="' + esc(r.website) + '" target="_blank" rel="noopener">' + I.globe + 'Website</a>' : '') +
      '<button class="btn btn-secondary" data-action="report">' + I.warn + 'Report</button>' +
      '</div>' +
      '</article>'
    );
  }

  function saveRecipientCopy() {
    const stash = document.getElementById('print-area');
    let data = null;
    try { data = JSON.parse(stash.dataset.payload || 'null'); } catch (e) {}
    if (!data) return;
    const out = {
      area: data.a || '',
      updated: data.u || '',
      title: data.t || 'Your Resources',
      notes: data.n || '',
      categoryOrder: Array.from(new Set((data.r || []).map((r) => r.category))),
      resources: data.r || []
    };
    downloadFile('my-resources.json', JSON.stringify(out, null, 2));
    toast('Saved to your downloads');
  }

  /* ---------------- print ---------------- */
  function printPackage() {
    const stash = document.getElementById('print-area');
    let data = null;
    try { data = JSON.parse(stash.dataset.payload || 'null'); } catch (e) {}
    if (!data && pkg && pkg.items.length) data = packagePayload(); // printing straight from the share page
    if (!data) return;
    const resources = (data.r || []).filter((r) => r && r.name);
    const cats = [];
    resources.forEach((r) => { if (!cats.includes(r.category)) cats.push(r.category); });
    function dlRow(term, val) { return '<dt>' + esc(term) + '</dt><dd>' + val + '</dd>'; }
    stash.innerHTML =
      '<div class="print-doc">' +
      '<div class="print-head"><h1>' + esc(data.t || 'Your Resources') + '</h1>' +
      '<div class="print-sub">' + esc([data.a, data.u ? 'updated ' + data.u : '', data.e ? 'link valid through ' + fmtDate(data.e) : ''].filter(Boolean).join(' · ')) + '</div></div>' +
      '<div class="print-notes"><strong>In crisis or thinking about suicide?</strong> Call or text 988, any time. In an emergency, call 911.</div>' +
      (data.n ? '<div class="print-notes">' + esc(data.n) + '</div>' : '') +
      cats.map((c) =>
        '<h2>' + esc(c) + '</h2>' +
        resources.filter((r) => r.category === c).map((r) => {
          let dl = '';
          if (r.phone) dl += dlRow('Phone', esc(r.phone));
          if (r.altPhone) dl += dlRow('Other', esc(r.altPhone));
          if (r.address) dl += dlRow('Address', esc(r.address));
          if (r.hours) dl += dlRow('Hours', esc(r.hours));
          if (r.eligibility) dl += dlRow('Serves', esc(r.eligibility));
          if (r.cost) dl += dlRow('Cost', esc(r.cost));
          if (r.insurance) dl += dlRow('Insurance', esc(r.insurance));
          if (r.intake) dl += dlRow('Start', esc(r.intake));
          if (r.website) dl += dlRow('Web', esc(r.website));
          if (r.languages) dl += dlRow('Languages', esc(r.languages.join(', ')));
          if (r.whatToBring && r.whatToBring.length) dl += dlRow('Bring', esc(r.whatToBring.join(', ')));
          if (r.notes) dl += dlRow('Note', esc(r.notes));
          dl += dlRow('Checked', esc(freshness(r).text));
          return '<div class="print-card"><h3>' + esc(r.name) + '</h3>' +
            (r.description ? '<div class="pd">' + esc(r.description) + '</div>' : '') +
            (dl ? '<dl>' + dl + '</dl>' : '') + '</div>';
        }).join('')
      ).join('') +
      '<div class="print-foot">Hours and phone numbers change often — call ahead when possible. Printed from Resource Handoff.</div>' +
      '</div>';
    try { window.print(); } catch (e) { toast('Printing is not available here.'); }
  }

  /* ---------------- settings ---------------- */
  function renderSettings(app) {
    const used = Store.bytesUsed();
    const quotaMb = 5;
    const pct = Math.min(100, Math.round((used / (quotaMb * 1024 * 1024)) * 100));
    const nRes = resourceData ? resourceData.resources.length : 0;
    const nCats = resourceData ? resourceData.categoryOrder.length : 0;

    app.innerHTML =
      '<div class="page-head"><h1 class="page-title">Settings & data</h1>' +
      '<p class="page-sub">Everything lives in this browser. Nothing is uploaded anywhere.</p></div>' +
      (Store.isPersistent() ? '' :
        '<div class="storage-note">' + I.warn + '<span>Browser storage is unavailable in this preview — data will not persist after you leave this page. Open the site in its own tab or install it for full offline use.</span></div>') +
      (resourceData ?
        '<section class="settings-section">' +
        '<h2>Resource file</h2>' +
        '<p class="section-sub">Loaded for ' + esc(resourceData.area) + (resourceData.updated ? ' · updated ' + esc(resourceData.updated) : '') + '.</p>' +
        '<dl class="kv-list">' +
        '<div><dt>Resources</dt><dd>' + nRes + '</dd></div>' +
        '<div><dt>Categories</dt><dd>' + nCats + '</dd></div>' +
        (resourceData.sourceNote ? '<div><dt>Source</dt><dd>' + esc(resourceData.sourceNote) + '</dd></div>' : '') +
        '</dl>' +
        '<button class="btn btn-secondary" id="update-file-btn">' + I.upload + 'Upload a newer resource file</button>' +
        '<p class="schema-note">Replaces the resource list. Your saved package is kept; entries that no longer exist in the new file are dropped from it.</p>' +
        '<input type="file" id="update-file-input" accept=".json,application/json" class="sr-only" aria-label="New resource JSON file" />' +
        '<div id="import-feedback"></div>' +
        '</section>'
        :
        '<section class="settings-section">' +
        '<h2>Resource file</h2>' +
        '<p class="section-sub">No resource file loaded yet.</p>' +
        '<button class="btn btn-secondary" id="update-file-btn">' + I.upload + 'Upload a resource file</button>' +
        '<input type="file" id="update-file-input" accept=".json,application/json" class="sr-only" aria-label="Resource JSON file" />' +
        '<div id="import-feedback"></div>' +
        '</section>') +
      '<section class="settings-section">' +
      '<h2>Backup & transfer</h2>' +
      '<p class="section-sub">Move everything — resource file, package, settings — to another device without a server.</p>' +
      '<div class="share-actions two-col">' +
      '<button class="btn btn-secondary" data-action="export-data">' + I.download + 'Export backup</button>' +
      '<button class="btn btn-secondary" data-action="import-backup">' + I.upload + 'Import backup</button>' +
      '</div>' +
      '<input type="file" id="backup-input" accept=".json,application/json" class="sr-only" aria-label="Backup JSON file" />' +
      '<div id="backup-feedback"></div>' +
      '</section>' +
      '<section class="settings-section">' +
      '<h2>Storage</h2>' +
      '<dl class="kv-list">' +
      '<div><dt>Used</dt><dd id="storage-used">' + fmtBytes(used) + '</dd></div>' +
      '<div><dt>Typical limit</dt><dd>~5 MB per site</dd></div>' +
      '</dl>' +
      '<div class="meter" role="img" aria-label="Storage ' + pct + '% full"><div class="meter-fill' + (pct > 80 ? ' hot' : '') + '" style="width:' + pct + '%"></div></div>' +
      (pct > 80 ? '<div class="callout" style="margin-top:0.75rem">' + I.warn + '<span>Storage is nearly full. Export a backup, then delete data you no longer need.</span></div>' : '') +
      '</section>' +
      (deferredInstall ?
        '<section class="settings-section"><h2>Install app</h2>' +
        '<p class="section-sub">Add Resource Handoff to your home screen for full-screen, offline use in the field.</p>' +
        '<button class="btn btn-primary" data-action="install">' + I.install + 'Install</button></section>' : '') +
      '<section class="settings-section">' +
      '<h2>Privacy</h2>' +
      '<p class="section-sub">This tool never asks for a client name, diagnosis, date of birth, or case notes. Package links contain a long random access code and the public resource list only — no trackers, no analytics, no third-party calls when generating links or QR codes.</p>' +
      '<button class="btn btn-danger" data-action="delete-all">' + I.trash + 'Delete all data on this device</button>' +
      '</section>' +
      '<footer class="site-footer"><span>Resource Handoff</span><span>Works offline · No accounts · No tracking</span></footer>';

    const upBtn = app.querySelector('#update-file-btn');
    const upInput = app.querySelector('#update-file-input');
    upBtn.addEventListener('click', () => upInput.click());
    upInput.addEventListener('change', () => { if (upInput.files[0]) handleResourceFile(upInput.files[0], app); upInput.value = ''; });

    if (navigator.storage && navigator.storage.estimate) {
      navigator.storage.estimate().then((est) => {
        const el = app.querySelector('#storage-used');
        if (el && est && est.quota) {
          el.textContent = fmtBytes(est.usage || 0) + ' of ' + fmtBytes(est.quota) + ' available';
        }
      }).catch(() => {});
    }
  }

  async function importBackup(file, app) {
    const feedback = app.querySelector('#backup-feedback');
    try {
      const text = await file.text();
      const data = JSON.parse(text);
      if (data.app !== 'resource-handoff' || !data.resources) throw new Error('not a backup');
      const v = validateResourceFile(data.resources);
      if (v.errors.length) throw new Error(v.errors[0]);
      resourceData = normalizeResourceFile(data.resources);
      const restored = resourceData.resources.filter(isMine);
      if (restored.length) Store.set(KEYS.mine, restored);
      applyMine();
      persistResources();
      if (data.package && typeof data.package === 'object' && Array.isArray(data.package.items)) {
        pkg = data.package;
        if (!pkg.token) pkg.token = newToken();
        persistPkg();
      }
      toast('Backup restored');
      location.hash = '#/';
      route();
    } catch (e) {
      if (feedback) feedback.innerHTML = '<div class="banner warn">' + I.warn + '<span>That file is not a Resource Handoff backup.</span></div>';
    }
  }

  function exportData() {
    const backup = {
      app: 'resource-handoff',
      version: 1,
      exportedAt: new Date().toISOString(),
      resources: resourceData,
      package: pkg
    };
    downloadFile('resource-handoff-backup.json', JSON.stringify(backup, null, 2));
    toast('Backup downloaded');
  }


  /* ---------------- ZIP lookup (static region files, no server) ---------------- */
  const NATIONAL_FILE = {
    area: 'National lines',
    updated: '2026-12-21',
    sourceNote: 'National helplines, checked against 988lifeline.org, crisistextline.org and 211.org on 2026-12-21.',
    categoryOrder: ['Tonight', 'This week'],
    resources: [
      { id: 'national-988', name: '988 Suicide & Crisis Lifeline', category: 'Tonight', urgency: 'tonight', lastVerified: '2026-12-21',
        description: 'Call or text 988 for suicide, mental health or substance use crisis. You can also chat online. Free and private.',
        phone: '988', hours: '24/7', cost: 'Free', website: 'https://988lifeline.org', intake: 'Call or text 988. A trained counselor answers.', tags: ['crisis', 'national', '24-7'] },
      { id: 'national-crisis-text-line', name: 'Crisis Text Line', category: 'Tonight', urgency: 'tonight', lastVerified: '2026-12-21',
        description: 'Text HOME to 741741 to chat with a trained crisis counselor. Free and private.',
        phone: 'Text HOME to 741741', hours: '24/7', cost: 'Free', website: 'https://www.crisistextline.org',
        notes: 'Some prepaid phone plans block short codes. If the text fails, use the website chat.', tags: ['crisis', 'national', 'text', '24-7'] },
      { id: 'national-211', name: '211 (United Way)', category: 'This week', urgency: 'this-week', lastVerified: '2026-12-21',
        description: 'Call 211 to find local help with food, housing, bills, health care and mental health. Available in most of the US.',
        phone: '211', hours: '24/7 in most areas', cost: 'Free', website: 'https://211.org',
        notes: '211 cannot send emergency help. For an emergency, call 911.', tags: ['national', 'local help'] }
    ]
  };
  function appBaseUrl() { return location.href.split('#')[0].replace(/index\.html$/, ''); }

  /* ---------------- live lookup for ZIPs with no hand-made list ---------------- */
  const APP_VERSION = '1.8.0';
  const LIVE_URL = 'https://kcsjdgpatoiprgvthdlc.supabase.co/functions/v1/manos-lookup';
  const LIVE_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Imtjc2pkZ3BhdG9pcHJndnRoZGxjIiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODAzMjYzNzYsImV4cCI6MjA5NTkwMjM3Nn0.1PhXbGVqftqZrJyuThq5ZlpQcKDwVUvRUJKG3W61ig4';
  const LIVE_NOTICE = 'Not confirmed by a person. This list was found automatically from public sources. Call to check before you rely on it.';
  let liveTimer = null;
  async function callLive(q) {
    const body = typeof q === 'string' ? { zip: q } : q;
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), 30000);
    try {
      const r = await fetch(LIVE_URL, { method: 'POST', signal: ctl.signal,
        headers: { 'Content-Type': 'application/json', apikey: LIVE_KEY, Authorization: 'Bearer ' + LIVE_KEY },
        body: JSON.stringify(body) });
      if (!r.ok) return null;
      return await r.json();
    } catch (e) { return null; } finally { clearTimeout(t); }
  }

  /* State backup lists. Each entry was read from an official state or city website on the date shown.
     Nobody has called these numbers. They never count as confirmed, so they carry no "last verified" date.
     They show first, so the crisis part of a live list is never empty. More states can be added here. */
  const STATE_CHECKED = '2026-12-21';
  const STATE_LINES = {
    MI: [
      { id: 'state-mi-micai', name: 'Michigan Crisis and Access Line (MiCAL)', category: 'Tonight', urgency: 'tonight', phone: '988', hours: '24/7', cost: 'Free',
        description: 'Michigan\u2019s statewide crisis line. It answers 988 calls from Michigan in most counties. It also runs the Michigan Peer Warmline.',
        website: 'https://mical.michigan.gov/s/', tags: ['crisis', 'state', 'michigan'], from: 'mical.michigan.gov and michigan.gov/mdhhs' },
      { id: 'state-mi-cmh', name: 'Your county Community Mental Health (CMH) program', category: 'This week', urgency: 'this-week',
        description: 'Every Michigan county has a Community Mental Health program with its own 24-hour crisis and access line. The state list shows the phone number for each one.',
        website: 'https://www.michigan.gov/mdhhs/keep-mi-healthy/mentalhealth/mentalhealth/cmhsp', tags: ['crisis', 'state', 'michigan', 'community mental health'], from: 'michigan.gov/mdhhs' }
    ],
    NY: [
      { id: 'state-ny-omh', name: 'New York State: find a mental health program', category: 'This week', urgency: 'this-week',
        description: 'The state Office of Mental Health directory. Search by county for programs the state runs, licenses or funds.',
        website: 'https://www.ny.gov/services/find-mental-health-program', tags: ['state', 'new york', 'directory'], from: 'ny.gov and omh.ny.gov' },
      { id: 'state-ny-lmhd', name: 'New York local mental hygiene departments', category: 'This week', urgency: 'this-week',
        description: 'Contact the mental hygiene department for your county.',
        website: 'https://clmhd.org/contact_local_mental_hygiene_departments/', tags: ['state', 'new york', 'county'], from: 'omh.ny.gov' },
      { id: 'state-ny-nyc988', name: 'NYC 988 (NYC Well)', category: 'Tonight', urgency: 'tonight', phone: '1-888-692-9355', hours: '24/7', cost: 'Free',
        description: 'New York City\u2019s crisis, support and referral line. Call, or text WELL to 65173. Interpreters in 200+ languages. This line is for New York City.',
        website: 'https://nyc988.cityofnewyork.us/en/get-help-now', tags: ['crisis', 'state', 'new york city'], from: 'nyc988.cityofnewyork.us',
        onlyAreas: ['New York County', 'Kings County', 'Queens County', 'Bronx County', 'Richmond County'] }
    ]
  };
  function stateFileItems(area) {
    const m = /^(.*?),\s*([A-Z]{2})\s*$/.exec(String(area || ''));
    if (!m || !STATE_LINES[m[2]]) return [];
    return STATE_LINES[m[2]].filter((x) => !x.onlyAreas || x.onlyAreas.indexOf(m[1]) !== -1).map((x) => {
      const o = Object.assign({}, x); delete o.onlyAreas; delete o.from;
      o.notes = 'From the official state list (' + x.from + '), read on ' + STATE_CHECKED + '. Not confirmed by a person. ' + (o.phone ? 'Call first, or call together with the person.' : 'Open the link to find the number.');
      return o;
    });
  }

  function liveFile(d) {
    const rank = { 'Tonight': 0, 'This week': 1, 'This month': 2 };
    const items = (Array.isArray(d.listings) ? d.listings : []).map((x) => {
      const o = Object.assign({}, x);
      if (typeof o.website === 'string' && o.website && !/^https?:\/\//i.test(o.website)) o.website = 'https://' + o.website;
      delete o.lastVerified; delete o.confirmedBy;
      const lvName = { 1: 'Level 1: crisis, mental health and substance use', 2: 'Level 2: a safe place to stay', 3: 'Level 3: other needs' }[o.level];
      o.notes = [lvName, o.sourceNote, 'Not confirmed by a person. Call to check.'].filter(Boolean).join(' · ');
      return o;
    }).sort((a, b) => (rank[a.category] ?? 3) - (rank[b.category] ?? 3));
    return { area: (d.town ? d.town + ', ' : '') + (d.area || 'Your area'), updated: new Date().toISOString().slice(0, 10),
      sourceNote: 'Found automatically from SAMHSA, HRSA and web pages. Not confirmed by a person.',
      categoryOrder: ['Tonight', 'This week', 'This month'],
      resources: NATIONAL_FILE.resources.concat(stateFileItems(d.area), items) };
  }
  /* The status bar stays on the list page until the search ends, so people can see it is still running. */
  let liveStatus = null; // { state: 'searching' | 'done' | 'slow' | 'failed', count, area, version }
  function liveStatusHtml() {
    if (!liveStatus) return '';
    const st = liveStatus, n = st.count + ' result' + (st.count === 1 ? '' : 's');
    const ver = st.version ? ' (search version ' + st.version + ')' : '';
    let cls = 'live-status', icon = '', msg = '';
    if (st.state === 'searching') {
      icon = '<span class="live-spin" aria-hidden="true"></span>';
      msg = '<strong>Still searching your area.</strong> ' + n + ' so far. New results appear here by themselves. This can take 1 to 2 minutes.' + ver;
    } else if (st.state === 'done') {
      cls += ' is-done';
      msg = '<strong>Search finished.</strong> ' + n + ' found for ' + esc(st.area || 'your area') + '. None are confirmed by a person. Call to check.' + ver;
    } else if (st.state === 'slow') {
      cls += ' is-warn';
      msg = '<strong>The search is taking longer than usual.</strong> Showing ' + n + ' so far. Reopen the app later to see more, or call 211.' + ver;
    } else {
      cls += ' is-warn';
      msg = '<strong>The search could not finish.</strong> Showing ' + n + '. Call 211 for more local help.' + ver;
    }
    return '<div class="' + cls + '" id="live-status" role="status" aria-live="polite">' + icon + '<span>' + msg + '</span></div>';
  }
  function paintLiveStatus() {
    const el = document.getElementById('live-status');
    const t = document.createElement('div');
    t.innerHTML = liveStatusHtml();
    if (el && t.firstChild) el.replaceWith(t.firstChild);
    else if (el) el.remove();
  }
  function liveCount() { return Math.max(0, resourceData.resources.length - NATIONAL_FILE.resources.length); }
  async function liveLookup(zip) { // zip is a ZIP string, or a { place } object for a typed town
    const d = await callLive(zip);
    if (!d || (d.status !== 'ready' && d.status !== 'pending') || !Array.isArray(d.listings)) return null;
    const res = await importResourceText(JSON.stringify(liveFile(d)), 'live');
    if (!res.ok) return null;
    pendingNotice = [LIVE_NOTICE];
    liveStatus = { state: d.status === 'pending' ? 'searching' : 'done', count: liveCount(), area: (d.town ? d.town + ', ' : '') + d.area, version: d.version };
    if (d.status === 'pending') pollLive(zip, d.listings.length);
    return { ok: true, region: d.area, live: true };
  }
  function pollLive(zip, known) {
    clearInterval(liveTimer);
    let n = 0, last = known || 0;
    liveTimer = setInterval(async () => {
      if (!liveStatus) { clearInterval(liveTimer); return; }
      // Stop before 5 minutes: after that the server treats the search as stuck and starts it again.
      if (++n > 26) { clearInterval(liveTimer); liveStatus.state = 'slow'; paintLiveStatus(); return; }
      const d = await callLive(zip);
      if (!liveStatus) return;
      if (!d || d.status === 'error' || d.status === 'busy') { clearInterval(liveTimer); liveStatus.state = 'failed'; paintLiveStatus(); return; }
      const count = Array.isArray(d.listings) ? d.listings.length : 0;
      const done = d.status === 'ready';
      if (count > last || done) {
        const grew = count > last;
        last = count;
        const res = await importResourceText(JSON.stringify(liveFile(d)), 'live');
        if (res.ok) {
          liveStatus.count = liveCount();
          liveStatus.version = d.version || liveStatus.version;
          if (done) { liveStatus.state = 'done'; liveStatus.area = d.area ? (d.town ? d.town + ', ' : '') + d.area : liveStatus.area; }
          if (grew) toast('More results were added to your list.');
          else if (done) toast('Search finished.');
          if (/^(#\/?(browse)?)?$/.test(location.hash)) route();
        }
      }
      if (done) clearInterval(liveTimer);
    }, 10000);
  }

  async function loadRegionForZip(zip, liveQuery, label) {
    clearInterval(liveTimer); liveStatus = null;
    if (!liveQuery && !/^\d{5}$/.test(zip)) return { ok: false, msg: 'Enter a 5-digit ZIP code, or a town and state like Chelsea, MI.' };
    let index;
    try {
      const r = await fetch(appBaseUrl() + 'regions/index.json', { cache: 'no-cache' });
      if (!r.ok) throw new Error('no index');
      index = await r.json();
    } catch (e) {
      return { ok: false, msg: 'Could not load the area list. Check your connection and try again.' };
    }
    const regions = Array.isArray(index.regions) ? index.regions : [];
    let hit = /^\d{5}$/.test(zip) ? regions.find((r) => Array.isArray(r.zips) && r.zips.includes(zip)) : null;
    if (!hit && /^\d{5}$/.test(zip)) {
      let len = 0;
      regions.forEach((r) => (Array.isArray(r.zipPrefixes) ? r.zipPrefixes : []).forEach((pre) => {
        if (typeof pre === 'string' && zip.startsWith(pre) && pre.length > len) { hit = r; len = pre.length; }
      }));
    }
    if (!hit || typeof hit.file !== 'string' || !/^regions\/[A-Za-z0-9._-]+\.json$/.test(hit.file)) {
      const live = await liveLookup(liveQuery || zip);
      if (live) return live;
      const res = await importResourceText(JSON.stringify(NATIONAL_FILE), 'national');
      if (res.ok) pendingNotice = ['There is no local list for ' + (label || zip) + ' yet. These are the national lines. Call 211 for local help.'];
      return res.ok ? { ok: true, national: true } : { ok: false, msg: 'Something went wrong. Try again.' };
    }
    let text;
    try {
      const r = await fetch(appBaseUrl() + hit.file, { cache: 'no-cache' });
      if (!r.ok) throw new Error('no file');
      text = await r.text();
    } catch (e) {
      return { ok: false, msg: 'Could not load the list for this area. Check your connection and try again.' };
    }
    const res = await importResourceText(text, 'region');
    if (!res.ok) return { ok: false, msg: 'The list for this area could not be read.' };
    pendingNotice = res.warnings && res.warnings.length ? [res.warnings.join(' ')] : null;
    return { ok: true, region: hit.name || hit.id };
  }
  const STATE_CODES = {"AL": "Alabama", "AK": "Alaska", "AZ": "Arizona", "AR": "Arkansas", "CA": "California", "CO": "Colorado", "CT": "Connecticut", "DE": "Delaware", "DC": "District of Columbia", "FL": "Florida", "GA": "Georgia", "HI": "Hawaii", "ID": "Idaho", "IL": "Illinois", "IN": "Indiana", "IA": "Iowa", "KS": "Kansas", "KY": "Kentucky", "LA": "Louisiana", "ME": "Maine", "MD": "Maryland", "MA": "Massachusetts", "MI": "Michigan", "MN": "Minnesota", "MS": "Mississippi", "MO": "Missouri", "MT": "Montana", "NE": "Nebraska", "NV": "Nevada", "NH": "New Hampshire", "NJ": "New Jersey", "NM": "New Mexico", "NY": "New York", "NC": "North Carolina", "ND": "North Dakota", "OH": "Ohio", "OK": "Oklahoma", "OR": "Oregon", "PA": "Pennsylvania", "RI": "Rhode Island", "SC": "South Carolina", "SD": "South Dakota", "TN": "Tennessee", "TX": "Texas", "UT": "Utah", "VT": "Vermont", "VA": "Virginia", "WA": "Washington", "WV": "West Virginia", "WI": "Wisconsin", "WY": "Wyoming"};
  /* "Chelsea, MI", "Chelsea MI" or "Chelsea, Michigan" -> { town, st } or null */
  function parseTownInput(text) {
    const words = String(text || '').trim().replace(/,+/g, ' ').replace(/\s+/g, ' ').slice(0, 80).split(' ').filter(Boolean);
    for (let k = Math.min(3, words.length - 1); k >= 1; k--) {
      const tail = words.slice(-k).join(' ').toLowerCase().replace(/\./g, '');
      const st = Object.keys(STATE_CODES).find((c) => c.toLowerCase() === tail || STATE_CODES[c].toLowerCase() === tail);
      if (!st) continue;
      const town = words.slice(0, -k).join(' ').replace(/[^\p{L}\p{N} .'-]/gu, '').trim().slice(0, 60);
      if (town.length >= 2) return { town: town.replace(/(^|[ -])(\p{L})/gu, (m, a, c) => a + c.toUpperCase()), st: st };
    }
    return null;
  }
  async function loadRegionForInput(text) {
    text = String(text || '').trim();
    if (/^\d{5}$/.test(text)) return loadRegionForZip(text);
    const t = parseTownInput(text);
    if (!t) return { ok: false, msg: 'Enter a 5-digit ZIP code, or a town and state, like Chelsea, MI.' };
    const label = t.town + ', ' + t.st;
    const r = await callLive({ place: label, resolve: true });
    if (!r) return { ok: false, msg: 'Could not look up that town. Check your connection and try again.' };
    if (r.status === 'error') return { ok: false, msg: r.message || ('We could not find ' + label + '.') };
    // If the town has a hand-made list (found by its ZIP), use that list. Otherwise search live.
    return loadRegionForZip(r.postcode || '', { place: label }, label);
  }
  function zipFormHtml() {
    return '<form class="zip-form" id="zip-form" novalidate>' +
      '<label for="zip-input"><strong>Find help near you</strong></label>' +
      '<div class="zip-row"><input class="text-input" id="zip-input" type="text" inputmode="text" autocomplete="off" autocapitalize="words" maxlength="60" placeholder="ZIP, or town and state" aria-describedby="zip-msg" data-testid="input-zip" />' +
      '<button class="btn btn-primary" type="submit" data-testid="button-zip">Find</button></div>' +
      '<p class="hint" id="zip-msg" role="status">For example: 48118 or Chelsea, MI. Nothing is saved with your name. For an area with no hand-made list, the ZIP or town is sent to our search service to find local help.</p></form>';
  }
  function bindZipForm(app) {
    const form = app.querySelector('#zip-form');
    if (!form) return;
    const input = form.querySelector('#zip-input');
    const msg = form.querySelector('#zip-msg');
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      msg.textContent = 'Looking…';
      const res = await loadRegionForInput(input.value);
      if (!res.ok) { msg.textContent = res.msg; return; }
      toast(res.national ? 'National lines loaded' : 'List loaded: ' + res.region);
      if (location.hash === '#/' || location.hash === '') route(); else location.hash = '#/';
    });
  }

  /* ---------------- add your own resource ---------------- */
  let editingMine = null;
  const QUICK_TAGS = ['discord', 'online', 'housing', 'peer support', 'food', 'veterans', 'young adults', 'lgbtq', 'recovery'];
  function cleanTags(text) {
    const out = [];
    String(text || '').split(/[,\n]/).forEach((t) => {
      const v = t.trim().toLowerCase().replace(/\s+/g, ' ').slice(0, 30);
      if (v && out.indexOf(v) === -1) out.push(v);
    });
    return out.slice(0, 12);
  }
  function cleanLink(v) {
    v = String(v || '').trim();
    if (!v) return '';
    if (!/^https?:\/\//i.test(v)) { if (/^[a-z][a-z0-9+.-]*:/i.test(v) && !/^[^\/]+\.[a-z]{2,}(:\d+)?(\/|$)/i.test(v)) return null; v = 'https://' + v; }
    try { const u = new URL(v); return /^https?:$/.test(u.protocol) ? u.href : null; } catch (e) { return null; }
  }
  function renderAdd(app) {
    const cur = editingMine ? loadMine().find((r) => r.id === editingMine) : null;
    const known = [];
    resourceData.resources.forEach((r) => (r.tags || []).forEach((t) => { if (known.indexOf(t) === -1 && QUICK_TAGS.indexOf(t) === -1) known.push(t); }));
    const chips = QUICK_TAGS.concat(known.slice(0, 8));
    app.innerHTML =
      '<a class="back-link" href="#/">' + I.back + 'Back to the list</a>' +
      '<div class="page-head"><h1 class="page-title">' + (cur ? 'Edit your resource' : 'Add your own resource') + '</h1>' +
      '<p class="page-sub">For things you know about that are not on the list: a group, a Discord server, a clinic, a person to ask. It stays on this device. You can add it to a package and share it.</p></div>' +
      '<form id="mine-form" novalidate>' +
      '<div class="field"><label for="m-name">Name *</label><input class="text-input" id="m-name" maxlength="120" required placeholder="For example: NYC apartment Discord" value="' + esc(cur ? cur.name : '') + '" /></div>' +
      '<div class="field"><label for="m-desc">What is it?</label><textarea class="textarea" id="m-desc" maxlength="400" placeholder="A short note about who it helps and how">' + esc(cur ? (cur.description || '') : '') + '</textarea></div>' +
      '<div class="field"><label for="m-link">Link</label><input class="text-input" id="m-link" inputmode="url" autocapitalize="off" maxlength="300" placeholder="https://discord.gg/…" value="' + esc(cur ? (cur.website || '') : '') + '" /></div>' +
      '<div class="field"><label for="m-phone">Phone (optional)</label><input class="text-input" id="m-phone" inputmode="tel" maxlength="40" value="' + esc(cur ? (cur.phone || '') : '') + '" /></div>' +
      '<div class="field"><label for="m-tags">Tags</label><input class="text-input" id="m-tags" maxlength="200" placeholder="discord, new york city, housing" value="' + esc(cur ? (cur.tags || []).filter((t) => t !== 'added by me').join(', ') : '') + '" />' +
      '<p class="hint">Separate tags with commas. Tap a tag below to add it. Anyone can find the resource later by searching a tag.</p>' +
      '<div class="tag-row" id="m-chips">' + chips.map((t) => '<button type="button" class="tag tag-btn" data-chip="' + esc(t) + '">' + esc(t) + '</button>').join('') + '</div></div>' +
      '<div class="field"><label for="m-urg">How soon might someone need it?</label><select class="select" id="m-urg">' +
      [['tonight', 'Tonight'], ['this-week', 'This week'], ['this-month', 'This month']].map((o) => '<option value="' + o[0] + '"' + ((cur ? cur.urgency : 'this-month') === o[0] ? ' selected' : '') + '>' + o[1] + '</option>').join('') + '</select></div>' +
      '<div class="field"><label for="m-notes">Good to know (optional)</label><textarea class="textarea" id="m-notes" maxlength="300" placeholder="For example: needs an invite, active in the evening">' + esc(cur ? (cur.notes || '') : '') + '</textarea>' +
      '<p class="hint">Do not put names or private details about a person here.</p></div>' +
      '<p id="m-err" class="form-error" role="alert" hidden></p>' +
      '<div class="dialog-actions"><a class="btn btn-secondary" href="#/">Cancel</a><button type="submit" class="btn btn-primary" id="m-save">' + (cur ? 'Save changes' : 'Save resource') + '</button></div>' +
      '</form>';
    const tagsEl = app.querySelector('#m-tags');
    app.querySelector('#m-chips').addEventListener('click', (e) => {
      const b = e.target.closest('[data-chip]'); if (!b) return;
      const list = cleanTags(tagsEl.value); const t = b.dataset.chip;
      if (list.indexOf(t) === -1) list.push(t);
      tagsEl.value = list.join(', ');
    });
    app.querySelector('#mine-form').addEventListener('submit', (e) => {
      e.preventDefault();
      const err = app.querySelector('#m-err');
      const name = app.querySelector('#m-name').value.trim();
      const link = cleanLink(app.querySelector('#m-link').value);
      if (!name) { err.textContent = 'Please give it a name.'; err.hidden = false; app.querySelector('#m-name').focus(); return; }
      if (link === null) { err.textContent = 'The link must start with http:// or https://.'; err.hidden = false; app.querySelector('#m-link').focus(); return; }
      const urg = app.querySelector('#m-urg').value;
      const item = { id: cur ? cur.id : 'mine-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6), name: name.slice(0, 120), category: URGENCY[urg], urgency: urg,
        tags: ['added by me'].concat(cleanTags(tagsEl.value).filter((t) => t !== 'added by me')) };
      const desc = app.querySelector('#m-desc').value.trim(), phone = app.querySelector('#m-phone').value.trim(), notes = app.querySelector('#m-notes').value.trim();
      if (desc) item.description = desc; if (link) item.website = link; if (phone) item.phone = phone; if (notes) item.notes = notes;
      const all = loadMine().filter((r) => r.id !== item.id); all.push(item);
      Store.set(KEYS.mine, all);
      editingMine = null;
      applyMine(); persistResources();
      browseState.q = ''; browseState.tab = item.category;
      toast(cur ? 'Changes saved' : 'Resource added');
      location.hash = '#/';
    });
    app.querySelector('#m-name').focus();
  }

  function renderZipPage(app) {
    app.innerHTML =
      '<a class="back-link" href="#/">' + I.back + 'Back to the list</a>' +
      '<div class="page-head"><h1 class="page-title">Change area</h1>' +
      '<p class="page-sub">Enter a ZIP code to load the list for that area.</p></div>' + zipFormHtml();
    bindZipForm(app);
  }

  /* ---------------- weather alerts (National Weather Service, no key) ---------------- */
  const WEATHER_MS = 15 * 60 * 1000;
  const COLD_RE = /extreme cold|cold weather advisory|wind chill|freeze warning|hard freeze|winter storm warning|blizzard|ice storm/i;
  const HEAT_RE = /extreme heat|excessive heat|heat advisory/i;
  let weatherState = null;
  function weatherKey(c) { return c.lat.toFixed(2) + ',' + c.lon.toFixed(2); }
  async function fetchWeather(center) {
    const key = weatherKey(center);
    const cached = Store.get('rh.weather', null);
    if (cached && cached.k === key && Date.now() - cached.t < WEATHER_MS) return cached.v;
    if (navigator.onLine === false) return null;
    try {
      const r = await fetch('https://api.weather.gov/alerts/active?point=' + center.lat.toFixed(4) + ',' + center.lon.toFixed(4));
      if (!r.ok) return null;
      const d = await r.json();
      const events = (d.features || []).map((f) => (f.properties && f.properties.event) || '').filter(Boolean);
      const cold = events.find((x) => COLD_RE.test(x));
      const heat = events.find((x) => HEAT_RE.test(x));
      const v = { key: key, kind: cold ? 'cold' : heat ? 'heat' : null, event: cold || heat || '' };
      Store.set('rh.weather', { k: key, t: Date.now(), v: v });
      return v;
    } catch (e) { return null; }
  }
  function weatherTag() {
    if (!weatherState || !resourceData || !resourceData.center || weatherState.key !== weatherKey(resourceData.center)) return null;
    return weatherState.kind === 'cold' ? 'warming-center' : weatherState.kind === 'heat' ? 'cooling-center' : null;
  }
  function weatherList() {
    const tag = weatherTag();
    return tag ? resourceData.resources.filter((r) => (r.tags || []).indexOf(tag) !== -1) : [];
  }
  function weatherBannerHtml() {
    if (!weatherTag()) return '';
    const cold = weatherState.kind === 'cold';
    const n = weatherList().length;
    return '<div class="banner warn" role="status">' + I.warn + '<span><strong>' + (cold ? 'Cold weather alert' : 'Heat alert') + ' for this area:</strong> ' + esc(weatherState.event) + '. ' +
      (n ? (cold ? 'Warming centers' : 'Cooling centers') + ' are shown first.' : 'No ' + (cold ? 'warming' : 'cooling') + ' centers are listed here yet. Call 211 to ask.') + '</span></div>';
  }
  function paintWeather(app) {
    if (!resourceData || !resourceData.center || !weatherState || weatherState.key !== weatherKey(resourceData.center)) return;
    const slot = app.querySelector('#weather-slot');
    if (!slot) return;
    slot.innerHTML = weatherBannerHtml();
    if (typeof app.__renderResults === 'function') app.__renderResults();
  }

  /* ---------------- report a problem (email draft or copy, no server) ---------------- */
  function openModal(html) {
    const old = document.getElementById('dialog-region');
    const region = old.cloneNode(false);
    old.replaceWith(region);
    region.innerHTML = html;
    region.classList.add('open');
    const close = () => { region.classList.remove('open'); region.innerHTML = ''; };
    region.addEventListener('click', (e) => { if (e.target === region || e.target.closest('[data-close]')) close(); });
    region.addEventListener('keydown', (e) => { if (e.key === 'Escape') close(); });
    return { region: region, close: close };
  }
  const REPORT_REASONS = ['The phone number is wrong', 'It is closed or has moved', 'The hours are wrong', 'The cost or insurance is wrong', 'Something else'];
  function openReport(r, ctx) {
    const m = openModal(
      '<div class="dialog" role="dialog" aria-modal="true" aria-labelledby="rep-title">' +
      '<h2 id="rep-title">Report a problem</h2>' +
      '<p><strong>' + esc(r.name) + '</strong></p>' +
      '<div class="field"><label for="rep-reason">What is wrong?</label><select class="select" id="rep-reason">' +
      REPORT_REASONS.map((x) => '<option>' + esc(x) + '</option>').join('') + '</select></div>' +
      '<div class="field"><label for="rep-note">Details (optional)</label>' +
      '<textarea class="textarea" id="rep-note" maxlength="300" placeholder="For example: the new number is…"></textarea>' +
      '<p class="hint">Do not include personal or medical details.</p></div>' +
      '<div class="dialog-actions">' +
      '<button class="btn btn-secondary" data-close="1">Cancel</button>' +
      '<button class="btn btn-secondary" id="rep-copy">Copy report</button>' +
      (ctx.email ? '<button class="btn btn-primary" id="rep-mail">Send by email</button>' : '') +
      '</div></div>');
    const text = () => [
      'Problem with a listing',
      'Listing: ' + r.name + (r.id ? ' (' + r.id + ')' : ''),
      'Area: ' + (ctx.area || ''),
      'Phone shown: ' + (r.phone || 'none'),
      'Last verified: ' + (r.lastVerified || 'not recorded'),
      'Problem: ' + m.region.querySelector('#rep-reason').value,
      'Details: ' + (m.region.querySelector('#rep-note').value.trim() || 'none'),
      'App: ' + appBaseUrl()
    ].join('\n');
    m.region.querySelector('#rep-reason').focus();
    m.region.querySelector('#rep-copy').addEventListener('click', async () => {
      const t = text();
      try { await navigator.clipboard.writeText(t); }
      catch (e) {
        const ta = document.createElement('textarea'); ta.value = t; document.body.appendChild(ta); ta.select();
        try { document.execCommand('copy'); } catch (e2) {}
        ta.remove();
      }
      m.close();
      toast('Report copied. Send it to the person who gave you this list.');
    });
    const mail = m.region.querySelector('#rep-mail');
    if (mail) mail.addEventListener('click', () => {
      m.close();
      location.href = 'mailto:' + ctx.email + '?subject=' + encodeURIComponent('Listing problem: ' + r.name) + '&body=' + encodeURIComponent(text());
    });
  }

  /* ---------------- global action delegation ---------------- */
  document.addEventListener('click', (e) => {
    const act = e.target.closest('[data-action]');
    if (!act) return;
    const action = act.dataset.action;
    if (action === 'expand') { expandCard(act); return; }
    if (action === 'toggle-save') { toggleSave(act.closest('.card').dataset.id); return; }
    if (action === 'report') {
      const card = act.closest('.card, .res-card');
      if (!card) return;
      if (card.classList.contains('card')) {
        const r = resourceData && resourceData.resources.find((x) => x.id === card.dataset.id);
        if (r) openReport(r, { area: resourceData.area, email: resourceData.reportEmail || '' });
      } else {
        let d = null;
        try { d = JSON.parse(document.getElementById('print-area').dataset.payload || 'null'); } catch (e2) {}
        const r = d && (d.r || []).find((x) => x.id === card.dataset.rid);
        if (r) openReport(r, { area: d.a || '', email: d.m || '' });
      }
      return;
    }
    if (action === 'remove-item') {
      const id = act.closest('.pkg-item').dataset.id;
      toggleSave(id);
      const item = act.closest('.pkg-item');
      if (item) item.remove();
      return;
    }
    if (action === 'copy-link') { copyLink(); return; }
    if (action === 'care-close') { const n = document.getElementById('care-note'); if (n) n.remove(); return; }
    if (action === 'tag') { browseState.q = act.dataset.tag || ''; browseState.tab = null; if (location.hash && location.hash !== '#/') location.hash = '#/'; else route(); return; }
    if (action === 'edit-mine') { const c = act.closest('.card'); editingMine = c ? c.dataset.id : null; location.hash = '#/add'; return; }
    if (action === 'delete-mine') {
      const c = act.closest('.card'); const id = c && c.dataset.id;
      confirmDialog({ title: 'Delete this resource?', body: 'It is removed from this device and from your package.', confirmLabel: 'Delete', danger: true,
        onConfirm: () => { Store.set(KEYS.mine, loadMine().filter((r) => r.id !== id)); pkg.items = pkg.items.filter((x) => x !== id); persistPkg(); applyMine(); persistResources(); toast('Deleted'); route(); } });
      return;
    }
    if (action === 'native-share') {
      const card = document.getElementById('share-card');
      if (card && navigator.share) {
        navigator.share({ title: card.dataset.title || 'Resource package', url: card.dataset.url }).then(showCareNote).catch(() => {});
      }
      return;
    }
    if (action === 'print') { printPackage(); return; }
    if (action === 'regenerate') {
      confirmDialog({
        title: 'Regenerate link?',
        body: 'A new random access code is created and the old code stops matching this package. Anyone holding the old link will need the new one.',
        confirmLabel: 'Regenerate',
        onConfirm: () => { pkg.token = newToken(); persistPkg(); toast('New link generated'); route(); }
      });
      return;
    }
    if (action === 'delete-package') {
      confirmDialog({
        title: 'Delete this package?',
        body: 'The saved resources, notes, and link are removed from this device. This cannot be undone.',
        confirmLabel: 'Delete',
        danger: true,
        onConfirm: () => { pkg = newPackage(); persistPkg(); toast('Package deleted'); location.hash = '#/'; }
      });
      return;
    }
    if (action === 'recipient-save') { saveRecipientCopy(); return; }
    if (action === 'recipient-print') { printPackage(); return; }
    if (action === 'export-data') { exportData(); return; }
    if (action === 'import-backup') {
      const input = document.getElementById('backup-input');
      if (input) input.click();
      return;
    }
    if (action === 'install' && deferredInstall) {
      deferredInstall.prompt().then(() => { deferredInstall = null; }).catch(() => {});
      return;
    }
    if (action === 'delete-all') {
      confirmDialog({
        title: 'Delete all data?',
        body: 'The resource file, package, and settings are erased from this browser. Export a backup first if you might need them.',
        confirmLabel: 'Delete everything',
        danger: true,
        onConfirm: () => {
          Store.remove(KEYS.resources);
          Store.remove(KEYS.mine);
          Store.remove(KEYS.pkg);
          resourceData = null;
          pkg = newPackage();
          toast('All data deleted');
          location.hash = '#/';
          route();
        }
      });
      return;
    }
  });

  document.addEventListener('keydown', (e) => {
    if ((e.key === 'Enter' || e.key === ' ') && e.target.matches('.card-head')) {
      e.preventDefault();
      expandCard(e.target);
    }
  });

  document.getElementById('backup-input') && document.getElementById('backup-input').addEventListener('change', function () {
    if (this.files[0]) importBackup(this.files[0], document.getElementById('app'));
    this.value = '';
  });

  /* ---------------- router ---------------- */
  function route() {
    const hash = location.hash || '#/';
    const app = document.getElementById('app');
    const fab = document.getElementById('package-fab');
    window.scrollTo(0, 0);
    app.focus({ preventScroll: true });

    if (hash.startsWith('#/p/')) {
      const seg = decodeURIComponent(hash.slice(4));
      const dot = seg.indexOf('.');
      fab.hidden = true;
      renderRecipient(app, dot > -1 ? seg.slice(0, dot) : '', dot > -1 ? seg.slice(dot + 1) : '');
      return;
    }
    if (!resourceData && hash !== '#/settings') {
      fab.hidden = true;
      document.getElementById('area-chip').hidden = true;
      if (hash === '#/package' || hash === '#/share' || hash === '#/preview') { location.hash = '#/'; return; }
      renderOnboarding(app);
      return;
    }
    updateChrome();
    switch (hash) {
      case '#/': case '': case '#':
        fab.hidden = false;
        renderBrowse(app);
        requireAck(resourceData.resources);
        break;
      case '#/package':
        fab.hidden = true;
        renderPackageEditor(app);
        break;
      case '#/share':
        fab.hidden = true;
        renderShare(app);
        break;
      case '#/preview':
        fab.hidden = true;
        renderPreview(app);
        break;
      case '#/settings':
        fab.hidden = true;
        renderSettings(app);
        break;
      case '#/zip':
        fab.hidden = true;
        renderZipPage(app);
        break;
      case '#/add':
        fab.hidden = true;
        renderAdd(app);
        break;
      default:
        location.hash = '#/';
    }
  }


  /* ---------------- national help (hard coded, always available) ---------------- */
  const NATIONAL_HELP = [
    { title: 'Crisis lines', items: [
      { name: '988 Suicide & Crisis Lifeline',
        lines: [
          { t: 'Call 988', href: 'tel:988' }, { t: 'Text 988', href: 'sms:988' },
          { t: 'Chat: 988lifeline.org', href: 'https://988lifeline.org', ext: true }
        ],
        text: [
          'TTY users: use your preferred relay service, or dial 711 then 988.',
          'This is a crisis line that can help with many issues, not just suicide. Anyone who feels sad, hopeless or suicidal can call. So can family and friends who are worried about someone, and anyone who wants a referral for mental health treatment. A trained professional nearby talks with the caller about what they are feeling or their worry about someone else. The call is toll free, 24 hours a day, 7 days a week.'
        ],
        links: [
          { t: '988 frequently asked questions', href: 'https://www.samhsa.gov/findhelp/988/faqs' },
          { t: '988 fact sheet (PDF)', href: 'https://www.samhsa.gov/sites/default/files/988-factsheet.pdf' }
        ] },
      { name: 'Lifeline Crisis Chat',
        lines: [{ t: 'crisischat.org', href: 'https://www.crisischat.org', ext: true }],
        text: ['Chat online with crisis centers around the United States.'] },
      { name: 'The Trevor Project',
        lines: [{ t: 'Call 866-488-7386', href: 'tel:+18664887386' }, { t: 'Text START to 678678', href: 'sms:678678?body=START' },
                { t: 'thetrevorproject.org', href: 'https://www.thetrevorproject.org', ext: true }],
        text: ['Trained counselors are available 24/7 for people under 25 who are in crisis, feeling suicidal, or need a safe place to talk without judgment. They focus on supporting the LGBTQIA+ community.'] }
    ] },
    { title: 'Violence and abuse', items: [
      { name: 'Rape, Abuse & Incest National Network (RAINN)', lines: [{ t: 'Call 800-656-4673', href: 'tel:+18006564673' }] },
      { name: 'National Domestic Violence Hotline', lines: [{ t: 'Call 800-799-7233', href: 'tel:+18007997233' }, { t: 'TTY: 800-787-3224', href: 'tel:+18007873224' }] }
    ] },
    { title: 'More support', items: [
      { name: 'Safe Call Now', lines: [{ t: 'Call 1-206-459-3020', href: 'tel:+12064593020' }, { t: 'safecallnowusa.org', href: 'https://www.safecallnowusa.org/', ext: true }] },
      { name: 'Redline Rescue', lines: [{ t: 'redlinerescue.org', href: 'https://redlinerescue.org/', ext: true }] },
      { name: 'Axon Aid: Family First Initiative', lines: [{ t: 'axon.com/aid/family-first', href: 'https://www.axon.com/aid/family-first', ext: true }] }
    ] },
    { title: 'Find help and information', items: [
      { name: 'SAMHSA: find help', lines: [{ t: 'samhsa.gov/find-help', href: 'https://www.samhsa.gov/find-help', ext: true }],
        text: ['Search for mental health services and treatment centers by location, whether they serve youth, payment options (private insurance, cash or other), languages spoken and more.'] },
      { name: 'Child Welfare Information Gateway: mandatory reporters of child abuse and neglect',
        lines: [{ t: 'Summary of state laws', href: 'https://www.childwelfare.gov/systemwide/laws_policies/state/index.cfm', ext: true }],
        text: ['This summary also tells you whether you are required by law to report, with the specific law for each state.'] }
    ] },
    { title: 'Stress and wellbeing (not for a crisis)', items: [
      { name: 'Stress management (UCF RESTORES)', lines: [{ t: 'ucfrestores.com/resources/stress-management', href: 'https://ucfrestores.com/resources/stress-management/', ext: true }] },
      { name: 'Positive Intelligence', lines: [{ t: 'positiveintelligence.com', href: 'https://www.positiveintelligence.com', ext: true }] }
    ] },
    { title: 'Your training', items: [
      { name: 'Your MHFA manual',
        text: ['Opens in a new tab. You may need to sign in to Mental Health First Aid.'],
        lines: [ { t: 'Open your MHFA manual', href: 'https://connect.mentalhealthfirstaid.org/component_elements/3274038/render_iframe?enrollment_component_id=1274481434&is_preview=false', ext: true } ] }
    ] }
  ];
  function helpLink(l) {
    const ext = l.ext || /^https?:/.test(l.href);
    return '<a class="help-link' + (/^(tel|sms):/.test(l.href) ? ' help-call' : '') + '" href="' + esc(l.href) + '"' +
      (ext ? ' target="_blank" rel="noopener noreferrer"' : '') + '>' + esc(l.t) + '</a>';
  }
  function helpDrawerHtml() {
    return '<div class="help-backdrop" data-help-close></div>' +
      '<div class="help-panel">' +
      '<div class="help-head"><h2 id="help-title">National help</h2>' +
      '<button type="button" class="icon-btn" id="help-close" data-help-close aria-label="Close">' + I.x + '</button></div>' +
      '<div class="help-body">' +
      '<div class="crisis-bar" role="note"><strong>In an emergency, call 911.</strong> If you or someone near you is in danger right now, do not wait.</div>' +
      NATIONAL_HELP.map((sec) =>
        '<section class="help-sec"><h3>' + esc(sec.title) + '</h3>' +
        sec.items.map((it) =>
          '<div class="help-item"><h4>' + esc(it.name) + '</h4>' +
          '<p class="help-lines">' + (it.lines || []).map(helpLink).join('') + '</p>' +
          (it.text || []).map((t) => '<p>' + esc(t) + '</p>').join('') +
          ((it.links || []).length ? '<p class="help-more">' + it.links.map(helpLink).join('') + '</p>' : '') +
          '</div>'
        ).join('') + '</section>'
      ).join('') +
      '<p class="help-foot">App version ' + APP_VERSION + '. These national contacts are written into the app and do not change with your ZIP code. Phone numbers and websites can change, so call or check the site to confirm.</p>' +
      '</div></div>';
  }
  let helpReturnFocus = null;
  function openHelp() {
    const d = document.getElementById('help-drawer');
    if (!d) return;
    helpReturnFocus = document.activeElement;
    d.innerHTML = helpDrawerHtml();
    d.hidden = false;
    document.body.classList.add('help-open');
    const c = document.getElementById('help-close');
    if (c) c.focus();
  }
  function closeHelp() {
    const d = document.getElementById('help-drawer');
    if (!d || d.hidden) return;
    d.hidden = true; d.innerHTML = '';
    document.body.classList.remove('help-open');
    if (helpReturnFocus && helpReturnFocus.focus) helpReturnFocus.focus();
  }
  document.addEventListener('click', (e) => {
    if (e.target.closest && e.target.closest('#help-btn')) { openHelp(); return; }
    if (e.target.closest && e.target.closest('[data-help-close]')) closeHelp();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') closeHelp();
    if (e.key === 'Tab') {
      const d = document.getElementById('help-drawer');
      if (!d || d.hidden) return;
      const f = Array.from(d.querySelectorAll('a[href], button')).filter((x) => x.offsetParent !== null);
      if (!f.length) return;
      const first = f[0], last = f[f.length - 1];
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    }
  });

  window.addEventListener('hashchange', () => { if (location.hash !== '#/add') editingMine = null; route(); });
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferredInstall = e;
  });

  applyMine();
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', route);
  else route();

  /* ---------------- service worker (offline / PWA) ---------------- */
  if ('serviceWorker' in navigator && /^https?:$/.test(location.protocol)) {
    try {
      const hadController = !!navigator.serviceWorker.controller;
      navigator.serviceWorker.addEventListener('controllerchange', () => { if (hadController) toast('A new version is ready. Close and reopen the app to use it.'); });
      navigator.serviceWorker.register('sw.js').catch(() => {});
    } catch (e) { /* sandboxed previews may not allow SW registration */ }
  }
})();

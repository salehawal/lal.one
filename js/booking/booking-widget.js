/*********************************************************************
 * LAL one-screen booking widget
 * ------------------------------------------------------------------
 * Everything on ONE card: meeting type, date, time, details, confirm.
 * The first available date is pre-selected, so times show immediately.
 *
 * Use (any page):
 *   <div id="gmeet-booking-widget"></div>
 *   <script src="https://salehawal.github.io/lal/js/booking/booking-widget.js"></script>
 *
 * or load it only when scrolled near (what the theme does; main.js loads it):
 *   <div id="gmeet-booking-widget" data-src="https://.../booking-widget.js"></div>
 *
 * Talks to the same Apps Script web app as before:
 *   GET  ?action=getAll   -> types + full availability (one call)
 *   POST {action:'book', typeId, startISO, name, email, phone}
 *********************************************************************/
(function () {
  'use strict';
  if (window.__lalBookingLoaded) return;
  window.__lalBookingLoaded = true;

  var WEB_APP_URL = 'https://script.google.com/macros/s/AKfycbz5IXBgn1uyeBXlgsqaeYc7goK1EOSE43jl4npQfm3s27xL02vDoTweig-u8xiAKAu3fg/exec';
  var CONTAINER_ID = 'gmeet-booking-widget';

  function init() {
    var root = document.getElementById(CONTAINER_ID);
    if (!root) return;
    var api = root.getAttribute('data-api') || WEB_APP_URL;
    var uiLang = /^ar/i.test(navigator.language || '') ? 'ar' : 'en';
    var localTz = '';
    try { localTz = Intl.DateTimeFormat().resolvedOptions().timeZone || ''; } catch (e) {}

    var S = { types: [], avail: {}, today: '', last: '', typeId: '', dateKey: '', slotISO: '', year: 0, month: 0, busy: false, rate: 0, country: 'XX' };

    /* ---------- helpers ---------- */
    function esc(s) {
      return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
        return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
      });
    }
    function bi(en, ar) {
      return '<bdi dir="ltr" lang="en">' + esc(en) + '</bdi> | <bdi class="gmb-ar" dir="rtl" lang="ar">' + esc(ar) + '</bdi>';
    }
    function pad(n) { return (n < 10 ? '0' : '') + n; }
    function key(y, m, d) { return y + '-' + pad(m + 1) + '-' + pad(d); }
    function parseKey(k) { var p = k.split('-'); return new Date(+p[0], +p[1] - 1, +p[2]); }
    function fmt(d, opts) { try { return d.toLocaleDateString(uiLang, opts); } catch (e) { return d.toDateString(); } }
    function squash(s) { return String(s).replace(/\s/g, '').toLowerCase(); }
    function localTime(iso) {
      try { return new Date(iso).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }); }
      catch (e) { return ''; }
    }
    function slotsFor(typeId, dateKey) { return ((S.avail[typeId] || {})[dateKey]) || []; }
    function firstDate(typeId) {
      var ks = Object.keys(S.avail[typeId] || {}).sort();
      return ks.length ? ks[0] : '';
    }
    function typeById(id) { return S.types.filter(function (t) { return t.id === id; })[0]; }

    function getJSON(url) {
      return fetch(url).then(function (r) { return r.json(); });
    }
    function postJSON(url, body) {
      return fetch(url, {
        method: 'POST',
        keepalive: true, // the booking still reaches the server if the visitor leaves the page
        headers: { 'Content-Type': 'text/plain;charset=utf-8' }, // avoids CORS preflight on Apps Script
        body: JSON.stringify(body)
      }).then(function (r) { return r.json(); });
    }

    // Titles are written "عربي | English": isolate each side so the two directions never mix
    function pair(text) {
      var p = String(text).split('|');
      if (p.length !== 2) return esc(text);
      var ar = /[\u0600-\u06FF]/.test(p[0]) ? 0 : 1;
      return '<bdi dir="ltr" lang="en">' + esc(p[1 - ar].trim()) + '</bdi> | <bdi dir="rtl" lang="ar">' + esc(p[ar].trim()) + '</bdi>';
    }
    // Country from the visitor's IP; the device time zone is used only if both lookups fail
    function detectCountry() {
      function ask(url) {
        return Promise.race([
          getJSON(url).then(function (r) { if (!r || !r.country) throw new Error('no country'); return r.country; }),
          new Promise(function (ok, no) { setTimeout(no, 3000); })
        ]);
      }
      return ask('https://api.country.is/')
        .catch(function () { return ask('https://get.geojs.io/v1/ip/country.json'); })
        .catch(function () { return localTz === 'Africa/Cairo' ? 'EG' : 'XX'; })
        .then(function (c) { S.country = c === 'EG' ? 'EG' : 'XX'; });
    }

    function priceText(t) {
      var usd = S.country === 'EG' ? t.priceUsdEg : t.priceUsd;
      if (usd == null) return '';
      if (!usd) return pair('مجانًا | Free');
      if (S.country === 'EG') return S.rate ? Math.round(usd * S.rate) + ' EGP' : ''; // never show $ in Egypt
      return usd + '$';
    }

    /* ---------- styles ---------- */
    function injectStyles() {
      if (document.getElementById('gmb-styles')) return;
      var css = [
        '.gmb{font-family:inherit;color:#0f172a;background:#fff;border:1px solid #e8edf6;border-radius:1.15rem;box-shadow:0 18px 40px -26px rgba(15,23,42,.25);padding:1.4rem;max-width:960px;margin:0 auto;text-align:start}',
        '.gmb *{box-sizing:border-box}',
        '.gmb-ar{color:#2563eb;font-weight:500;margin-inline-start:.35em}',
        '.gmb-h{font-size:.78rem;font-weight:700;letter-spacing:.12em;text-transform:uppercase;color:#64748b;margin:0 0 .6rem}',
        '.gmb-types{display:flex;flex-wrap:wrap;gap:.6rem;margin-bottom:.4rem}',
        '.gmb-type{flex:1 1 220px;text-align:start;font:inherit;cursor:pointer;background:#f8fafc;border:1.5px solid #e2e8f0;border-radius:.9rem;padding:.7rem .95rem;color:#0f172a;transition:border-color .2s,background .2s,box-shadow .2s}',
        '.gmb-type:hover{border-color:#93b4f5}',
        '.gmb-type[aria-checked="true"]{border-color:#2563eb;background:#eef2ff;box-shadow:0 0 0 3px rgba(37,99,235,.12)}',
        '.gmb-type b{display:block;font-size:.95rem;line-height:1.35}',
        '.gmb-type span{display:block;font-size:.78rem;color:#64748b;margin-top:.1rem}',
        '.gmb-type span.gmb-price{font-size:1.3rem;font-weight:800;color:#c62828;margin-top:.45rem}',
        // price sits on the right of the card, level with the title and duration
        '.gmb-type{display:grid;grid-template-columns:1fr auto;column-gap:.8rem;align-content:center;align-items:center}',
        '.gmb-type b,.gmb-type span{grid-column:1}',
        '.gmb-type span.gmb-price{grid-column:2;grid-row:1 / span 2;justify-self:end;text-align:right;margin:0;white-space:nowrap}',
        '.gmb-desc{margin:.2rem 0 1.1rem;font-size:.88rem;color:#475569}',
        '.gmb-grid{display:grid;grid-template-columns:minmax(0,1.1fr) minmax(0,1fr);gap:1.4rem;margin-bottom:1.2rem}',
        '.gmb-cal-head{display:flex;align-items:center;justify-content:space-between;margin-bottom:.5rem}',
        '.gmb-cal-head strong{font-size:1rem}',
        '.gmb-nav{width:2.75rem;height:2.75rem;border-radius:50%;border:1px solid #e2e8f0;background:#fff;cursor:pointer;font:inherit;font-size:1.1rem;line-height:1;color:#334155}',
        '.gmb-nav:hover:not(:disabled){border-color:#2563eb;color:#2563eb}',
        '.gmb-nav:disabled{opacity:.35;cursor:default}',
        '.gmb-wd,.gmb-days{display:grid;grid-template-columns:repeat(7,1fr);gap:.25rem;text-align:center}',
        '.gmb-wd{font-size:.72rem;color:#94a3b8;margin-bottom:.25rem}',
        '.gmb-day{height:2.75rem;display:flex;align-items:center;justify-content:center;border:0;border-radius:.7rem;background:transparent;font:inherit;font-size:.9rem;color:#cbd5e1;cursor:default}',
        '.gmb-day.on{color:#0f172a;background:#eef2ff;font-weight:600;cursor:pointer}',
        '.gmb-day.on:hover{background:#dbe6ff}',
        '.gmb-day.sel{background:#2563eb;color:#fff}',
        '.gmb-day.today{box-shadow:inset 0 0 0 1.5px #93b4f5}',
        '.gmb-slots{display:grid;grid-template-columns:repeat(auto-fill,minmax(104px,1fr));gap:.5rem;align-content:start}',
        '.gmb-slot{font:inherit;cursor:pointer;border:1.5px solid #dbe4f5;background:#fff;border-radius:.8rem;padding:.55rem .4rem;text-align:center;color:#0f172a;transition:border-color .2s,background .2s}',
        '.gmb-slot:hover{border-color:#2563eb}',
        '.gmb-slot[aria-pressed="true"]{background:#2563eb;border-color:#2563eb;color:#fff}',
        '.gmb-slot b{display:block;font-size:.92rem;font-weight:600}',
        '.gmb-slot small{display:block;font-size:.75rem;opacity:.75;margin-top:.1rem}',
        '.gmb-tz{font-size:.76rem;color:#64748b;margin:.7rem 0 0}',
        '.gmb-empty{color:#64748b;font-size:.9rem;padding:1rem 0}',
        '.gmb-sum{background:#f4f7ff;border-radius:.9rem;padding:.7rem 1rem;font-size:.92rem;margin-bottom:.9rem;min-height:2.6rem;display:flex;align-items:center}',
        '.gmb-sum.dim{color:#64748b}',
        '.gmb-form{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:.7rem}',
        '.gmb-form label{display:block;font-size:.76rem;font-weight:600;color:#475569;margin-bottom:.25rem}',
        '.gmb-form input,.gmb-form select{width:100%;font:inherit;font-size:16px;padding:.7rem .9rem;border:1.5px solid #dbe4f5;border-radius:.8rem;outline:none;background:#fff;color:#0f172a}',
        '.gmb-form input:focus{border-color:#2563eb;box-shadow:0 0 0 3px rgba(37,99,235,.14)}',
        '.gmb-hp{position:absolute!important;left:-9999px!important;width:1px;height:1px;overflow:hidden}',
        '.gmb-submit{grid-column:1/-1;margin-top:.3rem;font:inherit;font-size:1rem;font-weight:600;cursor:pointer;border:0;border-radius:999px;background:#2563eb;color:#fff;padding:.9rem 1.6rem;transition:background .2s,transform .2s,opacity .2s}',
        '.gmb-submit:hover:not(:disabled){background:#1d4ed8;transform:translateY(-1px)}',
        '.gmb-submit:disabled{opacity:.45;cursor:not-allowed}',
        '.gmb-submit .gmb-ar{color:#fff;opacity:.9}',
        '.gmb-msg{min-height:1.2rem;margin:.7rem 0 0;font-size:.88rem;color:#b91c1c}',
        '.gmb-load,.gmb-done{text-align:center;padding:2.4rem 1rem;color:#475569}',
        '.gmb-done h3{margin:.4rem 0;font-size:1.4rem;color:#0f172a}',
        '.gmb-done p{margin:.4rem 0}',
        '.gmb a.gmb-link,.gmb a.gmb-link:visited,.gmb a.gmb-link:hover{display:inline-block;margin-top:.6rem;background:#2563eb;color:#fff !important;text-decoration:none;font-weight:600;border-radius:999px;padding:.8rem 1.5rem}',
        '.gmb a.gmb-link bdi,.gmb a.gmb-link:visited bdi{color:#fff !important}',
        '.gmb-link{display:inline-block;margin-top:.8rem;padding:.8rem 1.6rem;border-radius:999px;background:#2563eb;color:#fff;text-decoration:none;font-weight:600}',
        '.gmb-retry{margin-top:.8rem;font:inherit;cursor:pointer;color:#2563eb;background:none;border:0;text-decoration:underline}',
        '.gmb-dots span{display:inline-block;width:9px;height:9px;margin:0 3px;border-radius:50%;background:#2563eb;animation:gmbB 1.1s infinite ease-in-out}',
        '.gmb-dots span:nth-child(2){animation-delay:.15s}.gmb-dots span:nth-child(3){animation-delay:.3s}',
        '@keyframes gmbB{0%,80%,100%{transform:scale(.5);opacity:.4}40%{transform:scale(1);opacity:1}}',
        '.gmb button:focus-visible{outline:2px solid #2563eb;outline-offset:2px}',
        '@media (max-width:720px){.gmb{padding:1rem}.gmb-grid{grid-template-columns:1fr}.gmb-form{grid-template-columns:1fr}}',
        '@media (prefers-reduced-motion:reduce){.gmb-dots span{animation:none}.gmb-submit,.gmb-type,.gmb-slot{transition:none}}'
      ].join('\n');
      var st = document.createElement('style');
      st.id = 'gmb-styles';
      st.textContent = css;
      document.head.appendChild(st);
    }

    /* ---------- views ---------- */
    function loading() {
      root.innerHTML = '<div class="gmb"><div class="gmb-load" role="status"><div class="gmb-dots"><span></span><span></span><span></span></div>' +
        '<p>' + bi('Loading available times…', 'جارٍ تحميل المواعيد المتاحة…') + '</p></div></div>';
    }
    function failed() {
      root.innerHTML = '<div class="gmb"><div class="gmb-load"><p>' +
        bi('Could not load times right now.', 'تعذر تحميل المواعيد حاليًا.') + '</p>' +
        '<button type="button" class="gmb-retry" data-a="retry">' + bi('Try again', 'حاول مرة أخرى') + '</button></div></div>';
    }

    function build() {
      root.innerHTML =
        '<div class="gmb">' +
          '<p class="gmb-h">1 · ' + bi('Session type', 'نوع الجلسة') + '</p>' +
          '<div class="gmb-types" id="gmb-types" role="radiogroup"></div>' +
          (S.country === 'EG' && S.rate ? '<a href="https://www.exchangerate-api.com" target="_blank" rel="noopener" style="font-size:.7rem">Rates by Exchange Rate API</a>' : '') +
          '<p class="gmb-desc" id="gmb-desc"></p>' +
          '<div class="gmb-grid">' +
            '<div><p class="gmb-h">2 · ' + bi('Pick a day', 'اختر اليوم') + '</p><div id="gmb-cal"></div></div>' +
            '<div><p class="gmb-h">3 · ' + bi('Pick a time', 'اختر الوقت') + '</p><div id="gmb-slots"></div><p class="gmb-tz" id="gmb-tz"></p></div>' +
          '</div>' +
          '<p class="gmb-h">4 · ' + bi('Your details', 'بياناتك') + '</p>' +
          '<div class="gmb-sum dim" id="gmb-sum" aria-live="polite"></div>' +
          '<div class="gmb-form" id="gmb-form" novalidate>' +
            '<div><label for="gmb-name">' + bi('Name', 'الاسم') + '</label><input id="gmb-name" name="name" type="text" autocomplete="name" dir="auto" maxlength="80"></div>' +
            '<div><label for="gmb-email">' + bi('Email', 'البريد الإلكتروني') + '</label><input id="gmb-email" name="email" type="email" autocomplete="email" inputmode="email" dir="ltr" maxlength="120"></div>' +
            '<div><label for="gmb-phone">' + bi('Phone', 'الهاتف') + '</label><input id="gmb-phone" name="phone" type="tel" autocomplete="tel" inputmode="tel" dir="ltr" maxlength="30"></div>' +
            '<div class="gmb-hp" aria-hidden="true"><label>Website<input id="gmb-website" name="website" type="text" tabindex="-1" autocomplete="off"></label></div>' +
            '<button type="button" class="gmb-submit" id="gmb-submit" data-a="submit" disabled>' + bi('Confirm booking', 'تأكيد الحجز') + '</button>' +
          '</div>' +
          '<p class="gmb-msg" id="gmb-msg" role="alert" aria-live="assertive"></p>' +
        '</div>';
      drawTypes(); drawCal(); drawSlots(); drawSummary();
    }

    function drawTypes() {
      var h = '';
      S.types.forEach(function (t) {
        h += '<button type="button" class="gmb-type" role="radio" aria-checked="' + (t.id === S.typeId) + '" data-a="type" data-id="' + esc(t.id) + '">' +
          '<b>' + pair(t.title) + '</b><span>' + esc(t.durationMinutes) + ' min' + '</span><span class="gmb-price">' + priceText(t) + '</span></button>';
      });
      document.getElementById('gmb-types').innerHTML = h;
      var t = typeById(S.typeId);
      document.getElementById('gmb-desc').textContent = t ? t.description : '';
    }

    function drawCal() {
      var y = S.year, m = S.month;
      var first = new Date(y, m, 1), days = new Date(y, m + 1, 0).getDate(), lead = first.getDay();
      var minD = parseKey(S.today), maxD = parseKey(S.last);
      var prevOk = (y > minD.getFullYear()) || (y === minD.getFullYear() && m > minD.getMonth());
      var nextOk = (y < maxD.getFullYear()) || (y === maxD.getFullYear() && m < maxD.getMonth());
      var h = '<div class="gmb-cal-head"><button type="button" class="gmb-nav" data-a="prev" aria-label="Previous month"' + (prevOk ? '' : ' disabled') + '>‹</button>' +
        '<strong>' + esc(fmt(first, { month: 'long', year: 'numeric' })) + '</strong>' +
        '<button type="button" class="gmb-nav" data-a="next" aria-label="Next month"' + (nextOk ? '' : ' disabled') + '>›</button></div>';
      h += '<div class="gmb-wd">';
      for (var w = 0; w < 7; w++) h += '<span>' + esc(fmt(new Date(2023, 0, 1 + w), { weekday: 'short' })) + '</span>';
      h += '</div><div class="gmb-days">';
      for (var i = 0; i < lead; i++) h += '<span></span>';
      for (var d = 1; d <= days; d++) {
        var k = key(y, m, d), has = slotsFor(S.typeId, k).length > 0;
        var cls = 'gmb-day' + (has ? ' on' : '') + (k === S.dateKey ? ' sel' : '') + (k === S.today ? ' today' : '');
        h += has ?
          '<button type="button" class="' + cls + '" data-a="day" data-k="' + k + '" aria-label="' + esc(fmt(new Date(y, m, d), { weekday: 'long', day: 'numeric', month: 'long' })) + '" aria-pressed="' + (k === S.dateKey) + '">' + d + '</button>' :
          '<span class="' + cls + '" aria-hidden="true">' + d + '</span>';
      }
      h += '</div>';
      document.getElementById('gmb-cal').innerHTML = h;
    }

    function drawSlots() {
      var box = document.getElementById('gmb-slots'), tz = document.getElementById('gmb-tz');
      var slots = S.dateKey ? slotsFor(S.typeId, S.dateKey) : [];
      if (!slots.length) {
        box.innerHTML = '<p class="gmb-empty">' + (Object.keys(S.avail[S.typeId] || {}).length ?
          bi('Pick a highlighted day.', 'اختر يومًا مميزًا.') :
          bi('No open times right now. Please check back soon.', 'لا توجد مواعيد متاحة حاليًا. يرجى المحاولة لاحقًا.')) + '</p>';
        tz.textContent = ''; return;
      }
      var showLocal = false, h = '<div class="gmb-slots" role="group">';
      slots.forEach(function (s) {
        var lt = localTime(s.startISO), diff = lt && squash(lt) !== squash(s.label);
        if (diff) showLocal = true;
        h += '<button type="button" class="gmb-slot" data-a="slot" data-iso="' + esc(s.startISO) + '" aria-pressed="' + (s.startISO === S.slotISO) + '">' +
          '<b>' + esc(s.label) + '</b>' + (diff ? '<small>' + esc(lt) + '</small>' : '') + '</button>';
      });
      box.innerHTML = h + '</div>';
      tz.innerHTML = bi('Times are in Cairo time.', 'الأوقات بتوقيت القاهرة.') +
        (showLocal ? ' ' + bi('Your local time is shown in small text.', 'يظهر وقتك المحلي بخط صغير.') : '');
    }

    function drawSummary() {
      var el = document.getElementById('gmb-sum'), btn = document.getElementById('gmb-submit');
      var t = typeById(S.typeId), slot = slotsFor(S.typeId, S.dateKey).filter(function (s) { return s.startISO === S.slotISO; })[0];
      if (!slot) {
        el.className = 'gmb-sum dim';
        el.innerHTML = bi('Choose a day and time above.', 'اختر اليوم والوقت أعلاه.');
        btn.disabled = true; return;
      }
      el.className = 'gmb-sum';
      el.innerHTML = '<span><strong>' + pair(t.title) + '</strong> · ' + esc(fmt(parseKey(S.dateKey), { weekday: 'long', day: 'numeric', month: 'long' })) +
        ' · ' + esc(slot.label) + ' (' + pair('القاهرة | Cairo') + ')</span>';
      btn.disabled = S.busy;
    }

    /* ---------- actions ---------- */
    function pickType(id) {
      if (id === S.typeId) return;
      S.typeId = id;
      var keep = S.dateKey && slotsFor(id, S.dateKey).length ? S.dateKey : firstDate(id);
      S.dateKey = keep; S.slotISO = '';
      if (keep) { var d = parseKey(keep); S.year = d.getFullYear(); S.month = d.getMonth(); }
      drawTypes(); drawCal(); drawSlots(); drawSummary();
    }
    function showMsg(html) { document.getElementById('gmb-msg').innerHTML = html || ''; }

    function submit() {
      if (S.busy) return;
      var name = document.getElementById('gmb-name').value.trim();
      var email = document.getElementById('gmb-email').value.trim();
      var phone = document.getElementById('gmb-phone').value.trim();
      var trap = document.getElementById('gmb-website').value;
      if (!S.slotISO) { showMsg(bi('Please choose a time first.', 'يرجى اختيار وقت أولًا.')); return; }
      if (name.length < 2) { showMsg(bi('Please enter your name.', 'يرجى إدخال اسمك.')); document.getElementById('gmb-name').focus(); return; }
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) { showMsg(bi('Please enter a valid email.', 'يرجى إدخال بريد إلكتروني صحيح.')); document.getElementById('gmb-email').focus(); return; }
      if (phone.replace(/\D/g, '').length < 7) { showMsg(bi('Please enter a valid phone number.', 'يرجى إدخال رقم هاتف صحيح.')); document.getElementById('gmb-phone').focus(); return; }
      showMsg('');
      var btn = document.getElementById('gmb-submit');
      S.busy = true; btn.disabled = true; btn.innerHTML = bi('Booking…', 'جارٍ الحجز…');
      var t = typeById(S.typeId), iso = S.slotISO, dk = S.dateKey;
      var slot = slotsFor(S.typeId, dk).filter(function (s) { return s.startISO === iso; })[0];

      var p = trap ? Promise.resolve({ ok: true, meetLink: '' }) /* bots: pretend, send nothing */ :
        postJSON(api, { action: 'book', typeId: S.typeId, startISO: iso, name: name, email: email, phone: phone, website: trap, country: S.country });
      var waitNote = document.createElement('p');
      waitNote.setAttribute('role', 'status');
      waitNote.style.cssText = 'font-size:.85rem;color:#475569;text-align:center;margin:.7rem 0 0';
      waitNote.innerHTML = bi('Sending your booking. You can browse other pages; we will email you the confirmation.', 'جارٍ إرسال حجزك. يمكنك تصفح الصفحات الأخرى وسنرسل لك التأكيد بالبريد.');
      btn.parentNode.insertBefore(waitNote, btn.nextSibling);
      var slow = setTimeout(function () {
        waitNote.innerHTML = bi('This is taking longer than usual. Check your email before booking again.', 'يستغرق الأمر وقتًا أطول من المعتاد. تحقق من بريدك قبل الحجز مرة أخرى.');
      }, 30000);
      function settled() { clearTimeout(slow); if (waitNote.parentNode) waitNote.parentNode.removeChild(waitNote); }
      p.then(function (res) {
        S.busy = false; settled();
        if (res && res.ok) { done(t, dk, slot, email, res.meetLink); return; }
        btn.innerHTML = bi('Confirm booking', 'تأكيد الحجز');
        var err = (res && res.error) || '';
        if (/just booked|another/i.test(err)) {
          showMsg(bi('That time was just taken. Please pick another.', 'تم حجز هذا الوقت للتو. يرجى اختيار وقت آخر.'));
          S.slotISO = ''; refresh();
        } else {
          showMsg(bi('Could not complete the booking. Please try again.', 'تعذر إكمال الحجز. يرجى المحاولة مرة أخرى.'));
          drawSummary();
        }
      }).catch(function () {
        settled(); S.busy = false; btn.innerHTML = bi('Confirm booking', 'تأكيد الحجز');
        showMsg(bi('Network problem. Please try again.', 'مشكلة في الاتصال. يرجى المحاولة مرة أخرى.'));
        drawSummary();
      });
    }

    function done(t, dk, slot, email, link) {
      root.innerHTML = '<div class="gmb"><div class="gmb-done" role="status">' +
        '<div style="font-size:2.4rem">✅</div>' +
        '<h3>' + bi('You are booked!', 'تم الحجز بنجاح!') + '</h3>' +
        '<p><strong>' + pair(t.title) + '</strong><br>' + esc(fmt(parseKey(dk), { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })) +
        ' · ' + esc(slot ? slot.label : '') + ' (' + pair('القاهرة | Cairo') + ')</p>' +
        '<p>' + bi('Your calendar invite is on its way, and the confirmation email follows in a few minutes, to', 'دعوة التقويم في الطريق، ويصلك بريد التأكيد خلال دقائق على') + ' <strong dir="ltr">' + esc(email) + '</strong></p>' +
        (link ? '<a class="gmb-link" href="' + esc(link) + '" target="_blank" rel="noopener">' + bi('Google Meet link', 'رابط Google Meet') + '</a>' : '') +
        '</div></div>';
      try { root.scrollIntoView({ behavior: 'smooth', block: 'center' }); } catch (e) {}
    }

    /* ---------- data ---------- */
    function applyData(res) {
      S.types = res.meetingTypes || [];
      S.avail = res.availability || {};
      S.today = res.rangeStart; S.last = res.rangeEnd; S.rate = res.egpRate || 0; // one rate for page, email and invoice: the script's
      if (!S.typeId || !typeById(S.typeId)) S.typeId = S.types.length ? S.types[0].id : '';
      if (!S.dateKey || !slotsFor(S.typeId, S.dateKey).length) S.dateKey = firstDate(S.typeId);
      var base = S.dateKey ? parseKey(S.dateKey) : parseKey(S.today);
      S.year = base.getFullYear(); S.month = base.getMonth();
    }
    function load() {
      loading();
      Promise.all([getJSON(api + '?action=getAll'), detectCountry()]).then(function (all) {
        var res = all[0];
        if (!res || !res.ok) throw new Error('bad response');
        applyData(res); build();
      }).catch(function () { failed(); });
    }
    function refresh() {
      getJSON(api + '?action=getAll&t=' + Date.now()).then(function (res) {
        if (res && res.ok) { applyData(res); drawTypes(); drawCal(); drawSlots(); drawSummary(); }
      }).catch(function () {});
    }

    /* ---------- events (one delegated listener) ---------- */
    root.addEventListener('click', function (e) {
      var n = e.target.closest ? e.target.closest('[data-a]') : null;
      if (!n || !root.contains(n)) return;
      var a = n.getAttribute('data-a');
      if (a === 'type') pickType(n.getAttribute('data-id'));
      else if (a === 'day') { S.dateKey = n.getAttribute('data-k'); S.slotISO = ''; drawCal(); drawSlots(); drawSummary(); }
      else if (a === 'slot') { S.slotISO = n.getAttribute('data-iso'); showMsg(''); drawSlots(); drawSummary(); }
      else if (a === 'prev') { S.month--; if (S.month < 0) { S.month = 11; S.year--; } drawCal(); }
      else if (a === 'next') { S.month++; if (S.month > 11) { S.month = 0; S.year++; } drawCal(); }
      else if (a === 'submit') submit();
      else if (a === 'retry') load();
    });
    root.addEventListener('keydown', function (e) {
      if (e.key === 'Enter' && e.target && e.target.tagName === 'INPUT' && e.target.closest('#gmb-form')) { e.preventDefault(); submit(); }
    });

    injectStyles();
    load();
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();

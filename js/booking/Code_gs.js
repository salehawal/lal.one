/*********************************************************************
 * GOOGLE MEET BOOKING SYSTEM — BACKEND (Google Apps Script)
 * ---------------------------------------------------------------
 * SETUP:
 * 1. Go to https://script.google.com -> New Project
 * 2. Delete the default code, paste this whole file in
 * 3. IMPORTANT — enable the Advanced Calendar Service (needed to attach
 *    a real Google Meet link to every booking):
 *      In the editor sidebar, click "Services" (the + icon) ->
 *      find "Google Calendar API" -> click Add.
 *    Without this step, Calendar.Events.insert below will fail.
 * 4. Edit the CONFIG block below to match your availability & meeting types
 * 5. Click Deploy > New deployment > Type: "Web app"
 *      - Execute as: Me
 *      - Who has access: Anyone
 * 6. Copy the /exec Web App URL and paste it into WEB_APP_URL in booking-widget.js
 *
 * TO CHANGE ANYTHING LATER (hours, meeting types, notice period, etc.):
 * Just edit CONFIG below, save, then Deploy > Manage deployments > pencil
 * icon > Version: "New version" > Deploy. The live widget updates instantly,
 * no changes needed in Blogger.
 *
 * PERFORMANCE NOTE:
 * The frontend loads ALL availability (every meeting type, every bookable
 * day) in a single request when the page opens. Every step after that is
 * instant and uses zero network calls. The only other network call is the
 * final "Confirm booking" submit, which creates the calendar event (with a
 * Google Meet link) and sends the emails.
 *********************************************************************/

const CONFIG = {
  CALENDAR_ID: 'saleh.awal@gmail.com', // 'primary' = your main calendar, or paste another calendar's ID
  TIMEZONE: 'Africa/Cairo',            // your timezone, e.g. 'Africa/Cairo'

  MIN_NOTICE_HOURS: 2,                 // can't book less than X hours before the slot
  MAX_ADVANCE_DAYS: 15,                // can't book more than X days into the future
  MAX_DAILY_BOOKED_HOURS: 8,           // stop offering slots once this many hours are already booked that day

  BUFFER_MINUTES: 10,                  // required gap after one meeting ends before the next can start
  SLOT_STEP_MINUTES: 30,               // start times are offered every X minutes inside each working window (60 = hourly)

  ADMIN_EMAIL: 'saleh.awal@gmail.com', // gets a rich confirmation email too, same as the booker

  LAL_LOGO_URL: 'https://salehawal.github.io/img/lal.svg',
  GOOGLE_MEET_LOGO_URL: 'https://fonts.gstatic.com/s/i/productlogos/meet_2020q4/v6/web-96dp/logo_meet_2020q4_color_2x_web_96dp.png',
  BRAND_NAME: 'Lal',

  // Payments. priceUsd = international, priceUsdEg = Egypt (both in USD; 0 = free).
  PAYPAL_EMAIL: 'saleh.awal@gmail.com',
  OTHER_PAYMENT_EG: '',                // e.g. 'InstaPay: name@instapay' (customers in Egypt)
  OTHER_PAYMENT: '',                   // other customers

  // Availability per weekday. 0 = Sunday ... 6 = Saturday. Empty array = closed that day.
  // You can add more than one window per day, e.g.
  // 1: [{start:'09:00', end:'12:00'}, {start:'14:00', end:'18:00'}]
  WORKING_HOURS: {
    0: [{ start: '09:00', end: '14:00' }, { start: '16:00', end: '18:00' }],
    1: [{ start: '08:00', end: '13:00' }, { start: '15:00', end: '17:00' }],
    2: [{ start: '09:00', end: '14:00' }, { start: '16:00', end: '18:00' }],
    3: [{ start: '08:00', end: '13:00' }, { start: '15:00', end: '17:00' }],
    4: [{ start: '09:00', end: '14:00' }, { start: '16:00', end: '18:00' }],
    5: [{ start: '08:00', end: '10:00' }],
    6: [{ start: '09:00', end: '11:00' }, { start: '15:00', end: '17:00' }]
  },

  // Meeting types shown to the user. Emojis are welcome in title/description.
  // durationMinutes controls both the slot length AND the calendar event length.
  // Start times are NOT offered on a fixed grid (like every 15 or 30 minutes) --
  // instead the earliest genuinely open point is always offered first: the top
  // of a working-hours window if it's free, or BUFFER_MINUTES after whatever
  // existing booking/event is in the way. E.g. with a 20-minute meeting and a
  // 10-minute buffer: someone books 3:00–3:20, so the next open start offered
  // is 3:30 (not 3:15 or 3:45 from some fixed step), ending 3:50, and so on.
  // A slot never offered will end after your working-hours window closes —
  // e.g. if you're available until 15:00, the last offered start time for a
  // 20-minute session is 14:40, never later.
  MEETING_TYPES: [
    { id: 'discovery', title: '🔍 Discovery Meeting | اجتماع عام',   description: 'A quick intro chat to explore your requirements.',        durationMinutes: 20, priceUsd: 0,  priceUsdEg: 0 },
    { id: 'consult',   title: '💡 Needs Assessment Session | تقييم الاحتياجات', description: 'A focused session to dig into your project needs.',      durationMinutes: 60, priceUsd: 99, priceUsdEg: 20 }
  ]
};

/*********************  DO NOT EDIT BELOW THIS LINE  *********************/

function doGet(e) {
  try {
    const action = e.parameter.action;

    // Primary endpoint: everything the widget needs, in one call.
    if (action === 'getAll') return jsonOut(getAllCached());

    // Kept for debugging / backwards compatibility, not used by the widget itself.
    if (action === 'getConfig') return jsonOut({ ok: true, meetingTypes: CONFIG.MEETING_TYPES });
    if (action === 'getDay') return jsonOut({ ok: true, slots: getDaySlots(e.parameter.type, e.parameter.date) });

    return jsonOut({ ok: false, error: 'unknown action' });
  } catch (err) {
    return jsonOut({ ok: false, error: String(err) });
  }
}

function doPost(e) {
  try {
    const body = JSON.parse(e.postData.contents);
    if (body.action === 'book') return jsonOut(createBooking(body));
    return jsonOut({ ok: false, error: 'unknown action' });
  } catch (err) {
    return jsonOut({ ok: false, error: String(err) });
  }
}

function jsonOut(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

function getMeetingType(id) {
  return CONFIG.MEETING_TYPES.filter(function (t) { return t.id === id; })[0];
}

// One-shot payload: meeting types + full availability for every type, for the whole bookable window.
// This is the only call the widget makes before the user actually submits a booking.
function getAllData() {
  const now = new Date();
  const minBookable = new Date(now.getTime() + CONFIG.MIN_NOTICE_HOURS * 3600000);
  const maxBookable = new Date(now.getTime() + CONFIG.MAX_ADVANCE_DAYS * 86400000);
  const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate());

  const cal = CalendarApp.getCalendarById(CONFIG.CALENDAR_ID);
  const events = cal.getEvents(todayStart, maxBookable);

  const busyByDay = {};
  events.forEach(function (ev) {
    const key = Utilities.formatDate(ev.getStartTime(), CONFIG.TIMEZONE, 'yyyy-MM-dd');
    if (!busyByDay[key]) busyByDay[key] = [];
    busyByDay[key].push({ start: ev.getStartTime(), end: ev.getEndTime() });
  });

  const availability = {};
  CONFIG.MEETING_TYPES.forEach(function (type) {
    const days = {};
    let cursorDate = new Date(todayStart);
    while (cursorDate <= maxBookable) {
      const dow = cursorDate.getDay();
      const windows = CONFIG.WORKING_HOURS[dow];
      if (windows && windows.length > 0) {
        const dateStr = Utilities.formatDate(cursorDate, CONFIG.TIMEZONE, 'yyyy-MM-dd');
        const busy = busyByDay[dateStr] || [];
        const slots = computeSlotsForDay(cursorDate, windows, type.durationMinutes, busy, minBookable, CONFIG.BUFFER_MINUTES);
        if (slots.length > 0) {
          days[dateStr] = slots.map(function (s) {
            return { startISO: s.toISOString(), label: Utilities.formatDate(s, CONFIG.TIMEZONE, 'h:mm a') };
          });
        }
      }
      cursorDate = new Date(cursorDate.getTime() + 86400000);
    }
    availability[type.id] = days;
  });

  let egpRate = 0;
  try { egpRate = usdToEgp(); } catch (e) { console.error(e); }

  return {
    egpRate: egpRate,
    ok: true,
    meetingTypes: CONFIG.MEETING_TYPES,
    rangeStart: Utilities.formatDate(todayStart, CONFIG.TIMEZONE, 'yyyy-MM-dd'),
    rangeEnd: Utilities.formatDate(maxBookable, CONFIG.TIMEZONE, 'yyyy-MM-dd'),
    availability: availability
  };
}

// Used internally to re-validate a slot right before booking it (and available via ?action=getDay for debugging)
function getDaySlots(typeId, dateStr) {
  const type = getMeetingType(typeId);
  if (!type) return [];

  const parts = dateStr.split('-');
  const date = new Date(Number(parts[0]), Number(parts[1]) - 1, Number(parts[2]));
  const dow = date.getDay();
  const windows = CONFIG.WORKING_HOURS[dow];
  if (!windows || windows.length === 0) return [];

  const now = new Date();
  const minBookable = new Date(now.getTime() + CONFIG.MIN_NOTICE_HOURS * 3600000);
  const maxBookable = new Date(now.getTime() + CONFIG.MAX_ADVANCE_DAYS * 86400000);
  if (date > maxBookable) return [];

  const dayStart = new Date(date.getFullYear(), date.getMonth(), date.getDate(), 0, 0, 0);
  const dayEnd = new Date(date.getFullYear(), date.getMonth(), date.getDate(), 23, 59, 59);
  const cal = CalendarApp.getCalendarById(CONFIG.CALENDAR_ID);
  const events = cal.getEvents(dayStart, dayEnd);
  const busy = events.map(function (ev) { return { start: ev.getStartTime(), end: ev.getEndTime() }; });

  const slots = computeSlotsForDay(date, windows, type.durationMinutes, busy, minBookable, CONFIG.BUFFER_MINUTES);
  return slots.map(function (s) {
    return { startISO: s.toISOString(), label: Utilities.formatDate(s, CONFIG.TIMEZONE, 'h:mm a') };
  });
}


// Computes every valid start time for a day on a SLOT_STEP_MINUTES grid
// (30 minutes by default) anchored at the start of each working-hours window.
//
// Every meeting type gets the same grid, limited to the starts where the whole
// session still fits inside the window: a 10:00-12:00 window offers 10:00,
// 10:30 and 11:00 for a 60-minute session, and 10:00-11:30 for a 20-minute one.
// A start is skipped when the session would overlap an existing calendar event
// or begin inside that event's BUFFER_MINUTES cool-down, when it is earlier than
// the minimum notice, or when the daily booked-hours cap would be exceeded.
function computeSlotsForDay(date, windows, durationMinutes, busyEvents, minBookable, bufferMinutes) {
  let bookedMinutesToday = 0;
  busyEvents.forEach(function (b) { bookedMinutesToday += (b.end - b.start) / 60000; });
  if (bookedMinutesToday + durationMinutes > CONFIG.MAX_DAILY_BOOKED_HOURS * 60) return [];

  const stepMs = (CONFIG.SLOT_STEP_MINUTES || 30) * 60000;
  const durMs = durationMinutes * 60000;
  const bufMs = bufferMinutes * 60000;
  const slots = [];

  windows.forEach(function (w) {
    const winStart = toDateTime(date, w.start).getTime();
    const winEnd = toDateTime(date, w.end).getTime();
    // t + durMs <= winEnd: a session can never run past the end of the window
    for (let t = winStart; t + durMs <= winEnd; t += stepMs) {
      const clash = busyEvents.some(function (b) {
        return t < b.end.getTime() + bufMs && t + durMs > b.start.getTime();
      });
      if (!clash && t >= minBookable.getTime()) slots.push(new Date(t));
    }
  });
  return slots;
}

function toDateTime(date, hhmm) {
  const parts = hhmm.split(':');
  return new Date(date.getFullYear(), date.getMonth(), date.getDate(), Number(parts[0]), Number(parts[1]), 0);
}

function createBooking(body) {
  const type = getMeetingType(body.typeId);
  if (!type) return { ok: false, error: 'Invalid meeting type' };
  if (!body.name || !body.email || !body.phone || !body.startISO) {
    return { ok: false, error: 'Missing required fields' };
  }

  // --- input hardening (added): honeypot, length limits, email format ---
  if (body.website) return { ok: false, error: 'Rejected' };   // bots fill the hidden field
  body.name = String(body.name).trim().slice(0, 80);
  body.email = String(body.email).trim().slice(0, 120);
  body.phone = String(body.phone).trim().slice(0, 30);
  body.country = body.country === 'EG' ? 'EG' : 'XX';
  if (body.name.length < 2) return { ok: false, error: 'Invalid name' };
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(body.email)) return { ok: false, error: 'Invalid email' };

  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    const start = new Date(body.startISO);
    const end = new Date(start.getTime() + type.durationMinutes * 60000);
    const dateStr = Utilities.formatDate(start, CONFIG.TIMEZONE, 'yyyy-MM-dd');

    // revalidate the slot is still free (prevents double-booking / race conditions)
    const availableToday = getDaySlots(body.typeId, dateStr);
    const stillFree = availableToday.some(function (s) { return s.startISO === start.toISOString(); });
    if (!stillFree) return { ok: false, error: 'That slot was just booked by someone else. Please pick another.' };

    // Create the event via the Advanced Calendar Service so we get a real
    // Google Meet link back (CalendarApp's basic service doesn't guarantee one).
    // Requires: Services (+) > Google Calendar API, added in the Apps Script editor.
    const eventResource = {
      summary: type.title + ' with ' + body.name,
      description: 'Meeting type: ' + type.title + '\nName: ' + body.name + '\nEmail: ' + body.email + '\nPhone: ' + body.phone,
      start: { dateTime: start.toISOString(), timeZone: CONFIG.TIMEZONE },
      end: { dateTime: end.toISOString(), timeZone: CONFIG.TIMEZONE },
      attendees: [{ email: body.email }],
      conferenceData: {
        createRequest: {
          requestId: Utilities.getUuid(),
          conferenceSolutionKey: { type: 'hangoutsMeet' }
        }
      }
    };

    const event = Calendar.Events.insert(eventResource, CONFIG.CALENDAR_ID, {
      conferenceDataVersion: 1,
      sendUpdates: 'all'
    });

    const meetLink = event.hangoutLink ||
      (event.conferenceData && event.conferenceData.entryPoints &&
        (event.conferenceData.entryPoints.filter(function (p) { return p.entryPointType === 'video'; })[0] || {}).uri) || '';

    // availability changed: drop the cached getAll so the next visitor sees it (added)
    CacheService.getScriptCache().remove('getAll');

    // Rich branded confirmation emails — failure here should never fail the booking itself
    try {
      sendBookingEmails(type, start, end, body, meetLink);
    } catch (emailErr) {
      console.error(emailErr); // booking still succeeds
    }

    return { ok: true, eventId: event.id, meetLink: meetLink };
  } finally {
    lock.releaseLock();
  }
}

// ---------- billing ----------
function usdToEgp() {
  const cache = CacheService.getScriptCache();
  const cached = cache.get('USD_EGP');
  if (cached) return Number(cached);
  const props = PropertiesService.getScriptProperties();
  try {
    const res = UrlFetchApp.fetch('https://open.er-api.com/v6/latest/USD');
    const rate = Number(JSON.parse(res.getContentText()).rates.EGP);
    if (!rate) throw new Error('No EGP rate');
    cache.put('USD_EGP', String(rate), 21600);
    props.setProperty('USD_EGP_LAST', String(rate));
    return rate;
  } catch (err) {
    const last = Number(props.getProperty('USD_EGP_LAST'));
    if (last) return last;
    throw err;
  }
}

// Called only from createBooking, which already holds the script lock.
function nextInvoiceNumber() {
  const day = Utilities.formatDate(new Date(), CONFIG.TIMEZONE, 'yyMMdd');
  const props = PropertiesService.getScriptProperties();
  const seq = Number(props.getProperty('INV_' + day) || 0) + 1;
  props.setProperty('INV_' + day, String(seq));
  return 'lal-' + day + String(seq).padStart(3, '0');
}

function paypalLink(no, title, usd) {
  const p = { cmd: '_xclick', business: CONFIG.PAYPAL_EMAIL, item_name: title + ' (' + no + ')', invoice: no,
    amount: Number(usd).toFixed(2), currency_code: 'USD', no_shipping: '1', charset: 'utf-8' };
  return 'https://www.paypal.com/cgi-bin/webscr?' +
    Object.keys(p).map(function (k) { return k + '=' + encodeURIComponent(p[k]); }).join('&');
}

// Returns null for free sessions, otherwise the invoice number, payment block and PDF.
function createInvoice(type, body, dateLabel, timeLabel) {
  const egypt = body.country === 'EG';
  const usd = egypt ? type.priceUsdEg : type.priceUsd;
  if (!usd) return null;
  let amount = usd + ' USD';
  if (egypt) {
    try { amount = Math.round(usd * usdToEgp()) + ' EGP'; } catch (e) { console.error(e); }
  }
  const no = nextInvoiceNumber();
  const other = egypt ? CONFIG.OTHER_PAYMENT_EG : CONFIG.OTHER_PAYMENT;
  const html =
    '<div style="margin-top:22px;font-size:14px;color:#333;line-height:1.6;">' +
      '<div>Invoice | الفاتورة: <b>' + no + '</b></div>' +
      '<div>Amount | المبلغ: <b>' + amount + '</b></div>' +
      '<p><a href="' + escapeHtml(paypalLink(no, type.title, usd)) + '" style="display:inline-block;background:#2563eb;color:#fff;text-decoration:none;font-weight:600;padding:12px 24px;border-radius:999px;">Pay with PayPal | ادفع عبر PayPal</a></p>' +
      (amount.indexOf('EGP') > 0 ? '<div>PayPal charges ' + usd + ' USD | يتم الخصم بالدولار<br><a href="https://www.exchangerate-api.com">Rates by Exchange Rate API</a></div>' : '') +
      (other ? '<p>' + escapeHtml(other) + '</p>' : '') +
      '<p>Please pay before the meeting and quote the invoice number.<br><span dir="rtl">يرجى الدفع قبل الاجتماع مع ذكر رقم الفاتورة.</span></p>' +
    '</div>';
  const doc = '<html><head><meta charset="utf-8"></head><body style="font-family:Arial">' +
    '<h1>Invoice | فاتورة</h1><p>' + escapeHtml(CONFIG.BRAND_NAME) + ' · lal.one</p>' +
    '<p>' + escapeHtml(body.name) + '<br>' + escapeHtml(body.email) + '</p>' +
    '<p>' + escapeHtml(type.title) + '<br>' + dateLabel + ', ' + timeLabel + '</p>' + html + '</body></html>';
  const pdf = Utilities.newBlob('', 'text/html', no + '.html').setDataFromString(doc, 'UTF-8').getAs('application/pdf').setName(no + '.pdf');
  return { no: no, html: html, pdf: pdf };
}

function sendBookingEmails(type, start, end, body, meetLink) {
  const dateLabel = Utilities.formatDate(start, CONFIG.TIMEZONE, 'EEEE, MMMM d, yyyy');
  const timeLabel = Utilities.formatDate(start, CONFIG.TIMEZONE, 'h:mm a') + ' – ' + Utilities.formatDate(end, CONFIG.TIMEZONE, 'h:mm a');

  let invoice = null;
  try { invoice = createInvoice(type, body, dateLabel, timeLabel); }
  catch (e) { console.error(e); MailApp.sendEmail(CONFIG.ADMIN_EMAIL, 'Invoice failed for ' + body.email, String(e)); }

  // To the person who booked
  MailApp.sendEmail({
    to: body.email,
    attachments: invoice ? [invoice.pdf] : [],
    subject: '✅ Confirmed: ' + type.title + ' — ' + dateLabel,
    htmlBody: buildBookingEmailHtml({
      heading: '✅ Booking Confirmed',
      intro: 'Your session is booked. Here are the details:',
      type: type, dateLabel: dateLabel, timeLabel: timeLabel, name: body.name, email: body.email, phone: body.phone,
      meetLink: meetLink,
      payment: invoice ? invoice.html : '',
      guide: 'Save this email or the calendar invite you just received — both include the Google Meet link. Join a couple of minutes early, in a quiet spot with a stable connection. If you need to reschedule or cancel, just reply to this email.'
    }),
    body: type.title + ' confirmed for ' + dateLabel + ', ' + timeLabel + (meetLink ? '\nJoin: ' + meetLink : '')
  });

  // To you (admin)
  if (CONFIG.ADMIN_EMAIL) {
    MailApp.sendEmail({
      to: CONFIG.ADMIN_EMAIL,
      subject: '📥 New booking: ' + type.title + ' — ' + dateLabel,
      htmlBody: buildBookingEmailHtml({
        intro: 'Someone just booked a session with you:',
        type: type, dateLabel: dateLabel, timeLabel: timeLabel, name: body.name, email: body.email, phone: body.phone,
        meetLink: meetLink,
        payment: invoice ? invoice.html : '',
        guide: 'This event is already on your calendar with the Google Meet link attached. The attendee has been sent their own confirmation and calendar invite.'
      }),
      body: 'New booking — ' + type.title + ' with ' + body.name + ' (' + body.email + ', ' + body.phone + ') on ' + dateLabel + ', ' + timeLabel + (meetLink ? '\nJoin: ' + meetLink : '')
    });
  }
}

function buildBookingEmailHtml(opts) {
  const meetButton = opts.meetLink
    ? '<a href="' + opts.meetLink + '" style="display:inline-block;background:#1a73e8;color:#fff;text-decoration:none;font-weight:600;font-size:14px;padding:12px 28px;border-radius:999px;margin-top:6px;">🎥 Join Google Meet</a>'
    : '<div style="font-size:13px;color:#999;">Meet link will be on the calendar invite.</div>';

  return (
    '<div style="background:#f4f6fb;padding:32px 16px;font-family:Arial,Helvetica,sans-serif;">' +
      '<div style="max-width:480px;margin:0 auto;background:#ffffff;border-radius:16px;overflow:hidden;box-shadow:0 4px 24px rgba(20,20,50,0.08);">' +

        '<div style="padding:28px 24px 12px;text-align:center;background:#ffffff;">' +
          '<img src="' + CONFIG.LAL_LOGO_URL + '" alt="' + escapeHtml(CONFIG.BRAND_NAME) + '" style="height:38px;">' +
        '</div>' +

        '<div style="padding:0 24px 28px;text-align:center;">' +
          (opts.heading ? '<div style="display:inline-block;background:#e8f0fe;color:#1a56db;font-size:13px;font-weight:600;padding:6px 14px;border-radius:999px;margin-bottom:16px;">' + opts.heading + '</div>' : '') +
          '<div style="font-size:14px;color:#555;margin-bottom:20px;line-height:1.5;">' + escapeHtml(opts.intro) + '</div>' +

          '<div style="margin-bottom:20px;">' +
            '<img src="' + CONFIG.GOOGLE_MEET_LOGO_URL + '" alt="Google Meet" style="height:42px;">' +
          '</div>' +

          '<div style="font-size:20px;font-weight:700;color:#1a1a1a;margin-bottom:6px;">' + escapeHtml(opts.type.title) + '</div>' +
          '<div style="font-size:13px;color:#777;margin-bottom:24px;line-height:1.5;">' + escapeHtml(opts.type.description) + '</div>' +

          '<table style="width:100%;border-collapse:collapse;text-align:left;font-size:14px;color:#333;border-top:1px solid #eee;">' +
            '<tr><td style="padding:12px 4px;color:#888;border-bottom:1px solid #f0f0f0;">📅&nbsp; Date</td><td style="padding:12px 4px;text-align:right;font-weight:600;border-bottom:1px solid #f0f0f0;">' + opts.dateLabel + '</td></tr>' +
            '<tr><td style="padding:12px 4px;color:#888;border-bottom:1px solid #f0f0f0;">⏰&nbsp; Time</td><td style="padding:12px 4px;text-align:right;font-weight:600;border-bottom:1px solid #f0f0f0;">' + opts.timeLabel + '</td></tr>' +
            '<tr><td style="padding:12px 4px;color:#888;border-bottom:1px solid #f0f0f0;">👤&nbsp; Name</td><td style="padding:12px 4px;text-align:right;font-weight:600;border-bottom:1px solid #f0f0f0;">' + escapeHtml(opts.name) + '</td></tr>' +
            '<tr><td style="padding:12px 4px;color:#888;border-bottom:1px solid #f0f0f0;">✉️&nbsp; Email</td><td style="padding:12px 4px;text-align:right;font-weight:600;border-bottom:1px solid #f0f0f0;">' + escapeHtml(opts.email) + '</td></tr>' +
            '<tr><td style="padding:12px 4px;color:#888;">📱&nbsp; Phone</td><td style="padding:12px 4px;text-align:right;font-weight:600;">' + escapeHtml(opts.phone) + '</td></tr>' +
          '</table>' +

          '<div style="margin-top:24px;">' + meetButton + '</div>' +

          (opts.payment || '') +

          '<div style="margin-top:22px;padding:14px 16px;background:#f4f6fb;border-radius:10px;font-size:13px;color:#666;line-height:1.6;text-align:left;">' +
            escapeHtml(opts.guide) +
          '</div>' +
        '</div>' +

        '<div style="background:#fafafa;padding:16px;text-align:center;font-size:12px;color:#aaa;">' +
          'Sent by ' + escapeHtml(CONFIG.BRAND_NAME) +
        '</div>' +
      '</div>' +
    '</div>'
  );
}

function escapeHtml(str) {
  return String(str).replace(/[&<>"']/g, function (c) {
    return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
  });
}

// Cached wrapper for getAll (added). Scanning the calendar is slow on a cold start,
// so the result is kept for 60 s and cleared after every successful booking.
// createBooking still re-checks the slot under a lock, so a stale cache can never
// cause a double booking.
function getAllCached() {
  const cache = CacheService.getScriptCache();
  const hit = cache.get('getAll');
  if (hit) return JSON.parse(hit);
  const data = getAllData();
  try { cache.put('getAll', JSON.stringify(data), 60); } catch (e) { /* too large: just skip caching */ }
  return data;
}

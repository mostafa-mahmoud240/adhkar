/* أذكار — PWA (morning/evening adhkar, counter, recitation, reminders) */
(function () {
  'use strict';

  var DATA = window.ADHKAR;
  var BY_ID = {};
  DATA.items.forEach(function (it) { BY_ID[it.id] = it; });

  var AR_D = '٠١٢٣٤٥٦٧٨٩';
  function ar(n) { return String(n).replace(/\d/g, function (d) { return AR_D[+d]; }); }
  function pad2(n) { return (n < 10 ? '0' : '') + n; }
  function dayKey(d) { d = d || new Date(); return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()); }
  function $(s) { return document.querySelector(s); }

  /* ---------- storage ---------- */
  var K = { progress: 'adhkar.progress', reminders: 'adhkar.reminders', settings: 'adhkar.settings', fired: 'adhkar.fired', repeat: 'adhkar.repeat' };
  function load(k, fallback) {
    try { var v = localStorage.getItem(k); return v ? JSON.parse(v) : fallback; } catch (e) { return fallback; }
  }
  function save(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} }

  var DHIKR_PRESETS = [
    'صل على النبي ﷺ',
    'سبحان الله والحمد لله والله أكبر',
    'لا إله إلا الله',
    'سبحان الله وبحمده',
    'أستغفر الله العظيم'
  ];
  var RENAMED_PRESET = { 'أستغفر الله': 'أستغفر الله العظيم' };

  // One reminder can carry several adhkar said together: picks are the preset
  // chips he has on, text is an extra dhikr he types himself.
  function normalizeRepeat(saved) {
    var r = saved && typeof saved === 'object' ? saved : {};
    var out = {
      on: !!r.on,
      picks: Object.prototype.toString.call(r.picks) === '[object Array]' ? r.picks.slice() : [],
      text: typeof r.text === 'string' ? r.text : '',
      minutes: +r.minutes || 15,
      from: r.from || '08:00',
      to: r.to || '23:00',
      nextAt: r.nextAt || null
    };
    if (!out.picks.length && out.text.trim()) {
      var t = out.text.trim();
      if (RENAMED_PRESET[t]) t = RENAMED_PRESET[t];
      if (DHIKR_PRESETS.indexOf(t) !== -1) { out.picks = [t]; out.text = ''; }
    }
    if (!out.picks.length && !out.text.trim()) out.picks = [DHIKR_PRESETS[0]];
    return out;
  }

  var state = {
    list: 'morning',
    progress: load(K.progress, null),
    reminders: load(K.reminders, null),
    settings: load(K.settings, { voiceURI: '', rate: 0.85, natq: 'plain' }),
    repeat: normalizeRepeat(load(K.repeat, null)),
    audio: {}
  };

  if (!state.progress || state.progress.date !== dayKey()) {
    state.progress = { date: dayKey(), counts: { morning: {}, evening: {} } };
  }
  if (!state.progress.counts) state.progress.counts = { morning: {}, evening: {} };
  if (!state.progress.counts.morning) state.progress.counts.morning = {};
  if (!state.progress.counts.evening) state.progress.counts.evening = {};

  if (!state.reminders) {
    state.reminders = [
      { id: 'r1', time: '06:00', text: 'أذكار الصباح — أصبحنا وأصبح الملك لله', on: true },
      { id: 'r2', time: '13:00', text: 'صل على النبي ﷺ', on: true },
      { id: 'r3', time: '16:30', text: 'أذكار المساء', on: true },
      { id: 'r4', time: '21:00', text: 'اذكر الله — سبحان الله وبحمده', on: true }
    ];
    save(K.reminders, state.reminders);
  }

  /* ---------- IndexedDB mirror (the service worker can only read this) ---------- */
  var db = null;
  function openDB() {
    return new Promise(function (res) {
      if (db) return res(db);
      if (!('indexedDB' in window)) return res(null);
      var req = indexedDB.open('adhkar', 1);
      req.onupgradeneeded = function () { req.result.createObjectStore('kv'); };
      req.onsuccess = function () { db = req.result; res(db); };
      req.onerror = function () { res(null); };
    });
  }
  function idbSet(key, val) {
    return openDB().then(function (d) {
      if (!d) return;
      return new Promise(function (res) {
        var tx = d.transaction('kv', 'readwrite');
        tx.objectStore('kv').put(val, key);
        tx.oncomplete = res; tx.onerror = res;
      });
    });
  }
  function mirror() { idbSet('reminders', state.reminders); }

  /* ---------- notifications ---------- */
  var swReg = null;
  function regSW() {
    if (!('serviceWorker' in navigator)) return Promise.resolve(null);
    return navigator.serviceWorker.register('sw.js').then(function (r) {
      swReg = r; return r;
    }).catch(function () { return null; });
  }

  function notify(title, body) {
    if (!('Notification' in window) || Notification.permission !== 'granted') return Promise.resolve(false);
    var opts = {
      body: body, icon: 'icon-192.png', badge: 'icon-192.png',
      dir: 'rtl', lang: 'ar', vibrate: [90, 60, 90], tag: 'adhkar-' + Date.now()
    };
    return (swReg ? Promise.resolve(swReg) : navigator.serviceWorker.ready)
      .then(function (reg) { return reg.showNotification(title, opts); })
      .then(function () { return true; })
      .catch(function () {
        try { new Notification(title, opts); return true; } catch (e) { return false; }
      });
  }

  function firedToday() {
    var f = load(K.fired, {});
    if (f.date !== dayKey()) f = { date: dayKey(), ids: [] };
    return f;
  }
  function markFired(id) {
    var f = firedToday();
    if (f.ids.indexOf(id) === -1) f.ids.push(id);
    save(K.fired, f);
    idbSet('fired', f);
  }

  function tick() {
    var now = new Date();
    var hm = pad2(now.getHours()) + ':' + pad2(now.getMinutes());
    var f = firedToday();
    state.reminders.forEach(function (r) {
      if (!r.on || r.time !== hm) return;
      if (f.ids.indexOf(r.id) !== -1) return;
      markFired(r.id);
      notify('أذكار', r.text);
    });
  }

  // catch-up: a reminder whose minute passed while the app was closed (last 20 minutes)
  function catchUp() {
    var now = new Date();
    var f = firedToday();
    state.reminders.forEach(function (r) {
      if (!r.on || f.ids.indexOf(r.id) !== -1) return;
      var p = r.time.split(':');
      var t = new Date(now.getFullYear(), now.getMonth(), now.getDate(), +p[0], +p[1], 0);
      var diff = (now - t) / 60000;
      if (diff >= 0 && diff <= 20) { markFired(r.id); notify('أذكار', r.text); }
    });
  }

  function notifState() {
    var el = $('#notifState');
    if (!('Notification' in window)) {
      el.textContent = 'المتصفح ده مش بيدعم التنبيهات. على الآيفون: ضيف التطبيق للشاشة الرئيسية الأول وافتحه من الأيقونة.';
      $('#askPerm').style.display = 'none';
      return;
    }
    if (Notification.permission === 'granted') el.textContent = 'التنبيهات مفعّلة ✓';
    else if (Notification.permission === 'denied') el.textContent = 'التنبيهات مرفوضة من إعدادات المتصفح — لازم تسمح بيها من إعدادات الموقع.';
    else el.textContent = 'التنبيهات مش مفعّلة. اضغط "اسمح بالتنبيهات".';
  }

  /* ---------- repeating dhikr reminder ---------- */
  /* repeat-module-start */
  var PRESETS = DHIKR_PRESETS;
  var repeat = state.repeat;
  var repTimer = null;

  // picks: preset adhkar chosen together; text: an extra dhikr he types himself
  function repPicks() {
    var picks = repeat.picks;
    return Object.prototype.toString.call(picks) === '[object Array]' ? picks.slice() : [];
  }
  function repText() {
    var parts = repPicks().filter(function (p) { return p; });
    var custom = String(repeat.text || '').trim();
    if (custom && parts.indexOf(custom) === -1) parts.push(custom);
    if (!parts.length) parts.push(PRESETS[0]);
    return parts.join('، ');
  }
  function togglePick(p) {
    var picks = repPicks();
    var i = picks.indexOf(p);
    if (i === -1) picks.push(p); else picks.splice(i, 1);
    // keep the presets' own order so the combined text is stable
    repeat.picks = PRESETS.filter(function (x) { return picks.indexOf(x) !== -1; });
  }
  function repEvery(m) {
    m = +m;
    if (m === 60) return 'ساعة';
    if (m === 30) return 'نص ساعة';
    if (m === 15) return 'ربع ساعة';
    return ar(m) + ' دقيقة';
  }
  function hmMin(s) {
    var p = String(s || '00:00').split(':');
    var h = parseInt(p[0], 10), m = parseInt(p[1], 10);
    if (isNaN(h)) h = 0;
    if (isNaN(m)) m = 0;
    return (h * 60 + m) % 1440;
  }
  function hhmm(mins) {
    mins = ((mins % 1440) + 1440) % 1440;
    return pad2(Math.floor(mins / 60)) + ':' + pad2(mins % 60);
  }
  function fmtClock(ms) {
    var d = new Date(ms);
    try { return d.toLocaleTimeString('ar-EG', { hour: 'numeric', minute: '2-digit' }); }
    catch (e) { return pad2(d.getHours()) + ':' + pad2(d.getMinutes()); }
  }
  function repeatWindow() {
    var from = hmMin(repeat.from), to = hmMin(repeat.to);
    var span = to - from;
    if (span <= 0) span += 1440;              // same time at both ends = all day
    return { from: from, span: span, step: Math.max(5, +repeat.minutes || 15) };
  }
  // the next fire strictly after nowMs, inside the daily window
  function repeatNext(nowMs) {
    var w = repeatWindow();
    var step = w.step * 60000;
    var midnight = new Date(nowMs); midnight.setHours(0, 0, 0, 0);
    // d = -1 covers an overnight window that began yesterday and is still running
    for (var d = -1; d <= 2; d++) {
      var dayStart = midnight.getTime() + d * 86400000;
      var start = dayStart + w.from * 60000;
      var end = start + w.span * 60000;
      if (nowMs > end) continue;
      var k = Math.ceil((nowMs - start) / step);
      if (k < 0) k = 0;
      var t = start + k * step;
      if (t <= nowMs) t += step;
      if (t <= end) return t;
    }
    return null;
  }
  // Each slot is a clock time plus how many days after the window's first day it
  // falls, so an overnight window dates its after-midnight slots on the next day.
  function repeatSlots() {
    var w = repeatWindow(), out = [];
    for (var m = 0; m <= w.span && out.length < 400; m += w.step) {
      var abs = w.from + m;
      out.push({ abs: abs, day: Math.floor(abs / 1440), clock: ((abs % 1440) + 1440) % 1440 });
    }
    // an all-day window (same start and end) ends on the slot it began with
    if (out.length > 1 && out[out.length - 1].clock === out[0].clock) out.pop();
    return out;
  }
  function saveRepeat() { save(K.repeat, repeat); }

  function scheduleRepeat() {
    if (repTimer) { clearTimeout(repTimer); repTimer = null; }
    if (!repeat.on) { repeat.nextAt = null; saveRepeat(); updateRepeatUI(); return; }
    var now = Date.now();
    var next = repeatNext(now);
    if (next == null) { repeat.nextAt = null; saveRepeat(); updateRepeatUI(); return; }
    repeat.nextAt = next;
    saveRepeat();
    updateRepeatUI();
    repTimer = setTimeout(fireRepeat, Math.max(1500, Math.min(next - now, 2000000000)));
  }

  function fireRepeat() {
    repTimer = null;
    if (!repeat.on) return;
    if (repeat.nextAt && Date.now() < repeat.nextAt - 5000) { scheduleRepeat(); return; }
    repeat.lastAt = Date.now();
    notify('ذكر', repText());
    if (navigator.vibrate) { try { navigator.vibrate([120, 80, 120]); } catch (e) {} }
    scheduleRepeat();
  }

  function updateRepeatUI() {
    var on = !!repeat.on;
    var banner = $('#repeatBanner'), btxt = $('#repeatBannerText');
    if (banner) {
      banner.hidden = !on;
      if (on && btxt) {
        btxt.textContent = '🔔 «' + repText() + '» كل ' + repEvery(repeat.minutes) +
          (repeat.nextAt ? ' — الجاي ' + fmtClock(repeat.nextAt) : '');
      }
    }
    var btn = $('#repToggle');
    if (btn) btn.textContent = on ? 'وقّف التذكير' : 'شغّل التذكير دلوقتي';
    var st = $('#repStatus');
    if (st) {
      if (!on) st.textContent = 'متوقف. لما تشغّله بيفضل يذكّرك طول ما التطبيق مفتوح.';
      else if (!('Notification' in window) || Notification.permission !== 'granted')
        st.textContent = 'شغال، بس التنبيهات مش مسموحة — اضغط «اسمح بالتنبيهات» تحت.';
      else st.textContent = 'شغال — التنبيه الجاي ' + (repeat.nextAt ? fmtClock(repeat.nextAt) : '—');
    }
    var info = $('#repIcsInfo');
    if (info) {
      var w = repeatWindow();
      info.textContent = 'هينزل ملف فيه ' + ar(repeatSlots().length) + ' تذكير يومي من ' +
        ar(hhmm(w.from)) + ' لـ ' + ar(hhmm(w.from + w.span)) + '، كل ' + repEvery(repeat.minutes) + '.';
    }
  }

  function icsEsc(s) {
    return String(s || '').replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');
  }
  function icsFold(line) {
    if (!window.TextEncoder) return line;
    var enc = new TextEncoder(), out = [], cur = '', bytes = 0, limit = 73;
    for (var i = 0; i < line.length; i++) {
      var ch = line[i];
      var b = enc.encode(ch).length;
      if (bytes + b > limit) { out.push(cur); cur = ' '; bytes = 1; }
      cur += ch;
      bytes += b;
    }
    out.push(cur);
    return out.join('\r\n');
  }

  // One small daily-recurring event per time slot: Google/iOS calendars do not
  // support sub-daily RRULEs, so this is the only shape that repeats reliably.
  function repeatIcs() {
    function z(n) { return (n < 10 ? '0' : '') + n; }
    var now = new Date();
    var stamp = now.getUTCFullYear() + z(now.getUTCMonth() + 1) + z(now.getUTCDate()) + 'T' +
      z(now.getUTCHours()) + z(now.getUTCMinutes()) + z(now.getUTCSeconds()) + 'Z';
    var base = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
    var summary = icsEsc(repText());
    var lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//adhkar//dhikr-repeat//AR',
      'CALSCALE:GREGORIAN', 'METHOD:PUBLISH', 'X-WR-CALNAME:أذكار'];
    repeatSlots().forEach(function (slot, i) {
      var d = new Date(base.getFullYear(), base.getMonth(), base.getDate() + slot.day);
      var ymd = d.getFullYear() + z(d.getMonth() + 1) + z(d.getDate());
      var hm = hhmm(slot.clock).replace(':', '');
      lines.push('BEGIN:VEVENT');
      lines.push('UID:adhkar-repeat-' + repeat.minutes + '-' + hm + '-' + i + '@adhkar');
      lines.push('DTSTAMP:' + stamp);
      lines.push('DTSTART:' + ymd + 'T' + hm + '00');
      lines.push('DURATION:PT5M');
      lines.push('RRULE:FREQ=DAILY');
      lines.push('SUMMARY:' + summary);
      lines.push('DESCRIPTION:' + icsEsc('تذكير من تطبيق أذكار — كل ' + repEvery(repeat.minutes)));
      lines.push('TRANSP:TRANSPARENT');
      lines.push('BEGIN:VALARM', 'ACTION:DISPLAY', 'DESCRIPTION:' + summary, 'TRIGGER:PT0M', 'END:VALARM');
      lines.push('END:VEVENT');
    });
    lines.push('END:VCALENDAR');
    return lines.map(icsFold).join('\r\n') + '\r\n';
  }

  function downloadRepeatIcs() {
    var text = repeatIcs();
    var blob = new Blob([text], { type: 'text/calendar;charset=utf-8' });
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = 'adhkar-dhikr-repeat.ics';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 8000);
  }

  function renderRepeatControls() {
    var chips = $('#dhikrChips');
    if (chips) {
      chips.innerHTML = '';
      PRESETS.forEach(function (p) {
        var b = document.createElement('button');
        b.type = 'button';
        b.textContent = p;
        b.setAttribute('aria-pressed', repPicks().indexOf(p) !== -1 ? 'true' : 'false');
        b.addEventListener('click', function () {
          togglePick(p);
          saveRepeat();
          syncRepeatControls();
        });
        chips.appendChild(b);
      });
    }
    var inp = $('#dhikrText');
    if (inp) inp.value = repeat.text || '';
    var f = $('#repFrom'), t = $('#repTo');
    if (f) f.value = repeat.from || '08:00';
    if (t) t.value = repeat.to || '23:00';
    syncRepeatControls();
  }

  function syncRepeatControls() {
    var chips = document.querySelectorAll('#dhikrChips button');
    for (var i = 0; i < chips.length; i++) {
      var on = repPicks().indexOf(chips[i].textContent) !== -1;
      chips[i].classList.toggle('on', on);
      chips[i].setAttribute('aria-pressed', on ? 'true' : 'false');
    }
    var segs = document.querySelectorAll('#intervalSeg button');
    for (var j = 0; j < segs.length; j++) {
      segs[j].classList.toggle('on', +segs[j].dataset.min === +repeat.minutes);
    }
    updateRepeatUI();
  }
  /* repeat-module-end */

  /* ---------- speech ---------- */
  var synth = window.speechSynthesis;
  var voices = [];
  var currentUtter = null;
  var lastQuick = false;

  var TASHKEEL = /[\u0610-\u061A\u064B-\u065F\u0670\u06D6-\u06ED]/g;

  function plainText(t) {
    return String(t || '')
      .replace(TASHKEEL, '')
      .replace(/\u0671/g, '\u0627')      /* ألف وصل -> ألف */
      .replace(/[\u0640\u06E5\u06E6]/g, '')
      .replace(/\u0649/g, '\u064A')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function arVoices() {
    var list = (synth && synth.getVoices()) || [];
    return list.filter(function (v) { return /^ar/i.test(v.lang); });
  }

  function voiceScore(v) {
    var s = 0;
    if (/^ar-eg/i.test(v.lang)) s += 60;
    else if (/^ar-sa/i.test(v.lang)) s += 20;
    else s += 10;
    if (v.localService) s += 15;
    if (/egypt|masry|مصر/i.test(v.name)) s += 20;
    if (/compact|network|espeak/i.test(v.name)) s -= 10;
    return s;
  }

  function pickVoice() {
    var list = arVoices();
    var want = state.settings.voiceURI;
    if (want) {
      for (var i = 0; i < list.length; i++) if (list[i].voiceURI === want) return list[i];
    }
    if (!list.length) return null;
    var best = null, bestScore = -1;
    list.forEach(function (v) {
      var sc = voiceScore(v);
      if (sc > bestScore) { bestScore = sc; best = v; }
    });
    return best;
  }

  function loadVoices() {
    if (!synth) return;
    var list = arVoices().slice().sort(function (a, b) { return voiceScore(b) - voiceScore(a); });
    var sel = $('#voiceSel');
    sel.innerHTML = '';
    var chosen = pickVoice();
    var auto = document.createElement('option');
    auto.value = '';
    auto.textContent = chosen ? 'تلقائي — ' + chosen.name + ' (' + chosen.lang + ')' : 'تلقائي (مفيش صوت عربي)';
    sel.appendChild(auto);
    list.forEach(function (v) {
      var o = document.createElement('option');
      o.value = v.voiceURI;
      o.textContent = v.name + ' — ' + v.lang + (v.localService ? ' · محلي' : ' · أونلاين');
      sel.appendChild(o);
    });
    if (state.settings.voiceURI) sel.value = state.settings.voiceURI;
    var hint = $('#voiceHint');
    if (!synth) hint.textContent = 'القراءة الآلية مش مدعومة في المتصفح ده.';
    else if (!list.length) hint.textContent = 'مفيش صوت عربي على الجهاز. على أندرويد: الإعدادات ← اللغة ← تحويل النص لكلام ← نزّل العربية (مصر). على الآيفون: الإعدادات ← إمكانية الوصول ← المحتوى المنطوق ← الأصوات ← العربية.';
    else hint.textContent = 'الأصوات العربية على جهازك: ' + list.length + '. جرّب «جرّب الصوت» واختار الأنسب.';
    var nv = $('#natq');
    if (nv) nv.value = state.settings.natq || 'plain';
    var rv = $('#rateVal');
    if (rv) rv.textContent = (state.settings.rate || 0.85).toFixed(2);
  }

  function speakItem(it, onEnd) {
    if (!synth) { onEnd && onEnd(); return; }
    var plainFirst = (state.settings.natq || 'plain') !== 'diac';
    var variants = plainFirst ? [plainText(it.tts), it.tts] : [it.tts, plainText(it.tts)];
    var tried = 0;

    function attempt() {
      var text = variants[tried] || variants[0];
      try { synth.cancel(); } catch (e) {}
      var u = new SpeechSynthesisUtterance(text);
      var v = pickVoice();
      if (v) u.voice = v;
      u.lang = v ? v.lang : 'ar-EG';
      u.rate = state.settings.rate || 0.85;
      u.pitch = 1;
      var t0 = Date.now();
      u.onend = function () {
        currentUtter = null;
        var ms = Date.now() - t0;
        var tooFast = ms < Math.max(900, text.length * 16);
        if (tooFast && tried === 0) { tried = 1; attempt(); return; }
        lastQuick = tooFast;
        onEnd && onEnd();
      };
      u.onerror = function () {
        currentUtter = null;
        if (tried === 0) { tried = 1; attempt(); return; }
        lastQuick = true;
        onEnd && onEnd();
      };
      currentUtter = u;
      synth.speak(u);
    }
    attempt();
  }

  /* ---------- audio files (audio/<id>.mp3), TTS as fallback ---------- */
  var audioEl = new Audio();
  audioEl.preload = 'none';

  function probeAudio() {
    DATA.items.forEach(function (it) {
      fetch('audio/' + it.id + '.mp3', { method: 'HEAD' }).then(function (r) {
        state.audio[it.id] = r.ok;
        var card = listEl && listEl.querySelector('.card[data-id="' + it.id + '"]');
        if (card) { var rc = card.querySelector('.rec'); if (rc) rc.hidden = !r.ok; }
        if (it.id === player.id) updateModeLabel();
      }).catch(function () { state.audio[it.id] = false; });
    });
  }

  /* ---------- rendering ---------- */
  var listEl = $('#list');

  function listIds() { return DATA.lists[state.list]; }
  function counts() { return state.progress.counts[state.list]; }

  function render() {
    listEl.innerHTML = '';
    listIds().forEach(function (id) {
      var it = BY_ID[id];
      var el = document.createElement('article');
      el.className = 'card';
      el.dataset.id = id;
      el.innerHTML =
        '<div class="card-head"><span class="card-title"></span><span class="rec" hidden>🎙 تسجيل</span><span class="card-count"></span></div>' +
        '<p class="card-text"></p>' +
        '<div class="card-foot">' +
        '<button class="tap" type="button"></button>' +
        '<button class="mini one" type="button" aria-label="استمع لهذا الذكر">▶ استمع</button>' +
        '<button class="mini reset" type="button" aria-label="تصفير">↺</button>' +
        '</div>' +
        (it.fadl || it.source ? '<details><summary>الفضل والمصدر</summary><p>' +
          (it.fadl ? it.fadl + '<br>' : '') + (it.source ? '<span style="opacity:.75">' + it.source + '</span>' : '') +
          '</p></details>' : '');
      el.querySelector('.card-title').textContent = it.title;
      el.querySelector('.card-text').textContent = it.text;

      el.querySelector('.tap').addEventListener('click', function () { bump(id); });
      el.querySelector('.reset').addEventListener('click', function () { setCount(id, 0); });
      el.querySelector('.one').addEventListener('click', function () { playOne(id); });
      listEl.appendChild(el);
    });
    updateCards();
  }

  function updateCards() {
    var c = counts();
    var done = 0;
    listEl.querySelectorAll('.card').forEach(function (el) {
      var id = el.dataset.id;
      var it = BY_ID[id];
      var n = Math.min(c[id] || 0, it.count);
      var complete = n >= it.count;
      if (complete) done++;
      el.classList.toggle('done', complete);
      el.classList.toggle('active', player.id === id);
      var rec = el.querySelector('.rec');
      if (rec) rec.hidden = !state.audio[id];
      var cc = el.querySelector('.card-count');
      cc.textContent = ar(n) + ' / ' + ar(it.count);
      cc.classList.toggle('done', complete);
      var tap = el.querySelector('.tap');
      tap.textContent = complete ? 'تمّ ✓' : (it.count > 1 ? 'عدّ — باقي ' + ar(it.count - n) : 'خلّصته');
    });
    var total = listIds().length;
    $('#progressBar').style.width = (total ? (done / total) * 100 : 0) + '%';
    $('#progressText').textContent = ar(done) + ' من ' + ar(total);
    $('#doneBanner').hidden = done < total || total === 0;
    $('#doneBanner').querySelector('span').textContent =
      state.list === 'morning' ? 'تقبّل الله منك، وبارك في يومك.' : 'تقبّل الله منك، وبارك في ليلتك.';
  }

  function setCount(id, n) {
    var it = BY_ID[id];
    var c = counts();
    c[id] = Math.max(0, Math.min(n, it.count));
    save(K.progress, state.progress);
    updateCards();
  }
  function bump(id) {
    var it = BY_ID[id];
    var c = counts();
    var n = (c[id] || 0) + 1;
    if (n > it.count) n = it.count;
    if (it.count === 1 && (c[id] || 0) >= 1) n = 0; // single dhikr: tap again un-checks
    c[id] = n;
    save(K.progress, state.progress);
    updateCards();
    if (navigator.vibrate) { try { navigator.vibrate(12); } catch (e) {} }
  }

  /* ---------- player ---------- */
  var player = { id: null, i: 0, playing: false, paused: false };

  function hasArabicVoice() {
    var vs = (synth && synth.getVoices()) || voices || [];
    for (var i = 0; i < vs.length; i++) if (/^ar/i.test(vs[i].lang)) return true;
    return false;
  }

  function updateModeLabel() {
    var el = $('#nowMode');
    if (!player.id) { el.textContent = ''; el.hidden = true; return; }
    el.hidden = false;
    el.textContent = state.audio[player.id] ? '🎙 تسجيل'
      : (hasArabicVoice() ? 'صوت آلي مؤقت' : 'صوت آلي — مفيش صوت عربي على الجهاز');
  }

  function setPlayingUI(on) {
    document.body.classList.toggle('playing', !!on);
    $('#playBtn').setAttribute('aria-label', on ? 'إيقاف مؤقت' : 'تشغيل');
  }

  function scrollToCard(id) {
    var el = listEl.querySelector('.card[data-id="' + id + '"]');
    if (el) el.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }

  function startAt(i, autoplay) {
    var ids = listIds();
    if (!ids.length) return;
    player.i = (i + ids.length) % ids.length;
    player.id = ids[player.i];
    $('#nowTitle').textContent = BY_ID[player.id].title;
    updateModeLabel();
    updateCards();
    scrollToCard(player.id);
    if (autoplay !== false) startCurrent();
  }

  function startCurrent() {
    var it = BY_ID[player.id];
    if (!it) return;
    player.playing = true;
    player.paused = false;
    lastQuick = false;
    setPlayingUI(true);

    if (state.audio[it.id]) {
      if (synth) synth.cancel();
      audioEl.src = 'audio/' + it.id + '.mp3';
      audioEl.play().catch(function () {
        state.audio[it.id] = false;
        updateModeLabel();
        speakItem(it, advance);
      });
      return;
    }
    speakItem(it, advance);
  }

  function advance() {
    if (!player.playing) return;
    if (lastQuick) {
      stopAll();
      $('#nowTitle').textContent = 'مفيش صوت عربي على الجهاز';
      return;
    }
    var ids = listIds();
    if (player.i >= ids.length - 1) {
      player.playing = false;
      setPlayingUI(false);
      return;
    }
    startAt(player.i + 1, true);
  }

  function stopAll() {
    player.playing = false;
    setPlayingUI(false);
    if (synth) synth.cancel();
    try { audioEl.pause(); } catch (e) {}
  }

  function playOne(id) {
    // jump the queue to this dhikr, switching list if needed
    if (DATA.lists[state.list].indexOf(id) === -1) {
      state.list = BY_ID[id].group === 'e' ? 'evening' : 'morning';
      syncTabs();
      render();
    }
    var i = listIds().indexOf(id);
    stopAll();
    startAt(i, true);
  }

  audioEl.addEventListener('ended', function () { advance(); });
  audioEl.addEventListener('error', function () {
    if (!player.id) return;
    state.audio[player.id] = false;
    updateModeLabel();
    if (player.playing) speakItem(BY_ID[player.id], advance);
  });

  /* ---------- tabs ---------- */
  function syncTabs() {
    document.querySelectorAll('.tab').forEach(function (t) {
      t.classList.toggle('active', t.dataset.list === state.list);
    });
  }

  /* ---------- settings ---------- */
  function renderReminders() {
    var wrap = $('#reminders');
    wrap.innerHTML = '';
    state.reminders.forEach(function (r) {
      var row = document.createElement('div');
      row.className = 'reminder';
      var t = document.createElement('input');
      t.type = 'time'; t.value = r.time;
      t.addEventListener('change', function () { r.time = t.value || '08:00'; persistReminders(); });
      var x = document.createElement('input');
      x.type = 'text'; x.value = r.text; x.placeholder = 'نص التنبيه';
      x.addEventListener('input', function () { r.text = x.value; persistReminders(); });
      var del = document.createElement('button');
      del.type = 'button'; del.textContent = '×'; del.setAttribute('aria-label', 'احذف');
      del.addEventListener('click', function () {
        state.reminders = state.reminders.filter(function (q) { return q.id !== r.id; });
        persistReminders(); renderReminders();
      });
      row.appendChild(t); row.appendChild(x); row.appendChild(del);
      wrap.appendChild(row);
    });
  }
  function persistReminders() { save(K.reminders, state.reminders); mirror(); }

  function ics() {
    function z(n) { return (n < 10 ? '0' : '') + n; }
    var d = new Date();
    var stamp = d.getUTCFullYear() + z(d.getUTCMonth() + 1) + z(d.getUTCDate()) + 'T' +
      z(d.getUTCHours()) + z(d.getUTCMinutes()) + z(d.getUTCSeconds()) + 'Z';
    var lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//adhkar//AR//', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH'];
    state.reminders.filter(function (r) { return r.on; }).forEach(function (r, k) {
      var p = r.time.split(':');
      var start = dayKey().replace(/-/g, '') + 'T' + p[0] + p[1] + '00';
      lines.push('BEGIN:VEVENT');
      lines.push('UID:adhkar-' + k + '-' + r.time.replace(':', '') + '@adhkar');
      lines.push('DTSTAMP:' + stamp);
      lines.push('DTSTART:' + start);
      lines.push('DURATION:PT5M');
      lines.push('RRULE:FREQ=DAILY');
      lines.push('SUMMARY:' + r.text);
      lines.push('BEGIN:VALARM', 'ACTION:DISPLAY', 'DESCRIPTION:' + r.text, 'TRIGGER:PT0M', 'END:VALARM');
      lines.push('END:VEVENT');
    });
    lines.push('END:VCALENDAR');
    var blob = new Blob([lines.join('\r\n')], { type: 'text/calendar;charset=utf-8' });
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url; a.download = 'adhkar-reminders.ics';
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 4000);
  }

  /* ---------- wiring ---------- */
  function bind() {
    document.querySelectorAll('.tab').forEach(function (t) {
      t.addEventListener('click', function () {
        if (state.list === t.dataset.list) return;
        state.list = t.dataset.list;
        syncTabs(); render();
      });
    });

    $('#playBtn').addEventListener('click', function () {
      if (player.playing) { stopAll(); return; }
      if (player.id && listIds().indexOf(player.id) !== -1) { startAt(player.i, true); return; }
      startAt(0, true);
    });
    $('#nextBtn').addEventListener('click', function () {
      var was = player.playing;
      startAt((player.id ? player.i + 1 : 0), was);
      if (!was) { $('#nowTitle').textContent = BY_ID[listIds()[player.i]].title; }
    });
    $('#prevBtn').addEventListener('click', function () {
      var was = player.playing;
      startAt((player.id ? player.i - 1 : 0), was);
    });

    $('#settingsBtn').addEventListener('click', function () {
      $('#sheet').hidden = false;
      notifState(); renderReminders(); loadVoices();
    });
    $('#closeSheet').addEventListener('click', function () { $('#sheet').hidden = true; });
    $('#sheet').addEventListener('click', function (e) { if (e.target.id === 'sheet') $('#sheet').hidden = true; });

    $('#askPerm').addEventListener('click', function () {
      if (!('Notification' in window)) return;
      Notification.requestPermission().then(function () { notifState(); });
    });
    $('#testNotif').addEventListener('click', function () {
      notify('أذكار', 'صل على النبي ﷺ — ده تنبيه تجريبي.').then(function (ok) {
        if (!ok) alert('التنبيهات مش مفعّلة. اسمح بيها الأول من الزرار اللي فوق.');
      });
    });
    $('#addReminder').addEventListener('click', function () {
      state.reminders.push({ id: 'r' + Date.now(), time: '08:00', text: 'اذكر الله', on: true });
      persistReminders(); renderReminders();
    });
    $('#icsBtn').addEventListener('click', ics);

    // repeating dhikr reminder
    renderRepeatControls();
    $('#dhikrText').addEventListener('input', function (e) {
      repeat.text = e.target.value;
      saveRepeat();
      syncRepeatControls();
    });
    document.querySelectorAll('#intervalSeg button').forEach(function (b) {
      b.addEventListener('click', function () {
        repeat.minutes = +b.dataset.min;
        saveRepeat();
        syncRepeatControls();
        if (repeat.on) scheduleRepeat();
      });
    });
    ['#repFrom', '#repTo'].forEach(function (sel) {
      var el = $(sel);
      if (!el) return;
      el.addEventListener('change', function () {
        if (sel === '#repFrom') repeat.from = el.value || '08:00';
        else repeat.to = el.value || '23:00';
        saveRepeat();
        syncRepeatControls();
        if (repeat.on) scheduleRepeat();
      });
    });
    $('#repToggle').addEventListener('click', function () {
      repeat.on = !repeat.on;
      if (repeat.on && 'Notification' in window && Notification.permission === 'default') {
        Notification.requestPermission().then(function () { notifState(); });
      }
      saveRepeat();
      scheduleRepeat();
    });
    $('#repTest').addEventListener('click', function () {
      notify('ذكر', repText()).then(function (ok) {
        if (!ok) alert('التنبيهات مش مفعّلة. اسمح بيها الأول من زرار «اسمح بالتنبيهات».');
      });
    });
    $('#repIcs').addEventListener('click', downloadRepeatIcs);
    $('#repeatStop').addEventListener('click', function () {
      repeat.on = false;
      saveRepeat();
      scheduleRepeat();
    });

    $('#voiceSel').addEventListener('change', function (e) {
      state.settings.voiceURI = e.target.value; save(K.settings, state.settings);
    });
    $('#rate').addEventListener('input', function (e) {
      state.settings.rate = parseFloat(e.target.value); save(K.settings, state.settings);
      if ($('#rateVal')) $('#rateVal').textContent = state.settings.rate.toFixed(2);
    });
    var natq = $('#natq');
    if (natq) natq.addEventListener('change', function (e) {
      state.settings.natq = e.target.value; save(K.settings, state.settings);
    });
    var tryBtn = $('#tryVoice');
    if (tryBtn) tryBtn.addEventListener('click', function () {
      stopAll();
      var ids = listIds();
      speakItem(BY_ID[ids[0]], null);
    });
    $('#resetBtn').addEventListener('click', function () {
      state.progress.counts[state.list] = {};
      save(K.progress, state.progress); updateCards();
    });

    document.addEventListener('visibilitychange', function () {
      if (!document.hidden) { tick(); catchUp(); if (repeat.on) scheduleRepeat(); }
    });
    window.addEventListener('focus', function () { tick(); catchUp(); if (repeat.on) scheduleRepeat(); });
  }

  /* ---------- boot ---------- */
  function boot() {
    var d = new Date();
    try {
      $('#today').textContent = d.toLocaleDateString('ar-EG', { weekday: 'long', day: 'numeric', month: 'long' });
    } catch (e) { $('#today').textContent = dayKey(); }
    $('#about').textContent = 'أذكار الصباح والمساء — نص الأذكار من قاعدة بيانات مفتوحة المصدر (Seen-Arabic/Morning-And-Evening-Adhkar-DB). ' +
      'التسجيلات الصوتية تُضاف باسم كل ذكر؛ ولو مش موجودة بيقرأها الجهاز بصوته.';
    $('#rate').value = state.settings.rate || 0.85;
    if ($('#rateVal')) $('#rateVal').textContent = (state.settings.rate || 0.85).toFixed(2);

    bind();
    syncTabs();
    render();
    updateModeLabel();
    loadVoices();
    if (synth) { synth.onvoiceschanged = loadVoices; }
    regSW();
    probeAudio();
    mirror();
    notifState();

    setInterval(tick, 20000);
    setTimeout(catchUp, 1500);
    scheduleRepeat();

    // periodic background sync (Android/Chrome installed PWA) — best effort
    if ('serviceWorker' in navigator && 'periodicSync' in (window.ServiceWorkerRegistration.prototype || {})) {
      navigator.serviceWorker.ready.then(function (reg) {
        if (!('periodicSync' in reg)) return;
        navigator.permissions.query({ name: 'periodic-background-sync' }).then(function (st) {
          if (st.state !== 'granted') return;
          reg.periodicSync.register('adhkar-reminders', { minInterval: 15 * 60 * 1000 }).catch(function () {});
        }).catch(function () {});
      });
    }
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();

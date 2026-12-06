// ==UserScript==
// @name         Site Behavior Probe
// @namespace    probe.site.behavior
// @version      1.1.0
// @description  Записывает поведение страницы (DOM, события, CSS-анимации, таймеры, сеть и др.). Кнопки: Старт / Стоп / Сохранить лог.
// @match        https://example.com/*
// @run-at       document-start
// @grant        none
// ==/UserScript==

(function () {
  'use strict';
  if (window.__siteProbeLoaded) return;
  window.__siteProbeLoaded = true;

  // ===================== НАСТРОЙКИ (меняет Claude под задачу) =====================
  const CONFIG = {
    // какие модули писать по умолчанию (пользователь может переключить галочками в панели)
    modules: {
      dom: true,          // изменения DOM: добавление/удаление узлов, атрибуты, текст
      listeners: true,    // кто и на что вешает обработчики событий (addEventListener)
      dispatch: false,    // реальные срабатывания событий (click, input, ... без значений)
      animations: true,   // CSS-анимации/переходы, element.animate()
      timers: true,       // setTimeout / setInterval / requestAnimationFrame
      network: true,      // fetch, XHR, WebSocket, EventSource, sendBeacon
      storage: true,      // localStorage / sessionStorage / имена cookie
      navigation: true,   // pushState/replaceState, popstate, visibility, load
      observers: true,    // IntersectionObserver / ResizeObserver / customElements / attachShadow
      errors: true,       // ошибки и console.error/warn
    },
    rootSelector: '',                 // ограничить DOM-модуль этим селектором ('' = вся страница)
    dispatchEvents: ['click', 'dblclick', 'input', 'change', 'submit', 'focusin', 'pointerdown', 'dragstart', 'drop'],
    sampleEvents: { scroll: 250, wheel: 250, mousemove: 500, pointermove: 500 },   // тип: не чаще раза в N мс
    perKeyPerSecond: 20,              // защита от шума: не больше N записей на один ключ в секунду
    maxEvents: 20000,
    maxStr: 200,
    stackDepth: 4,
    captureBodies: false,             // включается отдельно в панели; по умолчанию выключено
    captureBodyOrigins: [],            // дополнительные разрешённые origin; same-origin разрешён автоматически
    captureBodyMethods: ['POST', 'PUT', 'PATCH'],
    bodyMax: 4096,                     // максимальная длина текстового превью после редактирования секретов
    maxShadowRoots: 300,
    exposeApi: true,                  // window.__siteProbe.{start,stop,report,snapshot} для консоли
    autoStart: false,
  };
  // =================================================================================

  const VERSION = '1.1.0';
  const MODS_ON = Object.assign({}, CONFIG.modules);
  const ORIG_ADD = EventTarget.prototype.addEventListener;
  const ORIG_REMOVE = EventTarget.prototype.removeEventListener;
  const ORIG_MO = window.MutationObserver;
  const ORIG_SETTIMEOUT = window.setTimeout;

  let recording = false, startedAt = 0, stoppedAt = 0;
  let log = [];
  let dropped = 0;
  let netSeq = 0;
  const counts = {};
  const suppressed = {};
  const rafSites = new Map();
  const snapshots = [];
  const registry = [];                       // известные обработчики: {el, type, fn, opts, st}
  const rate = new Map();
  let uiUpdate = () => {};
  let host = null, shadow = null;
  const knownShadowRoots = [];
  const domObservers = new Map();
  let activePicker = null;

  // ---------- вспомогательное ----------
  const nowMs = () => Math.round((performance.now() - startedAt) * 10) / 10;
  const trunc = (s, n) => { s = String(s); n = n || CONFIG.maxStr; return s.length > n ? s.slice(0, n) + '…(+' + (s.length - n) + ')' : s; };
  const isProbeNode = (n) => { try { return !!n && !!host && (n === host || (n.nodeType && host.contains(n)) || (n.getRootNode && n.getRootNode() === shadow)); } catch (e) { return false; } };

  function describe(el) {
    try {
      if (!el) return String(el);
      if (el === window) return 'window';
      if (el === document) return 'document';
      if (el.nodeType === 3) return '#text';
      if (!el.tagName) return trunc((el.constructor && el.constructor.name) || typeof el, 60);
      let s = el.tagName.toLowerCase();
      if (el.id) s += '#' + trunc(el.id, 40);
      const cls = typeof el.className === 'string' ? el.className.trim() : '';
      if (cls) s += '.' + cls.split(/\s+/).slice(0, 4).map((c) => trunc(c, 30)).join('.');
      return s;
    } catch (e) { return '?'; }
  }
  function fnDesc(fn) {
    try {
      if (typeof fn === 'function') return (fn.name || 'anonymous') + ' :: ' + trunc(Function.prototype.toString.call(fn).replace(/\s+/g, ' '), 160);
      if (fn && typeof fn.handleEvent === 'function') return 'handleEvent :: ' + trunc(Function.prototype.toString.call(fn.handleEvent).replace(/\s+/g, ' '), 160);
      return String(fn);
    } catch (e) { return '?'; }
  }
  // skip = число «своих» кадров, которые нужно пропустить (stk вызывается прямо из обёртки => 2)
  function stk(skip) {
    try {
      const lines = String(new Error().stack || '').split('\n').slice(1 + (skip || 0));
      return lines.map((l) => trunc(l.trim(), 150)).slice(0, CONFIG.stackDepth);
    } catch (e) { return []; }
  }
  const SENSITIVE = /token|key|auth|sig|pass|secret|session|jwt|code|cookie|bearer|csrf|otp|pwd/i;
  function safeUrl(u) {
    try {
      const x = new URL(String(u), location.href);
      const qs = [];
      x.searchParams.forEach((v, k) => { qs.push(k + '=' + ((SENSITIVE.test(k) || v.length >= 32) ? '[redacted]' : trunc(v, 40))); });
      return x.origin + x.pathname + (qs.length ? '?' + qs.join('&') : '');
    } catch (e) { return trunc(u, 120); }
  }
  function sizeOf(d) {
    try {
      if (d == null) return 0;
      if (typeof d === 'string') return d.length;
      if (d.byteLength != null) return d.byteLength;
      if (d.size != null) return d.size;
      return -1;
    } catch (e) { return -1; }
  }
  const SENSITIVE_FIELD = /(?:pass(?:word)?|passwd|pwd|secret|authorization|proxy[-_]?authorization|cookie|csrf|xsrf|session(?:id)?|jwt|access[-_]?token|refresh[-_]?token|id[-_]?token|api[-_]?key|client[-_]?secret|otp|pin|cvv|ssn|card(?:number)?|email|phone|address)/i;
  function bodyCaptureAllowed(url, method) {
    if (!CONFIG.captureBodies) return false;
    if (!CONFIG.captureBodyMethods.includes(String(method || 'GET').toUpperCase())) return false;
    try {
      const u = new URL(String(url), location.href);
      return u.origin === location.origin || CONFIG.captureBodyOrigins.includes(u.origin);
    } catch (e) { return false; }
  }
  function redactTextBody(value) {
    let s = String(value == null ? '' : value);
    s = s
      .replace(/(\b(?:authorization|proxy-authorization)\s*[:=]\s*)(?:(?:Bearer|Basic)\s+)?[^\s,;"']+/ig, '$1[REDACTED]')
      .replace(/\bBearer\s+[A-Za-z0-9._~+\/-]+=*/ig, 'Bearer [REDACTED]')
      .replace(/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g, '[JWT REDACTED]')
      .replace(/(\b(?:access_token|refresh_token|id_token|token|password|passwd|secret|api_key|client_secret|csrf|xsrf|sessionid)\s*[=:]\s*)([^&\s,;"']+)/ig, '$1[REDACTED]')
      .replace(/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/ig, '[EMAIL REDACTED]');
    return s;
  }
  function redactStructured(value, key, depth) {
    if (SENSITIVE_FIELD.test(String(key || ''))) return '[REDACTED]';
    if (depth > 12) return '[DEPTH LIMIT]';
    if (Array.isArray(value)) return value.slice(0, 200).map((v) => redactStructured(v, '', depth + 1));
    if (value && typeof value === 'object') {
      const out = {};
      Object.keys(value).slice(0, 300).forEach((k) => { out[k] = redactStructured(value[k], k, depth + 1); });
      return out;
    }
    return typeof value === 'string' ? redactTextBody(value) : value;
  }
  function safeBodyText(text, contentType) {
    const raw = String(text == null ? '' : text);
    const ct = String(contentType || '').toLowerCase();
    try {
      if (ct.includes('application/json') || /^[\s]*[\[{]/.test(raw)) {
        return JSON.stringify(redactStructured(JSON.parse(raw), '', 0));
      }
    } catch (e) {}
    try {
      if (ct.includes('application/x-www-form-urlencoded')) {
        const p = new URLSearchParams(raw), out = new URLSearchParams();
        p.forEach((v, k) => out.append(k, SENSITIVE_FIELD.test(k) ? '[REDACTED]' : redactTextBody(v)));
        return out.toString();
      }
    } catch (e) {}
    return redactTextBody(raw);
  }
  function bodyPreview(body, contentType) {
    const ct = String(contentType || '');
    if (body == null) return null;
    if (typeof body === 'string') return { kind: 'text', contentType: ct, inputBytes: body.length, preview: trunc(safeBodyText(body.length > CONFIG.bodyMax * 4 ? body.slice(0, CONFIG.bodyMax * 4) : body, ct), CONFIG.bodyMax), inputTruncated: body.length > CONFIG.bodyMax * 4 };
    if (typeof URLSearchParams !== 'undefined' && body instanceof URLSearchParams) {
      const out = new URLSearchParams();
      body.forEach((v, k) => out.append(k, SENSITIVE_FIELD.test(k) ? '[REDACTED]' : redactTextBody(v)));
      return { kind: 'urlsearchparams', contentType: ct, preview: trunc(out.toString(), CONFIG.bodyMax) };
    }
    if (typeof FormData !== 'undefined' && body instanceof FormData) {
      const fields = [];
      body.forEach((v, k) => {
        if (typeof v === 'string') fields.push({ name: k, value: SENSITIVE_FIELD.test(k) ? '[REDACTED]' : trunc(redactTextBody(v), Math.min(500, CONFIG.bodyMax)) });
        else fields.push({ name: k, file: true, type: v.type || '', size: v.size || 0, contentCaptured: false });
      });
      return { kind: 'formdata', contentType: ct, fields: fields.slice(0, Math.min(100, Math.max(1, Math.floor(CONFIG.bodyMax / 100)))) };
    }
    if (typeof Blob !== 'undefined' && body instanceof Blob) {
      if (/^(text\/|application\/(?:json|[^;]+\+json|xml|x-www-form-urlencoded))/.test(ct || body.type) && body.size <= CONFIG.bodyMax * 4) {
        return body.text().then((t) => ({ kind: 'blob-text', contentType: ct || body.type, preview: trunc(safeBodyText(t, ct || body.type), CONFIG.bodyMax) }));
      }
      return { kind: 'binary-or-large-text', contentType: ct || body.type || '', size: body.size, contentCaptured: false };
    }
    if (body instanceof ArrayBuffer) return { kind: 'arraybuffer', size: body.byteLength, contentCaptured: false };
    if (ArrayBuffer.isView(body)) return { kind: 'typedarray', type: body.constructor && body.constructor.name, size: body.byteLength, contentCaptured: false };
    return { kind: 'unsupported', type: Object.prototype.toString.call(body), contentCaptured: false };
  }
  function recordRequestBody(id, url, method, body, contentType) {
    if (!bodyCaptureAllowed(url, method) || body == null) return;
    try {
      const preview = bodyPreview(body, contentType);
      Promise.resolve(preview).then((data) => {
        if (data != null) rec('network', 'request:body', { id, method: String(method).toUpperCase(), url: safeUrl(url), contentType: trunc(contentType || '', 120), requestBody: data }, 'request-body:' + id);
      }).catch((e) => rec('errors', 'body-capture-error', { id, error: trunc(e && e.message || e) }));
    } catch (e) {
      rec('errors', 'body-capture-error', { id, error: trunc(e && e.message || e) });
    }
  }
  function contentTypeFrom(headers) {
    try {
      const h = new Headers(headers || undefined);
      return h.get('content-type') || '';
    } catch (e) { return ''; }
  }
  async function captureRequestObjectBody(request, id, url, method, contentType) {
    if (!bodyCaptureAllowed(url, method) || !request.body) return;
    const ct = String(contentType || '').toLowerCase();
    if (ct && !/^(text\/|application\/(?:json|[^;]+\+json|xml|x-www-form-urlencoded))/.test(ct)) {
      rec('network', 'request:body', { id, method, url: safeUrl(url), requestBody: { kind: 'binary-or-nontext', contentType: trunc(ct, 120), contentCaptured: false } }, 'request-body:' + id);
      return;
    }
    const reader = request.clone().body.getReader();
    const chunks = [];
    const maxBytes = CONFIG.bodyMax * 4;
    let total = 0, cut = false;
    try {
      while (total < maxBytes) {
        const part = await reader.read();
        if (part.done) break;
        const chunk = part.value;
        const remaining = maxBytes - total;
        if (chunk.byteLength > remaining) {
          chunks.push(chunk.subarray(0, remaining));
          total += remaining;
          cut = true;
          break;
        }
        chunks.push(chunk);
        total += chunk.byteLength;
      }
      if (cut) { try { await reader.cancel(); } catch (e) {} }
      const bytes = new Uint8Array(total);
      let offset = 0;
      chunks.forEach((chunk) => { bytes.set(chunk, offset); offset += chunk.byteLength; });
      let textBody = new TextDecoder('utf-8').decode(bytes);
      if (cut) textBody += ' [BODY TRUNCATED AT PROBE LIMIT]';
      recordRequestBody(id, url, method, textBody, contentType);
    } catch (e) {
      try { await reader.cancel(); } catch (e2) {}
      rec('errors', 'body-capture-error', { id, error: trunc(e && e.message || e) });
    } finally {
      try { reader.releaseLock(); } catch (e) {}
    }
  }

  function limited(key) {
    const t = performance.now();
    let r = rate.get(key);
    if (!r || t - r.t0 > 1000) { r = { t0: t, n: 0 }; rate.set(key, r); }
    r.n++;
    if (r.n > CONFIG.perKeyPerSecond) { suppressed[key] = (suppressed[key] || 0) + 1; return true; }
    return false;
  }
  function rec(mod, kind, data, rateKey) {
    if (!recording || !MODS_ON[mod]) return;
    if (rateKey && limited(rateKey)) return;
    if (log.length >= CONFIG.maxEvents) { dropped++; return; }
    const e = { t: nowMs(), m: mod, k: kind };
    if (data) for (const k in data) e[k] = data[k];
    log.push(e);
    const ck = mod + ':' + kind;
    counts[ck] = (counts[ck] || 0) + 1;
    uiUpdate();
  }
  function patch(obj, name, make) {
    try {
      const orig = obj[name];
      if (typeof orig !== 'function') return;
      const p = make(orig);
      try { Object.defineProperty(p, 'name', { value: name }); } catch (e) {}
      obj[name] = p;
    } catch (e) {}
  }
  function patchCtor(name, onConstruct) {
    try {
      const Orig = window[name];
      if (typeof Orig !== 'function') return;
      window[name] = new Proxy(Orig, {
        construct(target, args, newTarget) {
          const inst = Reflect.construct(target, args, newTarget);
          try { onConstruct(inst, args); } catch (e) {}
          return inst;
        },
      });
    } catch (e) {}
  }

  // ---------- модуль: обработчики событий (реестр работает всегда) ----------
  patch(EventTarget.prototype, 'addEventListener', (orig) => function (type, fn, opts) {
    const r = orig.apply(this, arguments);
    try {
      if (!isProbeNode(this) && typeof type === 'string') {
        const st = stk(2);
        registry.push({ el: this, type, fn, opts, st });
        if (registry.length > 5000) registry.shift();
        rec('listeners', 'add', { target: describe(this), type, handler: fnDesc(fn), opts: (typeof opts === 'object' && opts) ? { capture: !!opts.capture, passive: opts.passive, once: !!opts.once } : !!opts, stack: st }, 'ladd:' + type + describe(this));
      }
    } catch (e) {}
    return r;
  });
  patch(EventTarget.prototype, 'removeEventListener', (orig) => function (type, fn) {
    try { if (!isProbeNode(this)) rec('listeners', 'remove', { target: describe(this), type: String(type), handler: fnDesc(fn) }, 'lrem:' + type); } catch (e) {}
    return orig.apply(this, arguments);
  });

  // ---------- модуль: таймеры ----------
  patch(window, 'setTimeout', (orig) => function (cb, delay) {
    try { const s = stk(2); rec('timers', 'setTimeout', { delay: Number(delay) || 0, cb: fnDesc(cb), stack: s }, 'to:' + (s[0] || '')); } catch (e) {}
    return orig.apply(this, arguments);
  });
  patch(window, 'setInterval', (orig) => function (cb, delay) {
    try { const s = stk(2); rec('timers', 'setInterval', { delay: Number(delay) || 0, cb: fnDesc(cb), stack: s }, 'iv:' + (s[0] || '')); } catch (e) {}
    return orig.apply(this, arguments);
  });
  patch(window, 'requestAnimationFrame', (orig) => function (cb) {
    try {
      if (recording && MODS_ON.timers) {
        const site = (stk(2)[0] || 'unknown');
        rafSites.set(site, (rafSites.get(site) || 0) + 1);
      }
    } catch (e) {}
    return orig.apply(this, arguments);
  });

  // ---------- модуль: сеть ----------
  patch(window, 'fetch', (orig) => function (input, init) {
    let id = 0;
    const t0 = performance.now();
    let method = 'GET', url = '', headers = null;
    try {
      id = ++netSeq;
      const isReq = typeof Request !== 'undefined' && input instanceof Request;
      method = String((init && init.method) || (isReq && input.method) || (input && input.method) || 'GET').toUpperCase();
      url = typeof input === 'string' ? input : (input && input.url) || String(input);
      headers = (init && init.headers) || (isReq && input.headers) || undefined;
      const hdrNames = [];
      try { const h = new Headers(headers); h.forEach((v, k) => hdrNames.push(k)); } catch (e) {}
      rec('network', 'fetch', { id, method, url: safeUrl(url), headerNames: hdrNames, bodyBytes: sizeOf(init && init.body), stack: stk(2) });
      if (init && Object.prototype.hasOwnProperty.call(init, 'body')) {
        recordRequestBody(id, url, method, init.body, contentTypeFrom(headers));
      } else if (isReq && input.body) {
        captureRequestObjectBody(input, id, url, method, contentTypeFrom(headers)).catch((e) => {
          rec('errors', 'body-capture-error', { id, error: trunc(e && e.message || e) });
        });
      }
    } catch (e) {}
    const p = orig.apply(this, arguments);
    try {
      p.then((res) => { rec('network', 'fetch:done', { id, status: res.status, ms: Math.round(performance.now() - t0), contentType: res.headers && res.headers.get('content-type'), bytes: res.headers && res.headers.get('content-length') }); },
             (err) => { rec('network', 'fetch:error', { id, ms: Math.round(performance.now() - t0), error: trunc((err && err.message) || err) }); });
    } catch (e) {}
    return p;
  });
  (function () {
    const X = window.XMLHttpRequest && window.XMLHttpRequest.prototype;
    if (!X) return;
    const meta = new WeakMap();
    patch(X, 'open', (orig) => function (method, url) {
      try { meta.set(this, { id: ++netSeq, method: String(method).toUpperCase(), url: safeUrl(url), rawUrl: String(url), contentType: '' }); } catch (e) {}
      return orig.apply(this, arguments);
    });
    patch(X, 'setRequestHeader', (orig) => function (name, value) {
      try {
        const m = meta.get(this);
        if (m && String(name).toLowerCase() === 'content-type') m.contentType = String(value);
      } catch (e) {}
      return orig.apply(this, arguments);
    });
    patch(X, 'send', (orig) => function (body) {
      try {
        const m = meta.get(this);
        if (m) {
          const t0 = performance.now(), xhr = this;
          rec('network', 'xhr', { id: m.id, method: m.method, url: m.url, bodyBytes: sizeOf(body), stack: stk(2) });
          recordRequestBody(m.id, m.rawUrl, m.method, body, m.contentType);
          ORIG_ADD.call(xhr, 'loadend', function () { rec('network', 'xhr:done', { id: m.id, status: xhr.status, ms: Math.round(performance.now() - t0) }); });
        }
      } catch (e) {}
      return orig.apply(this, arguments);
    });
  })();
  patchCtor('WebSocket', (ws, args) => {
    const url = safeUrl(args[0]);
    rec('network', 'ws:open', { url, stack: stk(3) });
    ORIG_ADD.call(ws, 'message', (e) => rec('network', 'ws:message', { url, bytes: sizeOf(e.data), data: (CONFIG.captureBodies && typeof e.data === 'string') ? trunc(e.data, CONFIG.bodyMax) : undefined }, 'wsm:' + url));
    ORIG_ADD.call(ws, 'close', (e) => rec('network', 'ws:close', { url, code: e.code }));
    const send = ws.send;
    ws.send = function (d) { rec('network', 'ws:send', { url, bytes: sizeOf(d), data: (CONFIG.captureBodies && typeof d === 'string') ? trunc(d, CONFIG.bodyMax) : undefined }, 'wss:' + url); return send.apply(this, arguments); };
  });
  patchCtor('EventSource', (es, args) => {
    const url = safeUrl(args[0]);
    rec('network', 'sse:open', { url, stack: stk(3) });
    ORIG_ADD.call(es, 'message', () => rec('network', 'sse:message', { url }, 'sse:' + url));
  });
  if (window.Navigator && navigator.sendBeacon) patch(Navigator.prototype, 'sendBeacon', (orig) => function (url, data) {
    try { rec('network', 'beacon', { url: safeUrl(url), bytes: sizeOf(data), stack: stk(2) }); } catch (e) {}
    return orig.apply(this, arguments);
  });

  // ---------- модуль: хранилище ----------
  try {
    const S = window.Storage && window.Storage.prototype;
    if (S) {
      const area = (o) => { try { return o === window.localStorage ? 'local' : 'session'; } catch (e) { return '?'; } };
      patch(S, 'setItem', (orig) => function (k, v) { try { rec('storage', 'setItem', { area: area(this), key: trunc(k, 80), valueLen: String(v).length, stack: stk(2) }, 'si:' + k); } catch (e) {} return orig.apply(this, arguments); });
      patch(S, 'removeItem', (orig) => function (k) { try { rec('storage', 'removeItem', { area: area(this), key: trunc(k, 80) }); } catch (e) {} return orig.apply(this, arguments); });
      patch(S, 'clear', (orig) => function () { try { rec('storage', 'clear', { area: area(this) }); } catch (e) {} return orig.apply(this, arguments); });
    }
    const proto = window.Document && window.Document.prototype;
    const d = proto && Object.getOwnPropertyDescriptor(proto, 'cookie');
    if (d && d.set) {
      Object.defineProperty(proto, 'cookie', { configurable: true, enumerable: d.enumerable, get: d.get,
        set(v) { try { rec('storage', 'cookie:set', { name: trunc(String(v).split('=')[0], 60) }, 'ck'); } catch (e) {} return d.set.call(this, v); } });
    }
  } catch (e) {}

  // ---------- модуль: навигация ----------
  if (window.History) ['pushState', 'replaceState'].forEach((n) => patch(window.History.prototype, n, (orig) => function (state, title, url) {
    try { rec('navigation', n, { url: url == null ? null : safeUrl(url), stack: stk(2) }); } catch (e) {}
    return orig.apply(this, arguments);
  }));

  // ---------- модуль: наблюдатели, компоненты ----------
  patchCtor('IntersectionObserver', (o, args) => rec('observers', 'IntersectionObserver', { cb: fnDesc(args[0]), rootMargin: args[1] && args[1].rootMargin, threshold: args[1] && args[1].threshold, stack: stk(3) }));
  patchCtor('ResizeObserver', (o, args) => rec('observers', 'ResizeObserver', { cb: fnDesc(args[0]), stack: stk(3) }));
  if (window.customElements) patch(Object.getPrototypeOf(window.customElements), 'define', (orig) => function (name, ctor) {
    try { rec('observers', 'customElements.define', { name, cls: ctor && ctor.name, stack: stk(2) }); } catch (e) {}
    return orig.apply(this, arguments);
  });
  function registerShadowRoot(root, hostEl, mode) {
    try {
      const entry = { root, host: hostEl, mode: mode || 'open', createdAt: Math.round(performance.now()) };
      knownShadowRoots.push(entry);
      if (knownShadowRoots.length > CONFIG.maxShadowRoots) knownShadowRoots.shift();
      rec('observers', 'attachShadow', { host: describe(hostEl), mode: entry.mode, rootIndex: knownShadowRoots.length - 1, stack: [] });
      if (recording && MODS_ON.dom) observeDomRoot(root, hostEl, 'shadow');
      if (activePicker) activePicker.addRoot(root);
    } catch (e) {}
  }
  patch(Element.prototype, 'attachShadow', (orig) => function (init) {
    const root = orig.apply(this, arguments);
    try { if (!isProbeNode(this)) registerShadowRoot(root, this, init && init.mode); } catch (e) {}
    return root;
  });

  // ---------- модуль: анимации (patch для element.animate) ----------
  if (Element.prototype.animate) patch(Element.prototype, 'animate', (orig) => function (keyframes, options) {
    try {
      let kf = ''; try { kf = JSON.stringify(keyframes); } catch (e) { kf = '[не сериализуется]'; }
      let op = ''; try { op = JSON.stringify(options); } catch (e) { op = String(options); }
      rec('animations', 'element.animate', { target: describe(this), keyframes: trunc(kf, 400), options: trunc(op, 200), stack: stk(2) }, 'wa');
    } catch (e) {}
    return orig.apply(this, arguments);
  });

  // ---------- модуль: ошибки ----------
  ['error', 'warn'].forEach((lvl) => patch(console, lvl, (orig) => function () {
    try { rec('errors', 'console.' + lvl, { msg: trunc(Array.prototype.map.call(arguments, (a) => (a && a.message) || String(a)).join(' '), 300) }, 'ce:' + lvl); } catch (e) {}
    return orig.apply(this, arguments);
  }));
  ORIG_ADD.call(window, 'error', (e) => rec('errors', 'window.error', { msg: trunc(e.message || ''), src: trunc(e.filename || '', 100), line: e.lineno }, 'we'), true);
  ORIG_ADD.call(window, 'unhandledrejection', (e) => rec('errors', 'unhandledrejection', { reason: trunc((e.reason && e.reason.message) || e.reason) }, 'ur'), true);

  // ---------- слушатели, которые живут только во время записи ----------
  let live = [];
  function addLive(target, type, fn, opts) { ORIG_ADD.call(target, type, fn, opts); live.push([target, type, fn, opts]); }
  function startLive() {
    if (MODS_ON.dom) startDom();
    CONFIG.dispatchEvents.forEach((t) => addLive(window, t, (e) => { if (!isProbeNode(e.target)) rec('dispatch', t, { target: describe(e.target), trusted: e.isTrusted }, 'd:' + t + describe(e.target)); }, true));
    Object.keys(CONFIG.sampleEvents).forEach((t) => {
      let last = 0;
      addLive(window, t, (e) => {
        const n = performance.now(); if (n - last < CONFIG.sampleEvents[t]) return; last = n;
        if (isProbeNode(e.target)) return;
        rec('dispatch', 'sample:' + t, { target: describe(e.target), scrollY: Math.round(window.scrollY), x: e.clientX, y: e.clientY });
      }, { capture: true, passive: true });
    });
    ['animationstart', 'animationend', 'animationiteration', 'animationcancel', 'transitionrun', 'transitionstart', 'transitionend', 'transitioncancel'].forEach((t) =>
      addLive(document, t, (e) => { if (!isProbeNode(e.target)) rec('animations', t, { target: describe(e.target), name: e.animationName || e.propertyName, elapsed: e.elapsedTime, pseudo: e.pseudoElement || undefined }, 'an:' + t + (e.animationName || e.propertyName) + describe(e.target)); }, true));
    ['popstate', 'hashchange', 'visibilitychange', 'pagehide', 'beforeunload', 'load', 'DOMContentLoaded'].forEach((t) =>
      addLive((t === 'visibilitychange' || t === 'DOMContentLoaded') ? document : window, t, () => rec('navigation', t, { visibility: document.visibilityState, readyState: document.readyState })));
  }
  function stopLive() { live.forEach(([t, ty, fn, o]) => { try { ORIG_REMOVE.call(t, ty, fn, o); } catch (e) {} }); live = []; stopDom(); }

  // ---------- модуль: DOM ----------
  function inRoot(n, hostEl) {
    try {
      if (!CONFIG.rootSelector) return true;
      let el = n && (n.nodeType === 1 ? n : n.parentElement);
      if (!el && hostEl) el = hostEl;
      if (el && el.closest && el.closest(CONFIG.rootSelector)) return true;
      return !!(hostEl && hostEl.closest && hostEl.closest(CONFIG.rootSelector));
    } catch (e) { return true; }
  }
  function observeDomRoot(root, hostEl, scope) {
    if (!ORIG_MO || domObservers.has(root)) return;
    const mo = new ORIG_MO((list) => {
      if (!recording || !MODS_ON.dom) return;
      for (const m of list) {
        const tg = m.target;
        if (isProbeNode(tg) || !inRoot(tg, hostEl)) continue;
        const common = { scope: scope || 'document', rootHost: hostEl ? describe(hostEl) : undefined };
        if (m.type === 'childList') {
          rec('dom', 'childList', Object.assign({ target: describe(tg), added: Array.from(m.addedNodes).slice(0, 5).map(describe), removed: Array.from(m.removedNodes).slice(0, 5).map(describe), addedCount: m.addedNodes.length, removedCount: m.removedNodes.length }, common), 'cl:' + (scope || 'document') + describe(tg));
        } else if (m.type === 'attributes') {
          rec('dom', 'attr', Object.assign({ target: describe(tg), name: m.attributeName, old: m.oldValue == null ? null : trunc(m.oldValue, 120), now: trunc(tg.getAttribute(m.attributeName), 120) }, common), 'at:' + describe(tg) + m.attributeName);
        } else if (m.type === 'characterData') {
          rec('dom', 'text', Object.assign({ target: describe(tg.parentElement), old: trunc(m.oldValue || '', 80), now: trunc(m.data || '', 80) }, common), 'tx:' + describe(tg.parentElement));
        }
      }
    });
    try {
      mo.observe(root, { subtree: true, childList: true, attributes: true, attributeOldValue: true, characterData: true, characterDataOldValue: true });
      domObservers.set(root, mo);
    } catch (e) {}
  }
  function startDom() {
    if (!document.documentElement) return;
    observeDomRoot(document.documentElement, null, 'document');
    knownShadowRoots.forEach((s) => observeDomRoot(s.root, s.host, 'shadow'));
  }
  function stopDom() {
    for (const [root, mo] of domObservers.entries()) {
      try { mo.takeRecords(); mo.disconnect(); } catch (e) {}
    }
    domObservers.clear();
  }

  // ---------- снимки ----------
  function detectFrameworks() {
    const f = [];
    try {
      const w = window;
      if (w.__REACT_DEVTOOLS_GLOBAL_HOOK__ || document.querySelector('[data-reactroot]') || Array.from(document.querySelectorAll('div,main,body')).slice(0, 80).some((e) => Object.keys(e).some((k) => k.startsWith('__reactFiber$') || k.startsWith('__reactContainer$')))) f.push('React');
      if (w.__VUE__ || w.Vue || document.querySelector('[data-v-app]') || Array.from(document.querySelectorAll('*')).slice(0, 200).some((e) => e.__vue__ || e.__vue_app__)) f.push('Vue');
      const ng = document.querySelector('[ng-version]');
      if (ng || w.ng) f.push('Angular ' + (ng ? ng.getAttribute('ng-version') : ''));
      if (w.__NEXT_DATA__) f.push('Next.js');
      if (w.__NUXT__) f.push('Nuxt');
      if (w.jQuery) f.push('jQuery ' + (w.jQuery.fn && w.jQuery.fn.jquery));
      if (w.htmx) f.push('htmx');
      if (document.querySelector('[class*="svelte-"]')) f.push('Svelte?');
      if (w.gsap) f.push('GSAP');
      if (w.anime) f.push('anime.js');
      if (w.Lottie || w.lottie) f.push('Lottie');
      if (w.dataLayer) f.push('dataLayer/GTM');
    } catch (e) {}
    return f;
  }
  function dumpKeyframes() {
    const out = [];
    try {
      for (const sh of Array.from(document.styleSheets)) {
        let rules;
        try { rules = sh.cssRules; } catch (e) { out.push({ sheet: trunc(sh.href || 'inline', 100), note: 'недоступен (cross-origin)' }); continue; }
        for (const r of Array.from(rules)) {
          if (r.type === 7) out.push({ name: r.name, sheet: trunc((sh.href || 'inline').split('/').pop(), 60), frames: Array.from(r.cssRules).map((fr) => fr.keyText + ' { ' + trunc(fr.style.cssText, 160) + ' }') });
          if (out.length >= 60) return out;
        }
      }
    } catch (e) {}
    return out;
  }
  function liveAnimations() {
    try {
      if (!document.getAnimations) return 'getAnimations недоступен';
      return document.getAnimations().slice(0, 60).map((a) => {
        let t = {};
        try { t = (a.effect && a.effect.getComputedTiming) ? a.effect.getComputedTiming() : {}; } catch (e) {}
        return { type: a.constructor && a.constructor.name, name: a.animationName || a.transitionProperty || a.id || '', target: describe(a.effect && a.effect.target), state: a.playState, duration: t.duration, delay: t.delay, iterations: t.iterations, easing: t.easing, direction: t.direction, fill: t.fill };
      });
    } catch (e) { return 'ошибка: ' + e.message; }
  }
  function cssPath(el) {
    const parts = [];
    let n = el;
    for (let i = 0; n && n.nodeType === 1 && i < 4; i++, n = n.parentElement) { parts.unshift(describe(n)); if (n.id) break; }
    return parts.join(' > ');
  }
  const STYLE_PROPS = ['display', 'position', 'opacity', 'transform', 'transition', 'animation', 'will-change', 'overflow', 'z-index', 'cursor', 'pointer-events', 'visibility', 'height', 'width'];
  function snapshotElement(el) {
    const cs = getComputedStyle(el), style = {};
    STYLE_PROPS.forEach((p) => { style[p] = trunc(cs.getPropertyValue(p), 120); });
    const rules = [];
    const walk = (list, sheetName, media) => {
      for (const r of Array.from(list)) {
        if (rules.length >= 30) return;
        if (r.cssRules && r.type !== 7 && !r.selectorText) { walk(r.cssRules, sheetName, r.conditionText || (r.media && r.media.mediaText) || ''); continue; }
        try { if (r.selectorText && el.matches(r.selectorText)) rules.push({ sel: trunc(r.selectorText, 100), css: trunc(r.style.cssText, 220), sheet: sheetName, media: media || undefined }); } catch (e) {}
      }
    };
    for (const sh of Array.from(document.styleSheets)) { try { walk(sh.cssRules, trunc((sh.href || 'inline').split('/').pop(), 50), ''); } catch (e) {} }
    const lst = [];
    for (let n = el, i = 0; n && i < 6; n = n.parentElement, i++) registry.forEach((r) => { if (r.el === n && lst.length < 40) lst.push({ on: i === 0 ? 'элемент' : 'предок^' + i + ' ' + describe(n), type: r.type, handler: fnDesc(r.fn), stack: r.st }); });
    const data = {};
    Array.from(el.attributes).filter((a) => /^(data-|aria-|role|class|id|style|type|href)/.test(a.name)).slice(0, 25).forEach((a) => { data[a.name] = trunc(a.value, 100); });
    const rc = el.getBoundingClientRect();
    return { path: cssPath(el), tag: el.tagName.toLowerCase(), customElement: el.tagName.includes('-') ? el.tagName.toLowerCase() : undefined, shadowRoot: !!el.shadowRoot, rect: [Math.round(rc.x), Math.round(rc.y), Math.round(rc.width), Math.round(rc.height)], attrs: data, outerHTML: trunc(el.outerHTML, 600), computed: style, matchedRules: rules, listeners: lst, childCount: el.children.length };
  }
  function frameInventory() {
    try {
      return Array.from(document.querySelectorAll('iframe,frame')).slice(0, 100).map((f, i) => {
        let sameOrigin = false;
        try { sameOrigin = !!(f.contentDocument && f.contentDocument.documentElement); } catch (e) {}
        const r = f.getBoundingClientRect();
        return { index: i, tag: f.tagName.toLowerCase(), src: safeUrl(f.getAttribute('src') || ''), title: trunc(f.title || '', 100), name: trunc(f.name || '', 80), sandbox: f.getAttribute('sandbox'), sameOriginAccessible: sameOrigin, rect: [Math.round(r.x), Math.round(r.y), Math.round(r.width), Math.round(r.height)] };
      });
    } catch (e) { return []; }
  }
  function frameInfo() {
    let parentAccessible = false;
    try { parentAccessible = window === window.top || !!window.parent.location.href; } catch (e) {}
    return { isTopFrame: window === window.top, url: safeUrl(location.href), origin: location.origin, name: trunc(window.name || '', 100), parentAccessible };
  }
  function takeSnapshot(label, el) {
    const s = { t: recording ? nowMs() : null, label: label || 'page', frameworks: detectFrameworks(), animationsNow: liveAnimations(), keyframes: dumpKeyframes(), listenersKnown: registry.length, shadowRoots: knownShadowRoots.slice(0, 100).map((r, i) => ({ index: i, host: describe(r.host), mode: r.mode, createdAt: r.createdAt })), iframes: frameInventory() };
    if (el) s.element = snapshotElement(el);
    snapshots.push(s);
    if (snapshots.length > 30) snapshots.shift();
    uiUpdate();
    return s;
  }

  // ---------- старт / стоп / отчёт ----------
  function reset() {
    log = []; dropped = 0;
    Object.keys(counts).forEach((k) => delete counts[k]);
    Object.keys(suppressed).forEach((k) => delete suppressed[k]);
    rafSites.clear(); snapshots.length = 0; rate.clear();
    startedAt = performance.now(); stoppedAt = 0;
    uiUpdate();
  }
  function start() {
    if (recording) return;
    reset(); recording = true; startedAt = performance.now();
    startLive();
    rec('navigation', 'start', { url: safeUrl(location.href), readyState: document.readyState, listenersAlreadyKnown: registry.length });
    uiUpdate();
  }
  function stop() {
    if (!recording) return;
    stopLive();
    takeSnapshot('stop');
    recording = false; stoppedAt = performance.now();
    uiUpdate();
  }
  function report() {
    const top = Array.from(rafSites.entries()).sort((a, b) => b[1] - a[1]).slice(0, 10).map(([site, n]) => ({ site, calls: n }));
    return {
      tool: 'site-behavior-probe', version: VERSION,
      meta: { url: safeUrl(location.href), title: trunc(document.title, 100), ua: navigator.userAgent, viewport: [innerWidth, innerHeight], dpr: devicePixelRatio, recordedAtISO: new Date(Date.now() - (performance.now() - startedAt)).toISOString(), durationMs: Math.round((stoppedAt || performance.now()) - startedAt), modules: MODS_ON, rootSelector: CONFIG.rootSelector || null, captureBodies: CONFIG.captureBodies, captureBodyOrigins: CONFIG.captureBodyOrigins, frame: frameInfo() },
      summary: { eventCount: log.length, dropped, counts, suppressedPerKey: suppressed, requestAnimationFrameTopSites: top },
      snapshots, events: log,
    };
  }
  function download(name, text) {
    const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
    const a = document.createElement('a');
    a.href = url; a.download = name;
    (shadow || document.body).appendChild(a); a.click(); a.remove();
    ORIG_SETTIMEOUT(() => URL.revokeObjectURL(url), 30000);
  }
  const stamp = () => { const d = new Date(), p = (n) => String(n).padStart(2, '0'); return d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) + '-' + p(d.getHours()) + p(d.getMinutes()) + p(d.getSeconds()); };
  function save() { const txt = JSON.stringify(report(), null, 1); download('probe_' + location.hostname + '_' + stamp() + '.json', txt); return txt.length; }
  async function copy() {
    const txt = JSON.stringify(report());
    try { await navigator.clipboard.writeText(txt); return true; } catch (e) {
      const ta = document.createElement('textarea');
      ta.value = txt; (shadow || document.body).appendChild(ta); ta.select();
      let ok = false; try { ok = document.execCommand('copy'); } catch (e2) {}
      ta.remove(); return ok;
    }
  }

  // ---------- интерфейс ----------
  const CSS = `
    :host{all:initial}
    .p{position:fixed;top:12px;right:12px;width:268px;z-index:2147483647;font:12px/1.35 system-ui,Segoe UI,Arial,sans-serif;color:#e6e6e6;background:#1e2227;border:1px solid #3a4048;border-radius:10px;box-shadow:0 8px 28px rgba(0,0,0,.45)}
    .h{display:flex;align-items:center;gap:6px;padding:7px 9px;cursor:move;border-bottom:1px solid #3a4048;user-select:none}
    .dot{width:9px;height:9px;border-radius:50%;background:#777}.rec .dot{background:#e5484d;animation:b 1s infinite}
    @keyframes b{50%{opacity:.25}}
    .t{flex:1;font-weight:600}.x{cursor:pointer;padding:0 4px;opacity:.7}
    .b{padding:8px 9px}.row{display:flex;flex-wrap:wrap;gap:5px;margin-bottom:6px}
    button{all:unset;cursor:pointer;padding:4px 8px;border-radius:6px;background:#2d333b;border:1px solid #444c56;color:#e6e6e6}
    button:hover{background:#39414b}button.on{background:#e5484d;border-color:#e5484d}button.go{background:#2f7d4f;border-color:#2f7d4f}
    button[disabled]{opacity:.4;cursor:default}
    .s{color:#aab1ba;margin:2px 0}.m{display:none;margin-top:6px;border-top:1px solid #3a4048;padding-top:6px}.m.open{display:block}
    .m label{display:inline-block;width:49%;cursor:pointer}.c .b{display:none}.hint{color:#8b949e;font-size:11px;margin-top:4px}`;
  function buildUI() {
    if (host || !document.documentElement) return;
    host = document.createElement('site-probe-host');
    shadow = host.attachShadow({ mode: 'open' });
    try { const sh = new CSSStyleSheet(); sh.replaceSync(CSS); shadow.adoptedStyleSheets = [sh]; }
    catch (e) { const st = document.createElement('style'); st.textContent = CSS; shadow.appendChild(st); }
    const root = document.createElement('div');
    root.className = 'p';
    root.innerHTML = '<div class="h"><span class="dot"></span><span class="t">Site Probe</span><span class="x" data-a="min">—</span></div>' +
      '<div class="b"><div class="row"><button class="go" data-a="start">▶ Старт</button><button data-a="stop" disabled>■ Стоп</button></div>' +
      '<div class="row"><button data-a="save">💾 Сохранить</button><button data-a="copy">📋 Копировать</button><button data-a="snap">📸 Снимок</button><button data-a="pick">🎯 Элемент</button><button data-a="reset">🗑 Сброс</button><button data-a="mods">⚙ Модули</button></div>' +
      '<div class="s" data-r="status">Готов. Нажмите «Старт», выполните действия на странице, затем «Стоп» и «Сохранить».</div><div class="s" data-r="stats"></div>' +
      '<div class="m" data-r="mods"></div><div class="hint">Горячая клавиша: Alt+Shift+P — старт/стоп</div></div>';
    shadow.appendChild(root);
    root.querySelector('.t').textContent = 'Site Probe · ' + (window === window.top ? 'TOP' : 'FRAME ' + location.host);
    const $ = (s) => root.querySelector(s);
    const modsBox = $('[data-r=mods]');
    Object.keys(MODS_ON).forEach((k) => {
      const l = document.createElement('label'), c = document.createElement('input');
      c.type = 'checkbox'; c.checked = !!MODS_ON[k];
      ORIG_ADD.call(c, 'change', () => { MODS_ON[k] = c.checked; });
      l.appendChild(c); l.appendChild(document.createTextNode(' ' + k)); modsBox.appendChild(l);
    });
    const bodyLabel = document.createElement('label');
    bodyLabel.style.width = '100%';
    bodyLabel.style.marginTop = '5px';
    const bodyCheck = document.createElement('input');
    bodyCheck.type = 'checkbox';
    bodyCheck.checked = !!CONFIG.captureBodies;
    ORIG_ADD.call(bodyCheck, 'change', () => {
      if (bodyCheck.checked) {
        const ok = window.confirm('Записывать тела исходящих POST/PUT/PATCH-запросов? Лог может содержать личные данные. Сбор ограничен same-origin и явно разрешёнными origin; известные секретные поля маскируются, но защита не абсолютна. Не включайте на страницах входа, оплаты, почты и банков.');
        if (!ok) bodyCheck.checked = false;
      }
      CONFIG.captureBodies = bodyCheck.checked;
    });
    bodyLabel.appendChild(bodyCheck);
    bodyLabel.appendChild(document.createTextNode(' Capture request bodies (opt-in)'));
    modsBox.appendChild(bodyLabel);

    uiUpdate = () => {
      root.classList.toggle('rec', recording);
      $('[data-a=start]').disabled = recording;
      $('[data-a=stop]').disabled = !recording;
      $('[data-a=stop]').classList.toggle('on', recording);
      const el = Math.round(((recording ? performance.now() : (stoppedAt || startedAt)) - startedAt) / 100) / 10;
      $('[data-r=status]').textContent = recording ? 'Идёт запись…' : (log.length ? 'Остановлено. Можно сохранить лог.' : 'Готов.');
      $('[data-r=stats]').textContent = 'событий: ' + log.length + (dropped ? ' (отброшено ' + dropped + ')' : '') + ' · ' + el + ' с · снимков: ' + snapshots.length;
    };
    const say = (m) => { $('[data-r=status]').textContent = m; };
    let pickOff = null;
    function pick() {
      if (pickOff) { pickOff(); return; }
      const box = document.createElement('div');
      box.setAttribute('style', 'position:fixed;pointer-events:none;border:2px solid #4cc2ff;background:rgba(76,194,255,.15);z-index:2147483646;display:none');
      shadow.appendChild(box); say('Наведите на элемент и кликните. Esc — отмена.');
      const installed = new Set();
      const mv = (e) => {
        const t = e.target;
        if (!t || isProbeNode(t) || typeof t.getBoundingClientRect !== 'function') return;
        const r = t.getBoundingClientRect();
        box.style.display = 'block'; box.style.left = r.left + 'px'; box.style.top = r.top + 'px'; box.style.width = r.width + 'px'; box.style.height = r.height + 'px';
      };
      const isRetargetedShadowHost = (target) => knownShadowRoots.some((r) => r.host === target);
      const ck = (e) => {
        if (isProbeNode(e.target) || isRetargetedShadowHost(e.target)) return;
        e.preventDefault(); e.stopPropagation();
        const t = e.target;
        pickOff(); takeSnapshot('element', t); say('Снимок элемента добавлен: ' + describe(t));
      };
      const ky = (e) => { if (e.key === 'Escape') { pickOff(); say('Выбор отменён.'); } };
      const addRoot = (target) => {
        if (!target || installed.has(target)) return;
        installed.add(target);
        ORIG_ADD.call(target, 'pointermove', mv, true);
        ORIG_ADD.call(target, 'mousemove', mv, true);
        ORIG_ADD.call(target, 'click', ck, true);
      };
      addRoot(document);
      knownShadowRoots.forEach((r) => addRoot(r.root));
      activePicker = { addRoot };
      ORIG_ADD.call(window, 'keydown', ky, true);
      pickOff = () => {
        installed.forEach((target) => {
          ORIG_REMOVE.call(target, 'pointermove', mv, true);
          ORIG_REMOVE.call(target, 'mousemove', mv, true);
          ORIG_REMOVE.call(target, 'click', ck, true);
        });
        ORIG_REMOVE.call(window, 'keydown', ky, true);
        if (activePicker && activePicker.addRoot === addRoot) activePicker = null;
        box.remove(); pickOff = null;
      };
    }
    ORIG_ADD.call(root, 'click', async (e) => {
      const a = e.target && e.target.getAttribute && e.target.getAttribute('data-a');
      if (!a) return;
      if (a === 'start') start();
      else if (a === 'stop') stop();
      else if (a === 'save') { const n = save(); say('Файл сохранён (' + Math.round(n / 1024) + ' КБ). Проверьте его перед отправкой.'); }
      else if (a === 'copy') say((await copy()) ? 'Лог скопирован в буфер.' : 'Не удалось скопировать — используйте «Сохранить».');
      else if (a === 'snap') { takeSnapshot('manual'); say('Снимок страницы добавлен.'); }
      else if (a === 'pick') pick();
      else if (a === 'reset') { if (!recording) { reset(); say('Лог очищен.'); } else say('Сначала остановите запись.'); }
      else if (a === 'mods') modsBox.classList.toggle('open');
      else if (a === 'min') root.classList.toggle('c');
    });
    const h = $('.h');
    let drag = null;
    ORIG_ADD.call(h, 'pointerdown', (e) => { if (e.target.getAttribute && e.target.getAttribute('data-a')) return; const r = root.getBoundingClientRect(); drag = [e.clientX - r.left, e.clientY - r.top]; try { h.setPointerCapture(e.pointerId); } catch (x) {} });
    ORIG_ADD.call(h, 'pointermove', (e) => { if (!drag) return; root.style.left = Math.max(0, e.clientX - drag[0]) + 'px'; root.style.top = Math.max(0, e.clientY - drag[1]) + 'px'; root.style.right = 'auto'; });
    ORIG_ADD.call(h, 'pointerup', () => { drag = null; });
    ORIG_ADD.call(window, 'keydown', (e) => { if (e.altKey && e.shiftKey && e.code === 'KeyP') { e.preventDefault(); if (recording) stop(); else start(); } }, true);
    document.documentElement.appendChild(host);
    uiUpdate();
    if (CONFIG.autoStart) start();
  }
  if (CONFIG.exposeApi) { try { Object.defineProperty(window, '__siteProbe', { value: { start, stop, report, snapshot: takeSnapshot, save, copy, config: CONFIG }, enumerable: false }); } catch (e) {} }

  if (document.body) buildUI();
  else if (document.readyState === 'loading') ORIG_ADD.call(document, 'DOMContentLoaded', buildUI);
  else buildUI();
  // запасной вариант: если body появился позже
  ORIG_SETTIMEOUT(() => { if (!host) buildUI(); }, 1500);
})();

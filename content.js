'use strict';
(() => {
  const HOST_ID = 'usage-bar-for-claude';
  const HOUR = 3_600_000;
  const WINDOWS = { five: ['5h', 5 * HOUR, '5-Hour Limit'], seven: ['7d', 168 * HOUR, 'Weekly Limit'] };
  const NOTE = 'Estimate only (about 4 characters per token). Project knowledge and the system prompt are not exposed by this endpoint, so real context use is higher.';

  const settings = { contextLimit: 200000, cacheTtl: 300, collapsed: false };
  let usage = {};
  let chat = { id: null };
  let open = false;
  let streamingChat = undefined; // chat id while a reply is streaming
  let dead = false;
  const cacheStart = new Map(); // chat id -> when its last reply finished
  const doneTimers = new Map();

  document.getElementById(HOST_ID)?.remove(); // left over from before an extension reload
  const host = document.createElement('div');
  host.id = HOST_ID;
  host.style.cssText = 'display:block;width:100%;flex:none;grid-column:1/-1;margin:0';
  const root = host.attachShadow({ mode: 'open' });
  const icon = (d) => `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${d}"/></svg>`;
  const ring = (id) => `<span class="ring" id="${id}"><i></i></span>`;
  root.innerHTML = `
<style>
  :host { --bg:#f7f6f2; --card:#fbfaf7; --fg:#2b2b29; --dim:#6f6e69; --line:#dddbd3; --ok:#177a50; --warn:#9a6700; --bad:#c62828; --blue:#2563c9; --accent:#b4532f }
  :host([data-dark]) { --bg:#2a2a27; --card:#262623; --fg:#ecebe6; --dim:#a3a199; --line:#43423d; --ok:#35b884; --warn:#e3b341; --bad:#ff7b72; --blue:#5b93e8; --accent:#cc6a4b }
  * { box-sizing:border-box; font:12px/1.4 system-ui,sans-serif; font-variant-numeric:tabular-nums }
  button, input { color:inherit; background:none; border:0 }
  button { cursor:pointer; border-radius:7px }
  :focus-visible { outline:2px solid var(--blue); outline-offset:1px }
  svg { width:15px; height:15px; fill:none; stroke:currentColor; stroke-width:1.8; stroke-linecap:round; stroke-linejoin:round; flex:none }
  #bar { display:flex; align-items:center; gap:2px; margin:0 10px; padding:4px 6px; color:var(--dim); background:var(--bg); border:1px solid var(--line); border-bottom:0; border-radius:12px 12px 0 0 }
  #main { flex:1; min-width:0; display:flex; flex-wrap:wrap; align-items:center; row-gap:2px; padding:0; text-align:left }
  .seg { display:flex; align-items:center; gap:6px; padding:0 9px; border-left:1px solid var(--line); white-space:nowrap }
  .seg:first-child { border-left:0; padding-left:3px }
  b { font-weight:600; color:var(--fg) }
  .ring { --p:0; display:grid; place-items:center; width:24px; height:24px; border-radius:50%; background:conic-gradient(currentColor calc(var(--p)*1%), var(--line) 0) }
  .ring i { display:grid; place-items:center; width:19px; height:19px; border-radius:50%; background:var(--bg); font-style:normal; font-size:7.5px; font-weight:700 }
  .icon { padding:5px; display:flex }
  .icon:hover, #limitbtn:hover { background:var(--line) }
  #scacheicon { color:var(--accent) }
  #pop { position:fixed; margin:0; inset:auto; overflow:visible; width:min(332px, calc(100vw - 16px)); padding:0; color:var(--fg); background:var(--card); border:1px solid var(--line); border-radius:12px; box-shadow:0 10px 30px #0005 }
  #pop::after { content:""; position:absolute; bottom:-6px; left:var(--arrow,40px); width:10px; height:10px; transform:rotate(45deg); background:var(--card); border:solid var(--line); border-width:0 1px 1px 0 }
  #scroll { overflow:auto; padding:13px }
  section + section { border-top:1px solid var(--line); margin-top:12px; padding-top:12px }
  .row { display:flex; justify-content:space-between; align-items:center; gap:8px; margin:5px 0 }
  .dim, #note, h4 { color:var(--dim) }
  h3 { margin:0; font-size:14px; font-weight:600 }
  h4 { margin:0 0 6px; font-size:11px; font-weight:600; letter-spacing:.04em; text-transform:uppercase }
  .lead { flex:1; border-bottom:1px dotted var(--line) }
  #note { font-size:11px }
  .track { position:relative; height:7px; border-radius:4px; background:var(--line); margin:5px 0 11px }
  .fill { height:100%; border-radius:4px; background:currentColor }
  .mark { position:absolute; top:-2px; width:2px; height:11px; background:var(--fg) }
  .ok { color:var(--ok) } .warn { color:var(--warn) } .bad { color:var(--bad) } .blue { color:var(--blue) }
  .toggle { display:inline-flex; margin-left:10px; padding:2px; border-radius:8px; background:var(--line) }
  .toggle button { padding:1px 9px }
  [aria-pressed="true"] { background:var(--accent); color:#fff; font-weight:600 }
  #limitbtn { display:flex; align-items:center; gap:4px; padding:2px 6px; color:var(--dim) }
  input { width:100px; border:1px solid var(--line); border-radius:6px; padding:2px 6px }
  [hidden] { display:none !important }
</style>
<div id="bar">
  <button id="main" aria-expanded="false" title="Show breakdown">
    <span class="seg" id="seg5">${ring('r5')}<span id="s5"></span></span>
    <span class="seg" id="seg7">${ring('r7')}<span id="s7"></span></span>
    <span class="seg">${ring('rctx')}<span><b>Memory</b> <span id="sctx"></span></span></span>
    <span class="seg"><span id="scacheicon">${icon('M12 21a8 8 0 1 0 0-16 8 8 0 0 0 0 16zM12 9v4l2 2M10 2h4')}</span><span><b>Cache</b> <span id="scache"></span></span></span>
    <span class="seg"><span id="smsg"></span><span id="sstale" class="warn"></span></span>
  </button>
  <button id="refresh" class="icon" title="Refresh" aria-label="Refresh">${icon('M20 11a8 8 0 0 0-14-4L4 9m0-5v5h5M4 13a8 8 0 0 0 14 4l2-2m0 5v-5h-5')}</button>
  <button id="collapse" class="icon">${icon('M6 15l6-6 6 6')}</button>
</div>
<div id="pop" popover="manual" role="dialog" aria-label="Usage and memory"><div id="scroll">
  <section>
    <div class="row"><h3>Usage &amp; Memory</h3><span id="updated" class="dim"></span></div>
  </section>
  <section id="quotas"></section>
  <section>
    <h4>Context breakdown</h4>
    <div class="row"><span>Messages</span><span class="lead"></span><span id="ttext"></span></div>
    <div class="row"><span>Tool outputs</span><span class="lead"></span><span id="ttools"></span></div>
    <div class="row"><span>Attachments</span><span class="lead"></span><span id="tfiles"></span></div>
    <div id="note" tabindex="0"></div>
  </section>
  <section>
    <div class="row">
      <span>Cache window <span class="toggle"><button data-ttl="300">5m</button><button data-ttl="3600">1h</button></span></span>
      <button id="limitbtn" title="Change the context window"><span id="limittext"></span>${icon('M6 9l6 6 6-6')}</button>
      <input id="limit" type="number" min="1000" max="10000000" step="1000" aria-label="Context window in tokens" hidden>
    </div>
    <div id="errors" class="warn" role="status"></div>
  </section>
</div></div>`;
  const $ = (id) => root.getElementById(id);

  for (const [key, [, , title]] of Object.entries(WINDOWS)) {
    $('quotas').insertAdjacentHTML('beforeend', `
      <div class="row"><span>${title}</span><span id="${key}info"></span></div>
      <div class="track" id="${key}track"><div class="fill"></div><div class="mark" title="Time elapsed in this window"></div></div>`);
  }

  const chatId = () => location.pathname.match(/^\/chat\/([0-9a-f-]{36})/i)?.[1] ?? null;
  const orgHint = () => document.cookie.match(/(?:^|;\s*)lastActiveOrg=([^;]+)/)?.[1];
  const tokens = (n) => (n >= 1000 ? +(n / 1000).toFixed(1) + 'k' : String(n));
  const level = (pct) => (pct >= 90 ? 'bad' : pct >= 70 ? 'warn' : 'ok');

  function duration(ms) {
    const s = Math.max(0, Math.ceil(ms / 1000));
    if (s >= 86400) return `${Math.floor(s / 86400)}d${Math.floor((s % 86400) / 3600)}h`;
    const two = (n) => String(n).padStart(2, '0');
    if (s >= 3600) return `${Math.floor(s / 3600)}h${two(Math.floor((s % 3600) / 60))}m`;
    return `${Math.floor(s / 60)}m${two(s % 60)}s`;
  }

  // Compares % used with % of the window already elapsed (5 points of slack).
  function pace(q, length) {
    if (!q?.resetsAt || q.resetsAt <= Date.now()) return null;
    const elapsed = Math.min(100, Math.max(0, 100 * (1 - (q.resetsAt - Date.now()) / length)));
    return { elapsed, ahead: q.pct > elapsed + 5 };
  }

  const set = (id, text, cls) => {
    const el = $(id);
    if (el.textContent !== text) el.textContent = text;
    if (cls !== undefined) el.className = cls;
  };

  function gauge(id, pct, cls) {
    const el = $(id);
    el.style.setProperty('--p', Math.min(100, pct ?? 0));
    el.className = 'ring ' + cls;
    el.firstChild.textContent = pct == null ? '–' : pct + '%';
  }

  function render() {
    host.toggleAttribute('data-dark', isDark());
    const now = Date.now();
    const paces = [];
    for (const [key, [name, length]] of Object.entries(WINDOWS)) {
      const q = usage[key];
      const p = pace(q, length);
      if (p?.ahead) paces.push(name);
      const n = key === 'five' ? '5' : '7';
      const left = !q?.resetsAt ? '' : q.resetsAt > now ? duration(q.resetsAt - now) : 'reset due';
      const cls = q ? level(q.pct) : 'dim';
      gauge('r' + n, q?.pct, cls);
      $('s' + n).innerHTML = `<b>${name}</b>${q ? (left && ' · ' + left) : ' · N/A'}`; // numbers and fixed strings only
      $('seg' + n).title = q ? `${name} limit: ${q.pct}% used` : `${name} limit: not reported (Free plan)`;
      const [fill, mark] = $(key + 'track').children;
      fill.style.width = Math.min(100, q?.pct ?? 0) + '%';
      fill.className = 'fill ' + cls;
      mark.hidden = !p;
      if (p) mark.style.left = p.elapsed + '%';
      const day = key === 'seven' ? { weekday: 'short' } : {};
      const at = q?.resetsAt ? ' · Resets ' + new Date(q.resetsAt).toLocaleString([], { ...day, hour: 'numeric', minute: '2-digit' }) : '';
      set(key + 'info', q ? `${q.pct}%${at}` : 'N/A', cls);
    }

    const c = chat.counts;
    const total = c && c.text + c.tools + c.files;
    const pct = c ? Math.round((100 * total) / settings.contextLimit) : null;
    gauge('rctx', pct, !c ? 'dim' : pct >= 70 ? level(pct) : 'blue');
    set('sctx', c ? `${tokens(total)} / ${tokens(settings.contextLimit)} (${pct}%)` : chat.id ? '…' : '–');
    for (const [id, key] of [['ttext', 'text'], ['ttools', 'tools'], ['tfiles', 'files']]) set(id, c ? tokens(c[key]) + ' tok' : '–');
    set('note', c?.compacted ? 'Compacted chat: only the summary and later messages are counted.' : 'Est. excl. system prompt & project files');
    $('note').title = NOTE;

    const started = cacheStart.get(chat.id);
    const cacheLeft = started + settings.cacheTtl * 1000 - now;
    set('scache', !started ? 'idle' : cacheLeft > 0 ? duration(cacheLeft) : 'expired');

    set('smsg', [c ? `${c.messages} msgs` : '– msgs', paces.length && `ahead ${paces.join(", ")}`].filter(Boolean).join(' · '), paces.length ? 'warn' : '');

    const stale = usage.error || (usage.fetchedAt && now - usage.fetchedAt > 20 * 60_000);
    set('sstale', stale ? '⚠ stale' : '');
    const age = Math.max(0, Math.round((now - usage.fetchedAt) / 1000));
    set('updated', usage.fetchedAt ? `Updated ${age < 60 ? age + 's' : Math.floor(age / 60) + 'm'} ago` : 'Not loaded yet');
    set('errors', [usage.error && `${usage.error}${usage.retryAt > now ? ` · retry in ${duration(usage.retryAt - now)}` : ''}`, chat.error].filter(Boolean).join('. '));

    for (const el of root.querySelectorAll('.seg:not(#seg5)')) el.hidden = settings.collapsed;
    $('collapse').firstChild.style.transform = settings.collapsed ? 'rotate(180deg)' : '';
    $('collapse').title = settings.collapsed ? 'Expand' : 'Collapse';
    $('collapse').setAttribute('aria-label', $('collapse').title);
    for (const b of root.querySelectorAll('[data-ttl]')) b.setAttribute('aria-pressed', String(+b.dataset.ttl === settings.cacheTtl));
    set('limittext', 'Limit: ' + tokens(settings.contextLimit));
    if (root.activeElement !== $('limit')) $('limit').value = settings.contextLimit;
    placePopover();
  }

  function placePopover() {
    const pop = $('pop');
    $('main').setAttribute('aria-expanded', String(open));
    if (!open || !host.isConnected) {
      if (pop.matches(':popover-open')) pop.hidePopover();
      return;
    }
    if (!pop.matches(':popover-open')) pop.showPopover(); // top layer: never clipped by claude.ai
    const r = $('bar').getBoundingClientRect();
    const left = Math.max(8, Math.min(r.left, innerWidth - pop.offsetWidth - 8));
    pop.style.bottom = `${innerHeight - r.top + 9}px`;
    pop.style.left = `${left}px`;
    pop.style.setProperty('--arrow', `${Math.max(16, r.left - left + 140)}px`);
    $('scroll').style.maxHeight = `${Math.max(160, r.top - 20)}px`;
  }

  function isDark() {
    const el = document.documentElement;
    if (el.dataset.mode === 'dark' || el.classList.contains('dark')) return true;
    if (el.dataset.mode === 'light' || el.classList.contains('light')) return false;
    return matchMedia('(prefers-color-scheme: dark)').matches;
  }

  async function send(message) {
    try {
      return await chrome.runtime.sendMessage({ ...message, orgId: orgHint() });
    } catch {
      if (!chrome.runtime?.id) stop(); // extension was reloaded or removed
      return null;
    }
  }

  async function loadUsage(manual) {
    const reply = await send({ type: 'usage', manual });
    if (reply) usage = reply;
    render();
  }

  async function loadChat() {
    const id = chatId();
    if (chat.id !== id) chat = { id };
    render();
    if (!id) return;
    const reply = await send({ type: 'chat', chatId: id });
    if (!reply || chat.id !== id) return;
    chat = { id, counts: reply.counts || chat.counts, error: reply.error };
    render();
  }

  // Both detectors below call this; the 1.5 s debounce merges them into one refetch.
  function replyFinished(id) {
    if (!id) return;
    cacheStart.set(id, Date.now());
    clearTimeout(doneTimers.get(id));
    doneTimers.set(id, setTimeout(() => {
      if (id === chatId()) loadChat();
      loadUsage();
    }, 1500));
    render();
  }

  // Detector 1: the page's streaming markers.
  function watchStreaming() {
    const busy = document.querySelector('[data-is-streaming="true"], button[aria-label="Stop response"]');
    if (busy) {
      streamingChat = chatId();
    } else if (streamingChat !== undefined) {
      // A new chat gets its id while streaming; switching away from a chat is not a finished reply.
      if (streamingChat === chatId()) replyFinished(streamingChat);
      streamingChat = undefined;
    }
  }

  // Detector 2: a completion request shows up here once its response has fully arrived.
  const network = new PerformanceObserver((list) => {
    for (const entry of list.getEntries()) {
      const m = entry.name.match(/\/chat_conversations\/([0-9a-f-]{36})\/(?:retry_)?completion(?:\?|$)/i);
      if (m && !(entry.responseStatus >= 400)) replyFinished(m[1]);
    }
  });
  network.observe({ type: 'resource' });

  function mount() {
    const input = document.querySelector('[data-testid="chat-input"]') || document.querySelector('fieldset [contenteditable="true"]');
    if (!input) return;
    let box = input.closest('.rounded-composer, .bg-surface-3, fieldset');
    if (!box) {
      const sendButton = document.querySelector('[data-testid="chat-input-send"]');
      box = input.parentElement;
      while (sendButton && box.parentElement && !box.contains(sendButton)) box = box.parentElement;
    }
    const placed = host.parentElement === box.parentElement && (host.compareDocumentPosition(box) & Node.DOCUMENT_POSITION_FOLLOWING);
    if (!placed) box.before(host);
  }

  let scheduled = false;
  function check() {
    scheduled = false;
    if (dead) return;
    mount();
    watchStreaming();
    if (chatId() !== chat.id) loadChat(); // SPA navigation
  }
  const observer = new MutationObserver(() => {
    if (!scheduled) { scheduled = true; setTimeout(check, 150); }
  });

  $('main').addEventListener('click', () => { open = !open; render(); });
  $('refresh').addEventListener('click', () => { loadUsage(true); loadChat(); });
  $('collapse').addEventListener('click', () => save({ collapsed: !settings.collapsed }));
  for (const b of root.querySelectorAll('[data-ttl]')) b.addEventListener('click', () => save({ cacheTtl: +b.dataset.ttl }));
  const editLimit = (on) => { $('limitbtn').hidden = on; $('limit').hidden = !on; };
  $('limitbtn').addEventListener('click', () => { editLimit(true); $('limit').select(); });
  $('limit').addEventListener('blur', () => editLimit(false));
  $('limit').addEventListener('change', (e) => {
    const n = Math.round(+e.target.value);
    e.target.blur();
    if (n >= 1000 && n <= 10_000_000) save({ contextLimit: n });
    else render();
  });
  // Keep typing in the popover from reaching claude.ai's keyboard shortcuts.
  root.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { open = false; render(); }
    e.stopPropagation();
  });
  const outside = (e) => { if (open && !e.composedPath().includes(host)) { open = false; render(); } };
  const visible = () => { if (!document.hidden) loadUsage(); };
  document.addEventListener('pointerdown', outside, true);
  document.addEventListener('visibilitychange', visible);
  addEventListener('resize', placePopover);

  function save(patch) {
    Object.assign(settings, patch);
    chrome.storage.local.set(patch);
    render();
  }
  chrome.storage.onChanged?.addListener((changes, area) => {
    if (area !== 'local' || dead) return;
    for (const [key, { newValue }] of Object.entries(changes)) {
      if (key === 'usage') usage = newValue || {};
      else if (key in settings && newValue !== undefined) settings[key] = newValue;
    }
    render();
  });

  const clock = setInterval(() => { check(); if (!document.hidden) render(); }, 1000);
  const poller = setInterval(visible, 60_000);
  function stop() {
    dead = true;
    clearInterval(clock);
    clearInterval(poller);
    observer.disconnect();
    network.disconnect();
    document.removeEventListener('pointerdown', outside, true);
    document.removeEventListener('visibilitychange', visible);
    host.remove();
  }

  chrome.storage.local.get(Object.keys(settings)).then((saved) => {
    Object.assign(settings, saved);
    observer.observe(document.documentElement, { subtree: true, childList: true, attributes: true, attributeFilter: ['data-is-streaming', 'data-mode', 'class', 'aria-label'] });
    mount();
    loadChat();
    loadUsage();
  });
})();

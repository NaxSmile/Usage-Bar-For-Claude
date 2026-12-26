'use strict';
// Read-only GETs to claude.ai. Nothing is logged and nothing leaves the browser.

const API = 'https://claude.ai/api/organizations';
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const MIN = 60_000;

// Claude Desktop (Electron) has no chrome.cookies, so the content script's value is the fallback.
async function getOrgId(hint) {
  const cookie = await chrome.cookies?.get({ url: 'https://claude.ai', name: 'lastActiveOrg' });
  const id = cookie?.value || hint;
  return UUID.test(id) ? id : null;
}

async function getJson(url) {
  const res = await fetch(url, { credentials: 'include', cache: 'no-store' });
  if (!res.ok) {
    throw Object.assign(new Error('HTTP ' + res.status), {
      status: res.status,
      retryAfter: Number(res.headers.get('retry-after')) || 0,
    });
  }
  return res.json();
}

// Newer responses carry a `limits` array; five_hour / seven_day are the older shape.
function parseUsage(json) {
  const pick = (kind, legacy) => {
    const entry = json?.limits?.find((l) => l.kind === kind);
    const pct = entry ? entry.percent : json?.[legacy]?.utilization;
    if (typeof pct !== 'number') return null;
    const at = Date.parse(entry ? entry.resets_at : json[legacy].resets_at);
    return { pct: Math.round(pct), resetsAt: Number.isNaN(at) ? null : at };
  };
  return { five: pick('session', 'five_hour'), seven: pick('weekly_all', 'seven_day') };
}

async function pollUsage(hint, manual) {
  let state = (await chrome.storage.local.get('usage')).usage || {};
  const orgId = await getOrgId(hint);
  if (!orgId) return { ...state, error: 'No organization found. Are you signed in?' };
  if (state.orgId !== orgId) state = { orgId }; // account switched: drop the old numbers

  const now = Date.now();
  // Automatic polls are at least a minute apart; the refresh button, 10 seconds.
  if (now - (state.attemptAt || 0) < (manual ? 10_000 : MIN - 1000)) return state;
  // The refresh button may skip a backoff, except a rate limit.
  if (now < (state.retryAt || 0) && !(manual && state.status !== 429)) return state;

  state.attemptAt = now;
  await chrome.storage.local.set({ usage: state });
  try {
    const usage = parseUsage(await getJson(`${API}/${orgId}/usage`));
    const noLimits = !usage.five && !usage.seven; // Free plan: check rarely
    state = { orgId, ...usage, attemptAt: now, fetchedAt: now, retryAt: noLimits ? now + 15 * MIN : 0 };
  } catch (e) {
    const failures = (state.failures || 0) + 1;
    const wait = Math.max((e.retryAfter || 0) * 1000, Math.min(MIN * 2 ** failures, 30 * MIN));
    state = {
      ...state, failures, status: e.status || 0, retryAt: now + wait,
      error: e.status ? `claude.ai returned HTTP ${e.status}` : 'Network or response error',
    };
  }
  await chrome.storage.local.set({ usage: state });
  return state;
}

let inFlight = null;
function refreshUsage(hint, manual) {
  inFlight ??= pollUsage(hint, manual).finally(() => { inFlight = null; });
  return inFlight;
}

// Characters of a value, ignoring base64 payloads.
function chars(value) {
  if (value == null) return 0;
  if (typeof value === 'string') return value.length;
  return JSON.stringify(value, (k, v) => (k === 'data' && typeof v === 'string' ? '' : v)).length;
}

function resultChars(content) {
  if (!Array.isArray(content)) return chars(content);
  return content.reduce((sum, c) => {
    if (c?.type === 'image') return sum + 1600 * 4;
    return sum + (typeof c?.text === 'string' ? c.text.length : chars(c));
  }, 0);
}

// Images and documents without extracted text have no characters, so these are rough token costs.
function fileTokens(file) {
  const image = file.preview_asset || file.thumbnail_asset;
  if (file.file_kind === 'image') {
    const px = (file.preview_asset?.image_width || 0) * (file.preview_asset?.image_height || 0);
    return px ? Math.ceil(px / 750) : image ? 1600 : 0;
  }
  return (file.document_asset?.page_count || 0) * 2000;
}

function countChat(tree) {
  const byId = new Map((tree.chat_messages || []).map((m) => [m.uuid, m]));
  const branch = [];
  const seen = new Set();
  for (let m = byId.get(tree.current_leaf_message_uuid); m && !seen.has(m.uuid); m = byId.get(m.parent_message_uuid)) {
    seen.add(m.uuid);
    branch.unshift(m);
  }

  // After a compaction only the summary and the later messages are still in context.
  const isDivider = (m, i) => m.sender === 'assistant' && !m.content?.length && !m.text && branch[i - 1]?.sender === 'assistant';
  let start = 0;
  branch.forEach((m, i) => { if (m.compaction_summary?.length || isDivider(m, i)) start = i; });
  const compacted = branch.some((m, i) => m.compaction_summary?.length || isDivider(m, i));

  let text = 0, tools = 0, files = 0, extra = 0;
  if (compacted) text += chars(branch[start].compaction_summary);
  for (const m of branch.slice(start)) {
    if (m.content?.length) {
      for (const block of m.content) {
        if (block.type === 'text') text += chars(block.text);
        else if (block.type === 'tool_use') tools += chars(block.input);
        else if (block.type === 'tool_result') tools += resultChars(block.content);
        // thinking blocks are not carried into later turns
      }
    } else {
      text += chars(m.text);
    }
    for (const a of m.attachments || []) files += chars(a.extracted_content);
    const unique = new Map([...(m.files || []), ...(m.files_v2 || [])].map((f) => [f.file_uuid || f.uuid, f]));
    for (const f of unique.values()) extra += fileTokens(f);
  }

  return {
    messages: branch.filter((m, i) => !isDivider(m, i)).length,
    text: Math.ceil(text / 4),
    tools: Math.ceil(tools / 4),
    files: Math.ceil(files / 4) + extra,
    compacted,
  };
}

async function readChat(hint, chatId) {
  const orgId = await getOrgId(hint);
  if (!orgId || !UUID.test(chatId)) return { error: 'No organization or chat id' };
  try {
    const tree = await getJson(`${API}/${orgId}/chat_conversations/${chatId}` +
      '?tree=True&rendering_mode=messages&render_all_tools=true&consistency=strong');
    return { counts: countChat(tree) };
  } catch (e) {
    return { error: e.status ? `Chat read failed: HTTP ${e.status}` : 'Chat read failed: network or response error' };
  }
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (sender.id !== chrome.runtime.id) return false;
  if (msg.type === 'usage') refreshUsage(msg.orgId, msg.manual).then(sendResponse);
  else if (msg.type === 'chat') readChat(msg.orgId, msg.chatId).then(sendResponse);
  else return false;
  return true; // reply is asynchronous
});

// Claude Desktop has no chrome.alarms; there the content script's 60 s tick does the polling.
chrome.alarms?.onAlarm.addListener(() => refreshUsage());
chrome.alarms?.get('usage').then((a) => { if (!a) chrome.alarms.create('usage', { periodInMinutes: 1 }); });

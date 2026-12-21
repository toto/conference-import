/** The control page served at `/_debug/`. Plain HTML + JS, no build step. */
export const debugPageHtml = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Conference debug server</title>
<style>
  :root { color-scheme: light dark; --fg:#1d1d1f; --muted:#6e6e73; --bg:#f5f5f7; --card:#fff; --line:#d2d2d7; --accent:#0a66d8; --live:#d70015; }
  @media (prefers-color-scheme: dark) { :root { --fg:#f5f5f7; --muted:#a1a1a6; --bg:#111; --card:#1c1c1e; --line:#3a3a3c; --accent:#4a9eff; --live:#ff453a; } }
  * { box-sizing: border-box; }
  body { margin:0; font:15px/1.45 -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; color:var(--fg); background:var(--bg); }
  main { max-width: 980px; margin: 0 auto; padding: 24px 16px 64px; }
  h1 { font-size: 22px; margin: 0 0 4px; }
  .muted { color: var(--muted); }
  .card { background: var(--card); border: 1px solid var(--line); border-radius: 12px; padding: 18px; margin-top: 18px; }
  .head { display:flex; align-items:baseline; gap:12px; flex-wrap:wrap; }
  .head h2 { margin:0; font-size:19px; }
  code, .mono { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 13px; }
  .modes { display:flex; gap:0; margin:14px 0 10px; border:1px solid var(--line); border-radius:8px; overflow:hidden; width:max-content; max-width:100%; }
  .modes label { padding:7px 14px; cursor:pointer; border-right:1px solid var(--line); user-select:none; }
  .modes label:last-child { border-right:0; }
  .modes input { display:none; }
  .modes label:has(input:checked) { background: var(--accent); color:#fff; }
  .opts[hidden] { display:none; }
  .opts { display:flex; gap:14px; flex-wrap:wrap; align-items:end; margin: 6px 0 12px; }
  .opts label { display:flex; flex-direction:column; font-size:13px; color:var(--muted); gap:3px; }
  .opts label.inline { flex-direction:row; align-items:center; gap:6px; color:var(--fg); }
  input[type=number], input[type=text] { width: 90px; padding:5px 7px; border:1px solid var(--line); border-radius:6px; background:transparent; color:var(--fg); font:inherit; }
  button { padding:7px 16px; border-radius:8px; border:0; background:var(--accent); color:#fff; font:inherit; cursor:pointer; }
  button.secondary { background:transparent; color:var(--accent); border:1px solid var(--line); }
  .stats { display:grid; grid-template-columns: repeat(auto-fill, minmax(170px, 1fr)); gap:10px; margin:12px 0; }
  .stat { border:1px solid var(--line); border-radius:8px; padding:8px 10px; }
  .stat b { display:block; font-size:18px; }
  .stat span { font-size:12px; color:var(--muted); }
  table { width:100%; border-collapse: collapse; font-size:13px; }
  td, th { text-align:left; padding:5px 6px; border-top:1px solid var(--line); vertical-align: top; }
  th { color: var(--muted); font-weight: 500; }
  .live { color: var(--live); font-weight:600; }
  .err { color: var(--live); }
  details { margin-top: 8px; }
  a { color: var(--accent); }
</style>
</head>
<body>
<main>
  <h1>Conference debug server</h1>
  <div class="muted" id="intro">Loading…</div>
  <div id="events"></div>
  <div class="card">
    <div class="head"><h2>Test streams</h2>
      <button class="secondary" onclick="reloadSources()">Reload source data</button></div>
    <div id="streams" class="muted"></div>
  </div>
</main>
<script>
const modeHelp = {
  past: 'Conference ended a few days ago. Every recorded session has a VOD HLS recording.',
  live: 'Conference is running now. Some rooms have HLS livestreams; finished sessions get recordings.',
  upcoming: 'Conference starts in a few days. Streamed rooms already list their livestream.',
  original: 'Data as imported: original dates and media.',
};
let editing = new Set();

const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
const fmt = iso => iso ? new Date(iso).toLocaleString(undefined, {weekday:'short', month:'short', day:'numeric', hour:'2-digit', minute:'2-digit'}) : '–';
const time = iso => iso ? new Date(iso).toLocaleTimeString(undefined, {hour:'2-digit', minute:'2-digit'}) : '';
function shiftText(s) {
  const sign = s.seconds < 0 ? '−' : '+';
  const abs = Math.abs(s.seconds), h = Math.floor(abs / 3600), m = Math.round((abs % 3600) / 60);
  return (s.days >= 0 ? '+' : '−') + Math.abs(s.days) + ' days' + (s.seconds ? ' ' + sign + h + 'h ' + m + 'm' : '');
}

function optionsHtml(ev) {
  const o = ev.options, id = ev.id;
  const v = (k, d) => o[k] ?? d;
  return \`
    <div class="opts" data-mode="past" \${o.mode==='past'?'':'hidden'}>
      <label>Ended days ago<input type="number" name="daysAgo" min="0" value="\${v('daysAgo', 3)}"></label>
    </div>
    <div class="opts" data-mode="upcoming" \${o.mode==='upcoming'?'':'hidden'}>
      <label>Starts in days<input type="number" name="daysUntil" min="0" value="\${v('daysUntil', 7)}"></label>
    </div>
    <div class="opts" data-mode="live" \${o.mode==='live'?'':'hidden'}>
      <label>Today is day<input type="number" name="liveDay" min="1" max="\${Math.max(ev.days,1)}" value="\${v('liveDay', 1)}"></label>
      <label>Now is (orig. time)<input type="text" name="liveTime" placeholder="busiest" value="\${esc(o.liveTime ?? '')}"></label>
      <label>Recording after min<input type="number" name="recordingDelayMinutes" value="\${v('recordingDelayMinutes', 15)}"></label>
      <label class="inline"><input type="checkbox" name="keepWallClock" \${o.keepWallClock?'checked':''}> keep time of day</label>
    </div>
    <div class="opts" data-mode="stream" \${o.mode==='past'||o.mode==='original'?'hidden':''}>
      <label>Share of stages streamed<input type="number" name="streamedLocationShare" min="0" max="1" step="any" value="\${Number(v('streamedLocationShare', 2/3)).toFixed(2)}"></label>
    </div>\`;
}

function eventHtml(ev, state) {
  const s = ev.summary, base = location.origin + '/' + ev.id;
  const lan = state.lanAddresses.map(a => \`<code>http://\${a}:\${state.port}/\${ev.id}</code>\`).join(' · ');
  const running = ev.running.length ? \`<table><tr><th>Location</th><th>Session</th><th>Time</th><th>Stream</th></tr>\${ev.running.map(r => \`
      <tr><td>\${esc(r.location ?? '—')}</td><td>\${esc(r.title)}</td><td class="mono">\${time(r.begin)}–\${time(r.end)}</td>
      <td>\${r.livestream ? \`<a href="\${esc(r.livestream)}" target="_blank">HLS</a>\` : '—'}</td></tr>\`).join('')}</table>\` : '<div class="muted">No sessions running right now.</div>';
  return \`
  <div class="card" id="ev-\${ev.id}">
    <div class="head"><h2>\${esc(ev.label)}</h2><span class="muted">\${esc(ev.title)}</span></div>
    <div class="muted mono">\${esc(ev.source)}</div>
    <form novalidate onsubmit="apply(event, '\${ev.id}')" oninput="editing.add('\${ev.id}')">
      <div class="modes">\${['past','live','upcoming','original'].map(m => \`
        <label><input type="radio" name="mode" value="\${m}" \${ev.options.mode===m?'checked':''} onchange="toggle(this)">\${m[0].toUpperCase()+m.slice(1)}</label>\`).join('')}</div>
      <div class="muted help">\${modeHelp[ev.options.mode]}</div>
      \${optionsHtml(ev)}
      <button type="submit">Apply</button>
      <span class="muted" style="margin-left:8px">Applying again restarts the clock.</span>
      <span class="err"></span>
    </form>
    <div class="stats">
      <div class="stat"><b>\${fmt(s.firstBegin)}</b><span>first session</span></div>
      <div class="stat"><b>\${fmt(s.lastEnd)}</b><span>last session ends</span></div>
      <div class="stat"><b class="\${s.runningNow ? 'live' : ''}">\${s.runningNow}</b><span>running now (\${s.runningWithStream} streamed)</span></div>
      <div class="stat"><b>\${s.withLivestream}</b><span>sessions with livestream</span></div>
      <div class="stat"><b>\${s.withRecording}</b><span>sessions with recording</span></div>
      <div class="stat"><b>\${shiftText(s.shift)}</b><span>time shift (\${esc(s.timezone)})</span></div>
    </div>
    <div class="muted">Streamed stages: \${s.streamedLocations.length ? esc(s.streamedLocations.join(', ')) : 'none'}</div>
    <div style="margin-top:6px">API base URL: <code>\${base}</code>\${lan ? '<br><span class="muted">From a device:</span> ' + lan : ''}
      · <a href="/\${ev.id}/sessions" target="_blank">sessions</a> · <a href="/\${ev.id}/days" target="_blank">days</a> · <a href="/events" target="_blank">events</a></div>
    <details \${s.runningNow ? 'open' : ''}><summary>Running now (\${ev.running.length})</summary>\${running}</details>
  </div>\`;
}

function toggle(radio) {
  const form = radio.form, mode = radio.value;
  form.querySelectorAll('.opts').forEach(el => {
    const m = el.dataset.mode;
    el.hidden = m === 'stream' ? (mode === 'past' || mode === 'original') : m !== mode;
  });
  form.querySelector('.help').textContent = modeHelp[mode];
}

async function apply(e, id) {
  e.preventDefault();
  const form = e.target, mode = form.mode.value, body = { mode };
  form.querySelectorAll('.opts:not([hidden]) input').forEach(input => {
    body[input.name] = input.type === 'checkbox' ? input.checked : input.value;
  });
  const res = await fetch('/_debug/api/events/' + id, { method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(body) });
  const json = await res.json();
  if (!res.ok) { form.querySelector('.err').textContent = json.error; return; }
  editing.delete(id);
  refresh(true);
}

async function reloadSources() {
  const res = await fetch('/_debug/api/reload', { method: 'POST' });
  if (!res.ok) alert((await res.json()).error);
  refresh(true);
}

async function refresh(force) {
  const state = await (await fetch('/_debug/api/state')).json();
  document.getElementById('intro').innerHTML = 'Serves the regular API for ' + state.events.length +
    ' event(s); switch each one between a past, running and upcoming conference. Clients see changes on their next refresh (<code>updatedAt</code> changes).';
  const container = document.getElementById('events');
  state.events.forEach(ev => {
    if (!force && editing.has(ev.id)) return;
    const html = eventHtml(ev, state);
    const existing = document.getElementById('ev-' + ev.id);
    if (existing) existing.outerHTML = html; else container.insertAdjacentHTML('beforeend', html);
  });
  const list = arr => '<ul>' + arr.map(s => \`<li>\${esc(s.title)}: <code>\${esc(s.url)}</code></li>\`).join('') + '</ul>';
  document.getElementById('streams').innerHTML = '<b>Live</b>' + list(state.streams.live) + '<b>Recordings (VOD)</b>' + list(state.streams.vod);
}

refresh(true);
setInterval(() => refresh(false), 15000);
</script>
</body>
</html>`;

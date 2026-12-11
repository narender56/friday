const api = window.friday;
const $ = (id) => document.getElementById(id);

// --- tiny, safe markdown: escape first, then a few patterns -----------------------------------
function esc(s) {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}
function md(src) {
  const blocks = [];
  let s = esc(src).replace(/```(\w*)\n?([\s\S]*?)```/g, (_m, _l, code) => {
    blocks.push(`<pre><code>${code}</code></pre>`);
    return `\u0000${blocks.length - 1}\u0000`;
  });
  s = s
    .replace(/`([^`\n]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[\s(])\*([^*\n]+)\*/g, '$1<em>$2</em>')
    .replace(/^#{1,6}\s*(.+)$/gm, '<strong>$1</strong>');
  const out = [];
  let list = null;
  for (const line of s.split('\n')) {
    const li = line.match(/^\s*(?:[-*•]|\d+\.)\s+(.*)$/);
    if (li) {
      list ??= [];
      list.push(`<li>${li[1]}</li>`);
      continue;
    }
    if (list) {
      out.push(`<ul>${list.join('')}</ul>`);
      list = null;
    }
    if (line.trim()) out.push(`<p>${line}</p>`);
  }
  if (list) out.push(`<ul>${list.join('')}</ul>`);
  return out.join('').replace(/\u0000(\d+)\u0000/g, (_m, i) => blocks[i]);
}

// --- tabs ---------------------------------------------------------------------------------------
let setupTimer = null;
function tab(name) {
  document.querySelectorAll('nav button').forEach((b) => b.classList.toggle('on', b.dataset.tab === name));
  document.querySelectorAll('.tab').forEach((t) => t.classList.toggle('on', t.id === `tab-${name}`));
  clearInterval(setupTimer);
  if (name === 'setup') {
    loadSetup();
    setupTimer = setInterval(loadSetup, 3000); // picks up a sign-in finished in Terminal
  }
  if (name === 'journal') loadJournal();
  if (name === 'settings') loadSettings();
  if (name === 'chat') $('input').focus();
}
document.querySelectorAll('nav button').forEach((b) => (b.onclick = () => tab(b.dataset.tab)));
api.on('panel:tab', tab);
window.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') api.send('companion:stop');
});

// --- state ----------------------------------------------------------------------------------------
api.on('state', (s) => {
  $('state-dot').dataset.state = s;
  $('state-label').textContent = s;
});

// --- chat -------------------------------------------------------------------------------------------
const messages = $('messages');
const MEETING_CHANNELS = new Set(['meeting-suggest', 'meeting-explain', 'meeting-summary', 'standup']);
let live = null; // the reply being streamed: { el, text, channel }

function addMsg(who, text, channel) {
  const el = document.createElement('div');
  el.className = `msg ${who}`;
  el.innerHTML = `<div class="meta">${who === 'user' ? (channel === 'voice' ? 'You (voice)' : 'You') : 'FRIDAY'}</div><div class="body"></div>`;
  el.querySelector('.body').innerHTML = md(text);
  messages.append(el);
  messages.scrollTop = messages.scrollHeight;
  return el;
}

const KIND_LABEL = { 'meeting-suggest': 'Suggested answer', 'meeting-explain': 'Explanation', 'meeting-summary': 'Summary', standup: 'Standup update' };
function addCard(channel) {
  const el = document.createElement('div');
  el.className = 'card';
  el.innerHTML = `<div class="kind">${KIND_LABEL[channel] || 'FRIDAY'}</div><div class="body"></div><div class="row actions" hidden><button class="copy">Copy</button><button class="speak" hidden>🔊 Speak in meeting</button></div>`;
  const assist = $('assist');
  assist.prepend(el);
  return el;
}

api.on('ui', (kind, p) => {
  if (kind === 'chat:user') {
    addMsg('user', p.text, p.channel);
    live = null;
  } else if (kind === 'chat:delta') {
    if (!live || live.channel !== p.channel) {
      const el = MEETING_CHANNELS.has(p.channel) ? addCard(p.channel) : addMsg('friday', '', p.channel);
      live = { el, text: '', channel: p.channel };
      if (MEETING_CHANNELS.has(p.channel)) tab('meeting');
    }
    live.text += p.text;
    live.el.querySelector('.body').innerHTML = md(live.text);
    if (!MEETING_CHANNELS.has(p.channel)) messages.scrollTop = messages.scrollHeight;
    $('tool').hidden = true;
  } else if (kind === 'chat:tool') {
    $('tool').hidden = false;
    $('tool').textContent = `${p.name}…`;
  } else if (kind === 'chat:done') {
    $('tool').hidden = true;
    if (!p.ok && p.error && !/interrupt/i.test(p.error)) {
      const el = addMsg('friday', `I couldn't finish that: ${p.error}`, 'text');
      el.classList.add('error');
    }
    if (live && MEETING_CHANNELS.has(live.channel)) finishCard(live);
    live = null;
  } else if (kind === 'auth:needed') showAuthBanner();
  else if (kind === 'approval') showApproval(p);
  else if (kind === 'approval:closed') document.getElementById(`ap-${p.id}`)?.remove();
  else if (kind === 'voice:log') voiceLog.unshift(p), (voiceLog.length = Math.min(voiceLog.length, 25)), renderVoiceLog();
  else if (kind === 'meeting:assist') tab('meeting');
});

// The answer to say in the meeting: the part before "Why:".
function speakable(text) {
  return text.split(/\n\s*\**why:?/i)[0].replace(/^\**suggested answer:?\**/i, '').trim();
}
function finishCard({ el, text, channel }) {
  const actions = el.querySelector('.actions');
  actions.hidden = false;
  actions.querySelector('.copy').onclick = () => navigator.clipboard.writeText(channel === 'meeting-suggest' ? speakable(text) : text);
  const speak = actions.querySelector('.speak');
  speak.hidden = !(channel === 'meeting-suggest' && $('m-voice').checked);
  speak.onclick = () => api.send('companion:speak-meeting', speakable(text));
}

$('composer').onsubmit = (e) => {
  e.preventDefault();
  const text = $('input').value.trim();
  if (!text) return;
  $('input').value = '';
  api.invoke('chat:send', text);
};
$('input').addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey) {
    e.preventDefault();
    $('composer').requestSubmit();
  }
});
$('talk').onclick = () => api.send('companion:listen');
$('stop').onclick = () => api.send('companion:stop');
$('reset').onclick = async () => {
  await api.invoke('chat:reset');
  messages.innerHTML = '';
  addMsg('friday', 'Fresh start. The previous conversation is still in your Claude Code history.', 'text');
};

async function showAuthBanner() {
  const b = $('banner');
  b.hidden = false;
  b.innerHTML = '';
  b.append('FRIDAY needs a Claude sign-in (once). ');
  const btn = document.createElement('button');
  btn.textContent = 'Sign in';
  btn.onclick = () => api.invoke('auth:open-login');
  const s = document.createElement('button');
  s.className = 'ghost';
  s.textContent = 'Settings';
  s.onclick = () => tab('settings');
  b.append(btn, ' ', s);
}

// --- permission before every action ---
const KIND = { shell: 'Command', files: 'Files', 'read-outside': 'Read', screen: 'Screen', computer: 'Mouse and keyboard', apps: 'Apps and links', script: 'AppleScript' };
function showApproval(req) {
  tab('chat');
  const el = document.createElement('div');
  el.className = 'approval';
  el.id = `ap-${req.id}`;
  el.innerHTML = '<div class="kind"></div><strong></strong><pre hidden></pre><div class="row wrap"><button class="primary" data-a="allow">Allow</button><button data-a="allow-session">Allow for this conversation</button><span class="grow"></span><button class="danger" data-a="deny">Don’t allow</button></div>';
  el.querySelector('.kind').textContent = `FRIDAY asks · ${KIND[req.category] || req.category.replace(/^tool:/, '')}`;
  el.querySelector('strong').textContent = req.summary;
  if (req.detail) {
    const pre = el.querySelector('pre');
    pre.hidden = false;
    pre.textContent = req.detail;
  }
  el.querySelectorAll('button').forEach((b) => {
    b.onclick = () => {
      api.send('approval:answer', { id: req.id, answer: b.dataset.a });
      el.remove();
    };
  });
  $('approvals').append(el);
  el.scrollIntoView({ block: 'nearest' });
}

// --- meeting -----------------------------------------------------------------------------------------
const consentOk = () => ($('m-start').disabled = !$('m-consent').checked);
$('m-consent').onchange = consentOk;
$('m-start').onclick = async () => {
  await api.invoke('meeting:start', { title: $('m-title').value.trim() || 'Meeting', consent: $('m-consent').checked, systemAudio: $('m-system').checked });
};
$('m-stop').onclick = () => api.invoke('meeting:stop');
$('m-help').onclick = () => api.send('companion:help-answer');
$('m-sum').onclick = () => api.send('companion:summary');
$('m-standup').onclick = $('m-standup2').onclick = () => api.send('companion:standup');
$('m-save').onclick = async () => {
  const file = await api.invoke('meeting:save', '');
  addMsg('friday', `Transcript saved to \`${file}\`.`, 'text');
};
$('m-paste-help').onclick = () => {
  const t = $('m-paste').value.trim();
  if (t) api.invoke('chat:send', `Help me answer. Here is the meeting transcript or notes:\n\n${t}\n\nFind the most recent question directed at me, look up the facts you need, and draft what I should say.`, 'meeting-suggest');
};
$('m-paste-sum').onclick = () => {
  const t = $('m-paste').value.trim();
  if (t) api.invoke('chat:send', `Summarize this meeting: decisions, action items (who, what, mine?), open questions.\n\n${t}`, 'meeting-summary');
};

function renderMeeting(m) {
  $('meeting-off').hidden = m.active;
  $('meeting-on').hidden = !m.active;
  $('m-live-title').textContent = m.title;
  if (m.active) {
    $('m-consent').checked = false;
    consentOk();
  }
}
api.on('meeting:state', renderMeeting);
api.on('meeting:line', (l) => {
  const d = document.createElement('div');
  d.innerHTML = `<span class="${l.speaker === 'Me' ? 'me' : 'others'}"></span> `;
  d.firstChild.textContent = `${l.speaker}:`;
  d.append(l.text);
  $('transcript').append(d);
  $('transcript').scrollTop = $('transcript').scrollHeight;
});

// --- journal ------------------------------------------------------------------------------------------
async function loadJournal() {
  const notes = (await api.invoke('journal:list')).reverse();
  const box = $('journal');
  box.innerHTML = notes.length ? '' : '<p class="muted">Nothing yet. FRIDAY adds notes as you work together, or ask her to review your progress.</p>';
  for (const n of notes) {
    const row = document.createElement('div');
    row.className = 'note';
    row.innerHTML = '<span class="k"></span><div><div class="t"></div><div class="muted e"></div></div><button class="x" title="Delete">×</button>';
    row.querySelector('.k').textContent = n.kind;
    row.querySelector('.t').textContent = n.text;
    row.querySelector('.e').textContent = `${n.at.slice(0, 10)}${n.evidence ? ` · ${n.evidence}` : ''}`;
    row.querySelector('.x').onclick = async () => {
      await api.invoke('journal:remove', n.at);
      loadJournal();
    };
    box.append(row);
  }
}
const ask = (text) => {
  tab('chat');
  api.invoke('chat:send', text);
};
$('j-review').onclick = () => ask('Review my progress as a developer: read my development journal (journal_read) and my recent work (recent_activity since last week). Tell me honestly what improved, where I still have gaps, and the one thing to focus on next. Note anything new in the journal.');
$('j-topic').onclick = () => ask('Pick one learning topic for me today, based on my journal and recent work. Why it matters now, in three sentences, and one 20-minute exercise.');
$('j-feedback').onclick = () => ask('Give me constructive feedback on how I communicated in the last meeting (use meeting_transcript; my lines are "Me"): clarity, structure, confidence, and one concrete phrasing I could have used instead. Be honest.');

// --- first-run setup ---
function step(id, state, html) {
  const el = $(id);
  const b = el.querySelector('.badge');
  b.className = `badge ${state}`;
  b.textContent = state === 'ok' ? 'ready' : state === 'todo' ? 'to do' : 'optional';
  el.querySelector('.detail').innerHTML = html;
}
async function loadSetup() {
  const st = await api.invoke('setup:status');
  const c = st.claude;
  step('su-claude', c.loggedIn || c.hasApiKey ? 'ok' : 'todo', c.loggedIn ? `Signed in (${esc(c.method)}).` : c.hasApiKey ? 'Using your API key (kept in the Keychain).' : 'FRIDAY needs your own Claude sign-in once. A browser window opens; come back here afterwards.');
  $('su-login').hidden = c.loggedIn || c.hasApiKey;
  $('su-key').hidden = c.loggedIn || c.hasApiKey;

  const p = st.project;
  const found = [p.hasClaudeMd && 'a CLAUDE.md', p.isGit && 'git history', p.memoryFiles && `${p.memoryFiles} Claude Code memory notes`].filter(Boolean);
  step('su-project', p.exists && !p.isHome ? 'ok' : 'todo', `<code>${esc(p.dir)}</code><br>${p.isHome ? 'Choose the project you work on: FRIDAY reads its CLAUDE.md, git history and Claude Code memory.' : found.length ? `Found ${found.join(', ')}.` : 'No CLAUDE.md, git history or memory here: she can still read the files.'}`);

  const t = st.tools;
  const servers = t.servers.length ? `MCP servers from your Claude Code setup: <strong>${t.servers.map(esc).join(', ')}</strong>. She uses only the tools that read.` : 'No MCP servers in <code>~/.claude.json</code>: she works from your files and git. Add servers in Claude Code and she picks them up.';
  const az = t.azure ? (t.azure.signedIn ? `<br>Azure DevOps signs in through the Azure CLI as ${esc(t.azure.user)}.` : '<br>Azure DevOps needs the Azure CLI signed in: run <code>az login</code> in Terminal.') : '';
  step('su-tools', t.azure && !t.azure.signedIn ? 'todo' : t.servers.length ? 'ok' : 'info', servers + az);

  const v = st.voice;
  const mic = v.mic === 'granted' ? 'Microphone allowed.' : 'Microphone not allowed yet: System Settings › Privacy &amp; Security › Microphone (Electron, or FRIDAY).';
  const models = v.ears && v.neural ? 'Speech and voice models ready.' : 'Downloading the speech and voice models (once, about 210 MB)…';
  step('su-voice', v.mic === 'granted' && v.ears ? 'ok' : 'todo', `${mic} ${models}${v.ears ? ' Then say <strong>“Friday”</strong>, or press <strong>⌘⇧Space</strong>.' : ''}`);
}
$('su-login').onclick = () => api.invoke('auth:open-login');
$('su-key').onclick = () => {
  tab('settings');
  $('s-key-row').hidden = false;
};
$('su-folder').onclick = async () => {
  await api.invoke('setup:choose-project');
  loadSetup();
};
$('su-test').onclick = () => api.send('voice:test');
$('su-done').onclick = async () => {
  await api.invoke('setup:done');
  tab('chat');
};
$('s-setup').onclick = () => tab('setup');

// --- voice check ---
let voiceLog = [];
const RESULT = { woke: '✓ woke', ignored: '· ignored', command: '→ request', 'follow-up': '→ follow-up' };
function renderVoiceLog() {
  const box = $('voice-log');
  if (!box || !$('voice-check').open) return;
  box.innerHTML = voiceLog.length ? '' : '<p class="muted">Nothing heard yet.</p>';
  for (const e of voiceLog) {
    const row = document.createElement('div');
    row.className = 'note';
    row.innerHTML = '<span class="k"></span><div class="t"></div>';
    row.querySelector('.k').textContent = RESULT[e.result] || e.result;
    row.querySelector('.t').textContent = `${e.at.slice(11, 19)} · ${e.seconds}s · “${e.text || '(nothing understood)'}”`;
    box.append(row);
  }
}
$('voice-check').addEventListener('toggle', async () => {
  voiceLog = await api.invoke('voice:log');
  renderVoiceLog();
});

// --- settings --------------------------------------------------------------------------------------------
let s = null;
const FIELDS = ['micSensitivity', 'actionMode', 'projectDir', 'model', 'voiceModel', 'effort', 'allowWeb', 'wakeWord', 'micDeviceId', 'voice', 'rate', 'wakeWordEnabled', 'micMuted', 'speakReplies', 'followUp', 'showCaptions', 'meetingOutputDeviceId', 'openAtLogin', 'avatar'];

async function loadSettings() {
  s = await api.invoke('settings:get');
  const [voices, devices, status] = await Promise.all([api.invoke('voices:list'), navigator.mediaDevices.enumerateDevices().catch(() => []), api.invoke('status:get')]);
  fillGroups($('s-voice'), [
    { label: voices.neuralFailed ? 'Natural voices (unavailable: macOS voice used)' : voices.neuralReady ? 'Natural voices (neural, on this Mac)' : 'Natural voices (loading…)', opts: voices.neural.map((v) => ({ v: `kokoro:${v.id}`, t: v.label })) },
    { label: 'macOS voices', opts: voices.system.map((v) => ({ v: v.name, t: `${v.name} · ${v.locale}` })) },
  ]);
  fill($('s-micDeviceId'), [{ v: 'default', t: 'System default' }, ...devices.filter((d) => d.kind === 'audioinput' && d.deviceId !== 'default').map((d) => ({ v: d.deviceId, t: d.label || 'Microphone' }))]);
  fill($('s-meetingOutputDeviceId'), [{ v: '', t: 'Speakers (not into the meeting)' }, ...devices.filter((d) => d.kind === 'audiooutput' && d.deviceId !== 'default').map((d) => ({ v: d.deviceId, t: d.label || 'Output' }))]);
  for (const k of FIELDS) {
    const el = $(`s-${k}`);
    if (!el) continue;
    if (el.type === 'checkbox') el.checked = Boolean(s[k]);
    else el.value = s[k] ?? '';
  }
  $('s-voice').value = voices.current;
  $('s-rate-v').textContent = s.rate;
  for (const [k, v] of Object.entries(s.hotkeys)) $(`hk-${k}`) && ($(`hk-${k}`).value = v);
  $('s-readFolders').value = (s.readFolders || []).join('\n');
  renderPerms(await api.invoke('perm:status'));
  $('p-morningBrief').checked = s.proactive.morningBrief;
  $('p-morningBriefTime').value = s.proactive.morningBriefTime;
  $('p-learningTopic').checked = s.proactive.learningTopic;
  const dev = devices.find((d) => d.deviceId === s.meetingOutputDeviceId);
  $('m-device').textContent = dev?.label || 'the speakers';
  renderStatus(status);
}

function fillGroups(select, groups) {
  select.innerHTML = '';
  for (const g of groups) {
    const og = document.createElement('optgroup');
    og.label = g.label;
    for (const o of g.opts) {
      const op = document.createElement('option');
      op.value = o.v;
      op.textContent = o.t;
      og.append(op);
    }
    select.append(og);
  }
}

function fill(select, opts) {
  select.innerHTML = '';
  for (const o of opts) {
    const op = document.createElement('option');
    op.value = o.v;
    op.textContent = o.t;
    select.append(op);
  }
}

function renderStatus(st) {
  const el = $('claude-status');
  const mcp = (st.mcp || []).map((m) => `${m.name}: <span class="${m.status === 'connected' ? 'ok' : 'bad'}">${m.status}</span>`).join(' · ');
  el.innerHTML = st.ready
    ? `<span class="ok">● Connected</span> · ${esc(st.model || '')} · Claude Code ${esc(st.version || '')}<br>Tools: ${mcp || 'none'}<br>Credential: ${st.hasApiKey ? 'API key (Keychain)' : 'Claude sign-in'}`
    : `<span class="bad">● Not connected yet</span>. Ask FRIDAY something to start the session; if it asks for a sign-in, use the button below.${st.asrReady ? '' : '<br>Voice models are still loading (first start downloads them once).'}`;
}
api.on('status', async () => tab && $('tab-settings').classList.contains('on') && renderStatus(await api.invoke('status:get')));

const save = (patch) => api.invoke('settings:update', patch);
for (const k of FIELDS) {
  const el = $(`s-${k}`);
  if (!el) continue;
  el.addEventListener('change', () => save({ [k]: el.type === 'checkbox' ? el.checked : el.type === 'range' ? Number(el.value) : el.value }));
}
$('s-rate').addEventListener('input', () => ($('s-rate-v').textContent = $('s-rate').value));
for (const k of ['activate', 'panel', 'stop', 'helpAnswer']) $(`hk-${k}`).addEventListener('change', (e) => save({ hotkeys: { [k]: e.target.value.trim() } }));
$('p-morningBrief').onchange = (e) => save({ proactive: { morningBrief: e.target.checked } });
$('p-morningBriefTime').onchange = (e) => save({ proactive: { morningBriefTime: e.target.value } });
$('p-learningTopic').onchange = (e) => save({ proactive: { learningTopic: e.target.checked } });
$('s-readFolders').addEventListener('change', () => save({ readFolders: $('s-readFolders').value.split('\n').map((x) => x.trim()).filter(Boolean) }));
function renderPerms(p) {
  const yes = (v) => (v ? '<span class="ok">allowed</span>' : '<span class="bad">not allowed yet</span>');
  $('perm-status').innerHTML = p.helper ? `Clicking and typing: ${yes(p.accessibility)} · Seeing the screen: ${yes(p.screen)}` : `Clicking and typing are off: ${esc(p.error || 'the helper is not built')}`;
}
$('perm-acc').onclick = () => api.invoke('perm:open', 'accessibility');
$('perm-screen').onclick = () => api.invoke('perm:open', 'screen');
$('s-login').onclick = () => api.invoke('auth:open-login');
$('s-key-show').onclick = () => ($('s-key-row').hidden = !$('s-key-row').hidden);
$('s-key-save').onclick = async () => {
  try {
    await api.invoke('auth:set-key', $('s-key').value);
    $('s-key').value = '';
    $('s-key-row').hidden = true;
    loadSettings();
  } catch (e) {
    alert(e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, ''));
  }
};
$('s-key-clear').onclick = async () => {
  await api.invoke('auth:clear-key');
  loadSettings();
};
$('s-test-voice').onclick = () => api.send('voice:test');
$('s-open-data').onclick = () => api.invoke('app:open-path', 'data');
$('s-open-logs').onclick = () => api.invoke('app:open-path', 'logs');
$('m-voice').onchange = () => document.querySelectorAll('.card .speak').forEach((b) => (b.hidden = !$('m-voice').checked || !b.closest('.card').querySelector('.kind').textContent.startsWith('Suggested')));

// --- start -----------------------------------------------------------------------------------------------
const st = await api.invoke('status:get');
renderMeeting(st.meeting);
$('state-dot').dataset.state = st.state;
$('state-label').textContent = st.state;
addMsg('friday', 'Hi. Say **“Friday”**, press **⌘⇧Space**, or type here. I know your project, your Claude memory and your tools, and I can act on your Mac: I always ask before I do anything.', 'text');

// AI services for writing and grading questions.
//   app       - the viewer's own Claude account, when this page is opened as a Claude artifact
//   chat      - the viewer's own ChatGPT or Claude website login: copy the prompt over, paste the JSON reply back
//   anthropic - the viewer's Anthropic API key, called from this browser (raw HTTP; the page has no build step)
//   openai    - the viewer's OpenAI API key, called from this browser
// Keys stay in this browser: in memory, or in localStorage only if the viewer ticks "remember".
const ART_URL = 'https://claude.ai/artifact/KVZa8r6iJx1qoGPswrFtbn';
const IN_CLAUDE = !!window.claude;              // inside a Claude artifact, other hosts are blocked, so API keys cannot be used
const AI_PROVIDERS = IN_CLAUDE ? ['app', 'chat'] : ['chat', 'anthropic', 'openai'];
const readKey = p => { try { return localStorage.getItem('c8lab:key:' + p) || ''; } catch { return ''; } };
const writeKey = (p, v) => { try { v ? localStorage.setItem('c8lab:key:' + p, v) : localStorage.removeItem('c8lab:key:' + p); } catch {} };
S.ai = {
  provider: AI_PROVIDERS.includes(store.get('aiProvider')) ? store.get('aiProvider') : AI_PROVIDERS[0],
  remember: store.get('aiRemember', false),
  keys: {anthropic: readKey('anthropic'), openai: readKey('openai')},
  models: {anthropic: store.get('aiModel:anthropic', 'claude-opus-5-5'), openai: store.get('aiModel:openai', 'gpt-5')},
};
const aiReady = () => S.ai.provider === 'app' ? !!S.sample : S.ai.provider === 'chat' ? true : !!S.ai.keys[S.ai.provider];

// Reads the first JSON value out of a reply, tolerating code fences or a sentence around it.
function parseLoose(text) {
  const s = String(text || '').trim();
  const tries = [s];
  const fence = s.match(/```(?:json)?\s*([\s\S]*?)```/i); if (fence) tries.push(fence[1]);
  const i = Math.min(...['{', '['].map(c => s.indexOf(c)).filter(x => x >= 0)); const j = Math.max(s.lastIndexOf('}'), s.lastIndexOf(']'));
  if (isFinite(i) && j > i) tries.push(s.slice(i, j + 1));
  for (const x of tries) { try { return JSON.parse(x); } catch {} }
  throw {code: 'invalid_json', text: s};
}

// Claude Messages API over HTTP, streamed so long case-study replies do not time out.
const FALLBACK_MODELS = ['claude-opus-5-5', 'claude-opus-5', 'claude-sonnet-5-5', 'claude-fable-5-2', 'claude-fable-5-1'];
async function callAnthropic(prompt, kind, signal, onProgress, onText) {
  const messages = Array.isArray(prompt) ? prompt : [{role: 'user', content: prompt}];
  const model = (S.ai.models.anthropic || '').trim() || 'claude-opus-5-5';
  const headers = {'content-type': 'application/json', 'x-api-key': S.ai.keys.anthropic, 'anthropic-version': '2026-10-21', 'anthropic-dangerous-direct-browser-access': 'true'};
  const body = {model, max_tokens: kind === 'grade' || kind === 'ask' ? 8000 : 64000, stream: true, messages};
  if (/^claude-(opus-5|sonnet-5-5|haiku-5-5|fable-5|mythos-5)/.test(model)) body.output_config = {effort: kind === 'grade' ? 'low' : kind === 'ask' ? 'medium' : 'high'};
  if (FALLBACK_MODELS.includes(model)) { headers['anthropic-beta'] = 'server-side-fallback-2026-07-01'; body.fallbacks = 'default'; }
  let res;
  try { res = await fetch('https://api.anthropic.com/v1/messages', {method: 'POST', headers, body: JSON.stringify(body), signal}); }
  catch (e) { throw e?.name === 'AbortError' ? {code: 'cancelled'} : {code: 'network'}; }
  if (!res.ok) { const j = await res.json().catch(() => null); throw {code: 'http', status: res.status, message: j?.error?.message || res.statusText}; }
  const reader = res.body.getReader(), dec = new TextDecoder();
  let buf = '', text = '', stop = null;
  try {
    for (;;) {
      const {value, done} = await reader.read(); if (done) break;
      buf += dec.decode(value, {stream: true});
      let cut;
      while ((cut = buf.indexOf('\n\n')) >= 0) {
        const chunk = buf.slice(0, cut); buf = buf.slice(cut + 2);
        const data = chunk.split('\n').filter(l => l.startsWith('data:')).map(l => l.slice(5).trim()).join('');
        if (!data) continue;
        let ev; try { ev = JSON.parse(data); } catch { continue; }
        if (ev.type === 'content_block_delta' && ev.delta?.type === 'text_delta') { text += ev.delta.text; onProgress?.(text.length); onText?.(text); }
        else if (ev.type === 'message_delta' && ev.delta?.stop_reason) stop = ev.delta.stop_reason;
        else if (ev.type === 'error') throw {code: 'http', status: 'stream', message: ev.error?.message || 'stream error'};
      }
    }
  } catch (e) { throw e?.name === 'AbortError' ? {code: 'cancelled'} : e; }
  if (stop === 'refusal') throw {code: 'refused'};
  if (stop === 'max_tokens') throw {code: 'truncated'};
  return text;
}

// OpenAI Chat Completions over HTTP, asking for a JSON object back.
async function callOpenAI(prompt, signal, json = true) {
  const messages = Array.isArray(prompt) ? prompt : [{role: 'user', content: prompt}];
  const model = (S.ai.models.openai || '').trim() || 'gpt-5';
  let res;
  try {
    res = await fetch('https://api.openai.com/v1/chat/completions', {method: 'POST', signal,
      headers: {'content-type': 'application/json', authorization: 'Bearer ' + S.ai.keys.openai},
      body: JSON.stringify(json ? {model, messages, response_format: {type: 'json_object'}} : {model, messages})});
  } catch (e) { throw e?.name === 'AbortError' ? {code: 'cancelled'} : {code: 'network'}; }
  const j = await res.json().catch(() => null);
  if (!res.ok) throw {code: 'http', status: res.status, message: j?.error?.message || res.statusText};
  const choice = j?.choices?.[0];
  if (choice?.finish_reason === 'length') throw {code: 'truncated'};
  return choice?.message?.content || '';
}

async function aiJSON(prompt, {kind = 'gen', signal, onProgress} = {}) {
  const p = S.ai.provider;
  if (p === 'app') return S.sample.json(prompt, {signal, cache: false, modelTier: kind === 'grade' ? 'default' : nCases() ? 'complex' : 'default'});
  if (p === 'anthropic') return parseLoose(await callAnthropic(prompt, kind, signal, onProgress));
  if (p === 'openai') return parseLoose(await callOpenAI(prompt, signal));
  throw {code: 'manual'};
}
function aiErrMsg(e) {
  const c = e?.code;
  if (c === 'http') {
    if (e.status === 401 || e.status === 403) return t('eKey');
    if (e.status === 429) return t('wRate');
    return t('eHttp', {s: e.status, m: String(e.message || '').slice(0, 160)});
  }
  return t({not_granted: 'wNotGranted', rate_limited: 'wRate', invalid_json: 'wJson', network: 'eNet', refused: 'eRefused', truncated: 'eTrunc'}[c] || 'wConn');
}

// ---------- copy-paste flow for ChatGPT / Claude websites ----------
async function copyText(s) { try { await navigator.clipboard.writeText(s); return true; } catch { return false; } }
function showChatFlow(prompt) {
  S.chatPrompt = prompt;
  setStatus(`<div class="chatflow">
    <b>${t('chatTitle')}</b>
    <ol>
      <li><button class="ghost" data-act="chatCopy">${t('chatCopy')}</button> <span class="hint" id="chatCopied"></span></li>
      <li>${t('chatOpen')} <a class="ghost" href="https://chatgpt.com/" target="_blank" rel="noopener">ChatGPT ↗</a> <a class="ghost" href="https://claude.ai/new" target="_blank" rel="noopener">Claude ↗</a></li>
      <li>${t('chatPasteStep')}</li>
    </ol>
    <details><summary>${t('chatShow')}</summary><textarea id="chatPromptBox" readonly>${esc(prompt)}</textarea></details>
    <textarea id="chatIn" placeholder="${esc(t('chatPastePh'))}"></textarea>
    <div class="q-actions"><button class="primary" data-act="chatImport">${t('chatImport')}</button><span class="hint" id="chatErr"></span></div>
  </div>`);
}

// ---------- AI service panel in the setup rail ----------
function renderAIPanel() {
  const p = S.ai.provider;
  const label = {app: t('pvApp'), chat: t('pvChat'), anthropic: t('pvAnthropic'), openai: t('pvOpenAI')};
  let conf = '';
  if (p === 'app') conf = `<p class="hint">${t(S.sample ? 'appReady' : 'appWait')}</p>`;
  else if (p === 'chat') conf = `<p class="hint">${t('chatNote')}</p>`;
  else conf = `
    <label class="field"><span>API key</span><input id="aiKey" type="password" autocomplete="off" spellcheck="false" placeholder="${p === 'anthropic' ? 'sk-ant-…' : 'sk-…'}" value="${esc(S.ai.keys[p])}"></label>
    <label class="field"><span>${t('modelLabel')}</span><input id="aiModel" list="aiModels-${p}" autocomplete="off" spellcheck="false" value="${esc(S.ai.models[p])}"></label>
    <datalist id="aiModels-anthropic"><option value="claude-opus-5-5"><option value="claude-sonnet-5-5"><option value="claude-haiku-5-5"></datalist>
    <datalist id="aiModels-openai"><option value="gpt-5"><option value="gpt-5-mini"></datalist>
    <label class="check"><input type="checkbox" id="aiRemember"${S.ai.remember ? ' checked' : ''}> ${t('remember')}</label>
    <p class="hint">${t(p === 'anthropic' ? 'keyNoteA' : 'keyNoteO')}</p>`;
  $('#aiPanel').innerHTML = `
    ${IN_CLAUDE ? '' : `<a class="claude-link" href="${ART_URL}" target="_blank" rel="noopener"><b>${t('openInClaude')}</b><span>${t('openInClaudeHint')}</span></a>`}
    <div class="seg">${AI_PROVIDERS.map(x => `<button data-aip="${x}" class="${x === p ? 'on' : ''}" aria-pressed="${x === p}">${esc(label[x])}</button>`).join('')}</div>
    ${conf}`;
}
document.addEventListener('input', e => {
  const p = S.ai.provider;
  if (e.target.id === 'aiKey') { S.ai.keys[p] = e.target.value.trim(); if (S.ai.remember) writeKey(p, S.ai.keys[p]); }
  if (e.target.id === 'aiModel') { S.ai.models[p] = e.target.value.trim(); store.set('aiModel:' + p, S.ai.models[p]); }
});
document.addEventListener('change', e => {
  if (e.target.id !== 'aiRemember') return;
  S.ai.remember = e.target.checked; store.set('aiRemember', S.ai.remember);
  ['anthropic', 'openai'].forEach(p => writeKey(p, S.ai.remember ? S.ai.keys[p] : ''));
});

// ---------- ask the AI about one question's solution (multi-turn, streamed) ----------
async function aiText(turns, {onText, signal} = {}) {
  const p = S.ai.provider;
  if (p === 'app') return (await S.sample(turns, {signal, cache: false, onText: ({text}) => onText?.(text)})).text;
  if (p === 'anthropic') return callAnthropic(turns, 'ask', signal, null, onText);
  if (p === 'openai') { const txt = await callOpenAI(turns, signal, false); onText?.(txt); return txt; }
  throw {code: 'manual'};
}
const askWho = () => ({app: 'Claude', anthropic: 'Claude', openai: 'ChatGPT', chat: 'ChatGPT / Claude'})[S.ai.provider] || 'Claude';
// Light Markdown for AI replies: escape first, then ``` blocks, `code`, **bold**, line breaks.
function md(s) {
  const parts = String(s).split('```');
  return parts.map((x, i) => i % 2 ? `<pre class="code">${esc(x.replace(/^[a-z]*\n/, ''))}</pre>` : rich(x)).join('');
}
function studentAnswer(q, key) {
  if (q.k === 'mc' || q.k === 'tf') { const c = document.querySelector(`input[name="q${key}"]:checked`); if (!c) return '(no answer)'; const j = +c.value; return q.k === 'tf' ? t(j === 0 ? 'T' : 'F') : `${LETTERS[j]}. ${q.c[j]}`; }
  if (q.k === 'multi') { const v = [...document.querySelectorAll(`input[name="q${key}"]:checked`)].map(e => LETTERS[+e.value]); return v.length ? v.join(', ') : '(no answer)'; }
  if (q.k === 'code') return q.blanks.map((b, j) => `[${b.l}] ${(el(`q${key}b${j}`)?.value || '').trim() || '(blank)'}`).join('; ');
  return (el(`q${key}t`)?.value || '').trim() || '(no answer)';
}
function askContext(q, key) {
  const parent = String(key).includes('-') ? S.exam[+String(key).split('-')[0]] : null;
  const L = {zh: 'simplified Chinese, keeping English course terms', en: 'English', es: 'Spanish, keeping code and course terms in English'}[LANG];
  let right = '';
  if (q.k === 'mc') right = `${LETTERS[q.a]}. ${q.c[q.a]}`;
  else if (q.k === 'multi') right = q.a.map(j => `${LETTERS[j]}. ${q.c[j]}`).join(' | ');
  else if (q.k === 'tf') right = q.a ? 'True' : 'False';
  else if (q.k === 'code') right = q.blanks.map(b => `[${b.l}] ${b.acc.join('  OR  ')}`).join('; ');
  else right = q.a;
  return `You are a patient UC Berkeley Data 8 (Data C8) tutor. A student is reviewing a practice question and is not satisfied with the explanation the app gave. Answer the student's question directly, in ${L}, using the course's approach (the datascience Table API, simulation-based inference, the course's precise wording such as "fail to reject the null"). If the official answer or explanation is wrong or unclear, say so plainly and give the correct reasoning. Keep it focused: usually under 200 words, with a small example when it helps.

${parent ? `Case-study background: ${parent.bg}\n${parent.cols ? 'Columns: ' + parent.cols.join('; ') + '\n' : ''}${parent.code ? 'Shared code:\n' + parent.code + '\n' : ''}` : ''}Question: ${q.q}
${q.code ? 'Code:\n' + q.code + '\n' : ''}${q.c ? 'Choices:\n' + q.c.map((c, j) => `${LETTERS[j]}. ${c}`).join('\n') + '\n' : ''}Official answer: ${right}
${q.p && q.p.length ? 'Grading key points: ' + q.p.join(' | ') + '\n' : ''}Official explanation: ${q.e || '(none)'}
Student's answer: ${studentAnswer(q, key)}`;
}
// A link that opens this same question in the Claude version of the page (plain #name only: letters, digits, hyphens).
function askHash(q, key) {
  const parent = String(key).includes('-') ? S.exam[+String(key).split('-')[0]] : null;
  let h = null;
  if (parent && CASES.some(c => c.id === parent.id)) h = `ask-c-${parent.id}-p-${q.l}`;
  else if (!parent && q._src?.genId) h = `ask-g-${q._src.genId}-s-${q._src.seed}`;
  else if (BANK.some(b => b.id === q.id)) h = `ask-b-${q.id}`;
  return h && /^[A-Za-z0-9-]+$/.test(h) ? h : null;
}
// Off Claude, without an API key, the in-page answer comes from the Claude version of this page.
const useClaudeLink = () => !IN_CLAUDE && S.ai.provider === 'chat';
function askHTML(q, key) {
  if (useClaudeLink()) {
    const h = askHash(q, key);
    if (h) return `<div class="ask"><a class="primary ask-link" href="${ART_URL}#${h}" target="_blank" rel="noopener">${esc(t('askInClaude'))}</a><p class="hint">${esc(t('askInClaudeHint'))}</p></div>`;
  }
  if (!q.askOpen) return `<button class="ghost ask-btn" data-ask-open="${key}">${esc(t('askOpen', {who: askWho()}))}</button>`;
  const thread = (q.chat || []).map(m => `<div class="msg ${m.role}"><b>${esc(m.role === 'user' ? t('askYou') : askWho())}</b><div class="msg-body">${m.role === 'user' ? rich(m.content) : md(m.content || t('askThinking'))}</div></div>`).join('');
  return `<div class="ask" id="ask${key}">
    <div class="ask-h">${esc(t('askOpen', {who: askWho()}))}</div>
    ${thread}${q.askNote ? `<p class="hint">${q.askNote}</p>` : ''}
    <textarea id="askIn${key}" placeholder="${esc(t('askPh'))}"></textarea>
    <div class="q-actions"><button class="primary" data-ask-send="${key}"${q.askBusy ? ' disabled' : ''}>${esc(t('askSend'))}</button></div>
  </div>`;
}
const rerenderExplain = key => { const q = getQ(key), box = el('ex' + key); if (q && box && box.querySelector('.explain')) box.innerHTML = explainHTML(q, key); };
async function askSend(key) {
  const q = getQ(key); const box = el(`askIn${key}`); const text = (box?.value || '').trim();
  if (!text || q.askBusy) return;
  q.chat = q.chat || []; q.askNote = '';
  const ctx = askContext(q, key);
  if (S.ai.provider === 'chat') {
    const full = `${ctx}\n\nStudent's question: ${text}`;
    const ok = await copyText(full);
    q.askNote = esc(t(ok ? 'askCopied' : 'copyFail')) + ' <a href="https://chatgpt.com/" target="_blank" rel="noopener">ChatGPT ↗</a> · <a href="https://claude.ai/new" target="_blank" rel="noopener">Claude ↗</a>'
      + (ok ? '' : `<textarea class="ask-copy" readonly>${esc(full)}</textarea>`);
    rerenderExplain(key); return;
  }
  if (!aiReady()) { q.askNote = esc(t(S.ai.provider === 'app' ? 'appWait' : 'needKey')); rerenderExplain(key); return; }
  // The first user turn carries the question's full context; later turns are the student's follow-ups.
  const turns = q.chat.map((m, i) => ({role: m.role, content: i === 0 ? `${ctx}\n\nStudent's question: ${m.content}` : m.content}));
  turns.push({role: 'user', content: q.chat.length ? text : `${ctx}\n\nStudent's question: ${text}`});
  q.chat.push({role: 'user', content: text}, {role: 'assistant', content: ''});
  q.askBusy = true; rerenderExplain(key);
  const bubble = () => el(`ask${key}`)?.querySelectorAll('.msg.assistant .msg-body');
  try {
    const reply = await aiText(turns, {onText: txt => { q.chat[q.chat.length - 1].content = txt; const b = bubble(); if (b && b.length) b[b.length - 1].innerHTML = md(txt); }});
    q.chat[q.chat.length - 1].content = reply || '';
  } catch (e) {
    q.chat.pop(); q.chat.pop();
    q.askNote = esc(t('askErr', {w: aiErrMsg(e)}));
    if (box) box.value = text;
  } finally {
    q.askBusy = false; rerenderExplain(key); savePinned();
    if (q.askNote && el(`askIn${key}`)) el(`askIn${key}`).value = text;
  }
}

// In the Claude version: a link like #ask-b-ci1 opens that one question with its answer shown and the ask box open.
function openAskLink() {
  const h = location.hash.slice(1);
  if (!h.startsWith('ask-')) return false;
  let src = null, part = null;
  let m;
  if ((m = h.match(/^ask-b-([A-Za-z0-9-]+)$/))) src = BANK.find(b => b.id === m[1]);
  else if ((m = h.match(/^ask-c-([A-Za-z0-9-]+)-p-([a-z]+)$/))) { src = CASES.find(c => c.id === m[1]); part = m[2]; }
  else if ((m = h.match(/^ask-g-([A-Za-z0-9-]+)-s-(\d+)$/))) { const g = GENS.find(x => x.id === m[1]); if (g) src = {genId: g.id, seed: +m[2], id: g.id + '-link', t: g.t, d: g.d}; }
  if (!src) return false;
  S.pinned = false;               // keep any pinned paper in storage, but do not overwrite it with this one question
  S.title = {key: 'tAsk'}; S.exam = [prep(src)];
  renderExam();
  const key = part ? `0-${S.exam[0].parts.findIndex(p => p.l === part)}` : '0';
  const q = getQ(key);
  if (!q) return false;
  q.revealed = true; q.askOpen = true;
  el('ex' + key).innerHTML = explainHTML(q, key);
  location.hash = '#paper';
  setStatus(t('askLanded'));
  setTimeout(() => { el('qcard' + key)?.scrollIntoView({block: 'start'}); el('askIn' + key)?.focus(); }, 80);
  return true;
}

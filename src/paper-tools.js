// ---------- pinned paper: the same paper (and your answers) survives reloads until you unpin it ----------
const PIN_KEY = 'pinned';
S.pinned = !!store.get(PIN_KEY, null);
const unitState = p => ({res: p.res, self: p.self, ai: p.ai, revealed: p.revealed, firstScore: p.firstScore, everWrong: p.everWrong, attempts: p.attempts, chat: p.chat, askOpen: p.askOpen});
function snapshotAnswers() {
  const a = {};
  document.querySelectorAll('#questions input, #questions textarea').forEach(e => {
    if (!e.id) return;
    if (e.type === 'radio' || e.type === 'checkbox') { if (e.checked) a[e.id] = true; }
    else if (e.value) a[e.id] = e.value;
  });
  return a;
}
function savePinned() {
  if (!S.pinned) return;
  store.set(PIN_KEY, {
    items: S.exam.map(q => ({src: q._src, order: q._order, state: q.k === 'case' ? q.parts.map(unitState) : unitState(q)})),
    title: S.title, mode: S.mode, startedAt: S.startedAt, endedAt: S.endedAt || null, submitted: S.submitted, answers: snapshotAnswers(),
  });
}
let pinTimer = null;
const savePinnedSoon = () => { if (!S.pinned) return; clearTimeout(pinTimer); pinTimer = setTimeout(savePinned, 400); };
function restorePinned() {
  const P = store.get(PIN_KEY, null);
  if (!P || !Array.isArray(P.items) || !P.items.length) { S.pinned = false; return false; }
  try {
    S.title = P.title || {key: 'tPracticeOne'}; S.mode = P.mode || S.mode;
    S.exam = P.items.map(it => { const q = shuffleChoices(baseOf(it.src), it.order); q._src = it.src; return q; });
    renderExam();
    S.startedAt = P.startedAt || S.startedAt;
    S.exam.forEach((q, i) => {
      const st = P.items[i].state;
      if (q.k === 'case') q.parts.forEach((p, j) => Object.assign(p, (st || [])[j] || {})); else Object.assign(q, st || {});
    });
    for (const [id, v] of Object.entries(P.answers || {})) { const e = el(id); if (!e) continue; if (v === true) e.checked = true; else e.value = v; }
    units().forEach(({q, key}) => { if (q.res || q.self != null) showResult(key, false); });
    if (P.submitted) { S.submitted = true; S.endedAt = P.endedAt; clearInterval(S.timer); renderResults(); }
    updateAnswered(); renderPinUI();
    if (!location.hash) location.hash = '#paper';
    return true;
  } catch { store.set(PIN_KEY, null); S.pinned = false; return false; }
}
function togglePin() {
  S.pinned = !S.pinned;
  if (S.pinned) savePinned(); else store.set(PIN_KEY, null);
  renderPinUI();
  setStatus(S.pinned ? t('pinnedNote') : '');
}
// While a paper is pinned, nothing replaces it; say so where the viewer is.
function blockIfPinned() {
  if (!S.pinned) return false;
  if (location.hash === '#exam' || !location.hash) setupErr(t('pinnedBlock')); else setStatus(t('pinnedBlock'), true);
  return true;
}
function renderPinUI() {
  const b = $('#pinBtn'); if (b) { b.textContent = t(S.pinned ? 'unpin' : 'pin'); b.classList.toggle('on', S.pinned); b.setAttribute('aria-pressed', S.pinned); }
  const n = $('#pinNote'); if (n) { n.hidden = !S.pinned; n.innerHTML = S.pinned ? `${esc(t('pinnedShort'))} <button class="ghost" data-act="unpin">${esc(t('unpinShort'))}</button>` : ''; }
  const g = $('#genBtn'); if (g) g.disabled = S.pinned;
}

// ---------- download: a blank paper and a solutions paper as two HTML files ----------
S.downloads = null;
if (window.claude?.use) window.claude.use('downloads').then(d => { S.downloads = d; }).catch(() => {});
const localDate = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };

function exportQ(q, label, sol) {
  const head = `<div class="qh"><b>${esc(label)}</b> <span class="k">${esc(kindShort(q.k))} · ${ptsOf(q)} pts</span></div>`;
  let body = '';
  if (q.k === 'mc' || q.k === 'multi' || q.k === 'tf') {
    const c = q.k === 'tf' ? [t('T'), t('F')] : q.c;
    const right = q.k === 'tf' ? [q.a ? 0 : 1] : q.k === 'mc' ? [q.a] : q.a;
    body = `<ol class="ch">${c.map((x, j) => {
      const on = sol && right.includes(j);
      const mark = q.k === 'multi' ? (on ? '■' : '□') : (on ? '●' : '○');
      return `<li class="${on ? 'ok' : ''}"><span class="b">${mark}</span> ${LETTERS[j]}. ${rich(x)}</li>`;
    }).join('')}</ol>`;
  } else if (q.k === 'code') {
    body = `<div class="bl">${q.blanks.map(b => {
      const lab = b.l === 'output' ? 'output' : `[${esc(b.l)}]`;
      if (!sol) return `<div>${lab} <span class="line"></span></div>`;
      const also = b.acc.slice(1);
      return `<div>${lab} <code class="ok">${esc(b.acc[0])}</code>${also.length ? ` <span class="also">${esc(t('dlAlso'))}${also.map(a => `<code>${esc(a)}</code>`).join(', ')}</span>` : ''}</div>`;
    }).join('')}</div>`;
  } else {
    body = sol ? `<div class="sol"><b>${esc(t('model'))}</b><br>${rich(q.a)}${q.p && q.p.length ? `<br><b>${esc(t('keyPts'))}</b><ul>${q.p.map(p => `<li>${rich(p)}</li>`).join('')}</ul>` : ''}</div>` : '<div class="box"></div>';
  }
  const expl = sol && q.e ? `<div class="ex"><b>${esc(t('dlExpl'))}</b> ${rich(q.e)}</div>` : '';
  return `<div class="q">${head}<div class="stem">${rich(q.q)}</div>${q.code ? `<pre>${esc(q.code)}</pre>` : ''}${body}${expl}</div>`;
}
function exportHTML(sol) {
  const total = S.exam.reduce((s, q) => s + ptsOf(q), 0);
  const title = examTitle();
  const items = S.exam.map((q, i) => {
    if (q.k !== 'case') return exportQ(q, `${i + 1}.`, sol);
    const tbls = (q.tables || (q.table ? [q.table] : [])).map(tb => `${tb.name ? `<div class="tn"><code>${esc(tb.name)}.show(${tb.rows.length})</code></div>` : ''}<table><tr>${tb.cols.map(c => `<th>${esc(c)}</th>`).join('')}</tr>${tb.rows.map(r => `<tr>${r.map(v => `<td>${esc(v)}</td>`).join('')}</tr>`).join('')}</table>${tb.more ? `<div class="more">${esc(t('rowsOmitted', {n: Number(tb.more).toLocaleString('en-US')}))}</div>` : ''}`).join('');
    return `<section class="case"><h2>${i + 1}. ${esc(q.title)} <span class="k">${ptsOf(q)} pts</span></h2><div class="bg">${rich(q.bg)}</div>${tbls}${q.cols ? `<ul class="cols">${q.cols.map(c => `<li>${rich(c)}</li>`).join('')}</ul>` : ''}${q.code ? `<pre>${esc(q.code)}</pre>` : ''}${q.parts.map((p, j) => exportQ(p, `(${p.l || 'abcdefghij'[j]})`, sol)).join('')}</section>`;
  }).join('');
  const lang = {zh: 'zh-CN', en: 'en', es: 'es'}[LANG];
  return `<!doctype html>
<html lang="${lang}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)} · ${esc(t(sol ? 'dlSol' : 'dlBlank'))}</title>
<style>
body{margin:0;background:#fff;color:#16181d;font:15px/1.55 -apple-system,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif}
main{max-width:780px;margin:0 auto;padding:32px 20px 60px}
h1{font-size:24px;margin:0 0 4px}h2{font-size:18px;margin:28px 0 8px}
.sub{color:#555;font-size:13px}.ver{display:inline-block;border:1.5px solid #16181d;border-radius:4px;padding:1px 8px;font-weight:600;margin-right:8px}
.who{display:flex;gap:24px;margin:18px 0;font-size:14px}.who span{flex:1;border-bottom:1px solid #16181d;padding-bottom:2px}
.legend{font-size:12.5px;color:#555;border:1px solid #ddd;border-radius:6px;padding:8px 10px}
.q{border-top:1px solid #ddd;padding:14px 0;break-inside:avoid}
.qh{display:flex;gap:10px;align-items:baseline}.k{color:#666;font-size:12.5px;font-weight:400}
.stem{margin:6px 0}pre{background:#f4f4f2;border:1px solid #ddd;border-radius:6px;padding:10px 12px;font:13px/1.5 ui-monospace,Menlo,monospace;white-space:pre-wrap}
code{font:13px ui-monospace,Menlo,monospace;background:#f4f4f2;padding:1px 4px;border-radius:3px}
.ch{list-style:none;padding:0;margin:6px 0;display:grid;gap:4px}.ch li.ok{font-weight:600}.b{display:inline-block;width:1.4em}
.bl{display:grid;gap:10px;margin:8px 0}.line{display:inline-block;width:75%;border-bottom:1px solid #16181d;height:1.2em}
.box{border:1px solid #999;border-radius:6px;height:130px;margin:8px 0}
code.ok,.ch li.ok .b{color:#0b6b3a}.also{color:#555;font-size:12.5px}
.sol,.ex{background:#f2f7f3;border:1px solid #cfe3d6;border-radius:6px;padding:8px 10px;margin-top:8px;font-size:14px}.ex{background:#f7f7f4;border-color:#e2e2dc}
.case{break-before:auto}.bg{background:#f7f7f4;border:1px solid #e2e2dc;border-radius:6px;padding:10px 12px}
table{border-collapse:collapse;font:12.5px ui-monospace,Menlo,monospace;margin:8px 0}th,td{border-bottom:1px solid #ddd;padding:3px 12px 3px 0;text-align:left}th{color:#555}
.tn,.more{font-size:12px;color:#555}.cols{font-size:13px;color:#444}
.foot{margin-top:32px;font-size:11.5px;color:#777}
@media print{main{padding:0}.q{break-inside:avoid}}
</style></head><body><main>
<h1>${esc(title)}</h1>
<div class="sub"><span class="ver">${esc(t(sol ? 'dlSol' : 'dlBlank'))}</span>${esc(t('metaN', {n: S.exam.length, p: total}))} · ${localDate()}</div>
${sol ? '' : `<div class="who"><span>${esc(t('dlName'))}:</span><span>${esc(t('dlSid'))}:</span></div>`}
<p class="legend">○ ${esc(t('lgCircle'))} · □ ${esc(t('lgSquare'))}</p>
${items}
<p class="foot">${esc(t('foot'))}</p>
</main></body></html>`;
}
async function saveFile(name, text) {
  if (S.downloads) return S.downloads.save({filename: name, data: text});
  if (IN_CLAUDE) throw {code: 'unavailable'};
  const url = URL.createObjectURL(new Blob([text], {type: 'text/html;charset=utf-8'}));
  const a = document.createElement('a'); a.href = url; a.download = name; document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}
async function downloadPaper() {
  if (!S.exam.length) return;
  const base = `C8-exam-${localDate()}`;
  try {
    await saveFile(`${base}-blank.html`, exportHTML(false));
    if (!S.downloads) await new Promise(r => setTimeout(r, 500));
    await saveFile(`${base}-solutions.html`, exportHTML(true));
    setStatus(t('dlDone'));
  } catch (e) {
    setStatus(t(e?.code === 'declined' ? 'dlDeclined' : 'dlUnavailable'), e?.code !== 'declined');
  }
}

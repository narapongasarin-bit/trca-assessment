// app.js — ตรรกะหลักของระบบประเมินสมรรถนะการวิจัยของครู (TRCA)
import { ITEMS, SECTIONS, DEMOGRAPHICS, INSTRUMENT_VERSION } from './items.js?v=3.1.0';
import { CODES, unanswered, toSubmissionRow, reviewRecord } from './scoring.js?v=3.1.0';

const CFG = window.TRCA_CONFIG || {};
const ENDPOINT = CFG.endpoint || '';          // URL ของ Google Apps Script Web App
const VERSION = '3.2.0';
// แสดงเฉลยและเหตุผลหลังส่งแบบประเมินแล้ว (ค่าเริ่มต้น เปิด) ปิดได้โดยตั้ง revealAnswers: false ในไฟล์ config.js
const REVEAL = CFG.revealAnswers !== false;
// ตรวจลิงก์ปลายทางตั้งแต่หน้าแรก ให้ทราบก่อนเริ่มทำแบบวัดว่าระบบพร้อมรับข้อมูลหรือไม่
const EP_OK = /^https:\/\/script\.google\.com\/macros\/s\/[\w-]+\/exec$/.test(ENDPOINT);
const EP_DEMO = CFG.demo === true;      // หน้าตัวอย่างสำหรับทดลอง ไม่ส่งข้อมูลจริง
// คีย์ใหม่ต่างจากรุ่นก่อนหน้า เพื่อไม่นำคำตอบที่ค้างอยู่ในเครื่องจากเครื่องมือฉบับเก่ามารวมกับฉบับนี้
const LSKEY = 'trca.session.v3';
const CONSENT_VERSION = '1.0-2026-11-18';

const $ = s => document.querySelector(s);
const el = (t, c, x) => { const e = document.createElement(t); if (c) e.className = c; if (x != null) e.textContent = x; return e; };

// ---------------- สถานะ ----------------
function emptySession() {
  return {
    id: null, session: null, consent: false, demo: {}, answers: {},
    startedAt: null, appVersion: VERSION, instrument: INSTRUMENT_VERSION, submitted: false
  };
}
let S = load() || emptySession();

// รหัสผู้ตอบต้องยาว 6 อักขระพอดี เพื่อให้ตรงกับคอลัมน์ 1–6 ของแฟ้ม .dat ที่ ConQuest อ่าน
// ผู้วิจัยกำหนดรหัสเองได้โดยเติม ?id=XXXXXX ต่อท้าย URL เช่น เมื่อแจกลิงก์รายบุคคล
function newId() {
  const q = new URLSearchParams(location.search).get('id');
  if (q && /^[A-Za-z0-9]{1,6}$/.test(q)) return q.toUpperCase().padEnd(6, '0');
  let r = '';
  const AB = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';        // ตัด I O 0 1 ออกเพื่อกันอ่านสับสน
  const buf = new Uint8Array(5);
  (self.crypto || {}).getRandomValues ? crypto.getRandomValues(buf) : buf.forEach((_, i) => buf[i] = Math.random() * 256);
  for (const b of buf) r += AB[b % AB.length];
  return 'T' + r;
}
function newSession() {
  return Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
}
function save() { try { localStorage.setItem(LSKEY, JSON.stringify(S)); } catch (e) {} }
function load() {
  try {
    const st = JSON.parse(localStorage.getItem(LSKEY) || 'null');
    // ไม่นำเซสชันของเครื่องมือรุ่นอื่นมาใช้ต่อ เพราะข้อความและลำดับตัวเลือกต่างกัน
    if (!st || st.instrument !== INSTRUMENT_VERSION) return null;
    // ทุกข้อต้องตอบ 1–4 ค่าอื่น (เช่น ค่า D จากหน้าเว็บรุ่นที่เคยมีปุ่มไม่ประสงค์ตอบ) ถือว่ายังไม่ได้ตอบ
    const a = st.answers || {};
    Object.keys(a).forEach(k => { if (![1, 2, 3, 4].includes(a[k])) delete a[k]; });
    st.answers = a;
    return st;
  } catch (e) { return null; }
}

// ---------------- ลำดับหน้าจอ ----------------
// consent → demo → intro:K → K01..K28 → intro:S → S01..S20 → intro:A → A01..A20 → review → done
// ทุกคนผ่านครบทุกตอน มิติ S ไม่มีหน้าคัดกรองและไม่มีการข้าม
function buildFlow() {
  const f = [{ t: 'consent' }, { t: 'demo' }, { t: 'intro', dim: 'K' }];
  CODES.K.forEach(c => f.push({ t: 'item', code: c }));
  f.push({ t: 'intro', dim: 'S' });
  CODES.S.forEach(c => f.push({ t: 'item', code: c }));
  f.push({ t: 'intro', dim: 'A' });
  CODES.A.forEach(c => f.push({ t: 'item', code: c }));
  f.push({ t: 'review' }, { t: 'done' });
  return f;
}
let flow = buildFlow();
let pos = 0;
let showAnswers = false;   // หน้าเฉลย ไม่อยู่ในลำดับหน้าหลัก
let ansTab = 'K';

// ---------------- การวาดหน้าจอ ----------------
const DIMVAR = { K: 'var(--k)', S: 'var(--s)', A: 'var(--a)' };

function render() {
  flow = buildFlow();
  if (pos >= flow.length) pos = flow.length - 1;
  const step = flow[pos];
  document.body.classList.toggle('study-mode', step.t === 'consent');
  const main = $('#main'); main.innerHTML = '';
  $('#actions').innerHTML = '';
  if (showAnswers && S.submitted && REVEAL) { vAnswers(main); window.scrollTo(0, 0); return; }
  showAnswers = false;

  const dim = step.dim || (step.code ? step.code[0] : null);
  document.documentElement.style.setProperty('--accent', dim ? DIMVAR[dim] : 'var(--k)');

  const answeredItems = flow.filter(f => f.t === 'item' && S.answers[f.code] != null).length;
  const totalItems = flow.filter(f => f.t === 'item').length;
  $('#ptitle').textContent = step.t === 'item'
    ? SECTIONS.find(s => s.dim === dim).title
    : 'แบบประเมินสมรรถนะการวิจัยของครู';
  $('#pcount').textContent = totalItems ? `${answeredItems} / ${totalItems} ข้อ` : '';
  $('#pbar').style.width = (totalItems ? (answeredItems / totalItems) * 100 : 0) + '%';

  ({ consent: vConsent, demo: vDemo, intro: vIntro, item: vItem, review: vReview, done: vDone })[step.t](step, main);
  window.scrollTo(0, 0);
}

function nav(backLabel, nextLabel, nextFn, nextOk = true) {
  const box = el('div', 'in');
  if (backLabel) {
    const b = el('button', 'btn ghost', backLabel);
    b.onclick = () => { pos = Math.max(0, pos - 1); render(); };
    box.appendChild(b);
  }
  if (nextLabel) {
    const n = el('button', 'btn wide', nextLabel);
    n.disabled = !nextOk; n.onclick = nextFn;
    box.appendChild(n);
  }
  $('#actions').appendChild(box);
}

// ---------------- หน้าคำชี้แจงและความยินยอม ----------------
function vConsent(_s, main) {
  main.appendChild($('#consent-page').content.cloneNode(true));
  $('#config-warning').hidden = EP_OK || EP_DEMO;
  $('#reveal-note').hidden = !REVEAL;
  const form = $('#consent-form');
  const choices = form.elements.participation;
  const button = form.querySelector('button[type="submit"]');

  form.onchange = () => {
    const leaving = choices.value === 'no';
    button.disabled = !choices.value;
    button.textContent = leaving ? 'ออกจากแบบวัด' : 'เริ่มทำแบบประเมิน';
    $('#draft-notice').hidden = !(leaving && S.consent);
  };
  form.onsubmit = event => {
    event.preventDefault();
    if (choices.value === 'no') {
      const saved = load();
      if (saved && !saved.submitted && saved.session === S.session) {
        try { localStorage.removeItem(LSKEY); } catch (e) {}
      }
      S = emptySession();
      main.replaceChildren($('#declined-page').content.cloneNode(true));
      main.querySelector('button').onclick = () => { render(); main.focus(); };
      main.querySelector('h1').focus();
      window.scrollTo(0, 0);
      return;
    }
    if (choices.value !== 'yes') return;
    // Keep an existing draft's ID, start time and responses when it is resumed.
    S.id = S.id || newId();
    S.session = S.session || newSession();
    if (!S.consent || !S.startedAt) S.startedAt = Date.now();
    S.consent = true;
    S.consentVersion = CONSENT_VERSION;
    save();
    pos = resumePos();
    render();
    main.focus();
  };
}

// ---------------- ข้อมูลทั่วไป ----------------
function vDemo(_s, main) {
  const c = el('div', 'card');
  c.appendChild(el('h2', null, 'ข้อมูลทั่วไปของผู้ตอบ'));
  const reference = el('p', 'muted', 'รหัสอ้างอิงของท่าน ');
  reference.appendChild(el('code', null, S.id));
  c.appendChild(reference);
  c.appendChild(el('p', 'muted', 'ใช้สำหรับวิเคราะห์ภาพรวมและตรวจสอบความเป็นธรรมของข้อคำถามเท่านั้น'));
  DEMOGRAPHICS.forEach(d => {
    const sel = el('select'); sel.id = 'd_' + d.id;
    const label = el('label', 'f', d.label);
    label.htmlFor = sel.id;
    c.appendChild(label);
    sel.appendChild(new Option('— โปรดเลือก —', ''));
    d.opts.forEach((o, i) => sel.appendChild(new Option(o, String(i + 1))));
    sel.value = S.demo[d.id] || '';
    sel.onchange = () => { S.demo[d.id] = sel.value; save(); render(); };
    c.appendChild(sel);
  });
  main.appendChild(c);
  const ok = DEMOGRAPHICS.every(d => S.demo[d.id]);
  nav('ย้อนกลับ', 'ถัดไป', () => { pos++; render(); }, ok);
}

// ---------------- หน้าเปิดแต่ละตอน ----------------
function vIntro(step, main) {
  const sec = SECTIONS.find(s => s.dim === step.dim);
  const c = el('div', 'card');
  c.appendChild(el('span', 'tag', `${sec.n} ข้อ`));
  c.appendChild(el('h2', null, sec.title));
  const n = el('div', 'note');
  n.appendChild(el('b', null, 'คำชี้แจง'));
  const ul = el('ul');
  sec.points.forEach(t => ul.appendChild(el('li', null, t)));
  n.appendChild(ul);
  c.appendChild(n);
  main.appendChild(c);
  nav('ย้อนกลับ', 'เริ่มตอนนี้', () => { pos++; render(); });
}

// ---------------- หน้าข้อคำถาม ----------------
function vItem(step, main) {
  const it = ITEMS.find(i => i.code === step.code);
  const idx = CODES[it.dim].indexOf(it.code) + 1;
  const c = el('div', 'card');
  c.appendChild(el('span', 'tag', `ข้อ ${idx} จาก ${CODES[it.dim].length}`));
  c.appendChild(el('div', 'stem', it.stem));

  const box = el('div', 'opts'); box.setAttribute('role', 'radiogroup');
  it.options.forEach((txt, i) => {
    const n = i + 1;
    const b = el('button', 'opt');
    b.type = 'button'; b.setAttribute('role', 'radio');
    b.setAttribute('aria-checked', String(S.answers[it.code] === n));
    b.appendChild(el('span', 'n', String(n)));
    b.appendChild(el('span', 'x', txt));
    b.onclick = () => {
      S.answers[it.code] = n; save();
      box.querySelectorAll('.opt').forEach((o, j) => o.setAttribute('aria-checked', String(j === i)));
      setTimeout(() => { if (pos < flow.length - 1) { pos++; render(); } }, 260);
    };
    box.appendChild(b);
  });
  c.appendChild(box);

  main.appendChild(c);

  // ทุกข้อต้องตอบ ไม่มีตัวเลือกไม่ประสงค์ตอบ
  // มิติ S ไม่มีปุ่มข้าม ปุ่มถัดไปใช้ได้เมื่อตอบข้อนี้แล้ว
  // มิติ K และ A ข้ามไปก่อนแล้วกลับมาตอบทีหลังได้ แต่ต้องตอบครบทุกข้อก่อนส่ง
  if (it.dim === 'S') nav('ย้อนกลับ', 'ถัดไป', () => { pos++; render(); }, S.answers[it.code] != null);
  else nav('ย้อนกลับ', 'ข้ามไปก่อน', () => { pos++; render(); });
}

// ---------------- หน้าทบทวนก่อนส่ง ----------------
function vReview(_s, main) {
  const c = el('div', 'card');
  c.appendChild(el('h2', null, 'ทบทวนก่อนส่ง'));
  let allDone = true;
  ['K', 'S', 'A'].forEach(dim => {
    const miss = unanswered(S, dim);
    if (miss.length) allDone = false;
    const h = el('h3', null, `${SECTIONS.find(s => s.dim === dim).title} — ${miss.length ? 'ยังไม่ตอบ ' + miss.length + ' ข้อ' : 'ตอบครบแล้ว'}`);
    c.appendChild(h);
    const g = el('div', 'grid');
    CODES[dim].forEach((code, i) => {
      const done = S.answers[code] != null;
      const cell = el('div', 'gcell ' + (done ? 'done' : 'miss'), String(i + 1));
      cell.onclick = () => { pos = flow.findIndex(f => f.code === code); render(); };
      g.appendChild(cell);
    });
    c.appendChild(g);
  });
  if (!allDone) c.appendChild(Object.assign(el('div', 'note'), { textContent: 'ยังมีข้อที่ว่างอยู่ ต้องตอบครบทุกข้อจึงจะส่งได้ แตะที่หมายเลขเพื่อกลับไปตอบข้อนั้น' }));
  main.appendChild(c);
  nav('ย้อนกลับ', 'ส่งแบบประเมิน', doSubmit, allDone);
}

// ---------------- การส่งข้อมูล ----------------
async function doSubmit() {
  const btn = $('#actions button.wide');
  if (btn) { btn.disabled = true; btn.textContent = 'กำลังส่ง…'; }
  const payload = toSubmissionRow(S);
  let ok = false, err = '';
  if (ENDPOINT) {
    try {
      const r = await fetch(ENDPOINT, {
        method: 'POST', redirect: 'follow',
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },   // เลี่ยง preflight ของ CORS
        body: JSON.stringify(payload)
      });
      const j = await r.json();
      ok = !!j.ok; err = j.error || '';
    } catch (e) { err = String(e); }
  } else { err = 'ยังไม่ได้ตั้งค่าปลายทางการส่งข้อมูล'; }
  S.submitted = ok; S.submitError = ok ? '' : err; S.submittedAt = new Date().toISOString();
  save(); pos = flow.length - 1; render();
}

function vDone(_s, main) {
  const c = el('div', 'card');
  if (S.submitted) {
    const banner = el('div', 'banner');
    banner.innerHTML = `
      <div class="bicon">✅</div>
      <h1 style="font-size:20px">ส่งแบบประเมินเรียบร้อยแล้ว</h1>
      <p class="sub">ขอขอบพระคุณที่ท่านสละเวลาตอบแบบประเมิน</p>`;
    main.appendChild(banner);

    const idbox = el('div', 'okbox');
    idbox.innerHTML = `รหัสอ้างอิงของท่านคือ<br><code style="font-size:20px">${S.id}</code>
      <p class="muted" style="margin:8px 0 0">โปรดจดหรือถ่ายภาพหน้านี้ไว้ ใช้ตรวจสอบผลได้ภายหลัง</p>`;
    c.appendChild(idbox);

    c.appendChild(el('h3', null, 'สรุปสิ่งที่ท่านทำวันนี้'));
    const g = el('div', 'grid'); g.style.gridTemplateColumns = 'repeat(3,1fr)';
    ['K', 'S', 'A'].forEach(dim => {
      const sec = SECTIONS.find(x => x.dim === dim);
      const done = CODES[dim].filter(x => S.answers[x] != null).length;
      const cell = el('div');
      cell.style.cssText = 'text-align:center;padding:14px 6px;border:1.5px solid var(--line);border-radius:10px';
      cell.innerHTML = `<div style="font-size:13px;color:var(--ink3);margin-bottom:4px">${sec.title.replace(/^ตอนที่ \d+\s+/, '')}</div>
        <div style="font-size:22px;font-weight:700;color:var(--accent)">${done}/${sec.n}</div>`;
      g.appendChild(cell);
    });
    c.appendChild(g);

    if (REVEAL) {
      c.appendChild(el('h3', null, 'เฉลยและเหตุผล'));
      c.appendChild(el('p', null, 'ดูว่าแต่ละข้อมีคำตอบหรือแนวทางที่เหมาะสมอย่างไร พร้อมเหตุผล เพื่อใช้ทบทวนและพัฒนาตนเอง'));
      const rb = el('button', 'btn', 'ดูเฉลยและเหตุผล');
      rb.style.width = '100%';
      rb.onclick = () => { showAnswers = true; ansTab = 'K'; render(); };
      c.appendChild(rb);
    } else {
      const wait = el('div', 'note'); wait.style.marginTop = '16px';
      wait.innerHTML = '<b>เฉลยและเหตุผล</b><br>ผู้วิจัยจะแจ้งให้ทราบเมื่อเก็บข้อมูลครบแล้ว';
      c.appendChild(wait);
    }
    const note = el('div', 'note'); note.style.marginTop = '16px';
    note.innerHTML = `<b>เฉลยรายข้อไม่ใช่ระดับสมรรถนะ</b><br>
      ระดับที่แปลผลได้ต้องนำคำตอบไปวิเคราะห์ร่วมกับผู้ตอบท่านอื่นทั้งหมดก่อน
      เมื่อเก็บข้อมูลครบและวิเคราะห์เสร็จ ท่านสามารถกลับมาตรวจสอบผลของตนเองได้ด้วยรหัสอ้างอิงข้างต้น`;
    c.appendChild(note);
  } else {
    c.appendChild(el('h2', null, 'ยังส่งข้อมูลไม่สำเร็จ'));
    const n = el('div', 'note');
    n.innerHTML = `คำตอบของท่านถูกบันทึกไว้ในเครื่องเรียบร้อยแล้ว ยังไม่สูญหาย<br>
      <span class="muted">สาเหตุ: ${S.submitError || 'ไม่ทราบ'}</span>`;
    c.appendChild(n);
    c.appendChild(el('p', null, 'โปรดเลือกอย่างใดอย่างหนึ่ง คือลองส่งใหม่เมื่อสัญญาณดีขึ้น หรือบันทึกเป็นไฟล์แล้วส่งให้ผู้วิจัยทางอื่น'));
  }
  main.appendChild(c);

  const box = el('div', 'in');
  if (!S.submitted) {
    const retry = el('button', 'btn', 'ลองส่งใหม่');
    retry.onclick = () => { pos = flow.findIndex(f => f.t === 'review'); render(); };
    box.appendChild(retry);
  } else {
    const chk = el('button', 'btn', 'ตรวจสอบผลภายหลัง');
    chk.onclick = () => { location.href = `results.html?id=${encodeURIComponent(S.id)}`; };
    box.appendChild(chk);
  }
  const dl = el('button', 'btn ghost', 'บันทึกเป็นไฟล์');
  dl.onclick = downloadBackup;
  box.appendChild(dl);
  $('#actions').appendChild(box);
}

// ---------------- หน้าเฉลยและเหตุผล (แสดงหลังส่งแบบประเมินแล้วเท่านั้น) ----------------
function tag(text, cls) { return el('span', 'tg ' + cls, text); }

function vAnswers(main) {
  $('#ptitle').textContent = 'เฉลยและเหตุผล';
  $('#pcount').textContent = '';
  $('#pbar').style.width = '100%';
  document.documentElement.style.setProperty('--accent', DIMVAR[ansTab]);

  const rv = reviewRecord(S);
  const by = Object.fromEntries(rv.map(r => [r.code, r]));
  const c = el('div', 'card');
  c.appendChild(el('h2', null, 'เฉลยและเหตุผล'));
  const intro = el('div', 'note');
  intro.innerHTML = '<b>วิธีอ่านเฉลย</b><br>ตอนที่ 1 มีคำตอบที่ถูกเพียงข้อเดียว ส่วนตอนที่ 2 และ 3 ไม่มีถูกหรือผิดตายตัว '
    + 'คะแนน 0–3 บอกว่าตัวเลือกนั้นสอดคล้องกับเกณฑ์ของข้อมากเพียงใด เฉลยนี้ใช้เพื่อการเรียนรู้ ไม่ใช่การประเมินผลการปฏิบัติงานหรือระดับสมรรถนะของท่าน';
  c.appendChild(intro);

  // แท็บเลือกตอน
  const tabs = el('div', 'tabs'); tabs.setAttribute('role', 'group');
  ['K', 'S', 'A'].forEach((dim, i) => {
    const b = el('button', 'tab', `ตอนที่ ${i + 1}`);
    b.type = 'button'; b.setAttribute('aria-pressed', String(ansTab === dim));
    b.onclick = () => { ansTab = dim; render(); };
    tabs.appendChild(b);
  });
  c.appendChild(tabs);
  const sec = SECTIONS.find(x => x.dim === ansTab);
  c.appendChild(el('h3', null, sec.title));

  const list = ITEMS.filter(i => i.dim === ansTab);
  const mine = list.map(i => by[i.code]);
  const blank = mine.filter(r => r.raw == null).length;   // เป็น 0 เสมอ ยกเว้นข้อมูลเก่าที่ไม่มีคำตอบข้อนั้น

  // สรุปของตอน
  const sum = el('div', 'okbox');
  if (ansTab === 'K') {
    const right = mine.filter(r => r.correct).length;
    const answered = mine.length - blank;
    sum.innerHTML = blank === 0
      ? `ตอบถูก <b>${right}</b> จาก ${mine.length} ข้อ`
      : `ตอบถูก <b>${right}</b> ข้อ จากข้อที่ตอบ ${answered} ข้อ`;
  } else {
    const cnt = [3, 2, 1, 0].map(v => mine.filter(r => r.score === v).length);
    sum.innerHTML = '<div>จำนวนข้อตามคะแนนของตัวเลือกที่ท่านเลือก</div><div class="dist">'
      + [3, 2, 1, 0].map((v, k) => `<div><b>${cnt[k]} ข้อ</b><span>ได้ ${v} คะแนน</span></div>`).join('')
      + '</div>'
      + '<div class="muted">เป็นการสรุปรายข้อ ไม่ใช่ระดับสมรรถนะของท่าน</div>';
  }
  c.appendChild(sum);

  // รายข้อ
  list.forEach((it, i) => {
    const r = by[it.code];
    const d = el('details', 'rv ' + (it.dim === 'K' ? (r.raw == null ? 'skip' : (r.correct ? 'ok' : 'bad')) : (r.raw == null ? 'skip' : 'sc')));
    const sm = el('summary');
    sm.appendChild(el('span', 'rvn', `ข้อ ${i + 1}`));
    let st;
    if (r.raw == null) st = 'ไม่มีคำตอบ';
    else if (it.dim === 'K') st = r.correct ? '✓ ตอบถูก' : '✗ ไม่ตรงเฉลย';
    else st = `เลือกตัวเลือก ${r.raw} · ได้ ${r.score}/3 คะแนน`;
    sm.appendChild(el('span', 'rvs', st));
    d.appendChild(sm);
    const body = el('div', 'rvb');
    body.appendChild(el('p', 'rvstem', it.stem));
    const ol = el('ol', 'rvopts');
    it.options.forEach((txt, k) => {
      const n = k + 1;
      const li = el('li');
      if (it.dim === 'K' ? it.key === n : it.scores[k] === 3) li.className = 'best';
      if (r.raw === n) li.className += ' mine';
      li.appendChild(el('span', 'n', String(n)));
      const x = el('span', 'x'); x.appendChild(el('span', null, txt));
      const tg = el('span', 'tgs');
      if (r.raw === n) tg.appendChild(tag('ท่านเลือก', 'me'));
      if (it.dim === 'K' && it.key === n) tg.appendChild(tag('เฉลย', 'key'));
      if (it.dim !== 'K') tg.appendChild(tag(`${it.scores[k]} คะแนน`, it.scores[k] === 3 ? 'key' : 'sc'));
      if (tg.childNodes.length) x.appendChild(tg);
      if (it.dim !== 'K') x.appendChild(el('span', 'why', it.why[k]));
      li.appendChild(x);
      ol.appendChild(li);
    });
    body.appendChild(ol);
    if (it.dim === 'K') {
      const w = el('p', 'rvwhy'); w.appendChild(el('b', null, 'เหตุผล  ')); w.appendChild(document.createTextNode(it.reason));
      body.appendChild(w);
    }
    d.appendChild(body);
    c.appendChild(d);
  });
  main.appendChild(c);

  const box = el('div', 'in');
  const back = el('button', 'btn ghost', 'กลับหน้าสรุป');
  back.onclick = () => { showAnswers = false; render(); };
  box.appendChild(back);
  $('#actions').appendChild(box);
}

function downloadBackup() {
  const blob = new Blob([JSON.stringify(toSubmissionRow(S), null, 1)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `TRCA_${S.id}.json`;
  a.click(); URL.revokeObjectURL(a.href);
}

// ---------------- เริ่มทำงาน ----------------
// กลับมาต่อจากจุดที่ค้างไว้: ส่งแล้วไปหน้าจบ ยังไม่ยินยอมเริ่มที่หน้าแรก ข้อมูลทั่วไปไม่ครบกลับไปกรอกให้ครบ
// นอกนั้นไปที่ข้อแรกที่ยังไม่ตอบ (ถ้าข้อนั้นเป็นข้อแรกของตอน ให้เริ่มที่หน้าคำชี้แจงของตอนนั้น)
function resumePos() {
  const fl = buildFlow();
  if (S.submitted) return fl.length - 1;
  if (!S.consent || S.consentVersion !== CONSENT_VERSION) return 0;
  if (!DEMOGRAPHICS.every(d => S.demo[d.id])) return fl.findIndex(f => f.t === 'demo');
  const firstUn = fl.findIndex(f => f.t === 'item' && S.answers[f.code] == null);
  if (firstUn === -1) return fl.findIndex(f => f.t === 'review');
  return fl[firstUn - 1] && fl[firstUn - 1].t === 'intro' ? firstUn - 1 : firstUn;
}
flow = buildFlow();
pos = resumePos();
render();
// Each confirmed choice and answer is saved at the time it is made.

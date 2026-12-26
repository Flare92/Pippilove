import { createClient } from './vendor/supabase.js';
import { SUPABASE_URL, SUPABASE_ANON_KEY } from './config.js';
import { startSparks, burst } from './motion.js';

// ── utilità ────────────────────────────────────────────────────
const $app = document.getElementById('app');
const $tabbar = document.getElementById('tabbar');
const $toast = document.getElementById('toast');

const esc = s => String(s ?? '').replace(/[&<>"']/g, c =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const flames = n => '🔥'.repeat(Math.max(1, n || 1));
const stars = n => `<span style="color:var(--gold)">${'★'.repeat(n)}${'☆'.repeat(5 - n)}</span>`;
const LEVELS = ['Dolce', 'Audace', 'Molto audace'];
const CATS = {
  romance: ['🌹', 'Romanticismo'], touch: ['🤲', 'Tocco e sensi'], tease: ['😏', 'Seduzione e gioco'],
  words: ['💬', 'Parole e fantasie'], places: ['🗝️', 'Tempi e luoghi'], explore: ['🔥', 'Esplorazione'],
};
const MIN_INSIGHTS = 4; // come nella funzione Selene
const MAX_REROLLS = 5;  // come nella funzione Selene
const store = {
  get: k => { try { return JSON.parse(localStorage.getItem(k)); } catch { return null; } },
  set: (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} },
  del: k => { try { localStorage.removeItem(k); } catch {} },
};
// ricordi del telefono legati alla persona (non al telefono): due account sullo stesso telefono non si mischiano
const mem = {
  get: k => {
    const mine = store.get(`${k}_${uid()}`);
    if (mine !== null) return mine;
    const old = store.get(k); // versione precedente dell'app: passa a chi usa il telefono adesso
    if (old !== null && uid()) { store.set(`${k}_${uid()}`, old); store.del(k); }
    return old;
  },
  set: (k, v) => store.set(`${k}_${uid()}`, v),
};
const haptic = p => { try { navigator.vibrate?.(p); } catch {} };

function toast(msg, isErr = false) {
  if (toast.locked) return;
  $toast.textContent = msg;
  $toast.className = 'toast' + (isErr ? ' err' : '');
  $toast.hidden = false;
  clearTimeout(toast.t);
  toast.t = setTimeout(() => ($toast.hidden = true), 3800);
}

function errMsg(e) {
  const m = e?.message || String(e);
  if (/Invalid login credentials/i.test(m)) return 'Nome o password non corretti';
  if (/already registered|already been registered/i.test(m)) return 'Questo nome è già registrato: accedi';
  if (/Password should be/i.test(m)) return 'La password deve avere almeno 6 caratteri';
  if (/different from the old/i.test(m)) return 'La nuova password è uguale a quella di prima';
  if (/Failed to fetch|NetworkError|Load failed/i.test(m)) return navigator.onLine === false ? 'Sei senza connessione' : 'Il server non risponde: se internet funziona, il progetto Supabase potrebbe essere in pausa';
  return m;
}

// accesso solo con nome + password: l'email è interna e non riceve mai nulla
function nameToEmail(name) {
  const slug = String(name || '').trim().toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, '.').replace(/^\.+|\.+$/g, '');
  if (!slug) throw new Error('Scrivi il tuo nome');
  return `${slug}@pippilove.app`;
}

async function run(fn, btn) {
  if (btn) btn.disabled = true;
  try { return await fn(); }
  catch (e) { console.error(e); toast(errMsg(e), true); }
  finally { if (btn && btn.isConnected) btn.disabled = false; }
}

// il giorno e la settimana sono sempre quelli italiani, come sul server: anche in viaggio
const romeDay = d => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Rome', year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
const today = () => romeDay(new Date());
const addDays = (iso, n) => { const d = new Date(iso + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const weekday = iso => (new Date(iso + 'T12:00:00Z').getUTCDay() + 6) % 7; // 0 = lunedì
const thisWeek = () => addDays(today(), -weekday(today()));
const daysLeft = () => 7 - weekday(today());
const fmtDay = s => new Date(s + 'T12:00:00').toLocaleDateString('it-IT', { day: 'numeric', month: 'long' });
const longToday = () => new Date().toLocaleDateString('it-IT', { weekday: 'long', day: 'numeric', month: 'long' });
function greeting() {
  const h = new Date().getHours();
  return h < 6 ? 'Notte fonda' : h < 13 ? 'Buongiorno' : h < 18 ? 'Buon pomeriggio' : 'Buonasera';
}

// ── configurazione Supabase ───────────────────────────────────
// tiene solo https://xxxx.supabase.co (toglie /rest/v1/ e simili incollati per errore)
function cleanUrl(u) {
  u = String(u || '').trim();
  if (u && !/^https?:\/\//i.test(u)) u = 'https://' + u;
  try { return new URL(u).origin; } catch { return u.replace(/\/+$/, ''); }
}
function getConfig() {
  if (SUPABASE_URL && SUPABASE_ANON_KEY) return { url: cleanUrl(SUPABASE_URL), key: SUPABASE_ANON_KEY.trim(), fromFile: true };
  const c = store.get('pippilove_config');
  return c?.url && c?.key ? { ...c, url: cleanUrl(c.url), key: String(c.key).trim() } : null;
}

let sb = null;
const freshState = () => ({
  session: null, profile: null, couple: null, partner: null,
  myInsights: 0, proposals: [], challenges: [],
  checkin: null, tip: null, tipLoading: false, drawing: false, drawBlocked: null,
  chat: null, chatSeen: 0, chatBusy: false, chatProgress: null, insights: null, chatExtras: null, chatOwner: null,
  loaded: false, authTab: 'login', checkinDraft: null, ckStep: 0, ckDir: 'in',
  rerollFor: null, loadError: null, tipOutcome: null, tipCheckedAt: 0, drawRetryAt: 0, justOpened: null, insEdit: null,
  chatMore: false, chatError: false, chatTurn: 0, chatRestore: null, chatAt: 0,
});
const S = freshState();
const uid = () => S.session?.user?.id;
const myName = () => S.profile?.display_name || 'tu';
const partnerName = () => S.partner?.name || 'il/la partner';
const newDb = () => !!S.profile && 'grammar' in S.profile;   // il database ha già l'aggiornamento di dicembre
const gender = (m, f, n) => S.profile?.grammar === 'm' ? m : S.profile?.grammar === 'f' ? f : n;
const meReady = () => S.myInsights >= MIN_INSIGHTS;
const partnerReady = () => (S.partner?.insights || 0) >= MIN_INSIGHTS;

// ── chiamate a Selene (AI, lato server) ────────────────────────
async function selene(action, payload = {}) {
  const { data, error } = await sb.functions.invoke('selene', { body: { action, ...payload } });
  if (error) {
    let msg = error.message;
    try { const j = await error.context.json(); msg = j.error || msg; } catch {}
    const e = new Error(msg); e.status = error.context?.status; throw e;
  }
  return data;
}
const seleneErr = e => {
  if (e?.status === 404) return 'Selene non è ancora attiva: va pubblicata la funzione su Supabase (vedi README)';
  if (/Failed to send|Failed to fetch|Load failed|NetworkError/i.test(e?.message || '')) return navigator.onLine === false
    ? 'Sei senza connessione' : 'Non riesco a raggiungere Selene: controlla la connessione e riprova';
  return errMsg(e);
};

// risposta in diretta: le parole arrivano mentre Selene le scrive.
// Se la funzione su Supabase è ancora quella vecchia risponde in un colpo solo, e va bene lo stesso.
async function seleneStream(message, onEvent) {
  const cfg = getConfig();
  const { data: { session } } = await sb.auth.getSession();
  const res = await fetch(`${cfg.url}/functions/v1/selene`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', apikey: cfg.key, Authorization: `Bearer ${session?.access_token || cfg.key}` },
    body: JSON.stringify({ action: 'interview', message, stream: true }),
  });
  if (!(res.headers.get('content-type') || '').includes('text/event-stream')) {
    const j = await res.json().catch(() => ({}));
    if (!res.ok) throw Object.assign(new Error(j.error || 'Selene non risponde, riprova'), { status: res.status });
    return j;
  }
  const reader = res.body.getReader(), dec = new TextDecoder();
  let buf = '', final = null;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let i;
    while ((i = buf.indexOf('\n\n')) >= 0) {
      const line = buf.slice(0, i); buf = buf.slice(i + 2);
      if (!line.startsWith('data:')) continue;
      const ev = JSON.parse(line.slice(5));
      if (ev.t === 'errore') throw Object.assign(new Error(ev.error), { status: ev.status || 500 });
      if (ev.t === 'fine') final = ev; else onEvent(ev);
    }
  }
  if (!final) throw Object.assign(new Error('Load failed'), { cut: true });
  return final;
}

// ── caricamento dati ──────────────────────────────────────────
let loading = null;
const loadAll = () => (loading ||= loadEverything().finally(() => { loading = null; }));

async function loadEverything() {
  const me = uid(), day = today();
  // tutto in un solo viaggio; se qualcosa va storto resta a schermo quello che c'era
  const all = await Promise.all([
    sb.from('profiles').select('*').eq('id', me).maybeSingle(),
    sb.from('couples').select('*').limit(1).maybeSingle(),
    sb.rpc('partner_status'),
    sb.from('insights').select('id', { count: 'exact', head: true }).eq('user_id', me),
    sb.from('proposals').select('*').eq('author_id', me).order('created_at', { ascending: false }),
    sb.from('checkins').select('*').eq('user_id', me).eq('day', day).maybeSingle(),
    sb.from('daily_tips').select('*').eq('user_id', me).eq('day', day).maybeSingle(),
    sb.rpc('get_challenges'),
  ]);
  const bad = all.find(r => r.error);
  if (bad) throw bad.error;
  if (uid() !== me) return; // nel frattempo è cambiato account
  const [profile, couple, partner, ins, props, chk, tip, games] = all;
  S.profile = profile.data;
  S.couple = S.profile?.couple_id ? couple.data : null;
  S.partner = S.couple ? partner.data || null : null;
  S.myInsights = ins.count || 0;
  S.proposals = props.data || [];
  S.checkin = chk.data || null;
  S.tip = tip.data?.content || null;
  S.tipOutcome = tip.data?.outcome ?? null;
  S.challenges = S.couple ? games.data || [] : [];
  S.loaded = true; S.loadError = null;
  saveSnapshot();
  applyMood();
  maybeDraw();
  if (S.checkin && (!S.tip || Date.now() - S.tipCheckedAt > 15 * 60000)) refreshTip(false);
}

// ultima schermata vista: l'app si apre subito, poi si aggiorna da sola
const SNAP = ['profile', 'couple', 'partner', 'myInsights', 'proposals', 'challenges', 'checkin', 'tip', 'tipOutcome'];
function saveSnapshot() { mem.set('pl_snap', { day: today(), ...Object.fromEntries(SNAP.map(k => [k, S[k]])) }); }
function restoreSnapshot() {
  const snap = mem.get('pl_snap');
  if (!snap?.profile || !snap.couple) return;
  for (const k of SNAP) S[k] = snap[k];
  if (snap.day !== today()) S.checkin = S.tip = S.tipOutcome = null;
  S.loaded = true;
  applyMood();
}

async function loadGame() {
  if (!S.couple) { S.challenges = []; return; }
  const { data, error } = await sb.rpc('get_challenges');
  if (error) throw error;
  S.challenges = data || [];
  saveSnapshot();
}

const homeRender = () => { if (route() === '/') softRender(); };
const weekCount = () => S.challenges.filter(c => c.week_start === thisWeek()).length;

// ogni settimana Selene scrive le missioni (appena entrambi hanno parlato con lei)
async function maybeDraw() {
  if (S.drawing || !S.partner || !meReady() || !partnerReady()) return;
  if (weekCount() >= 2 || Date.now() < S.drawRetryAt) return;
  const owner = uid();
  S.drawing = true; homeRender();
  try {
    const r = await selene('draw');
    if (uid() !== owner) return;
    await loadGame();
    // la seconda missione può arrivare qualche secondo dopo la prima
    for (let i = 0; r?.pending && weekCount() < 2 && i < 10; i++) {
      homeRender();
      await new Promise(ok => setTimeout(ok, 8000));
      if (uid() !== owner) return;
      await loadGame();
    }
  } catch (e) { console.error(e); S.drawRetryAt = Date.now() + 90000; if (uid() === owner) toast(seleneErr(e), true); }
  finally { if (uid() === owner) { S.drawing = false; homeRender(); } }
}

async function refreshTip(force) {
  if (S.tipLoading) return;
  const owner = uid();
  S.tipLoading = true; homeRender();
  try {
    const tip = await selene('today', { force });
    if (uid() !== owner) return;
    if (tip?.gesture !== S.tip?.gesture) S.tipOutcome = null;
    S.tip = tip; S.tipCheckedAt = Date.now();
    saveSnapshot(); applyMood();
  } catch (e) { if (uid() === owner && (force || !S.tip)) toast(seleneErr(e), true); }
  finally { if (uid() === owner) { S.tipLoading = false; homeRender(); } }
}

function applyMood() {
  const tone = S.tip?.mood_color;
  for (const m of ['quiete', 'tenerezza', 'gioco', 'passione', 'cura']) document.body.classList.toggle('mood-' + m, tone === m);
}

async function refresh() { await loadAll(); render(); }

// ── router ───────────────────────────────────────────────────
const route = () => (location.hash.replace(/^#/, '') || '/').split('?')[0];
let lastRoute = null, lastHtml = '', pendingRender = false;

// ciò che stai scrivendo sopravvive a ogni aggiornamento della pagina
const formKey = f => `${f.dataset.form}|${f.dataset.id || ''}`;
function keepDrafts() {
  const kept = [];
  $app.querySelectorAll('form[data-form]').forEach(f => {
    if (f.dataset.sent) return;
    for (const el of f.elements) if (el.name) kept.push([formKey(f), el.name, el.type === 'checkbox' ? el.checked : el.value, el === document.activeElement]);
  });
  return kept;
}
function restoreDrafts(kept) {
  for (const [key, name, value, focus] of kept) {
    const f = [...$app.querySelectorAll('form[data-form]')].find(x => formKey(x) === key);
    const el = f?.elements[name];
    if (!el) continue;
    if (el.type === 'checkbox') { el.checked = value; continue; }
    if (el.value !== value) {
      el.value = value;
      f.querySelectorAll(`[data-act="pick"][data-name="${name}"]`).forEach(b => b.classList.toggle('on', b.dataset.v === value));
      if (name === 'rating') f.querySelectorAll('[data-stars] button').forEach(b => b.classList.toggle('on', Number(b.dataset.v) <= Number(value)));
    }
    if (focus && el.type !== 'hidden') el.focus({ preventScroll: true });
  }
}
// aggiornamento "in sottofondo": se stai scrivendo aspetta che tu abbia finito
function softRender() {
  const a = document.activeElement;
  if (a && $app.contains(a) && a.matches('textarea, input:not([type=checkbox])')) { pendingRender = true; return; }
  render();
}
$app.addEventListener('focusout', () => setTimeout(() => { if (pendingRender) { pendingRender = false; softRender(); } }, 250));

function render() {
  const cfg = getConfig();
  let html, tabs = false;
  const r = route();
  if (!cfg) html = viewSetup();
  else if (!S.session) html = viewAuth();
  else if (!S.loaded) html = S.loadError ? viewOffline() : `<div class="splash"><div class="orb lg"></div></div>`;
  else if (!S.couple) html = viewPair();
  else if (!mem.get('pl_intro') || r === '/benvenuti') html = viewIntro();
  else {
    tabs = r !== '/checkin';
    html = ({
      '/': viewHome, '/checkin': viewCheckin, '/selene': viewSelene, '/ritratto': viewPortrait,
      '/proposte': viewProposals, '/diario': viewDiary, '/impostazioni': viewSettings,
    }[r] || viewHome)();
  }
  pendingRender = false;
  const moved = r !== lastRoute;
  if (!moved && html === lastHtml) return; // niente di nuovo da mostrare
  const drafts = moved ? [] : keepDrafts();
  const anim = moved ? 'page-enter' : 'quiet';
  lastRoute = r; lastHtml = html;
  // l'intro è a tutto schermo: niente contenitore animato (sposterebbe il position: fixed)
  $app.innerHTML = html.trimStart().startsWith('<div class="intro"') ? html : `<div class="${anim}">${html}</div>`;
  $tabbar.hidden = !tabs;
  document.body.classList.toggle('no-tabs', !tabs);
  $tabbar.querySelectorAll('a').forEach(a => {
    const t = a.dataset.tab;
    const on = (t === 'home' && ['/', '/checkin'].includes(r)) || (t === 'selene' && r === '/ritratto') || r === '/' + t;
    a.classList.toggle('on', on);
    if (on) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
  });
  restoreDrafts(drafts);
  afterRender(r);
}

function afterRender(r) {
  if (r === '/selene') {
    if (S.chat === null && !S.chatError) loadChat();
    paintChat(true);
    const ta = document.querySelector('.composer textarea');
    if (ta && S.chatRestore) { ta.value = S.chatRestore; S.chatRestore = null; }
    ta?.addEventListener('input', () => { ta.style.height = 'auto'; ta.style.height = Math.min(160, ta.scrollHeight) + 'px'; });
  }
  if (r === '/ritratto' && S.insights === null) run(loadInsights);
}

window.addEventListener('hashchange', () => { S.rerollFor = S.insEdit = null; S.chatSeen = 0; render(); window.scrollTo(0, 0); });

// ── componenti ───────────────────────────────────────────────
function missionBody(ch, { forGiver } = {}) {
  const [emo, label] = CATS[ch.category] || CATS.romance;
  return `
    <div class="row wrap"><span class="chip">${emo} ${label}</span><span class="chip gold flames">${flames(ch.intensity)}</span>
      ${ch.proposal_body ? `<span class="chip rose">✉ ${ch.proposal_by_me ? 'Dalla tua proposta' : `Dalla proposta di ${esc(partnerName())}`}</span>` : ''}</div>
    <div class="mission-title">${esc(ch.title)}</div>
    <p class="mission-text">${esc(ch.body)}</p>
    ${forGiver && ch.why ? `<p class="why small">Selene: ${esc(ch.why)}</p>` : ''}`;
}

const opened = id => (mem.get('pl_opened') || []).includes(id);
function markOpened(id) { const a = mem.get('pl_opened') || []; a.push(id); mem.set('pl_opened', a.slice(-60)); }

function envelope(id, label, sub) {
  return `
    <div class="center stack">
      <div class="envelope-wrap"><div class="envelope" data-act="openEnvelope" data-id="${id}" role="button" tabindex="0" aria-label="Apri la busta">
        <div class="back"></div><div class="letter">♥</div><div class="front"></div><div class="flap"></div><div class="seal">✦</div>
      </div></div>
      <h3>${label}</h3>
      <p class="muted small">${sub}</p>
    </div>`;
}

function seleneLoader(text) {
  return `<div class="loader-orb"><div class="orb thinking"></div><p class="muted serif-i">${text}</p></div>`;
}

function viewOffline() {
  return `<div class="splash"><div class="stack center"><div class="orb lg" style="margin:0 auto"></div><h2>Non riesco a collegarmi</h2>
    <p class="muted">${esc(S.loadError)}</p>
    <p class="faint">Se internet funziona, il progetto Supabase potrebbe essere in pausa: succede quando non si usa l’app per una settimana. Aprilo su supabase.com e premi “Restore project”.</p><button class="btn" data-act="retryLoad">Riprova</button></div></div>`;
}

// ── viste: accesso ───────────────────────────────────────────
function viewSetup() {
  return `
  <div class="stack-lg stagger">
    <div class="center stack" style="margin-top:40px">
      <div class="orb lg" style="margin:0 auto"></div>
      <div class="brand">Pippi<b>Love</b></div>
      <p class="muted">Configurazione iniziale</p>
    </div>
    <form class="card stack" data-form="setup">
      <p class="small muted">Incolla l’indirizzo e la chiave “anon public” del progetto Supabase (Project Settings → API).</p>
      <label class="field"><span>Project URL</span><input type="url" name="url" placeholder="https://xxxx.supabase.co" required></label>
      <label class="field"><span>Chiave anon public</span><input type="text" name="key" required autocomplete="off"></label>
      <button class="btn block">Salva</button>
    </form>
  </div>`;
}

function viewAuth() {
  const signup = S.authTab === 'signup';
  return `
  <div class="stack-lg stagger">
    <div class="center stack" style="margin-top:28px">
      <div class="orb lg" style="margin:0 auto 6px"></div>
      <div class="brand">Pippi<b>Love</b></div>
      <p class="muted serif-i" style="font-size:18px">Uno spazio solo vostro.</p>
    </div>
    <div class="tabs2">
      <button data-act="authTab" data-v="login" class="${signup ? '' : 'on'}">Accedi</button>
      <button data-act="authTab" data-v="signup" class="${signup ? 'on' : ''}">Registrati</button>
    </div>
    <form class="card stack" data-form="${signup ? 'signup' : 'login'}">
      <label class="field"><span>Il tuo nome</span><input type="text" name="name" required autocomplete="username" autocapitalize="words"></label>
      <label class="field"><span>Password</span><input type="password" name="password" required minlength="6" autocomplete="${signup ? 'new-password' : 'current-password'}"></label>
      <button class="btn block">${signup ? 'Crea account' : 'Entra'}</button>
    </form>
    <p class="faint center">Ciò che racconti a Selene resta privato: l’altra persona non lo legge mai.</p>
  </div>`;
}

const joinForm = () => `
    <form class="card stack" data-form="join">
      <h3>Ho un codice</h3>
      <input type="text" name="code" placeholder="ES. 4AA65C" maxlength="6" autocapitalize="characters" style="text-transform:uppercase;letter-spacing:.2em;text-align:center;font-size:22px" aria-label="Codice coppia" required>
      <button class="btn ghost block">Entra nella coppia</button>
    </form>`;

function viewPair() {
  return `
  <div class="stack-lg stagger">
    <div class="page-head">
      <div class="eyebrow">Ciao ${esc(myName())}</div>
      <h1>Collegatevi</h1>
      <p>Uno dei due crea la coppia, l’altra persona entra con il codice.</p>
    </div>
    <div class="card glow stack">
      <h3>Crea la coppia</h3>
      <p class="muted small">Riceverai un codice da dare a chi ami.</p>
      <button class="btn block" data-act="createCouple">Crea e mostra il codice</button>
    </div>
    ${joinForm()}
    <button class="btn link block" data-act="logout">Esci</button>
  </div>`;
}

// ── intro immersiva (la prima volta) ─────────────────────────
function viewIntro() {
  const lines = [
    'Respira.',
    'Questo è uno spazio solo vostro.',
    'Qui puoi dire anche ciò che non hai mai detto.',
    'Selene ascolta, ricorda, e non giudica.',
    'Quello che le racconti resta tuo.',
    `Ogni settimana, una sorpresa per ${esc(partnerName() === 'il/la partner' ? 'chi ami' : partnerName())}.`,
  ];
  const step = 4.2;
  return `
  <div class="intro">
    <button class="btn link small skip" data-act="introDone">Salta</button>
    <div class="orb xl"></div>
    <div class="breath-cue"><span>inspira</span><span>espira</span></div>
    <div class="lines">
      ${lines.map((l, i) => `<p class="${i === lines.length - 1 ? 'last' : ''}" style="--t:${(0.8 + i * step).toFixed(1)}s;--d:${step + 0.4}s">${l}</p>`).join('')}
    </div>
    <button class="btn enter" style="--t:${(0.8 + lines.length * step - 1.5).toFixed(1)}s;min-width:220px" data-act="introDone">Entra</button>
  </div>`;
}

// ── vista: oggi ──────────────────────────────────────────────
function viewHome() {
  const w = thisWeek();
  const mine = S.challenges.find(c => c.week_start === w && c.giver_id === uid());
  const theirs = S.challenges.find(c => c.week_start === w && c.receiver_id === uid());
  const pn = esc(partnerName());
  const parts = [];

  parts.push(`
    <div class="page-head">
      <div class="eyebrow">${longToday()}</div>
      <h1>${greeting()}, ${esc(myName())}</h1>
    </div>`);

  if (!S.partner) {
    parts.push(`
      <div class="card glow stack">
        <div class="card-label">In attesa</div>
        <h2>Manca solo l’altra metà</h2>
        <p class="muted">Dai questo codice a chi ami: lo inserirà dopo essersi registrata/o.</p>
        <div class="code">${esc(S.couple.invite_code)}</div>
        <button class="btn ghost block" data-act="shareCode">Condividi il codice</button>
      </div>
      <details class="fold"><summary>Avete creato la coppia tutti e due?</summary>${joinForm()}</details>`);
  }

  // il check-in del giorno e la lettura di Selene
  if (!S.checkin) {
    parts.push(`
      <a class="card glow stack" href="#/checkin">
        <div class="row" style="gap:16px"><div class="orb"></div><div>
          <div class="card-label">Prima di tutto</div>
          <h2>Come stai, oggi?</h2>
        </div></div>
        <p class="muted">Raccontami la giornata: cosa è successo, che energia hai, cosa ti manca. Selene adatta tutto a come state davvero, oggi.</p>
      </a>`);
  } else if (S.tipLoading && !S.tip) {
    parts.push(`<div class="card">${seleneLoader('Selene sta leggendo la vostra giornata…')}</div>`);
  } else if (S.tip) {
    const t = S.tip;
    parts.push(`
      <div class="card glow stack">
        <div class="row" style="gap:14px"><div class="orb ${S.tipLoading ? 'thinking' : ''}" style="--s:46px"></div><div style="flex:1">
          <div class="card-label">Selene, per oggi</div>
          <h3>${esc(t.headline)}</h3>
        </div></div>
        <p class="why">${esc(t.reading)}</p>
        <div class="tip-line"><div class="k">♥</div><div class="v"><div class="lbl">Un gesto per ${pn}</div>${esc(t.gesture)}
          ${newDb() ? `<div class="row" style="margin-top:8px">${S.tipOutcome === 1 ? '<span class="chip rose">Fatto ♥</span>' : S.tipOutcome === -1 ? '<span class="chip">Capito, non fa per te</span>'
            : `<button class="chip-btn" data-act="tipOutcome" data-v="1">Fatto ♥</button><button class="chip-btn dim" data-act="tipOutcome" data-v="-1">Non fa per me</button>`}</div>` : ''}</div></div>
        ${t.mission_tip ? `<div class="tip-line"><div class="k">✦</div><div class="v"><div class="lbl">La tua missione, oggi</div>${esc(t.mission_tip)}</div></div>` : ''}
        <div class="tip-line"><div class="k">☾</div><div class="v"><div class="lbl">Per te</div>${esc(t.self_care)}</div></div>
        <div class="tip-line"><div class="k">?</div><div class="v"><div class="lbl">Stasera chiedi</div>${esc(t.question)}</div></div>
        <div class="row"><a class="btn ghost small" href="#/checkin">È cambiato qualcosa?</a><span class="spacer"></span><button class="btn link small" data-act="newTip">Un’altra idea</button></div>
      </div>`);
  } else {
    parts.push(`<div class="card stack"><div class="card-label">Check-in fatto ✓</div><p class="muted small">Selene non è raggiungibile in questo momento.</p><button class="btn ghost small" data-act="newTip">Riprova</button></div>`);
  }

  // il colloquio con Selene sblocca il gioco
  if (!meReady()) {
    const pct = Math.round((S.myInsights / MIN_INSIGHTS) * 100);
    parts.push(`
      <a class="card stack" href="#/selene">
        <div class="card-label">Per iniziare il gioco</div>
        <h2>${S.myInsights ? 'Continua a raccontarti' : 'Conosci Selene'}</h2>
        <p class="muted">Un colloquio privato, come da una sessuologa: domande vere, una alla volta, sulla tua sessualità. Da lì nasceranno le missioni.</p>
        <div class="progress"><i style="width:${Math.min(100, pct)}%"></i></div>
        <span class="btn block">${S.myInsights ? 'Riprendi il colloquio' : 'Inizia il colloquio'}</span>
      </a>`);
  } else if (S.partner && !partnerReady()) {
    parts.push(`
      <div class="card stack">
        <div class="card-label">Quasi pronti</div>
        <h2>Aspettiamo ${pn}</h2>
        <p class="muted">Le missioni partono quando anche ${pn} avrà parlato un po’ con Selene. Intanto puoi continuare il tuo colloquio: più Selene ti conosce, più le missioni saranno tue.</p>
        <a class="btn ghost block" href="#/selene">Parla con Selene</a>
      </div>`);
  }

  if (S.drawing && (!mine || !theirs)) {
    parts.push(`<div class="card">${seleneLoader('Selene sta scrivendo le missioni di questa settimana…')}</div>`);
  }

  if (mine) parts.push(giverCard(mine));
  if (theirs) parts.push(receiverCard(theirs));

  // ciò che è rimasto in sospeso dalle settimane scorse: si può ancora segnare come fatto e votare
  const last = addDays(w, -7);
  for (const c of S.challenges) {
    if (c.week_start >= w) continue;
    if (c.receiver_id === uid() && c.status === 'done' && !c.rating && c.week_start >= addDays(w, -28)) parts.push(receiverCard(c, true));
    if (c.giver_id === uid() && c.status === 'pending' && c.week_start === last && !(mem.get('pl_skip') || []).includes(c.id)) parts.push(`
      <div class="card stack">
        <div class="card-label">Dalla settimana scorsa</div>
        <h3>${esc(c.title)}</h3>
        <p class="muted small">L’hai fatta e non l’hai segnata?</p>
        <div class="row"><button class="btn small" data-act="done" data-id="${c.id}">Sì, fatta ♥</button><button class="btn link small" data-act="skipOld" data-id="${c.id}">No, lasciamo andare</button></div>
      </div>`);
  }

  return `<div class="stack stagger">${parts.join('')}</div>`;
}

function giverCard(mine) {
  const pn = esc(partnerName());
  const key = mine.id + ':g' + mine.rerolls;
  if (mine.status === 'pending' && !opened(key)) return `<div class="card glow">${envelope(key, `La tua missione per ${pn}`, 'Tocca la busta per aprirla')}</div>`;
  if (mine.status === 'pending') {
    return `
      <div class="card glow stack ${S.justOpened === key ? 'reveal' : ''}">
        <div class="card-label">La tua missione per ${pn} · ancora ${daysLeft()} ${daysLeft() === 1 ? 'giorno' : 'giorni'}</div>
        ${missionBody(mine, { forGiver: true })}
        ${S.rerollFor === mine.id ? `
          <form class="stack" data-form="reroll" data-id="${mine.id}">
            <textarea name="reason" aria-label="Cosa non va" style="min-height:80px" placeholder="Cosa non va? Es. “è un mio desiderio, non suo”, “l’abbiamo già fatto”, “non me la sento”…"></textarea>
            <div class="row"><button type="button" class="btn ghost" data-act="cancelReroll">Annulla</button><button class="btn" style="flex:1">Chiedine un’altra</button></div>
          </form>` : `
          <button class="btn block" data-act="done" data-id="${mine.id}">L’ho fatto ♥</button>
          ${mine.rerolls < MAX_REROLLS ? `<button class="btn link block" data-act="reroll" data-id="${mine.id}">Non va bene · cambiala (${MAX_REROLLS - mine.rerolls})</button>` : `<p class="faint center">Hai già cambiato missione ${MAX_REROLLS} volte questa settimana</p>`}`}
      </div>`;
  }
  return `
    <div class="card stack">
      <div class="card-label">Missione compiuta ✓</div>
      ${missionBody(mine)}
      ${mine.rating ? `<p class="small">${pn} ha dato ${stars(mine.rating)}${mine.feedback ? ` · “${esc(mine.feedback)}”` : ''}</p>` : `<p class="faint">${pn} non l’ha ancora votata.</p>`}
    </div>`;
}

function receiverCard(c, old = false) {
  const pn = esc(partnerName());
  const key = c.id + ':r';
  if (c.hidden) return `
    <div class="card stack center">
      <div class="lock-ico beat">💌</div>
      <h3>${pn} ha una missione per te</h3>
      <p class="muted small">È una sorpresa. La scoprirai quando l’avrà fatta.</p>
    </div>`;
  if (!opened(key)) return `<div class="card glow">${envelope(key, `${pn} ha compiuto la sua missione per te`, old ? 'Era delle settimane scorse: apri la busta' : 'Apri la busta e scopri cos’era')}</div>`;
  return `
    <div class="card glow stack ${S.justOpened === key ? 'reveal' : ''}">
      <div class="card-label">Cosa ha fatto ${pn} per te${old ? ` · settimana dal ${fmtDay(c.week_start)}` : ''}</div>
      ${missionBody(c)}
      ${c.rating ? `<p class="small">Il tuo voto: ${stars(c.rating)}</p>` : `
        <form class="stack" data-form="rate" data-id="${c.id}">
          <p>Com’è stato?</p>
          <div class="stars" data-stars>${[1, 2, 3, 4, 5].map(n => `<button type="button" data-act="star" data-v="${n}" aria-label="${n} ${n === 1 ? 'stella' : 'stelle'}">★</button>`).join('')}</div>
          <input type="hidden" name="rating">
          <textarea name="feedback" aria-label="Un pensiero" placeholder="Un pensiero per ${pn} (lo leggerà anche Selene)" style="min-height:80px"></textarea>
          <button class="btn block">Invia</button>
        </form>`}
    </div>`;
}

// ── vista: check-in a passi ──────────────────────────────────
const CHECK = [
  { k: 'mood', q: 'Umore', icons: ['😞', '😕', '😐', '🙂', '😄'], cap: ['giù', 'alle stelle'] },
  { k: 'energy', q: 'Energia', icons: ['🪫', '🥱', '🙂', '💪', '⚡'], cap: ['a terra', 'piena'] },
  { k: 'stress', q: 'Stress', icons: ['🌿', '🙂', '😬', '😣', '🌋'], cap: ['zero', 'tantissimo'] },
  { k: 'desire', q: 'Voglia di intimità', icons: ['❄️', '🌙', '✨', '💗', '🔥'], cap: ['nessuna', 'tanta'] },
];
const TIME = ['Niente', 'Un po’', 'Tutta la sera'];

function viewCheckin() {
  if (!S.checkinDraft) { S.checkinDraft = { ...(S.checkin || {}) }; S.ckStep = 0; S.ckDir = 'in'; }
  const d = S.checkinDraft;
  const pn = esc(partnerName());
  const step = S.ckStep;
  let body;
  if (step === 0) {
    body = `
      <div class="center" style="padding:10px 0 4px"><div class="orb lg" style="margin:0 auto"></div></div>
      <h1 class="center">Come stai, davvero?</h1>
      <p class="muted center">Raccontami la giornata come la racconteresti a un’amica: cosa è successo, cosa ti porti addosso, cosa ti ha fatto bene.</p>
      <textarea class="big" id="ckNote" placeholder="Oggi…">${esc(d.note || '')}</textarea>
      <button class="btn block" data-act="ckNext">Avanti</button>`;
  } else if (step === 1) {
    body = `
      <h1>E dentro?</h1>
      <p class="muted">Quattro tocchi, d’istinto.</p>
      ${CHECK.map(c => `
        <div class="card stack">
          <h3 style="font-size:17px">${c.q}</h3>
          <div class="scale5">${c.icons.map((ic, i) => `<button type="button" class="${d[c.k] === i + 1 ? 'on' : ''}" data-act="ck" data-k="${c.k}" data-v="${i + 1}" aria-label="${c.q}: ${i + 1} su 5" aria-pressed="${d[c.k] === i + 1}">${ic}</button>`).join('')}</div>
          <div class="scale-cap"><span>${c.cap[0]}</span><span>${c.cap[1]}</span></div>
        </div>`).join('')}
      <button class="btn block" data-act="ckNext">Avanti</button>`;
  } else {
    body = `
      <h1>Stasera</h1>
      <div class="card stack">
        <h3 style="font-size:17px">Quanto tempo avete per voi?</h3>
        <div class="opts">${TIME.map(t => `<button type="button" class="opt ${d.time_tonight === t ? 'on' : ''}" data-act="ckTime" data-v="${esc(t)}">${t}</button>`).join('')}</div>
      </div>
      <div class="card stack">
        <h3 style="font-size:17px">C’è qualcosa che vorresti da ${pn} oggi?</h3>
        <p class="faint">Selene lo trasformerà in un suggerimento per ${pn}, senza mai riportare le tue parole.</p>
        <textarea id="ckWish" placeholder="Un abbraccio lungo, silenzio, essere ${gender('sedotto', 'sedotta', 'al centro delle sue attenzioni')}, ridere insieme…">${esc(d.wish || '')}</textarea>
      </div>
      <button class="btn block" data-act="saveCheckin">Affida la giornata a Selene</button>`;
  }
  return `
  <div class="stack">
    <div class="row">
      ${step ? `<button class="btn link small" data-act="ckBack">‹ Indietro</button>` : `<a href="#/" class="btn link small">✕ Chiudi</a>`}
      <span class="spacer"></span><span class="faint">${longToday()}</span>
    </div>
    <div class="steps">${[0, 1, 2].map(i => `<i class="${i <= step ? 'on' : ''}"></i>`).join('')}</div>
    <div class="stack ${S.ckDir === 'back' ? 'step-back' : 'step-in'}">${body}</div>
  </div>`;
}

function grabCheckinText() {
  const n = document.getElementById('ckNote'); if (n) S.checkinDraft.note = n.value;
  const w = document.getElementById('ckWish'); if (w) S.checkinDraft.wish = w.value;
}

// ── vista: Selene ────────────────────────────────────────────
const PAGE = 80;
const RESUME = 3 * 3600000; // come nella funzione Selene: entro 3 ore si riprende dall'ultimo messaggio

async function fetchChat(before) {
  let q = sb.from('interview_messages').select('id,role,content,created_at').eq('user_id', uid()).order('id', { ascending: false }).limit(PAGE);
  if (before) q = q.lt('id', before);
  const { data, error } = await q;
  if (error) throw error;
  return data.reverse();
}

async function loadChat() {
  const owner = uid();
  S.chat = []; S.chatOwner = owner; S.chatBusy = true; S.chatError = false; paintChat();
  let msgs;
  try { msgs = await fetchChat(); }
  catch (e) { if (uid() === owner) { S.chat = null; S.chatBusy = false; S.chatError = true; paintChat(); toast(errMsg(e), true); } return; }
  if (uid() !== owner) return;
  S.chat = msgs; S.chatMore = msgs.length === PAGE; S.chatSeen = msgs.length; S.chatBusy = false; S.chatAt = Date.now();
  const last = msgs[msgs.length - 1];
  if (last?.role === 'assistant' && Date.now() - new Date(last.created_at) < RESUME) {
    S.chatExtras ||= { suggestions: STARTERS, idea: null };
    paintChat(true);
  } else sendToSelene(''); // è passato del tempo (o è la prima volta): ti scrive lei
}
const STARTERS = ['Dammi un’idea per stasera', 'Ti racconto com’è andata oggi', 'Facciamo un gioco'];

function wordsAnimated(text) {
  let i = 0;
  return esc(text).split(/(\s+)/).map(tok => /^\s+$/.test(tok) ? tok : `<span class="w" style="animation-delay:${Math.min(i++ * 45, 6000)}ms">${tok}</span>`).join('');
}

const KIND_LABEL = () => ({ receive: `${esc(partnerName())} per te`, give: `Tu per ${esc(partnerName())}`, together: 'Insieme' });

function chatExtras() {
  const x = S.chatExtras;
  if (!x || S.chatBusy) return '';
  if (x.waiting) return '<div class="learned">✦ Selene sta prendendo appunti…</div>';
  const chips = (x.suggestions || []).map(t => `<button type="button" class="chip-btn" data-act="chipSend" data-v="${esc(t)}">${esc(t)}</button>`).join('');
  const idea = x.idea ? `
    <div class="idea-card">
      <div class="card-label">✦ Idea di Selene · ${KIND_LABEL()[x.idea.kind]}</div>
      <p class="serif-i">“${esc(x.idea.text)}”</p>
      ${x.idea.saved ? `<div class="row"><p class="faint" style="flex:1">Nella busta segreta ✓</p><button class="btn link small" data-act="unsaveIdea">Togli dalla busta</button></div>` : `<button class="btn small" data-act="saveIdea">Metti nella busta segreta ✉</button>`}
    </div>` : '';
  return idea + (chips ? `<div class="chips">${chips}</div>` : '');
}

function viewSelene() {
  return `
  <div class="chat-page">
    <div class="chat-head row" style="gap:14px">
      <div class="orb" id="chatOrb"></div>
      <div style="flex:1">
        <h2>Selene</h2>
        <p class="faint" id="chatSub"></p>
      </div>
      <a class="btn ghost small" href="#/ritratto">Il tuo ritratto</a>
    </div>
    <div class="chat" id="chatList" role="log" aria-live="polite"></div>
    <form class="composer" data-form="chat">
      <textarea name="msg" rows="1" maxlength="4000" aria-label="Messaggio per Selene" placeholder="Scrivi a Selene…"></textarea>
      <button class="btn" aria-label="Invia">➤</button>
    </form>
  </div>`;
}

const nearBottom = () => document.documentElement.scrollHeight - innerHeight - scrollY < 160;
const toBottom = () => window.scrollTo(0, document.documentElement.scrollHeight);

// ridisegna solo la conversazione: la casella in cui scrivi (e la tastiera) non si toccano mai
function paintChat(stick = nearBottom()) {
  const list = document.getElementById('chatList');
  if (!list || route() !== '/selene') return;
  const msgs = S.chat || [];
  const progress = S.chatProgress ?? mem.get('pl_prog');
  document.getElementById('chatOrb').classList.toggle('thinking', S.chatBusy);
  document.getElementById('chatSub').textContent = `In privato con ${myName()}${progress != null ? ` · ti conosce al ${progress}%` : ''}`;
  const last = msgs.length - 1;
  const live = msgs[last]?.live;
  list.innerHTML = `
    ${S.chatError ? `<div class="card center stack"><p class="muted">Non riesco a caricare la conversazione.</p><button class="btn ghost" data-act="retryChat">Riprova</button></div>` : ''}
    ${S.chatMore ? `<button class="btn link small" data-act="olderChat">Mostra i messaggi precedenti</button>` : ''}
    ${msgs.map((m, i) => `<div class="bubble ${m.role === 'user' ? 'me' : 'sel'}${i < S.chatSeen ? ' still' : ''}"${m.live ? ' id="liveBubble"' : ''}>${m.words && i === last && i >= S.chatSeen ? wordsAnimated(m.content) : esc(m.content)}</div>${m.learned ? `<div class="learned">✦ Selene ha preso nota</div>` : ''}`).join('')}
    ${S.chatBusy && !live ? `<div class="bubble sel typing" aria-label="Selene sta scrivendo"><i></i><i></i><i></i></div>` : ''}
    ${chatExtras()}
    ${!S.chatBusy && !S.checkin && msgs.length ? `<a class="checkin-nudge" href="#/checkin">☾ Non hai ancora raccontato com’è andata oggi · <b>fai il check-in</b></a>` : ''}
    ${msgs.length > 2 || S.chatError ? '' : `<p class="faint center" style="margin-top:6px">Puoi dire “questo tienilo per te”: Selene non lo userà nelle missioni.</p>`}
    <div id="chatEnd"></div>`;
  S.chatSeen = msgs.length;
  if (stick) toBottom();
}

function liveWords(text) {
  const el = document.getElementById('liveBubble');
  if (!el) return;
  const stick = nearBottom();
  const span = document.createElement('span');
  span.className = 'd'; span.textContent = text.replace(/\*/g, '');
  el.append(span);
  if (stick) toBottom();
}

async function sendToSelene(text) {
  const owner = uid(), turn = ++S.chatTurn;
  const mineMsg = text ? { role: 'user', content: text, created_at: new Date().toISOString() } : null;
  if (mineMsg) S.chat.push(mineMsg);
  let answer = null;
  const current = () => uid() === owner && S.chatTurn === turn;
  S.chatBusy = true; S.chatExtras = text ? null : S.chatExtras; paintChat(true);
  try {
    const r = await seleneStream(text, ev => {
      if (!current()) return;
      if (ev.t === 'delta') {
        if (!answer) { answer = { role: 'assistant', content: '', live: true }; S.chat.push(answer); paintChat(); haptic(8); }
        answer.content += ev.v; liveWords(ev.v);
      } else if (ev.t === 'reply') {
        answer ||= S.chat[S.chat.push({ role: 'assistant' }) - 1];
        Object.assign(answer, { content: ev.reply, live: false });
        S.chatBusy = false; S.chatExtras = { waiting: true }; paintChat();
      }
    });
    if (uid() !== owner) return; // nel frattempo è cambiato account
    if (mineMsg && r.learned) mineMsg.learned = true;
    if (r.learned) {
      const before = S.myInsights;
      S.myInsights += r.learned;
      S.insights = null;
      if (before < MIN_INSIGHTS && S.myInsights >= MIN_INSIGHTS) { setTimeout(() => toast('Selene ti conosce abbastanza per la prima missione ✦'), 1800); maybeDraw(); }
    }
    if (r.progress != null) { S.chatProgress = r.progress; mem.set('pl_prog', r.progress); }
    if (!current()) return paintChat(); // hai già scritto altro: niente suggerimenti vecchi
    if (r.resumed) S.chatExtras ||= { suggestions: STARTERS, idea: null };
    else {
      if (answer) Object.assign(answer, { content: r.reply, live: false });
      else { S.chat.push({ role: 'assistant', content: r.reply, words: true }); haptic(8); }
      S.chatExtras = { suggestions: r.suggestions || [], idea: r.idea || null };
    }
  } catch (e) {
    if (!current()) return;
    console.error(e);
    if (answer && !answer.live) S.chatExtras = null; // la risposta c'è già: mancavano solo gli appunti
    else {
      if (answer) S.chat.splice(S.chat.indexOf(answer), 1);
      const lostLine = !e.status; // caduta la linea: Selene può aver finito di rispondere lo stesso
      if (lostLine && await recoverChat(text, current)) return;
      if (!current()) return;
      toast(seleneErr(e), true);
      if (mineMsg) { S.chat.splice(S.chat.indexOf(mineMsg), 1); giveBack(text); }
    }
  }
  S.chatBusy = false; S.chatAt = Date.now();
  paintChat();
}

// rimette nella casella il messaggio che non è partito
function giveBack(text) {
  const ta = document.querySelector('.composer textarea');
  if (ta && !ta.value.trim()) { ta.value = text; ta.dispatchEvent(new Event('input')); }
  else if (!ta) S.chatRestore = text;
}

// telefono bloccato o linea caduta a metà: il server finisce comunque, si va a riprendere la risposta
async function recoverChat(text, current) {
  for (let i = 0; i < 8; i++) {
    await new Promise(ok => setTimeout(ok, i ? 5000 : 1500));
    if (!current()) return true;
    let msgs;
    try { msgs = await fetchChat(); } catch { continue; }
    if (!current()) return true;
    const last = msgs[msgs.length - 1];
    const arrived = text ? msgs.some(m => m.role === 'user' && m.content === text && Date.now() - new Date(m.created_at) < 300000) : last?.role === 'assistant' && Date.now() - new Date(last.created_at) < 300000;
    if (!arrived) return false; // non è mai partito
    if (last.role === 'assistant') {
      Object.assign(S, { chat: msgs, chatMore: msgs.length === PAGE, chatBusy: false, chatExtras: { suggestions: STARTERS, idea: null }, chatAt: Date.now(), insights: null });
      paintChat(true);
      return true;
    }
  }
  return false;
}

// ── vista: il tuo ritratto (la memoria di Selene) ────────────
const TOPIC_LABEL = {
  desiderio: 'Desiderio', acceleratori: 'Cosa ti accende', freni: 'Cosa ti spegne', corpo: 'Corpo', fantasie: 'Fantasie',
  limiti: 'Limiti', comunicazione: 'Comunicazione', emozioni: 'Emozioni', storia: 'Storia', contesto: 'Contesto',
  coppia: 'Coppia', preferenze: 'Preferenze',
};

async function loadInsights() {
  const { data, error } = await sb.from('insights').select('*').eq('user_id', uid()).order('id', { ascending: false });
  if (error) throw error;
  S.insights = data || [];
  S.myInsights = S.insights.length;
  if (route() === '/ritratto') softRender();
}

function viewPortrait() {
  const ins = S.insights || [];
  const groups = {};
  for (const i of ins) (groups[i.topic] ||= []).push(i);
  const order = Object.keys(TOPIC_LABEL).filter(k => groups[k]);
  return `
  <div class="stack-lg stagger">
    <div class="row"><a href="#/selene" class="btn link small">‹ Selene</a></div>
    <div class="page-head">
      <div class="eyebrow">Solo per te</div>
      <h1>Il tuo ritratto</h1>
      <p>Quello che Selene ha capito di te. Lo vedi solo tu. Spegni l’interruttore per non farlo usare nelle missioni${newDb() ? ', tocca un appunto per correggerlo' : ''}, o cancellalo.</p>
    </div>
    ${newDb() ? `
    <form class="card stack" data-form="addNote">
      <h3>Aggiungi tu qualcosa</h3>
      <div class="seg" style="--n:3">
        ${[['limiti', 'Un limite'], ['desiderio', 'Un desiderio'], ['preferenze', 'Altro']].map(([v, l], i) => `<button type="button" class="${i ? '' : 'on'}" data-act="pick" data-name="topic" data-v="${v}">${l}</button>`).join('')}
      </div>
      <input type="hidden" name="topic" value="limiti">
      <textarea name="note" required minlength="3" maxlength="400" style="min-height:76px" aria-label="Appunto" placeholder="Es. Non mi piace essere bendata"></textarea>
      <p class="faint">Ciò che scrivi qui lo cambi solo tu: Selene non può modificarlo né toglierlo.</p>
      <button class="btn ghost block">Aggiungi</button>
    </form>` : ''}
    ${S.insights === null ? `<div class="center"><div class="orb thinking" style="margin:0 auto"></div></div>` : ins.length ? order.map(k => `
      <div class="stack">
        <h3>${TOPIC_LABEL[k]}</h3>
        <div class="list">${groups[k].map(i => S.insEdit === i.id ? `
          <form class="item stack" data-form="editNote" data-id="${i.id}">
            <textarea name="note" required minlength="3" maxlength="400" style="min-height:76px" aria-label="Correggi l’appunto">${esc(i.note)}</textarea>
            <div class="row"><button type="button" class="btn link small" data-act="insCancel">Annulla</button><span class="spacer"></span><button class="btn small">Salva</button></div>
          </form>` : `
          <div class="item">
            ${newDb() ? `<button type="button" class="body small note" data-act="insEdit" data-id="${i.id}">${esc(i.note)}</button>` : `<div class="body small">${esc(i.note)}</div>`}
            <button class="toggle ${i.shareable ? 'on' : ''}" data-act="insShare" data-id="${i.id}" role="switch" aria-checked="${!!i.shareable}" aria-label="Usa nelle missioni"></button>
            <button class="btn link small" data-act="insDel" data-id="${i.id}" aria-label="Elimina">✕</button>
          </div>`).join('')}</div>
      </div>`).join('') : `<div class="card center stack"><div class="orb" style="margin:0 auto"></div><p class="muted">Ancora nessun appunto. Parla con Selene.</p><a class="btn block" href="#/selene">Inizia il colloquio</a></div>`}
    <button class="btn link block" data-act="resetChat">Ricomincia il colloquio da capo</button>
  </div>`;
}

// ── proposte ─────────────────────────────────────────────────
function viewProposals() {
  const pn = esc(partnerName());
  const secret = S.partner?.secret_proposals || 0;
  const kindLabel = { receive: 'Per me', give: `Per ${pn}`, together: 'Insieme' };
  const list = S.proposals.map(p => `
    <div class="item">
      <div class="ico">${p.kind === 'receive' ? '🎁' : p.kind === 'give' ? '💝' : '🫶'}</div>
      <div class="body">
        <div>${esc(p.body)}</div>
        <div class="row wrap" style="margin-top:6px"><span class="chip">${kindLabel[p.kind]}</span><span class="chip gold flames">${flames(p.intensity)}</span></div>
      </div>
      <button class="btn ghost small del" data-act="delProposal" data-id="${p.id}">Elimina</button>
    </div>`).join('');

  return `
  <div class="stack-lg stagger">
    <div class="page-head">
      <div class="eyebrow">La busta segreta</div>
      <h1>Sai già cosa vorresti?</h1>
      <p>Scrivilo con parole tue. Resta segreto: Selene ci costruirà una missione e ${pn} lo scoprirà al momento giusto.</p>
    </div>
    <form class="card glow stack" data-form="proposal">
      <textarea name="body" required minlength="3" maxlength="500" placeholder="Es. Vorrei che mi svegliassi con la colazione a letto e poi…"></textarea>
      <div>
        <p class="small muted" style="margin-bottom:8px">Chi lo fa?</p>
        <div class="seg" style="--n:3">
          <button type="button" class="on" data-act="pick" data-name="kind" data-v="receive">${pn} per me</button>
          <button type="button" data-act="pick" data-name="kind" data-v="give">Io per ${pn}</button>
          <button type="button" data-act="pick" data-name="kind" data-v="together">Insieme</button>
        </div>
        <input type="hidden" name="kind" value="receive">
      </div>
      <div>
        <p class="small muted" style="margin-bottom:8px">Intensità</p>
        <div class="seg" style="--n:3">
          ${LEVELS.map((l, i) => `<button type="button" class="${i === 0 ? 'on' : ''}" data-act="pick" data-name="intensity" data-v="${i + 1}">${flames(i + 1)} ${l}</button>`).join('')}
        </div>
        <input type="hidden" name="intensity" value="1">
      </div>
      <button class="btn block">Metti nella busta ✉</button>
    </form>
    ${secret ? `<div class="item"><div class="ico beat">💌</div><div class="body"><div class="title">${pn} ha ${secret} ${secret === 1 ? 'proposta segreta' : 'proposte segrete'}</div><div class="faint">Le scoprirai quando diventeranno missioni.</div></div></div>` : ''}
    <div class="stack">
      <div class="row"><h3 style="flex:1">Le tue (${S.proposals.length})</h3>${S.proposals.length > 1 ? `<button class="btn link small" data-act="delAllProposals">Svuota la busta</button>` : ''}</div>
      <p class="faint">Ci sono anche le idee che hai salvato dalla chat con Selene. Elimina quelle che non ti rappresentano.</p>
      ${list || '<p class="faint">Nessuna proposta, per ora.</p>'}
    </div>
  </div>`;
}

// ── diario ───────────────────────────────────────────────────
function viewDiary() {
  const pn = esc(partnerName());
  const weeks = {};
  for (const c of S.challenges) (weeks[c.week_start] ||= []).push(c);
  const keys = Object.keys(weeks).sort().reverse();
  const done = S.challenges.filter(c => c.status === 'done');
  const rated = done.filter(c => c.rating);
  const avg = rated.length ? (rated.reduce((s, c) => s + c.rating, 0) / rated.length).toFixed(1) : '—';
  const line = (c) => {
    const mineC = c.giver_id === uid();
    const who = mineC ? `Tu per ${pn}` : `${pn} per te`;
    const title = c.hidden ? (c.week_start < thisWeek() ? 'Rimasta un segreto' : 'Sorpresa in corso…') : c.title;
    const past = c.week_start < thisWeek();
    const state = c.status === 'done' ? (c.rating ? stars(c.rating) : '✓') : past ? '<span class="faint">non fatta</span>' : 'in corso';
    return `<div class="item"><div class="ico">${mineC ? '💝' : '🎁'}</div><div class="body"><div class="faint">${who}</div><div class="title">${esc(title)}</div>${c.feedback && !c.hidden ? `<div class="small muted">“${esc(c.feedback)}”</div>` : ''}</div><div class="small">${state}</div></div>`;
  };
  return `
  <div class="stack-lg stagger">
    <div class="page-head"><div class="eyebrow">Noi due</div><h1>Il vostro diario</h1></div>
    <div class="row">
      <div class="card" style="flex:1;text-align:center"><div class="mission-title" style="margin:0">${done.length}</div><div class="faint">missioni fatte</div></div>
      <div class="card" style="flex:1;text-align:center"><div class="mission-title" style="margin:0">${avg}</div><div class="faint">voto medio</div></div>
    </div>
    ${keys.length ? keys.map(k => `<div class="stack"><h3>Settimana dal ${fmtDay(k)}</h3><div class="list">${weeks[k].map(line).join('')}</div></div>`).join('')
      : '<p class="faint center">Il diario si riempirà con le vostre missioni.</p>'}
  </div>`;
}

// ── impostazioni ─────────────────────────────────────────────
function viewSettings() {
  const cfg = getConfig();
  return `
  <div class="stack-lg stagger">
    <div class="page-head"><div class="eyebrow">Altro</div><h1>Impostazioni</h1></div>
    <form class="card stack" data-form="name">
      <label class="field"><span>Il tuo nome</span><input type="text" name="name" value="${esc(S.profile?.display_name || '')}" required></label>
      <button class="btn ghost block">Salva nome</button>
    </form>
    ${newDb() ? `<div class="card stack">
      <h3>Selene ti parla</h3>
      <div class="seg" style="--n:3">${[['f', 'Al femminile'], ['m', 'Al maschile'], ['', 'Neutro']].map(([v, l]) => `<button type="button" class="${(S.profile.grammar || '') === v ? 'on' : ''}" data-act="grammar" data-v="${v}">${l}</button>`).join('')}</div>
    </div>` : ''}
    <form class="card stack" data-form="safeword">
      <label class="field"><span>La vostra parola di sicurezza</span><input type="text" name="safe" value="${esc(S.couple?.safe_word || '')}" placeholder="Es. ananas"></label>
      <p class="faint">Detta in qualsiasi momento, si ferma tutto. Senza domande.</p>
      <button class="btn ghost block">Salva</button>
    </form>
    <div class="card stack">
      <h3>Come funziona</h3>
      <ul class="rules">
        <li>Selene fa a ciascuno un colloquio privato, come una sessuologa, e prende appunti che vedi solo tu e che puoi correggere.</li>
        <li>Ogni tanto rilegge tutto e riflette su di te, per farti domande migliori: anche questa riflessione resta riservata e si cancella ricominciando da zero.</li>
        <li>Ogni giorno, col check-in, legge come state e adatta consigli e tempi.</li>
        <li>Ogni lunedì scrive una missione a testa: una cosa da fare per l’altra persona, pensata su ciò che la accende.</li>
        <li>Chi riceve non sa cosa l’aspetta: lo scopre a missione fatta, e la vota.</li>
        <li>Se una missione non ti va, cambiala (fino a 5 volte a settimana). Il consenso vale sempre.</li>
      </ul>
    </div>
    <div class="card stack">
      <a class="btn ghost block" href="#/ritratto">Il tuo ritratto</a>
      <button class="btn ghost block" data-act="replayIntro">Rivedi l’introduzione</button>
      ${S.partner ? '' : `<p class="small muted">Codice coppia: <b style="color:var(--gold)">${esc(S.couple?.invite_code)}</b></p>`}
    </div>
    <form class="card stack" data-form="password">
      <label class="field"><span>Nuova password</span><input type="password" name="password" minlength="8" required autocomplete="new-password"></label>
      <p class="faint">Almeno 8 caratteri, meglio una frase. Qui dentro c’è la vostra intimità.</p>
      <button class="btn ghost block">Cambia password</button>
    </form>
    <div class="card stack">
      <h3>Stato di Selene</h3>
      <p class="faint" id="seleneState">Controlla se il server di Selene risponde ed è aggiornato.</p>
      <button class="btn ghost block" data-act="checkSelene">Controlla</button>
    </div>
    <form class="card stack danger" data-form="resetAll">
      <h3>Ricomincia da zero con Selene</h3>
      <p class="faint">Cancella la tua conversazione con Selene, il tuo ritratto e i consigli del giorno. Selene ti conoscerà di nuovo dall’inizio. I dati di ${esc(partnerName())} non vengono toccati.</p>
      <label class="check"><input type="checkbox" name="proposals"> Svuota anche la mia busta segreta</label>
      <label class="check"><input type="checkbox" name="checkins"> Cancella anche i miei check-in</label>
      <label class="check"><input type="checkbox" name="missions"> Togli le missioni di questa settimana non ancora fatte (anche quella di ${esc(partnerName())})</label>
      <button class="btn ghost block">Ricomincia da zero</button>
    </form>
    <button class="btn link block" data-act="logout">Esci dall’account</button>
    ${cfg && !cfg.fromFile ? `<button class="btn link block" data-act="resetConfig">Cambia configurazione Supabase</button>` : ''}
  </div>`;
}

// ── azioni ───────────────────────────────────────────────────
const actions = {
  authTab: el => { S.authTab = el.dataset.v; render(); },
  chipSend: el => { if (!S.chatBusy) { haptic(6); sendToSelene(el.dataset.v); } },
  unsaveIdea: el => run(async () => {
    const idea = S.chatExtras?.idea;
    if (!idea?.saved) return;
    const { error } = await sb.from('proposals').delete().eq('id', idea.saved);
    if (error) throw error;
    S.proposals = S.proposals.filter(p => p.id !== idea.saved);
    idea.saved = false;
    toast('Tolta dalla busta');
    paintChat();
  }, el),
  saveIdea: el => run(async () => {
    const idea = S.chatExtras?.idea;
    if (!idea || idea.saved) return;
    const row = { couple_id: S.couple.id, author_id: uid(), kind: idea.kind, body: idea.text.slice(0, 500), intensity: idea.intensity || 1 };
    const { data, error } = await sb.from('proposals').insert(row).select().single();
    if (error) throw error;
    S.proposals.unshift(data);
    idea.saved = data.id;
    const r = el.getBoundingClientRect();
    burst(r.left + r.width / 2, r.top);
    toast('Nella busta segreta ✉');
    paintChat();
  }, el),
  logout: async () => { store.del(`pl_snap_${uid()}`); await sb.auth.signOut({ scope: 'local' }); },
  retryLoad: el => run(async () => { S.loadError = null; render(); await firstLoad(); }, el),
  retryChat: () => { S.chatError = false; S.chat = null; loadChat(); },
  olderChat: el => run(async () => {
    const older = await fetchChat(S.chat.find(m => m.id)?.id);
    const height = document.documentElement.scrollHeight;
    S.chat.unshift(...older); S.chatMore = older.length === PAGE; S.chatSeen = S.chat.length;
    paintChat(false);
    window.scrollTo(0, scrollY + document.documentElement.scrollHeight - height);
  }, el),
  skipOld: el => { mem.set('pl_skip', [...(mem.get('pl_skip') || []), el.dataset.id].slice(-20)); render(); },
  tipOutcome: el => run(async () => {
    const v = Number(el.dataset.v);
    const { error } = await sb.from('daily_tips').update({ outcome: v }).eq('user_id', uid()).eq('day', today());
    if (error) throw error;
    S.tipOutcome = v; saveSnapshot(); render();
    if (v > 0) burst(innerWidth / 2, innerHeight / 2, 14);
  }, el),
  grammar: el => run(async () => {
    const grammar = el.dataset.v || null;
    const { error } = await sb.from('profiles').update({ grammar }).eq('id', uid());
    if (error) throw error;
    S.profile.grammar = grammar; saveSnapshot(); render();
  }, el),
  checkSelene: el => run(async () => {
    const out = document.getElementById('seleneState');
    try {
      const r = await selene('ping');
      out.textContent = !r.key ? 'Selene risponde, ma manca la chiave AI (AI_API_KEY) su Supabase.'
        : !r.database ? 'Selene è aggiornata, il database no: manca l’ultimo file SQL (vedi README).'
        : `Tutto a posto ✓ Selene è alla versione ${r.version} e il database è aggiornato.`;
    } catch (e) { out.textContent = e.status === 400 ? 'Selene risponde, ma è la versione vecchia: va aggiornata su Supabase (vedi README).' : seleneErr(e); }
  }, el),
  insEdit: el => { S.insEdit = Number(el.dataset.id); render(); document.querySelector('[data-form=editNote] textarea')?.focus(); },
  insCancel: () => { S.insEdit = null; render(); },
  resetConfig: () => { localStorage.removeItem('pippilove_config'); location.reload(); },

  introDone: () => {
    mem.set('pl_intro', true);
    burst(innerWidth / 2, innerHeight / 2.4);
    if (location.hash === '#/benvenuti' || !meReady()) location.hash = meReady() ? '#/' : '#/selene';
    else render();
  },
  replayIntro: () => { location.hash = '#/benvenuti'; },

  createCouple: el => run(async () => {
    const { error } = await sb.rpc('create_couple');
    if (error) throw error;
    await refresh();
  }, el),

  shareCode: async () => {
    const text = `Entra in PippiLove con il codice ${S.couple.invite_code} ❤️ ${location.origin + location.pathname}`;
    if (navigator.share) { try { await navigator.share({ text }); } catch {} }
    else { await navigator.clipboard?.writeText(text); toast('Codice copiato'); }
  },

  openEnvelope: el => {
    if (el.classList.contains('open')) return;
    el.classList.add('open');
    haptic(12);
    const r = el.getBoundingClientRect();
    setTimeout(() => burst(r.left + r.width / 2, r.top + r.height / 3), 600);
    setTimeout(() => { markOpened(el.dataset.id); S.justOpened = el.dataset.id; render(); }, 1400);
  },

  ckNext: () => {
    grabCheckinText();
    const d = S.checkinDraft;
    if (S.ckStep === 1 && (!d.mood || !d.energy || !d.stress || !d.desire)) { toast('Tocca un’icona per ognuna delle quattro'); return; }
    S.ckStep = Math.min(2, S.ckStep + 1); S.ckDir = 'in'; render(); window.scrollTo(0, 0);
  },
  ckBack: () => { grabCheckinText(); S.ckStep = Math.max(0, S.ckStep - 1); S.ckDir = 'back'; render(); },
  ck: el => {
    S.checkinDraft[el.dataset.k] = Number(el.dataset.v);
    el.parentElement.querySelectorAll('button').forEach(b => { b.classList.toggle('on', b === el); b.setAttribute('aria-pressed', b === el); });
    haptic(8);
  },
  ckTime: el => {
    S.checkinDraft.time_tonight = el.dataset.v;
    el.parentElement.querySelectorAll('.opt').forEach(b => b.classList.toggle('on', b === el));
  },
  saveCheckin: el => run(async () => {
    grabCheckinText();
    const d = S.checkinDraft;
    const row = {
      user_id: uid(), day: today(), mood: d.mood, energy: d.energy, stress: d.stress, desire: d.desire,
      time_tonight: d.time_tonight || null,
      note: (d.note || '').trim() || null,
      wish: (d.wish || '').trim() || null,
      updated_at: new Date().toISOString(),
    };
    const { data, error } = await sb.from('checkins').upsert(row).select().single();
    if (error) throw error;
    S.checkin = data; S.checkinDraft = null;
    location.hash = '#/';
    refreshTip(false);
  }, el),
  newTip: () => refreshTip(true),

  pick: el => {
    const form = el.closest('form');
    form.querySelector(`input[name="${el.dataset.name}"]`).value = el.dataset.v;
    el.parentElement.querySelectorAll('button').forEach(b => b.classList.toggle('on', b === el));
  },
  star: el => {
    const v = Number(el.dataset.v);
    const form = el.closest('form');
    form.querySelector('input[name=rating]').value = v;
    form.querySelectorAll('[data-stars] button').forEach(b => b.classList.toggle('on', Number(b.dataset.v) <= v));
    haptic(6);
  },

  done: el => run(async () => {
    if (!confirm('Missione fatta? ' + partnerName() + ' potrà scoprirla e votarla.')) return;
    const { error } = await sb.rpc('complete_challenge', { p_id: el.dataset.id });
    if (error) throw error;
    const r = el.getBoundingClientRect();
    burst(r.left + r.width / 2, r.top);
    toast(gender('Bravo ♥', 'Brava ♥', 'Che bello ♥'));
    await loadGame(); render();
  }, el),
  reroll: el => { S.rerollFor = el.dataset.id; render(); },
  cancelReroll: () => { S.rerollFor = null; render(); },

  delAllProposals: el => run(async () => {
    if (!confirm('Svuotare tutta la tua busta segreta?')) return;
    const { error } = await sb.from('proposals').delete().eq('author_id', uid());
    if (error) throw error;
    S.proposals = [];
    render();
  }, el),
  delProposal: el => run(async () => {
    if (!confirm('Eliminare questa proposta?')) return;
    const { error } = await sb.from('proposals').delete().eq('id', el.dataset.id);
    if (error) throw error;
    S.proposals = S.proposals.filter(p => p.id !== el.dataset.id);
    render();
  }, el),

  insShare: el => run(async () => {
    const ins = S.insights.find(i => String(i.id) === el.dataset.id);
    const { error } = await sb.from('insights').update({ shareable: !ins.shareable }).eq('id', ins.id);
    if (error) throw error;
    ins.shareable = !ins.shareable;
    el.classList.toggle('on', ins.shareable); el.setAttribute('aria-checked', ins.shareable);
  }, el),
  insDel: el => run(async () => {
    if (!confirm('Cancellare questo appunto? Selene lo dimenticherà.')) return;
    const { error } = await sb.from('insights').delete().eq('id', el.dataset.id);
    if (error) throw error;
    S.insights = S.insights.filter(i => String(i.id) !== el.dataset.id);
    S.myInsights = S.insights.length;
    render();
  }, el),
  resetChat: el => run(async () => {
    if (!confirm('Cancellare la conversazione con Selene? Gli appunti del tuo ritratto restano finché non li elimini.')) return;
    await selene('interview_reset');
    S.chat = null; S.chatProgress = null; S.chatExtras = null; mem.set('pl_prog', 0);
    location.hash = '#/selene';
  }, el),
};

const forms = {
  resetAll: async f => {
    if (!confirm('Vuoi davvero ricominciare? Selene dimenticherà tutto quello che le hai raccontato. Non si può annullare.')) return false;
    await selene('reset_all', { options: { proposals: f.proposals.checked, checkins: f.checkins.checked, missions: f.missions.checked } });
    Object.assign(S, { chat: null, chatExtras: null, chatProgress: null, insights: null, tip: null, tipOutcome: null, tipCheckedAt: 0 });
    mem.set('pl_prog', 0);
    await loadAll();
    toast('Fatto: si riparte da zero ♥');
    location.hash = '#/selene';
    render();
  },
  setup: async f => {
    store.set('pippilove_config', { url: cleanUrl(f.url.value), key: f.key.value.trim() });
    location.reload();
  },
  login: async f => {
    const { error } = await sb.auth.signInWithPassword({ email: nameToEmail(f.name.value), password: f.password.value });
    if (error) throw error;
  },
  signup: async f => {
    const { data, error } = await sb.auth.signUp({
      email: nameToEmail(f.name.value), password: f.password.value,
      options: { data: { name: f.name.value.trim() } },
    });
    if (error) throw error;
    if (!data.session) toast('Su Supabase va spenta la conferma email (vedi README)', true);
  },
  join: async f => {
    const { error } = await sb.rpc('join_couple', { p_code: f.code.value.trim() });
    if (error) throw error;
    toast('Siete collegati ♥');
    burst(innerWidth / 2, innerHeight / 3);
    await refresh();
  },
  chat: async f => {
    const text = f.msg.value.trim();
    if (!text || S.chatBusy || !S.chat) return false;
    f.msg.value = ''; f.msg.style.height = 'auto';
    sendToSelene(text);
    return false;
  },
  reroll: async (f, form) => {
    const id = form.dataset.id;
    S.rerollFor = null; S.drawing = true; render();
    try {
      await selene('reroll', { challenge_id: id, reason: f.reason.value });
      await loadGame();
    } catch (e) { toast(seleneErr(e), true); }
    finally { S.drawing = false; render(); }
  },
  proposal: async f => {
    const row = { couple_id: S.couple.id, author_id: uid(), kind: f.kind.value, body: f.body.value.trim(), intensity: Number(f.intensity.value) };
    const { data, error } = await sb.from('proposals').insert(row).select().single();
    if (error) throw error;
    S.proposals.unshift(data);
    toast('Nella busta segreta ✉');
    render();
  },
  rate: async (f, form) => {
    const rating = Number(f.rating.value);
    if (!rating) { toast('Scegli da 1 a 5 stelle'); return false; }
    const { error } = await sb.rpc('rate_challenge', { p_id: form.dataset.id, p_rating: rating, p_feedback: f.feedback.value });
    if (error) throw error;
    toast('Grazie ♥');
    await loadGame(); render();
  },
  name: async f => {
    const name = f.name.value.trim();
    const { error } = await sb.from('profiles').update({ display_name: name }).eq('id', uid());
    if (error) throw error;
    S.profile.display_name = name; saveSnapshot();
    toast('Salvato: per accedere usa sempre il nome con cui ti sei registrat' + gender('o', 'a', 'o/a'));
  },
  password: async (f, form) => {
    const { error } = await sb.auth.updateUser({ password: f.password.value });
    if (error) throw error;
    form.reset();
    toast('Password cambiata');
  },
  addNote: async f => {
    const row = { user_id: uid(), topic: f.topic.value, note: f.note.value.trim(), shareable: true, source: 'manuale' };
    const { data, error } = await sb.from('insights').insert(row).select().single();
    if (error) throw error;
    S.insights = [data, ...(S.insights || [])];
    S.myInsights = S.insights.length;
    toast('Aggiunto al tuo ritratto');
    render();
  },
  editNote: async (f, form) => {
    const note = f.note.value.trim();
    const { error } = await sb.from('insights').update({ note }).eq('id', form.dataset.id);
    if (error) throw error;
    S.insights.find(i => String(i.id) === form.dataset.id).note = note;
    S.insEdit = null;
    render();
  },
  safeword: async f => {
    const { error } = await sb.from('couples').update({ safe_word: f.safe.value.trim() || null }).eq('id', S.couple.id);
    if (error) throw error;
    S.couple.safe_word = f.safe.value.trim();
    toast('Salvata');
  },
};

$app.addEventListener('click', e => {
  const el = e.target.closest('[data-act]');
  if (!el || !actions[el.dataset.act]) return;
  if (el.tagName === 'BUTTON' || el.classList.contains('envelope')) e.preventDefault();
  actions[el.dataset.act](el, e);
});
$app.addEventListener('submit', e => {
  const form = e.target.closest('form[data-form]');
  if (!form) return;
  e.preventDefault();
  const btn = form.querySelector('button:not([type=button])');
  // mentre parte, i campi non sono più "bozze": se va male tornano com'erano
  run(async () => {
    form.dataset.sent = '1';
    let ok = false;
    try { ok = (await forms[form.dataset.form](form.elements, form)) !== false; } finally { if (!ok || form.isConnected) delete form.dataset.sent; }
  }, btn);
});
$app.addEventListener('keydown', e => {
  if (e.key === 'Enter' && !e.shiftKey && e.target.matches('.composer textarea') && matchMedia('(hover: hover)').matches) {
    e.preventDefault(); e.target.form.requestSubmit();
  }
  if ((e.key === 'Enter' || e.key === ' ') && e.target.matches('.envelope')) { e.preventDefault(); actions.openEnvelope(e.target); }
});

// ── avvio ────────────────────────────────────────────────────
async function firstLoad() {
  if (!S.loaded) restoreSnapshot();
  render();
  try { await loadAll(); }
  catch (e) {
    console.error(e);
    if (S.loaded) toast(errMsg(e), true); else S.loadError = errMsg(e);
  }
  if (S.loaded) softRender(); else render();
}

async function boot() {
  startSparks();
  const cfg = getConfig();
  if (!cfg) { render(); return; }
  sb = createClient(cfg.url, cfg.key, { auth: { persistSession: true, autoRefreshToken: true } });
  const { data } = await sb.auth.getSession();
  S.session = data.session;
  sb.auth.onAuthStateChange((event, session) => {
    if (event === 'INITIAL_SESSION') return;
    const changed = session?.user?.id !== S.session?.user?.id;
    if (!changed) { S.session = session; return; }
    // nuovo account (anche sullo stesso telefono): si riparte da zero, nulla dell'altra persona resta in memoria
    Object.assign(S, freshState(), { session, authTab: S.authTab });
    loading = null;
    applyMood();
    // fuori da questa funzione: qui dentro Supabase tiene un blocco e le richieste aspetterebbero
    setTimeout(() => session ? firstLoad() : render(), 0);
  });
  if (S.session) await firstLoad(); else render();
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible' || !S.session) return;
    const r = route();
    if (!S.loaded) { firstLoad(); return; }
    if (['/', '/diario', '/proposte'].includes(r)) loadAll().then(softRender).catch(() => {});
    if (r === '/selene' && !S.chatBusy && Date.now() - S.chatAt > 30 * 60000) { S.chat = null; S.chatExtras = null; loadChat(); }
  });
}

// aggiornamenti: l'app parte subito dalla copia sul telefono, la versione nuova si scarica da sola
if ('serviceWorker' in navigator) {
  let had = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!had) { had = true; return; } // prima installazione
    if (document.hidden) { location.reload(); return; }
    toast('C’è una versione nuova · tocca qui per aggiornare');
    clearTimeout(toast.t); toast.locked = true;
    $toast.addEventListener('click', () => location.reload(), { once: true });
  });
  navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).then(reg => {
    document.addEventListener('visibilitychange', () => { if (!document.hidden) reg?.update().catch(() => {}); });
  }).catch(() => {});
}
boot();

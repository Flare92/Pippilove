// Trova il progetto Supabase di PippiLove e aggiorna il database.
// Usa solo SUPABASE_ACCESS_TOKEN. Nei registri (pubblici) non finiscono mai codici o nomi di progetti.
import { readdirSync, readFileSync, appendFileSync } from 'node:fs';

const API = process.env.SUPABASE_API || 'https://api.supabase.com';
const { SUPABASE_ACCESS_TOKEN: TOKEN, SUPABASE_PROJECT_REF = '', AI_API_KEY = '', AI_PROVIDER = '', AI_MODEL = '', GITHUB_OUTPUT, GITHUB_ENV } = process.env;

const stop = msg => { console.log(`::warning title=Supabase non aggiornato::${msg}`); process.exit(0); };
const fail = msg => { console.log(`::error title=Supabase::${msg}`); process.exit(1); };
const out = (file, line) => { if (file) appendFileSync(file, line + '\n'); };

// i server di Supabase ogni tanto hanno un singhiozzo (errori 5xx o linea caduta): si riprova con calma
const PAUSE = Number(process.env.WAIT_MS || 10000);
async function api(path, init = {}) {
  for (let i = 0; ; i++) {
    let res, text = '';
    try {
      res = await fetch(API + path, { ...init, signal: AbortSignal.timeout(90000), headers: { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json' } });
      text = await res.text();
    } catch { res = { ok: false, status: 503 }; }
    if (i < 6 && (res.status >= 500 || res.status === 429)) {
      console.log(`Supabase occupato (${res.status}): riprovo…`);
      await new Promise(ok => setTimeout(ok, PAUSE * (i + 1)));
      continue;
    }
    let body; try { body = JSON.parse(text); } catch { body = text; }
    return { ok: res.ok, status: res.status, body };
  }
}

if (!TOKEN) stop('Manca il segreto SUPABASE_ACCESS_TOKEN (vedi README).');

const list = await api('/v1/projects');
if (list.status === 401 || list.status === 403) fail('SUPABASE_ACCESS_TOKEN non è valido o è scaduto: creane uno nuovo su supabase.com/dashboard/account/tokens e aggiornalo nei segreti di GitHub.');
if (!list.ok || !Array.isArray(list.body)) fail(`Supabase non risponde (${list.status}): rilancia la pubblicazione tra qualche minuto.`);
for (const p of list.body) console.log(`::add-mask::${p.id}`);

let project;
if (SUPABASE_PROJECT_REF.trim()) {
  const ref = SUPABASE_PROJECT_REF.trim().replace(/^https?:\/\//, '').split('.')[0];
  project = list.body.find(p => p.id === ref);
  if (!project) fail('La variabile SUPABASE_PROJECT_REF non corrisponde a nessun progetto di questo account Supabase.');
} else {
  // solo se non ci sono dubbi: mai toccare il database di un altro progetto
  const mine = list.body.filter(p => /pippi/i.test(p.name || ''));
  if (mine.length !== 1) stop(`${mine.length ? 'Ci sono più progetti' : 'Nessun progetto Supabase'} con "pippi" nel nome: imposta su GitHub la variabile SUPABASE_PROJECT_REF (vedi README).`);
  project = mine[0];
}
// in pausa: avviso, non errore (niente mail di fallimento). Appena riattivato: si aspetta che sia pronto
for (let i = 0; project.status !== 'ACTIVE_HEALTHY' && i < 48; i++) {
  if (/^(INACTIVE|PAUSING|PAUSED)$/i.test(project.status || '')) stop('Il progetto Supabase è in pausa (succede dopo una settimana senza uso): aprilo su supabase.com, premi "Resume project" e rilancia la pubblicazione.');
  if (!i) console.log('Il progetto si sta riattivando: aspetto…');
  await new Promise(ok => setTimeout(ok, PAUSE));
  const now = await api(`/v1/projects/${project.id}`);
  if (now.ok && now.body?.status) project = { ...project, status: now.body.status };
}
if (project.status !== 'ACTIVE_HEALTHY') stop('Il progetto Supabase non è ancora pronto: rilancia la pubblicazione tra qualche minuto.');

// tutti i file, in ordine e in un'unica transazione: si possono ripetere senza danni
const dir = new URL('../supabase/migrations/', import.meta.url);
const sql = readdirSync(dir).filter(f => f.endsWith('.sql')).sort().map(f => readFileSync(new URL(f, dir), 'utf8')).join('\n;\n');
const db = await api(`/v1/projects/${project.id}/database/query`, { method: 'POST', body: JSON.stringify({ query: `begin;\n${sql}\n;notify pgrst, 'reload schema';\ncommit;` }) });
if (!db.ok) fail(`Database non aggiornato (${db.status}): ${String(db.body?.message || '').replace(/\s+/g, ' ').slice(0, 300)}`);
console.log('Database aggiornato.');

// la chiave AI già presente su Supabase non si tocca mai
const secrets = await api(`/v1/projects/${project.id}/secrets`);
const have = new Set(Array.isArray(secrets.body) ? secrets.body.map(s => s.name) : []);
const add = [];
if (secrets.ok && !have.has('AI_API_KEY')) {
  if (AI_API_KEY) add.push({ name: 'AI_API_KEY', value: AI_API_KEY }, ...(have.has('AI_PROVIDER') ? [] : [{ name: 'AI_PROVIDER', value: AI_PROVIDER || 'groq' }]));
  else console.log('::warning::Manca la chiave AI: aggiungi il segreto AI_API_KEY (vedi README).');
}
if (AI_MODEL) add.push({ name: 'AI_MODEL', value: AI_MODEL });
if (add.length) {
  const r = await api(`/v1/projects/${project.id}/secrets`, { method: 'POST', body: JSON.stringify(add) });
  if (!r.ok) fail(`Non riesco a salvare la chiave AI su Supabase (${r.status}).`);
  console.log('Impostazioni AI salvate.');
}
out(GITHUB_ENV, `REF=${project.id}`);
out(GITHUB_OUTPUT, 'ok=true');

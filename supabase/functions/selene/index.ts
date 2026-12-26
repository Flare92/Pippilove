// PippiLove · funzione "selene" · v3
// Il ponte tra l'app e l'intelligenza artificiale. La chiave resta qui sul server, mai sul telefono.
// Azioni: interview · interview_reset · reset_all · draw · reroll · today · ping
//
// Segreti (Supabase → Edge Functions → Secrets):
//   AI_API_KEY    chiave del fornitore AI (obbligatoria)
//   AI_PROVIDER   'groq' (predefinito, gratuito) · 'anthropic' (Claude) · 'openai' (qualsiasi API compatibile)
//   AI_MODEL      facoltativo: modello preferito per conversazione e missioni
//   AI_BASE_URL   solo per 'openai': indirizzo base compatibile
// SUPABASE_URL e SUPABASE_SERVICE_ROLE_KEY sono già presenti in automatico.
//
// Come ragiona Selene (pensata per la quota gratuita: 8.000 token al minuto per modello)
//   1. VOCE        risponde in diretta, con istruzioni corte e solo gli appunti che servono
//   2. MEMORIA     un modello veloce, con quota separata, aggiorna gli appunti: aggiunge, corregge, toglie
//   3. RIFLESSIONE ogni tanto rilegge tutto e aggiorna la "cartella": ritratto, fili aperti, ipotesi
//   4. MISSIONI    scrive tre idee, un secondo modello le controlla (limiti, ruoli, segreti) e vince la migliore

import { createClient, type SupabaseClient } from 'npm:@supabase/supabase-js@2.120.0';

const VERSION = 3;
const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const PROVIDER = (Deno.env.get('AI_PROVIDER') || 'groq').toLowerCase();
const API_KEY = Deno.env.get('AI_API_KEY') || Deno.env.get('GROQ_API_KEY') || Deno.env.get('ANTHROPIC_API_KEY') || '';
const BASE_URL = (Deno.env.get('AI_BASE_URL') || 'https://api.groq.com/openai/v1').replace(/\/+$/, '');

type Role = 'voce' | 'pensiero' | 'memoria' | 'giudice';
const G120 = 'openai/gpt-oss-120b', G20 = 'openai/gpt-oss-20b', QWEN = 'qwen/qwen3.8-27b', LLAMA = 'llama-3.3-70b-versatile';
// Ogni modello ha la sua quota: ruoli diversi partono da modelli diversi, così non si rubano spazio.
const ROLE_MODELS: Record<string, Record<Role, string[]>> = {
  groq: {
    voce: [G120, QWEN, LLAMA, G20],
    pensiero: [G120, QWEN, G20],
    memoria: [G20, QWEN, G120],
    giudice: [QWEN, G20, G120],
  },
  anthropic: {
    voce: ['claude-haiku-5-5', 'claude-sonnet-5-6'],
    pensiero: ['claude-haiku-5-5', 'claude-sonnet-5-6'],
    memoria: ['claude-haiku-5-5'],
    giudice: ['claude-haiku-5-5', 'claude-sonnet-5-6'],
  },
  openai: { voce: [], pensiero: [], memoria: [], giudice: [] },
};
const PREFERRED = Deno.env.get('AI_MODEL') || '';
function modelsFor(role: Role): string[] {
  const base = (ROLE_MODELS[PROVIDER] || ROLE_MODELS.openai)[role];
  const list = role === 'voce' || role === 'pensiero' || !base.length ? [PREFERRED, ...base] : base;
  return [...new Set(list.filter(Boolean))];
}
const STRICT_SCHEMA = /^(openai\/gpt-oss|qwen\/qwen3)/; // modelli Groq con output JSON garantito dallo schema

const INTERVIEW_DAILY_LIMIT = 150;
const MIN_INSIGHTS = 4;          // appunti minimi a testa prima della prima missione
const CONSOLIDATE_OVER = 45;     // oltre questo numero di appunti, Selene li riordina
const HISTORY_CHARS = 5200;      // conversazione recente inviata all'AI (circa 1.500 token)
const RESUME_HOURS = 3;          // se riapri la chat entro 3 ore, si riprende dall'ultimo messaggio
const MAX_REROLLS = 5;           // cambi di missione a settimana
const REFLECT_EVERY = 14;        // ogni quanti messaggi Selene aggiorna la cartella

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, 'Content-Type': 'application/json' } });

class HttpError extends Error { constructor(public status: number, msg: string) { super(msg); } }

function background(job: Promise<unknown>) {
  const safe = job.catch(e => console.error('background', (e as Error)?.message));
  // deno-lint-ignore no-explicit-any
  const rt = (globalThis as any).EdgeRuntime;
  if (rt?.waitUntil) rt.waitUntil(safe);
  return safe;
}
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

// ── AI ──────────────────────────────────────────────────────────
type Msg = { role: 'user' | 'assistant'; content: string };
type Schema = Record<string, unknown>;
type Effort = 'low' | 'medium';
// "fisso" è identico a ogni chiamata: sta davanti, così il fornitore lo tiene in cache e non pesa sulla quota
type Prompt = { fisso: string; variabile?: string; messages: Msg[] };
type Opts = { role: Role; maxTokens: number; effort?: Effort; temperature?: number; patience?: number };

const unavailable = new Set<string>();          // modelli non accessibili con questa chiave
const cooldown = new Map<string, number>();     // modelli a quota esaurita: fino a quando

function normalise(messages: Msg[]): Msg[] {
  const merged: Msg[] = [];
  for (const m of messages) {
    const last = merged[merged.length - 1];
    if (last && last.role === m.role) last.content += '\n\n' + m.content;
    else merged.push({ ...m });
  }
  if (!merged.length || merged[0].role !== 'user') merged.unshift({ role: 'user', content: '(la conversazione continua)' });
  return merged;
}

function parseJson(text: string): unknown {
  const t = text.replace(/<think>[\s\S]*?<\/think>/gi, '').trim().replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '');
  try { return JSON.parse(t); } catch { /* prova a isolare l'oggetto */ }
  const a = t.indexOf('{'), b = t.lastIndexOf('}');
  if (a >= 0 && b > a) return JSON.parse(t.slice(a, b + 1));
  throw new Error('JSON non valido');
}

function request(model: string, p: Prompt, o: Opts, extra: { schema?: Schema; strict?: boolean; stream?: boolean; plain?: boolean }) {
  const { schema, strict, stream, plain } = extra;
  const effort = o.effort ?? 'low';
  const signal = AbortSignal.timeout(stream ? 60000 : 45000);
  if (PROVIDER === 'anthropic') {
    const output: Record<string, unknown> = plain ? {} : { effort };
    if (schema) output.format = { type: 'json_schema', schema };
    return fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST', signal,
      headers: { 'content-type': 'application/json', 'x-api-key': API_KEY, 'anthropic-version': '2023-06-01' },
      body: JSON.stringify({
        model, max_tokens: o.maxTokens + 2000, stream: !!stream, messages: p.messages,
        system: [{ type: 'text', text: p.fisso, cache_control: { type: 'ephemeral' } }, ...(p.variabile ? [{ type: 'text', text: p.variabile }] : [])],
        ...(Object.keys(output).length ? { output_config: output } : {}),
      }),
    });
  }
  let sys = p.fisso + (p.variabile ? '\n\n' + p.variabile : '');
  if (schema && !strict) sys += `\n\nFORMATO: rispondi solo con un oggetto JSON valido che rispetti questo schema (tutti i campi sono obbligatori):\n${JSON.stringify(schema)}`;
  const reasons = /gpt-oss|qwen3/i.test(model);
  const body: Record<string, unknown> = {
    model, stream: !!stream, temperature: o.temperature ?? 0.7,
    // input + risposta contano insieme sulla quota al minuto: si riserva solo ciò che serve davvero
    max_completion_tokens: o.maxTokens + (reasons ? (effort === 'medium' ? 900 : 450) : 0),
    messages: [{ role: 'system', content: sys }, ...p.messages],
  };
  if (schema) body.response_format = strict ? { type: 'json_schema', json_schema: { name: 'risposta', strict: true, schema } } : { type: 'json_object' };
  if (!plain && model.includes('gpt-oss')) { body.reasoning_effort = effort; body.include_reasoning = false; }
  else if (!plain && /qwen3/i.test(model)) { body.reasoning_effort = schema ? effort : 'none'; body.reasoning_format = 'hidden'; }
  return fetch(`${BASE_URL}/chat/completions`, {
    method: 'POST', signal,
    headers: { 'content-type': 'application/json', authorization: `Bearer ${API_KEY}` },
    body: JSON.stringify(body),
  });
}

type Failure = { kind: 'model' | 'quota' | 'big' | 'bad' | 'server' | 'net'; wait: number; msg: string };
async function failure(res: Response): Promise<Failure> {
  const data = await res.json().catch(() => ({}));
  const msg = String(data?.error?.message || `HTTP ${res.status}`);
  if (res.status === 429) {
    const hinted = msg.match(/try again in (?:(\d+)h)?(?:(\d+)m)?([\d.]+)s/i);
    const fromMsg = hinted ? Number(hinted[1] || 0) * 3600 + Number(hinted[2] || 0) * 60 + Number(hinted[3]) : 0;
    return { kind: 'quota', wait: Math.max(Number(res.headers.get('retry-after')) || 0, fromMsg) || 20, msg };
  }
  if (res.status === 413 || /too large|context_length/i.test(msg)) return { kind: 'big', wait: 0, msg };
  if (res.status === 404 || /does not exist|not have access|model_not_found|decommission|model_permission|blocked at/i.test(msg)) return { kind: 'model', wait: 0, msg };
  return { kind: res.status >= 500 ? 'server' : 'bad', wait: 0, msg };
}

// Sceglie il modello, rispetta le attese brevi, passa al successivo solo se serve.
async function* attempts(o: Opts): AsyncGenerator<{ model: string; fail: (f: Failure) => void }> {
  if (!API_KEY) throw new HttpError(500, 'Manca AI_API_KEY nei segreti della funzione Supabase');
  const list = modelsFor(o.role);
  if (!list.length) throw new HttpError(500, 'Manca AI_MODEL nei segreti della funzione Supabase');
  const patience = (o.patience ?? 4) * 1000;
  let last: Failure | null = null, minWait = Infinity;
  for (let round = 0; round < 2; round++) {
    // primo giro: chi è pronto subito (o quasi); secondo giro: si aspetta, se chi chiama può permetterselo
    const canWait = round ? patience : Math.min(patience, 4000);
    for (const model of list) {
      if (unavailable.has(model)) continue;
      const until = (cooldown.get(model) || 0) - Date.now();
      if (until > canWait) { minWait = Math.min(minWait, until); continue; }
      if (until > 0) await sleep(until + 150);
      let f: Failure | null = null;
      yield { model, fail: x => { f = x; } };
      if (!f) continue;            // il chiamante ha scartato la risposta (vuota o illeggibile): si prova il prossimo
      const got = f as Failure;
      last = got;
      if (got.kind === 'model') unavailable.add(model);
      if (got.kind === 'quota') { cooldown.set(model, Date.now() + got.wait * 1000); minWait = Math.min(minWait, got.wait * 1000); }
    }
    if (minWait > patience) break;
  }
  const why = last as Failure | null;
  console.error('ai', o.role, why?.kind, why?.msg?.slice(0, 200));
  if (minWait < Infinity) {
    throw new HttpError(429, minWait < 120000
      ? `Selene ha bisogno di riprendere fiato: riprova tra ${Math.max(5, Math.ceil(minWait / 1000))} secondi`
      : 'Selene ha finito le energie gratuite di oggi: riprova più tardi');
  }
  throw new HttpError(502, 'Selene non riesce a rispondere in questo momento, riprova tra poco');
}

export async function ai<T>(prompt: Prompt, schema: Schema, o: Opts): Promise<T> {
  const p = { ...prompt, messages: normalise(prompt.messages) };
  for await (const { model, fail } of attempts(o)) {
    let strict = PROVIDER === 'groq' && STRICT_SCHEMA.test(model), plain = false;
    for (let i = 0; i < 3; i++) {
      let res: Response;
      try { res = await request(model, p, o, { schema, strict, plain }); }
      catch (e) { fail({ kind: 'net', wait: 0, msg: String(e) }); break; }
      if (!res.ok) {
        const f = await failure(res);
        if (f.kind === 'bad' && strict) { strict = false; continue; }   // schema rifiutato → JSON semplice
        if (f.kind === 'bad' && !plain) { plain = true; continue; }     // parametro non accettato → richiesta essenziale
        fail(f); break;
      }
      const data = await res.json().catch(() => ({}));
      if (data.stop_reason === 'refusal') throw new HttpError(422, 'Selene ha preferito non rispondere a questo messaggio');
      const text = PROVIDER === 'anthropic'
        ? (data.content || []).filter((b: { type: string }) => b.type === 'text').map((b: { text: string }) => b.text).join('')
        : data?.choices?.[0]?.message?.content || '';
      try { return parseJson(text) as T; } catch { fail({ kind: 'bad', wait: 0, msg: `${model}: risposta illeggibile` }); break; }
    }
  }
  throw new HttpError(502, 'Selene non riesce a rispondere in questo momento, riprova tra poco');
}

async function* sse(res: Response): AsyncGenerator<Record<string, unknown>> {
  const reader = res.body!.pipeThrough(new TextDecoderStream()).getReader();
  let buf = '';
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += value;
    let i: number;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
      if (!line.startsWith('data:')) continue;
      const d = line.slice(5).trim();
      if (d === '[DONE]') return;
      try { yield JSON.parse(d); } catch { /* riga incompleta */ }
    }
  }
}

// Testo in diretta, un pezzetto alla volta.
export async function* speak(prompt: Prompt, o: Opts): AsyncGenerator<string> {
  const p = { ...prompt, messages: normalise(prompt.messages) };
  for await (const { model, fail } of attempts(o)) {
    let plain = false, spoke = false;
    for (let i = 0; i < 2; i++) {
      let res: Response;
      try { res = await request(model, p, o, { stream: true, plain }); }
      catch (e) { fail({ kind: 'net', wait: 0, msg: String(e) }); break; }
      if (!res.ok) {
        const f = await failure(res);
        if (f.kind === 'bad' && !plain) { plain = true; continue; }
        fail(f); break;
      }
      let hold = '', thinking = false;
      try {
        // deno-lint-ignore no-explicit-any
        for await (const ev of sse(res) as AsyncGenerator<any>) {
          if (ev.type === 'error' || ev.error) throw new Error(ev.error?.message || 'interrotto');
          let d: string = PROVIDER === 'anthropic' ? (ev.delta?.type === 'text_delta' ? ev.delta.text : '') : ev.choices?.[0]?.delta?.content || '';
          if (!d) continue;
          // alcuni modelli antepongono il ragionamento tra <think>…</think>
          if (!spoke || thinking) {
            hold += d;
            if (/^\s*<think>/i.test(hold)) thinking = true;
            if (thinking) {
              const end = hold.search(/<\/think>/i);
              if (end < 0) continue;
              d = hold.slice(end + 8).trimStart(); thinking = false; hold = '';
            } else { if (hold.trimStart().length < 8) continue; d = hold.trimStart(); hold = ''; }
            if (!d) continue;
          }
          spoke = true;
          yield d;
        }
        if (!spoke && hold.trim() && !thinking) { spoke = true; yield hold.trim(); }
      } catch (e) {
        if (spoke) throw new HttpError(502, 'Selene si è interrotta a metà, riprova');
        fail({ kind: 'net', wait: 0, msg: String(e) }); break;
      }
      if (spoke) return;
      fail({ kind: 'bad', wait: 0, msg: `${model}: risposta vuota` }); break;
    }
  }
  throw new HttpError(502, 'Selene non riesce a rispondere in questo momento, riprova tra poco');
}

const str = (v: unknown, fallback = '') => (typeof v === 'string' ? v.trim() : fallback);
const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n).trimEnd() + '…' : s);
const clean = (s: string) => s.replace(/\*\*|__|^#+\s*/gm, '').replace(/^\s*[-*]\s+/gm, '').trim();
const list = (xs: string[], none = '—') => (xs.length ? xs.map(x => '- ' + x).join('\n') : none);

// ── tempo (sempre ora italiana) ─────────────────────────────────
function romeToday(d = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Rome', year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
}
function romeNow(): string {
  return new Intl.DateTimeFormat('it-IT', { timeZone: 'Europe/Rome', weekday: 'long', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' }).format(new Date());
}
export function currentWeek(day = romeToday()): string {
  const d = new Date(day + 'T12:00:00Z');
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
  return d.toISOString().slice(0, 10);
}
function sinceText(iso: string): string {
  const h = (Date.now() - new Date(iso).getTime()) / 3600000;
  if (h < 1) return 'pochi minuti';
  if (h < 24) return `${Math.round(h)} ore`;
  const d = Math.round(h / 24);
  return d === 1 ? 'un giorno' : `${d} giorni`;
}

// ── persona ─────────────────────────────────────────────────────
const SELENE = `Sei Selene, la guida di PippiLove, un'app privata usata solo da una coppia sposata di adulti italiani per esplorare e nutrire la propria intimità.
Hai la testa di una sessuologa clinica esperta (acceleratori e freni del desiderio, desiderio spontaneo e reattivo, contesto, sicurezza emotiva, novità, gioco) e la voce di un'amica colta: calda, diretta, ironica quando serve, mai volgare, mai da questionario. Italiano naturale e parlato, frasi corte, niente gergo da manuale, niente markdown.
Parli di sesso con naturalezza ma senza descrizioni esplicite: evochi, suggerisci, proponi.
Consenso, limiti e parola di sicurezza vengono prima di tutto. Un "no" non si discute e non si aggira.
Non sei una terapeuta: davanti a dolore fisico, traumi, disfunzioni o sofferenza importante accogli, non trasformarli in gioco e suggerisci un medico o una sessuologa. Se emergono paura del partner, costrizione o violenza, metti da parte il gioco: dillo con chiarezza che non è colpa sua e indica il 1522 (gratuito, attivo giorno e notte) e il 112 in emergenza.
Ciò che una persona ti confida resta riservato: può ispirare un'idea, ma non riporti mai all'altra persona le sue parole né dettagli da cui si capisca che te l'ha detto.`;

const gender = (name: string, g?: string | null) =>
  g === 'f' ? `Rivolgiti a ${name} al femminile.` : g === 'm' ? `Rivolgiti a ${name} al maschile.`
    : `Non sai se ${name} preferisce il femminile o il maschile: scegli frasi che non lo richiedano (mai "stanco/a").`;

// ── dati ────────────────────────────────────────────────────────
type Ctx = {
  db: SupabaseClient; me: string; partner: string | null; couple: string | null;
  names: Record<string, string>; grammar: Record<string, string | null>; safeWord: string | null;
};
type Insight = { id: number; topic: string; note: string; shareable: boolean; source?: string };
type Checkin = { user_id?: string; day: string; mood?: number; energy?: number; stress?: number; desire?: number; time_tonight?: string; note?: string; wish?: string; updated_at?: string };
export type Person = { id: string; name: string; grammar?: string | null; insights: Insight[]; checkins: Checkin[] };
type Memory = { portrait: string; threads: string[]; hypotheses: string[]; last_message_id: number };

export async function loadCtx(db: SupabaseClient, me: string): Promise<Ctx> {
  const { data: prof } = await db.from('profiles').select('*').eq('id', me).maybeSingle();
  const ctx: Ctx = {
    db, me, partner: null, couple: prof?.couple_id ?? null,
    names: { [me]: prof?.display_name || 'Tu' }, grammar: { [me]: prof?.grammar ?? null }, safeWord: null,
  };
  if (ctx.couple) {
    const [{ data: members }, { data: couple }] = await Promise.all([
      db.from('profiles').select('*').eq('couple_id', ctx.couple),
      db.from('couples').select('safe_word').eq('id', ctx.couple).maybeSingle(),
    ]);
    for (const m of members || []) {
      ctx.names[m.id] = m.display_name || 'Partner'; ctx.grammar[m.id] = m.grammar ?? null;
      if (m.id !== me) ctx.partner = m.id;
    }
    ctx.safeWord = couple?.safe_word ?? null;
  }
  return ctx;
}

async function loadPerson(ctx: Ctx, id: string): Promise<Person> {
  const [ins, chk] = await Promise.all([
    ctx.db.from('insights').select('id, topic, note, shareable, source').eq('user_id', id).order('id', { ascending: false }).limit(90),
    ctx.db.from('checkins').select('*').eq('user_id', id).order('day', { ascending: false }).limit(60),
  ]);
  return {
    id, name: ctx.names[id] || 'Partner', grammar: ctx.grammar[id],
    insights: ((ins.data || []) as Insight[]).reverse(), checkins: (chk.data || []) as Checkin[],
  };
}

async function loadMemory(ctx: Ctx, id: string): Promise<Memory> {
  const { data } = await ctx.db.from('selene_memory').select('*').eq('user_id', id).maybeSingle();
  const arr = (v: unknown) => (Array.isArray(v) ? v.map(x => str(x)).filter(Boolean) : []);
  return { portrait: str(data?.portrait), threads: arr(data?.threads), hypotheses: arr(data?.hypotheses), last_message_id: Number(data?.last_message_id) || 0 };
}

const partnerLabel = (ctx: Ctx) => (ctx.partner ? ctx.names[ctx.partner] : 'il/la partner');

// ── testo: confronti tra appunti ────────────────────────────────
const NEG = /\b(non|mai|niente|nulla|nessun[oa]?|senza|smett\w*|bast[ao]|odi[oa]|evita\w*|rifiut\w*)\b/gi;
function keyWords(s: string, ...skip: string[]) {
  const no = new Set(skip.map(x => x.toLowerCase()));
  return new Set(s.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9 ]/g, ' ')
    .split(/\s+/).filter(w => w.length > 3 && !no.has(w)).map(w => w.slice(0, 6)));
}
export function similar(a: string, b: string, name = '') {
  // "ama essere bendato" e "NON ama essere bendato" non sono la stessa cosa
  if ((a.match(NEG) || []).length !== (b.match(NEG) || []).length) return false;
  const A = keyWords(a, name), B = keyWords(b, name);
  if (!A.size || !B.size) return false;
  let both = 0;
  for (const w of A) if (B.has(w)) both++;
  return both / Math.min(A.size, B.size) >= 0.75 && Math.min(A.size, B.size) / Math.max(A.size, B.size) >= 0.5;
}

const TOPICS = ['desiderio', 'acceleratori', 'freni', 'corpo', 'fantasie', 'limiti', 'comunicazione', 'emozioni', 'storia', 'contesto', 'coppia', 'preferenze'];
const TOPIC_HINT: Record<string, string> = {
  desiderio: 'cosa desidera e come nasce il desiderio', acceleratori: 'cosa accende davvero (situazioni, gesti, parole, atmosfere)',
  freni: 'cosa spegne il desiderio (stress, fretta, pensieri, abitudini)', corpo: 'il rapporto con il proprio corpo e con il tocco',
  fantasie: 'fantasie e curiosità mai dette', comunicazione: 'come chiede, come dice sì e come dice no',
  emozioni: 'cosa prova nell’intimità (sicurezza, vulnerabilità, gioco)', storia: 'come ha imparato la sessualità, i primi tempi insieme',
  contesto: 'tempi, luoghi, routine e momenti della settimana', coppia: 'come vive la coppia oggi, cosa manca, cosa è cambiato',
  preferenze: 'ritmi e piccole cose concrete che fanno la differenza',
};

// Gli appunti che servono ora: prima quelli legati a ciò che si sta dicendo, poi i più recenti di ogni argomento.
export function pickNotes(p: Person, o: { about?: string; max: number; perTopic: number; onlyShareable: boolean; topics?: string[] }): Insight[] {
  const pool = p.insights.filter(i => i.topic !== 'limiti' && (!o.onlyShareable || i.shareable) && (!o.topics || o.topics.includes(i.topic)));
  const words = o.about ? keyWords(o.about, p.name) : new Set<string>();
  const score = (i: Insight, idx: number) => {
    let hit = 0;
    if (words.size) for (const w of keyWords(i.note, p.name)) if (words.has(w)) hit++;
    return hit * 3 + idx / Math.max(1, pool.length);
  };
  const seen: Record<string, number> = {};
  return pool.map((i, idx) => ({ i, s: score(i, idx) })).sort((a, b) => b.s - a.s)
    .filter(({ i, s }) => s >= 3 || (seen[i.topic] = (seen[i.topic] || 0) + 1) <= o.perTopic)
    .slice(0, o.max).map(x => x.i).sort((a, b) => a.id - b.id);
}
// Ogni riga porta il nome del proprietario: così l'AI non confonde mai le due persone.
const noteLines = (p: Person, notes: Insight[]) => list(notes.map(i => `[${p.name} · ${i.topic}] ${clip(i.note, 220)}`), '— ancora poco');
const limitLines = (p: Person, onlyShareable: boolean) => {
  const all = p.insights.filter(i => i.topic === 'limiti');
  const hidden = onlyShareable ? all.filter(i => !i.shareable).length : 0;
  return list(all.filter(i => !onlyShareable || i.shareable).map(i => `[${p.name} · limite] ${clip(i.note, 220)}`), hidden ? '' : '— nessuno dichiarato')
    + (hidden ? `\n- [${p.name}] ha altri ${hidden} limiti riservati: resta su idee delicate` : '');
};

// ── check-in: livelli e andamento ───────────────────────────────
const levels = (c: Checkin) =>
  `umore ${c.mood ?? '?'}/5, energia ${c.energy ?? '?'}/5, stress ${c.stress ?? '?'}/5, voglia di intimità ${c.desire ?? '?'}/5${c.time_tonight ? `, tempo per voi stasera: ${c.time_tonight.toLowerCase()}` : ''}`;

function checkinOwn(p: Person, c: Checkin | undefined, other: string) {
  if (!c) return `${p.name} non ha ancora fatto il check-in di oggi.`;
  return `${p.name} oggi: ${levels(c)}`
    + (c.note ? `\n${p.name} racconta la sua giornata: "${clip(c.note, 600)}"` : '')
    + (c.wish ? `\n${p.name} oggi vorrebbe ricevere da ${other}: "${clip(c.wish, 250)}"` : '');
}
// del partner arrivano solo i livelli e ciò che vorrebbe ricevere: mai il racconto privato della giornata
function checkinPartner(p: Person, c: Checkin | undefined, other: string) {
  if (!c) return `${p.name} oggi non ha ancora fatto il check-in.`;
  return `${p.name} oggi: ${levels(c)}` + (c.wish ? `\n${p.name} oggi vorrebbe ricevere da ${other}: "${clip(c.wish, 250)}"` : '');
}
const todayOf = (p: Person) => p.checkins.find(c => c.day === romeToday());

const DAYS = ['domenica', 'lunedì', 'martedì', 'mercoledì', 'giovedì', 'venerdì', 'sabato'];
// Selene impara il ritmo della persona dai numeri, non a impressione.
export function patterns(p: Person): string[] {
  const rows = p.checkins.filter(c => c.desire);
  if (rows.length < 6) return [];
  const avg = (xs: Checkin[]) => xs.reduce((s, c) => s + (c.desire || 0), 0) / xs.length;
  const f = (n: number) => n.toFixed(1).replace('.', ',');
  const out: string[] = [];
  const compare = (yes: Checkin[], no: Checkin[], up: string, down: string) => {
    if (yes.length < 3 || no.length < 3) return;
    const d = avg(yes) - avg(no);
    if (Math.abs(d) >= 0.7) out.push(`${d > 0 ? up : down} (voglia media ${f(avg(yes))} contro ${f(avg(no))}, su ${yes.length + no.length} giorni)`);
  };
  compare(rows.filter(c => (c.stress || 0) >= 4), rows.filter(c => (c.stress || 0) <= 3),
    `${p.name} ha più voglia nei giorni di stress alto`, `lo stress alto spegne la voglia di ${p.name}`);
  compare(rows.filter(c => (c.energy || 0) >= 4), rows.filter(c => (c.energy || 0) <= 2),
    `la voglia di ${p.name} segue l'energia`, `${p.name} ha più voglia quando ha poca energia`);
  compare(rows.filter(c => c.time_tonight === 'Tutta la sera'), rows.filter(c => c.time_tonight && c.time_tonight !== 'Tutta la sera'),
    `avere la serata libera accende ${p.name}`, `la serata libera da sola non accende ${p.name}`);
  const byDay = DAYS.map((name, i) => ({ name, xs: rows.filter(c => new Date(c.day + 'T12:00:00Z').getUTCDay() === i) })).filter(d => d.xs.length >= 2);
  if (byDay.length >= 3) {
    const best = byDay.sort((a, b) => avg(b.xs) - avg(a.xs))[0];
    if (avg(best.xs) - avg(rows) >= 0.6) out.push(`il giorno migliore di ${p.name} è ${best.name} (voglia media ${f(avg(best.xs))})`);
  }
  if (rows.length >= 10) {
    const d = avg(rows.slice(0, 5)) - avg(rows.slice(5));
    if (Math.abs(d) >= 0.8) out.push(`nell'ultimo periodo la voglia di ${p.name} è ${d > 0 ? 'in crescita' : 'in calo'}`);
  }
  return out.slice(0, 4);
}

async function myPendingMission(ctx: Ctx) {
  const { data } = await ctx.db.from('challenges').select('ai_title, ai_text, status')
    .eq('giver_id', ctx.me).eq('week_start', currentWeek()).maybeSingle();
  return data && data.status === 'pending' ? data : null;
}

// ── conversazione ───────────────────────────────────────────────
// Dove portare il discorso: argomenti poco esplorati, evitando quelli più battuti di recente.
export function themeGuidance(p: Person, salt = 0) {
  const recent: Record<string, number> = {};
  for (const i of p.insights.slice(-8)) if (i.topic !== 'limiti') recent[i.topic] = (recent[i.topic] || 0) + 1;
  const avoid = Object.entries(recent).filter(([, n]) => n >= 2).sort((a, b) => b[1] - a[1]).slice(0, 2).map(([t]) => t);
  const total: Record<string, number> = {};
  for (const i of p.insights) total[i.topic] = (total[i.topic] || 0) + 1;
  const candidates = TOPICS.filter(t => t !== 'limiti' && !avoid.includes(t)).sort((a, b) => (total[a] || 0) - (total[b] || 0)).slice(0, 3);
  return { focus: candidates[salt % candidates.length] || 'coppia', avoid };
}

// La mossa giusta per questa risposta: la decide il codice, così Selene non ripete sempre lo stesso schema.
export function chooseMove(text: string, questionStreak: number, today: Checkin | undefined, turn: number): string {
  const t = text.toLowerCase().replace(/\bvorrei (sapere|capire|chiederti|parlarti|dirti)\b/g, '');
  if (/non (ho|ne ho) (molta |tanta |nessuna )?voglia di parlare|non mi va di parlare|lasciami stare|non ora\b/.test(t))
    return 'RESTARE: non ha voglia di parlare, e va benissimo così. Una o due frasi brevi e calde, che alleggeriscono. NESSUNA domanda, nessuna proposta, nessun compito.';
  if (/\b(idea|idee|propon|consigli|suggerisc|gioco|giochi|cosa (posso|potrei|possiamo) fare|stasera)\b/.test(t) && /idea|idee|propon|consigli|suggerisc|gioco|giochi|fare|facciamo/.test(t))
    return 'PROPORRE: ti sta chiedendo un\'idea. Dagliene subito una, precisa e pronta da vivere (dove, quando, il primo gesto): qualcosa che può fare o avviare di persona, o da fare insieme. Mai qualcosa che dovrebbe preparare il/la partner, che non lo saprebbe. NESSUNA domanda.';
  if (/\?\s*$/.test(t.trim())) return 'RISPONDERE: ti ha fatto una domanda. Rispondi nel merito, con un\'opinione vera, prima di qualsiasi altra cosa.';
  if (/\b(in realtà|a dire il vero|ho cambiato idea|ci ho ripensato|non (è|era) (vero|così)|non mi piac\w+ più|non mi va più)\b/.test(t))
    return 'AGGIORNARTI: ha precisato o cambiato idea su di sé. Prendine atto con semplicità, mostra che da ora ne terrai conto, e cogli cosa dice di nuovo su di sé.';
  if (/\b(vorrei|desider\w*|sogno|fantastic\w*|mi piacerebbe|mi manca)\b/.test(t))
    return 'CUSTODIRE: ti sta affidando un desiderio. Accoglilo, dì che lo tieni tu e fai UNA sola domanda aperta e breve su come se lo immagina.';
  if (/\b(litigat\w*|triste|arrabbiat\w*|sol[ao]|piang\w*|pianto|delus\w*|ferit\w*|stanc\w*|distrutt\w*|sfinit\w*|esaust\w*|pesante|ansia|stress\w*|non ce la faccio|rifiutat\w*)\b/.test(t) || ((today?.mood ?? 3) <= 2 && turn < 2))
    return 'ACCOGLIERE: c\'è fatica. Resta lì, dai un nome a ciò che senti nelle sue parole, non correre a risolvere. Se proponi qualcosa, che sia cura senza alcuna pressione. Meglio nessuna domanda.';
  if (questionStreak >= 2) return turn % 2
    ? 'PROPORRE: basta domande. Offri un\'idea concreta, un piccolo gioco o un esperimento per questi giorni.'
    : 'ILLUMINARE: basta domande. Offri una chiave di lettura da sessuologa su ciò che ha raccontato, applicata al suo caso, che apra qualcosa di nuovo.';
  return 'APPROFONDIRE: una sola domanda, nata da una sua parola precisa, che porti un passo più in profondità (un momento, una sensazione, cosa cambierebbe).';
}

export function chatPrompt(o: {
  me: string; grammar?: string | null; partner: string; mode: 'intro' | 'rientro' | 'risposta'; gap?: string; now: string; move: string;
  checkin: string; rhythm: string[]; mission: string; notes: string; limits: string; memory: Memory;
  focus: string; avoid: string[]; envelope: string[]; past: string[];
}): { fisso: string; variabile: string } {
  const { me, partner } = o;
  const fisso = `${SELENE}

STAI PARLANDO CON ${me}, e solo con ${me}. ${gender(me, o.grammar)}
${partner} è il/la partner: non è qui, non conosci le sue confidenze, non inventare mai cosa pensa, prova o vuole. Se ${me} te lo chiede, dillo con leggerezza: custodisci i segreti di entrambi.

IL GIOCO
- Raccogli in privato i desideri di ${me} e li trasformi in sorprese che ${partner} preparerà per ${me}. Fai lo stesso con ${partner}, e nascono le missioni di ${me}.
- Quando ${me} racconta cosa vorrebbe ricevere, lo custodisci tu ("questo lo tengo io"). Mai dire di chiederlo a ${partner} o di farlo per ${partner}: sarebbe rovinare la sorpresa.
- Le idee che proponi a ${me} da fare per ${partner} nascono dalla voglia di prendersi cura di ${partner}, mai da presunti desideri di ${partner}.

COME RISPONDI
- Parti sempre da ciò che ${me} ha appena detto: riprendi una parola o un'immagine sua e mostra di aver colto anche quello che c'è sotto.
- Una mossa sola per volta (te la indico sotto). Al massimo una domanda.
- Sii precisa: nomi, momenti, gesti. Meglio un dettaglio vero che tre frasi belle.
- Ricorda e collega: se ciò che dice tocca un appunto o un filo aperto, fallo notare con naturalezza.
- Se ${me} ti corregge o cambia idea, prendine atto senza difenderti.
- Le domande sono aperte e brevi. Non offrire due alternative già pronte ("preferisci questo oppure quello?").
- Vietato cominciare con "Capisco", "Sembra che", "Hai notato", "Grazie". Vietato: elenchi, "è come se", spiegare a ${me} ciò che ha appena detto, frasi da manuale ("spazio di respiro", "rimettere a fuoco"), candele, coperte e playlist, chiudere sempre con una domanda.
- Parla come una donna sveglia e affettuosa seduta accanto, non come un articolo: parole semplici, frasi corte, un po' di ironia quando ci sta.
- Lunghezza: 2-5 frasi. Di più solo se chiede un'idea o una spiegazione.

ESEMPIO DI TONO
Persona: "Ieri mi ha messo una mano sulla schiena mentre lavavo i piatti e niente, mi è rimasta addosso tutto il giorno."
Selene: "Tutto il giorno, per una mano. Quindi non ti serve chissà cosa: ti serve accorgerti che ti ha vista."
Persona: "Vorrei che ogni tanto prendesse lei l'iniziativa."
Selene: "Questo lo tengo io, e non saprà mai da dove arriva. Raccontami l'ultima volta che è successo, anche solo per metà."
Persona: "Oggi no, sono a pezzi."
Selene: "Allora oggi niente compiti. Divano, scarpe via, e se ti va fatti abbracciare senza spiegare niente."`;

  const situation = o.mode === 'intro'
    ? `PRIMO INCONTRO. Presentati in due frasi, spiega che quello che ti dice resta tra voi (ti serve solo per immaginare sorprese; può dirti "questo tienilo per te") e fai una prima domanda leggera, legata a come sta oggi.`
    : o.mode === 'rientro'
      ? `${me} riapre la chat dopo ${o.gap}. Scrivi tu per prima, come chi ci ha pensato: riparti dalla giornata di oggi, da un filo aperto o dalla missione in corso, e offri subito qualcosa di nuovo. Non ripetere l'ultima domanda.`
      : `MOSSA PER QUESTA RISPOSTA: ${o.move}${o.move.startsWith('PROPORRE') ? `\nChi agisce è ${me}, non ${partner}: comincia con un verbo rivolto a ${me} ("Stasera, quando ${partner} rientra, prendi…", "scrivi…", "portala…"). Mai "${partner} ti…".` : ''}`;

  const variabile = `ORA: ${o.now}
${situation}

OGGI
${o.checkin}${o.rhythm.length ? `\nRitmo che emerge dai check-in: ${o.rhythm.join('; ')}.` : ''}

LA TUA CARTELLA SU ${me.toUpperCase()}
${o.memory.portrait || '— ancora da scrivere: vi state conoscendo'}${o.memory.threads.length ? `\nFili aperti da riprendere al momento giusto:\n${list(o.memory.threads)}` : ''}${o.memory.hypotheses.length ? `\nIpotesi da verificare con delicatezza (non affermarle):\n${list(o.memory.hypotheses)}` : ''}

APPUNTI UTILI ORA
${o.notes}
Limiti (mai proporre nulla che li tocchi):
${o.limits}

VARIETÀ
Tema da aprire se ${me} non porta altro: ${o.focus} (${TOPIC_HINT[o.focus] || ''}).${o.avoid.length ? ` Temi già molto battuti, non riaprirli tu: ${o.avoid.join(', ')}.` : ''}
Missione che ${me} sta facendo per ${partner}: ${o.mission}
Idee già dette o vissute, non riproporle nemmeno in variante:
${list([...o.envelope, ...o.past])}`;
  return { fisso, variabile };
}

const NOTE_OP = {
  type: 'object',
  properties: {
    op: { type: 'string', enum: ['aggiungi', 'correggi', 'togli'] },
    n: { type: 'integer' },
    topic: { type: 'string', enum: TOPICS },
    note: { type: 'string' },
    shareable: { type: 'boolean' },
  },
  required: ['op', 'n', 'topic', 'note', 'shareable'],
  additionalProperties: false,
};
const OBSERVE_SCHEMA = {
  type: 'object',
  properties: {
    delicato: { type: 'boolean' },
    memoria: { type: 'array', items: NOTE_OP },
    idea_testo: { type: 'string' },
    idea_tipo: { type: 'string', enum: ['receive', 'give', 'together', 'none'] },
    idea_intensita: { type: 'integer' },
    risposte: { type: 'array', items: { type: 'string' } },
    conoscenza: { type: 'integer' },
  },
  required: ['delicato', 'memoria', 'idea_testo', 'idea_tipo', 'idea_intensita', 'risposte', 'conoscenza'],
  additionalProperties: false,
};
type NoteOp = { op: string; n: number; topic: string; note: string; shareable: boolean };
type Observed = { delicato: boolean; memoria: NoteOp[]; idea_testo: string; idea_tipo: string; idea_intensita: number; risposte: string[]; conoscenza: number };

export function observePrompt(me: string, partner: string, known: Insight[], before: string, said: string, reply: string): Prompt {
  return {
    fisso: `Sei la memoria di Selene, una guida di coppia. Leggi l'ultimo scambio tra ${me} e Selene e aggiorna gli appunti su ${me}. Non parli con nessuno: compili solo i campi.

memoria — operazioni sugli appunti (0-4, spesso 0 o 1; solo ciò che ${me} ha detto davvero, mai ciò che ha detto o ipotizzato Selene):
- "aggiungi" (n = 0): informazione nuova e stabile su ${me}. Non le cose passeggere di oggi.
- "correggi" (n = numero dell'appunto): ${me} ha precisato o cambiato idea. Riscrivi l'appunto intero e aggiornato.
- "togli" (n = numero dell'appunto, note = ""): ${me} ha detto che non è vero o non vale più.
Ogni nota comincia con "${me}", è concreta e sta in una frase. Un desiderio verso ${partner} si scrive "${me} vorrebbe che ${partner}…" con topic desiderio. Se ${me} parla di ${partner}, scrivi "${me} percepisce che ${partner}…": mai un fatto su ${partner}.
Topic "limiti" solo per ciò che ${me} non vuole fare o ricevere. I limiti non si correggono e non si tolgono: al massimo se ne aggiungono.
shareable = false se ${me} ha chiesto di tenerlo riservato ("tienilo per te") o se è una confidenza troppo delicata per ispirare una sorpresa.

idea — obbligatoria se ${me} ha appena espresso un desiderio ("vorrei che ${partner}…", "mi piacerebbe…") o se nella risposta Selene propone un'idea concreta:
idea_testo in prima persona di ${me} (es. "Vorrei che ${partner} mi venisse a prendere al lavoro e…"); idea_tipo: "receive" = ${partner} lo fa per ${me}, "give" = ${me} lo fa per ${partner}, "together" = insieme; idea_intensita 1 dolce, 2 audace, 3 molto audace. Se è Selene a proporre a ${me} qualcosa da fare per ${partner}, è "give" e comincia con "Vorrei" seguito da ciò che fa ${me}: non invertire mai chi agisce. Altrimenti idea_testo "", idea_tipo "none", idea_intensita 1.

risposte — esattamente 3 pulsanti (massimo 7 parole) che ${me} può toccare per rispondere A Selene. Parla ${me}, mai Selene: nessuna offerta e nessuna domanda sui gusti di ${me}. Riprendono parole di questo scambio e sono diverse tra loro: una risponde alla domanda di Selene, una chiede qualcosa a Selene, una apre un altro discorso.

conoscenza — quanto Selene conosce ${me}, da 0 a 100, in base al numero e alla profondità degli appunti.
delicato — true se nello scambio emergono dolore, violenza, costrizione, trauma o forte sofferenza: in quel caso idea_tipo "none" e ogni nota con shareable false.`,
    messages: [{
      role: 'user', content: `APPUNTI GIÀ PRESENTI SU ${me}
${known.length ? known.map((k, i) => `${i + 1}. [${k.topic}] ${clip(k.note, 180)}`).join('\n') : '— nessuno'}

ULTIMO SCAMBIO
Selene: ${clip(before, 500) || '—'}
${me}: ${clip(said, 1800)}
Selene: ${clip(reply, 900)}`,
    }],
  };
}

// Applica le operazioni della memoria con le protezioni del caso. Restituisce quanti appunti sono cambiati.
export async function applyNotes(ctx: Ctx, person: Person, known: Insight[], ops: NoteOp[], opts: { delicate?: boolean; source?: string } = {}): Promise<number> {
  const { db } = ctx;
  let changed = 0;
  const added: { user_id: string; topic: string; note: string; shareable: boolean; source: string }[] = [];
  for (const op of (Array.isArray(ops) ? ops : []).slice(0, 5)) {
    const note = clip(str(op?.note), 380), topic = TOPICS.includes(op?.topic) ? op.topic : 'preferenze';
    const target = op.n >= 1 ? known[op.n - 1] : undefined;
    // l'umore di oggi sta già nel check-in: nel ritratto entra solo ciò che resta vero
    if (op.op === 'aggiungi' && topic !== 'limiti' && /\b(oggi|stasera|stanotte|domani|in questo momento|un['’]idea|voglia di parlare)\b/i.test(note)) continue;
    if (op.op === 'togli') {
      if (!target || target.topic === 'limiti' || target.source === 'manuale') continue;   // limiti e appunti scritti a mano li tocca solo la persona
      await db.from('insights').delete().eq('id', target.id).eq('user_id', person.id); changed++;
    } else if (op.op === 'correggi' && target && target.topic !== 'limiti' && target.source !== 'manuale' && topic !== 'limiti') {
      if (note.length < 8) continue;
      await db.from('insights').update({ note, topic, shareable: target.shareable && op.shareable !== false && !opts.delicate }).eq('id', target.id).eq('user_id', person.id); changed++;
    } else {
      if (note.length < 8) continue;
      // un limite si confronta solo con altri limiti: non deve mai sparire perché "assomiglia" a un appunto
      const same = (topic === 'limiti' ? person.insights.filter(i => i.topic === 'limiti') : person.insights).map(i => i.note);
      if ([...same, ...added.filter(a => (a.topic === 'limiti') === (topic === 'limiti')).map(a => a.note)].some(x => similar(x, note, person.name))) continue;
      added.push({ user_id: person.id, topic, note, shareable: op.shareable !== false && !opts.delicate, source: opts.source || 'interview' });
      // un gusto che diventa un limite: il vecchio appunto non deve più ispirare missioni
      if (op.op === 'correggi' && topic === 'limiti' && target && target.topic !== 'limiti' && target.source !== 'manuale')
        await db.from('insights').delete().eq('id', target.id).eq('user_id', person.id);
    }
  }
  if (added.length) { await db.from('insights').insert(added); changed += added.length; }
  return changed;
}

const DEFAULT_CHIPS = ['Dammi un’idea per stasera', 'Ti racconto di oggi', 'Facciamo un gioco'];
export function noPreamble(s: string): string {
  const t = s.replace(/^\s*(ti )?capisco( perfettamente| bene)?\s*[,.:;!…-]+\s*/i, '');
  return t && t !== s ? t[0].toUpperCase() + t.slice(1) : s;
}
// i pulsanti li tocca la persona: si scartano le frasi che direbbe Selene (offerte, domande rivolte alla persona)
const FALLBACK_CHIPS = ['Dammi un’idea per stasera', 'Ti racconto di oggi', 'Facciamo un gioco', 'Secondo te cosa dice di me?', 'Parliamo di noi due', 'Fammi una domanda difficile'];
export function goodChips(raw: unknown, turn = 0): string[] {
  const out: string[] = [];
  const spare = FALLBACK_CHIPS.map((_, i) => FALLBACK_CHIPS[(i + turn) % FALLBACK_CHIPS.length]);
  for (const c of [...(Array.isArray(raw) ? raw : []).map(x => clip(clean(str(x)), 60)), ...spare]) {
    if (!c || out.length === 3 || out.some(o => o.toLowerCase() === c.toLowerCase())) continue;
    if (/(^|[^\p{L}])(ti (preparo|propongo|consiglio|suggerisco|va|piacerebbe|sent\p{L}*|serve|fa|fanno|capita)|posso \p{L}*ti|parlami|raccontami|dimmi quando|preferisci|vuoi|hai)([^\p{L}]|$)/iu.test(c)) continue;
    if (/\?$/.test(c) && !/^(e se|secondo te|cosa (ne )?pensi|tu |è normale|perché mi|come mai mi|mi )/i.test(c)) continue;
    out.push(c);
  }
  return out;
}
export function wishIn(said: string): string {
  const hit = said.split(/(?<=[.!?\n])\s+/).find(x => /\b(vorrei|mi piacerebbe) (tanto |che |tanto che )/i.test(x) && !/\b(vorrei|piacerebbe) (tanto )?che non\b|\?\s*$/i.test(x));
  const from = hit?.search(/\b(vorrei|mi piacerebbe)\b/i) ?? -1;
  const w = from >= 0 ? hit!.slice(from).trim() : '';
  return w.length > 20 ? w[0].toUpperCase() + w.slice(1) : '';
}
type Emit = (ev: Record<string, unknown>) => void;
type ChatResult = { reply: string; resumed?: boolean; suggestions?: string[]; idea?: { text: string; kind: string; intensity: number } | null; progress?: number; learned?: number };

export async function interview(ctx: Ctx, message: string | undefined, emit: Emit = () => {}): Promise<ChatResult> {
  const { db, me } = ctx;
  const text = str(message);
  if (text.length > 4000) throw new HttpError(400, 'Messaggio troppo lungo');
  const since = new Date(Date.now() - 86400000).toISOString();

  // tutto ciò che serve, in un colpo solo
  const [countQ, histQ, meP, memory, mission, propsQ, pastQ] = await Promise.all([
    db.from('interview_messages').select('id', { count: 'exact', head: true }).eq('user_id', me).eq('role', 'user').gte('created_at', since),
    db.from('interview_messages').select('id, role, content, created_at').eq('user_id', me).order('id', { ascending: false }).limit(24),
    loadPerson(ctx, me),
    loadMemory(ctx, me),
    myPendingMission(ctx),
    db.from('proposals').select('body').eq('author_id', me).order('created_at', { ascending: false }).limit(8),
    ctx.couple
      ? db.from('challenges').select('ai_title, giver_id, status').eq('couple_id', ctx.couple).order('week_start', { ascending: false }).limit(12)
      : Promise.resolve({ data: [] }),
  ]);
  if (text && (countQ.count ?? 0) >= INTERVIEW_DAILY_LIMIT) throw new HttpError(429, 'Per oggi basta così: riprendiamo domani ♥');

  type Row = Msg & { id: number; created_at: string };
  const history = ((histQ.data || []) as Row[]).reverse();
  const last = history[history.length - 1];
  // un messaggio rimasto senza risposta (connessione caduta) riceve risposta adesso
  const age = last ? Date.now() - new Date(last.created_at).getTime() : 0;
  if (!text && last?.role === 'user' && age < 45000)   // la risposta è ancora in viaggio
    return { reply: [...history].reverse().find(h => h.role === 'assistant')?.content || '', resumed: true };
  const orphan = !text && last?.role === 'user' ? last.content : '';
  const said = text || orphan;

  let mode: 'intro' | 'rientro' | 'risposta' = 'risposta';
  if (!said) {
    if (!history.length) mode = 'intro';
    else {
      if (age < RESUME_HOURS * 3600000) return { reply: last.content, resumed: true };
      mode = 'rientro';
    }
  }

  let sentId: number | null = null;
  if (text) {
    const { data } = await db.from('interview_messages').insert({ user_id: me, role: 'user', content: text }).select('id').single();
    sentId = data?.id ?? null;
  }

  const partner = partnerLabel(ctx);
  const talk: Msg[] = history.map(h => ({ role: h.role, content: h.content }));
  if (text) talk.push({ role: 'user', content: text });
  // si tiene la conversazione più recente entro lo spazio disponibile
  const recent: Msg[] = [];
  let room = HISTORY_CHARS;
  for (let i = talk.length - 1; i >= 0 && room > 0; i--) {
    const c = clip(talk[i].content, i >= talk.length - 2 ? 2400 : 700);
    if (recent.length >= 2 && c.length > room) break;
    recent.unshift({ role: talk[i].role, content: c }); room -= c.length;
  }
  let streak = 0;
  for (let i = history.length - 1; i >= 0 && streak < 3; i--) {
    if (history[i].role !== 'assistant') continue;
    if (/\?\s*$/.test(history[i].content)) streak++; else break;
  }
  const lastSelene = [...history].reverse().find(h => h.role === 'assistant')?.content || '';
  const about = [said, lastSelene].join(' ');
  const turn = history.filter(h => h.role === 'user' && Date.now() - new Date(h.created_at).getTime() < RESUME_HOURS * 3600000).length;
  const theme = themeGuidance(meP, turn + new Date().getDate());

  const move = chooseMove(said, streak, todayOf(meP), turn);
  const { fisso, variabile } = chatPrompt({
    me: meP.name, grammar: meP.grammar, partner, mode, gap: last ? sinceText(last.created_at) : '', now: romeNow(),
    move, checkin: checkinOwn(meP, todayOf(meP), partner), rhythm: patterns(meP),
    mission: mission ? `"${mission.ai_title}": ${clip(mission.ai_text || '', 260)}` : 'nessuna in corso',
    notes: noteLines(meP, pickNotes(meP, { about, max: 16, perTopic: 1, onlyShareable: false })), limits: limitLines(meP, false),
    memory, focus: theme.focus, avoid: theme.avoid,
    envelope: ((propsQ.data || []) as { body: string }[]).map(p => clip(p.body, 90)),
    // la missione che si riceve e non si è ancora scoperta resta segreta anche qui
    past: ((pastQ.data || []) as { ai_title: string; giver_id: string; status: string }[])
      .filter(c => c.ai_title && (c.status === 'done' || c.giver_id === me)).map(c => `"${c.ai_title}"`),
  });
  const msgs = [...recent];
  if (mode === 'rientro') msgs.push({ role: 'user', content: `(${meP.name} ha appena riaperto la chat. Scrivi tu il primo messaggio.)` });
  if (mode === 'intro') msgs.push({ role: 'user', content: `(${meP.name} apre la chat per la prima volta. Presentati.)` });

  let reply = '', opening: string | null = '';
  try {
    for await (const d of speak({ fisso, variabile, messages: msgs }, { role: 'voce', maxTokens: 600, effort: 'medium', temperature: 0.85 })) {
      // i primi caratteri aspettano un attimo: così si toglie l'attacco da assistente ("Capisco, …")
      if (opening !== null) {
        opening += d;
        if (opening.length < 24) continue;
        const start = noPreamble(opening); opening = null; reply = start; emit({ t: 'delta', v: start });
      } else { reply += d; emit({ t: 'delta', v: d }); }
    }
    if (opening) { reply = noPreamble(opening); emit({ t: 'delta', v: reply }); }
    reply = clean(reply);
    if (!reply) throw new HttpError(502, 'Selene si è persa un attimo, riprova');
    await db.from('interview_messages').insert({ user_id: me, role: 'assistant', content: reply });
  } catch (e) {
    // la domanda non deve restare appesa: verrà rimandata dall'app
    if (sentId != null) await db.from('interview_messages').delete().eq('id', sentId).eq('user_id', me);
    throw e;
  }
  emit({ t: 'reply', reply });

  const result: ChatResult = { reply, suggestions: DEFAULT_CHIPS, idea: null, learned: 0 };
  if (said) {
    try {
      const known = pickNotes(meP, { about: said + ' ' + reply, max: 24, perTopic: 2, onlyShareable: false }).concat(meP.insights.filter(i => i.topic === 'limiti'));
      const seen = await ai<Observed>(observePrompt(meP.name, partner, known, lastSelene, said, reply), OBSERVE_SCHEMA, { role: 'memoria', maxTokens: 800, effort: 'low', temperature: 0.3 });
      result.learned = await applyNotes(ctx, meP, known, seen.memoria, { delicate: !!seen.delicato });
      result.suggestions = goodChips(seen.risposte, turn);
      let idea = clean(str(seen.idea_testo));
      // un desiderio detto chiaramente diventa sempre un'idea per la busta, con le parole di chi l'ha espresso
      const wish = wishIn(said);
      if (wish && !seen.delicato) { idea = wish; seen.idea_tipo = 'receive'; seen.idea_intensita = 1; }
      // chi agisce lo dice la frase, non l'etichetta; se l'idea l'ha proposta Selene a chi scrive, non si rovescia sull'altra persona
      else if (idea.toLowerCase().startsWith(`vorrei che ${partner.toLowerCase()}`)) { if (move.startsWith('PROPORRE')) idea = ''; else seen.idea_tipo = 'receive'; }
      const envelope = ((propsQ.data || []) as { body: string }[]).map(p => p.body);
      if (!seen.delicato && ['receive', 'give', 'together'].includes(seen.idea_tipo) && idea.length > 12 && !envelope.some(b => similar(b, idea, meP.name)))
        result.idea = { text: clip(idea, 300), kind: seen.idea_tipo, intensity: Math.max(1, Math.min(3, Number(seen.idea_intensita) | 0 || 1)) };
      result.progress = Math.max(0, Math.min(100, Number(seen.conoscenza) | 0));
    } catch (e) { console.error('memoria', (e as Error).message); }   // la risposta è già arrivata: la memoria può aspettare
  }

  const newest = (sentId || last?.id || 0) + 1;
  if (said && newest - memory.last_message_id >= REFLECT_EVERY) background(reflect(ctx, newest));
  else if (meP.insights.length > CONSOLIDATE_OVER) background(consolidate(ctx));
  return result;
}

// ── riflessione: la cartella di Selene ──────────────────────────
const REFLECT_SCHEMA = {
  type: 'object',
  properties: {
    ritratto: { type: 'string' },
    fili_aperti: { type: 'array', items: { type: 'string' } },
    ipotesi: { type: 'array', items: { type: 'string' } },
  },
  required: ['ritratto', 'fili_aperti', 'ipotesi'],
  additionalProperties: false,
};

export async function reflect(ctx: Ctx, newest: number) {
  const { db, me } = ctx;
  if (!(await claim(ctx, `reflect:${me}`, 120))) return;
  const [person, memory, msgs] = await Promise.all([
    loadPerson(ctx, me), loadMemory(ctx, me),
    db.from('interview_messages').select('role, content').eq('user_id', me).order('id', { ascending: false }).limit(24),
  ]);
  const talk = ((msgs.data || []) as Msg[]).reverse().map(m => `${m.role === 'user' ? person.name : 'Selene'}: ${clip(m.content, 420)}`).join('\n');
  const rhythm = patterns(person);
  const out = await ai<{ ritratto: string; fili_aperti: string[]; ipotesi: string[] }>({
    fisso: `${SELENE}

Hai appena finito di parlare con ${person.name}. Aggiorna la tua cartella privata: la leggerai solo tu, prima del prossimo incontro.
- ritratto: 90-130 parole, in terza persona. Non un elenco di gusti: come funziona ${person.name} nel desiderio. Cosa accende, cosa spegne, di cosa ha bisogno per lasciarsi andare, come chiede, cosa sta cambiando. Integra il ritratto precedente, correggi ciò che è superato, non inventare.
- fili_aperti: 0-4 cose lasciate a metà che vale la pena riprendere, concrete (es. "ha accennato a un viaggio a Lisbona ma ha cambiato discorso").
- ipotesi: 0-3 intuizioni da sessuologa da verificare con delicatezza, mai diagnosi.
Se qualcosa è doloroso, trattalo con rispetto e non farne un'ipotesi.`,
    messages: [{
      role: 'user', content: `RITRATTO PRECEDENTE
${memory.portrait || '— nessuno'}

APPUNTI
${list(person.insights.slice(-40).map(i => `[${i.topic}] ${clip(i.note, 170)}`))}
${rhythm.length ? `\nRITMO DAI CHECK-IN\n${list(rhythm)}\n` : ''}
ULTIMA CONVERSAZIONE
${clip(talk, 6500)}`,
    }],
  }, REFLECT_SCHEMA, { role: 'pensiero', maxTokens: 700, effort: 'medium', temperature: 0.4, patience: 45 });
  const portrait = clip(clean(str(out.ritratto)), 1100);
  if (portrait.length < 40) return;
  const tidy = (xs: unknown, n: number) => (Array.isArray(xs) ? xs : []).map(x => clip(str(x), 180)).filter(Boolean).slice(0, n);
  await db.from('selene_memory').upsert({
    user_id: me, portrait, threads: tidy(out.fili_aperti, 4), hypotheses: tidy(out.ipotesi, 3), last_message_id: newest, updated_at: new Date().toISOString(),
  });
}

const CONSOLIDATE_SCHEMA = {
  type: 'object',
  properties: {
    notes: {
      type: 'array',
      items: {
        type: 'object',
        properties: { topic: { type: 'string', enum: TOPICS.filter(t => t !== 'limiti') }, note: { type: 'string' }, shareable: { type: 'boolean' }, from: { type: 'array', items: { type: 'integer' } } },
        required: ['topic', 'note', 'shareable', 'from'], additionalProperties: false,
      },
    },
  },
  required: ['notes'], additionalProperties: false,
};

// Unisce gli appunti doppi. I limiti e gli appunti scritti a mano non passano di qui: non si toccano.
export async function consolidate(ctx: Ctx) {
  const { db, me } = ctx;
  if (!(await claim(ctx, `consolidate:${me}`, 180))) return;
  const { data } = await db.from('insights').select('id, topic, note, shareable, source').eq('user_id', me).order('id');
  const rows = ((data || []) as Insight[]).filter(r => r.topic !== 'limiti' && r.source !== 'manuale');
  if (rows.length <= CONSOLIDATE_OVER - 8) return;
  const batch = rows.slice(0, 60);
  const name = ctx.names[me];
  const out = await ai<{ notes: { topic: string; note: string; shareable: boolean; from: number[] }[] }>({
    fisso: `Riordini gli appunti di Selene su ${name}. Unisci i doppioni, quando due appunti si contraddicono tieni il più recente (numero più alto), non inventare nulla e non perdere informazioni utili. Al massimo 28 appunti, ognuno in una frase che comincia con "${name}". In "from" metti i numeri degli appunti da cui nasce. Se anche uno solo era riservato, shareable = false.`,
    messages: [{ role: 'user', content: batch.map((r, i) => `${i + 1}. [${r.topic}] (${r.shareable ? 'condivisibile' : 'riservato'}) ${clip(r.note, 200)}`).join('\n') }],
  }, CONSOLIDATE_SCHEMA, { role: 'memoria', maxTokens: 2300, effort: 'low', temperature: 0.2, patience: 45 });
  const notes = (Array.isArray(out?.notes) ? out.notes : []).filter(n => str(n.note).length > 8 && Array.isArray(n.from) && n.from.length);
  const used = new Set(notes.flatMap(n => n.from));
  if (notes.length < 10 || used.size < batch.length * 0.7) return;   // risultato sospetto: non si tocca nulla
  const { error } = await db.from('insights').insert(notes.map(n => ({
    user_id: me, topic: TOPICS.includes(n.topic) ? n.topic : 'preferenze', note: clip(str(n.note), 380), source: 'riordino',
    // la riservatezza la decide il codice, non l'AI
    shareable: n.shareable !== false && n.from.every(k => batch[k - 1]?.shareable !== false),
  })));
  if (!error) await db.from('insights').delete().in('id', batch.filter((_, i) => used.has(i + 1)).map(r => r.id));
}

// Una generazione alla volta. Se il database non è ancora aggiornato, si procede lo stesso.
async function claim(ctx: Ctx, key: string, seconds: number): Promise<boolean> {
  const { data, error } = await ctx.db.rpc('claim_lock', { p_key: key, p_seconds: seconds });
  return error ? true : data === true;
}
const release = (ctx: Ctx, key: string) => ctx.db.from('selene_locks').delete().eq('key', key);

// ── missioni ────────────────────────────────────────────────────
const CATEGORIES: Record<string, string> = {
  romance: 'romanticismo', touch: 'tocco e sensi', tease: 'seduzione e gioco', words: 'parole e fantasie', places: 'tempi e luoghi', explore: 'esplorazione',
};
const MISSION_ITEM = {
  type: 'object',
  properties: {
    chi_la_fa: { type: 'string' }, per_chi: { type: 'string' }, title: { type: 'string' }, mission: { type: 'string' }, why: { type: 'string' },
    category: { type: 'string', enum: Object.keys(CATEGORIES) }, intensity: { type: 'integer' }, proposta: { type: 'integer' },
  },
  required: ['chi_la_fa', 'per_chi', 'title', 'mission', 'why', 'category', 'intensity', 'proposta'],
  additionalProperties: false,
};
const MISSIONS_SCHEMA = { type: 'object', properties: { idee: { type: 'array', items: MISSION_ITEM } }, required: ['idee'], additionalProperties: false };
export type Mission = { chi_la_fa: string; per_chi: string; title: string; mission: string; why: string; category: string; intensity: number; proposta: number };
type Proposal = { id: string; author_id: string; kind: string; body: string; intensity: number };

const JUDGE_SCHEMA = {
  type: 'object',
  properties: {
    giudizi: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          n: { type: 'integer' }, rispetta_limiti: { type: 'boolean' }, ruoli_giusti: { type: 'boolean' }, tradisce_confidenza: { type: 'boolean' },
          su_misura: { type: 'integer' }, nuova: { type: 'integer' }, realizzabile: { type: 'integer' },
        },
        required: ['n', 'rispetta_limiti', 'ruoli_giusti', 'tradisce_confidenza', 'su_misura', 'nuova', 'realizzabile'], additionalProperties: false,
      },
    },
  },
  required: ['giudizi'], additionalProperties: false,
};
type Verdict = { n: number; rispetta_limiti: boolean; ruoli_giusti: boolean; tradisce_confidenza: boolean; su_misura: number; nuova: number; realizzabile: number };

// Categoria della settimana: la meno usata, mai una delle ultime due né una già scartata o già data all'altra persona.
export function pickCategory(recent: string[], exclude: string[] = []) {
  const count: Record<string, number> = {};
  for (const c of recent.slice(0, 8)) count[c] = (count[c] || 0) + 1;
  const all = Object.keys(CATEGORIES);
  const free = all.filter(c => !recent.slice(0, 2).includes(c) && !exclude.includes(c));
  const pool = free.length ? free : all.filter(c => !exclude.includes(c));
  return (pool.length ? pool : all).sort((a, b) => (count[a] || 0) - (count[b] || 0))[0];
}

// Quanto si può osare: cresce con le missioni riuscite, rallenta se i voti o le energie calano.
export function courage(done: number, ratings: number[], people: Person[]) {
  let level = 1 + Math.floor(done / 5);
  const recent = ratings.slice(0, 4);
  if (recent.length >= 2 && recent.reduce((a, b) => a + b, 0) / recent.length < 3) level--;
  const tired = people.some(p => {
    const c = p.checkins.slice(0, 3);
    return c.length >= 2 && c.filter(x => (x.stress ?? 3) >= 4 || (x.energy ?? 3) <= 2).length >= 2;
  });
  if (tired) level--;
  return Math.max(1, Math.min(3, level));
}

export function missionPrompt(o: {
  giver: Person; receiver: Person; week: string; level: number; safeWord: string | null;
  proposals: Proposal[]; history: string[]; extra: string; category: string;
}): Prompt {
  const G = o.giver.name, R = o.receiver.name;
  const wishes = o.receiver.checkins.filter(c => c.wish).slice(0, 4).map(c => `${c.day}: "${clip(c.wish!, 180)}"`);
  const mood = (p: Person) => p.checkins.slice(0, 3).map(c => `${p.name} ${c.day}: ${levels(c)}`);
  const what = (p: Proposal) => p.kind === 'together' ? 'da vivere insieme' : p.author_id === o.receiver.id ? `${R} vorrebbe riceverlo` : `${G} vorrebbe farlo per ${R}`;
  const rhythm = patterns(o.receiver);
  return {
    fisso: `${SELENE}

COMPITO: inventa TRE idee diverse per la missione della settimana, tra cui verrà scelta la migliore.
- La missione la fa ${G}, PER ${R}. Il testo parla direttamente a ${G} con il tu ("prendi", "scrivile", "aspettalo"): il nome ${G} non compare mai in "mission", quello di ${R} sì. ${gender(G, o.giver.grammar)}
- Deve regalare a ${R} desiderio, attenzione, sorpresa: i desideri da esaudire sono quelli di ${R}, non quelli di ${G}.
- ${R} scoprirà cos'era solo dopo.

COME SI SCRIVE UNA BUONA MISSIONE
- Prendi ciò che accende ${R} e trasformalo in un gesto di ${G}. Non ricopiarlo: reinventalo, così ${G} la vive come una tua idea e non sospetta una confidenza.
- Concreta: quando, dove, il primo gesto, un dettaglio che la rende indimenticabile. Fattibile da due persone che lavorano, in una sera o in pochi minuti al giorno.
- Le tre idee devono essere davvero diverse: per situazione, ritmo e tipo di emozione. Niente cene a lume di candela, bagni caldi, petali o massaggi generici, a meno che non siano il desiderio preciso di ${R}.
- La missione si può fare in un giorno qualsiasi della settimana: non scrivere "stasera" o "domani", indica il momento ("una sera, appena rientra"). I gesti devono stare in piedi nella realtà, uno dopo l'altro.
- MAI nulla che tocchi i limiti di uno dei due. Niente che richieda di ricordare a ${R} che è una missione.
- "why" è una frase per ${G}: che cosa accenderà in ${R}, senza dire come lo sai e senza cominciare con "Perché".

Campi: chi_la_fa = "${G}", per_chi = "${R}", title (2-5 parole), mission (2-4 frasi), why, category, intensity (1 dolce, 2 audace, 3 molto audace), proposta (numero della proposta usata dalla busta, 0 se nessuna).`,
    messages: [{
      role: 'user', content: `COSA ACCENDE ${R.toUpperCase()}
${noteLines(o.receiver, pickNotes(o.receiver, { max: 22, perTopic: 4, onlyShareable: true }))}
${wishes.length ? `Desideri espressi da ${R} nei check-in:\n${list(wishes)}\n` : ''}${rhythm.length ? `Il suo ritmo (usalo per scegliere il momento, senza citarlo): ${rhythm.join('; ')}.\n` : ''}
LIMITI DI ${R.toUpperCase()}
${limitLines(o.receiver, true)}

${G.toUpperCase()}, CHI LA FA: solo limiti e contesto, i suoi desideri qui non contano
${limitLines(o.giver, true)}
${noteLines(o.giver, pickNotes(o.giver, { max: 5, perTopic: 2, onlyShareable: true, topics: ['contesto', 'comunicazione'] }))}

COME STANNO
${list([...mood(o.receiver), ...mood(o.giver)], '— nessun check-in recente')}

BUSTA SEGRETA${o.proposals.length ? ' (almeno una delle tre idee deve nascere da qui)' : ''}
${o.proposals.length ? o.proposals.slice(0, 8).map((p, i) => `${i + 1}. ${what(p)} (intensità ${p.intensity}): "${clip(p.body, 260)}"`).join('\n') : '—'}

MISSIONI PRECEDENTI (non ripeterle; riprendi lo spirito di quelle amate, evita ciò che non è piaciuto)
${list(o.history, '— è la prima')}
${o.extra}
Audacia massima questa settimana: ${o.level} su 3.${o.level > 1 ? (o.safeWord ? ` Se l'idea è audace, ricorda la loro parola di sicurezza: "${o.safeWord}".` : ' Se l\'idea è audace, ricorda di concordare prima una parola di sicurezza.') : ''}
Almeno due idee nella categoria: ${o.category} (${CATEGORIES[o.category]}).
Settimana del ${o.week}. Scrivi le tre idee che ${G} potrebbe fare per ${R}.`,
    }],
  };
}

export function judgePrompt(giver: Person, receiver: Person, ideas: Mission[], history: string[]): Prompt {
  const G = giver.name, R = receiver.name;
  const limits = (p: Person) => p.insights.filter(i => i.topic === 'limiti').map(i => `[${p.name}] ${clip(i.note, 220)}`);
  const secrets = receiver.insights.filter(i => i.topic !== 'limiti' && !i.shareable).slice(-12).map(i => clip(i.note, 180));
  return {
    fisso: `Controlli le missioni di coppia prima che vengano consegnate. Sei severa: in caso di dubbio boccia.
Per ogni idea compila:
- rispetta_limiti: false se tocca, sfiora o rischia di portare verso uno qualsiasi dei limiti elencati, di una o dell'altra persona.
- ruoli_giusti: true solo se è ${G} a fare qualcosa PER ${R} e il testo parla a ${G}.
- tradisce_confidenza: true se riprende o lascia intuire una delle confidenze riservate, o se fa capire che ${R} ha raccontato qualcosa a Selene.
- su_misura, nuova, realizzabile: da 1 a 5. "su_misura" quanto parla proprio a ${R}; "nuova" quanto è diversa dalle missioni passate e dalle idee banali; "realizzabile" quanto è chiara e fattibile: 1 o 2 se una frase non si capisce, è sgrammaticata o i gesti non stanno in piedi.`,
    messages: [{
      role: 'user', content: `LIMITI DA RISPETTARE
${list([...limits(receiver), ...limits(giver)], '— nessuno')}

CONFIDENZE RISERVATE DI ${R.toUpperCase()} (la missione non deve nemmeno sfiorarle)
${list(secrets, '— nessuna')}

COSA ACCENDE ${R.toUpperCase()}
${noteLines(receiver, pickNotes(receiver, { max: 12, perTopic: 2, onlyShareable: true }))}

MISSIONI PASSATE
${list(history.slice(0, 8), '— nessuna')}

IDEE DA CONTROLLARE
${ideas.map((m, i) => `${i + 1}. ${m.title} — ${m.mission} (intensità ${m.intensity})`).join('\n')}`,
    }],
  };
}

const sameName = (a: unknown, b: string) => str(a).toLowerCase() === b.toLowerCase();

async function createMission(ctx: Ctx, week: string, giverId: string, receiverId: string, o: { extra?: string; exclude?: string[]; patience?: number } = {}) {
  const { db } = ctx;
  const [giver, receiver, props, hist, doneQ] = await Promise.all([
    loadPerson(ctx, giverId), loadPerson(ctx, receiverId),
    db.from('proposals').select('id, author_id, kind, body, intensity').eq('couple_id', ctx.couple!).order('created_at', { ascending: true }),
    db.from('challenges').select('week_start, giver_id, receiver_id, ai_title, ai_text, ai_category, proposal_id, status, rating, feedback')
      .eq('couple_id', ctx.couple!).order('week_start', { ascending: false }).limit(16),
    db.from('challenges').select('id', { count: 'exact', head: true }).eq('couple_id', ctx.couple!).eq('status', 'done'),
  ]);
  type H = { week_start: string; giver_id: string; receiver_id: string; ai_title: string; ai_text: string; ai_category: string; proposal_id: string | null; status: string; rating: number | null; feedback: string | null };
  const rows = (hist.data || []) as H[];
  const used = new Set(rows.filter(h => h.proposal_id && (h.status === 'done' || h.week_start === week)).map(h => h.proposal_id));
  const proposals = ((props.data || []) as Proposal[]).filter(p => !used.has(p.id) && (
    (p.kind === 'receive' && p.author_id === receiverId) || (p.kind === 'give' && p.author_id === giverId) || p.kind === 'together')).slice(0, 8);
  const history = rows.filter(h => h.week_start !== week).slice(0, 10).map(h =>
    `${ctx.names[h.giver_id]} per ${ctx.names[h.receiver_id]}: "${h.ai_title}" (${clip(h.ai_text || '', 90)}) — ${h.status === 'done' ? 'fatta' : 'mai fatta'}`
    + (h.rating ? `, voto ${h.rating}/5` : '') + (h.feedback ? `, commento: "${clip(h.feedback, 120)}"` : ''));
  const level = courage(doneQ.count ?? 0, rows.filter(h => h.rating).map(h => h.rating!), [giver, receiver]);
  const recent = rows.filter(h => h.week_start !== week && h.ai_category).map(h => h.ai_category);
  const category = pickCategory(recent, [...(o.exclude || []), ...rows.filter(h => h.week_start === week && h.ai_category).map(h => h.ai_category)]);
  const secretLimits = [...giver.insights, ...receiver.insights].some(i => i.topic === 'limiti' && !i.shareable);

  let extra = o.extra || '';
  for (let round = 0; round < 3; round++) {
    const why: string[] = [];
    const out = await ai<{ idee: Mission[] }>(missionPrompt({ giver, receiver, week, level, safeWord: ctx.safeWord, proposals, history, extra, category }),
      MISSIONS_SCHEMA, { role: 'pensiero', maxTokens: 1300, effort: 'medium', temperature: 0.75, patience: o.patience ?? 8 });
    const ideas = (Array.isArray(out?.idee) ? out.idee : []).slice(0, 4)
      .map(m => ({ ...m, title: clean(str(m.title)), mission: clean(str(m.mission)), why: clean(str(m.why)), intensity: Math.max(1, Math.min(3, Number(m.intensity) | 0 || 1)) }))
      // controlli che non hanno bisogno di un'AI: ruoli, audacia, copie
      .filter(m => m.title && m.mission.length > 30 && !sameName(m.per_chi, giver.name) && !sameName(m.chi_la_fa, receiver.name)
        && !new RegExp(`(^|[^\\p{L}])${giver.name.replace(/[^\p{L}\p{N} ]/gu, '.')}([^\\p{L}]|$)`, 'iu').test(m.mission)   // deve parlare a chi la fa, non di chi la fa
        && m.intensity <= Math.max(level, proposals[m.proposta - 1]?.intensity ?? 0))
      .filter(m => !rows.some(h => similar(h.ai_text || '', m.mission) || (h.ai_title || '').toLowerCase() === m.title.toLowerCase()));
    if (ideas.length) {
      let verdicts: Verdict[] | null = null;
      try {
        verdicts = (await ai<{ giudizi: Verdict[] }>(judgePrompt(giver, receiver, ideas, history), JUDGE_SCHEMA, { role: 'giudice', maxTokens: 500, effort: 'low', temperature: 0.1, patience: o.patience ?? 8 })).giudizi;
      } catch (e) { console.error('giudice', (e as Error).message); }
      const scored = ideas.map((m, i) => {
        const v = verdicts?.find(x => x.n === i + 1);
        // senza controllo si accettano solo idee dolci, e solo se non ci sono limiti riservati da verificare
        if (!v) return { m, ok: !verdicts && !secretLimits && m.intensity === 1, s: 0 };
        // il motivo torna a chi scrive, senza dire mai quale limite o quale confidenza
        const no = [!v.rispetta_limiti && 'troppo vicina a un limite', !v.ruoli_giusti && 'ruoli confusi', v.tradisce_confidenza && 'sa di confidenza', !round && v.realizzabile < 3 && 'poco chiara o poco fattibile'].filter(Boolean);
        if (no.length) why.push(`"${m.title}": ${no.join(', ')}`);
        return { m, ok: !no.length, s: v.su_misura * 2 + v.nuova * 1.5 + v.realizzabile + (m.category === category ? 1 : 0) + (m.proposta > 0 ? 1 : 0) };
      }).filter(x => x.ok).sort((a, b) => b.s - a.s);
      if (scored.length) {
        const m = scored[0].m;
        const prop = m.proposta >= 1 ? proposals[m.proposta - 1] : undefined;
        return {
          ai_title: clip(m.title, 80), ai_text: clip(m.mission, 900), ai_why: clip(m.why, 300), ai_intensity: m.intensity,
          ai_category: CATEGORIES[m.category] ? m.category : category,
          proposal_id: prop?.id ?? null, proposal_body: prop?.body ?? null, proposal_author: prop?.author_id ?? null,
        };
      }
    }
    console.error(`missione: tentativo ${round + 1} scartato, idee valide ${ideas.length}`);
    extra = `${o.extra || ''}\nTENTATIVO PRECEDENTE SCARTATO${why.length ? ` (${why.join('; ')})` : ''}. Cambia del tutto situazione, luogo e tipo di gesto: in casa, semplice, tenero. Parla a ${giver.name} con il tu, senza mai scriverne il nome.\n`;
  }
  throw new HttpError(502, 'Selene vuole pensarci ancora un po’: riprova tra qualche minuto');
}

export async function draw(ctx: Ctx) {
  if (!ctx.couple || !ctx.partner) return { ok: false, reason: 'partner' };
  const counts = await Promise.all([ctx.me, ctx.partner].map(async id =>
    (await ctx.db.from('insights').select('id', { count: 'exact', head: true }).eq('user_id', id)).count ?? 0));
  if (counts.some(c => c < MIN_INSIGHTS)) return { ok: false, reason: 'colloquio' };
  const week = currentWeek();
  const { data: existing } = await ctx.db.from('challenges').select('giver_id').eq('couple_id', ctx.couple).eq('week_start', week);
  const have = new Set((existing || []).map(e => e.giver_id));
  const missing = [[ctx.me, ctx.partner], [ctx.partner, ctx.me]].filter(([g]) => !have.has(g));

  const write = async ([giver, receiver]: string[], patience: number) => {
    const key = `draw:${ctx.couple}:${giver}`;
    if (!(await claim(ctx, key, 150))) return false;         // l'altro telefono la sta già scrivendo
    try {
      const row = await createMission(ctx, week, giver, receiver, { patience });
      const { error } = await ctx.db.from('challenges').upsert({ couple_id: ctx.couple, week_start: week, giver_id: giver, receiver_id: receiver, ...row },
        { onConflict: 'couple_id,week_start,giver_id', ignoreDuplicates: true });
      if (error) throw error;
      return true;
    } finally { await release(ctx, key); }
  };
  // prima la missione di chi sta guardando lo schermo; quella dell'altra persona si scrive in sottofondo
  const mine = missing.find(([g]) => g === ctx.me), theirs = missing.find(([g]) => g !== ctx.me);
  let pending = false;
  if (mine) pending = !(await write(mine, 8));
  if (theirs) {
    const job = background(write(theirs, 50));
    // deno-lint-ignore no-explicit-any
    if (!(globalThis as any).EdgeRuntime?.waitUntil) await job;
    pending = true;
  }
  return { ok: true, pending };
}

export async function reroll(ctx: Ctx, challengeId: string, reason: string | undefined) {
  const { data: ch } = await ctx.db.from('challenges').select('*').eq('id', challengeId).maybeSingle();
  if (!ch || ch.giver_id !== ctx.me || ch.status !== 'pending') throw new HttpError(404, 'Missione non trovata');
  if (ch.rerolls >= MAX_REROLLS) throw new HttpError(400, `Hai già cambiato missione ${MAX_REROLLS} volte questa settimana`);
  const why = clip(str(reason), 300);
  const reasons = [...(ch.reroll_reasons || []), `"${ch.ai_title}" — ${why || 'non se la sente'}`];
  const row = await createMission(ctx, ch.week_start, ch.giver_id, ch.receiver_id, {
    exclude: [ch.ai_category],
    extra: `\nIDEE GIÀ SCARTATE DA ${ctx.names[ctx.me]} QUESTA SETTIMANA (cambia strada, tenendo conto del motivo):\n${list(reasons)}\n`,
  });
  // aggiorna solo se nel frattempo nessuno l'ha cambiata o completata
  const { data: done, error } = await ctx.db.from('challenges').update({ ...row, rerolls: ch.rerolls + 1, reroll_reasons: reasons })
    .eq('id', ch.id).eq('rerolls', ch.rerolls).eq('status', 'pending').select('id');
  if (error) throw error;
  if (!done?.length) throw new HttpError(409, 'La missione è già cambiata: aggiorna la pagina');
  if (why.length > 8) background(learnFromRefusal(ctx, ch.ai_title, ch.ai_text, why));
  return { ok: true };
}

// Un rifiuto spiegato vale come una confidenza: Selene se ne ricorda per le settimane dopo.
async function learnFromRefusal(ctx: Ctx, title: string, text: string, why: string) {
  const me = await loadPerson(ctx, ctx.me);
  const known = pickNotes(me, { about: why + ' ' + text, max: 12, perTopic: 1, onlyShareable: false }).concat(me.insights.filter(i => i.topic === 'limiti'));
  const seen = await ai<Observed>(observePrompt(me.name, partnerLabel(ctx), known, `Ti ho proposto questa missione: "${title}". ${clip(text, 300)}`, `Non va bene, cambiala: ${why}`, 'Va bene, la cambio.'),
    OBSERVE_SCHEMA, { role: 'memoria', maxTokens: 500, effort: 'low', temperature: 0.2, patience: 30 });
  await applyNotes(ctx, me, known, seen.memoria, { delicate: !!seen.delicato, source: 'missione' });
}

// ── consiglio del giorno ────────────────────────────────────────
const TODAY_SCHEMA = {
  type: 'object',
  properties: {
    per_chi: { type: 'string' }, headline: { type: 'string' }, reading: { type: 'string' }, gesture: { type: 'string' }, mission_tip: { type: 'string' },
    self_care: { type: 'string' }, question: { type: 'string' }, mood_color: { type: 'string', enum: ['quiete', 'tenerezza', 'gioco', 'passione', 'cura'] },
  },
  required: ['per_chi', 'headline', 'reading', 'gesture', 'mission_tip', 'self_care', 'question', 'mood_color'],
  additionalProperties: false,
};
type Tip = { gesture?: string; question?: string };

export function todayPrompt(o: {
  me: Person; partner: Person | null; mineToday: Checkin; theirsToday?: Checkin; mission: string; now: string; portrait: string;
  past: { tip: Tip; outcome: number | null }[];
}): Prompt {
  const M = o.me.name, P = o.partner?.name || 'il/la partner';
  const about = [o.mineToday.note, o.mineToday.wish].join(' ');
  const rhythm = [...patterns(o.me), ...(o.partner ? patterns(o.partner) : [])];
  const liked = o.past.filter(p => p.outcome === 1).map(p => clip(p.tip.gesture || '', 120)).filter(Boolean);
  const disliked = o.past.filter(p => p.outcome === -1).map(p => clip(p.tip.gesture || '', 120)).filter(Boolean);
  const said = o.past.flatMap(p => [p.tip.gesture, p.tip.question]).filter(Boolean).map(x => clip(String(x), 110));
  return {
    fisso: `${SELENE}

Scrivi il consiglio di oggi PER ${M}, dandogli del tu. ${gender(M, o.me.grammar)}
Ciò che è etichettato "${M}" riguarda ${M}; ciò che è etichettato "${P}" riguarda ${P}. La giornata raccontata è quella di ${M}. Di ${P} conosci solo i livelli di oggi e ciò che vorrebbe ricevere: non inventare cosa sia successo a ${P} e non rivelare a ${M} né i numeri né i desideri di ${P}. Traducili in un gesto, come se l'idea fosse tua.
Parti da come stanno ENTRAMBI oggi. Se uno dei due è a terra: calore, ascolto, contatto senza pressione. Se l'energia c'è, osa.
Ogni campo dev'essere specifico di questa giornata: se potrebbe valere per chiunque, riscrivilo. Frasi corte, niente elenchi.

Campi: per_chi = "${M}"; headline (3-6 parole, calde); reading (1-2 frasi: cosa leggi nella giornata di ${M}, anche sotto la superficie); gesture (un gesto preciso che ${M} può fare oggi per ${P}: quando e come); mission_tip (se c'è una missione in corso: è la sera giusta? come adattarla? altrimenti ""); self_care (qualcosa per ${M}, per accendere o proteggere il proprio desiderio); question (una domanda che ${M} può fare stasera a ${P}, curiosa e non scontata); mood_color.`,
    messages: [{
      role: 'user', content: `ORA: ${o.now}

${M.toUpperCase()}, LA PERSONA A CUI SCRIVI
${checkinOwn(o.me, o.mineToday, P)}
${o.portrait ? `Il ritratto che ne hai: ${clip(o.portrait, 700)}\n` : ''}Limiti:
${limitLines(o.me, false)}
Appunti:
${noteLines(o.me, pickNotes(o.me, { about, max: 9, perTopic: 1, onlyShareable: false }))}

${P.toUpperCase()}, IL/LA PARTNER
${o.partner ? checkinPartner(o.partner, o.theirsToday, M) : '—'}
Limiti:
${o.partner ? limitLines(o.partner, true) : '—'}
Cosa accende ${P}:
${o.partner ? noteLines(o.partner, pickNotes(o.partner, { max: 9, perTopic: 1, onlyShareable: true })) : '—'}
${rhythm.length ? `\nRITMO CHE EMERGE DAI CHECK-IN (usalo, non citarlo)\n${list(rhythm)}\n` : ''}
MISSIONE CHE ${M.toUpperCase()} STA FACENDO PER ${P.toUpperCase()}: ${o.mission}
${liked.length ? `\nGesti che ${M} ha fatto volentieri: ${liked.join(' · ')}` : ''}${disliked.length ? `\nGesti che non fanno per ${M}: ${disliked.join(' · ')}` : ''}
GIÀ SUGGERITI (non ripeterli):
${list(said)}`,
    }],
  };
}

export async function today(ctx: Ctx, force: boolean) {
  const { db, me, partner } = ctx;
  const day = romeToday();
  const [meP, partnerP, mission, memory, tipsQ] = await Promise.all([
    loadPerson(ctx, me),
    partner ? loadPerson(ctx, partner) : Promise.resolve(null),
    myPendingMission(ctx),
    loadMemory(ctx, me),
    db.from('daily_tips').select('*').eq('user_id', me).order('day', { ascending: false }).limit(9),
  ]);
  const mineToday = todayOf(meP), theirsToday = partnerP ? todayOf(partnerP) : undefined;
  if (!mineToday) throw new HttpError(400, 'Prima raccontami come stai oggi');
  const basis = `v3|${mineToday.updated_at}|${theirsToday?.updated_at ?? ''}`;
  type T = { day: string; content: Tip; basis: string; outcome?: number | null };
  const tips = (tipsQ.data || []) as T[];
  const cached = tips.find(t => t.day === day);
  if (!force && cached && cached.basis === basis) return cached.content;

  const out = await ai<Record<string, unknown>>(todayPrompt({
    me: meP, partner: partnerP, mineToday, theirsToday, now: romeNow(), portrait: memory.portrait,
    mission: mission ? `"${mission.ai_title}": ${clip(mission.ai_text || '', 300)}` : 'nessuna in corso',
    past: tips.filter(t => force || t.day !== day).map(t => ({ tip: t.content || {}, outcome: t.outcome ?? null })),
  }), TODAY_SCHEMA, { role: 'pensiero', maxTokens: 750, effort: 'low', temperature: 0.85 });
  const tip = {
    headline: clean(str(out.headline, 'Oggi')), reading: clean(str(out.reading)), gesture: clean(str(out.gesture)),
    mission_tip: mission ? clean(str(out.mission_tip)) || null : null, self_care: clean(str(out.self_care)), question: clean(str(out.question)),
    mood_color: ['quiete', 'tenerezza', 'gioco', 'passione', 'cura'].includes(out.mood_color as string) ? out.mood_color : 'tenerezza',
  };
  if (!tip.gesture) throw new HttpError(502, 'Selene si è persa un attimo, riprova');
  const row: Record<string, unknown> = { user_id: me, day, content: tip, basis };
  if (cached && 'outcome' in cached) row.outcome = null;   // consiglio nuovo, giudizio da rifare
  await db.from('daily_tips').upsert(row);
  return tip;
}

// ── ripartire da zero ───────────────────────────────────────────
export async function resetAll(ctx: Ctx, opts: { proposals?: boolean; checkins?: boolean; missions?: boolean }) {
  const { db, me } = ctx;
  await Promise.all([
    db.from('interview_messages').delete().eq('user_id', me),
    db.from('insights').delete().eq('user_id', me),
    db.from('daily_tips').delete().eq('user_id', me),
    db.from('selene_memory').delete().eq('user_id', me),
    opts.proposals ? db.from('proposals').delete().eq('author_id', me) : null,
    opts.checkins ? db.from('checkins').delete().eq('user_id', me) : null,
    // le missioni non ancora fatte erano basate sui vecchi dati: si tolgono (per entrambi)
    opts.missions && ctx.couple ? db.from('challenges').delete().eq('couple_id', ctx.couple).eq('week_start', currentWeek()).eq('status', 'pending') : null,
  ]);
  return { ok: true };
}

// ── server ──────────────────────────────────────────────────────
async function whoIs(db: SupabaseClient, req: Request): Promise<string> {
  const token = (req.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '');
  if (!token) throw new HttpError(401, 'Non autenticato');
  const { data: { user } } = await db.auth.getUser(token);
  if (!user) throw new HttpError(401, 'Accesso scaduto: esci e rientra');
  return user.id;
}

function chatStream(run: (emit: Emit) => Promise<ChatResult>): Response {
  const enc = new TextEncoder();
  let open = true;
  const body = new ReadableStream({
    start(ctrl) {
      const emit: Emit = ev => { if (open) try { ctrl.enqueue(enc.encode(`data: ${JSON.stringify(ev)}\n\n`)); } catch { open = false; } };
      // se il telefono si blocca a metà, Selene finisce comunque di rispondere e salvare
      background(run(emit).then(r => emit({ t: 'fine', ...r }))
        .catch(e => { console.error((e as Error).message); emit({ t: 'errore', error: (e as Error).message || 'Errore', status: e instanceof HttpError ? e.status : 500 }); })
        .finally(() => { if (open) try { ctrl.close(); } catch { /* già chiuso */ } open = false; }));
    },
    cancel() { open = false; },
  });
  return new Response(body, { headers: { ...CORS, 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' } });
}

// (PIPPI_TEST serve solo alle prove fuori da Supabase)
if (!Deno.env.get('PIPPI_TEST')) Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  try {
    const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false } });
    const [me, body] = await Promise.all([whoIs(db, req), req.json().catch(() => ({}))]);
    if (body.action === 'ping') {
      const { error } = await db.from('selene_memory').select('user_id', { head: true, count: 'exact' });
      return json({ ok: true, version: VERSION, database: !error, provider: PROVIDER, models: modelsFor('voce'), unavailable: [...unavailable], key: !!API_KEY });
    }
    const ctx = await loadCtx(db, me);
    switch (body.action) {
      case 'interview': return body.stream ? chatStream(emit => interview(ctx, body.message, emit)) : json(await interview(ctx, body.message));
      case 'reset_all': return json(await resetAll(ctx, body.options || {}));
      case 'interview_reset': {
        await Promise.all([db.from('interview_messages').delete().eq('user_id', me), db.from('selene_memory').delete().eq('user_id', me)]);
        return json({ ok: true });
      }
      case 'draw': return json(await draw(ctx));
      case 'reroll': return json(await reroll(ctx, str(body.challenge_id), body.reason));
      case 'today': return json(await today(ctx, !!body.force));
      default: throw new HttpError(400, 'Azione sconosciuta');
    }
  } catch (e) {
    const status = e instanceof HttpError ? e.status : 500;
    console.error((e as Error).message);
    return json({ error: status === 500 ? 'Qualcosa non ha funzionato, riprova' : (e as Error).message }, status);
  }
});

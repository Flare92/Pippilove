// Prove automatiche di Selene: database e AI finti, personaggi inventati.
// deno run --allow-env --allow-read --allow-net tests/selene.test.ts
// deno-lint-ignore-file no-explicit-any
Deno.env.set('PIPPI_TEST', '1');
Deno.env.set('AI_API_KEY', 'test');
Deno.env.set('AI_PROVIDER', 'groq');
Deno.env.delete('AI_MODEL');
const mod = await import('../supabase/functions/selene/index.ts');

type Row = Record<string, any>;
const T: Record<string, Row[]> = {};
let seq = 1, rpcLock = true;
const rome = (d: Date) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Rome', year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
const today = rome(new Date()), daysAgo = (n: number) => rome(new Date(Date.now() - n * 86400000));
const WEEK = mod.currentWeek();

class Q {
  f: ((r: Row) => boolean)[] = []; ord?: [string, boolean]; lim?: number; one = false; op = 'select'; payload: any; head = false; opts: any; back = false;
  constructor(public t: string) {}
  select(_c?: string, o?: any) { if (o?.head) this.head = true; if (this.op !== 'select') this.back = true; return this; }
  eq(c: string, v: any) { this.f.push(r => r[c] === v); return this; }
  neq(c: string, v: any) { this.f.push(r => r[c] !== v); return this; }
  gte(c: string, v: any) { this.f.push(r => r[c] >= v); return this; }
  in(c: string, v: any[]) { this.f.push(r => v.includes(r[c])); return this; }
  order(c: string, o?: any) { this.ord = [c, o?.ascending !== false]; return this; }
  limit(n: number) { this.lim = n; return this; }
  single() { this.one = true; return this; }
  maybeSingle() { this.one = true; return this; }
  insert(p: any) { this.op = 'insert'; this.payload = p; return this; }
  upsert(p: any, o?: any) { this.op = 'upsert'; this.payload = p; this.opts = o; return this; }
  update(p: any) { this.op = 'update'; this.payload = p; return this; }
  delete() { this.op = 'delete'; return this; }
  then(ok: any, ko: any) { try { ok(this.run()); } catch (e) { ko(e); } }
  run() {
    if (!T[this.t]) return { data: null, error: { message: 'no table' }, count: null };
    if (this.op === 'insert' || this.op === 'upsert') {
      const keys: string[] = this.opts?.onConflict?.split(',') || (this.t === 'daily_tips' ? ['user_id', 'day'] : this.t === 'selene_memory' ? ['user_id'] : ['id']);
      const made: Row[] = [];
      for (const r of ([] as Row[]).concat(this.payload)) {
        const ex = this.op === 'upsert' && T[this.t].find(x => keys.every(k => x[k] === r[k]));
        if (ex) { if (!this.opts?.ignoreDuplicates) Object.assign(ex, r); continue; }
        const row = { id: seq++, created_at: new Date().toISOString(), ...(this.t === 'challenges' ? { status: 'pending', rerolls: 0 } : {}), ...r };
        T[this.t].push(row); made.push(row);
      }
      return { data: this.one ? made[0] ?? null : made, error: null };
    }
    let rows = T[this.t].filter(r => this.f.every(fn => fn(r)));
    if (this.op === 'update') { rows.forEach(r => Object.assign(r, this.payload)); return { data: rows, error: null }; }
    if (this.op === 'delete') { T[this.t] = T[this.t].filter(r => !rows.includes(r)); return { data: rows, error: null }; }
    if (this.ord) { const [c, asc] = this.ord; rows = [...rows].sort((a, b) => (a[c] > b[c] ? 1 : a[c] < b[c] ? -1 : 0) * (asc ? 1 : -1)); }
    if (this.lim) rows = rows.slice(0, this.lim);
    if (this.head) return { data: null, count: rows.length, error: null };
    return { data: this.one ? rows[0] ?? null : rows, error: null };
  }
}
const db: any = { from: (t: string) => new Q(t), rpc: (n: string) => Promise.resolve(n === 'claim_lock' ? { data: rpcLock, error: null } : { data: null, error: { message: 'x' } }) };
const A = 'andrea-id', M = 'marta-id', C = 'coppia-id';
function seed() {
  for (const t of ['profiles', 'couples', 'insights', 'checkins', 'interview_messages', 'proposals', 'challenges', 'daily_tips', 'selene_memory', 'selene_locks']) T[t] = [];
  T.couples.push({ id: C, safe_word: 'ananas' });
  T.profiles.push({ id: A, couple_id: C, display_name: 'Andrea', grammar: 'm' }, { id: M, couple_id: C, display_name: 'Marta', grammar: 'f' });
  const ins = (u: string, topic: string, note: string, shareable = true, source = 'interview') => T.insights.push({ id: seq++, user_id: u, topic, note, shareable, source });
  ins(A, 'acceleratori', 'Andrea si accende quando viene cercato senza preavviso');
  ins(A, 'desiderio', 'Andrea ama i baci lunghi in cucina');
  ins(A, 'limiti', 'Andrea non vuole nulla in luoghi dove potrebbero vederli');
  ins(A, 'fantasie', 'Andrea ha una FANTASIA-RISERVATA su un treno', false);
  ins(M, 'acceleratori', 'Marta ha bisogno di lentezza e di sentirsi corteggiata');
  ins(M, 'desiderio', 'Marta vorrebbe che Andrea la sorprendesse con una lettera');
  ins(M, 'freni', 'Lo stress del lavoro spegne Marta');
  ins(M, 'limiti', 'Marta non vuole essere bendata LIMITE-RISERVATO', false);
  T.checkins.push(
    { user_id: A, day: today, mood: 2, energy: 2, stress: 5, desire: 2, time_tonight: 'Un po’', note: 'Giornata terribile in ufficio', wish: 'Un abbraccio lungo', updated_at: 'a' },
    { user_id: M, day: today, mood: 4, energy: 4, stress: 2, desire: 4, time_tonight: 'Tutta la sera', note: 'DIARIO-SEGRETO-MARTA litigio con la sorella', wish: 'Che mi scriva durante il giorno', updated_at: 'b' });
  T.proposals.push({ id: 'p1', couple_id: C, author_id: M, kind: 'receive', body: 'Colazione a letto di domenica', intensity: 1, created_at: '1' });
  T.proposals.push({ id: 'p2', couple_id: C, author_id: A, kind: 'receive', body: 'DESIDERIO-DI-ANDREA che mi seduca lei', intensity: 2, created_at: '2' });
}

// ── AI finta ──
const calls: any[] = [];
let script: ((b: any) => Response)[] = [];
globalThis.fetch = ((_u: string, init: any) => {
  const b = JSON.parse(init.body); calls.push(b);
  const s = script.shift();
  return Promise.resolve(s ? s(b) : new Response(JSON.stringify({ error: { message: 'copione finito' } }), { status: 500 }));
}) as any;
const err = (status: number, message: string, headers = {}) => () => new Response(JSON.stringify({ error: { message } }), { status, headers });
const j = (o: any) => () => new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(o) } }] }));
const voice = (...parts: string[]) => () => new Response(parts.map(p => `data: ${JSON.stringify({ choices: [{ delta: { content: p } }] })}\n\n`).join('') + 'data: [DONE]\n\n');
const all = (c: any) => c.messages.map((m: any) => m.content).join('\n');
const seen = (o: any = {}) => j({ delicato: false, memoria: [], idea_testo: '', idea_tipo: 'none', idea_intensita: 1, risposte: ['Uno', 'Due', 'Tre'], conoscenza: 30, ...o });
let fails = 0;
const check = (name: string, ok: boolean, extra: unknown = '') => { console.log(`${ok ? '✓' : '✗'} ${name}${extra !== '' ? ' — ' + extra : ''}`); if (!ok) fails++; };
const note = (op: string, n: number, topic: string, text: string, shareable = true) => ({ op, n, topic, note: text, shareable });
const mine = () => T.insights.filter(i => i.user_id === A);
const errors = console.error; console.error = () => {};

// 1) modelli: quota breve, modello mancante, risposta illeggibile
seed(); calls.length = 0;
script = [err(429, 'Rate limit reached. Please try again in 40.5s.', { 'retry-after': '41' }), err(404, 'model does not exist'), j({ x: 1 })];
const opt = { role: 'voce', maxTokens: 100 } as any, P = { fisso: 'f', messages: [{ role: 'user', content: 'ciao' }] } as any;
check('quota al minuto → passa al modello successivo', (await mod.ai(P, { type: 'object' }, opt) as any).x === 1, calls.map(c => c.model.split('/').pop()).join(' → '));
calls.length = 0; script = [j({ y: 2 })];
await mod.ai(P, { type: 'object' }, opt);
check('i modelli in pausa non vengono richiamati a vuoto', calls.length === 1 && !calls[0].model.includes('120b') && !calls[0].model.includes('qwen'), calls[0].model);

// 2) conversazione in diretta
const ctxA = await mod.loadCtx(db, A);
calls.length = 0; const ev: any[] = [];
script = [voice('Una giornata ', 'così ', '**pesa**. Stasera niente programmi.'), seen({
  memoria: [note('aggiungi', 0, 'emozioni', 'Andrea quando è sotto pressione cerca contatto fisico')],
  idea_testo: 'Vorrei che Marta mi abbracciasse a lungo appena rientro', idea_tipo: 'receive' })];
const r = await mod.interview(ctxA, 'Oggi sono distrutto, vorrei solo staccare', (e: any) => ev.push(e));
const sys = calls[0].messages[0].content;
check('la risposta arriva a pezzi, in diretta', ev.filter(e => e.t === 'delta').length === 3);
check('niente asterischi nel testo salvato', r.reply === 'Una giornata così pesa. Stasera niente programmi.');
check('idea, risposte suggerite e appunto', r.idea?.kind === 'receive' && r.suggestions?.length === 3 && r.learned === 1);
check('conversazione e memoria usano modelli diversi', calls[0].model !== calls[1].model, `${calls[0].model} / ${calls[1].model}`);
check('conosce la giornata di chi parla', sys.includes('Giornata terribile in ufficio'));
check('NESSUNA confidenza dell’altra persona', !/DIARIO-SEGRETO|corteggiata|LIMITE-RISERVATO|Colazione a letto/.test(sys));
check('si rivolge al maschile ad Andrea', sys.includes('Andrea al maschile'));

// 3) se l'AI cade, il messaggio non resta doppio
const before = T.interview_messages.length; script = [];
let failed = false; try { await mod.interview(ctxA, 'Messaggio che fallisce'); } catch { failed = true; }
check('errore AI → il messaggio non resta doppio in archivio', failed && T.interview_messages.length === before);

// 4) memoria che si corregge
seed(); let known = mine();
await mod.applyNotes(ctxA, { id: A, name: 'Andrea', insights: known, checkins: [] } as any, known as any, [
  note('aggiungi', 0, 'limiti', 'Andrea non ama i baci lunghi in cucina'),
  note('correggi', 1, 'acceleratori', 'Andrea si accende quando viene cercato, ma non durante il lavoro'),
  note('togli', 3, 'limiti', ''),
  note('aggiungi', 0, 'desiderio', 'Andrea ama i baci lunghi in cucina'),
] as any);
check('"non ama X" non viene più scambiato per "ama X"', mine().some(i => i.topic === 'limiti' && i.note.includes('non ama i baci')));
check('un appunto si corregge invece di duplicarsi', mine().filter(i => i.topic === 'acceleratori').length === 1 && mine().some(i => i.note.includes('non durante il lavoro')));
check('un limite non può essere tolto dall’AI', mine().some(i => i.note.includes('potrebbero vederli')));
check('i doppioni veri vengono scartati', mine().filter(i => i.topic === 'desiderio').length === 1);
seed(); known = mine();
await mod.applyNotes(ctxA, { id: A, name: 'Andrea', insights: known, checkins: [] } as any, known as any, [note('correggi', 2, 'limiti', 'Andrea non vuole più baci davanti ai figli')] as any);
check('un gusto che diventa limite smette di ispirare missioni', !mine().some(i => i.topic === 'desiderio') && mine().filter(i => i.topic === 'limiti').length === 2);

// 5) missioni: tre idee, controllo, scelta
const idea = (g: string, p: string, title: string, o: any = {}) => ({ chi_la_fa: g, per_chi: p, title, mission: `${title}: ${g} prepara qualcosa di preciso per ${p}, una sera di questa settimana.`, why: 'perché sì', category: 'words', intensity: 1, proposta: 0, ...o });
const v = (n: number, o: any = {}) => ({ n, rispetta_limiti: true, ruoli_giusti: true, tradisce_confidenza: false, su_misura: 3, nuova: 3, realizzabile: 3, ...o });
seed(); calls.length = 0;
script = [
  j({ idee: [idea('Marta', 'Andrea', 'Ruoli invertiti'), idea('Andrea', 'Marta', 'Occhi chiusi'), idea('Andrea', 'Marta', 'La lettera nel cappotto', { proposta: 1 }), idea('Andrea', 'Marta', 'Troppo audace', { intensity: 3 })] }),
  j({ giudizi: [v(1, { rispetta_limiti: false, su_misura: 5, nuova: 5 }), v(2, { su_misura: 4 })] }),
  j({ idee: [idea('Marta', 'Andrea', 'Fuori programma', { category: 'tease', mission: 'Venerdì passa a prenderlo all’uscita e portalo nel bar dei primi appuntamenti.' })] }), j({ giudizi: [v(1)] }),
];
await mod.draw(ctxA);
const w = all(calls[0]), judge = all(calls[1]), got = T.challenges.find(c => c.giver_id === A)!;
check('ruoli invertiti ed eccessi scartati prima del controllo', !judge.includes('Ruoli invertiti') && !judge.includes('Troppo audace'));
check('l’idea che tocca un limite riservato viene bocciata', got.ai_title === 'La lettera nel cappotto');
check('il controllore conosce i limiti riservati, chi scrive no', judge.includes('LIMITE-RISERVATO') && !w.includes('LIMITE-RISERVATO') && w.includes('altri 1 limiti riservati'));
check('missione per Marta: usa i desideri di Marta, non quelli di Andrea', w.includes('sorprendesse con una lettera') && !w.includes('DESIDERIO-DI-ANDREA') && !w.includes('baci lunghi'));
check('la proposta della busta viene usata', got.proposal_id === 'p1');
check('nessun racconto privato nelle missioni', !/DIARIO-SEGRETO|Giornata terribile|FANTASIA-RISERVATA/.test(w + all(calls[2])));
const two = T.challenges.map(c => c.ai_category);
check('le due missioni della settimana sono di tipo diverso', T.challenges.length === 2 && two[0] !== two[1], two.join(' / '));
rpcLock = false; calls.length = 0; T.challenges = [];
const busy = await mod.draw(ctxA) as any;
check('due telefoni insieme → una sola generazione', busy.pending && calls.length === 0 && T.challenges.length === 0); rpcLock = true;

// 6) cambio missione: impara dal rifiuto
T.challenges.push({ id: 'c1', couple_id: C, week_start: WEEK, giver_id: A, receiver_id: M, ai_title: 'Vecchia', ai_text: 'testo vecchio abbastanza lungo', ai_category: 'words', status: 'pending', rerolls: 0, reroll_reasons: [] });
calls.length = 0;
script = [j({ idee: [idea('Andrea', 'Marta', 'Nuova strada', { category: 'places' })] }), j({ giudizi: [v(1)] }), seen({ memoria: [note('aggiungi', 0, 'limiti', 'Andrea non vuole scrivere cose romantiche')] })];
await mod.reroll(ctxA, 'c1', 'Non mi va di scrivere, mi sento ridicolo');
await new Promise(res => setTimeout(res, 30));
check('la nuova missione cambia tipo', T.challenges[0].ai_title === 'Nuova strada' && !/nella categoria: words/.test(all(calls[0])));
check('Selene ricorda il motivo del rifiuto', mine().some(i => i.note.includes('non vuole scrivere')));

// 7) andamento dai check-in
seed();
for (let i = 1; i <= 14; i++) T.checkins.push({ user_id: A, day: daysAgo(i), mood: 3, energy: 3, stress: i % 2 ? 5 : 1, desire: i % 2 ? 1 : 4, updated_at: 'x' });
const pat = mod.patterns({ id: A, name: 'Andrea', insights: [], checkins: T.checkins.filter(c => c.user_id === A) } as any);
check('riconosce che lo stress spegne la voglia', pat.some((x: string) => x.includes('stress alto spegne')), pat[0]);
check('rallenta quando sono stanchi', mod.courage(10, [], [{ id: '', name: '', insights: [], checkins: [{ day: '', stress: 5 }, { day: '', stress: 4 }] }] as any) === 2);

// 8) consiglio del giorno
calls.length = 0;
T.daily_tips.push({ user_id: A, day: daysAgo(1), content: { gesture: 'GESTO-AMATO', question: 'q' }, basis: '', outcome: 1 }, { user_id: A, day: daysAgo(2), content: { gesture: 'GESTO-RIFIUTATO' }, basis: '', outcome: -1 });
script = [j({ per_chi: 'Andrea', headline: 'h', reading: 'r', gesture: 'g', mission_tip: 'x', self_care: 's', question: 'q', mood_color: 'cura' })];
await mod.today(ctxA, false); await mod.today(ctxA, false);
const t = all(calls[0]);
check('consiglio salvato: la seconda apertura non chiama l’AI', calls.length === 1);
check('impara dai gesti fatti e da quelli rifiutati', /volentieri: GESTO-AMATO/.test(t) && /non fanno per Andrea: GESTO-RIFIUTATO/.test(t));
check('racconto privato di Marta escluso dal consiglio', !t.includes('DIARIO-SEGRETO'));

// 9) riapertura della chat
seed(); T.interview_messages.push({ id: 0, user_id: A, role: 'assistant', content: 'Vecchia domanda?', created_at: new Date(Date.now() - 20 * 3600000).toISOString() });
calls.length = 0; script = [voice('Buonasera Andrea, bentornato.')];
const back = await mod.interview(ctxA, '');
check('dopo ore Selene scrive per prima, con una sola richiesta AI', !back.resumed && calls.length === 1);
calls.length = 0; const again = await mod.interview(ctxA, '');
check('riaperta subito: riprende senza consumare quota', again.resumed === true && calls.length === 0);

// 10) riflessione e riordino
seed(); script = [j({ ritratto: 'Andrea vive il desiderio come risposta a un gesto inatteso e ha bisogno di sentirsi scelto.', fili_aperti: ['il viaggio a Lisbona'], ipotesi: [] })];
await mod.reflect(ctxA, 50);
check('la cartella di Selene viene aggiornata', T.selene_memory[0]?.threads[0] === 'il viaggio a Lisbona');
seed(); for (let i = 0; i < 50; i++) T.insights.push({ id: seq++, user_id: A, topic: 'corpo', note: `Andrea appunto numero ${i}`, shareable: i !== 3, source: 'interview' });
script = [j({ notes: Array.from({ length: 13 }, (_, k) => ({ topic: 'corpo', note: `Andrea sintesi ${k} lunga`, shareable: true, from: [1, 2, 3, 4].map(x => x + k * 4) })) })];
await mod.consolidate(ctxA);
check('riordino: i limiti restano intatti', mine().some(i => i.topic === 'limiti'));
check('riordino: ciò che era riservato resta riservato', mine().some(i => i.source === 'riordino' && !i.shareable), mine().length + ' appunti');

// 11) ripartire da zero
T.interview_messages.push({ id: 1, user_id: A, role: 'user', content: 'x' }); T.selene_memory.push({ user_id: A, portrait: 'x' });
await mod.resetAll(ctxA, { proposals: true, checkins: true });
check('ricomincia da zero: tutto di Andrea cancellato', !mine().length && !T.selene_memory.some(x => x.user_id === A) && !T.proposals.some(x => x.author_id === A) && !T.checkins.some(x => x.user_id === A));
check('ricomincia da zero: i dati di Marta restano', T.insights.some(i => i.user_id === M) && T.proposals.some(x => x.author_id === M));

// 12) database non ancora aggiornato: Selene funziona lo stesso
seed(); delete T.selene_memory; delete T.selene_locks; script = [voice('Ci sono, dimmi tutto.'), seen()];
check('funziona anche col database vecchio', (await mod.interview(ctxA, 'Ciao Selene, come va?')).reply.startsWith('Ci sono'));

console.error = errors;
console.log(fails ? `\n${fails} PROVE FALLITE` : '\nTUTTE LE PROVE SUPERATE');
Deno.exit(fails ? 1 : 0);

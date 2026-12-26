// Prove automatiche di Selene: database e AI finti, personaggi inventati.
// deno run --allow-env --allow-read --allow-net tests/selene.test.ts
// deno-lint-ignore-file no-explicit-any
Deno.env.set('PIPPI_TEST', '1');
Deno.env.set('AI_API_KEY', 'test');
Deno.env.set('AI_PROVIDER', 'groq');
Deno.env.delete('AI_MODEL');
const mod = await import('../supabase/functions/selene/index.ts');

import { A, C, daysAgo, db, lock, M, nextId, seed, T } from './finto-db.ts';
const WEEK = mod.currentWeek();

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
script = [voice('Capisco, una giornata ', 'così ', '**pesa**. Stasera niente programmi.'), seen({
  memoria: [note('aggiungi', 0, 'emozioni', 'Andrea quando è sotto pressione cerca contatto fisico')],
  idea_testo: 'Vorrei che Marta mi abbracciasse a lungo appena rientro', idea_tipo: 'receive' })];
const r = await mod.interview(ctxA, 'Oggi sono distrutto, vorrei solo staccare', (e: any) => ev.push(e));
const sys = calls[0].messages[0].content;
check('la risposta arriva a pezzi, in diretta', ev.filter(e => e.t === 'delta').length >= 2);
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
const idea = (g: string, p: string, title: string, o: any = {}) => ({ chi_la_fa: g, per_chi: p, title, mission: `${title}: prepara qualcosa di preciso per ${p}, una sera di questa settimana.`, why: 'perché sì', category: 'words', intensity: 1, proposta: 0, ...o });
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
lock.free = false; calls.length = 0; T.challenges = [];
const busy = await mod.draw(ctxA) as any;
check('due telefoni insieme → una sola generazione', busy.pending && calls.length === 0 && T.challenges.length === 0); lock.free = true;

seed(); T.selene_memory.push({ user_id: A, portrait: '', threads: [], hypotheses: [], last_message_id: 1e9 });   // niente riflessione in sottofondo
script = [voice('Stasera, quando rientra, prendile la mano.'), seen({ idea_testo: 'Vorrei che Marta mi prendesse la mano stasera', idea_tipo: 'receive' })];
check('un’idea di Selene per te non si rovescia sull’altra persona', !(await mod.interview(ctxA, 'Dammi un’idea per stasera')).idea);
script = [voice('Lo tengo a mente.'), seen({ idea_testo: 'Vorrei che Marta mi stringesse la mano', idea_tipo: 'give' })];
check('chi agisce lo decide la frase, non l’etichetta', (await mod.interview(ctxA, 'La mano per strada mi piace')).idea?.kind === 'receive');

// 5b) parole giuste alla persona giusta
seed(); T.challenges = []; script = [
  j({ idee: [idea('Andrea', 'Marta', 'Di chi parla', { mission: 'Andrea prende la mano a Marta e la porta fuori una sera.' }), idea('Andrea', 'Marta', 'Con il tu')] }), j({ giudizi: [v(1)] }),
  j({ idee: [idea('Marta', 'Andrea', 'Altra', { category: 'tease', mission: 'Aspettalo sotto casa e cambiate strada insieme, senza dirgli dove.' })] }), j({ giudizi: [v(1)] })];
await mod.draw(ctxA);
check('la missione parla a chi la fa, non di chi la fa', T.challenges.find(c => c.giver_id === A)?.ai_title === 'Con il tu');
check('i pulsanti li dice la persona, non Selene', mod.goodChips(['Certo, ti preparo qualcosa', 'Quale atmosfera preferisci?', 'Come posso supportarti?', 'Hai provato a riposare?', 'Sì, sabato scorso', 'Secondo te è grave?']).join('|') === 'Sì, sabato scorso|Secondo te è grave?|Dammi un’idea per stasera');
check('un desiderio chiaro diventa sempre un’idea', mod.wishIn('Boh. Io vorrei che Marta organizzasse una serata.') === 'Vorrei che Marta organizzasse una serata.' && !mod.wishIn('Vorrei che non mi scrivesse al lavoro.'));
check('l’umore di oggi non entra nel ritratto', await (async () => { seed(); const k = mine(); return await mod.applyNotes(ctxA, { id: A, name: 'Andrea', insights: k, checkins: [] } as any, k as any, [note('aggiungi', 0, 'emozioni', 'Andrea oggi ha avuto una giornata pesante')] as any) === 0; })());
check('chi non vuole parlare non riceve domande', mod.chooseMove('Giornata pesante, non ho molta voglia di parlare', 0, undefined, 1).startsWith('RESTARE'));
seed(); T.challenges = []; calls.length = 0;
const bocciata = v(1, { rispetta_limiti: false });
script = [1, 2].flatMap(k => [j({ idee: [idea('Andrea', 'Marta', 'Bocciata ' + k)] }), j({ giudizi: [bocciata] })]).concat([j({ idee: [idea('Andrea', 'Marta', 'Al terzo tentativo')] }), j({ giudizi: [v(1)] })]);
await mod.draw(ctxA).catch(() => {});
const third = T.challenges.find(c => c.giver_id === A);
check('idee bocciate: ritenta sapendo il motivo, senza svelare il limite', third?.ai_title === 'Al terzo tentativo' && all(calls[2]).includes('troppo vicina a un limite') && !all(calls[2]).includes('LIMITE-RISERVATO'));
T.challenges = [];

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
seed(); for (let i = 0; i < 50; i++) T.insights.push({ id: nextId(), user_id: A, topic: 'corpo', note: `Andrea appunto numero ${i}`, shareable: i !== 3, source: 'interview' });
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

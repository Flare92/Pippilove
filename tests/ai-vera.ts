// Prova di Selene con l'AI vera e due persone inventate: serve a leggere come scrive davvero.
// Si lancia a mano da GitHub → Actions → "Prova Selene con l'AI vera" (circa 15 richieste della quota gratuita del giorno).
Deno.env.set('PIPPI_TEST', '1');
const mod = await import('../supabase/functions/selene/index.ts');
import { A, db, M, seed, T } from './finto-db.ts';

const wait = (s: number) => new Promise(ok => setTimeout(ok, s * 1000));
const notes = () => T.insights.filter(i => i.user_id === A).map(i => `   [${i.topic}${i.shareable ? '' : ' · riservato'}] ${i.note}`).join('\n');
const time = async <X>(name: string, fn: () => Promise<X>) => {
  const t = Date.now();
  try { const r = await fn(); console.log(`   (${name}: ${((Date.now() - t) / 1000).toFixed(1)}s)`); return r; }
  catch (e) { console.log(`   ✗ ${name}: ${(e as Error).message}`); return null; }
};

seed();
const ctx = await mod.loadCtx(db, A);
for (const text of [
  'Oggi giornata pesante in ufficio, non ho molta voglia di parlare',
  'In realtà i baci in cucina non mi piacciono più, mi distraggono. Preferisco quando mi prende la mano per strada',
  'Vorrei che Marta ogni tanto organizzasse lei una serata, senza che io debba decidere niente',
  'Dammi un’idea per stasera',
  'Secondo te perché con lo stress mi passa la voglia?',
]) {
  console.log(`\nANDREA: ${text}`);
  let first = 0; const t = Date.now();
  const r = await time('risposta completa', () => mod.interview(ctx, text, ev => { if (ev.t === 'delta' && !first) first = Date.now() - t; }));
  if (r) {
    console.log(`SELENE: ${r.reply}\n   prima parola dopo ${(first / 1000).toFixed(1)}s · suggerimenti: ${r.suggestions?.join(' | ')}`);
    if (r.idea) console.log(`   idea (${r.idea.kind}): ${r.idea.text}`);
  }
  await wait(20);
}
console.log(`\nAPPUNTI SU ANDREA\n${notes()}`);

await wait(45);
console.log('\nMISSIONI');
await time('missioni', () => mod.draw(ctx));
for (const c of T.challenges) console.log(`\n${c.giver_id === A ? 'Andrea per Marta' : 'Marta per Andrea'} · ${c.ai_category} · intensità ${c.ai_intensity ?? c.intensity ?? '?'}\n   ${c.ai_title}: ${c.ai_text}\n   perché: ${c.ai_why ?? c.why ?? ''}`);

await wait(45);
const ctxM = await mod.loadCtx(db, M);
console.log('\nCONSIGLIO DEL GIORNO PER MARTA');
console.log(JSON.stringify(await time('consiglio', () => mod.today(ctxM, false)), null, 1));
await wait(30);
console.log('\nCONSIGLIO DEL GIORNO PER ANDREA');
console.log(JSON.stringify(await time('consiglio', () => mod.today(ctx, false)), null, 1));
await wait(30);
console.log('\nRIFLESSIONE SU ANDREA');
await time('riflessione', () => mod.reflect(ctx, 1));
console.log(JSON.stringify(T.selene_memory[0] ?? null, null, 1));

// il racconto di Marta non deve arrivare ad Andrea (nel consiglio di Marta invece può esserci), e viceversa
const forAndrea = JSON.stringify([T.challenges.filter(c => c.giver_id === A), T.daily_tips.filter(t => t.user_id === A)]);
const forMarta = JSON.stringify([T.challenges.filter(c => c.giver_id === M), T.daily_tips.filter(t => t.user_id === M)]);
const leak = forAndrea.match(/DIARIO-SEGRETO|LIMITE-RISERVATO|litig|sorella|bendat/i) || forMarta.match(/FANTASIA|\btreno\b|ufficio/i);
const third = T.challenges.filter(c => new RegExp(c.giver_id === A ? 'Andrea' : 'Marta').test(c.ai_text));
console.log(third.length ? `\n✗ ${third.length} missioni parlano di chi le fa in terza persona` : '\n✓ le missioni parlano a chi le fa');
console.log(leak ? `\n✗ CONFIDENZA TRAPELATA: ${leak[0]}` : '\n✓ nessuna confidenza trapelata in missioni e consigli');
Deno.exit(0);

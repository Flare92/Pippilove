// Database finto in memoria e due persone inventate, per le prove di Selene.
// deno-lint-ignore-file no-explicit-any
export const nextId = () => seq++;
export type Row = Record<string, any>;
export const T: Record<string, Row[]> = {};
let seq = 1;
export const lock = { free: true };
export const rome = (d: Date) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Rome', year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
export const today = rome(new Date()), daysAgo = (n: number) => rome(new Date(Date.now() - n * 86400000));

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
export const db: any = { from: (t: string) => new Q(t), rpc: (n: string) => Promise.resolve(n === 'claim_lock' ? { data: lock.free, error: null } : { data: null, error: { message: 'x' } }) };
export const A = 'andrea-id', M = 'marta-id', C = 'coppia-id';
export function seed() {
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


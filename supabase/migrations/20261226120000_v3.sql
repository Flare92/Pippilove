-- ═══════════════════════════════════════════════════════════════
--  PippiLove v3 — aggiunte al database (non cancella nulla, si può rieseguire)
--
--  · memoria profonda di Selene (selene_memory)
--  · l'autore può correggere e aggiungere appunti nel proprio ritratto
--  · giudizio sui consigli del giorno, forma maschile/femminile
--  · le proposte segrete non arrivano più, nemmeno in forma tecnica, all'altra persona
--  · blocchi contro le doppie generazioni e l'ingresso contemporaneo nella coppia
-- ═══════════════════════════════════════════════════════════════

alter table public.profiles add column if not exists grammar text check (grammar in ('f', 'm'));
alter table public.daily_tips add column if not exists outcome smallint check (outcome in (-1, 1));

-- La "cartella" di Selene: la legge solo la funzione sul server
create table if not exists public.selene_memory (
  user_id uuid primary key references auth.users on delete cascade,
  portrait text not null default '',
  threads jsonb not null default '[]',
  hypotheses jsonb not null default '[]',
  last_message_id bigint not null default 0,
  updated_at timestamptz not null default now()
);
alter table public.selene_memory enable row level security;   -- nessuna policy: solo server

-- Una generazione alla volta
create table if not exists public.selene_locks (
  key text primary key,
  until timestamptz not null
);
alter table public.selene_locks enable row level security;    -- nessuna policy: solo server

create or replace function public.claim_lock(p_key text, p_seconds int) returns boolean
language plpgsql security definer set search_path = public as $$
declare v_ok boolean;
begin
  delete from selene_locks where until < now() - interval '1 day';
  insert into selene_locks (key, until) values (p_key, now() + make_interval(secs => p_seconds))
  on conflict (key) do update set until = excluded.until where selene_locks.until < now()
  returning true into v_ok;
  return coalesce(v_ok, false);
end $$;

-- ── Ritratto: l'autore può scrivere e correggere i propri appunti ──
drop policy if exists insights_insert on public.insights;
create policy insights_insert on public.insights for insert
  with check (user_id = auth.uid() and source = 'manuale' and char_length(note) between 3 and 400
    and topic in ('desiderio','acceleratori','freni','corpo','fantasie','limiti','comunicazione','emozioni','storia','contesto','coppia','preferenze'));
grant update (shareable, note) on public.insights to authenticated;

-- ── Consiglio del giorno: "fatto" / "non fa per me" ──
drop policy if exists tips_update on public.daily_tips;
create policy tips_update on public.daily_tips for update using (user_id = auth.uid()) with check (user_id = auth.uid());
revoke update on public.daily_tips from anon, authenticated;
grant update (outcome) on public.daily_tips to authenticated;

grant update (display_name, grammar) on public.profiles to authenticated;

-- ── Coppia: si entra uno alla volta, portandosi dietro le proprie proposte ──
create or replace function public.join_couple(p_code text) returns uuid
language plpgsql security definer set search_path = public as $$
declare v_id uuid; v_old uuid; v_count int;
begin
  if auth.uid() is null then raise exception 'Non autenticato'; end if;
  select id into v_id from couples where invite_code = upper(trim(p_code)) for update;
  if v_id is null then raise exception 'Codice non valido'; end if;
  select couple_id into v_old from profiles where id = auth.uid();
  if v_old = v_id then return v_id; end if;
  if v_old is not null and exists (select 1 from profiles where couple_id = v_old and id <> auth.uid()) then
    raise exception 'Fai già parte di una coppia';
  end if;
  select count(*) into v_count from profiles where couple_id = v_id;
  if v_count >= 2 then raise exception 'Questa coppia è già completa'; end if;
  update profiles set couple_id = v_id where id = auth.uid();
  if v_old is not null then
    update proposals set couple_id = v_id where author_id = auth.uid();
    delete from couples c where c.id = v_old and not exists (select 1 from profiles p where p.couple_id = v_old);
  end if;
  return v_id;
end $$;

-- ── Missioni: il testo di una proposta torna solo a chi l'ha scritta ──
create or replace function public.get_challenges() returns table (
  id uuid, week_start date, giver_id uuid, receiver_id uuid, status text, rerolls smallint,
  title text, body text, why text, category text, intensity smallint,
  proposal_body text, proposal_by_me boolean, hidden boolean,
  rating smallint, feedback text, done_at timestamptz
)
language sql stable security definer set search_path = public as $$
  select ch.id, ch.week_start, ch.giver_id, ch.receiver_id, ch.status, ch.rerolls,
         case when h.hidden then null else ch.ai_title end,
         case when h.hidden then null else ch.ai_text end,
         case when h.hidden or ch.giver_id <> auth.uid() then null else ch.ai_why end,
         case when h.hidden then null else ch.ai_category end,
         case when h.hidden then null else ch.ai_intensity end,
         case when h.hidden or ch.proposal_author is distinct from auth.uid() then null else ch.proposal_body end,
         case when h.hidden then null else coalesce(ch.proposal_author = auth.uid(), false) end,
         h.hidden, ch.rating, ch.feedback, ch.done_at
    from challenges ch
    cross join lateral (select (ch.receiver_id = auth.uid() and ch.status = 'pending') as hidden) h
   where ch.couple_id = public.my_couple()
   order by ch.week_start desc, ch.giver_id = auth.uid() desc
$$;

create or replace function public.rate_challenge(p_id uuid, p_rating int, p_feedback text default null) returns void
language plpgsql security definer set search_path = public as $$
begin
  if p_rating is null or p_rating not between 1 and 5 then raise exception 'Scegli da 1 a 5 stelle'; end if;
  update challenges set rating = p_rating, feedback = left(nullif(trim(p_feedback), ''), 1000)
   where id = p_id and receiver_id = auth.uid() and status = 'done';
  if not found then raise exception 'Missione non trovata'; end if;
end $$;

-- ── Permessi: senza accesso non si chiama nulla ──
revoke execute on all functions in schema public from public, anon;
revoke execute on function public.claim_lock(text, int) from authenticated;
grant execute on function public.create_couple(), public.join_couple(text), public.partner_status(),
  public.get_challenges(), public.complete_challenge(uuid), public.rate_challenge(uuid, int, text),
  public.my_couple(), public.my_partner(), public.current_week(), public.rome_today()
  to authenticated;
grant execute on all functions in schema public to service_role;

create index if not exists insights_created_idx on public.insights (user_id, created_at desc);

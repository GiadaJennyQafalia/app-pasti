-- App pasti · casa condivisa e dati
-- Da lanciare UNA volta nel progetto app-pasti: SQL Editor → New query → incolla tutto → Run.
-- Ogni casa vede solo i suoi dati: lo garantiscono le regole RLS qui sotto, non l'app.

-- 1. Le case e chi ci abita --------------------------------------------------
create table if not exists public.casa (
  id         uuid primary key default gen_random_uuid(),
  nome       text not null default 'La nostra casa',
  codice     text not null unique,                 -- codice invito, es. SALVIA-4821
  creata_da  uuid references auth.users(id) on delete set null,
  creata_il  timestamptz not null default now()
);

create table if not exists public.membri_casa (
  casa_id    uuid not null references public.casa(id) on delete cascade,
  user_id    uuid not null references auth.users(id) on delete cascade,
  entrato_il timestamptz not null default now(),
  primary key (casa_id, user_id)
);
create index if not exists membri_casa_utente on public.membri_casa(user_id);

-- 2. I dati dell.app, ognuno con l'etichetta della sua casa -------------------
create table if not exists public.docs (
  casa_id    uuid not null references public.casa(id) on delete cascade,
  coll       text not null,
  id         text not null,
  data       jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now(),
  primary key (casa_id, coll, id)
);

-- 3. "Di quali case faccio parte?" (usata dalle regole qui sotto) ---------------
create or replace function public.mie_case()
returns setof uuid
language sql stable security definer set search_path = public
as $$ select casa_id from public.membri_casa where user_id = auth.uid() $$;

-- 4. Regole di accesso (RLS) ---------------------------------------------------
alter table public.casa        enable row level security;
alter table public.membri_casa enable row level security;
alter table public.docs        enable row level security;

drop policy if exists "vedo le mie case" on public.casa;
create policy "vedo le mie case" on public.casa
  for select to authenticated using (id in (select public.mie_case()));

drop policy if exists "vedo chi abita con me" on public.membri_casa;
create policy "vedo chi abita con me" on public.membri_casa
  for select to authenticated using (casa_id in (select public.mie_case()));

drop policy if exists "dati della mia casa" on public.docs;
create policy "dati della mia casa" on public.docs
  for all to authenticated
  using      (casa_id in (select public.mie_case()))
  with check (casa_id in (select public.mie_case()));

-- Case e membri si creano solo con le due funzioni qui sotto, mai a mano dall'app.
-- Permessi di base (i progetti Supabase nuovi non li danno più da soli).
-- Chi può vedere cosa lo decidono comunque le regole RLS sopra.
grant usage on schema public to authenticated;
grant select on public.casa, public.membri_casa to authenticated;
grant select, insert, update, delete on public.docs to authenticated;
-- Le future notifiche entreranno con la chiave di servizio: servono i permessi espliciti.
grant usage on schema public to service_role;
grant select, insert, update, delete on public.docs to service_role;
grant select on public.casa, public.membri_casa to service_role;

revoke insert, update, delete on public.casa, public.membri_casa from anon, authenticated;
revoke all on public.docs from anon;

-- 5. Crea una casa nuova: chi la crea ne diventa membro e riceve il codice invito -
create or replace function public.crea_casa(p_nome text default 'La nostra casa')
returns json
language plpgsql security definer set search_path = public
as $$
declare
  parole text[] := array['BASILICO','SALVIA','ROSMARINO','TIMO','ORIGANO','MENTA','ALLORO','FINOCCHIO',
                         'ZUCCA','CECE','FARRO','PESTO','LIMONE','NOCE','PANE','MIELE'];
  v_codice text;
  v_id uuid;
begin
  if auth.uid() is null then raise exception 'Serve essere entrati con un account'; end if;
  loop
    v_codice := parole[1 + floor(random() * array_length(parole, 1))::int]
                || '-' || lpad(floor(random() * 10000)::int::text, 4, '0');
    exit when not exists (select 1 from public.casa where codice = v_codice);
  end loop;
  insert into public.casa (nome, codice, creata_da)
    values (coalesce(nullif(trim(p_nome), ''), 'La nostra casa'), v_codice, auth.uid())
    returning id into v_id;
  insert into public.membri_casa (casa_id, user_id) values (v_id, auth.uid());
  return json_build_object('id', v_id, 'codice', v_codice);
end $$;

-- 6. Entra in una casa esistente con il codice ricevuto dal partner -------------
create or replace function public.entra_con_codice(p_codice text)
returns json
language plpgsql security definer set search_path = public
as $$
declare v_casa public.casa;
begin
  if auth.uid() is null then raise exception 'Serve essere entrati con un account'; end if;
  select * into v_casa from public.casa where codice = upper(trim(p_codice));
  if not found then raise exception 'Codice non valido' using errcode = 'P0002'; end if;
  insert into public.membri_casa (casa_id, user_id) values (v_casa.id, auth.uid())
    on conflict do nothing;
  return json_build_object('id', v_casa.id, 'nome', v_casa.nome);
end $$;

-- 7. Aggiornamento parziale di un dato  -------------
--    Gira con i permessi di chi chiama: le regole RLS valgono anche qui.
create or replace function public.doc_merge(p_casa uuid, p_coll text, p_id text, p_patch jsonb)
returns jsonb
language sql security invoker set search_path = public
as $$
  insert into public.docs as d (casa_id, coll, id, data, updated_at)
    values (p_casa, p_coll, p_id, p_patch, now())
  on conflict (casa_id, coll, id)
    do update set data = d.data || excluded.data, updated_at = now()
  returning d.data
$$;

revoke execute on function public.crea_casa(text), public.entra_con_codice(text),
  public.doc_merge(uuid, text, text, jsonb), public.mie_case() from public, anon;
grant execute on function public.crea_casa(text), public.entra_con_codice(text),
  public.doc_merge(uuid, text, text, jsonb), public.mie_case() to authenticated;

-- 8. Aggiornamenti in tempo reale tra i telefoni della stessa casa ---------------
do $$ begin
  alter publication supabase_realtime add table public.docs;
exception when duplicate_object then null; end $$;

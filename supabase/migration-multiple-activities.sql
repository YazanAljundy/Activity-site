-- Run this once in Supabase SQL Editor for an existing deployment.

alter table public.activity drop constraint if exists activity_id_check;
alter table public.activity add column if not exists created_at timestamptz not null default now();

create sequence if not exists public.activity_id_seq;
select setval(
  'public.activity_id_seq',
  greatest(coalesce((select max(id) from public.activity), 0), 1),
  true
);
alter table public.activity alter column id set default nextval('public.activity_id_seq');

alter table public.questions add column if not exists activity_id bigint;
update public.questions
set activity_id = 1
where activity_id is null;
alter table public.questions alter column activity_id set not null;

do $$
begin
  if not exists (
    select 1
    from pg_constraint
    where conname = 'questions_activity_id_fkey'
  ) then
    alter table public.questions
      add constraint questions_activity_id_fkey
      foreign key (activity_id) references public.activity(id) on delete cascade;
  end if;
end $$;

grant select, insert, update, delete on public.activity to authenticated;

drop policy if exists activity_insert on public.activity;
drop policy if exists activity_update on public.activity;
drop policy if exists activity_delete on public.activity;

create policy activity_insert on public.activity
  for insert with check (public.is_admin());
create policy activity_update on public.activity
  for update using (public.is_admin()) with check (public.is_admin());
create policy activity_delete on public.activity
  for delete using (public.is_admin());

drop policy if exists answers_insert on public.answers;
create policy answers_insert on public.answers
  for insert with check (
    student_id = auth.uid()
    and exists (
      select 1
      from public.questions q
      join public.activity a on a.id = q.activity_id
      where q.id = question_id and a.is_open
    )
  );

drop policy if exists answers_update on public.answers;
create policy answers_update on public.answers
  for update
  using (
    student_id = auth.uid()
    and exists (
      select 1
      from public.questions q
      join public.activity a on a.id = q.activity_id
      where q.id = question_id and a.is_open
    )
  )
  with check (student_id = auth.uid());

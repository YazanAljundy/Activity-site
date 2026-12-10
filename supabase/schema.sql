-- =====================================================================
-- schema.sql  —  شغّله مرة واحدة في Supabase > SQL Editor
-- الهدف: إنشاء الجداول + تفعيل Row Level Security لتحكّم الأدوار الثلاثة
-- (student / admin / super_admin) بما يُرى وما يُعدَّل، من قاعدة البيانات نفسها.
-- =====================================================================

-- ---------- 1) الجداول ----------

-- ملف تعريف لكل حساب (يرتبط بجدول المصادقة auth.users الخاص بـ Supabase)
create table public.profiles (
  id         uuid primary key references auth.users(id) on delete cascade,
  full_name  text not null default '',
  role       text not null default 'student'
             check (role in ('student', 'admin', 'super_admin')),
  created_at timestamptz not null default now()
);

create table public.activity (
  id          bigint generated always as identity primary key,
  title       text not null default 'النشاط',
  description text not null default '',
  is_open     boolean not null default true,
  created_at  timestamptz not null default now()
);
insert into public.activity (title) values ('نشاط الأسئلة');

-- أسئلة المعلمة
create table public.questions (
  id         bigint generated always as identity primary key,
  activity_id bigint not null references public.activity(id) on delete cascade,
  position   int  not null default 0,          -- ترتيب العرض
  body       text not null,
  created_at timestamptz not null default now()
);

-- إجابات الطلاب: إجابة واحدة لكل طالب لكل سؤال (والتعديل يغيّر نفس الصف)
create table public.answers (
  id          bigint generated always as identity primary key,
  question_id bigint not null references public.questions(id) on delete cascade,
  student_id  uuid   not null references public.profiles(id) on delete cascade,
  body        text   not null,
  updated_at  timestamptz not null default now(),
  unique (question_id, student_id)
);

-- نتائج كشف الـ AI — جدول منفصل تماماً كي لا يصل للطالب أبداً
create table public.ai_scores (
  answer_id        bigint primary key references public.answers(id) on delete cascade,
  status           text not null default 'done' check (status in ('done', 'failed')),
  ai_percent       numeric(5,2),   -- نسبة النص المولّد بالكامل
  assisted_percent numeric(5,2),   -- نسبة النص المعدّل/المساعَد بالـ AI
  label            text,           -- Human / AI / Mixed
  error            text,
  checked_at       timestamptz not null default now()
);

-- ---------- 2) دوال مساعدة ----------

-- ترجع دور المستخدم الحالي. security definer حتى لا تدخل في حلقة RLS على profiles.
create or replace function public.current_role_name()
returns text
language sql stable security definer set search_path = public
as $$ select role from public.profiles where id = auth.uid() $$;

create or replace function public.is_admin()
returns boolean
language sql stable security definer set search_path = public
as $$ select coalesce(public.current_role_name() in ('admin', 'super_admin'), false) $$;

create or replace function public.is_super_admin()
returns boolean
language sql stable security definer set search_path = public
as $$ select coalesce(public.current_role_name() = 'super_admin', false) $$;

-- ---------- 3) إنشاء profile تلقائياً عند إضافة مستخدم من لوحة Supabase ----------
create or replace function public.handle_new_user()
returns trigger
language plpgsql security definer set search_path = public
as $$
begin
  insert into public.profiles (id, full_name)
  values (new.id, coalesce(new.raw_user_meta_data->>'full_name', ''));
  return new;
end $$;

create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- تحديث updated_at تلقائياً عند تعديل الإجابة
create or replace function public.touch_updated_at()
returns trigger language plpgsql as $$
begin new.updated_at = now(); return new; end $$;

create trigger answers_touch
  before update on public.answers
  for each row execute function public.touch_updated_at();

-- ---------- 4) Row Level Security ----------
alter table public.profiles  enable row level security;
alter table public.activity  enable row level security;
alter table public.questions enable row level security;
alter table public.answers   enable row level security;
alter table public.ai_scores enable row level security;

-- profiles: كل شخص يرى نفسه، والأدمن يرى الجميع (لعرض أسماء الطلاب)
create policy profiles_select on public.profiles
  for select using (id = auth.uid() or public.is_admin());

-- تغيير الأدوار (تعيين أدمن جديد) للسوبر أدمن فقط
create policy profiles_update_super on public.profiles
  for update using (public.is_super_admin()) with check (public.is_super_admin());

-- activity: الجميع يقرأ، الأدمن يعدّل
create policy activity_select on public.activity
  for select using (auth.uid() is not null);
create policy activity_insert on public.activity
  for insert with check (public.is_admin());
create policy activity_update on public.activity
  for update using (public.is_admin()) with check (public.is_admin());
create policy activity_delete on public.activity
  for delete using (public.is_admin());

-- questions: الجميع يقرأ، الأدمن يضيف/يعدّل/يحذف
create policy questions_select on public.questions
  for select using (auth.uid() is not null);
create policy questions_write on public.questions
  for all using (public.is_admin()) with check (public.is_admin());

-- answers: الطالب يرى إجاباته فقط، والأدمن يرى الكل
create policy answers_select on public.answers
  for select using (student_id = auth.uid() or public.is_admin());

-- الطالب يُدخل إجابته بنفسه فقط، وعندما يكون النشاط مفتوحاً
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

-- ويعدّلها متى أراد (طالما النشاط مفتوح)، ولا يستطيع نقلها لطالب آخر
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

-- ai_scores: القراءة للأدمن فقط. لا توجد سياسة كتابة، فالكتابة تتم
-- حصراً من الـ Edge Function عبر service role (الذي يتجاوز RLS).
create policy ai_scores_select on public.ai_scores
  for select using (public.is_admin());

-- ---------- 5) صلاحيات الجداول للأدوار ----------
grant usage on schema public to authenticated;
grant select, update on public.profiles  to authenticated;
grant select, insert, update, delete on public.activity  to authenticated;
grant select, insert, update, delete on public.questions to authenticated;
grant select, insert, update on public.answers to authenticated;
grant select on public.ai_scores to authenticated;
grant usage, select on all sequences in schema public to authenticated;

-- =====================================================================
-- بعد تشغيل الملف:
-- 1) Authentication > Users > Add user  (أنشئ حساب السوبر أدمن أولاً)
-- 2) اجعله سوبر أدمن:
--    update public.profiles set role = 'super_admin'
--    where id = (select id from auth.users where email = 'YOUR_EMAIL');
-- =====================================================================

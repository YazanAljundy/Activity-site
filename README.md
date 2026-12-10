# موقع نشاط الأسئلة (HTML/CSS/JS + Supabase)

## خطوات التشغيل
1. أنشئ مشروعاً في supabase.com
2. SQL Editor ← لصنع قاعدة جديدة: الصق `supabase/schema.sql` ← Run
   - لمشروع قائم بالفعل: شغّل `supabase/migration-multiple-activities.sql` مرة واحدة قبل رفع النسخة الجديدة
3. Authentication ← Providers ← Email: عطّل "Confirm email" (لأن الحسابات تُنشأ يدوياً)
4. Authentication ← Users ← Add user: أنشئ حساب السوبر أدمن (ضع Auto Confirm)، ثم شغّل:
   update public.profiles set role='super_admin' where id=(select id from auth.users where email='EMAIL');
5. أنشئ حسابات الطلاب بنفس الطريقة: البريد بالشكل `رقم_الهاتف@school.local` مثل `0933123456@school.local` (يدخل المستخدم برقم هاتفه فقط)،
   وضع الاسم الكامل في User Metadata: {"full_name":"اسم الطالب"}
6. مفتاح Pangram (pangram.com) ثم:
   npm i -g supabase
   supabase login && supabase link --project-ref YOUR_REF
   supabase secrets set PANGRAM_API_KEY=xxxx
   supabase functions deploy check-answer
7. ضع SUPABASE_URL و SUPABASE_ANON_KEY في js/config.js
8. ارفع المجلد كما هو على Netlify / Vercel / GitHub Pages (موقع ثابت)

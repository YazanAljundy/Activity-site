// الإعدادات: انسخ القيمتين من Supabase > Project Settings > API
// الـ anon key مصمَّم ليكون علنياً؛ الحماية الفعلية تأتي من سياسات RLS في schema.sql
// تحذير: لا تضع هنا أبداً service_role key ولا مفتاح Pangram.
window.APP_CONFIG = {
  SUPABASE_URL: "https://YOUR-PROJECT.supabase.co",
  SUPABASE_ANON_KEY: "YOUR-ANON-KEY",
  // الطلاب يدخلون باسم مستخدم بسيط؛ نُلحق به هذا النطاق ليصبح بريداً صالحاً داخل Supabase
  USERNAME_DOMAIN: "school.local",
};

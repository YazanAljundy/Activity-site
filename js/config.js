// الإعدادات: انسخ القيمتين من Supabase > Project Settings > API
// الـ anon key مصمَّم ليكون علنياً؛ الحماية الفعلية تأتي من سياسات RLS في schema.sql
// تحذير: لا تضع هنا أبداً service_role key ولا مفتاح Pangram.
window.APP_CONFIG = {
  SUPABASE_URL: "d2473707-129d-4e1d-90a5-467dc0a4c29f",
  SUPABASE_ANON_KEY: "https://status.copyleaks.com/?_gl=1*ce6923*_gcl_au*MTY5MDI2OTgxNC4xNzk2OTcwOTUw*_ga*NTA5NTc2MTQ2LjE3OTY5NzA5NTA.*_ga_MBTGG7KX5Y*czE3OTY5NzA5NDkkbzEkZzEkdDE3OTY5NzExNzkkajI0JGwwJGgxOTcwOTY4NjU0",
  // الطلاب يدخلون باسم مستخدم بسيط؛ نُلحق به هذا النطاق ليصبح بريداً صالحاً داخل Supabase
  USERNAME_DOMAIN: "school.local",
};

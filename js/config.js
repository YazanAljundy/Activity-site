// الإعدادات: انسخ القيمتين من Supabase > Project Settings > API
// الـ anon key مصمَّم ليكون علنياً؛ الحماية الفعلية تأتي من سياسات RLS في schema.sql
// تحذير: لا تضع هنا أبداً service_role key ولا مفتاح Pangram.
window.APP_CONFIG = {
  SUPABASE_URL: "https://aulspdfojddzbhjnlbnu.supabase.co",
  SUPABASE_ANON_KEY: "sb_publishable_D6elWiqpEaZ2phU-JtBuLA_CLNMC9c8",
  // الطلاب يدخلون باسم مستخدم بسيط؛ نُلحق به هذا النطاق ليصبح بريداً صالحاً داخل Supabase
  USERNAME_DOMAIN: "school.local",
};

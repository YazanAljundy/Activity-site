// Edge Function: check-answer
// الهدف: إرسال نص الإجابة لخدمة كشف الـ AI (Pangram) بمفتاح سري لا يظهر في المتصفح،
// ثم حفظ النتيجة في جدول ai_scores الذي لا يقرأه إلا الأدمن.
//
// الأسرار المطلوبة (تُضبط بالأمر: supabase secrets set PANGRAM_API_KEY=...):
//   PANGRAM_API_KEY
// (SUPABASE_URL و SUPABASE_ANON_KEY و SUPABASE_SERVICE_ROLE_KEY تُحقن تلقائياً)

import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.4";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });

  try {
    const authHeader = req.headers.get("Authorization");
    if (!authHeader) return json({ ok: false }, 401);

    // عميل بصلاحيات المستخدم نفسه: يمر عبر RLS، فلا يستطيع فحص إجابة لا يملكها
    // (الطالب يرى إجاباته فقط، والأدمن يرى الكل)
    const userClient = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_ANON_KEY")!,
      { global: { headers: { Authorization: authHeader } } },
    );

    // عميل service role: وحده يملك صلاحية الكتابة في ai_scores
    const admin = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
    );

    const { answer_id } = await req.json();
    if (!answer_id) return json({ ok: false }, 400);

    const { data: answer, error: aErr } = await userClient
      .from("answers")
      .select("id, body")
      .eq("id", answer_id)
      .single();
    if (aErr || !answer) return json({ ok: false }, 404);

    // استدعاء Pangram
    let row: Record<string, unknown>;
    try {
      const res = await fetch("https://text.api.pangram.com/v3", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-api-key": Deno.env.get("PANGRAM_API_KEY")!,
        },
        body: JSON.stringify({ text: answer.body }),
      });
      if (!res.ok) throw new Error(`Pangram ${res.status}: ${(await res.text()).slice(0, 200)}`);
      const r = await res.json();

      row = {
        answer_id: answer.id,
        status: "done",
        ai_percent: Math.round((r.fraction_ai ?? 0) * 10000) / 100,
        assisted_percent: Math.round((r.fraction_ai_assisted ?? 0) * 10000) / 100,
        label: r.prediction_short ?? null,
        error: null,
        checked_at: new Date().toISOString(),
      };
    } catch (e) {
      // نسجّل الفشل كي يرى الأدمن زر "إعادة الفحص" بدل أن تضيع الإجابة بصمت
      row = {
        answer_id: answer.id,
        status: "failed",
        ai_percent: null,
        assisted_percent: null,
        label: null,
        error: String(e).slice(0, 300),
        checked_at: new Date().toISOString(),
      };
    }

    // upsert: عند تعديل الطالب لإجابته تُستبدل النتيجة القديمة
    await admin.from("ai_scores").upsert(row);

    // لا نُرجع أي نتيجة للمتصفح — الطالب لا يجب أن يعرف شيئاً
    return json({ ok: true });
  } catch (_e) {
    return json({ ok: false }, 500);
  }
});

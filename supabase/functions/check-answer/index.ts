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

const PANGRAM_CREATE_URL = "https://text.external-api.pangram.com/task";
const PANGRAM_MAX_WAIT_MS = 60_000;
const PANGRAM_REQUEST_TIMEOUT_MS = 15_000;
const PANGRAM_POLL_INTERVAL_MS = 1_500;

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });

async function fetchWithTimeout(url: string, init: RequestInit, timeoutMs: number) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError") {
      throw new Error("Pangram request timed out");
    }
    throw error;
  } finally {
    clearTimeout(timeout);
  }
}

async function readJson(res: Response) {
  const text = await res.text();
  if (!text) return {};
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(`Pangram returned invalid JSON (${res.status})`);
  }
}

function firstDefined(source: Record<string, unknown>, keys: string[]) {
  for (const key of keys) {
    if (source[key] !== undefined && source[key] !== null) return source[key];
  }
  return undefined;
}

function getNumber(source: Record<string, unknown>, keys: string[]) {
  const value = firstDefined(source, keys);
  const number = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(number)) return 0;
  return number > 1 ? number : number * 100;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return json({ ok: false, error: "Method not allowed" }, 405);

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
    if (
      typeof answer_id !== "number"
      && !(typeof answer_id === "string" && /^\d+$/.test(answer_id))
    ) return json({ ok: false, error: "Invalid answer_id" }, 400);
    const numericAnswerId = Number(answer_id);
    if (!Number.isSafeInteger(numericAnswerId) || numericAnswerId <= 0) {
      return json({ ok: false, error: "Invalid answer_id" }, 400);
    }

    const { data: answer, error: aErr } = await userClient
      .from("answers")
      .select("id, body")
      .eq("id", numericAnswerId)
      .single();
    if (aErr || !answer) return json({ ok: false }, 404);

    // إنشاء مهمة Pangram ثم الاستعلام عنها حتى اكتمالها.
    let row: Record<string, unknown>;
    try {
      const apiKey = Deno.env.get("PANGRAM_API_KEY");
      if (!apiKey) throw new Error("PANGRAM_API_KEY is not configured");

      const overallDeadline = Date.now() + PANGRAM_MAX_WAIT_MS;
      const createRes = await fetchWithTimeout(PANGRAM_CREATE_URL, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-api-key": apiKey,
        },
        body: JSON.stringify({ text: answer.body, model: "pangram-4" }),
      }, Math.min(PANGRAM_REQUEST_TIMEOUT_MS, Math.max(1, overallDeadline - Date.now())));
      if (!createRes.ok) {
        const detail = await createRes.text();
        throw new Error(`Pangram create failed (${createRes.status}): ${detail.slice(0, 300)}`);
      }

      const createData = await readJson(createRes) as Record<string, unknown>;
      const taskId = firstDefined(createData, ["task_id", "taskId", "id"]);
      if (typeof taskId !== "string" && typeof taskId !== "number") {
        throw new Error("Pangram response did not include task_id");
      }

      let result: Record<string, unknown> | null = null;
      let finalError: string | null = null;

      while (Date.now() < overallDeadline) {
        const remainingMs = overallDeadline - Date.now();
        const pollRes = await fetchWithTimeout(
          `${PANGRAM_CREATE_URL}/${encodeURIComponent(String(taskId))}`,
          {
            method: "GET",
            headers: { "x-api-key": apiKey },
          },
          Math.min(PANGRAM_REQUEST_TIMEOUT_MS, remainingMs),
        );
        if (!pollRes.ok) {
          const detail = await pollRes.text();
          throw new Error(`Pangram poll failed (${pollRes.status}): ${detail.slice(0, 300)}`);
        }

        const polled = await readJson(pollRes) as Record<string, unknown>;
        const nested = (
          typeof polled.result === "object" && polled.result
            ? polled.result as Record<string, unknown>
            : typeof polled.data === "object" && polled.data
              ? polled.data as Record<string, unknown>
              : polled
        );
        const stage = String(
          firstDefined(polled, ["status", "stage", "task_status", "state"])
          ?? firstDefined(nested, ["status", "stage", "task_status", "state"])
          ?? "",
        ).toUpperCase();

        if (stage === "STAGE_SUCCESS") {
          result = nested;
          break;
        }
        if (stage === "STAGE_FAILED") {
          finalError = String(
            firstDefined(polled, ["error", "error_message", "message"])
            ?? firstDefined(nested, ["error", "error_message", "message"])
            ?? "Pangram task failed",
          ).slice(0, 300);
          break;
        }

        await new Promise((resolve) => setTimeout(resolve, PANGRAM_POLL_INTERVAL_MS));
      }

      if (finalError) throw new Error(finalError);
      if (!result) throw new Error("Pangram task timed out");

      const aiPercent = getNumber(result, [
        "fraction_ai",
        "ai_percent",
        "ai_fraction",
        "fractionAi",
      ]);
      const assistedPercent = getNumber(result, [
        "fraction_ai_assisted",
        "assisted_percent",
        "ai_assisted_fraction",
        "fractionAiAssisted",
      ]);
      const labelValue = firstDefined(result, ["prediction_short", "label", "prediction"]);

      row = {
        answer_id: answer.id,
        status: "done",
        ai_percent: Math.round(aiPercent * 100) / 100,
        assisted_percent: Math.round(assistedPercent * 100) / 100,
        label: labelValue == null ? null : String(labelValue).slice(0, 100),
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
    const { error: scoreError } = await admin.from("ai_scores").upsert(row);
    if (scoreError) {
      console.error("Failed to save Pangram score:", scoreError);
      return json({ ok: false, error: "Failed to save result" }, 500);
    }

    // لا نُرجع أي نتيجة للمتصفح — الطالب لا يجب أن يعرف شيئاً
    return json({ ok: true });
  } catch (_e) {
    return json({ ok: false }, 500);
  }
});

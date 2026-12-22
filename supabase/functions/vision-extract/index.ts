// Supabase Edge Function: vision-extract
//
// Extracts book metadata from a user-uploaded image using Google Gemini vision.
// Three modes:
//   "cover"   — reads title/author/credits/isbn hint from a book cover photo
//   "barcode" — recovers ISBN digits from a photo where the barcode scanner failed
//   "shelf"   — identifies MANY books from one shelf/stack photo, returning an
//               array of {title, author, confidence} hints (see
//               docs/SHELF_PHOTO_CAPTURE.md). Capped server-side to SHELF_MAX_BOOKS.
//
// The function returns a hint only. The client is responsible for routing the
// hint to the existing isbn-lookup / Google Books catalog flow — consistent with
// the "one canonical record per ISBN" rule in docs/BOOKSHAREZ_ARCHITECTURE.md.
//
// Holds GEMINI_API_KEY server-side — the browser never sees it.
//
// Deploy: paste into Supabase Dashboard → Edge Functions → New function
//   Name: vision-extract
// Then add the secret:
//   Dashboard → Edge Functions → Secrets → GEMINI_API_KEY=<your key>
//
// Model: gemini-3.5-flash-lite. Change GEMINI_MODEL below if you need a
// different version.
//
// See docs/VISION_OCR_FEATURE.md for full spec and error-handling rules.

import { createClient } from "jsr:@supabase/supabase-js@2";

const GEMINI_MODEL = "gemini-3.5-flash-lite";
const GEMINI_ENDPOINT =
  `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent`;

const ALLOWED_MIME_TYPES = ["image/jpeg", "image/png", "image/webp"];
const ALLOWED_MODES = ["cover", "barcode", "shelf"];
const MAX_IMAGE_BYTES = 20 * 1024 * 1024; // 20 MB decoded
const SHELF_MAX_BOOKS = 30; // cap the shelf array to bound the client's catalog fan-out
const TOTAL_TIMEOUT_MS = 20000; // shared budget across initial call + 1 retry

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type",
};

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS_HEADERS, "Content-Type": "application/json" },
  });
}

const PROMPTS: Record<string, string> = {
  cover:
    'Read this book cover. Return ONLY JSON: {"title":string|null,"author":string|null,"credits":string|null,"isbn":string|null,"confidence":"high"|"medium"|"low"}. "credits" is names printed on the cover other than the author (such as illustrator, translator, or editor), or null if none. Return "isbn" ONLY if an ISBN is printed and readable in the photo; never guess or recall an ISBN from memory. No prose, no markdown.',
  barcode:
    'Read the numeric ISBN/EAN-13 printed under the barcode in this image. Return ONLY JSON: {"isbn":string|null,"confidence":"high"|"medium"|"low"}. Digits only in isbn. No prose, no markdown.',
  shelf:
    'List every distinct book you can identify from its spine or front cover in this image. Return ONLY JSON: {"books":[{"title":string,"author":string|null,"confidence":"high"|"medium"|"low"}]}. Skip any book you cannot read confidently rather than guessing. No prose, no markdown.',
};

// ── Pure response parsing & retry helpers (unit-tested in verify-vision-parse.js) ──
// BEGIN_PARSE_HELPERS

interface GeminiPart {
  text?: unknown;
  thought?: unknown;
}

interface CoverResult {
  title: string | null;
  author: string | null;
  credits: string | null;
  isbn: string | null;
  confidence: "high" | "medium" | "low" | null;
}

interface BarcodeResult {
  isbn: string | null;
  confidence: "high" | "medium" | "low" | null;
}

interface ShelfBook {
  title: string | null;
  author: string | null;
  confidence: "high" | "medium" | "low";
}

function cleanString(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const s = v.trim();
  return s.length > 0 ? s : null;
}

// Models occasionally emit ISBN as a JSON number (e.g. {"isbn": 9780008275990}).
// Convert finite numbers to strings for isbn only.
function cleanIsbn(v: unknown): string | null {
  if (typeof v === "number" && Number.isFinite(v)) {
    return String(v);
  }
  return cleanString(v);
}

function cleanConfidence(v: unknown): "high" | "medium" | "low" | null {
  return v === "high" || v === "medium" || v === "low" ? v : null;
}

// Join all non-thought text parts from candidates[0].content.parts so text
// after a thinking part or split across multiple parts is never lost.
function extractCandidateInfo(geminiJson: unknown): {
  finishReason: string;
  partsCount: number;
  rawText: string;
} {
  const candidate = (
    geminiJson as {
      candidates?: Array<{ finishReason?: unknown; content?: { parts?: unknown } }>;
    }
  )?.candidates?.[0];
  const finishReason =
    typeof candidate?.finishReason === "string" ? candidate.finishReason : "unknown";
  const parts: GeminiPart[] = Array.isArray(candidate?.content?.parts)
    ? (candidate.content.parts as GeminiPart[])
    : [];
  const rawText = parts
    .filter((p) => p && typeof p === "object" && p.thought !== true && typeof p.text === "string")
    .map((p) => p.text as string)
    .join("");
  return { finishReason, partsCount: parts.length, rawText };
}

function stripMarkdownFences(rawText: string): string {
  return rawText
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```\s*$/i, "")
    .trim();
}

function emptyCoverResult(): CoverResult {
  return { title: null, author: null, credits: null, isbn: null, confidence: null };
}

function emptyBarcodeResult(): BarcodeResult {
  return { isbn: null, confidence: null };
}

function unwrapSingleObject(parsed: unknown): Record<string, unknown> | null {
  if (Array.isArray(parsed)) {
    if (parsed.length === 1 && parsed[0] && typeof parsed[0] === "object" && !Array.isArray(parsed[0])) {
      return parsed[0] as Record<string, unknown>;
    }
    return null;
  }
  if (parsed && typeof parsed === "object") {
    return parsed as Record<string, unknown>;
  }
  return null;
}

function normalizeCoverData(parsed: unknown): CoverResult {
  const obj = unwrapSingleObject(parsed);
  if (!obj) return emptyCoverResult();
  return {
    title: cleanString(obj.title),
    author: cleanString(obj.author),
    credits: cleanString(obj.credits),
    isbn: cleanIsbn(obj.isbn),
    confidence: cleanConfidence(obj.confidence),
  };
}

function normalizeBarcodeData(parsed: unknown): BarcodeResult {
  const obj = unwrapSingleObject(parsed);
  if (!obj) return emptyBarcodeResult();
  return {
    isbn: cleanIsbn(obj.isbn),
    confidence: cleanConfidence(obj.confidence),
  };
}

function normalizeShelfData(parsed: unknown, maxBooks = 30): { books: ShelfBook[] } {
  const rawBooks = Array.isArray(parsed)
    ? parsed
    : Array.isArray((parsed as { books?: unknown })?.books)
    ? (parsed as { books: unknown[] }).books
    : [];
  const books = rawBooks
    .filter((b): b is Record<string, unknown> => !!b && typeof b === "object")
    .map((b) => ({
      title: typeof b.title === "string" ? b.title : null,
      author: typeof b.author === "string" ? b.author : null,
      confidence:
        b.confidence === "high" || b.confidence === "medium" || b.confidence === "low"
          ? b.confidence
          : ("low" as const),
    }))
    .filter((b) => b.title) // a book with no readable title is not a hint
    .slice(0, maxBooks);
  return { books };
}

function isEmptyCoverOrBarcode(mode: "cover" | "barcode", data: CoverResult | BarcodeResult): boolean {
  if (mode === "cover") {
    const c = data as CoverResult;
    // Credits (or author) alone do not count as a successful cover read.
    return !c.title && !c.isbn;
  }
  return !(data as BarcodeResult).isbn;
}

type ParseOutcome =
  | { ok: true; data: CoverResult | BarcodeResult | { books: ShelfBook[] }; empty: boolean; finishReason: string; partsCount: number; rawText: string }
  | { ok: false; reason: "bad_json"; finishReason: string; partsCount: number; rawText: string };

function parseGeminiResponse(mode: "cover" | "barcode" | "shelf", geminiJson: unknown, maxShelfBooks = 30): ParseOutcome {
  const { finishReason, partsCount, rawText } = extractCandidateInfo(geminiJson);
  const stripped = stripMarkdownFences(rawText);

  if (mode === "shelf") {
    let parsed: unknown;
    try {
      parsed = JSON.parse(stripped || "{}");
    } catch {
      return { ok: false, reason: "bad_json", finishReason, partsCount, rawText };
    }
    const data = normalizeShelfData(parsed, maxShelfBooks);
    return { ok: true, data, empty: data.books.length === 0, finishReason, partsCount, rawText };
  }

  // Empty model output in cover/barcode mode: do NOT treat as 502; return
  // normalized null fields with empty=true so the caller can retry once.
  if (!stripped) {
    const data = mode === "cover" ? emptyCoverResult() : emptyBarcodeResult();
    return { ok: true, data, empty: true, finishReason, partsCount, rawText };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(stripped);
  } catch {
    return { ok: false, reason: "bad_json", finishReason, partsCount, rawText };
  }

  const data = mode === "cover" ? normalizeCoverData(parsed) : normalizeBarcodeData(parsed);
  return {
    ok: true,
    data,
    empty: isEmptyCoverOrBarcode(mode, data),
    finishReason,
    partsCount,
    rawText,
  };
}

interface GeminiResponseLike {
  ok: boolean;
  status: number;
  json: () => Promise<unknown>;
  text: () => Promise<string>;
}

// Executes the Gemini call with one retry on empty cover/barcode responses
// within a shared totalTimeoutMs budget. Any error on attempt 1 returns 502;
// any error/timeout/non-ok while fetching OR reading the body on attempt 2
// after an empty attempt 1 falls back to HTTP 200 ok:true with null fields.
async function executeVisionRequest(
  mode: "cover" | "barcode" | "shelf",
  callGemini: (timeoutMs: number) => Promise<GeminiResponseLike>,
  opts: { maxShelfBooks?: number; totalTimeoutMs?: number; logger?: Pick<Console, "log" | "error"> } = {}
): Promise<{ status: number; body: Record<string, unknown> }> {
  const maxShelfBooks = opts.maxShelfBooks ?? 30;
  const totalTimeoutMs = opts.totalTimeoutMs ?? 20000;
  const logger = opts.logger ?? console;
  const maxAttempts = mode === "shelf" ? 1 : 2;
  const deadline = Date.now() + totalTimeoutMs;

  try {
    let lastEmptyData: CoverResult | BarcodeResult | null = null;

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      const remainingMs = deadline - Date.now();
      if (attempt > 1 && remainingMs < 1500) {
        logger.log(
          `vision-extract [${mode} attempt ${attempt}] skipped retry (remainingMs=${remainingMs})`
        );
        break;
      }

      let geminiRes: GeminiResponseLike;
      let geminiJson: unknown;
      try {
        geminiRes = await callGemini(Math.max(1000, remainingMs));

        if (!geminiRes.ok) {
          const errText = await geminiRes.text().catch(() => "");
          logger.error(`Gemini ${geminiRes.status} [${mode} attempt ${attempt}]:`, errText.slice(0, 300));
          if (attempt > 1 && lastEmptyData) break;
          return {
            status: 502,
            body: {
              ok: false,
              reason: `gemini_http_${geminiRes.status}`,
              error:
                "Couldn't read the image. Try a clearer photo or enter details manually.",
            },
          };
        }

        // Keep body reading inside the same try/catch so a timeout while
        // reading the retry response body degrades to ok:true null fields
        // instead of throwing 502.
        geminiJson = await geminiRes.json();
      } catch (err) {
        if (attempt > 1 && lastEmptyData) {
          logger.error(`vision-extract [${mode} attempt ${attempt}] retry failed:`, err);
          break;
        }
        throw err;
      }

      const outcome = parseGeminiResponse(mode, geminiJson, maxShelfBooks);

      // Diagnostic log (never logs image data or any API key).
      logger.log(
        `vision-extract [${mode} attempt ${attempt}] finishReason=${outcome.finishReason} parts=${outcome.partsCount} raw=${JSON.stringify(outcome.rawText.slice(0, 200))}`
      );

      if (!outcome.ok) {
        logger.error("Unparseable Gemini output:", outcome.rawText.slice(0, 200));
        if (attempt > 1 && lastEmptyData) break;
        return {
          status: 502,
          body: {
            ok: false,
            reason: "bad_json",
            error:
              "Couldn't read the image. Try a clearer photo or enter details manually.",
          },
        };
      }

      if (mode === "shelf" || !outcome.empty) {
        return { status: 200, body: { ok: true, mode, data: outcome.data } };
      }

      // Cover/barcode returned empty — remember null-field shape and retry once.
      lastEmptyData = outcome.data as CoverResult | BarcodeResult;
    }

    // Retry was also empty (or skipped/failed after an empty first read):
    // return ok:true with null fields so the app tells the user it couldn't
    // read the cover instead of showing a 5xx service error.
    const fallback =
      lastEmptyData ?? (mode === "cover" ? emptyCoverResult() : emptyBarcodeResult());
    return { status: 200, body: { ok: true, mode, data: fallback } };
  } catch (err) {
    // AbortError/TimeoutError = 20 s total timeout; any other network/body failure lands here too.
    const isTimeout = err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError");
    logger.error("vision-extract error:", err);
    return {
      status: 502,
      body: {
        ok: false,
        reason: isTimeout ? "timeout" : "network_error",
        error:
          "Couldn't read the image. Try a clearer photo or enter details manually.",
      },
    };
  }
}

// END_PARSE_HELPERS

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: CORS_HEADERS });
  }

  // JWT check — prevents unauthenticated Gemini quota burn.
  const authHeader = req.headers.get("Authorization");
  if (!authHeader) return jsonResponse({ error: "Unauthorized" }, 401);

  const supabase = createClient(
    Deno.env.get("SUPABASE_URL")!,
    Deno.env.get("SUPABASE_ANON_KEY")!,
    { global: { headers: { Authorization: authHeader } } }
  );
  const {
    data: { user },
    error: authErr,
  } = await supabase.auth.getUser();
  if (authErr || !user) return jsonResponse({ error: "Unauthorized" }, 401);

  let body: { imageBase64?: string; mimeType?: string; mode?: string };
  try {
    body = await req.json();
  } catch {
    return jsonResponse({ error: "Invalid JSON body" }, 400);
  }

  const { imageBase64, mimeType, mode } = body;

  if (!mode || !ALLOWED_MODES.includes(mode)) {
    return jsonResponse(
      { error: "mode must be 'cover', 'barcode', or 'shelf'" },
      400
    );
  }
  if (!mimeType || !ALLOWED_MIME_TYPES.includes(mimeType)) {
    return jsonResponse(
      { error: "mimeType must be image/jpeg, image/png, or image/webp" },
      400
    );
  }
  if (!imageBase64 || imageBase64.length === 0) {
    return jsonResponse({ error: "imageBase64 is required" }, 400);
  }

  // base64 is ~4/3 the binary size — multiply by 0.75 to estimate decoded bytes.
  if (imageBase64.length * 0.75 > MAX_IMAGE_BYTES) {
    return jsonResponse({ error: "Image too large (max 20 MB)" }, 400);
  }

  const apiKey = Deno.env.get("GEMINI_API_KEY");
  if (!apiKey) {
    console.error("GEMINI_API_KEY secret not set");
    return jsonResponse(
      { ok: false, error: "Image reading is not available right now. Please enter book details manually." },
      503
    );
  }

  const typedMode = mode as "cover" | "barcode" | "shelf";
  const requestPayload = JSON.stringify({
    contents: [
      {
        parts: [
          {
            inlineData: {
              mimeType,
              data: imageBase64,
            },
          },
          {
            text: PROMPTS[typedMode],
          },
        ],
      },
    ],
    generationConfig: {
      responseMimeType: "application/json",
    },
  });

  const result = await executeVisionRequest(
    typedMode,
    (timeoutMs) =>
      fetch(`${GEMINI_ENDPOINT}?key=${apiKey}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: requestPayload,
        signal: AbortSignal.timeout(timeoutMs),
      }),
    { maxShelfBooks: SHELF_MAX_BOOKS, totalTimeoutMs: TOTAL_TIMEOUT_MS }
  );

  return jsonResponse(result.body, result.status);
});

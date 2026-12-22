// Unit tests for the pure response-parsing & retry helpers inside
// supabase/functions/vision-extract/index.ts.
//
// Extracts the exact BEGIN_PARSE_HELPERS..END_PARSE_HELPERS block from the
// Edge Function source, runs it via Node's native TypeScript support, and
// exercises: empty, array, numeric ISBN, multi-part (incl. thought parts),
// fenced JSON, normal, bad JSON, shelf mode, and retry flows (empty->good,
// empty->empty, empty->failed/body-timeout, first-attempt-failed). Zero deps.

const fs = require("fs");
const os = require("os");
const path = require("path");
const { pathToFileURL } = require("url");

const SRC_PATH = path.join(__dirname, "supabase/functions/vision-extract/index.ts");
const src = fs.readFileSync(SRC_PATH, "utf8");

const startMarker = "// BEGIN_PARSE_HELPERS";
const endMarker = "// END_PARSE_HELPERS";
const startIdx = src.indexOf(startMarker);
const endIdx = src.indexOf(endMarker);
if (startIdx === -1 || endIdx === -1 || endIdx <= startIdx) {
  console.error("FAIL  Could not locate parse helper markers in vision-extract/index.ts");
  process.exit(1);
}

const helperTs =
  src.slice(startIdx, endIdx) +
  "\nexport { extractCandidateInfo, stripMarkdownFences, normalizeCoverData, normalizeBarcodeData, normalizeShelfData, parseGeminiResponse, executeVisionRequest };\n";

let failures = 0;
function check(name, cond, detail = "") {
  console.log((cond ? "PASS" : "FAIL") + "  " + name + (detail ? "  [" + detail + "]" : ""));
  if (!cond) failures++;
}

function sameJson(a, b) {
  return JSON.stringify(a) === JSON.stringify(b);
}

function makeOkRes(payload) {
  return {
    ok: true,
    status: 200,
    json: async () => payload,
    text: async () => JSON.stringify(payload),
  };
}

function makeErrRes(status, text = "upstream error") {
  return {
    ok: false,
    status,
    json: async () => ({ error: text }),
    text: async () => text,
  };
}

function timeoutErr() {
  const e = new Error("The operation was aborted due to timeout");
  e.name = "TimeoutError";
  return e;
}

const silentLogger = { log: () => {}, error: () => {} };

(async () => {
  const tmpFile = path.join(os.tmpdir(), `vision-extract-helpers-${process.pid}.mts`);
  fs.writeFileSync(tmpFile, helperTs, "utf8");
  let mod;
  try {
    mod = await import(pathToFileURL(tmpFile).href);
  } finally {
    fs.rmSync(tmpFile, { force: true });
  }

  const { parseGeminiResponse, executeVisionRequest } = mod;

  // 1. Normal cover response (strips extra keys, trims whitespace, keeps only expected fields)
  {
    const res = parseGeminiResponse("cover", {
      candidates: [{
        finishReason: "STOP",
        content: {
          parts: [{
            text: JSON.stringify({
              title: "  Dune  ",
              author: "Frank Herbert",
              credits: "  Illustrated by John Schoenherr  ",
              isbn: "",
              confidence: "high",
              extraField: "should-be-dropped",
            }),
          }],
        },
      }],
    });
    const expected = { title: "Dune", author: "Frank Herbert", credits: "Illustrated by John Schoenherr", isbn: null, confidence: "high" };
    check("normal cover: parses expected fields incl. trimmed credits", res.ok && !res.empty && sameJson(res.data, expected), JSON.stringify(res.data));
    check("normal cover: captures finishReason & partsCount", res.finishReason === "STOP" && res.partsCount === 1);

    // Non-string or blank credits become null
    const blankCredits = parseGeminiResponse("cover", {
      candidates: [{
        finishReason: "STOP",
        content: {
          parts: [{ text: '{"title":"Dune","author":"Frank Herbert","credits":"   ","isbn":null,"confidence":"high"}' }],
        },
      }],
    });
    check("cover blank credits: normalized to null", blankCredits.ok && !blankCredits.empty && blankCredits.data.credits === null, JSON.stringify(blankCredits.data));

    const nonStringCredits = parseGeminiResponse("cover", {
      candidates: [{
        finishReason: "STOP",
        content: {
          parts: [{ text: '{"title":"Dune","author":"Frank Herbert","credits":123,"isbn":null,"confidence":"high"}' }],
        },
      }],
    });
    check("cover non-string credits: normalized to null", nonStringCredits.ok && !nonStringCredits.empty && nonStringCredits.data.credits === null, JSON.stringify(nonStringCredits.data));

    // Credits alone (no title, no isbn) must NOT count as a successful read
    const creditsOnly = parseGeminiResponse("cover", {
      candidates: [{
        finishReason: "STOP",
        content: {
          parts: [{ text: '{"title":null,"author":null,"credits":"Tove Jansson","isbn":null,"confidence":"low"}' }],
        },
      }],
    });
    check("cover credits alone: treated as empty read", creditsOnly.ok && creditsOnly.empty && creditsOnly.data.credits === "Tove Jansson", JSON.stringify(creditsOnly));
  }

  // 2. Normal barcode response
  {
    const res = parseGeminiResponse("barcode", {
      candidates: [{
        finishReason: "STOP",
        content: {
          parts: [{ text: '{"isbn":"9780441172719","confidence":"high","noise":123}' }],
        },
      }],
    });
    const expected = { isbn: "9780441172719", confidence: "high" };
    check("normal barcode: parses expected fields only", res.ok && !res.empty && sameJson(res.data, expected), JSON.stringify(res.data));
  }

  // 3. Numeric ISBN (converted to string for isbn only, in both cover and barcode modes)
  {
    const coverNum = parseGeminiResponse("cover", {
      candidates: [{
        finishReason: "STOP",
        content: {
          parts: [{ text: '{"title":"In a Cottage in a Wood","author":"Cass Green","isbn":9780008275990,"confidence":"high"}' }],
        },
      }],
    });
    const expectedCover = {
      title: "In a Cottage in a Wood",
      author: "Cass Green",
      credits: null,
      isbn: "9780008275990",
      confidence: "high",
    };
    check("numeric isbn (cover): converts number to string", coverNum.ok && !coverNum.empty && sameJson(coverNum.data, expectedCover), JSON.stringify(coverNum.data));

    const barcodeNum = parseGeminiResponse("barcode", {
      candidates: [{
        finishReason: "STOP",
        content: {
          parts: [{ text: '{"isbn":9780008275990,"confidence":"high"}' }],
        },
      }],
    });
    const expectedBarcode = { isbn: "9780008275990", confidence: "high" };
    check("numeric isbn (barcode): converts number to string", barcodeNum.ok && !barcodeNum.empty && sameJson(barcodeNum.data, expectedBarcode), JSON.stringify(barcodeNum.data));
  }

  // 4. One-item array responses (cover & barcode)
  {
    const coverArr = parseGeminiResponse("cover", {
      candidates: [{
        finishReason: "STOP",
        content: {
          parts: [{ text: '[{"title":"The Hobbit","author":"J.R.R. Tolkien","credits":"Tove Jansson","isbn":null,"confidence":"high"}]' }],
        },
      }],
    });
    const expected = { title: "The Hobbit", author: "J.R.R. Tolkien", credits: "Tove Jansson", isbn: null, confidence: "high" };
    check("array cover: unwraps one-item array", coverArr.ok && !coverArr.empty && sameJson(coverArr.data, expected), JSON.stringify(coverArr.data));

    const barcodeArr = parseGeminiResponse("barcode", {
      candidates: [{
        finishReason: "STOP",
        content: {
          parts: [{ text: '[{"isbn":"9780547928227","confidence":"medium"}]' }],
        },
      }],
    });
    check("array barcode: unwraps one-item array", barcodeArr.ok && !barcodeArr.empty && sameJson(barcodeArr.data, { isbn: "9780547928227", confidence: "medium" }));

    const multiArr = parseGeminiResponse("cover", {
      candidates: [{
        finishReason: "STOP",
        content: {
          parts: [{ text: '[{"title":"A"},{"title":"B"}]' }],
        },
      }],
    });
    const nullCover = { title: null, author: null, credits: null, isbn: null, confidence: null };
    check("multi-item array cover: treated as empty with null fields", multiArr.ok && multiArr.empty && sameJson(multiArr.data, nullCover));
  }

  // 5. Multi-part responses (thought part skipped + split text parts joined)
  {
    const thoughtPlusJson = parseGeminiResponse("cover", {
      candidates: [{
        finishReason: "STOP",
        content: {
          parts: [
            { thought: true, text: "Let me look at the cover... It says The Hobbit." },
            { text: '{"title":"The Hobbit","author":"J.R.R. Tolkien","isbn":null,"confidence":"high"}' },
          ],
        },
      }],
    });
    check(
      "multi-part with thought: skips thought part and parses JSON",
      thoughtPlusJson.ok && !thoughtPlusJson.empty && thoughtPlusJson.partsCount === 2 &&
      thoughtPlusJson.data.title === "The Hobbit" && thoughtPlusJson.data.author === "J.R.R. Tolkien",
      JSON.stringify(thoughtPlusJson)
    );

    const splitParts = parseGeminiResponse("cover", {
      candidates: [{
        finishReason: "STOP",
        content: {
          parts: [
            { text: '{"title":"The ' },
            { text: 'Hobbit","author":"Tolkien","isbn":null,"confidence":"high"}' },
          ],
        },
      }],
    });
    check(
      "multi-part split JSON: joins text parts before parsing",
      splitParts.ok && !splitParts.empty && splitParts.partsCount === 2 &&
      splitParts.data.title === "The Hobbit" && splitParts.data.author === "Tolkien",
      JSON.stringify(splitParts.data)
    );
  }

  // 6. Fenced JSON responses
  {
    const fenced = parseGeminiResponse("cover", {
      candidates: [{
        finishReason: "STOP",
        content: {
          parts: [{ text: '```json\n{"title":"1984","author":"George Orwell","isbn":null,"confidence":"high"}\n```' }],
        },
      }],
    });
    check(
      "fenced JSON: strips markdown fences and parses",
      fenced.ok && !fenced.empty && fenced.data.title === "1984" && fenced.data.author === "George Orwell",
      JSON.stringify(fenced.data)
    );
  }

  // 7. Empty responses (must be ok:true, empty:true, null fields — never 502)
  {
    const nullCover = { title: null, author: null, credits: null, isbn: null, confidence: null };
    const nullBarcode = { isbn: null, confidence: null };

    const cases = [
      ["missing candidates", {}],
      ["empty parts array", { candidates: [{ finishReason: "SAFETY", content: { parts: [] } }] }],
      ["blank text", { candidates: [{ finishReason: "STOP", content: { parts: [{ text: "   " }] } }] }],
      ["thought-only part", { candidates: [{ finishReason: "MAX_TOKENS", content: { parts: [{ thought: true, text: "thinking..." }] } }] }],
      ["empty JSON object", { candidates: [{ finishReason: "STOP", content: { parts: [{ text: "{}" }] } }] }],
      ["empty JSON array", { candidates: [{ finishReason: "STOP", content: { parts: [{ text: "[]" }] } }] }],
    ];

    for (const [label, payload] of cases) {
      const c = parseGeminiResponse("cover", payload);
      check(`empty cover (${label}): ok=true, empty=true, null fields`, c.ok && c.empty && sameJson(c.data, nullCover), JSON.stringify(c.data));
      const b = parseGeminiResponse("barcode", payload);
      check(`empty barcode (${label}): ok=true, empty=true, null fields`, b.ok && b.empty && sameJson(b.data, nullBarcode), JSON.stringify(b.data));
    }
  }

  // 8. Malformed non-JSON output -> bad_json
  {
    const bad = parseGeminiResponse("cover", {
      candidates: [{
        finishReason: "STOP",
        content: { parts: [{ text: "Sorry, I cannot read this image." }] },
      }],
    });
    check("malformed prose: returns ok=false reason=bad_json", !bad.ok && bad.reason === "bad_json", JSON.stringify(bad));
  }

  // 9. Shelf mode unchanged
  {
    const shelf = parseGeminiResponse("shelf", {
      candidates: [{
        finishReason: "STOP",
        content: {
          parts: [{
            text: JSON.stringify({
              books: [
                { title: "Dune", author: "Frank Herbert", confidence: "high" },
                { title: null, author: "Ghost", confidence: "high" },
                { title: "1984", author: "George Orwell", confidence: "weird" },
              ],
            }),
          }],
        },
      }],
    }, 30);
    const expected = {
      books: [
        { title: "Dune", author: "Frank Herbert", confidence: "high" },
        { title: "1984", author: "George Orwell", confidence: "low" },
      ],
    };
    check("shelf mode: behavior unchanged", shelf.ok && sameJson(shelf.data, expected), JSON.stringify(shelf.data));
  }

  // 10. Retry behavior (executeVisionRequest)
  const emptyGemini = { candidates: [{ finishReason: "STOP", content: { parts: [{ text: "{}" }] } }] };
  const creditsOnlyGemini = {
    candidates: [{
      finishReason: "STOP",
      content: { parts: [{ text: '{"title":null,"author":null,"credits":"Tove Jansson","isbn":null,"confidence":"low"}' }] },
    }],
  };
  const goodCoverGemini = {
    candidates: [{
      finishReason: "STOP",
      content: { parts: [{ text: '{"title":"The Hobbit","author":"J.R.R. Tolkien","credits":"Tove Jansson","isbn":null,"confidence":"high"}' }] },
    }],
  };
  const nullCover = { title: null, author: null, credits: null, isbn: null, confidence: null };

  // 10a. Empty then good -> 2 calls, HTTP 200 with book data
  {
    let calls = 0;
    const res = await executeVisionRequest("cover", async () => {
      calls++;
      return makeOkRes(calls === 1 ? emptyGemini : goodCoverGemini);
    }, { logger: silentLogger });
    check(
      "retry (empty then good): 2 calls, returns 200 with recovered book",
      calls === 2 && res.status === 200 && res.body.ok === true && res.body.data.title === "The Hobbit" && res.body.data.credits === "Tove Jansson",
      `calls=${calls} status=${res.status} body=${JSON.stringify(res.body)}`
    );
  }

  // 10a2. Credits-only first attempt triggers retry
  {
    let calls = 0;
    const res = await executeVisionRequest("cover", async () => {
      calls++;
      return makeOkRes(calls === 1 ? creditsOnlyGemini : goodCoverGemini);
    }, { logger: silentLogger });
    check(
      "retry (credits-only then good): credits alone triggers retry and recovers book",
      calls === 2 && res.status === 200 && res.body.ok === true && res.body.data.title === "The Hobbit",
      `calls=${calls} status=${res.status} body=${JSON.stringify(res.body)}`
    );
  }

  // 10b. Empty twice -> 2 calls, HTTP 200 ok:true with null fields (never 502)
  {
    let calls = 0;
    const res = await executeVisionRequest("cover", async () => {
      calls++;
      return makeOkRes(emptyGemini);
    }, { logger: silentLogger });
    check(
      "retry (empty twice): 2 calls, returns 200 ok:true with null fields",
      calls === 2 && res.status === 200 && res.body.ok === true && sameJson(res.body.data, nullCover),
      `calls=${calls} status=${res.status} body=${JSON.stringify(res.body)}`
    );
  }

  // 10c. Empty then retry fetch timeout -> 2 calls, returns 200 ok:true with null fields
  {
    let calls = 0;
    const res = await executeVisionRequest("cover", async () => {
      calls++;
      if (calls === 1) return makeOkRes(emptyGemini);
      throw timeoutErr();
    }, { logger: silentLogger });
    check(
      "retry (empty then fetch timeout): returns 200 ok:true with null fields",
      calls === 2 && res.status === 200 && res.body.ok === true && sameJson(res.body.data, nullCover),
      `calls=${calls} status=${res.status} body=${JSON.stringify(res.body)}`
    );
  }

  // 10d. Empty then timeout while READING retry's response body -> returns 200 ok:true with null fields
  {
    let calls = 0;
    const res = await executeVisionRequest("cover", async () => {
      calls++;
      if (calls === 1) return makeOkRes(emptyGemini);
      return {
        ok: true,
        status: 200,
        json: async () => { throw timeoutErr(); },
        text: async () => "",
      };
    }, { logger: silentLogger });
    check(
      "retry (empty then body-read timeout): returns 200 ok:true with null fields",
      calls === 2 && res.status === 200 && res.body.ok === true && sameJson(res.body.data, nullCover),
      `calls=${calls} status=${res.status} body=${JSON.stringify(res.body)}`
    );
  }

  // 10e. Empty then retry HTTP 500 -> returns 200 ok:true with null fields
  {
    let calls = 0;
    const res = await executeVisionRequest("cover", async () => {
      calls++;
      if (calls === 1) return makeOkRes(emptyGemini);
      return makeErrRes(500, "internal error");
    }, { logger: silentLogger });
    check(
      "retry (empty then HTTP 500): returns 200 ok:true with null fields",
      calls === 2 && res.status === 200 && res.body.ok === true && sameJson(res.body.data, nullCover),
      `calls=${calls} status=${res.status} body=${JSON.stringify(res.body)}`
    );
  }

  // 10f. A passing failure on the first attempt is retried and recovers
  const garbled = { candidates: [{ finishReason: "STOP", content: { parts: [{ text: '{"title":"Termin' }] } }] };
  const failures1 = {
    "HTTP 503": () => makeErrRes(503, "overloaded"),
    "fetch timeout": () => { throw timeoutErr(); },
    "body-read timeout": () => ({ ok: true, status: 200, json: async () => { throw timeoutErr(); }, text: async () => "" }),
    "dropped connection": () => { throw new TypeError("connection reset"); },
    "garbled JSON": () => makeOkRes(garbled),
  };
  for (const [name, fail] of Object.entries(failures1)) {
    let calls = 0;
    const res = await executeVisionRequest("cover", async () => (++calls === 1 ? fail() : makeOkRes(goodCoverGemini)), { logger: silentLogger, retryDelayMs: 1 });
    check(`retry (${name} then good): recovers the book`,
      calls === 2 && res.status === 200 && res.body.data.title === "The Hobbit", `calls=${calls} status=${res.status}`);
  }

  // 10g. Both attempts fail -> 502 with the reason
  for (const [name, reason] of [["HTTP 503", "gemini_http_503"], ["fetch timeout", "timeout"], ["dropped connection", "network_error"], ["garbled JSON", "bad_json"]]) {
    let calls = 0;
    const res = await executeVisionRequest("cover", async () => { calls++; return failures1[name](); }, { logger: silentLogger, retryDelayMs: 1 });
    check(`${name} twice: 2 calls, returns 502 ${reason}`, calls === 2 && res.status === 502 && res.body.reason === reason, `calls=${calls} ${JSON.stringify(res.body)}`);
  }

  // 10g2. Failure then empty -> 200 null fields; quota/bad request -> no retry
  {
    let calls = 0;
    let res = await executeVisionRequest("cover", async () => (++calls === 1 ? makeErrRes(503) : makeOkRes(emptyGemini)), { logger: silentLogger, retryDelayMs: 1 });
    check("retry (HTTP 503 then empty): returns 200 with null fields", calls === 2 && res.status === 200 && sameJson(res.body.data, nullCover));
    calls = 0;
    res = await executeVisionRequest("cover", async () => { calls++; return makeErrRes(429, "quota"); }, { logger: silentLogger, retryDelayMs: 1 });
    check("HTTP 429: 1 call (no retry), returns 502", calls === 1 && res.status === 502 && res.body.reason === "gemini_http_429");
    calls = 0;
    res = await executeVisionRequest("shelf", async () => { calls++; return makeErrRes(503); }, { logger: silentLogger, retryDelayMs: 1 });
    check("shelf mode HTTP 503: 1 call (no retry), returns 502", calls === 1 && res.status === 502);
  }

  // 10g3. A stalled first attempt leaves time for the second
  {
    const limits = [];
    await executeVisionRequest("cover", async (ms) => { limits.push(ms); throw timeoutErr(); }, { logger: silentLogger, retryDelayMs: 1, totalTimeoutMs: 20000 });
    check("first attempt may use at most 60% of the time", limits[0] <= 12000 && limits[0] > 11000 && limits[1] > 12000, limits.join());
  }

  // 10h. Shelf mode does not retry even when empty
  {
    let calls = 0;
    const res = await executeVisionRequest("shelf", async () => {
      calls++;
      return makeOkRes(emptyGemini);
    }, { logger: silentLogger });
    check(
      "shelf mode empty: 1 call (no retry), returns 200 {books:[]}",
      calls === 1 && res.status === 200 && res.body.ok === true && sameJson(res.body.data, { books: [] }),
      `calls=${calls} status=${res.status} body=${JSON.stringify(res.body)}`
    );
  }

  console.log(failures === 0 ? "\nALL VISION-PARSE CHECKS PASSED" : `\n${failures} FAILURES`);
  process.exit(failures ? 1 : 0);
})().catch((e) => {
  console.error("FATAL:", e);
  process.exit(1);
});

// Unit tests for the pure response-parsing helpers inside
// supabase/functions/vision-extract/index.ts.
//
// Extracts the exact BEGIN_PARSE_HELPERS..END_PARSE_HELPERS block from the
// Edge Function source, runs it via Node's native TypeScript support, and
// exercises: empty, array, multi-part (incl. thought parts), fenced JSON,
// normal, bad JSON, and shelf-mode responses. Zero external dependencies.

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
  "\nexport { extractCandidateInfo, stripMarkdownFences, normalizeCoverData, normalizeBarcodeData, normalizeShelfData, parseGeminiResponse };\n";

let failures = 0;
function check(name, cond, detail = "") {
  console.log((cond ? "PASS" : "FAIL") + "  " + name + (detail ? "  [" + detail + "]" : ""));
  if (!cond) failures++;
}

function sameJson(a, b) {
  return JSON.stringify(a) === JSON.stringify(b);
}

(async () => {
  const tmpFile = path.join(os.tmpdir(), `vision-extract-helpers-${process.pid}.mts`);
  fs.writeFileSync(tmpFile, helperTs, "utf8");
  let mod;
  try {
    mod = await import(pathToFileURL(tmpFile).href);
  } finally {
    fs.rmSync(tmpFile, { force: true });
  }

  const { parseGeminiResponse } = mod;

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
              isbn: "",
              confidence: "high",
              extraField: "should-be-dropped",
            }),
          }],
        },
      }],
    });
    const expected = { title: "Dune", author: "Frank Herbert", isbn: null, confidence: "high" };
    check("normal cover: parses expected fields only", res.ok && !res.empty && sameJson(res.data, expected), JSON.stringify(res.data));
    check("normal cover: captures finishReason & partsCount", res.finishReason === "STOP" && res.partsCount === 1);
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

  // 3. One-item array responses (cover & barcode)
  {
    const coverArr = parseGeminiResponse("cover", {
      candidates: [{
        finishReason: "STOP",
        content: {
          parts: [{ text: '[{"title":"The Hobbit","author":"J.R.R. Tolkien","isbn":null,"confidence":"high"}]' }],
        },
      }],
    });
    const expected = { title: "The Hobbit", author: "J.R.R. Tolkien", isbn: null, confidence: "high" };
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
    const nullCover = { title: null, author: null, isbn: null, confidence: null };
    check("multi-item array cover: treated as empty with null fields", multiArr.ok && multiArr.empty && sameJson(multiArr.data, nullCover));
  }

  // 4. Multi-part responses (thought part skipped + split text parts joined)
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

  // 5. Fenced JSON responses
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

  // 6. Empty responses (must be ok:true, empty:true, null fields — never 502)
  {
    const nullCover = { title: null, author: null, isbn: null, confidence: null };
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

  // 7. Malformed non-JSON output -> bad_json
  {
    const bad = parseGeminiResponse("cover", {
      candidates: [{
        finishReason: "STOP",
        content: { parts: [{ text: "Sorry, I cannot read this image." }] },
      }],
    });
    check("malformed prose: returns ok=false reason=bad_json", !bad.ok && bad.reason === "bad_json", JSON.stringify(bad));
  }

  // 8. Shelf mode unchanged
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

  console.log(failures === 0 ? "\nALL VISION-PARSE CHECKS PASSED" : `\n${failures} FAILURES`);
  process.exit(failures ? 1 : 0);
})().catch((e) => {
  console.error("FATAL:", e);
  process.exit(1);
});

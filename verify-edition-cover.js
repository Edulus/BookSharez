// Checks the cover search in isbn-lookup: this edition's own cover first, then
// the closest other edition's, marked as borrowed. Runs the
// BEGIN_COVER_HELPERS block in Node (22.18+ strips types). No network.
const fs = require("fs");
const os = require("os");
const path = require("path");
const { pathToFileURL } = require("url");

const src = fs.readFileSync(path.join(__dirname, "supabase/functions/isbn-lookup/index.ts"), "utf8");
const block = src.split("// BEGIN_COVER_HELPERS")[1].split("// END_COVER_HELPERS")[0];
const tmp = path.join(os.tmpdir(), `edition-cover-${process.pid}.mts`);

let failed = 0;
function check(name, ok, detail = "") {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : `  (${detail})`}`);
  if (!ok) failed++;
}

const eng = [{ key: "/languages/eng" }], fre = [{ key: "/languages/fre" }];
const WORK = [{ key: "/works/OL3054826W" }];
const pocket = { key: "/books/OL24365289M", title: "Lancashire (Ordnance Survey Street Atlases)", publishers: ["Ordnance Survey", "George Philip"], publish_date: "1997", languages: eng, works: WORK };
const hardcover = { key: "/books/OL7788904M", title: "Lancashire (Ordnance Survey Street Atlases)", publishers: ["George Philip"], publish_date: "January 1, 1999", covers: [365374] };
const spiral = { ...hardcover, key: "/books/OL7788905M", covers: undefined };

(async () => {
  fs.writeFileSync(tmp, block + "\nexport { pickEditionCover, lookupOpenLibraryCover };\n");
  let pick, lookup;
  try { ({ pickEditionCover: pick, lookupOpenLibraryCover: lookup } = await import(pathToFileURL(tmp).href)); } finally { fs.rmSync(tmp, { force: true }); }
  const is = (name, got, want) => check(name, got === want, `got ${got}, wanted ${want}`);

  is("the atlas borrows the hardcover's cover", pick(pocket, [pocket, spiral, hardcover]), 365374);
  is("no edition has a cover", pick(pocket, [pocket, spiral]), 0);
  const own = { key: "a", title: "Dune", publishers: ["Ace"], publish_date: "1990", languages: eng };
  const ed = (id, extra) => ({ key: "e" + id, title: "Dune", covers: [id], languages: eng, ...extra });
  is("same publisher beats a closer year", pick(own, [ed(1, { publishers: ["Gollancz"], publish_date: "1990" }), ed(2, { publishers: ["ACE"], publish_date: "1977" })]), 2);
  is("then the closest year", pick(own, [ed(1, { publish_date: "1965" }), ed(2, { publish_date: "June 1991" }), ed(3, {})]), 2);
  is("a known matching language beats an unknown one", pick(own, [ed(1, { languages: undefined, publish_date: "1990" }), ed(2, { publish_date: "1970" })]), 2);
  is("a translation's cover is never used", pick(own, [ed(1, { languages: fre })]), 0);
  is("another title in the same work is never used", pick(own, [ed(1, { title: "Dune Messiah" })]), 0);
  is("subtitles and articles don't matter", pick({ key: "a", title: "The Hobbit" }, [ed(1, { title: "Hobbit: or There and Back Again" })]), 1);
  is("titles in other alphabets", pick({ key: "a", title: "Мастер и Маргарита" }, [ed(1, { title: "Мастер и Маргарита", languages: undefined })]), 1);
  is("Open Library's -1 means no cover", pick(own, [ed(-1)]), 0);
  is("messy records don't crash it", pick({ key: "a" }, [{}, null, { covers: null }]), 0);

  const answers = {};
  let asked = [], stalls = 0;
  globalThis.fetch = async (url) => {
    const p = String(url).replace("https://openlibrary.org", "").split("?")[0];
    asked.push(p);
    if (answers[p] instanceof Error) throw answers[p];
    if (stalls-- > 0) throw new Error("stalled");
    return { ok: p in answers, json: async () => answers[p] };
  };
  const isbnPath = "/isbn/9780540064434.json";
  answers[isbnPath] = pocket;
  answers["/works/OL3054826W/editions.json"] = { entries: [pocket, spiral, hardcover] };
  is("a borrowed cover is marked", await lookup("9780540064434"), "https://covers.openlibrary.org/b/id/365374-M.jpg#other-edition");
  stalls = 1;
  is("one stalled request is tried again", await lookup("9780540064434"), "https://covers.openlibrary.org/b/id/365374-M.jpg#other-edition");
  asked = [];
  answers[isbnPath] = { ...pocket, covers: [-1, 42] };
  is("the edition's own cover is not marked", await lookup("9780540064434"), "https://covers.openlibrary.org/b/id/42-M.jpg");
  is("and other editions are not asked for", asked.length, 1);
  answers[isbnPath] = { ...pocket, works: [{ key: "/evil/../x" }] };
  is("an odd work link is not followed", await lookup("9780540064434"), null);
  delete answers[isbnPath];
  is("an unknown ISBN finds nothing", await lookup("9780540064434"), null);
  console.error = () => {};
  answers[isbnPath] = new Error("timeout");
  is("a failed request finds nothing", await lookup("9780540064434"), null);

  console.log(failed ? `\n${failed} check(s) FAILED` : "\nAll edition cover checks passed");
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error("FAIL ", e.message); process.exit(1); });

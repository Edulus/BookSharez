// Checks that book-enrichment never shows another book's details: runs the
// BEGIN_MATCH_HELPERS block of the Edge Function in Node (22.18+ strips types).
const fs = require("fs");
const os = require("os");
const path = require("path");
const { pathToFileURL } = require("url");

const src = fs.readFileSync(path.join(__dirname, "supabase/functions/book-enrichment/index.ts"), "utf8");
const block = src.split("// BEGIN_MATCH_HELPERS")[1].split("// END_MATCH_HELPERS")[0];
const tmp = path.join(os.tmpdir(), `book-match-${process.pid}.mts`);

let failed = 0;
function check(name, ok) {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}`);
  if (!ok) failed++;
}

(async () => {
  fs.writeFileSync(tmp, block + "\nexport { isSameBook, matchingHits };\n");
  let isSameBook, matchingHits;
  try { ({ isSameBook, matchingHits } = await import(pathToFileURL(tmp).href)); } finally { fs.rmSync(tmp, { force: true }); }
  const same = (a, b) => isSameBook(a[0], a[1], b[0], b[1]);

  check("a street atlas is not a novel about witches",
    !same(["Lancashire Street Atlas. Pocket Ed", "Ordnance Survey"], ["The Lancashire Witches", "William Harrison Ainsworth"]));
  check("same title, different author", !same(["Emma", "Jane Austen"], ["Emma", "Alexander McCall Smith"]));
  check("a sequel is a different book", !same(["Dune", "Frank Herbert"], ["Dune Messiah", "Frank Herbert"]));
  check("a guide by someone else", !same(["The Hobbit", "J.R.R. Tolkien"], ["The Hobbit: A Study Guide", "Jane Smith"]));
  check("a common title without an author is not enough", !same(["Emma", null], ["Emma", "Jane Austen"]));
  check("an empty title matches nothing", !same(["", "Jane Austen"], ["", "Jane Austen"]));

  check("subtitle on one side", same(["The Hobbit", "J.R.R. Tolkien"], ["The Hobbit: or There and Back Again", "J. R. R. Tolkien"]));
  check("series in brackets", same(["The Fellowship of the Ring", "Tolkien, J. R. R."], ["The Fellowship of the Ring (The Lord of the Rings, #1)", "J.R.R. Tolkien"]));
  check("edition note after the title", same(["Lancashire Street Atlas. Pocket Ed", "Ordnance Survey"], ["Lancashire Street Atlas", "Ordnance Survey"]));
  check("accents, articles and apostrophes", same(["Hitchhiker’s Guide to the Galaxy", "Douglas Adams"], ["The Hitchhikers Guide to the Galaxy", "Douglas Adams"]) && same(["Les Misérables", "Victor Hugo"], ["Les Miserables", "Victor Hugo"]));
  check("one shared author of several", same(["Good Omens", "Terry Pratchett, Neil Gaiman"], ["Good Omens", "Neil Gaiman"]));
  check("titles in other alphabets", same(["Мастер и Маргарита", "Михаил Булгаков"], ["Мастер и Маргарита", "Михаил Булгаков"]));

  const hits = [
    { document: { id: 1, title: "The Lancashire Witches", users_count: 900 } },
    { document: { id: "2", title: "Dune: The Graphic Novel", users_count: 5000 } },
    { document: { id: 3, title: "Dune", users_count: 10 } },
    { document: { id: 4, title: "Dune", users_count: 80 } },
  ];
  check("exact titles come first, then the most read", JSON.stringify(matchingHits(hits, "Dune")) === "[4,3,2]");
  check("no match gives nothing", matchingHits(hits, "Lancashire Street Atlas").length === 0);
  check("title search results are checked before use", /isSameBook\(title, author, book\.title/.test(src));

  console.log(failed ? `\n${failed} check(s) FAILED` : "\nAll book match checks passed");
  process.exit(failed ? 1 : 0);
})();

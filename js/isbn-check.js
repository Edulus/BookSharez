// Spots a mistyped ISBN before we look it up. The last digit of every ISBN is
// worked out from the others, so any one wrong digit, and most pairs of
// swapped digits, show up.

const clean = (text) => String(text || "").replace(/[\s\-\u2010-\u2015]/g, "").toUpperCase();

function sumIsRight(isbn) {
  const digits = [...isbn].map((c) => (c === "X" ? 10 : Number(c)));
  return isbn.length === 13
    ? digits.reduce((sum, d, i) => sum + d * (i % 2 ? 3 : 1), 0) % 10 === 0
    : digits.reduce((sum, d, i) => sum + d * (10 - i), 0) % 11 === 0;
}

// state: "empty" | "typing" (nothing wrong so far) | "ok" | "wrong".
// canTry: the shape is right, so a book misprinted that way can still be looked up.
export function checkIsbn(text) {
  const isbn = clean(text);
  const result = (state, message, canTry = false) => ({ isbn, state, message, canTry });
  if (!isbn) return result("empty", "");
  if (/[^\dX]/.test(isbn)) return result("wrong", "An ISBN has only numbers, and sometimes an X at the end.");
  if (/X./.test(isbn) || (isbn.endsWith("X") && isbn.length > 10)) return result("wrong", "An X can only be the last character of a 10-digit ISBN.");
  if (isbn.length > 13) return result("wrong", `That's ${isbn.length} digits. An ISBN has 10 or 13.`);
  if (isbn.length === 13) {
    if (!/^97[89]/.test(isbn)) return result("wrong", "A 13-digit ISBN starts with 978 or 979. This may be the price barcode's number.");
    return sumIsRight(isbn) ? result("ok", "Looks right.") : result("wrong", "One of the digits looks wrong. Check it against the book.", true);
  }
  if (isbn.length === 10) {
    if (sumIsRight(isbn)) return result("ok", "Looks right.");
    // Could still be the start of a 13-digit one.
    return /^97[89]/.test(isbn) ? result("typing", "10 of 13 digits so far.") : result("wrong", "One of the digits looks wrong. Check it against the book.", true);
  }
  if (isbn.length === 9 && !/^97[89]/.test(isbn)) {
    // Two ways to be one short. A phone's number pad has no X, so a last X can be
    // left off. Books from before about 1970 have a 9-digit number: the ISBN
    // without its first 0. If both fit, English ISBNs start with 0 or 1.
    const needsX = /^\d+$/.test(isbn) && sumIsRight(isbn + "X"), needsZero = sumIsRight("0" + isbn);
    if (needsX && (!needsZero || /^[01]/.test(isbn))) {
      return { ...result("ok", "If it ends in X, you can leave that off. We'll add it."), isbn: isbn + "X" };
    }
    if (needsZero) return { ...result("ok", "Older 9-digit number. We'll add the 0 at the front."), isbn: "0" + isbn };
  }
  if (isbn.endsWith("X")) return result("wrong", `That's ${isbn.length} characters. An ISBN ending in X has 10.`);
  return result("typing", `${isbn.length} ${isbn.length === 1 ? "digit" : "digits"} so far. An ISBN has 10 or 13.`);
}

// Admin page for the one-book eBay Sandbox test (ebay-sandbox-test.html).
// All eBay work happens in the ebay-sandbox Edge Function, which checks that
// the signed-in user is the admin. Hiding buttons here is not the protection.

const el = (id) => document.getElementById(id);
const buttons = { connect: el("ebayConnect"), publish: el("ebayPublish"), withdraw: el("ebayWithdraw") };

async function callFunction(body) {
  const { data, error } = await supabaseClient.functions.invoke("ebay-sandbox", { body });
  if (!error) return data;
  const reply = await error.context?.json?.().catch(() => null);
  return { ok: false, denied: true, error: reply?.error || "Couldn't reach the ebay-sandbox function. Has it been deployed?" };
}

function show(result) {
  el("ebaySteps").replaceChildren(...(result.steps || []).map((text) => {
    const li = document.createElement("li");
    li.textContent = text;
    return li;
  }));
  el("ebayError").textContent = result.error || "";
  const link = el("ebayLink");
  link.hidden = !/^https:\/\/www\.sandbox\.ebay\.com\/itm\/\w+$/.test(result.url || "");
  if (!link.hidden) link.href = result.url;
}

function setReady(allowed, connected) {
  buttons.connect.disabled = !allowed;
  buttons.publish.disabled = buttons.withdraw.disabled = !(allowed && connected);
  el("ebayStatus").textContent = !allowed ? "Not available." : connected ? "Test seller connected." : "Test seller not connected yet.";
}

async function run(action, message) {
  setReady(false, false);
  show({});
  el("ebayStatus").textContent = message;
  const result = await callFunction({ action });
  if (action === "connect" && result.ok && result.url.startsWith("https://auth.sandbox.ebay.com/")) {
    window.location.href = result.url;
    return;
  }
  await refresh();
  show(result);
}

async function refresh() {
  const status = await callFunction({ action: "status" });
  setReady(!status.denied, status.connected === true);
  return status;
}

async function start() {
  const params = new URLSearchParams(window.location.search);
  const code = params.get("code"), state = params.get("state");
  const declined = params.has("declined") || params.has("error");
  // Take the one-time code out of the address bar and history straight away.
  if (window.location.search) window.history.replaceState(null, "", window.location.pathname);

  const { data: { session } } = await supabaseClient.auth.getSession();
  if (!session) {
    setReady(false, false);
    show({ error: "Log in to BookSharez first, then open this page again." });
    return;
  }
  let finished = null;
  if (code) {
    el("ebayStatus").textContent = "Finishing the eBay sign-in…";
    finished = await callFunction({ action: "finish", code, state });
  }
  const status = await refresh();
  show(finished || (declined ? { error: "eBay sign-in was cancelled." } : status));
}

buttons.connect.onclick = () => run("connect", "Opening eBay…");
buttons.publish.onclick = () => run("publish", "Listing the practice book… this can take a minute.");
buttons.withdraw.onclick = () => run("withdraw", "Taking the practice book down…");
start();

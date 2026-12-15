// Uptime-check voor ecomaioffice.nl. Geen afhankelijkheden: Node 20+ (fetch ingebouwd).
// Eén run = check; mislukt die, dan 60 s wachten en nog één check. Twee keer mis = storing.
// Storing: één open issue met label "storing" (geen tweede) + mail via Resend.
// Herstel: issue sluiten + mail "weer online".

export const DEFAULT_BASE = "https://ecomaioffice.nl";
export const PATHS = ["/health", "/"];
export const LABEL = "storing";

// Eén adres: timeout 10 s, 2 herkansingen. Alleen status 200 telt als goed.
export async function checkUrl(url, { fetchImpl = fetch, retries = 2, timeoutMs = 10000, pauseMs = 3000, sleep = defaultSleep } = {}) {
  let last = "";
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const res = await fetchImpl(url, { redirect: "follow", signal: AbortSignal.timeout(timeoutMs), headers: { "User-Agent": "ecomaioffice-uptime" } });
      if (res.status === 200) return { ok: true, url, status: 200 };
      last = "status " + res.status;
    } catch (error) {
      last = error && error.name === "TimeoutError" ? "geen antwoord binnen " + timeoutMs / 1000 + " s" : "geen verbinding";
    }
    if (attempt < retries) await sleep(pauseMs);
  }
  return { ok: false, url, status: last };
}

export async function checkAll(base, opts = {}) {
  const results = [];
  for (const path of PATHS) results.push(await checkUrl(base.replace(/\/$/, "") + path, opts));
  return { ok: results.every((r) => r.ok), results };
}

// Twee checks achter elkaar (met een pauze ertussen) moeten mislukken voor een storing.
export async function confirmedStatus(base, { gapMs = 60000, sleep = defaultSleep, ...opts } = {}) {
  const first = await checkAll(base, { sleep, ...opts });
  if (first.ok) return { down: false, checks: [first] };
  await sleep(gapMs);
  const second = await checkAll(base, { sleep, ...opts });
  return { down: !second.ok, checks: [first, second] };
}

// Wat er moet gebeuren, puur op basis van de stand. Los te testen.
export function decide({ down, openIssue }) {
  if (down && !openIssue) return "open";
  if (!down && openIssue) return "close";
  return "none";
}

function summary(checks) {
  const last = checks[checks.length - 1];
  return last.results.map((r) => "- " + r.url + ": " + (r.ok ? "ok" : r.status)).join("\n");
}

export function github({ token, repo, fetchImpl = fetch }) {
  const api = (path, init = {}) => fetchImpl("https://api.github.com/repos/" + repo + path, {
    ...init,
    headers: { Authorization: "Bearer " + token, Accept: "application/vnd.github+json", "Content-Type": "application/json", "User-Agent": "ecomaioffice-uptime" }
  }).then(async (res) => {
    if (!res.ok) throw new Error("GitHub " + res.status + " op " + path);
    return res.status === 204 ? null : res.json();
  });
  return {
    async openIssue() {
      const list = await api("/issues?state=open&labels=" + LABEL + "&per_page=5");
      return list.find((i) => !i.pull_request) || null;
    },
    create(title, body) { return api("/issues", { method: "POST", body: JSON.stringify({ title, body, labels: [LABEL] }) }); },
    async close(number, comment) {
      await api("/issues/" + number + "/comments", { method: "POST", body: JSON.stringify({ body: comment }) });
      return api("/issues/" + number, { method: "PATCH", body: JSON.stringify({ state: "closed", state_reason: "completed" }) });
    }
  };
}

export async function sendMail({ apiKey, to, from, subject, text, fetchImpl = fetch }) {
  if (!apiKey || !to) return { sent: false, reason: "RESEND_API_KEY of ALERT_MAIL_TO ontbreekt" };
  const res = await fetchImpl("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: "Bearer " + apiKey, "Content-Type": "application/json" },
    body: JSON.stringify({ from, to: to.split(",").map((s) => s.trim()).filter(Boolean), subject, text })
  });
  return res.ok ? { sent: true } : { sent: false, reason: "Resend " + res.status };
}

export async function run({ env = process.env, fetchImpl = fetch, sleep = defaultSleep, log = console.log } = {}) {
  const base = env.CHECK_BASE_URL || DEFAULT_BASE;
  const dry = env.DRY_RUN === "1" || env.DRY_RUN === "true";
  const status = await confirmedStatus(base, { fetchImpl, sleep, gapMs: Number(env.GAP_MS || 60000) });
  log((status.down ? "STORING" : status.checks.length > 1 ? "Eerste check mis, tweede goed" : "Online") + "\n" + summary(status.checks));

  const gh = env.GITHUB_TOKEN && env.GITHUB_REPOSITORY ? github({ token: env.GITHUB_TOKEN, repo: env.GITHUB_REPOSITORY, fetchImpl }) : null;
  const openIssue = gh ? await gh.openIssue() : null;
  const action = decide({ down: status.down, openIssue });
  const from = env.ALERT_MAIL_FROM || "Ecom AI Office <storing@ecomaioffice.nl>";
  const host = new URL(base).host;
  const when = new Date().toLocaleString("nl-NL", { timeZone: "Europe/Amsterdam" });
  if (action === "none") { log("Actie: geen"); return { action, status }; }

  const mail = action === "open"
    ? { subject: host + " is offline", text: host + " reageert niet (2 checks achter elkaar mislukt, " + when + ").\n\n" + summary(status.checks) + "\n\nJe krijgt een mail zodra hij weer online is." }
    : { subject: host + " is weer online", text: host + " is weer online (" + when + ").\n\n" + summary(status.checks) };
  if (dry) { log("DROOGLOOP, zou doen: " + action + " | mail: " + mail.subject); return { action, status, dry: true }; }

  if (action === "open" && gh) await gh.create(host + " is offline", "Twee checks achter elkaar mislukt (" + when + ").\n\n" + summary(status.checks) + "\n\nDit issue gaat vanzelf dicht als de site weer online is.");
  if (action === "close" && gh) await gh.close(openIssue.number, "Weer online (" + when + ").\n\n" + summary(status.checks));
  const sent = await sendMail({ apiKey: env.RESEND_API_KEY, to: env.ALERT_MAIL_TO, from, ...mail, fetchImpl });
  log("Actie: " + action + " | mail: " + (sent.sent ? "verstuurd" : "NIET verstuurd (" + sent.reason + ")"));
  if (!sent.sent) process.exitCode = 1; // rood kruisje = GitHub mailt je ook
  return { action, status, mail: sent };
}

function defaultSleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

if (import.meta.url === "file://" + process.argv[1]) {
  run().catch((error) => { console.error("Uptime-check fout: " + error.message); process.exitCode = 1; });
}

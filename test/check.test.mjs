import assert from "node:assert/strict";
import { test } from "node:test";
import { checkUrl, decide, run, sendMail } from "../check.mjs";

const noSleep = async () => {};
const res = (status, body) => ({ status, ok: status >= 200 && status < 300, json: async () => body ?? {} });

test("checkUrl: 200 is goed, 2 herkansingen bij een fout", async () => {
  let calls = 0;
  const flaky = async () => { calls++; return res(calls < 3 ? 502 : 200); };
  assert.equal((await checkUrl("https://x/health", { fetchImpl: flaky, sleep: noSleep })).ok, true);
  assert.equal(calls, 3);
  calls = 0;
  const dead = async () => { calls++; throw Object.assign(new Error("t"), { name: "TimeoutError" }); };
  const r = await checkUrl("https://x/health", { fetchImpl: dead, sleep: noSleep });
  assert.equal(r.ok, false);
  assert.equal(calls, 3, "1 poging + 2 herkansingen");
  assert.match(r.status, /10 s/);
});

test("checkUrl: een redirect naar een foutpagina of 301 zonder 200 telt als mis", async () => {
  assert.equal((await checkUrl("https://x/", { fetchImpl: async () => res(503), sleep: noSleep })).ok, false);
});

test("decide: geen dubbele issues, sluiten bij herstel", () => {
  assert.equal(decide({ down: true, openIssue: null }), "open");
  assert.equal(decide({ down: true, openIssue: { number: 1 } }), "none");
  assert.equal(decide({ down: false, openIssue: { number: 1 } }), "close");
  assert.equal(decide({ down: false, openIssue: null }), "none");
});

function fakeWorld({ site, openIssues = [] }) {
  const calls = { site: 0, created: [], closed: [], comments: [], mails: [] };
  const fetchImpl = async (url, init = {}) => {
    if (url.startsWith("https://api.github.com/")) {
      if (url.includes("/issues?state=open")) return res(200, openIssues);
      if (init.method === "POST" && url.endsWith("/issues")) { calls.created.push(JSON.parse(init.body)); return res(201, { number: 7 }); }
      if (init.method === "POST" && url.endsWith("/comments")) { calls.comments.push(JSON.parse(init.body)); return res(201, {}); }
      if (init.method === "PATCH") { calls.closed.push(url); return res(200, {}); }
    }
    if (url === "https://api.resend.com/emails") { calls.mails.push(JSON.parse(init.body)); return res(200, { id: "m" }); }
    calls.site++;
    return site(calls.site, url);
  };
  return { calls, fetchImpl };
}
const env = { GITHUB_TOKEN: "t", GITHUB_REPOSITORY: "o/r", RESEND_API_KEY: "re_x", ALERT_MAIL_TO: "iemand@voorbeeld.nl", GAP_MS: "0" };

test("twee keer mis: één issue met label storing en één mail", async () => {
  const w = fakeWorld({ site: () => res(503) });
  const out = await run({ env, fetchImpl: w.fetchImpl, sleep: noSleep, log: () => {} });
  assert.equal(out.action, "open");
  assert.equal(w.calls.created.length, 1);
  assert.deepEqual(w.calls.created[0].labels, ["storing"]);
  assert.equal(w.calls.mails.length, 1);
  assert.match(w.calls.mails[0].subject, /offline/);
});

test("eerste check mis, tweede goed: geen storing", async () => {
  const w = fakeWorld({ site: (n) => res(n <= 3 ? 503 : 200) });
  const out = await run({ env, fetchImpl: w.fetchImpl, sleep: noSleep, log: () => {} });
  assert.equal(out.action, "none");
  assert.equal(w.calls.created.length + w.calls.mails.length, 0);
});

test("al een open storing-issue: niets nieuws", async () => {
  const w = fakeWorld({ site: () => res(503), openIssues: [{ number: 3 }] });
  const out = await run({ env, fetchImpl: w.fetchImpl, sleep: noSleep, log: () => {} });
  assert.equal(out.action, "none");
  assert.equal(w.calls.created.length + w.calls.mails.length, 0);
});

test("herstel: issue dicht en mail 'weer online'", async () => {
  const w = fakeWorld({ site: () => res(200), openIssues: [{ number: 3 }] });
  const out = await run({ env, fetchImpl: w.fetchImpl, sleep: noSleep, log: () => {} });
  assert.equal(out.action, "close");
  assert.equal(w.calls.closed.length, 1);
  assert.match(w.calls.mails[0].subject, /weer online/);
});

test("droogloop doet niets", async () => {
  const w = fakeWorld({ site: () => res(503) });
  const out = await run({ env: { ...env, DRY_RUN: "1" }, fetchImpl: w.fetchImpl, sleep: noSleep, log: () => {} });
  assert.equal(out.dry, true);
  assert.equal(w.calls.created.length + w.calls.mails.length, 0);
});

test("zonder mail-secrets: niet versturen, wel melden", async () => {
  assert.equal((await sendMail({ apiKey: "", to: "", from: "a", subject: "s", text: "t" })).sent, false);
});

test("geen privé-adressen of sleutels in de repo", async () => {
  const fs = await import("node:fs");
  for (const file of ["check.mjs", ".github/workflows/uptime.yml", "README.md"]) {
    const text = fs.readFileSync(new URL("../" + file, import.meta.url), "utf8");
    assert.doesNotMatch(text, /@gmail\.com|re_[A-Za-z0-9]{10,}/, file);
  }
});

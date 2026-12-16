import test from "node:test";
import assert from "node:assert/strict";
import {
  parseFlop, formatFlop, parseArgs, positiveInt, extractMinerPairs, summarizeFlopscan, flopscanGate, exclusionReason, scoreMiner,
  rankCandidates, sizeEscrow, recoveryAction, promptFor, cleanReply, makeT, reasonText, parseMinimumEscrow, unknownOptions, UNIT, summarizeSkipped, nextClaimNonce, nonceFloorFrom, chainCachingFetch, newerVersion, multiplierText,
  registerLanguage, MESSAGES, PROMPTS, pickPrompt, recordMinerResult, minerFactor, minerCooling, applyMinerStats, feeEfficientPerSession,
  parseEndDate, timeLeft, splitKeystores, DEFAULT_END_DATE, hasLanguage,
} from "../lib.mjs";
import { MESSAGES as LEGACY, PROMPTS as LEGACY_PROMPTS } from "./fixtures/legacy-langs.mjs";

for (const lang of ["tr", "en"]) registerLanguage(lang, { messages: LEGACY[lang], prompts: LEGACY_PROMPTS[lang] });

const A = "5FNcP6DJeVoxipbzDsv77sHPQQnB93JcRK4yWnA4857pnJhU";
const B = "5CLZPDADxCbkvpVnYRb4yCQ5KX7VbzCeqnGZyHwruzB4YTjF";

test("parseFlop and formatFlop", () => {
  assert.equal(parseFlop("0.05"), 5n * 10n ** 16n);
  assert.equal(parseFlop("1"), UNIT);
  assert.equal(parseFlop(" 2.5 "), 25n * 10n ** 17n);
  assert.equal(parseFlop("0.00000002"), 2n * 10n ** 10n);
  assert.throws(() => parseFlop("-1"));
  assert.throws(() => parseFlop("1e-8"));
  assert.throws(() => parseFlop("0.0000000000000000001"));
  assert.equal(parseFlop("0,9"), parseFlop("0.9"), "Turkish decimal comma");
  assert.equal(parseFlop("3"), parseFlop("3.0"));
  assert.throws(() => parseFlop("3FLOP"));
  assert.throws(() => parseFlop("1,000.5"));
  assert.equal(formatFlop(5n * 10n ** 16n), "0.050000");
  assert.equal(formatFlop(42500000000000000n, 4), "0.0425");
  assert.equal(formatFlop(-UNIT), "-1.000000");
});

test("parseArgs and positiveInt", () => {
  const r = parseArgs(["spend", "--keystore", "w.json", "--budget=0.3", "--yes", "--no-wait", "--sessions", "4", "extra"]);
  assert.equal(r.command, "spend");
  assert.deepEqual(r.opts, { keystore: "w.json", budget: "0.3", yes: true, "no-wait": true, sessions: "4" });
  assert.deepEqual(r.rest, ["extra"]);
  const typed = parseArgs(["Spend", "—budget", "5", "-sessions", "2", "–max-per-session=3", "--Yes", "--prompt", "Merhaba dünya"]);
  assert.equal(typed.command, "spend");
  assert.deepEqual(typed.opts, { budget: "5", sessions: "2", "max-per-session": "3", yes: true, prompt: "Merhaba dünya" });
  assert.deepEqual(unknownOptions({ budget: "1", budgte: "5", "max-per-sesion": "3" }), ["--budgte", "--max-per-sesion"]);
  assert.equal(positiveInt("4", "sessions", 10), 4);
  assert.equal(positiveInt(undefined, "sessions", 10), 10);
  assert.equal(positiveInt("3.0", "sessions", 10), 3);
  assert.equal(positiveInt("3,0", "sessions", 10), 3);
  assert.equal(positiveInt(" 12 ", "sessions", 10), 12);
  assert.throws(() => positiveInt("3.5", "sessions", 10));
  assert.throws(() => positiveInt("3.", "sessions", 10));
  assert.throws(() => positiveInt("0", "sessions", 10), /--sessions/);
  assert.throws(() => positiveInt("abc", "sessions", 10));
  assert.throws(() => positiveInt(true, "sessions", 10));
});

test("extractMinerPairs reads both orders and drops non-miner links", () => {
  const text = [
    `Miner: ${A} endpoint https://Miner08.example.org/ (qwen3-8b)`,
    `https://m2.example.net:8443 -> ${B}`,
    `see https://github.com/flop-labs/network ${A}`,
    `bad ${A.slice(0, 40)} https://x.example.com`,
    `${B} http://insecure.example.com`,
  ].join("\n");
  assert.deepEqual(extractMinerPairs(text), [
    { address: A, endpoint: "https://miner08.example.org" },
    { address: B, endpoint: "https://m2.example.net:8443" },
  ]);
});

const NOW = 1796039805894;
const record = (over = {}) => ({
  isActive: true, blacklisted: false, availability: "available", calibration: { leaseState: "active" },
  workerBuild: { version: "0.1.544" },
  work: {
    settled: 18, inFlight: 3,
    recentSessions: [
      { paymentStatus: "LOCKED", status: "open", escrow: "16599507779799726", openedAt: NOW - 60e3, updatedAt: NOW - 60e3 },
      { paymentStatus: "PAID", status: "settled", escrow: "50000000000000000", openedAt: NOW - 18 * 60e3, updatedAt: NOW - 15 * 60e3, agent: "a1" },
      { paymentStatus: "PAID", status: "settled", escrow: "16510022562657948", openedAt: NOW - 25 * 60e3, updatedAt: NOW - 22 * 60e3, agent: "a2" },
      { paymentStatus: "REFUNDED", status: "timedout", escrow: "20000000000000000", openedAt: NOW - 70 * 60e3, updatedAt: NOW - 45 * 60e3, agent: "a3" },
      { paymentStatus: "REFUNDED", status: "timedout", escrow: "1", openedAt: NOW - 75 * 60e3, updatedAt: NOW - 50 * 60e3, agent: "a4" },
      { paymentStatus: "REFUNDED", status: "timedout", escrow: "1", openedAt: NOW - 4 * 3600e3, updatedAt: NOW - 3 * 3600e3, agent: "a3" },
      { paymentStatus: "PAID", status: "settled", escrow: "900000000000000", openedAt: NOW - 3 * 3600e3, updatedAt: NOW - 3 * 3600e3 },
      { paymentStatus: "LOCKED", status: "open", escrow: "1", openedAt: NOW - 45 * 60e3, updatedAt: NOW - 45 * 60e3 },
    ],
  },
  ...over,
});

test("summarizeFlopscan on the live record shape", () => {
  const s = summarizeFlopscan(record(), NOW);
  assert.equal(s.active, true);
  assert.equal(s.lease, "active");
  assert.equal(s.paid2h, 2);
  assert.equal(s.refunded2h, 1, "only refunds within 2 hours, at or above the smallest paid escrow, count");
  assert.equal(s.agents2h, 2);
  assert.equal(s.cached, false);
  assert.equal(s.lastPaidMin, 15);
  assert.equal(s.minPaidEscrow, 16510022562657948n);
  assert.equal(s.stuck30m, 1);
  assert.equal(s.inFlight, 3);
  assert.equal(s.worker, "0.1.544");
  const empty = summarizeFlopscan({}, NOW);
  assert.equal(empty.active, false);
  assert.equal(empty.paid2h, 0);
  assert.equal(empty.refunded2h, 0);
  assert.equal(empty.lastPaidMin, null);
});

const goodCandidate = (over = {}) => ({
  address: A, endpoint: "https://a.example", flopscan: summarizeFlopscan(record(), NOW), proof: { ok: true, model: "qwen/qwen3-8b" },
  capacity: { cap: 100n, free: 50n, rate: 10n, fits: true }, escrow: 5n * 10n ** 16n, escrowReason: null, ...over,
});

test("exclusionReason covers every gate", () => {
  assert.equal(exclusionReason(goodCandidate()), null);
  const f = goodCandidate().flopscan;
  assert.equal(exclusionReason(goodCandidate({ flopscan: { ...f, active: false } })), "inactive");
  assert.equal(exclusionReason(goodCandidate({ flopscan: { ...f, blacklisted: true } })), "blacklisted");
  assert.equal(exclusionReason(goodCandidate({ flopscan: { ...f, lease: "expired" } })), "no_calibration");
  assert.equal(exclusionReason(goodCandidate({ flopscan: { ...f, availability: "unavailable" } })), "unavailable");
  assert.equal(exclusionReason(goodCandidate({ proof: { ok: false, reason: "timeout" } })), "timeout");
  assert.equal(exclusionReason(goodCandidate({ proof: null })), "no_proof");
  assert.equal(exclusionReason(goodCandidate({ capacity: { cap: 1n, free: 0n, fits: false, reason: "fully_reserved" } })), "fully_reserved");
  assert.equal(exclusionReason(goodCandidate({ escrow: null, escrowReason: "over_budget:0.0500" })), "over_budget:0.0500");
  assert.equal(exclusionReason(goodCandidate({ flopscan: { ...f, paid2h: 0, refunded2h: 0 } })), "no_recent_paid");
  assert.equal(exclusionReason(goodCandidate({ flopscan: { ...f, paid2h: 0, refunded2h: 0 } }), { allowUnproven: true }), null);
  assert.equal(exclusionReason(goodCandidate({ flopscan: null })), "no_flopscan", "no evidence, no payment");
  assert.equal(exclusionReason(goodCandidate({ flopscan: null }), { allowUnproven: true }), null);
  assert.equal(exclusionReason(goodCandidate({ flopscan: null, proof: null }), { allowUnproven: true }), "no_proof");
  assert.equal(exclusionReason(goodCandidate({ flopscan: { ...f, paid2h: 3, refunded2h: 5 } })), "mostly_refunded:3/5");
  assert.equal(exclusionReason(goodCandidate({ flopscan: { ...f, paid2h: 2, refunded2h: 2 } }), { allowUnproven: true }), "mostly_refunded:2/2");
  assert.equal(flopscanGate({ ...f, paid2h: 0, refunded2h: 1 }), "mostly_refunded:0/1");
  assert.equal(flopscanGate({ ...f, paid2h: 4, refunded2h: 3 }), null);
});

test("ranking prefers a working, least busy miner", () => {
  const f = { ...goodCandidate().flopscan, refunded2h: 0 };
  const busyVeteran = goodCandidate({ address: "busy", flopscan: { ...f, paid2h: 40, inFlight: 60 } });
  const idleWorker = goodCandidate({ address: "idle", flopscan: { ...f, paid2h: 3, inFlight: 0, lastPaidMin: 10 } });
  const stuck = goodCandidate({ address: "stuck", flopscan: { ...f, paid2h: 5, inFlight: 2, stuck30m: 4 } });
  const unknown = goodCandidate({ address: "unknown", flopscan: null });
  const dead = goodCandidate({ address: "dead", flopscan: { ...f, paid2h: 0, inFlight: 0, lastPaidMin: null } });
  const r = rankCandidates([busyVeteran, stuck, unknown, idleWorker, dead]);
  // idle 12+10+0-5+5=22, stuck 20+10-4-20+5=11, busy 20+10-120-5+5=-90; no FLOPScan data is no evidence
  assert.deepEqual(r.ok.map((c) => [c.address, c.score]), [["idle", 22], ["stuck", 11], ["busy", -90]]);
  assert.deepEqual(r.skipped.map((c) => [c.address, c.reason]), [["unknown", "no_flopscan"], ["dead", "no_recent_paid"]]);
  const loose = rankCandidates([unknown, dead], { allowUnproven: true });
  assert.deepEqual(loose.ok.map((c) => [c.address, c.score]), [["dead", 0], ["unknown", -5]]);
  assert.ok(scoreMiner(idleWorker) > scoreMiner(busyVeteran));
  const steady = goodCandidate({ flopscan: { ...f, paid2h: 10 } });
  assert.equal(scoreMiner(goodCandidate({ flopscan: { ...f, paid2h: 10, refunded2h: 2 } })), scoreMiner(steady) - 5, "2 refunds in 12 cost round(30*2/12)");
  assert.equal(scoreMiner(goodCandidate({ flopscan: { ...f, paid2h: 10, cached: true } })), scoreMiner(steady) - 5, "cached data counts a little less");
});

test("sizeEscrow raises to the floor and refuses above the caps", () => {
  const base = { perSession: parseFlop("0.05"), floor: 0n, worstTurn: parseFlop("0.0001"), maxPerSession: parseFlop("0.5"), remaining: parseFlop("1"), available: parseFlop("5") };
  assert.equal(sizeEscrow(base).escrow, parseFlop("0.05"));
  assert.equal(sizeEscrow({ ...base, floor: parseFlop("0.1") }).escrow, parseFlop("0.102"));
  assert.equal(sizeEscrow({ ...base, worstTurn: parseFlop("0.04") }).escrow, parseFlop("0.08"));
  assert.equal(sizeEscrow({ ...base, floor: parseFlop("1") }).reason, "escrow_above_cap");
  assert.equal(sizeEscrow({ ...base, remaining: parseFlop("0.01") }).reason, "over_budget");
  assert.equal(sizeEscrow({ ...base, available: parseFlop("0.01") }).reason, "low_balance");
  assert.equal(sizeEscrow({ ...base, minEscrow: parseFlop("0.3") }).escrow, parseFlop("0.3"), "the miner's own minimum wins");
  const tooDear = sizeEscrow({ ...base, minEscrow: parseFlop("0.9") });
  assert.equal(tooDear.reason, "escrow_above_cap");
  assert.equal(tooDear.need, parseFlop("0.9"));
});

test("recoveryAction follows the pallet's refund rules", () => {
  assert.deepEqual(recoveryAction({ state: null, block: 10n, end: 0n }), { action: "done" });
  assert.deepEqual(recoveryAction({ state: null, block: 10n, end: 0n, young: true }), { action: "wait", until: null });
  assert.deepEqual(recoveryAction({ state: "Closed", block: 10n, end: 5n }), { action: "done" });
  assert.deepEqual(recoveryAction({ state: "Open", block: 100n, end: 100n }), { action: "wait", until: 101n });
  assert.deepEqual(recoveryAction({ state: "Open", block: 101n, end: 100n }), { action: "timeout" });
  assert.deepEqual(recoveryAction({ state: "PendingAck", block: 50n, end: 100n, ackDeadline: 60n }), { action: "wait", until: 61n });
  assert.deepEqual(recoveryAction({ state: "PendingAck", block: 61n, end: 100n, ackDeadline: 60n }), { action: "expireForceOpen" });
  assert.deepEqual(recoveryAction({ state: "PendingAck", block: 61n, end: 100n, ackDeadline: null }), { action: "wait", until: 101n });
  assert.deepEqual(recoveryAction({ state: "PendingAck", block: 101n, end: 100n, ackDeadline: null }), { action: "expireForceOpen" });
  assert.deepEqual(recoveryAction({ state: "Settling", block: 10n, end: 100n, challengeEnd: 20n }), { action: "wait", until: 20n });
  assert.deepEqual(recoveryAction({ state: "Settling", block: 20n, end: 100n, challengeEnd: 20n }), { action: "finalize" });
  assert.deepEqual(recoveryAction({ state: "Settling", block: 20n, end: 100n }), { action: "unknown" });
  assert.deepEqual(recoveryAction({ state: "Disputed", block: 20n, end: 100n }), { action: "unknown" });
});

test("parseMinimumEscrow reads a miner's 402 refusal", () => {
  const text = 'https://edge-12.f.tensormesh.app/session/open → 402 {"error":"this miner serves sessions with an escrow of at least 0.9 FLOP per turn (0.9 FLOP for 1 turn(s)); this channel holds 0.05 FLOP.';
  assert.equal(parseMinimumEscrow(text), parseFlop("0.9"));
  assert.equal(parseMinimumEscrow("escrow of at least 2.5 FLOP per turn"), parseFlop("2.5"));
  assert.equal(parseMinimumEscrow("miner acknowledgement timed out"), null);
});

test("prompt and reply helpers", () => {
  assert.equal(promptFor("qwen/qwen3-8b", "Merhaba"), "Merhaba /no_think");
  assert.equal(promptFor("qwen/qwen3-8b", "Merhaba /no_think"), "Merhaba /no_think");
  assert.equal(promptFor("qwen/qwen2.5-7b-instruct", "Merhaba"), "Merhaba");
  assert.equal(cleanReply("<think>\nhmm\n</think>\n\nBlokzincir  bir defterdir."), "Blokzincir bir defterdir.");
  assert.equal(cleanReply("Kısa cevap. <think>yarım kalan düşünce"), "Kısa cevap.");
  assert.equal(cleanReply("<think>sadece düşünce"), "");
  assert.equal(cleanReply("/yes /yes Blokzincir, bir defterdir."), "Blokzincir, bir defterdir.");
  assert.equal(cleanReply("Yanıt 1/2 oranında"), "Yanıt 1/2 oranında");
});

test("messages: both languages, placeholders, reasons", () => {
  const tr = makeT("tr");
  const en = makeT("en");
  assert.match(tr("balance", { free: "1.000000" }), /Bakiye: 1\.000000 FLOP/);
  assert.match(en("balance", { free: "1.000000" }), /Balance: 1\.000000 FLOP/);
  assert.equal(tr("missing_key"), "missing_key");
  assert.equal(reasonText(tr, "proof_http:503"), "uç nokta HTTP 503 döndü");
  assert.equal(reasonText(en, "other_model:qwen/qwen3-14b"), "serves another model (qwen/qwen3-14b)");
  assert.equal(reasonText(tr, "something_new"), "something_new");
  assert.equal(reasonText(tr, "mostly_refunded:3/5"), "son 2 saatte ödeme/iade 3/5");
  assert.equal(reasonText(en, "no_flopscan"), "no FLOPScan data");
  assert.equal(tr("state_Open"), "açık");
  assert.match(tr("plan", { budget: "2.0000", per: "0.9000", max: "1.0000", sessions: 2 }), /oturum başı 0\.9000–1\.0000 FLOP \(miner'ın istediği kadar\)/);
  assert.match(tr("usage", { version: "0.1.0" }), /Kriptolia FLOP Agent 0\.1\.0/);
});

test("summarizeSkipped groups reasons, most common first", () => {
  const skipped = ["escrow_above_cap:3.5", "escrow_above_cap:1.2", "not_ready", "timeout", "proof_http:502", "unreachable",
    "mostly_refunded:1/1", "blacklisted", "no_flopscan"].map((reason) => ({ reason }));
  assert.deepEqual(summarizeSkipped(skipped), [["unreachable", 3], ["cap", 2], ["record", 1], ["not_ready", 1], ["no_data", 1], ["other", 1]]);
  assert.deepEqual(summarizeSkipped([]), []);
});

test("nextClaimNonce signs nanoseconds above the floor; nonceFloorFrom reads the 409 answer", () => {
  assert.equal(nextClaimNonce(1796113892508), "1796113892508000000");
  assert.equal(nextClaimNonce(1796113892508, 1796113892508000000n), "1796113892508000001");
  assert.equal(nextClaimNonce(1796113892508, 1796054247993n), "1796113892508000000", "a millisecond floor is far below");
  assert.equal(nonceFloorFrom("Faucet request failed: HTTP 409 - Nonce already used; sign a nonce greater than 1795611691629000000"), 1795611691629000000n);
  assert.equal(nonceFloorFrom("Faucet busy"), null);
});

test("chainCachingFetch answers repeated faucet /chain reads once per TTL; everything else passes through", async () => {
  const calls = [];
  let clock = 0;
  let chainStatus = 503;
  const inner = async (input, init) => {
    calls.push(`${init?.method ?? "GET"} ${input}`);
    if (String(input).endsWith("/chain")) return new Response(JSON.stringify({ network: "testnet", genesisHash: "0x918a" }), { status: chainStatus });
    return new Response("{}", { status: 200 });
  };
  const f = chainCachingFetch(inner, 60e3, () => clock);
  const chain = "https://faucet.flop.network/chain";
  assert.equal((await f(chain)).status, 503);
  chainStatus = 200;
  assert.deepEqual(await (await f(chain)).json(), { network: "testnet", genesisHash: "0x918a" }, "a failed read is not kept");
  assert.deepEqual(await (await f(chain, { signal: AbortSignal.timeout(5000) })).json(), { network: "testnet", genesisHash: "0x918a" });
  assert.equal(calls.filter((c) => c === `GET ${chain}`).length, 2, "the third read came from the cache");
  await f("https://faucet.flop.network/v1/testnet/agent-claims", { method: "POST", body: "{}" });
  await f("https://faucet.flop.network/v1/testnet/agent-claims", { method: "POST", body: "{}" });
  await f("https://example.org/chain");
  assert.equal(calls.filter((c) => c.startsWith("POST ")).length, 2, "claims always go out");
  assert.equal(calls.filter((c) => c === "GET https://example.org/chain").length, 1, "other hosts pass through");
  clock += 61e3;
  await f(chain);
  assert.equal(calls.filter((c) => c === `GET ${chain}`).length, 3, "read again after the TTL");
});

test("newerVersion compares x.y.z numerically", () => {
  assert.equal(newerVersion("0.2.0", "0.1.14"), true);
  assert.equal(newerVersion("0.1.14", "0.1.13"), true);
  assert.equal(newerVersion("0.1.14", "0.1.14"), false);
  assert.equal(newerVersion("0.1.9", "0.1.14"), false);
  assert.equal(newerVersion("1.0.0", "0.9.9"), true);
  assert.equal(newerVersion("next", "0.1.0"), false);
});

test("multiplierText shows a FixedU128 fee multiplier", () => {
  assert.equal(multiplierText(10n ** 18n), "1x");
  assert.equal(multiplierText(623n * 10n ** 17n), "62.3x");
  assert.equal(multiplierText(50n * 10n ** 18n), "50x");
  assert.equal(multiplierText(1973n * 10n ** 18n + 4n * 10n ** 16n), "1973x");
  assert.equal(multiplierText(undefined), "?");
});


// ---------- bản Việt hóa ----------

const placeholders = (text) => new Set([...String(text).matchAll(/\{(\w+)\}/g)].map((m) => m[1]));

test("vi: đủ mọi khóa của bản gốc, mỗi khóa giữ đủ placeholder", () => {
  const vi = MESSAGES.vi;
  for (const [key, original] of Object.entries(LEGACY.en)) {
    assert.ok(Object.hasOwn(vi, key), `thiếu khóa ${key}`);
    for (const name of placeholders(original)) {
      assert.ok(placeholders(vi[key]).has(name), `${key}: thiếu {${name}}`);
    }
    assert.notEqual(String(vi[key]).trim(), "", key);
  }
  // Không còn chữ Thổ Nhĩ Kỳ đặc trưng lọt vào bản Việt.
  for (const [key, text] of Object.entries(vi)) assert.doesNotMatch(text, /[ğışİ]/, `${key} còn ký tự Thổ`);
});

test("vi: các dòng chính đọc đúng và makeT mặc định là tiếng Việt", () => {
  const t = makeT("vi");
  assert.equal(makeT("xx")("balance", { free: "1" }), t("balance", { free: "1" }));
  assert.equal(t("balance", { free: "1.000000" }), "Số dư: 1.000000 FLOP (khả dụng)");
  assert.equal(reasonText(t, "proof_http:503"), "điểm cuối trả HTTP 503");
  assert.equal(reasonText(t, "mostly_refunded:3/5"), "2 giờ qua thanh toán/hoàn 3/5");
  assert.equal(t("state_Open"), "đang mở");
  assert.match(t("plan", { budget: "2.0000", per: "0.9000", max: "1.0000", sessions: 2 }), /\(c\/k\) $/);
  assert.match(t("usage", { version: "9", endDate: "2027-02-28" }), /FLOP Agent VN 9/);
  assert.match(t("usage", { version: "9", endDate: "2027-02-28" }), /auto .*web/s);
  assert.equal(t("missing_key"), "missing_key");
  assert.deepEqual(Object.keys(PROMPTS), ["vi", "tr", "en"].filter((k) => k in PROMPTS));
  assert.equal(hasLanguage("vi"), true);
});

test("vi: câu hỏi ngắn, đúng tiếng Việt, không trùng lặp", () => {
  assert.ok(PROMPTS.vi.length >= 30);
  assert.equal(new Set(PROMPTS.vi).size, PROMPTS.vi.length);
  for (const p of PROMPTS.vi) {
    assert.ok(p.length <= 110, `quá dài: ${p}`);
    assert.match(p, /[àáảãạăằắẳẵặâầấẩẫậèéẻẽẹêềếểễệìíỉĩịòóỏõọôồốổỗộơờớởỡợùúủũụưừứửữựỳýỷỹỵđ]/i, p);
  }
});

test("pickPrompt: không lặp cho đến khi dùng hết, rồi bắt đầu lại", () => {
  const prompts = ["a", "b", "c"];
  const used = new Set();
  const seen = [pickPrompt(prompts, used, () => 0), pickPrompt(prompts, used, () => 0), pickPrompt(prompts, used, () => 0)];
  assert.deepEqual([...seen].sort(), ["a", "b", "c"]);
  assert.ok(prompts.includes(pickPrompt(prompts, used, () => 0.99)));
  assert.equal(pickPrompt(["x"], new Set(), () => 0.5), "x");
});

test("hồ sơ miner: tỷ lệ thành công và độ trễ đổi điểm; hai lỗi liên tiếp thì nghỉ 30 phút", () => {
  const T = 1_000_000_000;
  let good = null;
  for (let i = 0; i < 4; i++) good = recordMinerResult(good, { ok: true, latencyMs: 5000, at: T + i });
  assert.equal(minerFactor(good), 1.2);
  assert.equal(minerFactor(null), 1);
  let bad = null;
  for (let i = 0; i < 3; i++) bad = recordMinerResult(bad, { ok: false, latencyMs: null, at: T + i });
  assert.equal(minerFactor(bad), 0.3 * 1);
  assert.equal(minerCooling(bad, T + 60e3), true);
  assert.equal(minerCooling(bad, T + 31 * 60e3), false, "hết 30 phút thì dùng lại");
  const mixed = recordMinerResult(recordMinerResult(null, { ok: false, at: T }), { ok: true, latencyMs: 1000, at: T + 1 });
  assert.equal(minerCooling(mixed, T + 2), false, "lỗi rồi thành công thì không nghỉ");
  assert.equal(recordMinerResult(good, { ok: true, latencyMs: 1, at: T }).results.length, 5);
  let long = null;
  for (let i = 0; i < 25; i++) long = recordMinerResult(long, { ok: true, latencyMs: 1, at: T + i });
  assert.equal(long.results.length, 10);

  const ranked = [{ address: "A", score: 20 }, { address: "B", score: 18 }, { address: "C", score: 30 }];
  const out = applyMinerStats(ranked, { C: bad, B: good }, T + 60e3);
  assert.deepEqual(out.cooling.map((c) => c.address), ["C"]);
  assert.deepEqual(out.ok.map((c) => c.address), ["B", "A"], "B (21.6) vượt A (20) nhờ hồ sơ tốt");
  const tie = applyMinerStats([{ address: "X", score: 5 }, { address: "Y", score: 5 }], {}, T);
  assert.deepEqual(tie.ok.map((c) => c.address), ["X", "Y"], "điểm bằng nhau giữ thứ tự gốc");
  assert.ok(applyMinerStats([{ address: "N", score: -10 }], { N: bad }, T + 10 * 60e3).ok.length === 0);
});

test("feeEfficientPerSession: phí mở kênh không vượt ~5% khoản thanh toán", () => {
  assert.equal(feeEfficientPerSession(parseFlop("0.05"), parseFlop("0.0084")), parseFlop("0.168"));
  assert.equal(feeEfficientPerSession(parseFlop("1"), parseFlop("0.0084")), parseFlop("1"));
  assert.equal(feeEfficientPerSession(parseFlop("0.05"), null), parseFlop("0.05"));
  assert.equal(feeEfficientPerSession(parseFlop("0.05"), 0n), parseFlop("0.05"));
});

test("đếm ngược testnet: ngày kết thúc theo giờ Việt Nam", () => {
  const end = parseEndDate(DEFAULT_END_DATE);
  assert.equal(end, Date.parse("2027-02-28T23:59:59+07:00"));
  assert.equal(parseEndDate("28/02/2027"), null);
  assert.equal(parseEndDate("2027-13-45"), null);
  const left = timeLeft(end, Date.parse("2026-12-15T00:00:00Z"));
  assert.equal(left.over, false);
  assert.equal(left.days, 75);
  assert.equal(timeLeft(end, end + 1).over, true);
  assert.equal(timeLeft(end, end + 1).days, 0);
  assert.deepEqual(timeLeft(1000 + 90061000, 1000), { over: false, ms: 90061000, days: 1, hours: 1, minutes: 1, seconds: 1 });
});

test("splitKeystores: một hoặc hai ví, bỏ khoảng trắng", () => {
  assert.deepEqual(splitKeystores("a.json"), ["a.json"]);
  assert.deepEqual(splitKeystores(" wallets/w1/flop.keystore.json , wallets/w2/flop.keystore.json "), ["wallets/w1/flop.keystore.json", "wallets/w2/flop.keystore.json"]);
  assert.deepEqual(splitKeystores(undefined), []);
  assert.deepEqual(splitKeystores(",,"), []);
});

// lib.mjs: pure helpers for the Kriptolia FLOP Agent (no network, no chain), so they can be tested alone.

export const UNIT = 10n ** 18n;
export const TESTNET_GENESIS = "0x918abd58fb16306b30ef3886514cfaebffecb4de43e82b6f8ec4795c43cfd800";
const SS58 = /^5[1-9A-HJ-NP-Za-km-z]{47}$/;

/** "0.05" (or "0,05") -> 50000000000000000n (18 decimals). Throws on anything else. */
export function parseFlop(text, label = "amount") {
  let s = String(text ?? "").trim();
  if (/^\d+,\d+$/.test(s)) s = s.replace(",", "."); // dấu phẩy thập phân

  const m = /^(\d+)(?:\.(\d{1,18}))?$/.exec(s);
  if (m === null) throw new Error(`${label}: expected a FLOP amount like 0.05, got "${s}"`);
  const whole = BigInt(m[1]) * UNIT;
  const frac = m[2] === undefined ? 0n : BigInt(m[2].padEnd(18, "0"));
  return whole + frac;
}

/** 50000000000000000n -> "0.050000" (6 decimals, rounded down). */
export function formatFlop(base, decimals = 6) {
  const v = BigInt(base);
  const sign = v < 0n ? "-" : "";
  const abs = v < 0n ? -v : v;
  const whole = abs / UNIT;
  const frac = (abs % UNIT).toString().padStart(18, "0").slice(0, decimals);
  return `${sign}${whole}.${frac}`;
}

export const maxBig = (...xs) => xs.reduce((a, b) => (b > a ? b : a));
export const minBig = (...xs) => xs.reduce((a, b) => (b < a ? b : a));

/** An option name as typed, with a single hyphen or a dash an editor auto-corrected (— –), as "--name". */
const normalizeOption = (a) => a.replace(/^[-\u2010-\u2015\u2212]{1,2}(?=[A-Za-z])/, "--");

/** Minimal --key value / --flag parser. Returns { command, opts, rest }. */
export function parseArgs(argv) {
  const opts = {};
  const rest = [];
  let command;
  for (let i = 0; i < argv.length; i++) {
    const a = normalizeOption(argv[i]);
    if (a.startsWith("--")) {
      const eq = a.indexOf("=");
      if (eq > 2) { opts[a.slice(2, eq).toLowerCase()] = a.slice(eq + 1); continue; }
      const key = a.slice(2).toLowerCase();
      const next = argv[i + 1] === undefined ? undefined : normalizeOption(argv[i + 1]);
      if (next === undefined || next.startsWith("--")) opts[key] = true;
      else { opts[key] = argv[i + 1]; i++; }
    } else if (command === undefined) command = a.toLowerCase();
    else rest.push(a);
  }
  return { command, opts, rest };
}

export const KNOWN_OPTIONS = [
  "keystore", "budget", "per-session", "max-per-session", "sessions", "model", "prompt", "max-tokens", "claim",
  "allow-unproven", "no-wait", "no-github", "send", "wait", "yes", "lang", "rpc", "limit", "pause", "help", "version", "all", "retry-minutes",
  "ignore-fees", "max-fee-multiplier", "force-fee",
  "cycles", "fee-wait", "end-date", "port",
];

/** True when version `a` (x.y.z) is newer than `b`. */
export function newerVersion(a, b) {
  const parts = (v) => String(v).split(".").map((x) => Number.parseInt(x, 10));
  const [x, y] = [parts(a), parts(b)];
  if (x.length !== 3 || y.length !== 3 || [...x, ...y].some((n) => Number.isInteger(n) === false)) return false;
  for (let i = 0; i < 3; i++) {
    if (x[i] !== y[i]) return x[i] > y[i];
  }
  return false;
}

/** A chain fee multiplier (FixedU128, 1e18 = 1x) as text, e.g. "62.3x"; "?" when it is missing. */
export function multiplierText(raw) {
  if (typeof raw !== "bigint" || raw < 0n) return "?";
  return `${Number((raw + 5n * 10n ** 16n) / 10n ** 17n) / 10}x`;
}

/** Option names the tool does not know (usually a typo), each as "--name". */
export function unknownOptions(opts) {
  return Object.keys(opts).filter((k) => KNOWN_OPTIONS.includes(k) === false).map((k) => `--${k}`);
}

/** A positive whole number from an option, or the default. Throws with the option name. */
export function positiveInt(value, name, fallback) {
  if (value === undefined) return fallback;
  const s = String(value).trim();
  const m = /^([1-9]\d{0,6})(?:[.,]0+)?$/.exec(s); // "3", "3.0" and "3,0" are all 3
  if (m === null) throw new Error(`--${name}: expected a positive whole number, got "${s}"`);
  return Number(m[1]);
}

/** Pull (SS58, https endpoint) pairs out of free text such as GitHub comments. */
export function extractMinerPairs(text) {
  const found = new Map();
  const add = (address, endpoint) => {
    const url = endpoint.replace(/[).,;'"`\]]+$/, "").replace(/\/+$/, "").toLowerCase();
    if (SS58.test(address) === false) return;
    if (/github|flop\.network|flop\.finance|flopscan|githubusercontent|x\.com|twitter/.test(url)) return;
    if (/^https:\/\/[a-z0-9.-]+(:\d+)?$/.test(url) === false) return;
    if (found.has(address) === false) found.set(address, url);
  };
  const a = /(5[1-9A-HJ-NP-Za-km-z]{47})[^\n]{0,240}?(https:\/\/[A-Za-z0-9.-]+(?::\d+)?)/g;
  const b = /(https:\/\/[A-Za-z0-9.-]+(?::\d+)?)[^\n]{0,240}?(5[1-9A-HJ-NP-Za-km-z]{47})/g;
  let m;
  while ((m = a.exec(text)) !== null) add(m[1], m[2]);
  while ((m = b.exec(text)) !== null) add(m[2], m[1]);
  return [...found].map(([address, endpoint]) => ({ address, endpoint }));
}

/** Condense a FLOPScan /api/miners/<ss58> record into the numbers the ranking needs. */
export function summarizeFlopscan(record, nowMs) {
  const work = record?.work ?? {};
  const sessions = Array.isArray(work.recentSessions) ? work.recentSessions : [];
  const within2h = (s) => nowMs - Number(s.updatedAt) < 2 * 3600e3;
  const paid = sessions.filter((s) => s.paymentStatus === "PAID" && within2h(s));
  const paidEscrows = paid.map((s) => BigInt(s.escrow));
  const minPaid = paidEscrows.length > 0 ? minBig(...paidEscrows) : null;
  // A refund below the smallest escrow the miner was paid for is usually an agent paying under the
  // miner's minimum, not the miner failing; only refunds at a paying escrow count against it.
  const refunded = sessions.filter((s) => s.paymentStatus === "REFUNDED" && within2h(s)
    && (minPaid === null || BigInt(s.escrow) >= minPaid));
  const lastPaid = paid.length > 0 ? Math.max(...paid.map((s) => Number(s.updatedAt))) : null;
  const stuck = sessions.filter((s) => s.status === "open" && nowMs - Number(s.openedAt) > 30 * 60e3).length;
  return {
    active: record?.isActive === true,
    blacklisted: record?.blacklisted === true,
    lease: record?.calibration?.leaseState ?? null,
    availability: record?.availability ?? null,
    settled: Number(work.settled ?? 0),
    inFlight: Number(work.inFlight ?? 0),
    paid2h: paid.length,
    refunded2h: refunded.length,
    agents2h: new Set(paid.map((s) => s.agent).filter(Boolean)).size,
    lastPaidMin: lastPaid === null ? null : Math.max(0, Math.round((nowMs - lastPaid) / 60000)),
    minPaidEscrow: minPaid,
    stuck30m: stuck,
    worker: record?.workerBuild?.version ?? null,
    cached: false,
  };
}

/**
 * What FLOPScan alone rules out. No record means no evidence that the miner serves, so it is not
 * paid unless the user allows unproven miners; a miner whose refunds match or beat its payments in
 * the last 2 hours is never paid.
 */
export function flopscanGate(f, { allowUnproven = false } = {}) {
  if (f === null) return allowUnproven ? null : "no_flopscan";
  if (f.active === false) return "inactive";
  if (f.blacklisted) return "blacklisted";
  if (f.lease !== "active") return "no_calibration";
  if (f.availability === "unavailable") return "unavailable";
  if (f.refunded2h > 0 && f.refunded2h >= f.paid2h) return `mostly_refunded:${f.paid2h}/${f.refunded2h}`;
  if (f.paid2h === 0 && allowUnproven === false) return "no_recent_paid";
  return null;
}

/** Why a miner must not be paid now, or null when it may be: its own proof, chain capacity, FLOPScan, escrow. */
export function exclusionReason(c, options = {}) {
  if (c.proof?.ok !== true) return c.proof?.reason ?? "no_proof";
  if (c.capacity && c.capacity.fits === false) return c.capacity.reason ?? "no_capacity";
  const gate = flopscanGate(c.flopscan, options);
  if (gate !== null) return gate;
  if (c.escrow === null) return c.escrowReason ?? "escrow";
  return null;
}

/**
 * The minimum a miner names when it refuses a session, e.g. "escrow of at least 0.9 FLOP per turn
 * (0.9 FLOP for 1 turn(s))" -> 0.9 FLOP in base units; null when the text names none.
 */
export function parseMinimumEscrow(text) {
  const s = String(text ?? "");
  const total = /\((\d+(?:\.\d{1,18})?) FLOP for 1 turn/.exec(s);
  const perTurn = /escrow of at least (\d+(?:\.\d{1,18})?) FLOP/.exec(s);
  const m = total ?? perTurn;
  return m === null ? null : parseFlop(m[1]);
}

/**
 * Higher is better. Recent paid work proves the miner serves (evidence saturates at 5 sessions),
 * refunds take it back, then a short queue, no stuck channels and free capacity decide: the least
 * busy working miner.
 */
export function scoreMiner(c) {
  const f = c.flopscan;
  let s = 0;
  if (f === null) s -= 10;
  else {
    s += 4 * Math.min(f.paid2h, 5);
    if (f.lastPaidMin !== null && f.lastPaidMin <= 15) s += 10;
    else if (f.lastPaidMin !== null && f.lastPaidMin <= 60) s += 5;
    const done = f.paid2h + (f.refunded2h ?? 0);
    if (done > 0) s -= Math.round((30 * (f.refunded2h ?? 0)) / done);
    s -= 2 * f.inFlight;
    s -= 5 * f.stuck30m;
    if (f.cached) s -= 5;
  }
  if (c.capacity && c.capacity.cap > 0n) s += Number((c.capacity.free * 10n) / c.capacity.cap);
  return s;
}

export function rankCandidates(candidates, options = {}) {
  const ok = [];
  const skipped = [];
  for (const c of candidates) {
    const reason = exclusionReason(c, options);
    if (reason === null) ok.push({ ...c, score: scoreMiner(c) });
    else skipped.push({ ...c, reason });
  }
  const inFlight = (c) => (c.flopscan === null ? 1e9 : c.flopscan.inFlight);
  ok.sort((x, y) => y.score - x.score || inFlight(x) - inFlight(y));
  return { ok, skipped };
}

/**
 * Escrow for one session: what the user wants to spend per session, raised to the miner's
 * force-open floor, to twice the worst turn tariff and to the smallest escrow the miner serves
 * (from its refusals, or the smallest it was recently paid for). { escrow } or { escrow: null, reason }.
 */
export function sizeEscrow({ perSession, floor, worstTurn, maxPerSession, remaining, available, minEscrow = 0n }) {
  const need = maxBig(perSession, (floor * 102n) / 100n, worstTurn * 2n, minEscrow);
  if (need > maxPerSession) return { escrow: null, need, reason: "escrow_above_cap" };
  if (need > remaining) return { escrow: null, need, reason: "over_budget" };
  if (need > available) return { escrow: null, need, reason: "low_balance" };
  return { escrow: need, need };
}

/**
 * What recovery can do for a journaled channel at a finalized block. `young` marks an entry whose
 * open transaction may still be in flight, so a channel missing from storage is not yet "done".
 */
export function recoveryAction({ state, block, end, ackDeadline = null, challengeEnd = null, young = false }) {
  if (state === null) return young ? { action: "wait", until: null } : { action: "done" };
  if (state === "Closed") return { action: "done" };
  if (state === "Open") return block > end ? { action: "timeout" } : { action: "wait", until: end + 1n };
  if (state === "PendingAck") {
    if (ackDeadline === null) return block > end ? { action: "expireForceOpen" } : { action: "wait", until: end + 1n };
    return block > ackDeadline ? { action: "expireForceOpen" } : { action: "wait", until: ackDeadline + 1n };
  }
  if (state === "Settling") {
    if (challengeEnd === null) return { action: "unknown" };
    return block >= challengeEnd ? { action: "finalize" } : { action: "wait", until: challengeEnd };
  }
  return { action: "unknown" };
}

/** Qwen3 models think aloud by default; "/no_think" asks for the answer only. */
export function promptFor(model, prompt) {
  return /qwen3/i.test(model) && prompt.includes("/no_think") === false ? `${prompt} /no_think` : prompt;
}

/** Reply text for display: reasoning blocks removed, whitespace collapsed. */
export function cleanReply(text) {
  let s = String(text ?? "").replace(/<think>[\s\S]*?<\/think>/g, " ");
  const open = s.indexOf("<think>");
  if (open !== -1) s = s.slice(0, open);
  // Small Qwen3 models sometimes echo switch words such as "/yes" before the answer.
  return s.replace(/\s+/g, " ").trim().replace(/^(?:\/[A-Za-z_]+\s*)+/, "").trim();
}

import { MESSAGES_VI } from "./vi.mjs";
import { PROMPTS_VI } from "./prompts-vi.mjs";

/** Chỉ tiếng Việt. registerLanguage chỉ dành cho test (nạp lại bảng Thổ/Anh cũ để giữ các assertion). */
export const MESSAGES = { vi: MESSAGES_VI };
export const PROMPTS = { vi: PROMPTS_VI };
export function registerLanguage(lang, { messages, prompts }) {
  MESSAGES[lang] = messages;
  PROMPTS[lang] = prompts;
}
export const hasLanguage = (lang) => Object.hasOwn(MESSAGES, lang);

/** Một câu hỏi chưa dùng trong lượt chạy này (hết thì dùng lại từ đầu). rnd trả số trong [0,1). */
export function pickPrompt(prompts, used, rnd = Math.random) {
  const fresh = prompts.filter((p) => used.has(p) === false);
  const pool = fresh.length > 0 ? fresh : prompts;
  if (fresh.length === 0) used.clear();
  const prompt = pool[Math.min(pool.length - 1, Math.floor(rnd() * pool.length))];
  used.add(prompt);
  return prompt;
}

// ---------- hồ sơ miner (cục bộ), phí, đếm ngược ----------

export const STATS_KEEP = 10;
export const STATS_COOLDOWN_MS = 30 * 60e3;

/** Ghi một phiên vào hồ sơ của miner: ok = miner đã nhận thanh toán đã kết toán. Trả về bản ghi mới. */
export function recordMinerResult(entry, { ok, latencyMs = null, at }) {
  const results = [...(entry?.results ?? []), { ok: ok === true, latencyMs, at }].slice(-STATS_KEEP);
  return { results, lastFailAt: ok === true ? (entry?.lastFailAt ?? null) : at };
}

/** Hệ số 0.3–1.2 nhân vào điểm FLOPScan: tỷ lệ thành công của chính ví bạn, và độ nhanh. Chưa có dữ liệu = 1. */
export function minerFactor(entry) {
  const r = entry?.results ?? [];
  if (r.length === 0) return 1;
  const okRate = r.filter((x) => x.ok).length / r.length;
  const lats = r.map((x) => x.latencyMs).filter((x) => typeof x === "number");
  const avg = lats.length > 0 ? lats.reduce((a, b) => a + b, 0) / lats.length : 20000;
  const speed = avg < 10000 ? 1.2 : avg < 30000 ? 1 : 0.8;
  return Math.max(0.3, Math.min(1.2, (0.3 + 0.7 * okRate) * speed));
}

/** Hai lần lỗi liên tiếp gần nhất trong 30 phút: nghỉ tạm. */
export function minerCooling(entry, nowMs, cooldownMs = STATS_COOLDOWN_MS) {
  const r = entry?.results ?? [];
  if (r.length < 2 || entry.lastFailAt == null) return false;
  return r.slice(-2).every((x) => x.ok === false) && nowMs - entry.lastFailAt < cooldownMs;
}

/** Sắp lại danh sách miner dùng được theo hồ sơ cục bộ; bỏ miner đang nghỉ. Trả { ok, cooling }. */
export function applyMinerStats(ranked, statsMap, nowMs) {
  const cooling = ranked.filter((c) => minerCooling(statsMap[c.address], nowMs));
  const ok = ranked
    .filter((c) => minerCooling(statsMap[c.address], nowMs) === false)
    .map((c) => ({ ...c, score: c.score * (c.score >= 0 ? minerFactor(statsMap[c.address]) : 1 / minerFactor(statsMap[c.address])) }))
    .sort((a, b) => b.score - a.score);
  return { ok, cooling };
}

/**
 * Phí mở kênh gần như cố định mỗi phiên, còn voucher chỉ tính tiền thanh toán cho miner: phiên càng nhỏ thì
 * phí càng chiếm tỷ lệ lớn. Nâng mức thanh toán mỗi phiên lên ít nhất `ratio` lần phí mở kênh (mặc định 20 = phí ~5%).
 */
export function feeEfficientPerSession(perSession, openFee, ratio = 20n) {
  if (typeof openFee !== "bigint" || openFee <= 0n) return perSession;
  return maxBig(perSession, openFee * ratio);
}

/** Ngày kết thúc YYYY-MM-DD (hết ngày theo giờ Việt Nam, UTC+7) -> mili giây; null nếu sai định dạng. */
export function parseEndDate(text) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(text ?? "").trim());
  if (m === null) return null;
  const ms = Date.parse(`${m[1]}-${m[2]}-${m[3]}T23:59:59+07:00`);
  return Number.isNaN(ms) ? null : ms;
}

/** Thời gian còn lại đến endMs: { over, ms, days, hours, minutes, seconds }. */
export function timeLeft(endMs, nowMs) {
  const ms = Math.max(0, endMs - nowMs);
  const total = Math.floor(ms / 1000);
  return {
    over: endMs <= nowMs, ms,
    days: Math.floor(total / 86400), hours: Math.floor((total % 86400) / 3600),
    minutes: Math.floor((total % 3600) / 60), seconds: total % 60,
  };
}

/** Ngày kết thúc dự kiến: 90 ngày sau khi voucher bắt đầu tính (30/11/2026). Có thể đổi bằng --end-date. */
export const DEFAULT_END_DATE = "2027-02-28";

/** Chia chuỗi --keystore "a.json,b.json" (hoặc KFA_KEYSTORES) thành danh sách tệp. */
export function splitKeystores(value) {
  return String(value ?? "").split(",").map((s) => s.trim()).filter((s) => s.length > 0);
}

export function makeT(lang) {
  const table = MESSAGES[lang] ?? MESSAGES.vi;
  return (key, vars = {}) => String(table[key] ?? MESSAGES.vi[key] ?? key)
    .replace(/\{(\w+)\}/g, (_, k) => (vars[k] === undefined ? `{${k}}` : String(vars[k])));
}

/** "proof_http:503" -> the reason sentence with its detail; unknown codes stay as they are. */
export function reasonText(t, reason) {
  const i = reason.indexOf(":");
  const code = i === -1 ? reason : reason.slice(0, i);
  const detail = i === -1 ? "" : reason.slice(i + 1);
  const text = t(`reason_${code}`, { detail });
  return text === `reason_${code}` ? reason : text;
}

const REASON_GROUPS = {
  escrow_above_cap: "cap",
  over_budget: "budget", low_balance: "budget",
  no_recent_paid: "record", mostly_refunded: "record",
  fully_reserved: "busy", too_many_reservations: "busy", no_capacity: "busy", no_cap: "busy", unavailable: "busy",
  not_ready: "not_ready",
  timeout: "unreachable", unreachable: "unreachable", proof_http: "unreachable", proof_too_large: "unreachable", bad_proof: "unreachable",
  no_flopscan: "no_data",
  other_model: "model", no_model: "model",
};
const GROUP_ORDER = ["cap", "budget", "record", "busy", "not_ready", "unreachable", "no_data", "model", "other"];

/**
 * A faucet claim nonce: the nanosecond clock, as DID Studio signs it, and above `floor` (the address's
 * previous nonce). The faucet wants each claim's nonce above the previous one, so a millisecond nonce
 * after a DID Studio claim is refused as already used.
 */
export function nextClaimNonce(nowMs, floor = 0n) {
  const ns = BigInt(Math.floor(nowMs)) * 1000000n;
  return (ns > floor ? ns : floor + 1n).toString();
}

/**
 * A fetch that answers repeated GET requests for a faucet's /chain from the first good answer, for
 * `ttlMs`. The SDK reads /chain before every claim; the answer (network and genesis) cannot change
 * within a run, and every request counts toward the faucet's edge rate limit.
 */
export function chainCachingFetch(inner, ttlMs = 30 * 60e3, now = () => Date.now()) {
  let hit = null;
  return async (input, init) => {
    const href = typeof input === "string" ? input : input instanceof URL ? input.href : String(input?.url ?? "");
    const method = String(init?.method ?? (typeof input === "object" && input !== null && "method" in input ? input.method : "GET")).toUpperCase();
    let key = null;
    try {
      const u = new URL(href);
      if (method === "GET" && u.hostname.startsWith("faucet.") && u.pathname === "/chain") key = u.origin + u.pathname;
    } catch { /* not a URL: pass it through */ }
    if (key === null) return inner(input, init);
    if (hit !== null && hit.key === key && now() - hit.at < ttlMs) {
      return new Response(hit.body, { status: 200, headers: { "content-type": "application/json" } });
    }
    const res = await inner(input, init);
    if (res.ok) hit = { key, at: now(), body: await res.clone().text() };
    return res;
  };
}

/** The floor in the faucet's 409 answer ("sign a nonce greater than N"), or null. */
export function nonceFloorFrom(text) {
  const m = /greater than (\d{1,19})\b/i.exec(String(text ?? ""));
  return m === null ? null : BigInt(m[1]);
}

/** Skipped miners counted by kind of reason, most common first: [[group, count], ...]. */
export function summarizeSkipped(skipped) {
  const counts = new Map();
  for (const c of skipped) {
    const group = REASON_GROUPS[String(c.reason).split(":")[0]] ?? "other";
    counts.set(group, (counts.get(group) ?? 0) + 1);
  }
  return [...counts].sort((a, b) => b[1] - a[1] || GROUP_ORDER.indexOf(a[0]) - GROUP_ORDER.indexOf(b[0]));
}

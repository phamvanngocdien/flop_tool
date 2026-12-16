import test from "node:test";
import assert from "node:assert/strict";
import { AsyncLocalStorage } from "node:async_hooks";
import { createController, feeLevel } from "../controller.mjs";
import { makeT, parseFlop } from "../lib.mjs";

const t = makeT("vi");
const E18 = 10n ** 18n;

function rig({ balance = parseFlop("12"), claim = { ok: false, nextInMs: 2 * 3600e3 }, wallets = 1, spend } = {}) {
  const clock = { ms: 1_700_000_000_000 };
  const logContext = new AsyncLocalStorage();
  const calls = [];
  const state = { balance };
  const k = {
    deps: {
      now: () => clock.ms,
      sleep: async (ms) => { await new Promise((r) => setImmediate(r)); clock.ms += ms; },
      sdk: { waitForAvailableBalance: async () => true },
    },
    logContext,
    log: (line) => logContext.getStore()?.sink?.(line),
    FEE_RESERVE: parseFlop("0.03"), MIN_USABLE: parseFlop("0.1"),
    freeBalance: async () => state.balance,
    rpcRetry: async (fn) => fn(),
    pendingEntries: () => [], recoverOnce: async () => {}, recheckUnclear: async () => {},
    claimGrant: async (pair, journal, _t, minutes, info) => {
      calls.push({ kind: "claim", address: pair.address, minutes, at: clock.ms });
      if (claim.ok) return true;
      info.nextAtMs = clock.ms + claim.nextInMs;
      info.reason = claim.reason ?? "agent_daily_cap";
      return false;
    },
    spendRun: spend ?? (async (client, pair, journal, opts, _t, ctx) => {
      calls.push({ kind: "spend", address: pair.address, opts, ctx, at: clock.ms });
      ctx.onSession?.({ ok: true, escrow: parseFlop("0.05"), host: "miner.example", reply: "Blockchain là sổ cái chung." });
      return { ok: 1, failed: 0, spent: parseFlop("0.05") };
    }),
    channelFeesNow: async () => ({ open: parseFlop("0.0084"), refund: parseFlop("0.01") }),
    feeMultiplierNow: async () => 3n * E18,
    finalityLag: async () => 2n,
  };
  const make = (i) => ({ pair: { address: `5Addr${i}` }, client: { api: {} }, journal: { data: {}, save() {} }, name: `w${i + 1}` });
  const events = [];
  return { k, clock, calls, state, events, wallets: Array.from({ length: wallets }, (_, i) => make(i)), emit: (e) => events.push(e) };
}

test("feeLevel: thấp, trung bình, cao theo hệ số phí (SDK không mở phiên trên 50x)", () => {
  assert.equal(feeLevel(1), "low");
  assert.equal(feeLevel(10), "low");
  assert.equal(feeLevel(10.5), "mid");
  assert.equal(feeLevel(50), "mid");
  assert.equal(feeLevel(50.1), "high");
  assert.equal(feeLevel(null), "unknown");
  assert.equal(feeLevel(NaN), "unknown");
});

test("controller: một chu kỳ, claim bị từ chối thì hẹn lượt sau; chi toàn bộ số dư khả dụng", async () => {
  const r = rig();
  const c = createController(r.k, { opts: { cycles: "1" }, t, lang: "vi", wallets: r.wallets, endMs: r.clock.ms + 86400e3, emit: r.emit, busy: new Set() });
  await c.start(0, {});
  const spend = r.calls.find((x) => x.kind === "spend");
  assert.ok(spend, "đã chi tiêu");
  assert.equal(spend.opts.budget, "11.970000");
  assert.equal(spend.opts.yes, true);
  assert.equal(spend.opts["per-session"], "0.05");
  assert.equal(spend.opts["max-per-session"], "3");
  assert.equal(spend.opts.sessions, "30");
  assert.equal(spend.opts.claim, undefined);
  assert.equal(spend.ctx.feeEfficient, true);
  assert.equal(spend.ctx.feeWaitMs, 120 * 60e3);
  const claim = r.calls.find((x) => x.kind === "claim");
  assert.equal(claim.minutes, 30, "claim kiên nhẫn 30 phút khi faucet bận");
  const j = r.wallets[0].journal.data;
  assert.equal(j.nextClaimTryAt, claim.at + 2 * 3600e3, "hẹn đúng lúc faucet cho phép (giới hạn 24 giờ: không thử sớm)");
  const w = c.snapshot().wallets[0];
  assert.equal(w.ok, 1);
  assert.equal(w.spent, "0.0500");
  assert.equal(w.phase, "idle");
  assert.equal(w.running, false);
  assert.match(w.lastReply, /Blockchain/);
  assert.ok(w.logs.some((l) => /Chu kỳ 1 bắt đầu/.test(l.line)));
  assert.ok(r.events.some((e) => e.type === "log" && e.i === 0));
  assert.ok(r.events.some((e) => e.type === "wallet" && e.wallet.phase === "spend"));
  await c.close();
});

test("controller: claim thành công thì hẹn 24 giờ + 5 phút; cài đặt từ web được chuyển thành tùy chọn", async () => {
  const r = rig({ claim: { ok: true } });
  const c = createController(r.k, { opts: { cycles: "1" }, t, lang: "vi", wallets: r.wallets, endMs: 0, emit: r.emit, busy: new Set() });
  await c.start(0, { perSession: "0.2", maxPerSession: "1.5", maxTokens: "64", sessions: "4", budget: "2" });
  const claim = r.calls.find((x) => x.kind === "claim");
  assert.equal(r.wallets[0].journal.data.nextClaimTryAt, claim.at + 24 * 3600e3 + 5 * 60e3);
  const spend = r.calls.find((x) => x.kind === "spend");
  assert.equal(spend.opts["per-session"], "0.2");
  assert.equal(spend.opts["max-per-session"], "1.5");
  assert.equal(spend.opts["max-tokens"], "64");
  assert.equal(spend.opts.sessions, "4");
  assert.equal(spend.opts.budget, "2");
  assert.deepEqual(c.snapshot().wallets[0].settings, { perSession: "0.2", maxPerSession: "1.5", maxTokens: "64", sessions: "4", budget: "2" });
  await c.close();
});

test("controller: không đủ số dư thì không chi tiêu, vẫn thử claim, rồi chờ", async () => {
  const r = rig({ balance: parseFlop("0.05") });
  const c = createController(r.k, { opts: { cycles: "1" }, t, lang: "vi", wallets: r.wallets, endMs: 0, emit: r.emit, busy: new Set() });
  const run = c.start(0, {});
  for (let i = 0; i < 40; i++) await new Promise((x) => setImmediate(x));
  c.stop(0);
  await run;
  assert.equal(r.calls.filter((x) => x.kind === "spend").length, 0);
  assert.equal(r.calls.filter((x) => x.kind === "claim").length, 1);
  assert.ok(c.snapshot().wallets[0].logs.some((l) => /chưa đủ để chi tiêu/.test(l.line)));
  await c.close();
});

test("controller: dừng giữa lúc chờ thì vòng lặp kết thúc ngay, không chạy tiếp", async () => {
  const r = rig({ spend: async (client, pair, journal, opts, _t, ctx) => { r.calls.push({ kind: "spend", at: r.clock.ms }); return { ok: 0, failed: 0, spent: 0n }; } });
  const c = createController(r.k, { opts: {}, t, lang: "vi", wallets: r.wallets, endMs: 0, emit: r.emit, busy: new Set() });
  const run = c.start(0, {});
  for (let i = 0; i < 30; i++) await new Promise((x) => setImmediate(x));
  assert.equal(c.snapshot().wallets[0].running, true);
  c.stop(0);
  assert.equal(c.snapshot().wallets[0].stopping, true);
  await Promise.race([run, new Promise((_, rej) => setTimeout(() => rej(new Error("không dừng được")), 3000))]);
  const w = c.snapshot().wallets[0];
  assert.equal(w.running, false);
  assert.equal(w.stopping, false);
  assert.ok(w.logs.some((l) => /Đã dừng chế độ tự động/.test(l.line)));
  const spends = r.calls.filter((x) => x.kind === "spend").length;
  await new Promise((x) => setTimeout(x, 30));
  assert.equal(r.calls.filter((x) => x.kind === "spend").length, spends, "không chi thêm sau khi dừng");
  await c.close();
});

test("controller: hai ví dùng chung tập miner bận, ví 2 bắt đầu muộn 45 giây", async () => {
  const r = rig({ wallets: 2 });
  const busy = new Set();
  const c = createController(r.k, { opts: { cycles: "1" }, t, lang: "vi", wallets: r.wallets, endMs: 0, emit: r.emit, busy });
  await c.runAll({}, 45000);
  const spends = r.calls.filter((x) => x.kind === "spend");
  assert.equal(spends.length, 2);
  assert.equal(spends[0].ctx.busy, busy);
  assert.equal(spends[1].ctx.busy, busy, "cùng một Set cho cả hai ví");
  assert.ok(spends[1].at - spends[0].at >= 45000 - 5000, "ví 2 lệch giờ");
  assert.deepEqual(spends.map((s) => s.address), ["5Addr0", "5Addr1"]);
  assert.equal(c.snapshot().wallets.length, 2);
  await c.close();
});

test("controller: claim/recover thủ công chạy một lần, bị từ chối khi ví đang chạy", async () => {
  const r = rig({ claim: { ok: true } });
  const c = createController(r.k, { opts: {}, t, lang: "vi", wallets: r.wallets, endMs: 0, emit: r.emit, busy: new Set() });
  await c.claim(0);
  assert.equal(r.calls.filter((x) => x.kind === "claim").length, 1);
  assert.equal(r.calls[0].minutes, 0, "claim thủ công không chờ lâu");
  assert.equal(c.snapshot().wallets[0].running, false);
  await c.recover(0);
  assert.equal(c.snapshot().wallets[0].phase, "idle");
  assert.equal(await c.claim(7), false, "ví không tồn tại");
  const hang = new Promise(() => {});
  r.k.claimGrant = async () => hang;
  c.claim(0);
  await new Promise((x) => setImmediate(x));
  assert.equal(c.snapshot().wallets[0].running, true);
  assert.equal(await c.recover(0), false, "đang bận thì không chạy thêm");
});

test("controller: phí mạng thời gian thực (hệ số, phí mở kênh/hoàn tiền, độ trễ chốt khối, lịch sử)", async () => {
  const r = rig();
  const c = createController(r.k, { opts: {}, t, lang: "vi", wallets: r.wallets, endMs: 1234, emit: r.emit, busy: new Set() });
  await c.pollFee();
  await c.pollFee();
  const snap = c.snapshot();
  assert.equal(snap.endMs, 1234);
  assert.deepEqual({ ...snap.fee, at: 0 }, { at: 0, multiplier: 3, level: "low", open: "0.0084", refund: "0.0100", lag: 2, ok: true });
  assert.equal(snap.feeHistory.length, 2);
  const events = r.events.filter((e) => e.type === "fee");
  assert.equal(events.length, 2);
  r.k.feeMultiplierNow = async () => { throw new Error("mất mạng"); };
  await c.pollFee();
  assert.equal(c.snapshot().fee.ok, false, "lỗi thì đánh dấu mất kết nối nhưng giữ số cũ");
  assert.equal(c.snapshot().fee.multiplier, 3);
  await c.close();
});

test("controller: faucet từ chối vì chưa có phiên đã kết toán thì thử claim lại sớm sau khi chi tiêu; vì giới hạn 24 giờ thì không", async () => {
  const early = rig({ claim: { ok: false, nextInMs: 3 * 3600e3, reason: "agent_spend_missing" } });
  const c1 = createController(early.k, { opts: { cycles: "1" }, t, lang: "vi", wallets: early.wallets, endMs: 0, emit: early.emit, busy: new Set() });
  await c1.start(0, {});
  const spendAt = early.calls.find((x) => x.kind === "spend").at;
  assert.ok(early.wallets[0].journal.data.nextClaimTryAt - spendAt <= 3 * 60e3 + 5000, "hẹn lại sau ~3 phút");
  await c1.close();

  const capped = rig({ claim: { ok: false, nextInMs: 3 * 3600e3, reason: "agent_daily_cap" } });
  const c2 = createController(capped.k, { opts: { cycles: "1" }, t, lang: "vi", wallets: capped.wallets, endMs: 0, emit: capped.emit, busy: new Set() });
  await c2.start(0, {});
  const claimAt = capped.calls.find((x) => x.kind === "claim").at;
  assert.equal(capped.wallets[0].journal.data.nextClaimTryAt, claimAt + 3 * 3600e3, "giữ nguyên lịch faucet cho phép");
  await c2.close();
});

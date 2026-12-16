// controller.mjs: điều khiển 1–2 ví chạy tự động (vòng lặp 24 giờ), dùng chung cho lệnh `auto` và giao diện `web`.
// Không import kfa.mjs (tránh vòng import): kfa.mjs đưa các hàm lõi vào qua tham số `k`.
import { formatFlop } from "./lib.mjs";

const CLAIM_PERIOD_MS = 24 * 3600e3 + 5 * 60e3; // faucet cấp lại sau 24 giờ
const NAP_STEP_MS = 5000;
const MIN_CLAIM_RETRY_MS = 10 * 60e3;
const MAX_CLAIM_RETRY_MS = 6 * 3600e3;
const IDLE_RETRY_MS = 30 * 60e3;
const LOG_RING = 600;
const FEE_HISTORY = 60;

/** Mức phí theo hệ số của mạng: SDK không mở phiên mới khi trên 50x. */
export function feeLevel(multiplier) {
  if (multiplier === null || Number.isFinite(multiplier) === false) return "unknown";
  if (multiplier <= 10) return "low";
  if (multiplier <= 50) return "mid";
  return "high";
}

/**
 * k: { deps, logContext, spendRun, claimGrant, recoverOnce, recheckUnclear, pendingEntries, freeBalance, rpcRetry,
 *      channelFeesNow, feeMultiplierNow, finalityLag, journalSummary, FEE_RESERVE }
 * init: { opts, t, lang, wallets: [{ pair, client, journal, name }], endMs, emit, onLine, busy, feeMs, refreshMs }
 */
export function createController(k, init) {
  const { opts, t, lang, endMs, emit = () => {}, feeMs = 0, refreshMs = 0 } = init;
  const now = () => k.deps.now();
  const wallets = init.wallets.map((w, i) => ({
    ...w, i, address: w.pair.address, did: w.did ?? null, name: w.name ?? `ví ${i + 1}`,
    running: false, stopRequested: false, phase: "idle", balance: null, voucher: null, ok: 0, failed: 0, spent: 0n,
    lastReply: null, lastHost: null, nextClaimAt: null, logs: [], done: null,
    settings: { perSession: "", maxPerSession: "", maxTokens: "", sessions: "", budget: "" },
  }));
  let fee = null;
  const feeHistory = [];
  const timers = [];
  let closed = false;

  const view = (w, withLogs = false) => ({
    i: w.i, name: w.name, address: w.address, did: w.did, running: w.running, stopping: w.running && w.stopRequested, phase: w.phase,
    balance: w.balance === null ? null : formatFlop(w.balance, 4), voucher: w.voucher === null ? null : formatFlop(w.voucher, 4), ok: w.ok, failed: w.failed, spent: formatFlop(w.spent, 4),
    lastReply: w.lastReply, lastHost: w.lastHost, nextClaimAt: w.nextClaimAt, settings: w.settings,
    ...(withLogs ? { logs: w.logs.slice(-250) } : {}),
  });
  const push = (w) => emit({ type: "wallet", wallet: view(w) });
  const setPhase = (w, phase) => {
    w.phase = phase;
    push(w);
  };
  const sink = (w) => (line) => {
    for (const text of String(line).split("\n")) {
      const entry = { at: now(), line: text };
      w.logs.push(entry);
      if (w.logs.length > LOG_RING) w.logs.shift();
      emit({ type: "log", i: w.i, ...entry });
      init.onLine?.(w, text);
    }
  };
  const inWallet = (w, fn) => k.logContext.run({ sink: sink(w) }, fn);

  const refreshBalance = async (w) => {
    try {
      w.balance = await k.freeBalance(w.client.api, w.address);
      if (k.voucherBalance) w.voucher = await k.voucherBalance(w.client.api, w.address);
      push(w);
    } catch {
      // lần sau thử lại
    }
  };

  const nap = async (w, ms) => {
    const end = now() + ms;
    while (w.stopRequested === false && closed === false && now() < end) await k.deps.sleep(Math.min(NAP_STEP_MS, Math.max(1, end - now())));
  };

  const recoverAll = async (w) => {
    for (const entry of k.pendingEntries(w.journal)) {
      try {
        await k.recoverOnce(w.client, w.journal, entry, true, t);
      } catch {
        // để lần sau hoặc lệnh recover
      }
    }
    await k.recheckUnclear(w.journal, t);
  };

  /** Vòng lặp 24 giờ của một ví. */
  const autoLoop = async (w, o, startDelayMs) => {
    const maxCycles = o.cycles === undefined ? Infinity : Number(o.cycles);
    const feeWaitMs = (o["fee-wait"] === undefined ? 120 : Number(o["fee-wait"])) * 60e3;
    let cycles = 0;
    if (startDelayMs > 0) {
      setPhase(w, "wait");
      await nap(w, startDelayMs);
    }
    while (w.stopRequested === false && closed === false && cycles < maxCycles) {
      setPhase(w, "recover");
      await recoverAll(w);
      // 1) Claim khi đến lượt (24 giờ sau lần cấp trước); bị từ chối thì hẹn lần sau.
      const due = w.journal.data.nextClaimTryAt ?? 0;
      if (now() >= due) {
        setPhase(w, "claim");
        const info = {};
        const before = await k.rpcRetry(() => k.freeBalance(w.client.api, w.address), t);
        const got = await k.claimGrant(w.pair, w.journal, t, 30, info);
        if (got) {
          k.log?.(t("autoClaimed"));
          w.journal.data.nextClaimTryAt = now() + CLAIM_PERIOD_MS;
          await k.deps.sdk.waitForAvailableBalance(w.client.api, w.address, Number(formatFlop(before)) + 0.5, 120000).catch(() => false);
        } else {
          const wait = Math.min(MAX_CLAIM_RETRY_MS, Math.max(MIN_CLAIM_RETRY_MS, (info.nextAtMs ?? now() + 3600e3) - now()));
          w.journal.data.nextClaimTryAt = now() + wait;
          w.claimNeedsSpend = info.reason === "agent_spend_missing";
        }
        w.journal.save();
        w.nextClaimAt = w.journal.data.nextClaimTryAt;
        await refreshBalance(w);
      }
      // 2) Chi tiêu toàn bộ số dư khả dụng.
      const balance = await k.rpcRetry(() => k.freeBalance(w.client.api, w.address), t);
      w.balance = balance;
      const usable = balance > k.FEE_RESERVE + (k.MIN_USABLE ?? 0n);
      let progressed = false;
      if (usable && w.stopRequested === false) {
        cycles++;
        setPhase(w, "spend");
        k.log?.(t("autoCycle", { n: cycles }));
        const budget = o.budget ?? formatFlop(balance - k.FEE_RESERVE, 6);
        k.log?.(t("autoBudget", { budget: formatFlop(balance - k.FEE_RESERVE, 4), balance: formatFlop(balance, 4) }));
        const runOpts = {
          ...o, yes: true, claim: undefined, budget,
          "per-session": o["per-session"] ?? "0.05", "max-per-session": o["max-per-session"] ?? "3", sessions: o.sessions ?? "30",
        };
        const result = await k.spendRun(w.client, w.pair, w.journal, runOpts, t, {
          lang, busy: init.busy, feeWaitMs, feeEfficient: true, shouldStop: () => w.stopRequested || closed,
          onSession: (e) => {
            if (e.ok) {
              w.ok++;
              w.spent += e.escrow;
              w.lastReply = (e.reply ?? "").slice(0, 160);
              w.lastHost = e.host;
            } else w.failed++;
            push(w);
          },
        });
        k.log?.(t("autoSpendDone", { n: cycles, ok: result.ok, spent: formatFlop(result.spent, 4) }));
        progressed = result.ok > 0;
        // Faucet vừa từ chối vì chưa có phiên đã kết toán: giờ đã có, thử claim sớm. Từ chối vì giới hạn 24 giờ thì không.
        if (progressed && w.claimNeedsSpend === true && (w.journal.data.nextClaimTryAt ?? 0) - now() > 5 * 60e3) {
          w.claimNeedsSpend = false;
          w.journal.data.nextClaimTryAt = now() + 3 * 60e3;
          w.journal.save();
        }
        await refreshBalance(w);
      } else if (usable === false) {
        k.log?.(t("autoLowBalance", { free: formatFlop(balance, 4) }));
      }
      if (cycles >= maxCycles || w.stopRequested || closed) break;
      // 3) Chờ: tới lượt claim kế tiếp, hoặc 30 phút nếu không có tiến triển (tránh vòng lặp dày).
      const next = w.journal.data.nextClaimTryAt ?? now() + IDLE_RETRY_MS;
      const waitMs = Math.max(30e3, Math.min(progressed ? 60e3 : IDLE_RETRY_MS, next - now()));
      w.nextClaimAt = next;
      setPhase(w, "wait");
      k.log?.(t("autoNextClaim", { at: new Date(next).toLocaleString(t("locale")), hours: Math.max(0, Math.round((next - now()) / 3600e3)) }));
      await nap(w, waitMs);
    }
    if (cycles >= maxCycles && maxCycles !== Infinity) k.log?.(t("autoCyclesDone", { n: maxCycles }));
  };

  const start = (i, settings = {}, { delayMs = 0 } = {}) => {
    const w = wallets[i];
    if (w === undefined || w.running) return w?.done ?? Promise.resolve();
    w.running = true;
    w.stopRequested = false;
    const o = { ...opts };
    const map = { perSession: "per-session", maxPerSession: "max-per-session", maxTokens: "max-tokens", sessions: "sessions", budget: "budget" };
    for (const [from, to] of Object.entries(map)) {
      const v = String(settings[from] ?? "").trim();
      if (v !== "") {
        o[to] = v;
        w.settings[from] = v;
      }
    }
    push(w);
    w.done = inWallet(w, async () => {
      try {
        await autoLoop(w, o, delayMs);
      } catch (error) {
        k.log?.(`${t("errorPrefix")}${String(error?.message ?? error).slice(0, 300)}`);
      } finally {
        w.running = false;
        w.stopRequested = false;
        setPhase(w, "idle");
        k.log?.(t("autoStopped"));
      }
    });
    return w.done;
  };

  const stop = (i) => {
    const w = wallets[i];
    if (w?.running) {
      w.stopRequested = true;
      push(w);
    }
  };

  /** Chạy một lần: xin faucet / thu hồi kênh. */
  const once = (i, label, fn) => {
    const w = wallets[i];
    if (w === undefined || w.running) return Promise.resolve(false);
    w.running = true;
    push(w);
    return inWallet(w, async () => {
      try {
        setPhase(w, label);
        await fn(w);
      } catch (error) {
        k.log?.(`${t("errorPrefix")}${String(error?.message ?? error).slice(0, 300)}`);
      } finally {
        w.running = false;
        await refreshBalance(w);
        setPhase(w, "idle");
      }
    });
  };
  const claim = (i) => once(i, "claim", async (w) => {
    const info = {};
    await k.claimGrant(w.pair, w.journal, t, 0, info);
  });
  const recover = (i) => once(i, "recover", (w) => recoverAll(w));

  const pollFee = async () => {
    const w = wallets[0];
    if (w === undefined || closed) return;
    try {
      const [multiplier, fees, lag] = await Promise.all([
        k.feeMultiplierNow(w.client.api),
        k.channelFeesNow(w.client.api, w.address),
        Promise.resolve(k.finalityLag(w.client.api)).catch(() => null),
      ]);
      const x = multiplier === null ? null : Number((multiplier * 1000n) / 10n ** 18n) / 1000;
      fee = {
        at: now(), multiplier: x, level: feeLevel(x),
        open: fees ? formatFlop(fees.open, 4) : null, refund: fees ? formatFlop(fees.refund, 4) : null,
        lag: lag === null ? null : Number(lag), ok: true,
      };
      if (x !== null) {
        feeHistory.push({ at: fee.at, x });
        if (feeHistory.length > FEE_HISTORY) feeHistory.shift();
      }
    } catch {
      fee = { ...(fee ?? {}), at: now(), ok: false };
    }
    emit({ type: "fee", fee, history: feeHistory });
  };

  if (feeMs > 0) {
    pollFee();
    timers.push(setInterval(pollFee, feeMs));
  }
  if (refreshMs > 0) {
    const tick = () => wallets.filter((w) => w.running === false).forEach((w) => refreshBalance(w));
    for (const w of wallets) refreshBalance(w);
    timers.push(setInterval(tick, refreshMs));
  }
  for (const timer of timers) timer.unref?.();

  return {
    wallets, start, stop, claim, recover, pollFee,
    /** Chạy hết các ví (ví thứ hai lệch 45 giây để không tranh miner/faucet cùng lúc). */
    runAll: (settings = {}, staggerMs = 45e3) => Promise.all(wallets.map((w, i) => start(i, settings, { delayMs: i * staggerMs }))),
    stopAll: () => wallets.forEach((w) => stop(w.i)),
    snapshot: () => ({ now: now(), endMs, fee, feeHistory, wallets: wallets.map((w) => view(w, true)) }),
    close: async () => {
      closed = true;
      for (const timer of timers) clearInterval(timer);
      wallets.forEach((w) => stop(w.i));
      await Promise.all(wallets.map((w) => w.done ?? null));
    },
  };
}

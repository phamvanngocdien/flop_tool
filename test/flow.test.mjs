// End-to-end flows of kfa.mjs against a simulated chain, explorer, miners and SDK (no network).
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { Keyring } from "@polkadot/keyring";
import { cryptoWaitReady, decodeAddress } from "@polkadot/util-crypto";
import { u8aToHex, hexToU8a } from "@polkadot/util";
import { deps, main, VERSION } from "../kfa.mjs";
import { TESTNET_GENESIS, parseFlop, registerLanguage } from "../lib.mjs";
import { MESSAGES as LEGACY, PROMPTS as LEGACY_PROMPTS } from "./fixtures/legacy-langs.mjs";

// Các flow test gốc kiểm tra logic qua bảng Thổ/Anh cũ (chỉ nạp trong test); bản Việt có test riêng ở cuối tệp.
for (const lang of ["tr", "en"]) registerLanguage(lang, { messages: LEGACY[lang], prompts: LEGACY_PROMPTS[lang] });

await cryptoWaitReady();
const original = { ...deps };
const PASSWORD = "test-password-123";
const agent = new Keyring({ type: "ed25519", ss58Format: 42 }).addFromUri("//KfaTestAgent");
const agent2 = new Keyring({ type: "ed25519", ss58Format: 42 }).addFromUri("//KfaSecondAgent", { name: "w2" });
const third = new Keyring({ type: "sr25519", ss58Format: 42 }).addFromUri("//KfaThirdMiner").address;

const GOOD = { address: "5FNcP6DJeVoxipbzDsv77sHPQQnB93JcRK4yWnA4857pnJhU", endpoint: "https://miner08.95-216-35-23.sslip.io" };
const SECOND = { address: "5CLZPDADxCbkvpVnYRb4yCQ5KX7VbzCeqnGZyHwruzB4YTjF", endpoint: "https://miner02.95-216-35-23.sslip.io" };
const DEAD = { address: "5FkEZn3AVi7GMmD9qXqofzhWcjKHhbm2HBqHL3mZBKAbyu5M", endpoint: "https://edge-15.f.tensormesh.app" };
const WRONG = { address: "5Gn8Qn3BtPfBBjhzB4cCc1VqiRbjSi1Tt2Kc7bFaJKsWeEBe", endpoint: "https://miner.oblikhan.dev" };
const THIRD = { address: third, endpoint: "https://third.example.org" };
const FLAKY = { address: "5C7nvF6TaV6gppn4h3qWrhSUH6HitQotZvNVU7dX3e4FoPHk", endpoint: "https://pc1-flop.a8journey.com" };
const PRICEY = { address: "5CcjwftVMgWxdJV8Bfv5jPpVcuXyLFUgvAxibPnpDDxVjUbx", endpoint: "https://pc2-flop.a8journey.com" };
const OPEN_FEE = parseFlop("0.0084");

function world({ github = null, sessions = [], faucet = [], flopscanDown = false } = {}) {
  const clock = { ms: Date.parse("2026-11-30T15:00:00Z") };
  const chain = { block: 461000n, lag: 0n, lagUntil: null, settleAt: null, channels: new Map(), events: new Map(), balance: parseFlop("2") };
  const net = { flopscanDown, extra: new Map() };
  const calls = [];
  const active = new Map();
  const concurrency = { max: 0 };
  const bare = (address) => u8aToHex(decodeAddress(address)).slice(2);
  const paid = (minutesAgo, escrow = "50000000000000000") => ({ paymentStatus: "PAID", status: "settled", escrow, openedAt: clock.ms - (minutesAgo + 3) * 60e3, updatedAt: clock.ms - minutesAgo * 60e3, agent: `agent${minutesAgo}` });
  const refunded = (minutesAgo) => ({ paymentStatus: "REFUNDED", status: "timedout", escrow: "50000000000000000", openedAt: clock.ms - (minutesAgo + 24) * 60e3, updatedAt: clock.ms - minutesAgo * 60e3 });
  const record = (paidCount, inFlight, refundedCount = 0, escrow = undefined) => ({
    isActive: true, blacklisted: false, availability: "available", calibration: { leaseState: "active" }, workerBuild: { version: "0.1.544" },
    work: {
      settled: 10, inFlight,
      recentSessions: [...Array.from({ length: paidCount }, (_, i) => paid(5 + i * 10, escrow)), ...Array.from({ length: refundedCount }, (_, i) => refunded(8 + i * 10))],
    },
  });
  const flopscan = new Map([
    [GOOD.address, () => record(3, 1)],
    [SECOND.address, () => record(5, 8)],
    [DEAD.address, () => record(0, 0)],
    [WRONG.address, () => record(4, 1)],
    [THIRD.address, () => record(2, 2)],
    [FLAKY.address, () => record(2, 0, 3)],
    [PRICEY.address, () => record(3, 0, 0, "900000000000000000")],
  ]);
  const proofs = new Map([
    [GOOD.endpoint, () => ({ account: GOOD.address })],
    [SECOND.endpoint, () => ({ account: SECOND.address })],
    [WRONG.endpoint, () => ({ account: GOOD.address })],
    [THIRD.endpoint, () => ({ account: THIRD.address })],
    [FLAKY.endpoint, () => ({ account: FLAKY.address })],
    [PRICEY.endpoint, () => ({ account: PRICEY.address })],
    [DEAD.endpoint, () => ({ account: DEAD.address })],
  ]);
  const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  const visible = (x) => (x.visibleAt ?? 0) <= clock.ms; // FLOPScan can show a settlement a little later
  const fetch = async (url, init = {}) => {
    const u = String(url);
    if (u.startsWith("https://testnet.flopscan.io/api/compute-channels/")) {
      if (net.flopscanDown) return json({ error: "Era-T reader unavailable" }, 503);
      const id = u.split("/").pop();
      for (const list of net.extra.values()) {
        const hit = list.find((x) => x.channelId === id && visible(x));
        if (hit) return json(hit);
      }
      return json({ error: "Era-T reader unavailable" }, 503);
    }
    if (u.startsWith("https://testnet.flopscan.io/api/miners/")) {
      if (net.flopscanDown) return json({ error: "Era-T reader unavailable" }, 503);
      const address = u.split("/").pop();
      const make = flopscan.get(address);
      if (make === undefined) return json({ error: "not found" }, 404);
      const rec = make();
      rec.work.recentSessions.push(...(net.extra.get(address) ?? []).filter(visible));
      return json(rec);
    }
    if (u === "https://gateway.testnet.flop.network/v1/models") {
      return json({ data: [{ id: "qwen/qwen3-8b", "x-flop": { price_sources: [{ miner_address: GOOD.address, flop_per_gn: "0.00000002", gn_per_completion_token: "30", gn_per_prompt_token: "30" }] } }] });
    }
    if (u.startsWith("https://api.github.com/")) {
      if (github === null) throw new TypeError("fetch failed");
      return json(u.includes("/comments") ? [] : { body: github });
    }
    if (u.endsWith("/session/info-proof")) {
      assert.equal(init.method, "POST");
      assert.match(JSON.parse(init.body).challenge, /^[0-9a-f]{64}$/);
      const make = proofs.get(u.replace("/session/info-proof", ""));
      if (make === undefined) throw new TypeError("fetch failed");
      const p = make();
      return json({
        genesis_hash: TESTNET_GENESIS.slice(2), account_id: bare(p.account), enclave_key: "00".repeat(32), ready: true,
        model_identity: { requested_slug: "qwen/qwen3-8b" }, image: { version: "0.1.544", revision: "e574b0f" }, signature: "00".repeat(64),
      });
    }
    throw new Error(`unexpected fetch ${u}`);
  };
  const wrap = (c) => ({ state: { type: c.state, asSettling: { challengeEnd: c.challengeEnd } }, openedAt: c.openedAt, sla: { maxDuration: c.maxDuration } });
  const api = {
    consts: {
      computeChannel: { maxUnconsentedSessionBlocks: 1000, unconsentedReservationTariff: 100, basePerTurn: 1000 },
      babe: { expectedBlockTime: 1000 },
    },
    query: {
      system: { account: async () => ({ data: { free: chain.balance, frozen: 0n } }) },
      transactionPayment: {
        nextFeeMultiplier: async () => {
          if (chain.multiplier === undefined) throw new Error("no fee multiplier in this simulation");
          return { toString: () => chain.multiplier.toString() };
        },
      },
    },
    rpc: {
      chain: {
        getFinalizedHead: async () => "0xhead",
        getHeader: async (hash) => ({ number: hash === undefined ? chain.block + chain.lag : chain.block }),
        getBlockHash: async (n) => `0xblock${n}`,
      },
    },
    at: async (hash) => ({
      query: {
        computeChannel: {
          channels: async (id) => {
            const c = chain.channels.get(id);
            return c ? { isNone: false, unwrap: () => wrap(c) } : { isNone: true };
          },
        },
        system: { events: async () => chain.events.get(hash) ?? [] },
      },
    }),
    disconnect: async () => {},
  };
  const capacities = new Map([[SECOND.address, { block: chain.block, cap: 10n ** 13n, reserved: 0n, rate: 10n ** 12n, free: 10n ** 13n, fits: true }]]);
  class ChainClient {
    async timeout(id) {
      const hex = u8aToHex(id);
      const c = chain.channels.get(hex);
      assert.ok(c && c.state === "Open" && chain.block > c.openedAt + c.maxDuration, "timeout only after the end block");
      chain.channels.delete(hex);
      chain.balance += c.escrow;
      calls.push(["timeout", hex]);
      return { channelId: id, refunded: c.escrow, txHash: "0xrefund" };
    }
    async expireForceOpen(id) {
      const hex = u8aToHex(id);
      const c = chain.channels.get(hex);
      assert.ok(c && c.state === "PendingAck" && chain.block > c.ackDeadline, "expire only after the ack deadline");
      chain.channels.delete(hex);
      chain.balance += c.escrow;
      calls.push(["expireForceOpen", hex]);
      return { channelId: id, refunded: c.escrow, failedAcks: 0, txHash: "0xexpire" };
    }
    async finalize(id) {
      const hex = u8aToHex(id);
      const c = chain.channels.get(hex);
      assert.ok(c && c.state === "Settling" && chain.block >= c.challengeEnd, "finalize only after the challenge window");
      chain.channels.delete(hex);
      calls.push(["finalize", hex]);
      return { channelId: id, minerPaid: (c.escrow * 85n) / 100n, burned: 0n, aggregateGn: 2000n, cooperative: false, txHash: "0xfinal" };
    }
  }
  const open = async (o, state = "Open") => {
    const channelId = u8aToHex(randomBytes(32));
    await o.onPrepared({ version: 1, channelId, sessionSeed: "0xsecretseed", escrow: o.maxFlop.toString(), miner: o.miner, model: o.model });
    chain.balance -= o.maxFlop + OPEN_FEE;
    chain.channels.set(channelId, { state, openedAt: chain.block, maxDuration: 1035n, escrow: o.maxFlop, ackDeadline: chain.block + 120n });
    return channelId;
  };
  const behaviours = {
    success: async (o) => {
      const channelId = await open(o);
      chain.channels.delete(channelId);
      const minerPaid = (o.maxFlop * 85n) / 100n;
      return {
        reply: "<think>\nkısa düşünce\n</think>\n\nBlokzincir, kayıtları bloklar halinde tutan ortak bir defterdir.", receipts: [], miner: o.miner,
        channelId: hexToU8a(channelId), settlement: { channelId: hexToU8a(channelId), minerPaid, burned: 0n, aggregateGn: 2315n, cooperative: true, txHash: "0xsettle" },
        settleTx: "0xsettle",
      };
    },
    stuck: async (o) => {
      const channelId = await open(o);
      throw Object.assign(new Error("direct session failed; on-chain recovery failed"), {
        channelId: hexToU8a(channelId),
        diagnostics: { version: 1, failure: { stage: "session", code: "RPC_DISCONNECTED" }, recovery: { stage: "inspect_finalized", code: "UNCLASSIFIED", outcome: "unknown" } },
      });
    },
    refundedBySdk: async (o) => {
      const channelId = await open(o);
      chain.channels.delete(channelId);
      chain.balance += o.maxFlop;
      throw Object.assign(new Error("miner acknowledgement timed out"), {
        channelId: hexToU8a(channelId),
        diagnostics: { version: 1, failure: { stage: "acknowledgement", code: "ACK_TIMEOUT" }, recovery: { stage: "expire_force_open", code: "FORCE_OPEN_EXPIRED", outcome: "confirmed" } },
      });
    },
    openUnknown: async (o) => {
      const channelId = await open(o, "PendingAck");
      chain.events.set(`0xblock${chain.block}`, [{ event: { section: "computeChannel", method: "ForceOpenRequested", data: { channelId: { toHex: () => channelId }, ackDeadline: chain.block + 120n } } }]);
      throw Object.assign(new Error(`open submission outcome unknown; retain the original intent and reconcile before retrying`), { channelId: hexToU8a(channelId) });
    },
    refused402: async (o) => {
      const channelId = await open(o);
      chain.channels.delete(channelId);
      chain.balance += o.maxFlop;
      throw Object.assign(new Error(`${o.endpoint}/session/open → 402 {"error":"this miner serves sessions with an escrow of at least 0.9 FLOP per turn (0.9 FLOP for 1 turn(s)); this channel holds 0.05 FLOP. A session below the minimum is not served"}`), {
        channelId: hexToU8a(channelId),
        diagnostics: { version: 1, failure: { stage: "session", code: "HTTP_402" }, recovery: { stage: "timeout", code: "TIMED_OUT_REFUNDED", outcome: "confirmed" } },
      });
    },
    reconLanded: async (o) => {
      const channelId = await open(o);
      chain.settleAt = { ms: clock.ms + 90e3, id: channelId, miner: o.miner, escrow: o.maxFlop };
      throw Object.assign(new Error(`cooperative settlement outcome unknown; inspect finalized history before recovery (channel ${channelId})`), {
        channelId: hexToU8a(channelId),
        diagnostics: { version: 1, failure: { stage: "settlement", code: "RECONCILIATION_UNKNOWN" }, recovery: { stage: "cooperative_settlement", code: "RECONCILIATION_UNKNOWN", outcome: "unknown" } },
      });
    },
    reconLate: async (o) => {
      const channelId = await open(o);
      chain.settleAt = { ms: clock.ms + 90e3, id: channelId, miner: o.miner, escrow: o.maxFlop, indexDelayMs: 60e3 };
      throw Object.assign(new Error(`cooperative settlement outcome unknown; inspect finalized history before recovery (channel ${channelId})`), {
        channelId: hexToU8a(channelId),
        diagnostics: { version: 1, failure: { stage: "settlement", code: "RECONCILIATION_UNKNOWN" }, recovery: { stage: "cooperative_settlement", code: "RECONCILIATION_UNKNOWN", outcome: "unknown" } },
      });
    },
    reconUnseen: async (o) => {
      const channelId = await open(o);
      chain.settleAt = { ms: clock.ms + 90e3, id: channelId, miner: o.miner, escrow: o.maxFlop, indexDelayMs: 3600e3 };
      throw Object.assign(new Error(`cooperative settlement outcome unknown; inspect finalized history before recovery (channel ${channelId})`), {
        channelId: hexToU8a(channelId),
        diagnostics: { version: 1, failure: { stage: "settlement", code: "RECONCILIATION_UNKNOWN" }, recovery: { stage: "cooperative_settlement", code: "RECONCILIATION_UNKNOWN", outcome: "unknown" } },
      });
    },
    reconNever: async (o) => {
      const channelId = await open(o);
      throw Object.assign(new Error(`cooperative settlement outcome unknown; inspect finalized history before recovery (channel ${channelId})`), {
        channelId: hexToU8a(channelId),
        diagnostics: { version: 1, failure: { stage: "settlement", code: "RECONCILIATION_UNKNOWN" }, recovery: { stage: "cooperative_settlement", code: "RECONCILIATION_UNKNOWN", outcome: "unknown" } },
      });
    },
    beforeOpen: async () => {
      throw new Error("named miner has no active calibration at the finalized head and cannot acknowledge a force-open; nothing was submitted");
    },
    feeCap: async () => {
      throw Object.assign(new Error("direct session open refused: chain fee multiplier 62.3x exceeds ceiling 50x"), {
        code: "FEE_MULTIPLIER_EXCEEDED", multiplierRaw: 623n * 10n ** 17n, maxMultiplierRaw: 50n * 10n ** 18n,
      });
    },
  };
  const sdk = {
    connectFlopApi: async (rpc, _rpc, options) => {
      assert.equal(options.expectedGenesisHash, TESTNET_GENESIS);
      return api;
    },
    FlopClient: { createWithKeypair: async (rpc, pair, options) => {
      assert.equal(options.expectedGenesisHash, TESTNET_GENESIS);
      assert.equal(pair.isLocked, false);
      return { api, signer: pair, disconnect: async () => {} };
    } },
    computeChannel: {
      readMinerCapacity: async (_api, miner) => capacities.get(miner) ?? { block: chain.block, cap: 1000n, reserved: 0n, rate: 100n, free: 1000n, fits: true },
      FlopChainSubmitter: class { constructor(_api, signer, waitForFinality) { assert.equal(waitForFinality, true); this.signer = signer; } },
      ComputeChannelChainClient: ChainClient,
    },
    runDirectSession: async (o) => {
      assert.equal(o.via, "force");
      assert.equal(typeof o.onPrepared, "function");
      assert.equal(typeof o.maxFlop, "bigint");
      assert.equal(o.maxDurationSeconds, 1200);
      assert.match(o.endpoint, /^https:\/\//);
      calls.push(["session", o.miner, o.maxFlop, o.prompt, o.maxFeeMultiplierRaw, o.signer?.address]);
      const next = sessions.shift() ?? "success";
      // Đo số phiên đồng thời trên cùng một miner (nhường vòng lặp sự kiện để hai ví thật sự đan xen).
      active.set(o.miner, (active.get(o.miner) ?? 0) + 1);
      concurrency.max = Math.max(concurrency.max, active.get(o.miner));
      try {
        await new Promise((resolve) => setImmediate(resolve));
        return await behaviours[next](o);
      } finally {
        active.set(o.miner, active.get(o.miner) - 1);
      }
    },
    getDirectSessionDiagnostics: (e) => e?.diagnostics,
    claimTestnetAgentFunds: async (address, cfg) => {
      assert.ok([agent.address, agent2.address].includes(address));
      const signature = await cfg.sign(new TextEncoder().encode(`claim ${cfg.nonce}`));
      assert.match(signature, /^0x[0-9a-f]{128}$/);
      assert.equal(cfg.timeout, 120000);
      assert.equal(cfg.retryBusy, true);
      calls.push(["claim", cfg.nonce, signature]);
      const r = faucet.shift() ?? { success: true, outcome: "accepted", amount: 10, txHash: "0xgrant" };
      if (r.success) chain.balance += parseFlop(String(r.amount));
      return { ...r, nonce: cfg.nonce };
    },
    waitForAvailableBalance: async () => true,
  };
  const sleep = async (ms) => {
    await new Promise((resolve) => setImmediate(resolve)); // như thời gian thật: các tác vụ khác được chạy trong lúc chờ
    clock.ms += ms;
    chain.block += BigInt(Math.round(ms / 1160));
    if (chain.lagUntil !== null && clock.ms >= chain.lagUntil) chain.lag = 0n;
    if (chain.multiplierDropAt !== undefined && clock.ms >= chain.multiplierDropAt) {
      chain.multiplier = 2n * 10n ** 18n;
      chain.multiplierDropAt = undefined;
    }
    if (chain.settleAt !== null && clock.ms >= chain.settleAt.ms) {
      const { id, miner, escrow, indexDelayMs = 0 } = chain.settleAt;
      chain.channels.delete(id);
      net.extra.set(miner, [...(net.extra.get(miner) ?? []), {
        channelId: id, paymentStatus: "PAID", status: "settled", escrow: escrow.toString(), minerPaid: ((escrow * 85n) / 100n).toString(),
        openedAt: clock.ms - 60e3, updatedAt: clock.ms, agent: "me", visibleAt: clock.ms + indexDelayMs,
      }]);
      chain.settleAt = null;
    }
  };
  return { clock, chain, net, calls, concurrency, api, deps: { sdk, fetch, now: () => clock.ms, sleep } };
}

let home;
let keystore;
let keystore2;
test.beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "kfa-test-"));
  process.env.KFA_HOME = home;
  process.env.FLOP_KEY_PASSWORD = PASSWORD;
  process.env.KFA_LANG = "tr";
  process.env.KFA_NO_DOTENV = "1";
  delete process.env.KFA_KEYSTORES;
  keystore = join(home, "flop-wallet-test.json");
  writeFileSync(keystore, JSON.stringify(agent.toJson(PASSWORD)));
  keystore2 = join(home, "flop-wallet-test2.json");
  writeFileSync(keystore2, JSON.stringify(agent2.toJson(PASSWORD)));
});
test.afterEach(() => Object.assign(deps, original));

async function run(w, args) {
  Object.assign(deps, w.deps);
  const lines = [];
  const keep = { log: console.log, error: console.error };
  console.log = (...a) => lines.push(a.join(" "));
  console.error = (...a) => lines.push(a.join(" "));
  try {
    const code = await main(args);
    return { code, out: lines.join("\n") };
  } finally {
    console.log = keep.log;
    console.error = keep.error;
  }
}
const journalOf = () => JSON.parse(readFileSync(join(home, `journal-${agent.address}.json`), "utf8"));

test("miners: ranks usable miners and says why the others are skipped", async () => {
  const w = world();
  const { code, out } = await run(w, ["miners", "--no-github"]);
  assert.equal(code, 0, out);
  const lines = out.split("\n");
  const first = lines.findIndex((l) => l.startsWith("1. miner08.95-216-35-23.sslip.io"));
  const second = lines.findIndex((l) => l.startsWith("2. miner02.95-216-35-23.sslip.io"));
  assert.ok(first !== -1 && second === first + 1, out);
  assert.match(lines[first], /qwen\/qwen3-8b +PAID\(2sa\) 3 +iade 0 +son ödeme 5 dk önce +kuyruk 1 +ödeme 0\.0500 FLOP/);
  assert.match(lines[second], /ödeme 0\.1020 FLOP/, "SECOND's force-open floor is 0.1 FLOP, escrow +2%");
  assert.match(out, /^Elenen \d+ miner: .*son 2 saatte ödeme yok ya da çok iade.*\. Tek tek görmek için komutun sonuna --all ekle\.$/m);
  assert.match(out, /Elenen \d+ miner: .*oturum sınırının üstünde/);
  assert.match(out, /Elenen \d+ miner: .*ulaşılamıyor/);
  assert.doesNotMatch(out, /edge-15\.f\.tensormesh\.app:/, "one line per skipped miner only with --all");
  assert.doesNotMatch(out, /FLOPScan şu an yanıt vermiyor/);
  const all = (await run(w, ["miners", "--no-github", "--all"])).out;
  assert.match(all, /Elenenler:/);
  assert.match(all, /edge-15\.f\.tensormesh\.app: son 2 saatte hiç ödeme almamış/);
  assert.match(all, /miner\.oblikhan\.dev: uç nokta başka hesaba ait/);
  assert.match(all, /pc1-flop\.a8journey\.com: son 2 saatte ödeme\/iade 2\/3/);
  assert.match(all, /m2\.138-201-203-184\.sslip\.io: ulaşılamıyor/);
  assert.match(all, /pc2-flop\.a8journey\.com: en az 0\.9000 FLOP gerekiyor \(oturum sınırının üstünde\)/);
});

test("spend: pays the best miner until the budget is used, journals without secrets", async () => {
  const w = world();
  const { code, out } = await run(w, ["spend", "--keystore", keystore, "--yes", "--no-github", "--budget", "0.1", "--sessions", "5"]);
  assert.equal(code, 0, out);
  const sessions = w.calls.filter((c) => c[0] === "session");
  assert.equal(sessions.length, 2, out);
  for (const s of sessions) {
    assert.equal(s[1], GOOD.address);
    assert.equal(s[2], parseFlop("0.05"));
    assert.match(s[3], / \/no_think$/);
  }
  assert.match(out, /\[1\] Tamam ✓ ödeme kesinleşti \(miner'a 0\.0425 FLOP\)/);
  assert.match(out, /Yanıt: Blokzincir, kayıtları bloklar halinde tutan ortak bir defterdir\./);
  assert.match(out, /Bütçe doldu: 0\.1000 \/ 0\.1000 FLOP\./);
  assert.match(out, /Özet: 2 oturum tamam, 0 olmadı\. Harcanan: 0\.1000 FLOP\./);
  const j = journalOf();
  assert.deepEqual(j.channels.map((c) => c.status), ["settled", "settled"]);
  assert.ok(j.channels.every((c) => c.intent === undefined && c.minerPaid === "42500000000000000"));
  assert.equal(readFileSync(join(home, `journal-${agent.address}.json`), "utf8").includes("secretseed"), false);
  assert.equal(statSync(join(home, `journal-${agent.address}.json`)).mode & 0o777, 0o600);
});

test("spend: a stuck channel is refunded by the tool, then the next miner is paid", async () => {
  const w = world({ sessions: ["stuck", "success"] });
  const { code, out } = await run(w, ["spend", "--keystore", keystore, "--yes", "--no-github", "--budget", "0.2", "--sessions", "2"]);
  assert.equal(code, 0, out);
  const sessions = w.calls.filter((c) => c[0] === "session");
  assert.deepEqual(sessions.map((s) => s[1]), [GOOD.address, SECOND.address]);
  assert.equal(sessions[1][2], parseFlop("0.102"));
  const refunds = w.calls.filter((c) => c[0] === "timeout");
  assert.equal(refunds.length, 1);
  assert.match(out, /Oturum olmadı: direct session failed/);
  assert.match(out, /SDK kurtarma: UNCLASSIFIED \(unknown\)/);
  assert.match(out, /İade için bekleniyor: blok \d+ \/ \d+/);
  assert.match(out, /İade edildi: 0\.0500 FLOP \(işlem 0xrefund\)/);
  assert.match(out, /Özet: 1 oturum tamam, 1 olmadı\. Harcanan: 0\.1020 FLOP\./);
  const j = journalOf();
  assert.deepEqual(j.channels.map((c) => c.status), ["refunded", "settled"]);
  assert.equal(j.channels[0].refundTx, "0xrefund");
  assert.equal(j.channels[0].intent, undefined);
});

test("spend: a refund the SDK already confirmed needs no waiting", async () => {
  const w = world({ sessions: ["refundedBySdk"] });
  const { out } = await run(w, ["spend", "--keystore", keystore, "--yes", "--no-github", "--sessions", "1"]);
  assert.match(out, /SDK kurtarma: FORCE_OPEN_EXPIRED \(confirmed\)/);
  assert.match(out, /Kanal kapalı; kilitli para kalmadı\./);
  assert.equal(w.calls.some((c) => c[0] === "timeout" || c[0] === "expireForceOpen"), false);
  assert.deepEqual(journalOf().channels.map((c) => c.status), ["refunded"]);
});

test("spend: three failures in a row stop the run; GitHub adds miners", async () => {
  const w = world({ sessions: ["beforeOpen", "beforeOpen", "beforeOpen", "success"], github: `Operator: ${THIRD.address} at ${THIRD.endpoint}/` });
  const { out } = await run(w, ["spend", "--keystore", keystore, "--yes", "--budget", "1", "--sessions", "6"]);
  assert.match(out, /GitHub'dan 1 miner adresi okundu\./);
  assert.match(out, /Üst üste 3 oturum olmadı; durduruluyor\./);
  const sessions = w.calls.filter((c) => c[0] === "session").map((s) => s[1]);
  assert.equal(new Set(sessions).size, 3, "each failed miner is cooled down");
  assert.ok(sessions.includes(THIRD.address));
  assert.equal(existsJournal(), false, "nothing was submitted, nothing journaled");
});

function existsJournal() {
  try {
    return journalOf().channels.length > 0;
  } catch {
    return false;
  }
}

test("spend: no usable miner left -> waits twice, then stops", async () => {
  const w = world({ sessions: ["beforeOpen", "beforeOpen"] });
  const { out } = await run(w, ["spend", "--keystore", keystore, "--yes", "--no-github", "--sessions", "5"]);
  assert.equal((out.match(/Uygun miner yok; 120 sn sonra tekrar bakılacak/g) ?? []).length, 2, out);
  assert.match(out, /Şu an ödeme yapılabilecek uygun miner yok\./);
});

test("spend: low balance stops before opening; --claim tops up from the faucet", async () => {
  const w = world();
  w.chain.balance = parseFlop("0.05");
  const low = await run(w, ["spend", "--keystore", keystore, "--yes", "--no-github", "--sessions", "1"]);
  assert.match(low.out, /Bakiye yetersiz: 0\.0500 FLOP; bir oturum için ~0\.0800 FLOP gerekir/);
  assert.equal(w.calls.some((c) => c[0] === "session"), false);
  const topped = await run(w, ["spend", "--keystore", keystore, "--yes", "--no-github", "--sessions", "1", "--claim"]);
  assert.match(topped.out, /Faucet kabul etti: 10 FLOP/);
  assert.match(topped.out, /\[1\] Tamam ✓/);
});

test("recover: dry run first, then --send expires an unacknowledged force-open", async () => {
  const w = world();
  const channelId = u8aToHex(randomBytes(32));
  w.chain.channels.set(channelId, { state: "PendingAck", openedAt: 460800n, maxDuration: 1035n, escrow: parseFlop("0.25"), ackDeadline: 460950n });
  w.chain.events.set("0xblock460800", [{ event: { section: "computeChannel", method: "ForceOpenRequested", data: { channelId: { toHex: () => channelId }, ackDeadline: 460950n } } }]);
  writeFileSync(join(home, `journal-${agent.address}.json`), JSON.stringify({
    version: 1, address: agent.address, faucet: null,
    channels: [{ id: "x1", channelId, miner: GOOD.address, endpoint: GOOD.endpoint, model: "qwen/qwen3-8b", escrow: "250000000000000000", status: "prepared", createdAt: "2026-11-30T12:00:00.000Z", intent: { sessionSeed: "0xsecretseed" } }],
  }));
  const dry = await run(w, ["recover", "--keystore", keystore]);
  assert.match(dry.out, /\(prepared\): iade edilebilir \(expireForceOpen\)/);
  assert.match(dry.out, /Gönderilebilir\. Göndermek için: --send/);
  assert.equal(w.calls.length, 0);
  const sent = await run(w, ["recover", "--keystore", keystore, "--send"]);
  assert.match(sent.out, /İade edildi: 0\.2500 FLOP \(işlem 0xexpire\)/);
  assert.deepEqual(w.calls.map((c) => c[0]), ["expireForceOpen"]);
  const entry = journalOf().channels[0];
  assert.equal(entry.status, "refunded");
  assert.equal(entry.intent, undefined);
  const again = await run(w, ["recover", "--keystore", keystore]);
  assert.match(again.out, /Bekleyen kanal yok\./);
});

test("recover --wait: finalizes a force-settled channel after its challenge window", async () => {
  const w = world();
  const channelId = u8aToHex(randomBytes(32));
  w.chain.channels.set(channelId, { state: "Settling", openedAt: 460900n, maxDuration: 1035n, escrow: parseFlop("0.05"), challengeEnd: w.chain.block + 200n });
  writeFileSync(join(home, `journal-${agent.address}.json`), JSON.stringify({
    version: 1, address: agent.address, faucet: null,
    channels: [{ id: "x2", channelId, miner: GOOD.address, endpoint: GOOD.endpoint, model: "qwen/qwen3-8b", escrow: "50000000000000000", status: "settling", createdAt: "2026-11-30T13:00:00.000Z" }],
  }));
  const { out } = await run(w, ["recover", "--keystore", keystore, "--wait"]);
  assert.match(out, /Ödeme kesinleştirildi: miner'a 0\.0425 FLOP \(işlem 0xfinal\)/);
  assert.deepEqual(w.calls.map((c) => c[0]), ["finalize"]);
  assert.equal(journalOf().channels[0].status, "settled");
});

test("recover: a just-prepared channel missing from the chain is watched, not dropped", async () => {
  const w = world();
  const channelId = u8aToHex(randomBytes(32));
  writeFileSync(join(home, `journal-${agent.address}.json`), JSON.stringify({
    version: 1, address: agent.address, faucet: null,
    channels: [{ id: "x3", channelId, miner: GOOD.address, endpoint: GOOD.endpoint, model: "qwen/qwen3-8b", escrow: "1", status: "prepared", createdAt: new Date(w.clock.ms - 60e3).toISOString() }],
  }));
  const young = await run(w, ["recover", "--keystore", keystore]);
  assert.match(young.out, /\(prepared\): zincirde henüz görünmüyor, bekleniyor/);
  w.clock.ms += 11 * 60e3;
  const later = await run(w, ["recover", "--keystore", keystore]);
  assert.match(later.out, /\(closed\): kapalı/);
});

test("claim: an unknown faucet outcome keeps its nonce for the retry", async () => {
  const w = world({ faucet: [{ success: false, outcome: "unknown", error: "timeout" }, { success: true, outcome: "accepted", amount: 1, txHash: "0xok" }] });
  const first = await run(w, ["claim", "--keystore", keystore]);
  assert.match(first.out, /Faucet sonucu belirsiz \(timeout\)\. Aynı istek \(nonce \d+\) bir sonraki claim'de tekrar gönderilir/);
  const status = await run(w, ["status", "--keystore", keystore]);
  assert.match(status.out, /Faucet: sonucu belirsiz bir istek var/);
  w.clock.ms += 3600e3;
  const second = await run(w, ["claim", "--keystore", keystore]);
  assert.match(second.out, /Faucet kabul etti: 1 FLOP \(işlem 0xok\)/);
  const nonces = w.calls.filter((c) => c[0] === "claim").map((c) => c[1]);
  assert.equal(nonces.length, 2);
  assert.equal(nonces[0], nonces[1]);
  assert.equal(journalOf().faucet, null);
});

test("wrong password and missing keystore are reported plainly", async () => {
  const w = world();
  process.env.FLOP_KEY_PASSWORD = "not-the-password";
  const bad = await run(w, ["status", "--keystore", keystore]);
  assert.equal(bad.code, 1);
  assert.match(bad.out, /Cüzdan açılamadı: parola yanlış ya da dosya bozuk\./);
  const missing = await run(w, ["spend"]);
  assert.equal(missing.code, 2);
  assert.match(missing.out, /--keystore gerekli/);
});

test("English output", async () => {
  const w = world();
  const { out } = await run(w, ["miners", "--no-github", "--lang", "en"]);
  assert.match(out, /Usable miners \(best first\):/);
  assert.match(out, /1\. miner08\.95-216-35-23\.sslip\.io +qwen\/qwen3-8b +paid\(2h\) 3 +refunded 0/);
  assert.match(out, /\d+ miners skipped: .*above the per-session cap.*\. To see each one, add --all to the command\./);
  const all = (await run(w, ["miners", "--no-github", "--lang", "en", "--all"])).out;
  assert.match(all, /endpoint belongs to another account/);
});

test("FLOPScan down: without its data nobody is paid", async () => {
  const w = world({ flopscanDown: true });
  const { out } = await run(w, ["spend", "--keystore", keystore, "--yes", "--no-github", "--sessions", "1"]);
  assert.match(out, /FLOPScan şu an yanıt vermiyor; son 30 dakikanın önbelleği kullanılıyor/);
  assert.match(out, /Şu an ödeme yapılabilecek uygun miner yok\./);
  assert.match(out, /Elenen \d+ miner: .*FLOPScan verisi yok/);
  assert.equal(w.calls.some((c) => c[0] === "session"), false);
});

test("FLOPScan down: a record cached in the last 30 minutes still counts", async () => {
  const w = world();
  await run(w, ["miners", "--no-github"]);
  w.net.flopscanDown = true;
  w.clock.ms += 10 * 60e3;
  const cached = await run(w, ["miners", "--no-github"]);
  assert.match(cached.out, /FLOPScan şu an yanıt vermiyor/);
  assert.match(cached.out, /1\. miner08\.95-216-35-23\.sslip\.io .* \(FLOPScan önbelleği\)/);
  const paid = await run(w, ["spend", "--keystore", keystore, "--yes", "--no-github", "--sessions", "1"]);
  assert.match(paid.out, /\[1\] Tamam ✓/);
  w.clock.ms += 31 * 60e3;
  const stale = await run(w, ["miners", "--no-github", "--all"]);
  assert.doesNotMatch(stale.out, /Uygun miner'lar/);
  assert.match(stale.out, /miner08\.95-216-35-23\.sslip\.io: FLOPScan verisi alınamadı/);
});

test("finality lag: waits before opening, then opens once finality catches up", async () => {
  const w = world();
  w.chain.lag = 200n;
  w.chain.lagUntil = w.clock.ms + 60e3;
  const { out } = await run(w, ["spend", "--keystore", keystore, "--yes", "--no-github", "--sessions", "1"]);
  assert.match(out, /Ağ blokları geç kesinleştiriyor \(fark 200 blok\); kanal açmadan önce bekleniyor/);
  assert.match(out, /\[1\] Tamam ✓/);
});

test("finality stuck: no channel is opened", async () => {
  const w = world();
  w.chain.lag = 500n;
  const { out } = await run(w, ["spend", "--keystore", keystore, "--yes", "--no-github", "--sessions", "1"]);
  assert.match(out, /Ağ 10 dakikadır blokları kesinleştirmiyor; güvenlik için yeni kanal açılmadı/);
  assert.equal(w.calls.some((c) => c[0] === "session"), false);
});

test("spend: an open the network did not finalize in time is watched and refunded", async () => {
  const w = world({ sessions: ["openUnknown"] });
  const { out } = await run(w, ["spend", "--keystore", keystore, "--yes", "--no-github", "--sessions", "1"]);
  assert.match(out, /Oturum olmadı: open submission outcome unknown/);
  assert.match(out, /Ağ kanal açılışını zamanında kesinleştirmedi; kanal yine de açılmış olabilir/);
  assert.match(out, /İade edildi: 0\.0500 FLOP \(işlem 0xexpire\)/);
  assert.deepEqual(w.calls.filter((c) => c[0] !== "session").map((c) => c[0]), ["expireForceOpen"]);
  assert.deepEqual(journalOf().channels.map((c) => c.status), ["refunded"]);
});

test("miners: a cap that reaches a miner's minimum makes it eligible", async () => {
  const w = world();
  const { out } = await run(w, ["miners", "--no-github", "--max-per-session", "1"]);
  assert.match(out, /pc2-flop\.a8journey\.com +qwen\/qwen3-8b +PAID\(2sa\) 3 +iade 0 .* ödeme 0\.9000 FLOP/);
});

test("miners: when the cap is too low it names the cheapest miner", async () => {
  const w = world();
  const { out } = await run(w, ["miners", "--no-github", "--per-session", "0.01", "--max-per-session", "0.01"]);
  assert.doesNotMatch(out, /Uygun miner'lar/);
  assert.match(out, /Oturum sınırının \(0\.0100 FLOP\) altında uygun miner yok\. En uygunu miner08\.95-216-35-23\.sslip\.io: 0\.0500 FLOP\. Bunu denemek için: --max-per-session 0\.0500/);
});

test("spend: a miner's 402 refusal is learned and respected next time", async () => {
  const w = world({ sessions: ["refused402"] });
  const first = await run(w, ["spend", "--keystore", keystore, "--yes", "--no-github", "--sessions", "1"]);
  assert.match(first.out, /Oturum olmadı: https:\/\/miner08\.95-216-35-23\.sslip\.io\/session\/open → 402/);
  assert.match(first.out, /Bu miner oturum başına en az 0\.9000 FLOP istiyor; araç bunu 24 saat hatırlayacak\./);
  assert.match(first.out, /Kanal kapalı; kilitli para kalmadı\./);
  const after = await run(w, ["miners", "--no-github", "--all"]);
  assert.match(after.out, /miner08\.95-216-35-23\.sslip\.io: en az 0\.9000 FLOP gerekiyor/);
  w.clock.ms += 25 * 3600e3;
  const forgotten = await run(w, ["miners", "--no-github"]);
  assert.match(forgotten.out, /1\. miner08\.95-216-35-23\.sslip\.io/);
});

test("spend: a payment the SDK could not confirm is watched, and counted when the miner settles", async () => {
  const w = world({ sessions: ["reconLanded"] });
  const { out } = await run(w, ["spend", "--keystore", keystore, "--yes", "--no-github", "--sessions", "1"]);
  assert.match(out, /SDK kurtarma: RECONCILIATION_UNKNOWN \(unknown\)/);
  assert.match(out, /Miner yanıt verdi ama ödemeyi zincire yazdığı doğrulanamadı/);
  assert.match(out, /Miner ödemeyi zincire yazdı ✓ \(miner'a 0\.0425 FLOP\)/);
  assert.doesNotMatch(out, /Kanal kapalı; kilitli para kalmadı/);
  assert.match(out, /Özet: 1 oturum tamam, 0 olmadı\. Harcanan: 0\.0500 FLOP\./);
  assert.equal(w.calls.some((c) => c[0] === "timeout"), false);
  const entry = journalOf().channels[0];
  assert.equal(entry.status, "settled");
  assert.equal(entry.minerPaid, "42500000000000000");
});

test("spend: a payment FLOPScan shows a minute late is still counted", async () => {
  const w = world({ sessions: ["reconLate"] });
  const { out } = await run(w, ["spend", "--keystore", keystore, "--yes", "--no-github", "--sessions", "1"]);
  assert.match(out, /Miner ödemeyi zincire yazdı ✓ \(miner'a 0\.0425 FLOP\)/);
  assert.doesNotMatch(out, /Kanal kapalı; kilitli para kalmadı/);
  assert.match(out, /Özet: 1 oturum tamam, 0 olmadı\. Harcanan: 0\.0500 FLOP\./);
  assert.equal(journalOf().channels[0].status, "settled");
});

test("spend: a payment FLOPScan does not show yet is named as unclear, and counted later by status", async () => {
  const w = world({ sessions: ["reconUnseen"] });
  const { out } = await run(w, ["spend", "--keystore", keystore, "--yes", "--no-github", "--sessions", "1"]);
  assert.match(out, /Kanal kapandı, kilitli para kalmadı; ödemenin miner'a gidip gitmediği FLOPScan'de henüz görünmüyor/);
  assert.doesNotMatch(out, /Kanal kapalı; kilitli para kalmadı/);
  assert.match(out, /Özet: 0 oturum tamam, 1 olmadı\./);
  assert.equal(journalOf().channels[0].outcomeUnknown, true);
  const early = await run(w, ["status", "--keystore", keystore]);
  assert.match(early.out, /Kayıt: 0 tamamlanmış oturum/);
  w.clock.ms += 3600e3;
  const later = await run(w, ["status", "--keystore", keystore]);
  assert.match(later.out, /Önceki bir oturumun ödemesi FLOPScan'de göründü ✓ \(kanal 0x[0-9a-f]{8}…, miner'a 0\.0425 FLOP\); tamam sayıldı\./);
  assert.match(later.out, /Kayıt: 1 tamamlanmış oturum/);
  const entry = journalOf().channels[0];
  assert.equal(entry.status, "settled");
  assert.equal(entry.outcomeUnknown, undefined);
  const again = await run(w, ["status", "--keystore", keystore]);
  assert.doesNotMatch(again.out, /Önceki bir oturumun ödemesi/, "counted once");
});

test("spend: a long reply limit gets a note about the SDK's 60 s wait", async () => {
  const w = world();
  const long = await run(w, ["spend", "--keystore", keystore, "--yes", "--no-github", "--sessions", "1", "--max-tokens", "4096"]);
  assert.match(long.out, /Not: --max-tokens 4096 uzun bir yanıt ister\. SDK miner'ın yanıtını en fazla 60 sn bekler/);
  const short = await run(w, ["spend", "--keystore", keystore, "--yes", "--no-github", "--sessions", "1", "--max-tokens", "1024"]);
  assert.doesNotMatch(short.out, /uzun bir yanıt/);
});

test("spend: a payment that never lands is refunded at the deadline", async () => {
  const w = world({ sessions: ["reconNever"] });
  const { out } = await run(w, ["spend", "--keystore", keystore, "--yes", "--no-github", "--sessions", "1"]);
  assert.match(out, /Miner yanıt verdi ama ödemeyi zincire yazdığı doğrulanamadı/);
  assert.match(out, /İade edildi: 0\.0500 FLOP \(işlem 0xrefund\)/);
  assert.match(out, /Özet: 0 oturum tamam, 1 olmadı\./);
  assert.deepEqual(journalOf().channels.map((c) => c.status), ["refunded"]);
});

test("claim: a busy faucet is tried again with a higher nonce each time", async () => {
  const busy = { success: false, outcome: "refused", status: 503, reason: "faucet_busy", error: "Faucet request failed: HTTP 503 - Faucet busy; retry with the same nonce", retryAfterSeconds: 1 };
  const w = world({ faucet: [busy, busy, { success: true, outcome: "accepted", amount: 10, txHash: "0xok" }] });
  const { out } = await run(w, ["claim", "--keystore", keystore]);
  assert.equal((out.match(/Faucet meşgul \(hiçbir şey ödenmedi\); 60 sn sonra yeni bir talep numarasıyla tekrar deneniyor \(\d\/4\)/g) ?? []).length, 2);
  assert.match(out, /Faucet kabul etti: 10 FLOP \(işlem 0xok\)/);
  const nonces = w.calls.filter((c) => c[0] === "claim").map((c) => BigInt(c[1]));
  assert.equal(nonces.length, 3);
  assert.ok(nonces[0] < nonces[1] && nonces[1] < nonces[2], "each try signs a higher nonce");
  assert.equal(String(nonces[0]).length, 19, "nanosecond nonce, like DID Studio");
  assert.equal(journalOf().faucet, null);
});

const CAPACITY_FULL = { success: false, outcome: "refused", status: 503, reason: "faucet_busy", queue: "busy", error: "Faucet request failed: HTTP 503 - Claim capacity full. This attempt was not forwarded.", retryAfterSeconds: 20 };
const STILL_PENDING = { success: false, outcome: "unknown", status: 202, retryAfterSeconds: 3, error: "Faucet request outcome unknown: Error: Grant still pending" };
const claimsOf = (w) => w.calls.filter((c) => c[0] === "claim");

test("claim: a full faucet gets the same signed request again, and a queued claim is followed to its grant", async () => {
  const w = world({ faucet: [CAPACITY_FULL, STILL_PENDING, { success: true, outcome: "accepted", amount: 10, txHash: "0xok", transferStatus: "included" }] });
  const { out } = await run(w, ["claim", "--keystore", keystore]);
  assert.match(out, /Faucet'in kapasitesi dolu, talep içeri girmedi \(hiçbir şey ödenmedi\); 20 sn sonra aynı talep yeniden gönderiliyor \(1\/4\)/, "the faucet's Retry-After, not a full minute");
  assert.match(out, /Talep faucet'in sırasında, hibe henüz gönderilmedi; 60 sn sonra aynı talep yeniden soruluyor \(2\/4; iki kez ödenmez\)/);
  assert.match(out, /Faucet kabul etti: 10 FLOP \(işlem 0xok\)/);
  const claims = claimsOf(w);
  assert.equal(claims.length, 3);
  assert.equal(new Set(claims.map((c) => c[1])).size, 1, "one nonce");
  assert.equal(new Set(claims.map((c) => c[2])).size, 1, "one signature: the same signed request");
  assert.equal(journalOf().faucet, null);
});

test("claim: a claim still queued keeps its nonce and signature; the next claim shows the grant", async () => {
  const pending = { success: false, outcome: "unknown", reason: "grant_pending", status: 503, retryAfterSeconds: 5, error: "Claim status unavailable. Reconcile the original nonce." };
  const w = world({ faucet: [STILL_PENDING, pending, STILL_PENDING, STILL_PENDING, { success: true, outcome: "accepted", amount: 10, txHash: "0xlater" }] });
  const first = await run(w, ["claim", "--keystore", keystore]);
  assert.match(first.out, /Talep faucet'in sırasında; hibe sırası gelince bu cüzdana gönderilir\. Birkaç dakika sonra claim'i yeniden çalıştır/);
  assert.doesNotMatch(first.out, /Faucet vermedi|meşgul/);
  const kept = journalOf().faucet;
  assert.equal(kept.nonce, claimsOf(w)[0][1]);
  assert.match(kept.signature, /^0x[0-9a-f]{128}$/);
  w.clock.ms += 10 * 60e3;
  const second = await run(w, ["claim", "--keystore", keystore]);
  assert.match(second.out, /Faucet kabul etti: 10 FLOP \(işlem 0xlater\)/);
  const claims = claimsOf(w);
  assert.equal(claims.length, 5);
  assert.equal(new Set(claims.map((c) => `${c[1]} ${c[2]}`)).size, 1, "the same nonce and signature every time");
  assert.equal(journalOf().faucet, null);
});

test("claim: a receipt outranks its status read; a failed transfer is final and signs a higher nonce", async () => {
  const blockedRead = { success: false, outcome: "unknown", reason: "grant_pending", status: 403, error: "Claim status unavailable. Reconcile the original nonce." };
  const failed = { success: false, outcome: "refused", status: 502, reason: "transfer_failed", error: "Faucet request failed: HTTP 502 - transfer failed" };
  const w = world({ faucet: [blockedRead, failed, { success: true, outcome: "accepted", amount: 10, txHash: "0xok" }] });
  const { out } = await run(w, ["claim", "--keystore", keystore, "--lang", "en"]);
  assert.doesNotMatch(out, /Cloudflare/);
  assert.match(out, /The claim is in the faucet's queue and the grant is not sent yet; asking again with the same request in 60 s \(1\/4; it is never paid twice\)/);
  assert.match(out, /The faucet could not send the grant \(nothing was paid\); trying again with a new claim number in 60 s \(2\/4\)/);
  assert.match(out, /Faucet accepted: 10 FLOP \(tx 0xok\)/);
  const claims = claimsOf(w).map((c) => [BigInt(c[1]), c[2]]);
  assert.equal(claims[0][0], claims[1][0], "the queued claim is asked again as it is");
  assert.ok(claims[2][0] > claims[1][0], "a higher nonce after the failed transfer");
  assert.notEqual(claims[2][1], claims[1][1]);
});

test("claim --retry-minutes asks a full faucet with the same request until it takes the claim", async () => {
  const w = world({ faucet: [CAPACITY_FULL, CAPACITY_FULL, CAPACITY_FULL, STILL_PENDING, { success: true, outcome: "accepted", amount: 10, txHash: "0xok" }] });
  const { out } = await run(w, ["claim", "--keystore", keystore, "--retry-minutes", "30"]);
  assert.match(out, /… 1\. deneme: faucet meşgul \(kapasite dolu\); yaklaşık 30 dk daha denenecek/);
  assert.match(out, /… 4\. deneme: talep faucet'in sırasında, hibe henüz gönderilmedi; aynı talep yeniden sorulacak/);
  assert.match(out, /Faucet kabul etti: 10 FLOP/);
  const claims = claimsOf(w);
  assert.equal(claims.length, 5);
  assert.equal(new Set(claims.map((c) => `${c[1]} ${c[2]}`)).size, 1, "the same signed request throughout");
});

test("claim: a faucet busy to the end pays nothing and keeps no nonce", async () => {
  const busy = { success: false, outcome: "unknown", status: 503, error: "Faucet request failed: HTTP 503 - Faucet busy; retry with the same nonce", retryAfterSeconds: 1 };
  const w = world({ faucet: [busy, busy, busy, busy] });
  const { out } = await run(w, ["claim", "--keystore", keystore]);
  assert.match(out, /Faucet şu an meşgul \(Faucet busy; retry with the same nonce\); hiçbir şey ödenmedi\. Birkaç saat sonra claim'i yeniden çalıştır ya da daha uzun denemesi için komutun sonuna --retry-minutes 180 ekle/);
  const nonces = w.calls.filter((c) => c[0] === "claim").map((c) => c[1]);
  assert.equal(nonces.length, 4);
  assert.equal(new Set(nonces).size, 4);
  assert.equal(journalOf().faucet, null, "the next claim signs a new nonce");
});

test("claim --retry-minutes keeps asking a full queue with new nonces until a place opens", async () => {
  const full = { success: false, outcome: "refused", status: 503, reason: "faucet_busy", error: "Faucet request failed: HTTP 503 - The claim queue is full. This attempt did not reach the faucet.", retryAfterSeconds: 1 };
  const w = world({ faucet: [full, full, full, full, full, { success: true, outcome: "accepted", amount: 10, txHash: "0xok" }] });
  const start = w.clock.ms;
  const { out } = await run(w, ["claim", "--keystore", keystore, "--retry-minutes", "6"]);
  assert.match(out, /meşgulse 6 dakika boyunca tekrar denenecek/);
  assert.match(out, /… 1\. deneme: faucet meşgul \(kuyruk dolu\); yaklaşık 6 dk daha denenecek/);
  assert.match(out, /Faucet kabul etti: 10 FLOP \(işlem 0xok\)/);
  const nonces = w.calls.filter((c) => c[0] === "claim").map((c) => BigInt(c[1]));
  assert.equal(nonces.length, 6);
  assert.ok(nonces.every((n, i) => i === 0 || n > nonces[i - 1]), "a new, higher nonce each time");
  assert.equal(w.clock.ms - start, 5 * 60000, "60 s between tries");
  assert.equal(journalOf().faucet, null);
});

test("claim --retry-minutes stops at its deadline, and at once on a long 429", async () => {
  const full = { success: false, outcome: "refused", status: 503, reason: "faucet_busy", error: "Faucet request failed: HTTP 503 - The claim queue is full. This attempt did not reach the faucet.", retryAfterSeconds: 1 };
  const w = world({ faucet: Array(10).fill(full) });
  const { out } = await run(w, ["claim", "--keystore", keystore, "--retry-minutes", "2"]);
  assert.match(out, /3 denemede faucet'te yer açılmadı \(kuyruk dolu\); hiçbir şey ödenmedi/);
  assert.equal(w.calls.filter((c) => c[0] === "claim").length, 3);
  assert.equal(journalOf().faucet, null);
  const limited = { success: false, outcome: "refused", status: 429, error: "Faucet request failed: HTTP 429 - Too Many Requests", retryAfterSeconds: 1200 };
  const w2 = world({ faucet: [full, limited, full] });
  const second = await run(w2, ["claim", "--keystore", keystore, "--retry-minutes", "60"]);
  assert.match(second.out, /Faucet bu internet bağlantısını kısa süreliğine sınırladı \(HTTP 429, çok sık istek\)\. 20 dakika sonra claim'i bir kez çalıştır/);
  assert.equal(w2.calls.filter((c) => c[0] === "claim").length, 2, "no retry into a long rate limit");
  assert.notEqual(journalOf().faucet, null, "the nonce is kept");
  const bad = await run(w2, ["claim", "--keystore", keystore, "--retry-minutes", "0"]);
  assert.match(bad.out, /Hata: --retry-minutes için pozitif bir tam sayı yaz/);
});

test("claim: a nonce below the address's previous one is raised once and retried", async () => {
  const reused = { success: false, outcome: "refused", status: 409, reason: "nonce_reused", error: "Faucet request failed: HTTP 409 - Nonce already used; sign a nonce greater than 9795611691629000000" };
  const w = world({ faucet: [reused, { success: true, outcome: "accepted", amount: 10, txHash: "0xok" }] });
  const { out } = await run(w, ["claim", "--keystore", keystore]);
  assert.match(out, /Faucet daha büyük bir talep numarası istedi/);
  assert.match(out, /Faucet kabul etti: 10 FLOP/);
  const nonces = w.calls.filter((c) => c[0] === "claim").map((c) => c[1]);
  assert.deepEqual(nonces.slice(1), ["9795611691629000001"]);
});

test("an unreachable RPC gets a plain message", async () => {
  const w = world();
  w.deps.sdk = { ...w.deps.sdk, FlopClient: { createWithKeypair: async () => {
    throw new Error("RPC unreachable: could not connect to wss://testnet.flop.network: RPC unreachable: connection to wss://testnet.flop.network timed out after 60 seconds");
  } } };
  const { code, out } = await run(w, ["status", "--keystore", keystore]);
  assert.equal(code, 1);
  assert.match(out, /Hata: FLOP ağına bağlanılamadı \(wss:\/\/testnet\.flop\.network\): ağ şu an çok yavaş/);
  assert.equal(process.env.FLOP_RPC_TIMEOUT_MS, "60000");
});

test("claim: a rate-limited faucet (429 page) keeps the request for later and prints no HTML", async () => {
  const limited = { success: false, outcome: "refused", status: 429, error: "Faucet request failed: HTTP 429 - <!doctype html>\n<!--[if lt IE 7]> <html class=\"no-js ie6 oldie\" lang=\"en-US\"> <![endif]-->" };
  const w = world({ faucet: [limited] });
  const { out } = await run(w, ["claim", "--keystore", keystore]);
  assert.match(out, /Faucet bu internet bağlantısını kısa süreliğine sınırladı \(HTTP 429/);
  assert.doesNotMatch(out, /doctype|<html/i);
  assert.equal(w.calls.filter((c) => c[0] === "claim").length, 1, "no retry into a rate limit");
  assert.notEqual(journalOf().faucet, null, "the nonce is kept");
});

test("typos and stray words stop with a plain explanation; amounts accept a comma", async () => {
  const w = world();
  const typo = await run(w, ["spend", "--keystore", keystore, "--yes", "--budgte", "5"]);
  assert.equal(typo.code, 2);
  assert.match(typo.out, /Anlaşılmayan seçenek: --budgte\. Yazımı kontrol et/);
  const stray = await run(w, ["spend", "--keystore", keystore, "--yes", "--prompt", "merhaba", "dünya"]);
  assert.equal(stray.code, 2);
  assert.match(stray.out, /Komutta anlaşılmayan kelime var: dünya/);
  const bad = await run(w, ["miners", "--no-github", "--max-per-session", "3FLOP"]);
  assert.equal(bad.code, 1);
  assert.match(bad.out, /Hata: --max-per-session için bir FLOP tutarı yaz, ör\. 3 ya da 0\.9 \(yazılan: "3FLOP"\)/);
  const comma = await run(w, ["miners", "--no-github", "—max-per-session", "1,0"]);
  assert.equal(comma.code, 0, comma.out);
  assert.match(comma.out, /pc2-flop\.a8journey\.com +qwen\/qwen3-8b .* ödeme 0\.9000 FLOP/);
  assert.equal(w.calls.some((c) => c[0] === "session"), false);
});

test("a wrong wallet path or the identity backup stops with a plain explanation", async () => {
  const w = world();
  const dir = mkdtempSync(join(tmpdir(), "kfa-wallet-"));
  const missing = await run(w, ["status", "--keystore", join(dir, "flop-wallet-XXXX.json")]);
  assert.equal(missing.code, 1);
  assert.match(missing.out, /Hata: Cüzdan dosyası bulunamadı: .*flop-wallet-XXXX\.json\. Komuttaki/);
  const backup = join(dir, "technocore-identity-test.json");
  writeFileSync(backup, JSON.stringify({ v: 1, did: "did:key:z6MkTest", ciphertext: "00" }));
  const wrong = await run(w, ["status", "--keystore", backup]);
  assert.equal(wrong.code, 1);
  assert.match(wrong.out, /Hata: Bu dosya bir FLOP cüzdan dosyası değil: .*technocore-identity-test\.json/);
  const notes = join(dir, "notes.txt");
  writeFileSync(notes, "not json");
  const en = await run(w, ["status", "--keystore", notes, "--lang", "en"]);
  assert.equal(en.code, 1);
  assert.match(en.out, /error: This is not a FLOP wallet file: .*notes\.txt/);
  assert.equal(w.calls.length, 0, "nothing is contacted");
});

test("claim --retry-minutes waits out a short 429, a lost connection and an unclear answer", async () => {
  const full = { success: false, outcome: "refused", status: 503, reason: "faucet_busy", error: "Faucet request failed: HTTP 503 - The claim queue is full. This attempt did not reach the faucet.", retryAfterSeconds: 1 };
  const limited = { success: false, outcome: "refused", status: 429, error: "Faucet request failed: HTTP 429 - error code: 1015", retryAfterSeconds: 60 };
  const lost = { success: false, outcome: "refused", error: "TypeError: fetch failed" };
  const unclear = { success: false, outcome: "unknown", error: "Faucet request outcome unknown: TypeError: fetch failed" };
  const w = world({ faucet: [full, limited, lost, unclear, full, { success: true, outcome: "accepted", amount: 10, txHash: "0xok" }] });
  const start = w.clock.ms;
  const { out } = await run(w, ["claim", "--keystore", keystore, "--retry-minutes", "30"]);
  assert.match(out, /Faucet çok sık istek uyarısı verdi \(HTTP 429\); 5 dakika bekleyip aynı talebi yeniden göndereceğim/);
  assert.match(out, /Faucet'e ulaşılamadı \(TypeError: fetch failed\); 60 sn sonra yeniden denenecek/);
  assert.match(out, /Faucet'in cevabı belirsiz \(Faucet request outcome unknown: TypeError: fetch failed\); aynı talep 60 sn sonra yeniden gönderilecek/);
  assert.match(out, /Faucet kabul etti: 10 FLOP \(işlem 0xok\)/);
  assert.doesNotMatch(out, /Faucet vermedi/);
  const nonces = w.calls.filter((c) => c[0] === "claim").map((c) => BigInt(c[1]));
  assert.equal(nonces.length, 6);
  assert.ok(nonces[0] < nonces[1], "a new nonce after a busy answer");
  assert.ok(nonces[1] === nonces[2] && nonces[2] === nonces[3] && nonces[3] === nonces[4], "the same request after a 429, a lost connection and an unclear answer");
  assert.ok(nonces[4] < nonces[5], "a new nonce after the next busy answer");
  assert.equal(w.clock.ms - start, (60 + 300 + 60 + 60 + 60) * 1000);
  assert.equal(journalOf().faucet, null);
});

test("claim: a faucet that cannot be reached is named plainly, and nothing is kept", async () => {
  const lost = { success: false, outcome: "refused", error: "TypeError: fetch failed" };
  const w = world({ faucet: [lost] });
  const { out } = await run(w, ["claim", "--keystore", keystore]);
  assert.match(out, /Faucet'e ulaşılamadı \(TypeError: fetch failed\); talep gitmedi, hiçbir şey ödenmedi/);
  assert.doesNotMatch(out, /Faucet vermedi/);
  assert.equal(w.calls.filter((c) => c[0] === "claim").length, 1);
  assert.equal(journalOf().faucet, null);
});

test("claim --retry-minutes runs at most 720 minutes and keeps the Mac awake; a plain claim does not", async () => {
  const w = world();
  let awake = 0;
  w.deps.keepAwake = () => {
    awake++;
    return true;
  };
  const { out } = await run(w, ["claim", "--keystore", keystore, "--retry-minutes", "999"]);
  assert.match(out, /meşgulse 720 dakika boyunca tekrar denenecek/);
  assert.match(out, /Mac bu deneme bitene kadar uykuya geçmeyecek; kapağı kapatma/);
  assert.match(out, /Faucet kabul etti: 10 FLOP/);
  assert.equal(awake, 1);
  const plain = await run(w, ["claim", "--keystore", keystore]);
  assert.doesNotMatch(plain.out, /uykuya/);
  assert.equal(awake, 1, "a plain claim leaves sleep alone");
});

test("claim finalizes a settling payment first; status and claim name one still in its window", async () => {
  const w = world();
  const ready = u8aToHex(randomBytes(32));
  const later = u8aToHex(randomBytes(32));
  w.chain.channels.set(ready, { state: "Settling", openedAt: 460900n, maxDuration: 1035n, escrow: parseFlop("0.9"), challengeEnd: w.chain.block - 1n });
  w.chain.channels.set(later, { state: "Settling", openedAt: 460900n, maxDuration: 1035n, escrow: parseFlop("0.9"), challengeEnd: w.chain.block + 5000n });
  const entry = (id, channelId) => ({ id, channelId, miner: GOOD.address, endpoint: GOOD.endpoint, model: "qwen/qwen3-8b", escrow: "900000000000000000", status: "settling", createdAt: "2026-12-01T10:00:00.000Z" });
  writeFileSync(join(home, `journal-${agent.address}.json`), JSON.stringify({ version: 1, address: agent.address, faucet: null, channels: [entry("a", ready), entry("b", later)] }));
  const status = await run(w, ["status", "--keystore", keystore]);
  assert.match(status.out, /Kayıt: 0 tamamlanmış oturum/, "a settling payment is not counted as done");
  assert.match(status.out, /Dikkat: 2 oturumun ödemesi henüz kesinleşmedi/);
  const claim = await run(w, ["claim", "--keystore", keystore]);
  assert.match(claim.out, /Ödeme kesinleştirildi: miner'a/);
  assert.match(claim.out, /Dikkat: 1 oturumun ödemesi henüz kesinleşmedi/);
  assert.match(claim.out, /Faucet kabul etti: 10 FLOP/);
  assert.deepEqual(w.calls.filter((c) => c[0] === "finalize" || c[0] === "claim").map((c) => c[0]), ["finalize", "claim"], "finalized before the claim");
  assert.deepEqual(journalOf().channels.map((c) => c.status), ["settled", "settling"]);
});

test("claim: the faucet's own refusals stop at once and say why, even when they come as a 429", async () => {
  const at = "2026-12-02T09:30:00.000Z";
  const local = (iso, locale) => new Date(iso).toLocaleString(locale, { dateStyle: "short", timeStyle: "short" });
  const walletCap = { success: false, outcome: "refused", status: 429, reason: "agent_daily_cap", error: "Faucet request failed: HTTP 429 - This wallet already claimed in the last 24 hours", retryAfterSeconds: 43200, nextEligibleAt: at };
  const w = world({ faucet: [walletCap, walletCap] });
  const one = await run(w, ["claim", "--keystore", keystore, "--retry-minutes", "120"]);
  assert.ok(one.out.includes(`Bu cüzdan 24 saatlik sınırına ulaştı (24 saatte en çok 1000 FLOP). Bir sonraki talep: ${local(at, "tr-TR")}`), one.out);
  assert.doesNotMatch(one.out, /çok sık istek/);
  assert.equal(w.calls.filter((c) => c[0] === "claim").length, 1, "no retry into the wallet's own cap");
  assert.equal(journalOf().faucet, null);

  const shared = { success: false, outcome: "refused", status: 429, reason: "daily_cap", error: "Faucet request failed: HTTP 429 - Daily cap reached", retryAfterSeconds: 3600, nextFreeAt: at };
  const w2 = world({ faucet: [shared] });
  const two = await run(w2, ["claim", "--keystore", keystore]);
  assert.ok(two.out.includes(`Faucet'in herkes için ortak günlük sınırı doldu; hiçbir şey ödenmedi. ${local(at, "tr-TR")} sonrasında`), two.out);
  assert.notEqual(journalOf().faucet, null, "after the shared cap the same request goes again");

  const noSpend = { success: false, outcome: "refused", status: 403, reason: "agent_spend_missing", action: "fix_request", error: "Faucet request failed: HTTP 403 - The previous grant has no settled spend" };
  const w3 = world({ faucet: [noSpend] });
  const three = await run(w3, ["claim", "--keystore", keystore, "--lang", "en"]);
  assert.match(three.out, /No grant: the faucet sees less than 0\.425 FLOP of settled payments to independent miners since your last grant/);
  assert.doesNotMatch(three.out, /Cloudflare/);
  assert.equal(journalOf().faucet, null);
});

test("claim --retry-minutes stops at once when Cloudflare blocks the connection (403)", async () => {
  const blocked = { success: false, outcome: "refused", error: "Error: Faucet chain query failed: HTTP 403" };
  const w = world({ faucet: [blocked, blocked, blocked] });
  const { out } = await run(w, ["claim", "--keystore", keystore, "--retry-minutes", "120"]);
  assert.match(out, /Faucet'in önündeki Cloudflare bu bağlantıyı engelledi \(Error: Faucet chain query failed: HTTP 403\); talep faucet'e ulaşmadı/);
  assert.equal(w.calls.filter((c) => c[0] === "claim").length, 1, "no retry into a block");
  assert.doesNotMatch(out, /ulaşılamadı \(/);
});

const feeProbe = (fees) => ({ system: { remark: () => ({ paymentInfo: async () => ({ partialFee: fees.length > 1 ? fees.shift() : fees[0] }) }) } });

test("spend: shows the network fee; high fees stop an unattended run, --ignore-fees goes ahead, rising fees stop the next session", async () => {
  const high = world();
  high.api.tx = feeProbe([parseFlop("0.02")]);
  const a = await run(high, ["spend", "--keystore", keystore, "--yes", "--no-github", "--budget", "0.1", "--sessions", "2"]);
  assert.equal(a.code, 0, a.out);
  assert.match(a.out, /Ağ ücreti şu an: kanal açma ~0\.1000 FLOP \(her oturumda\), oturum olmazsa iade ~0\.1600 FLOP daha \(ödemeye ek\)/);
  assert.match(a.out, /Ağ ücretleri şu an çok yüksek/);
  assert.match(a.out, /--ignore-fees ekle/);
  assert.equal(high.calls.filter((c) => c[0] === "session").length, 0, "nothing is opened while fees are this high");

  const b = await run(high, ["spend", "--keystore", keystore, "--yes", "--no-github", "--budget", "0.1", "--sessions", "2", "--ignore-fees"]);
  assert.equal(b.code, 0, b.out);
  assert.doesNotMatch(b.out, /çok yüksek/);
  assert.equal(high.calls.filter((c) => c[0] === "session").length, 2, b.out);

  const rising = world();
  rising.api.tx = feeProbe([parseFlop("0.001"), parseFlop("0.4")]);
  const c = await run(rising, ["spend", "--keystore", keystore, "--yes", "--no-github", "--budget", "0.2", "--sessions", "3"]);
  assert.equal(c.code, 0, c.out);
  assert.match(c.out, /kanal açma ~0\.0050 FLOP/);
  assert.match(c.out, /Ağ ücretleri yükseldi \(oturum başına ~2\.0000 FLOP\); harcama durduruldu/);
  assert.equal(rising.calls.filter((x) => x[0] === "session").length, 1, c.out);

  const low = world();
  low.api.tx = feeProbe([parseFlop("0.001")]);
  const d = await run(low, ["spend", "--keystore", keystore, "--yes", "--no-github", "--budget", "0.1", "--sessions", "2", "--lang", "en"]);
  assert.match(d.out, /Network fees right now: ~0\.0050 FLOP to open a channel \(every session\), ~0\.0080 FLOP more for the refund if a session fails/);
  assert.match(d.out, /Network fees: ~0\.0168 FLOP\./, "two opens at the world's 0.0084 FLOP each");
  assert.doesNotMatch(d.out, /very high/);
  assert.equal(low.calls.filter((x) => x[0] === "session").length, 2, d.out);
});

test("spend: the SDK's fee ceiling stops the run at once; nothing is paid and no miner is blamed", async () => {
  const w = world({ sessions: ["feeCap", "success", "success"] });
  const { code, out } = await run(w, ["spend", "--keystore", keystore, "--yes", "--no-github", "--budget", "1", "--sessions", "3"]);
  assert.equal(code, 0, out);
  assert.match(out, /Ağ ücreti çarpanı şu an 62\.3x; FLOP'un SDK'sı 50x üstünde yeni oturum açmıyor\. Oturum açılmadı, para gitmedi\./);
  assert.equal(w.calls.filter((c) => c[0] === "session").length, 1, "no other miner is tried");
  assert.doesNotMatch(out, /Oturum olmadı|Üst üste/);
  assert.equal(existsJournal(), false, "nothing was submitted, nothing journaled");
  assert.match(out, /Yine de harcamak istersen komutun sonuna --max-fee-multiplier 100 ekle/);

  const raised = world({ sessions: ["feeCap"] });
  const r = await run(raised, ["spend", "--keystore", keystore, "--yes", "--no-github", "--budget", "1", "--max-fee-multiplier", "60"]);
  assert.match(r.out, /SDK'sı 50x üstünde yeni oturum açmıyor/);
  assert.doesNotMatch(r.out, /--max-fee-multiplier 100 ekle/, "no hint once the user set a ceiling");

  const en = world({ sessions: ["feeCap"] });
  const e = await run(en, ["spend", "--keystore", keystore, "--yes", "--no-github", "--budget", "1", "--lang", "en"]);
  assert.match(e.out, /The network fee multiplier is 62\.3x right now; FLOP's SDK opens no new session above 50x\./);
});

/** The chain's fee multiplier for the test world, one value per read (the last one stays). */
const multiplierProbe = (values) => ({ nextFeeMultiplier: async () => ({ toString: () => String(values.length > 1 ? values.shift() : values[0]) }) });
const X = (n) => BigInt(Math.round(n * 10)) * 10n ** 17n;

test("spend above 50x: an attended run warns with the fee and asks; yes lifts the ceiling to 100x, no stops", async () => {
  const w = world({ sessions: ["success"] });
  w.chain.balance = parseFlop("10");
  w.api.query.transactionPayment = multiplierProbe([X(96.5)]);
  const priced = (fee) => () => ({ paymentInfo: async () => ({ partialFee: parseFlop(fee) }) });
  w.api.tx = { computeChannel: { forceOpen: priced("0.73"), timeout: priced("1.35") }, system: { remark: priced("0.15") } };
  const asked = [];
  w.deps.confirm = async (question) => {
    asked.push(question);
    return true;
  };
  const yes = await run(w, ["spend", "--keystore", keystore, "--no-github", "--sessions", "1", "--per-session", "1", "--max-per-session", "1.1", "--budget", "1"]);
  assert.equal(yes.code, 0, yes.out);
  assert.match(yes.out, /Ağ ücreti şu an: kanal açma ~0\.7300 FLOP \(her oturumda\), oturum olmazsa iade ~1\.3500 FLOP daha/, "priced on the real calls, not the remark");
  assert.match(yes.out, /Ağ ücreti çarpanı şu an 96\.5x\. 50 katın üstünde harcamayı tavsiye etmiyoruz: şu an her oturumda kanal açma ~0\.7300 FLOP, oturum olmazsa iade ~1\.3500 FLOP daha ücret ödenir/);
  assert.match(yes.out, /Özet: 1 oturum tamam, 0 olmadı\. Harcanan: \d+\.\d+ FLOP\. Ağ ücretleri: ~0\.0084 FLOP\./);
  assert.deepEqual(asked.map((q) => q.split(" (")[0].slice(0, 30)), ["Yine de devam edilsin mi?", "Plan: miner'lara en çok 1.0000"]);
  assert.doesNotMatch(yes.out, /Ağ ücretleri şu an çok yüksek/, "one warning, not two");
  assert.deepEqual(w.calls.filter((c) => c[0] === "session").map((c) => c[4]), [100n * 10n ** 18n]);

  const n = world({ sessions: ["success"] });
  n.api.query.transactionPayment = multiplierProbe([X(96.5)]);
  n.api.tx = feeProbe([parseFlop("0.22")]);
  n.deps.confirm = async () => false;
  const no = await run(n, ["spend", "--keystore", keystore, "--no-github", "--sessions", "1"]);
  assert.match(no.out, /Yine de devam edilsin mi|İptal edildi\./);
  assert.match(no.out, /İptal edildi\./);
  assert.equal(n.calls.some((c) => c[0] === "session"), false, "nothing is paid");
});

test("spend above 50x: an unattended run does not go on unless the user set the ceiling; a rise during a run stops it", async () => {
  const w = world({ sessions: ["success", "success"] });
  w.chain.balance = parseFlop("10");
  w.api.query.transactionPayment = multiplierProbe([X(72)]);
  w.api.tx = feeProbe([parseFlop("0.17")]);
  const stopped = await run(w, ["spend", "--keystore", keystore, "--yes", "--no-github", "--sessions", "1"]);
  assert.equal(stopped.code, 0, stopped.out);
  assert.match(stopped.out, /Ağ ücreti çarpanı şu an 72x\. 50 katın üstünde harcamayı tavsiye etmiyoruz/);
  assert.match(stopped.out, /--yes ile çalışırken araç 50 katın üstünde harcamaz\. Yine de harcamak için komutun sonuna --max-fee-multiplier 100 ekle\./);
  assert.equal(w.calls.some((c) => c[0] === "session"), false);

  const set = await run(w, ["spend", "--keystore", keystore, "--yes", "--no-github", "--sessions", "1", "--per-session", "0.5", "--budget", "1", "--max-fee-multiplier", "100"]);
  assert.equal(set.code, 0, set.out);
  assert.doesNotMatch(set.out, /tavsiye etmiyoruz|Ağ ücretleri şu an çok yüksek/, "a ceiling the user set accepts the fees under it");
  assert.deepEqual(w.calls.filter((c) => c[0] === "session").map((c) => c[4]), [100n * 10n ** 18n]);

  const rise = world({ sessions: ["success", "success"] });
  rise.api.query.transactionPayment = multiplierProbe([X(30), X(64)]); // at the start, then before the second session
  rise.api.tx = feeProbe([parseFlop("0.07")]);
  const r = await run(rise, ["spend", "--keystore", keystore, "--yes", "--no-github", "--sessions", "2", "--per-session", "0.5", "--budget", "1", "--ignore-fees"]);
  assert.equal(rise.calls.filter((c) => c[0] === "session").length, 1, r.out);
  assert.match(r.out, /Ağ ücreti çarpanı şu an 64x\. 50 katın üstünde harcamayı tavsiye etmiyoruz/);
  assert.match(r.out, /Özet: 1 oturum tamam/);
});

test("spend --max-fee-multiplier hands the ceiling to the SDK; a bad value stops with a plain message", async () => {
  const w = world({ sessions: ["success", "success", "success"] });
  const plain = await run(w, ["spend", "--keystore", keystore, "--yes", "--no-github", "--sessions", "1"]);
  assert.equal(plain.code, 0, plain.out);
  const hundred = await run(w, ["spend", "--keystore", keystore, "--yes", "--no-github", "--sessions", "1", "--max-fee-multiplier", "100"]);
  assert.equal(hundred.code, 0, hundred.out);
  const comma = await run(w, ["spend", "--keystore", keystore, "--yes", "--no-github", "--sessions", "1", "--max-fee-multiplier", "96,5"]);
  assert.equal(comma.code, 0, comma.out);
  assert.deepEqual(w.calls.filter((c) => c[0] === "session").map((c) => c[4]), [undefined, 100n * 10n ** 18n, 9650n * 10n ** 16n]);
  for (const bad of ["150", "0.5", "çok"]) {
    const b = await run(w, ["spend", "--keystore", keystore, "--yes", "--no-github", "--max-fee-multiplier", bad]);
    assert.equal(b.code, 1);
    assert.match(b.out, /Hata: --max-fee-multiplier için 1 ile 100 arasında bir sayı yaz, ör\. 100/);
  }
  assert.equal(w.calls.filter((c) => c[0] === "session").length, 3, "a bad value pays nothing");
});

test("a dropped connection is waited out; a long outage is named plainly", async () => {
  const w = world();
  const account = w.api.query.system.account;
  let drops = 2;
  w.api.query.system.account = async (...a) => {
    if (drops > 0) {
      drops--;
      throw new Error("WebSocket is not connected");
    }
    return account(...a);
  };
  const short = await run(w, ["status", "--keystore", keystore]);
  assert.equal(short.code, 0, short.out);
  assert.equal((short.out.match(/FLOP ağıyla bağlantı koptu; yeniden bağlanması bekleniyor \(en çok 15 dk\)/g) ?? []).length, 1);
  assert.match(short.out, /Bakiye: 2(\.0+)? FLOP/);

  w.api.query.system.account = async () => {
    throw new Error("No response received from RPC endpoint in 60s");
  };
  const start = w.clock.ms;
  const long = await run(w, ["status", "--keystore", keystore]);
  assert.equal(long.code, 1);
  assert.match(long.out, /Hata: FLOP ağıyla bağlantı uzun süredir yok \(wss:\/\/testnet\.flop\.network\)\. Ağ düzelince komutu yeniden çalıştır/);
  assert.ok(w.clock.ms - start >= 15 * 60e3, "it waited about 15 minutes first");
});

test("claim: a full faucet is asked again no sooner than its 10 s per-IP cooldown", async () => {
  const quick = { ...CAPACITY_FULL, retryAfterSeconds: 3 };
  const w = world({ faucet: [quick, { success: true, outcome: "accepted", amount: 10, txHash: "0xok" }] });
  const { out } = await run(w, ["claim", "--keystore", keystore]);
  assert.match(out, /10 sn sonra aynı talep yeniden gönderiliyor \(1\/4\)/);
  assert.match(out, /Faucet kabul etti: 10 FLOP/);
});

test("a newer version on GitHub is announced after the command, checked at most every 6 hours, and can be turned off", async () => {
  const w = world();
  let asked = 0;
  const base = w.deps.fetch;
  w.deps.fetch = async (url, init) => {
    if (String(url) === "https://api.github.com/repos/kriptolia/flop-agent/contents/package.json?ref=main") {
      asked++;
      assert.equal(init.headers.accept, "application/vnd.github.raw+json");
      return new Response(JSON.stringify({ name: "kriptolia-flop-agent", version: "0.2.0" }), { status: 200 });
    }
    return base(url, init);
  };
  const one = await run(w, ["status", "--keystore", keystore]);
  assert.equal(one.code, 0, one.out);
  assert.ok(one.out.includes(`Yeni sürüm var: 0.2.0 (sende ${VERSION}). Güncellemek için rehberde 9. adım`), one.out);
  const two = await run(w, ["status", "--keystore", keystore, "--lang", "en"]);
  assert.ok(two.out.includes(`A new version is out: 0.2.0 (you have ${VERSION})`), two.out);
  assert.equal(asked, 1, "cached for 6 hours");
  w.clock.ms += 7 * 3600e3;
  await run(w, ["status", "--keystore", keystore]);
  assert.equal(asked, 2, "asked again after 6 hours");
  process.env.KFA_NO_UPDATE_CHECK = "1";
  try {
    w.clock.ms += 7 * 3600e3;
    const off = await run(w, ["status", "--keystore", keystore]);
    assert.doesNotMatch(off.out, /Yeni sürüm/);
    assert.equal(asked, 2);
  } finally {
    delete process.env.KFA_NO_UPDATE_CHECK;
  }
  const quiet = await run(world(), ["status", "--keystore", keystore, "--no-github"]);
  assert.doesNotMatch(quiet.out, /Yeni sürüm/);
});

test("a network runtime this SDK does not know is explained: update the tool", async () => {
  const w = world();
  w.deps.sdk = { ...w.deps.sdk, FlopClient: { createWithKeypair: async () => {
    throw Object.assign(new Error("Unsupported runtime spec version 1014099; qualified spec versions are 1014042, 1014047. Upgrade @flop-labs/sdk to a release supporting this runtime."), { code: "RUNTIME_INCOMPATIBLE" });
  } } };
  const { code, out } = await run(w, ["spend", "--keystore", keystore, "--yes", "--no-github"]);
  assert.equal(code, 1);
  assert.ok(out.includes(`Hata: FLOP ağı güncellendi ve aracın bu sürümü (${VERSION}) yeni ağla çalışamıyor. Aracı güncelle (rehberde 9. adım)`), out);
  assert.match(out, /REHBER\.md#9-güncelleme/);
  assert.equal(w.calls.length, 0);
});


// ---------- bản Việt hóa: tiếng Việt, hồ sơ miner, 2 ví, chạy tự động ----------

const viArgs = (extra) => [...extra, "--lang", "vi", "--no-github"];

test("vi: spend in tiếng Việt, hỏi bằng câu tiếng Việt, ghi hồ sơ miner", async () => {
  const w = world();
  const { code, out } = await run(w, ["spend", "--keystore", keystore, "--yes", "--budget", "0.1", "--sessions", "5", "--lang", "vi", "--no-github"]);
  assert.equal(code, 0, out);
  const sessions = w.calls.filter((c) => c[0] === "session");
  assert.equal(sessions.length, 2, out);
  const { PROMPTS } = await import("../lib.mjs");
  for (const s of sessions) assert.ok(PROMPTS.vi.some((p) => s[3] === `${p} /no_think`), `câu hỏi không phải tiếng Việt: ${s[3]}`);
  assert.notEqual(sessions[0][3], sessions[1][3], "hai phiên liền nhau không lặp câu hỏi");
  assert.match(out, /Số dư: 2\.000000 FLOP \(khả dụng\)/);
  assert.match(out, /\[1\] Xong ✓ thanh toán đã kết toán \(miner nhận 0\.0425 FLOP\)/);
  assert.match(out, /Trả lời: Blokzincir/);
  assert.match(out, /Đã hết ngân sách: 0\.1000 \/ 0\.1000 FLOP\./);
  assert.match(out, /Tổng kết: 2 phiên xong, 0 phiên không thành\. Đã chi: 0\.1000 FLOP\./);
  const stats = JSON.parse(readFileSync(join(home, "miner-stats.json"), "utf8"));
  assert.equal(stats[GOOD.address].results.length, 2);
  assert.ok(stats[GOOD.address].results.every((r) => r.ok === true));
});

test("vi: mặc định là tiếng Việt khi không có --lang, KFA_LANG hay lỗi chính tả", async () => {
  const w = world();
  delete process.env.KFA_LANG;
  const none = await run(w, ["miners", "--no-github"]);
  assert.match(none.out, /Miner dùng được \(tốt nhất trước\):/);
  assert.match(none.out, /PAID\(2g\) 3 +hoàn 0/);
  const odd = await run(w, ["miners", "--no-github", "--lang", "klingon"]);
  assert.match(odd.out, /Miner dùng được/);
  const bad = await run(w, ["spend", "--keystore", keystore, "--budjet", "1"]);
  assert.match(bad.out, /Tùy chọn không hiểu: --budjet/);
  const help = await run(w, ["--help"]);
  assert.match(help.out, /FLOP Agent VN 0\.1\.18-vn\.1/);
  assert.match(help.out, /auto {5}Chạy tự động theo chu kỳ 24 giờ cho 1 hoặc 2 ví/);
  assert.match(help.out, /web {6}Mở giao diện web kiểu terminal/);
});

test("vi: miner lỗi hai lần liên tiếp bị nghỉ 30 phút, lần chạy sau chọn miner khác", async () => {
  const w = world({ sessions: ["refundedBySdk", "refundedBySdk"] });
  const args = viArgs(["spend", "--keystore", keystore, "--yes", "--budget", "0.1", "--sessions", "1"]);
  const first = await run(w, args);
  assert.match(first.out, /Phiên không thành/);
  const second = await run(w, args);
  assert.match(second.out, /Phiên không thành/);
  const stats = JSON.parse(readFileSync(join(home, "miner-stats.json"), "utf8"));
  assert.deepEqual(stats[GOOD.address].results.map((r) => r.ok), [false, false]);
  const third = await run(w, args);
  assert.match(third.out, /Tạm nghỉ 1 miner vừa lỗi liên tiếp \(30 phút\)\./);
  const used = w.calls.filter((c) => c[0] === "session").map((c) => c[1]);
  assert.equal(used[0], GOOD.address);
  assert.equal(used[1], GOOD.address);
  assert.notEqual(used[2], GOOD.address, "miner đang nghỉ không được chọn");
});

test("auto: một ví chạy một chu kỳ (claim, chi tiêu), ghi nhớ lượt claim kế tiếp", async () => {
  const w = world();
  const { code, out } = await run(w, viArgs(["auto", "--keystore", keystore, "--cycles", "1", "--budget", "0.1", "--sessions", "3"]));
  assert.equal(code, 0, out);
  assert.match(out, /Testnet còn khoảng \d+ ngày \(dự kiến kết thúc 2027-02-28/);
  assert.match(out, /Chế độ tự động cho 1 ví\./);
  assert.match(out, /Faucet đã chấp nhận: 10 FLOP/);
  assert.match(out, /Chu kỳ 1 bắt đầu\./);
  assert.match(out, /Chu kỳ 1 xong: 2 phiên, đã chi 0\.1000 FLOP\./);
  assert.doesNotMatch(out, /\[ví 1\]/, "một ví thì không có tiền tố");
  assert.deepEqual(w.calls.filter((c) => c[0] === "claim").length, 1);
  const j = journalOf();
  assert.ok(j.nextClaimTryAt > w.clock.ms, "đã hẹn lượt claim kế tiếp");
  assert.ok(j.lastClaimAt > 0);
});

test("auto: hai ví chạy song song, nhãn [ví n], ví 2 lệch giờ, có cảnh báo cùng một người", async () => {
  const w = world();
  const { code, out } = await run(w, viArgs(["auto", "--keystore", `${keystore},${keystore2}`, "--cycles", "1", "--budget", "0.1", "--sessions", "2"]));
  assert.equal(code, 0, out);
  assert.match(out, /Lưu ý: nhiều ví do cùng một người điều khiển được tính là một người tham gia/);
  assert.match(out, /Chế độ tự động cho 2 ví\./);
  assert.match(out, /\[ví 1\] Ví: /);
  assert.match(out, /\[ví 2\] Ví: /);
  const bySigner = (addr) => w.calls.filter((c) => c[0] === "session" && c[5] === addr).length;
  assert.equal(bySigner(agent.address), 2, out);
  assert.equal(bySigner(agent2.address), 2, out);
  assert.equal(w.calls.filter((c) => c[0] === "claim").length, 2);
  assert.equal(w.concurrency.max, 1, "hai ví không bao giờ dùng cùng một miner cùng lúc");
  assert.match(out, /\[ví 1\] \[1\] Xong ✓/);
  assert.match(out, /\[ví 2\] \[1\] Xong ✓/);
  assert.ok(JSON.parse(readFileSync(join(home, `journal-${agent2.address}.json`), "utf8")).lastClaimAt > 0);
});

test("nhiều ví: dùng được KFA_KEYSTORES và tệp .env, mật khẩu riêng từng ví, từ chối ví trùng hoặc quá 2 ví", async () => {
  const w = world();
  process.env.KFA_KEYSTORES = `${keystore},${keystore2}`;
  const status = await run(w, viArgs(["status"]));
  assert.equal(status.code, 0, status.out);
  assert.match(status.out, /\[ví 1\] Ví: /);
  assert.match(status.out, /\[ví 2\] Ví: /);
  assert.equal((status.out.match(/Số dư: /g) ?? []).length, 2);
  delete process.env.KFA_KEYSTORES;

  const dup = await run(w, viArgs(["auto", "--keystore", `${keystore},${keystore}`, "--cycles", "1"]));
  assert.equal(dup.code, 1);
  assert.match(dup.out, /Hai tệp ví trùng một địa chỉ/);
  const three = await run(w, viArgs(["status", "--keystore", `${keystore},${keystore2},${keystore}`]));
  assert.equal(three.code, 1);
  assert.match(three.out, /Tối đa 2 ví cho mỗi lần chạy; đã đưa 3\./);

  process.env.FLOP_KEY_PASSWORD_2 = "sai-mat-khau";
  const wrong = await run(w, viArgs(["status", "--keystore", `${keystore},${keystore2}`]));
  assert.match(wrong.out, /Không mở được ví: sai mật khẩu hoặc tệp bị hỏng\./);
  delete process.env.FLOP_KEY_PASSWORD_2;

  const envFile = join(home, "dotenv-test");
  writeFileSync(envFile, `# ghi chú\nKFA_TEST_FROM_DOTENV="xin chào"\nexport KFA_TEST_PLAIN=abc\nKFA_NO_DOTENV=ignored\n`);
  const { loadDotEnv } = await import("../kfa.mjs");
  process.env.KFA_TEST_PLAIN = "đã có sẵn";
  assert.equal(loadDotEnv(envFile), 1, "KFA_NO_DOTENV đã có sẵn nên không bị ghi đè");
  assert.equal(process.env.KFA_TEST_FROM_DOTENV, "xin chào");
  assert.equal(process.env.KFA_TEST_PLAIN, "đã có sẵn", "không ghi đè biến môi trường có sẵn");
  assert.equal(loadDotEnv(join(home, "khong-co-tep")), 0);
  delete process.env.KFA_TEST_FROM_DOTENV;
  delete process.env.KFA_TEST_PLAIN;
});

test("auto: phí mạng cao thì chờ phí hạ rồi mới chi tiêu, không bỏ cuộc", async () => {
  const w = world();
  w.chain.multiplier = 62n * 10n ** 18n;
  w.chain.multiplierDropAt = w.clock.ms + 5 * 60e3;
  const { code, out } = await run(w, viArgs(["auto", "--keystore", keystore, "--cycles", "1", "--budget", "0.1", "--sessions", "2"]));
  assert.equal(code, 0, out);
  assert.match(out, /Phí mạng đang cao \(hệ số 62x\); 60 giây nữa kiểm tra lại/);
  assert.match(out, /Chu kỳ 1 xong: 2 phiên/);
  assert.equal(w.calls.filter((c) => c[0] === "session").length, 2);
  assert.doesNotMatch(out, /Phí mạng vẫn cao sau/);
});

test("auto: phí không hạ trong thời gian chờ thì bỏ qua lượt này (không mất tiền)", async () => {
  const w = world();
  w.chain.multiplier = 62n * 10n ** 18n;
  const { code, out } = await run(w, viArgs(["auto", "--keystore", keystore, "--cycles", "1", "--budget", "0.1", "--fee-wait", "3"]));
  assert.equal(code, 0, out);
  assert.match(out, /Phí mạng vẫn cao sau 3 phút; bỏ qua lượt này\./);
  assert.equal(w.calls.filter((c) => c[0] === "session").length, 0);
});

test("auto: faucet từ chối thì hẹn lượt claim sau và vẫn chi tiêu số dư đang có", async () => {
  const w = world({ faucet: [{ success: false, outcome: "refused", status: 400, error: "faucet: no settled spend since the last grant", reason: "agent_spend_missing" }] });
  const { code, out } = await run(w, viArgs(["auto", "--keystore", keystore, "--cycles", "1", "--budget", "0.1", "--sessions", "2"]));
  assert.equal(code, 0, out);
  assert.match(out, /Faucet không cấp: kể từ lần cấp trước chưa thấy thanh toán đã chốt/);
  assert.match(out, /Chu kỳ 1 xong: 2 phiên/);
  const j = journalOf();
  assert.equal(j.lastClaimAt, undefined);
  assert.ok(j.nextClaimTryAt - w.clock.ms >= 3 * 60e3, "hẹn lần thử claim sau, không dồn dập");
});

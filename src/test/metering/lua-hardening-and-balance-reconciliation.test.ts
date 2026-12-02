import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { REDIS_KEYS } from "@/lib/metering/constants";
import {
  RESERVE_OR_EXTEND_LUA,
  SETTLE_OPERATION_LUA,
  executeReserveOrExtend,
  executeSettleOperation,
  type RedisEvalClient,
} from "@/lib/metering/lua-scripts";
import { withMeteredNodeGate } from "@/lib/metering/node-gate";
import { createInitialAgentGraphState } from "@/core/agent/state";
import type { AgentRuntimeContext } from "@/core/agent/engine/runner";
import type { IWorkspaceProvider } from "@/core/workspace/provider";
import {
  AllKeysExhaustedError,
  CircuitBreakerOpenError,
} from "@/lib/ai/key-rotation";

// ---------------------------------------------------------------------------
// Boundary Mocks: Postgres DB, Redis, Auth Session, Rate Limiter, Graph Stream
// ---------------------------------------------------------------------------

interface MockUser {
  id: string;
  creditBalanceMicro: bigint;
}

const {
  usersTable,
  mockDb,
  mockRedisState,
  mockRedis,
  mockGetUser,
  mockRequireAuthenticatedUser,
  mockGraphStream,
} = vi.hoisted(() => {
  const usersTable = new Map<string, MockUser>();

  const mockDb = {
    query: {
      users: {
        findFirst: vi.fn(async (params: { where?: unknown }) => {
          // Return seeded user-1 or lookup by single user in table
          const first = usersTable.values().next().value;
          void params;
          return first ?? null;
        }),
      },
      workspaces: {
        findFirst: vi.fn(async () => ({ id: "00000000-0000-0000-0000-000000000001" })),
      },
    },
    insert: vi.fn(() => ({
      values: vi.fn(() => ({
        onConflictDoNothing: vi.fn(() => ({
          returning: vi.fn(async () => []),
        })),
      })),
    })),
    update: vi.fn(() => ({
      set: vi.fn(() => ({
        where: vi.fn(() => ({
          returning: vi.fn(async () => []),
        })),
      })),
    })),
    transaction: vi.fn(async (cb: (tx: unknown) => Promise<unknown>) => cb(mockDb)),
  };

  const mockRedisState = {
    pendingSettlements: new Map<string, Map<string, string>>(),
    evalCalls: [] as Array<{ script: string; keys: string[]; args: (string | number)[] }>,
  };

  const mockRedis = {
    get: vi.fn(async () => null),
    hgetall: vi.fn(async (key: string) => {
      const map = mockRedisState.pendingSettlements.get(key);
      return map ? Object.fromEntries(map.entries()) : {};
    }),
    hdel: vi.fn(async () => 0),
    srem: vi.fn(async () => 0),
    eval: vi.fn(async (script: string, keys: string[], args: (string | number)[]) => {
      mockRedisState.evalCalls.push({ script, keys, args });
      return JSON.stringify({ status: "SUCCESS" });
    }),
  };

  const mockGetUser = vi.fn();
  const mockRequireAuthenticatedUser = vi.fn();
  const mockGraphStream = vi.fn();

  return {
    usersTable,
    mockDb,
    mockRedisState,
    mockRedis,
    mockGetUser,
    mockRequireAuthenticatedUser,
    mockGraphStream,
  };
});

vi.mock("@/lib/redis", () => ({
  isRedisConfigured: () => true,
  redis: mockRedis,
}));

vi.mock("@/server/db", async () => {
  const schema = await import("@/server/db/schema");
  return {
    db: mockDb,
    schema,
  };
});

vi.mock("@/server/db/transactional", () => ({
  txDb: mockDb,
}));

vi.mock("@/server/auth/session", () => ({
  getUser: mockGetUser,
  requireAuthenticatedUser: mockRequireAuthenticatedUser,
}));

vi.mock("@/lib/supabase/server", () => ({
  getUser: mockGetUser,
}));

vi.mock("@/lib/rate-limit", () => ({
  aiStreamRateLimiter: {
    limit: vi.fn(async () => ({
      success: true,
      remaining: 29,
      reset: Math.ceil(Date.now() / 1000) + 60,
      limit: 30,
    })),
  },
  addRateLimitHeaders: vi.fn(),
  rateLimitExceededResponse: vi.fn(),
}));

vi.mock("@/core/agent/graph", () => ({
  elixentAgentGraph: {
    stream: mockGraphStream,
  },
}));

import { rpcRoutes } from "@/server/routes/rpc.routes";
import { handleAgentStreamPost } from "@/server/routes/agent.routes";
import { setScheduleAfterResponseListener } from "@/server/context/request-context";
import { searchDiscoveryNode } from "@/core/agent/nodes/search-nodes";
import {
  assumptionExtractorNode,
  conflictAndWeightGateNode,
} from "@/core/agent/nodes/assumption-and-linker-nodes";
import { jevConformalScorerNode } from "@/core/agent/nodes/jev-scoring-nodes";
import { postSettlementViabilityGateNode } from "@/core/agent/nodes/resolution-and-ledger-nodes";
import { workspaceMutatorNode } from "@/core/agent/nodes/document-writer-node";
import { directResponseNode } from "@/core/agent/nodes/direct-response-node";

// ---------------------------------------------------------------------------
// Clean Boundary Stub for RedisEvalClient (no Lua math re-implementation)
// ---------------------------------------------------------------------------

interface RecordedEvalCall {
  script: string;
  keys: string[];
  args: (string | number)[];
}

class BoundaryLuaRedisStub implements RedisEvalClient {
  public wallets = new Map<string, number>();
  public stepDone = new Map<string, string>();
  public evalCalls: RecordedEvalCall[] = [];
  public nextReserveResponse: Record<string, unknown> = {
    status: "SUCCESS",
    reservedInputMicro: 100,
    reservedOutputMicro: 400,
    totalReservedMicro: 500,
    newBalanceMicro: 9_500_000,
  };
  public nextSettleResponse: Record<string, unknown> = {
    status: "SETTLED",
    refundMicro: 0,
    overrunDebitedMicro: 0,
    totalReservedMicro: 500,
    actualCostMicro: 500,
    newBalanceMicro: 9_500_000,
    walletWarm: true,
  };

  public async exists(key: string): Promise<number> {
    return this.wallets.has(key) ? 1 : 0;
  }

  public async get(key: string): Promise<string | number | null> {
    if (this.stepDone.has(key)) return this.stepDone.get(key)!;
    if (this.wallets.has(key)) return this.wallets.get(key)!;
    return null;
  }

  public async setnx(key: string, value: string | number): Promise<number> {
    if (this.wallets.has(key)) return 0;
    this.wallets.set(key, Number(value));
    return 1;
  }

  public async expire(): Promise<number> {
    return 1;
  }

  public async hgetall(): Promise<Record<string, string>> {
    return {};
  }

  public async hdel(): Promise<number> {
    return 0;
  }

  public async srem(): Promise<number> {
    return 0;
  }

  public async eval<T = unknown>(
    script: string,
    keys: string[],
    args: (string | number)[],
  ): Promise<T> {
    this.evalCalls.push({ script, keys, args });

    if (script === RESERVE_OR_EXTEND_LUA) {
      const [, , stepDoneKey] = keys;
      if (this.stepDone.has(stepDoneKey)) {
        return JSON.stringify({
          status: "ALREADY_DONE",
          receipt: this.stepDone.get(stepDoneKey),
        }) as unknown as T;
      }
      return JSON.stringify(this.nextReserveResponse) as unknown as T;
    }

    if (script === SETTLE_OPERATION_LUA) {
      const [, , , , stepDoneKey] = keys;
      const [, , payloadJson, , writeStepDoneStr] = args;
      if (writeStepDoneStr === "1") {
        this.stepDone.set(stepDoneKey, String(payloadJson));
      }
      return JSON.stringify(this.nextSettleResponse) as unknown as T;
    }

    throw new Error("Unsupported script in BoundaryLuaRedisStub");
  }
}

function makeUserRequest(prompt: string) {
  return {
    prompt,
    workspaceId: "ws-1",
    turnId: "turn-1",
    targetFileIds: ["file-1"],
    permissionMode: "safe" as const,
    selectedSystem2ModelId: "google/gemini-3.8-flash",
  };
}

function makeRuntimeCtx(overrides?: Partial<AgentRuntimeContext>): AgentRuntimeContext {
  return {
    userId: "user-1",
    workspaceId: "ws-1",
    threadId: "thread-1",
    turnId: "turn-1",
    permissionMode: "safe",
    selectedSystem2ModelId: "google/gemini-3.8-flash",
    workspaceProvider: {} as IWorkspaceProvider,
    ephemeralVaultPayloads: new Map(),
    liveDocumentSnapshots: new Map(),
    emitSseEvent: () => {},
    abortSignal: new AbortController().signal,
    ...overrides,
  };
}

describe("SRS-04 §5.2 Lua Hardening, Node Gate Accounting & Balance Reconciliation", () => {
  let luaStub: BoundaryLuaRedisStub;

  beforeEach(() => {
    vi.clearAllMocks();
    usersTable.clear();
    mockRedisState.pendingSettlements.clear();
    mockRedisState.evalCalls = [];
    luaStub = new BoundaryLuaRedisStub();
    luaStub.wallets.set(REDIS_KEYS.wallet("user-1"), 10_000_000);
    usersTable.set("user-1", { id: "user-1", creditBalanceMicro: BigInt(10_000_000) });
    setScheduleAfterResponseListener(null);
  });

  afterEach(() => {
    setScheduleAfterResponseListener(null);
  });

  describe("Single-Layer Node Metering Coverage (REQ-METER-01 .. 02)", () => {
    it.each([
      { name: "search_discovery_node", fn: searchDiscoveryNode },
      { name: "assumption_extractor_node", fn: assumptionExtractorNode },
      { name: "conflict_and_weight_gate_node", fn: conflictAndWeightGateNode },
      { name: "jev_conformal_scorer_node", fn: jevConformalScorerNode },
      { name: "workspace_mutator_node", fn: workspaceMutatorNode },
      { name: "direct_response_node", fn: directResponseNode },
      { name: "post_settlement_viability_gate_node", fn: postSettlementViabilityGateNode },
    ])("wraps $name with withMeteredNodeGate", async ({ name, fn }) => {
      await expect(
        fn(
          createInitialAgentGraphState({ user_request: makeUserRequest("check gate") }),
          makeRuntimeCtx({ userId: "" }),
        ),
      ).rejects.toThrow(`withMeteredNodeGate: userId could not be resolved from AgentRuntimeContext for node "${name}"`);
    });
  });

  describe("Lua Script Argument Marshaling & Payload Parsing (REQ-METER-06)", () => {
    it("marshals RESERVE_OR_EXTEND_LUA keys/args and parses SUCCESS vs INSUFFICIENT_CREDITS responses", async () => {
      luaStub.nextReserveResponse = {
        status: "SUCCESS",
        reservedInputMicro: 100,
        reservedOutputMicro: 400,
        totalReservedMicro: 500,
        newBalanceMicro: 0,
      };
      const ok = await executeReserveOrExtend(
        {
          userId: "user-lua",
          operationId: "op-1",
          stepKey: "step-1",
          requiredInputMicro: 100,
          desiredOutputMicro: 600,
          minAllowedOutputMicro: 200,
          isZeroDustAllowed: false,
        },
        luaStub,
      );
      expect(ok).toEqual({
        status: "SUCCESS",
        reservedInputMicro: 100,
        reservedOutputMicro: 400,
        totalReservedMicro: 500,
        newBalanceMicro: 0,
      });
      expect(luaStub.evalCalls[0]!.keys).toEqual([
        "credit:wallet:user-lua",
        "credit:lease:op-1",
        "credit:step_done:step-1",
      ]);
      expect(luaStub.evalCalls[0]!.args).toEqual([
        "100",
        "600",
        "200",
        "0",
        "120",
        "user-lua",
        "step-1",
      ]);

      luaStub.nextReserveResponse = {
        status: "INSUFFICIENT_CREDITS",
        available: 100,
        required: 300,
      };
      const rejected = await executeReserveOrExtend(
        {
          userId: "user-lua",
          operationId: "op-2",
          stepKey: "step-2",
          requiredInputMicro: 100,
          desiredOutputMicro: 600,
          minAllowedOutputMicro: 200,
          isZeroDustAllowed: true,
        },
        luaStub,
      );
      expect(rejected).toEqual({
        status: "INSUFFICIENT_CREDITS",
        available: 100,
        required: 300,
      });
      expect(luaStub.evalCalls[1]!.args[3]).toBe("1");
    });

    it("marshals SETTLE_OPERATION_LUA writeStepDone='0' and parses overrun + evicted cjson.null responses", async () => {
      // 1. writeStepDone: false -> ARGV[5] === "0" and step_done not written
      luaStub.nextSettleResponse = {
        status: "SETTLED",
        refundMicro: 300,
        overrunDebitedMicro: 0,
        totalReservedMicro: 300,
        actualCostMicro: 0,
        newBalanceMicro: 500,
        walletWarm: true,
      };
      const abortRes = await executeSettleOperation(
        {
          userId: "user-settle",
          operationId: "op-abort",
          stepKey: "step-abort",
          actualTotalCostMicro: 0,
          writeStepDone: false,
          settlementPayload: { status: "ABORTED" },
        },
        luaStub,
      );
      expect(abortRes.refundMicro).toBe(300);
      expect(luaStub.evalCalls[0]!.args[4]).toBe("0");
      expect(luaStub.stepDone.has(REDIS_KEYS.stepDone("step-abort"))).toBe(false);

      // 2. Evicted wallet: walletWarm: false and newBalanceMicro: null (cjson.null)
      luaStub.nextSettleResponse = {
        status: "SETTLED",
        refundMicro: 800,
        overrunDebitedMicro: 0,
        totalReservedMicro: 1000,
        actualCostMicro: 200,
        newBalanceMicro: null,
        walletWarm: false,
      };
      const evictedRes = await executeSettleOperation(
        {
          userId: "user-settle",
          operationId: "op-evicted",
          stepKey: "step-evicted",
          actualTotalCostMicro: 200,
          settlementPayload: { status: "SETTLED" },
        },
        luaStub,
      );
      expect(evictedRes).toMatchObject({
        refundMicro: 800,
        walletWarm: false,
        newBalanceMicro: null,
      });
      expect(luaStub.evalCalls[1]!.args[4]).toBe("1");

      // 3. Warm wallet overrun
      luaStub.nextSettleResponse = {
        status: "SETTLED",
        refundMicro: 0,
        overrunDebitedMicro: 150,
        totalReservedMicro: 300,
        actualCostMicro: 450,
        newBalanceMicro: 350,
        walletWarm: true,
      };
      const overrunRes = await executeSettleOperation(
        {
          userId: "user-settle",
          operationId: "op-over",
          stepKey: "step-over",
          actualTotalCostMicro: 450,
          settlementPayload: { status: "SETTLED" },
        },
        luaStub,
      );
      expect(overrunRes).toMatchObject({
        overrunDebitedMicro: 150,
        newBalanceMicro: 350,
        walletWarm: true,
      });
    });
  });

  describe("withMeteredNodeGate Exact Usage, Caching, Refunds & Loop Safety (REQ-METER-03 .. 04)", () => {
    const getSettlePayloads = () =>
      luaStub.evalCalls
        .filter((c) => c.script === SETTLE_OPERATION_LUA)
        .map((c) => ({
          actualCost: Number(c.args[1]),
          writeStepDone: c.args[4],
          payload: JSON.parse(String(c.args[2])) as Record<string, unknown>,
        }));

    it("bills executedModelId without double-billing reasoningTokens and records signed negative deltaMicro", async () => {
      const gate = withMeteredNodeGate(
        "direct_response_node",
        "google/gemini-3.8-flash",
        async () => ({
          status: "COMPLETED",
          stateDelta: {},
          usage: {
            inputTokens: 120,
            outputTokens: 45,
            reasoningTokens: 15,
            executedModelId: "google/gemini-3.1-pro",
          },
        }),
        { customRedis: luaStub },
      );

      await gate(createInitialAgentGraphState({ user_request: makeUserRequest("hi") }), makeRuntimeCtx());

      const settles = getSettlePayloads();
      expect(settles).toHaveLength(1);
      // 120 * 1.25 * 1000 + 45 * 5.0 * 1000 = 375,000
      expect(settles[0]!.actualCost).toBe(375_000);
      expect(settles[0]!.payload).toMatchObject({
        modelId: "google/gemini-3.1-pro",
        inputTokens: 120,
        outputTokens: 45,
        reasoningTokens: 15,
        deltaMicro: "-375000",
        status: "SETTLED",
      });
    });

    it("settles 0-token skipped executions at 0 micro-credits and bills null-cache models at input rate", async () => {
      const zeroGate = withMeteredNodeGate(
        "workspace_mutator_node",
        "google/gemini-3.8-flash",
        async () => ({
          status: "COMPLETED",
          stateDelta: {},
          usage: { inputTokens: 0, outputTokens: 0 },
        }),
        { customRedis: luaStub },
      );
      await zeroGate(
        createInitialAgentGraphState({ user_request: makeUserRequest("noop") }),
        makeRuntimeCtx({ currentStepIndex: 1 }),
      );

      const cacheNullGate = withMeteredNodeGate(
        "conflict_and_weight_gate_node",
        "google/gemini-decision-1",
        async () => ({
          status: "COMPLETED",
          stateDelta: {},
          usage: { inputTokens: 1000, cachedInputTokens: 600, outputTokens: 0 },
        }),
        { customRedis: luaStub },
      );
      await cacheNullGate(
        createInitialAgentGraphState({ user_request: makeUserRequest("triage") }),
        makeRuntimeCtx({ currentStepIndex: 2 }),
      );

      const cacheHitGate = withMeteredNodeGate(
        "search_discovery_node",
        "google/gemini-3.8-flash",
        async () => ({
          status: "COMPLETED",
          stateDelta: {},
          usage: { inputTokens: 1000, cachedInputTokens: 600, outputTokens: 0 },
        }),
        { customRedis: luaStub },
      );
      await cacheHitGate(
        createInitialAgentGraphState({ user_request: makeUserRequest("search") }),
        makeRuntimeCtx({ currentStepIndex: 3 }),
      );

      const settles = getSettlePayloads();
      expect(settles[0]!.actualCost).toBe(0);
      expect(settles[0]!.payload.inputTokens).toBe(0);
      expect(settles[1]!.actualCost).toBe(100_000);
      expect(settles[2]!.actualCost).toBe(82_500);
    });

    it("settles multi-model actualTotalCostMicro directly and refunds 100% with writeStepDone='0' on operational errors", async () => {
      const multiModelGate = withMeteredNodeGate(
        "post_settlement_viability_gate_node",
        "google/gemini-decision-1",
        async () => ({
          status: "COMPLETED",
          stateDelta: {},
          usage: { inputTokens: 500, outputTokens: 100 },
          actualTotalCostMicro: 98_765,
        }),
        { customRedis: luaStub },
      );
      await multiModelGate(
        createInitialAgentGraphState({ user_request: makeUserRequest("viability") }),
        makeRuntimeCtx({ currentStepIndex: 1 }),
      );
      expect(getSettlePayloads()[0]!.actualCost).toBe(98_765);

      const operationalErrors = [
        Object.assign(new Error("503 Unavailable"), { status: 503 }),
        Object.assign(new Error("429 Rate Limit"), { status: 429 }),
        new CircuitBreakerOpenError("google/gemini-3.8-flash"),
        new AllKeysExhaustedError(300),
        Object.assign(new Error("Aborted"), { name: "AbortError" }),
      ];

      for (let i = 0; i < operationalErrors.length; i++) {
        const err = operationalErrors[i]!;
        const failingGate = withMeteredNodeGate(
          "direct_response_node",
          "google/gemini-3.8-flash",
          async () => {
            throw err;
          },
          { customRedis: luaStub },
        );
        await expect(
          failingGate(
            createInitialAgentGraphState({ user_request: makeUserRequest("fail") }),
            makeRuntimeCtx({ currentStepIndex: 10 + i }),
          ),
        ).rejects.toThrow(err.message);

        const lastSettle = getSettlePayloads().at(-1)!;
        expect(lastSettle.actualCost).toBe(0);
        expect(lastSettle.writeStepDone).toBe("0");
        expect(lastSettle.payload.status).toBe("ABORTED");
      }
      expect(luaStub.stepDone.size).toBe(1);
    });

    it("isolates loop re-entries via ctx.currentStepIndex and increases reserved requiredInputMicro when search_report/master_ledger are populated", async () => {
      let executions = 0;
      const loopGate = withMeteredNodeGate(
        "search_discovery_node",
        "google/gemini-3.8-flash",
        async () => {
          executions++;
          return {
            status: "COMPLETED",
            stateDelta: {},
            usage: { inputTokens: 10, outputTokens: 10 },
          };
        },
        { customRedis: luaStub },
      );

      const baseState = createInitialAgentGraphState({ user_request: makeUserRequest("hello") });
      await loopGate(baseState, makeRuntimeCtx({ currentStepIndex: 1 }));
      await loopGate(baseState, makeRuntimeCtx({ currentStepIndex: 5 }));
      // Replaying currentStepIndex=1 hits credit:step_done idempotently without a 3rd settle call
      await loopGate(baseState, makeRuntimeCtx({ currentStepIndex: 1 }));

      expect(executions).toBe(3);
      expect(getSettlePayloads()).toHaveLength(2);

      const richState = createInitialAgentGraphState({
        user_request: makeUserRequest("hello"),
        search_report: {
          summary: "search summary",
          inspectedPaths: ["docs/arch.md", "docs/spec.md"],
          evidenceItems: [
            {
              fileId: "file-arch",
              headingSlug: "overview",
              breadcrumb: ["Architecture", "Overview"],
              textExcerpt: "A".repeat(800),
              evidenceKind: "section_body",
            },
          ],
        },
        master_ledger: {
          d1: {
            decisionId: "d1",
            title: "Use Redis Lua",
            rationale: "Atomic credit reservation",
            lifecycleStatus: "IN",
          },
        } as unknown as ReturnType<typeof createInitialAgentGraphState>["master_ledger"],
      });

      await loopGate(richState, makeRuntimeCtx({ currentStepIndex: 9 }));

      const reserveCalls = luaStub.evalCalls.filter((c) => c.script === RESERVE_OR_EXTEND_LUA);
      const baseRequiredInputMicro = Number(reserveCalls[0]!.args[0]);
      const richRequiredInputMicro = Number(reserveCalls.at(-1)!.args[0]);
      expect(richRequiredInputMicro).toBeGreaterThan(baseRequiredInputMicro);
    });
  });

  describe("Post-Stream Flush, Balance Reconciliation & Prefix Standardization (REQ-METER-07, REQ-REDIS-PREFIX-01)", () => {
    it("schedules flushPendingSettlementsToPostgres strictly after stream completion with zero outer StreamGovernor lease", async () => {
      mockRequireAuthenticatedUser.mockResolvedValue({ id: "user-1" });
      const scheduledTasks: Array<() => Promise<void> | void> = [];
      setScheduleAfterResponseListener((task) => {
        scheduledTasks.push(task);
      });

      let streamResolved = false;
      mockGraphStream.mockImplementation(async () => ({
        async *[Symbol.asyncIterator]() {
          expect(scheduledTasks).toHaveLength(0);
          yield {
            nodeId: "direct_response_node",
            stepIndex: 1,
            stateDelta: { messages: [{ role: "assistant", content: "Done" }] },
          };
          streamResolved = true;
        },
      }));

      const req = new Request("http://localhost/api/agent/stream", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          threadId: "thread-1",
          workspaceId: "00000000-0000-0000-0000-000000000001",
          prompt: "Explain metering",
          targetFileIds: ["file-1"],
        }),
      });

      const res = await handleAgentStreamPost(req);
      expect(res.status).toBe(200);
      expect(scheduledTasks).toHaveLength(0);

      const reader = res.body!.getReader();
      while (!(await reader.read()).done) {
        // drain SSE
      }
      expect(streamResolved).toBe(true);
      expect(scheduledTasks).toHaveLength(1);
      // Zero outer StreamGovernor lease reservations executed at route level
      expect(mockRedisState.evalCalls).toHaveLength(0);

      await res.body!.cancel().catch(() => {});
      expect(scheduledTasks).toHaveLength(1);
    });

    it("reconciles GET /billing/credit-balance with signed negative pending settlements and clamps at 0n", async () => {
      mockGetUser.mockResolvedValue({ id: "user-1" });
      usersTable.set("user-1", { id: "user-1", creditBalanceMicro: BigInt(5_000_000) });

      const pendingMap = new Map<string, string>();
      pendingMap.set("op-1", JSON.stringify({ deltaMicro: "-1250000" }));
      pendingMap.set("op-2", JSON.stringify({ actualTotalCostMicro: 250_000 }));
      mockRedisState.pendingSettlements.set(REDIS_KEYS.pendingSettlements("user-1"), pendingMap);

      const res1 = await rpcRoutes.request("/billing/credit-balance");
      expect(res1.status).toBe(200);
      expect(await res1.json()).toEqual({
        success: true,
        balanceMicro: "3500000",
      });

      pendingMap.set("op-3", JSON.stringify({ deltaMicro: "-9000000" }));
      const res2 = await rpcRoutes.request("/billing/credit-balance");
      expect(await res2.json()).toEqual({
        success: true,
        balanceMicro: "0",
      });
    });

    it("exposes brand-agnostic REDIS_KEYS for calibration drift and AI key cooldowns", () => {
      expect(REDIS_KEYS.calibrationDriftGlobal("google/gemini-decision-1")).toBe(
        "calibration:drift:global:google/gemini-decision-1",
      );
      expect(REDIS_KEYS.calibrationDriftUser("google/gemini-decision-1", "u1")).toBe(
        "calibration:drift:user:google/gemini-decision-1:u1",
      );
      expect(REDIS_KEYS.aiKeyCooldown("google/gemini-4-argon", 0)).toBe(
        "ai:key_cooldown:google/gemini-4-argon:0",
      );
      expect((REDIS_KEYS as Record<string, unknown>).calibrationWindow).toBeUndefined();
    });
  });
});

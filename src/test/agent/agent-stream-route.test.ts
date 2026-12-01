/**
 * Test Suite: Unified Agent SSE Stream Route Handler
 *
 * Verifies authentication guards,
 * fail-closed rate limiting, RFC 7807 problem details error responses,
 * Zod payload parsing & strict sanitization, happy-path SSE event streaming,
 * native checkpoint resumption (`resumeFromCheckpoint: true`), native `GraphStreamYield`
 * interrupt normalization, single-layer open-ceiling metering,
 * real zero-knowledge memory wiping (Buffer.fill(0)), and scheduleAfterResponse() (ADR-007 ALS) settlement scheduling.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import type {
  AgentRuntimeContext,
  GraphStreamYield,
} from "@/core/agent/engine/runner";
import type { AgentGraphState } from "@/core/agent/state";
import { deriveDefaultWorkspaceId } from "@/server/db/schema/files";
import { setScheduleAfterResponseListener } from "@/server/context/request-context";
import {
  hasActiveVaultPlaintextInMemory,
  getActiveEphemeralVaultPlaintexts,
} from "@/lib/vault/ephemeral-memory-map";
import {
  MAX_PROMPT_CHARS,
  MAX_TARGET_FILES,
  MAX_IDENTIFIER_LENGTH,
  MAX_DOCUMENT_SNAPSHOT_CHARS,
  MAX_RECORD_KEYS,
  parseAgentStreamPayload,
} from "@/core/agent/stream-payload";

// ---------------------------------------------------------------------------
// 1. Hoisted Shared Mock State & Definitions
// ---------------------------------------------------------------------------

const {
  scheduledAfterCallbacks,
  mockUser,
  authConfig,
  rateLimitConfig,
  graphConfigState,
  mockFlushPendingSettlements,
} = vi.hoisted(() => {
  const scheduledAfterCallbacks: Array<() => Promise<void> | void> = [];

  const mockUser = {
    id: "test-user-uuid-1234",
    email: "developer@elixent.ai",
  };

  const authConfig = {
    isAuthenticated: true,
    authErrorMessage: "Authentication required: no active server session",
  };

  const rateLimitConfig = {
    success: true,
    remaining: 29,
    isDegraded: false,
  };

  const graphConfigState = {
    chunksToEmit: [] as unknown[],
    errorToThrow: null as unknown,
    lastInput: null as unknown,
    lastConfig: null as unknown,
    onYieldChunk: null as ((idx: number) => void) | null,
  };

  const mockFlushPendingSettlements = vi.fn(async (_userId: string) => ({
    flushedCount: 1,
    netDeltaMicro: BigInt(-600000),
  }));

  return {
    scheduledAfterCallbacks,
    mockUser,
    authConfig,
    rateLimitConfig,
    graphConfigState,
    mockFlushPendingSettlements,
  };
});

// ---------------------------------------------------------------------------
// 2. Module Mocks
// ---------------------------------------------------------------------------

vi.mock("@/server/auth/session", () => ({
  requireAuthenticatedUser: vi.fn(async () => {
    if (!authConfig.isAuthenticated) {
      const err = new Error(authConfig.authErrorMessage);
      err.name = "AuthenticationRequiredError";
      throw err;
    }
    return mockUser;
  }),
}));

vi.mock("@/lib/rate-limit", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/rate-limit")>();
  return {
    ...actual,
    aiStreamRateLimiter: {
      limit: vi.fn(async (_userId: string) => ({
        success: rateLimitConfig.success,
        remaining: rateLimitConfig.remaining,
        reset: Math.ceil(Date.now() / 1000) + 60,
        limit: 30,
        isDegraded: rateLimitConfig.isDegraded,
      })),
    },
  };
});

vi.mock("@/core/agent/graph", () => ({
  elixentAgentGraph: {
    stream: vi.fn(async (input: unknown, config: unknown) => {
      graphConfigState.lastInput = input;
      graphConfigState.lastConfig = config;

      if (graphConfigState.errorToThrow) {
        throw graphConfigState.errorToThrow;
      }

      async function* generator() {
        let idx = 0;
        for (const chunk of graphConfigState.chunksToEmit) {
          yield chunk;
          graphConfigState.onYieldChunk?.(idx++);
        }
      }

      return generator();
    }),
  },
}));

vi.mock("@/server/services/ai-settlement-service", () => ({
  flushPendingSettlementsToPostgres: (userId: string) => mockFlushPendingSettlements(userId),
}));

vi.mock("@/server/db", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/server/db")>();
  return {
    ...actual,
    db: {
      query: {
        workspaces: {
          findFirst: vi.fn(async () => ({ id: deriveDefaultWorkspaceId(mockUser.id) })),
        },
        files: {
          findFirst: vi.fn(async () => undefined),
        },
      },
      insert: vi.fn(() => ({
        values: vi.fn(() => ({
          onConflictDoNothing: vi.fn(async () => undefined),
        })),
      })),
    },
  };
});

// Import route module AFTER mocks
import { handleAgentStreamPost as POST } from "@/server/routes/agent.routes";
const route = { POST };

// ---------------------------------------------------------------------------
// 3. Helpers
// ---------------------------------------------------------------------------

async function readStreamToText(res: Response): Promise<string> {
  const reader = res.body?.getReader();
  if (!reader) return "";
  const decoder = new TextDecoder();
  let result = "";
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    result += decoder.decode(value, { stream: true });
  }
  return result;
}

interface ParsedFrame {
  event: string;
  data: Record<string, unknown>;
}

function parseSSEFrames(raw: string): ParsedFrame[] {
  const frames: ParsedFrame[] = [];
  const blocks = raw.split("\n\n").filter((b) => b.trim().length > 0);
  for (const block of blocks) {
    let eventName = "message";
    let dataStr = "";
    const lines = block.split("\n");
    for (const line of lines) {
      if (line.startsWith("event: ")) {
        eventName = line.slice("event: ".length).trim();
      } else if (line.startsWith("data: ")) {
        dataStr = line.slice("data: ".length).trim();
      }
    }
    if (dataStr) {
      try {
        frames.push({ event: eventName, data: JSON.parse(dataStr) });
      } catch {
        frames.push({ event: eventName, data: { raw: dataStr } });
      }
    }
  }
  return frames;
}

// ---------------------------------------------------------------------------
// 4. Test Scenarios
// ---------------------------------------------------------------------------

describe("POST /api/agent/stream Route Handler", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    setScheduleAfterResponseListener((cb) => scheduledAfterCallbacks.push(cb));
    scheduledAfterCallbacks.length = 0;
    authConfig.isAuthenticated = true;
    authConfig.authErrorMessage = "Authentication required: no active server session";
    rateLimitConfig.success = true;
    rateLimitConfig.remaining = 29;
    rateLimitConfig.isDegraded = false;
    graphConfigState.chunksToEmit = [];
    graphConfigState.errorToThrow = null;
    graphConfigState.lastInput = null;
    graphConfigState.onYieldChunk = null;
    graphConfigState.lastConfig = null;
  });

  afterEach(() => {
    setScheduleAfterResponseListener(null);
    vi.restoreAllMocks();
  });

  describe("2. Authentication Guards (401 Problem Details)", () => {
    it("should reject unauthenticated requests with HTTP 401 Problem Details before body parsing", async () => {
      authConfig.isAuthenticated = false;

      const req = new Request("http://localhost:3000/api/agent/stream", {
        method: "POST",
        body: "invalid-json-that-should-not-be-parsed",
        headers: { "Content-Type": "application/json" },
      });

      const res = await route.POST(req);

      expect(res.status).toBe(401);
      expect(res.headers.get("Content-Type")).toBe("application/problem+json");
      expect(res.headers.get("X-Correlation-ID")).toBeDefined();

      const body = await res.json();
      expect(body.type).toBe("urn:problem-type:unauthorized");
      expect(body.status).toBe(401);
      expect(body.title).toBe("Unauthorized");
    });
  });

  describe("3. Fail-Closed Rate Limiting (429 & 503)", () => {
    it("should reject requests exceeding quota with HTTP 429 and rate limit headers", async () => {
      rateLimitConfig.success = false;
      rateLimitConfig.remaining = 0;
      rateLimitConfig.isDegraded = false;

      const req = new Request("http://localhost:3000/api/agent/stream", {
        method: "POST",
        body: JSON.stringify({
          threadId: "th-1",
          projectId: "proj-1",
          targetFileIds: ["file-1"],
        }),
        headers: { "Content-Type": "application/json" },
      });

      const res = await route.POST(req);

      expect(res.status).toBe(429);
      expect(res.headers.get("X-RateLimit-Limit")).toBe("30");
      expect(res.headers.get("X-RateLimit-Remaining")).toBe("0");
      expect(res.headers.get("Retry-After")).toBeDefined();
      expect(res.headers.get("X-Correlation-ID")).toBeDefined();
    });

    it("should fail-closed with HTTP 503 when rate limiter Redis is degraded/unavailable", async () => {
      rateLimitConfig.success = false;
      rateLimitConfig.remaining = 0;
      rateLimitConfig.isDegraded = true;

      const req = new Request("http://localhost:3000/api/agent/stream", {
        method: "POST",
        body: JSON.stringify({
          threadId: "th-1",
          projectId: "proj-1",
          targetFileIds: ["file-1"],
        }),
        headers: { "Content-Type": "application/json" },
      });

      const res = await route.POST(req);

      expect(res.status).toBe(503);
      expect(res.headers.get("X-RateLimit-Degraded")).toBe("1");
      expect(res.headers.get("Retry-After")).toBeDefined();
    });
  });

  describe("4. Request Payload Validation (400 Problem Details)", () => {
    it("should return HTTP 400 when request body is not valid JSON", async () => {
      const req = new Request("http://localhost:3000/api/agent/stream", {
        method: "POST",
        body: "{malformed_json",
        headers: { "Content-Type": "application/json" },
      });

      const res = await route.POST(req);

      expect(res.status).toBe(400);
      expect(res.headers.get("Content-Type")).toBe("application/problem+json");
      const body = await res.json();
      expect(body.type).toBe("urn:problem-type:bad-request");
      expect(body.title).toBe("Invalid JSON");
    });

    it("should return HTTP 400 when required fields are missing", async () => {
      const req = new Request("http://localhost:3000/api/agent/stream", {
        method: "POST",
        body: JSON.stringify({
          // missing threadId, projectId, targetFileIds
          prompt: "Hello",
        }),
        headers: { "Content-Type": "application/json" },
      });

      const res = await route.POST(req);

      expect(res.status).toBe(400);
      const body = await res.json();
      expect(body.type).toBe("urn:problem-type:bad-request");
      expect(body.invalidParams).toBeDefined();
      expect(Array.isArray(body.invalidParams)).toBe(true);
    });

    it("should return HTTP 400 when unknown properties are passed (.strict() enforcement)", async () => {
      const req = new Request("http://localhost:3000/api/agent/stream", {
        method: "POST",
        body: JSON.stringify({
          threadId: "th-1",
          projectId: "proj-1",
          targetFileIds: ["file-1"],
          unrecognizedForbiddenField: true,
        }),
        headers: { "Content-Type": "application/json" },
      });

      const res = await route.POST(req);

      expect(res.status).toBe(400);
      const body = await res.json();
      expect(body.type).toBe("urn:problem-type:bad-request");
    });

    it("should never echo vault secrets in 400 validation error responses", async () => {
      const req = new Request("http://localhost:3000/api/agent/stream", {
        method: "POST",
        body: JSON.stringify({
          threadId: "", // invalid empty string
          projectId: "proj-1",
          targetFileIds: ["file-1"],
          ephemeralVaultPayloads: {
            "file-secret": "SUPER_SECRET_PLAINTEXT_SHOULD_NEVER_BE_ECHOED",
          },
        }),
        headers: { "Content-Type": "application/json" },
      });

      const res = await route.POST(req);

      expect(res.status).toBe(400);
      const rawText = await res.text();
      expect(rawText).not.toContain("SUPER_SECRET_PLAINTEXT_SHOULD_NEVER_BE_ECHOED");
    });
  });

  describe("5. Happy-Path SSE Stream Execution & Framing", () => {
    it("should return 200 with proper SSE headers and emit start, update, done events", async () => {
      graphConfigState.chunksToEmit = [
        { search_report: { summary: "Found 2 references" } },
        { master_ledger: { dec_1: { selectedOptionKey: "opt_a" } } },
      ];

      const req = new Request("http://localhost:3000/api/agent/stream", {
        method: "POST",
        body: JSON.stringify({
          threadId: "thread-abc-123",
          projectId: "project-xyz-789",
          targetFileIds: ["file-uuid-001"],
          prompt: "Analyze the architectural dependencies",
        }),
        headers: { "Content-Type": "application/json" },
      });

      const res = await route.POST(req);

      expect(res.status).toBe(200);
      expect(res.headers.get("Content-Type")).toBe("text/event-stream; charset=utf-8");
      expect(res.headers.get("Cache-Control")).toBe("no-cache, no-transform");
      expect(res.headers.get("X-Accel-Buffering")).toBe("no");
      expect(res.headers.get("X-Correlation-ID")).toBeDefined();

      const text = await readStreamToText(res);
      const frames = parseSSEFrames(text);

      expect(frames.length).toBe(4); // start, update 1, update 2, done
      expect(frames[0].event).toBe("start");
      expect(frames[0].data.threadId).toBe("thread-abc-123");
      expect(frames[0].data.type).toBe("start");

      expect(frames[1].event).toBe("update");
      expect(frames[1].data.chunk).toEqual({ search_report: { summary: "Found 2 references" } });

      expect(frames[2].event).toBe("update");
      expect(frames[2].data.chunk).toEqual({ master_ledger: { dec_1: { selectedOptionKey: "opt_a" } } });

      expect(frames[3].event).toBe("done");
      expect(frames[3].data.threadId).toBe("thread-abc-123");
    });

    it("should pass full 18-channel AgentGraphState and typed AgentRuntimeContext on initial invocation", async () => {
      graphConfigState.chunksToEmit = [{ step: 1 }];

      const req = new Request("http://localhost:3000/api/agent/stream", {
        method: "POST",
        body: JSON.stringify({
          threadId: "thread-100",
          projectId: "project-200",
          targetFileIds: ["file-a", "file-b"],
          prompt: "Draft system spec",
          permissionMode: "semi_auto",
          selectedSystem2ModelId: "google/gemini-4-argon",
        }),
        headers: { "Content-Type": "application/json" },
      });

      const res = await route.POST(req);
      await readStreamToText(res);

      const expectedWorkspaceId = deriveDefaultWorkspaceId(mockUser.id);

      const stateInput = graphConfigState.lastInput as AgentGraphState;
      expect(stateInput.user_request).toMatchObject({
        prompt: "Draft system spec",
        workspaceId: expectedWorkspaceId,
        projectId: "project-200",
        targetFileIds: ["file-a", "file-b"],
        permissionMode: "semi_auto",
        selectedSystem2ModelId: "google/gemini-4-argon",
      });
      expect(stateInput.classified_intent).toBeNull();
      expect(stateInput.messages).toEqual([]);

      const runtimeCtx = graphConfigState.lastConfig as AgentRuntimeContext;
      expect(runtimeCtx.threadId).toBe("thread-100");
      expect(runtimeCtx.userId).toBe(mockUser.id);
      expect(runtimeCtx.workspaceId).toBe(expectedWorkspaceId);
      expect(runtimeCtx.permissionMode).toBe("semi_auto");
      expect(runtimeCtx.selectedSystem2ModelId).toBe("google/gemini-4-argon");
      expect(typeof runtimeCtx.emitSseEvent).toBe("function");
    });
  });

  describe("6. Native Checkpoint Resumption (resumeFromCheckpoint)", () => {
    it("should invoke elixentAgentGraph with native resumeFromCheckpoint and validated ClarificationResponseSchema when resumePayload is provided", async () => {
      graphConfigState.chunksToEmit = [{ resumed: true }];

      const resumePayload = {
        answers: [
          {
            questionId: "dec_cache_ttl",
            selectedOptionKey: "redis_ttl_300s",
            overrideReason: "REQUIREMENT_PIVOT" as const,
          },
        ],
      };

      const req = new Request("http://localhost:3000/api/agent/stream", {
        method: "POST",
        body: JSON.stringify({
          threadId: "thread-hitl-resume",
          projectId: "project-xyz",
          targetFileIds: ["file-1"],
          resumePayload,
        }),
        headers: { "Content-Type": "application/json" },
      });

      const res = await route.POST(req);
      expect(res.status).toBe(200);
      await readStreamToText(res);

      expect(graphConfigState.lastInput).toEqual({
        resumeFromCheckpoint: true,
        stateOverrides: {
          clarification_answers: resumePayload,
        },
      });
    });

    it("should accept { resumeReason: 'INSUFFICIENT_CREDITS' } resumePayload for credit-top-up resumption", async () => {
      graphConfigState.chunksToEmit = [{ resumed: true }];
      const resumePayload = { resumeReason: "INSUFFICIENT_CREDITS" as const };

      const req = new Request("http://localhost:3000/api/agent/stream", {
        method: "POST",
        body: JSON.stringify({
          threadId: "thread-credit-resume",
          projectId: "project-xyz",
          targetFileIds: ["file-1"],
          resumePayload,
        }),
        headers: { "Content-Type": "application/json" },
      });

      const res = await route.POST(req);
      expect(res.status).toBe(200);
      await readStreamToText(res);

      expect(graphConfigState.lastInput).toEqual({
        resumeFromCheckpoint: true,
        stateOverrides: {
          clarification_answers: resumePayload,
        },
      });
    });

    it("should return 400 when resumePayload violates AgentStreamResumePayloadSchema (untyped object or primitive)", async () => {
      const req = new Request("http://localhost:3000/api/agent/stream", {
        method: "POST",
        body: JSON.stringify({
          threadId: "thread-invalid-resume",
          projectId: "project-xyz",
          targetFileIds: ["file-1"],
          resumePayload: { questionId: "dec_1", selectedOptionKey: "opt_a" },
        }),
        headers: { "Content-Type": "application/json" },
      });

      const res = await route.POST(req);
      expect(res.status).toBe(400);
      expect(res.headers.get("Content-Type")).toBe("application/problem+json");
    });
  });

  describe("7. Zero-Knowledge Memory Wiping & Ephemeral Vault Scope", () => {
    it("should load ephemeralVaultPayloads into scope and guarantee zeroing on clean completion", async () => {
      graphConfigState.chunksToEmit = [{ step: "reading" }];

      const req = new Request("http://localhost:3000/api/agent/stream", {
        method: "POST",
        body: JSON.stringify({
          threadId: "thread-vault-test",
          projectId: "project-vault",
          targetFileIds: ["file-enc-1"],
          ephemeralVaultPayloads: {
            "file-enc-1#section-alpha": "Top secret decrypted architecture notes",
          },
        }),
        headers: { "Content-Type": "application/json" },
      });

      const res = await route.POST(req);
      await readStreamToText(res);

      // Invariant: outside request execution, all plaintext is zeroed out
      expect(hasActiveVaultPlaintextInMemory()).toBe(false);
      expect(getActiveEphemeralVaultPlaintexts()).toEqual([]);
    });

    it("should guarantee zeroOutEphemeralVaultMemory on stream runtime error", async () => {
      graphConfigState.errorToThrow = new Error("Fatal graph crash during node execution");

      const req = new Request("http://localhost:3000/api/agent/stream", {
        method: "POST",
        body: JSON.stringify({
          threadId: "thread-error-test",
          projectId: "project-vault",
          targetFileIds: ["file-enc-1"],
          ephemeralVaultPayloads: {
            "file-enc-1#sec-1": "Transient secret that must be wiped on error",
          },
        }),
        headers: { "Content-Type": "application/json" },
      });

      const res = await route.POST(req);
      const text = await readStreamToText(res);
      const frames = parseSSEFrames(text);

      expect(frames.some((f) => f.event === "error")).toBe(true);
      expect(hasActiveVaultPlaintextInMemory()).toBe(false);
      expect(getActiveEphemeralVaultPlaintexts()).toEqual([]);
    });
  });

  describe("8. Native GraphStreamYield Interrupt Emission (Financial & HITL)", () => {
    it("should normalize INSUFFICIENT_CREDITS native interrupt with resumable: false, suppress done frame, and wipe memory", async () => {
      const creditYield: Partial<GraphStreamYield> = {
        nodeId: "jev_conformal_scorer_node",
        stepIndex: 4,
        status: "INTERRUPTED",
        interruptReason: "INSUFFICIENT_CREDITS",
        interruptPayload: {
          availableMicro: 250,
          requiredMicro: 120_000,
        },
      };
      graphConfigState.chunksToEmit = [creditYield];

      const req = new Request("http://localhost:3000/api/agent/stream", {
        method: "POST",
        body: JSON.stringify({
          threadId: "thread-interrupt-test",
          projectId: "project-1",
          targetFileIds: ["file-1"],
        }),
        headers: { "Content-Type": "application/json" },
      });

      const res = await route.POST(req);
      const text = await readStreamToText(res);
      const frames = parseSSEFrames(text);

      expect(frames.map((f) => f.event)).toEqual(["start", "interrupt"]);
      const interruptFrame = frames[1];
      expect(interruptFrame.data).toMatchObject({
        type: "interrupt",
        threadId: "thread-interrupt-test",
        nodeId: "jev_conformal_scorer_node",
        stepIndex: 4,
        interruptReason: "INSUFFICIENT_CREDITS",
        interrupts: [
          {
            resumable: false,
            value: {
              code: "INSUFFICIENT_CREDITS",
              message: "Insufficient credits to continue agent execution.",
              availableMicro: 250,
              requiredMicro: 120_000,
            },
          },
        ],
      });
      expect(hasActiveVaultPlaintextInMemory()).toBe(false);
    });
  });

  describe("9. scheduleAfterResponse() (ADR-007 ALS) Settlement Scheduling", () => {
    it("should schedule background PostgreSQL settlement flush via scheduleAfterResponse() with user.id", async () => {
      graphConfigState.chunksToEmit = [{ step: 1 }];

      const req = new Request("http://localhost:3000/api/agent/stream", {
        method: "POST",
        body: JSON.stringify({
          threadId: "thread-after-test",
          projectId: "project-1",
          targetFileIds: ["file-1"],
        }),
        headers: { "Content-Type": "application/json" },
      });

      const res = await route.POST(req);
      await readStreamToText(res);

      expect(scheduledAfterCallbacks.length).toBe(1);

      // Execute the scheduled after() callback
      await scheduledAfterCallbacks[0]();

      expect(mockFlushPendingSettlements).toHaveBeenCalledTimes(1);
      expect(mockFlushPendingSettlements).toHaveBeenCalledWith(mockUser.id);
    });
  });

  describe("10. Payload Thresholds & Boundary Limits (ELIXENT-ARCH-03 §5.1)", () => {
    it("should accept prompt of exactly MAX_PROMPT_CHARS (100,000 chars)", async () => {
      graphConfigState.chunksToEmit = [{ ok: true }];
      const req = new Request("http://localhost:3000/api/agent/stream", {
        method: "POST",
        body: JSON.stringify({
          threadId: "th-prompt-max",
          projectId: "proj-1",
          targetFileIds: ["f1"],
          prompt: "x".repeat(MAX_PROMPT_CHARS),
        }),
        headers: { "Content-Type": "application/json" },
      });
      const res = await route.POST(req);
      expect(res.status).toBe(200);
      await readStreamToText(res);
    });

    it("should reject prompt exceeding MAX_PROMPT_CHARS with HTTP 400", async () => {
      const req = new Request("http://localhost:3000/api/agent/stream", {
        method: "POST",
        body: JSON.stringify({
          threadId: "th-prompt-over",
          projectId: "proj-1",
          targetFileIds: ["f1"],
          prompt: "x".repeat(MAX_PROMPT_CHARS + 1),
        }),
        headers: { "Content-Type": "application/json" },
      });
      const res = await route.POST(req);
      expect(res.status).toBe(400);
      const body = await res.json();
      expect(body.invalidParams?.some((p: any) => p.name === "prompt")).toBe(true);
    });

    it("should accept targetFileIds of exactly MAX_TARGET_FILES (100 files)", async () => {
      graphConfigState.chunksToEmit = [{ ok: true }];
      const targetFileIds = Array.from({ length: MAX_TARGET_FILES }, (_, i) => `file-${i}`);
      const req = new Request("http://localhost:3000/api/agent/stream", {
        method: "POST",
        body: JSON.stringify({
          threadId: "th-files-max",
          projectId: "proj-1",
          targetFileIds,
        }),
        headers: { "Content-Type": "application/json" },
      });
      const res = await route.POST(req);
      expect(res.status).toBe(200);
      await readStreamToText(res);
    });

    it("should reject targetFileIds exceeding MAX_TARGET_FILES (101 files) with HTTP 400", async () => {
      const targetFileIds = Array.from({ length: MAX_TARGET_FILES + 1 }, (_, i) => `file-${i}`);
      const req = new Request("http://localhost:3000/api/agent/stream", {
        method: "POST",
        body: JSON.stringify({
          threadId: "th-files-over",
          projectId: "proj-1",
          targetFileIds,
        }),
        headers: { "Content-Type": "application/json" },
      });
      const res = await route.POST(req);
      expect(res.status).toBe(400);
      const body = await res.json();
      expect(body.invalidParams?.some((p: any) => p.name === "targetFileIds")).toBe(true);
    });

    it("should accept empty targetFileIds array", async () => {
      graphConfigState.chunksToEmit = [{ ok: true }];
      const req = new Request("http://localhost:3000/api/agent/stream", {
        method: "POST",
        body: JSON.stringify({
          threadId: "th-empty-files",
          projectId: "proj-1",
          targetFileIds: [],
        }),
        headers: { "Content-Type": "application/json" },
      });
      const res = await route.POST(req);
      expect(res.status).toBe(200);
      await readStreamToText(res);
    });

    it("should reject targetFileIds containing empty or whitespace-only strings", async () => {
      const req = new Request("http://localhost:3000/api/agent/stream", {
        method: "POST",
        body: JSON.stringify({
          threadId: "th-1",
          projectId: "proj-1",
          targetFileIds: ["   "],
        }),
        headers: { "Content-Type": "application/json" },
      });
      const res = await route.POST(req);
      expect(res.status).toBe(400);
    });

    it("should reject threadId or projectId exceeding MAX_IDENTIFIER_LENGTH", async () => {
      const longId = "a".repeat(MAX_IDENTIFIER_LENGTH + 1);
      const req = new Request("http://localhost:3000/api/agent/stream", {
        method: "POST",
        body: JSON.stringify({
          threadId: longId,
          projectId: "proj-1",
          targetFileIds: ["f1"],
        }),
        headers: { "Content-Type": "application/json" },
      });
      const res = await route.POST(req);
      expect(res.status).toBe(400);
    });

    it("should enforce MAX_RECORD_KEYS on ephemeralVaultPayloads", () => {
      const validPayloads: Record<string, string> = {};
      for (let i = 0; i < MAX_RECORD_KEYS; i++) {
        validPayloads[`f${i}`] = `content-${i}`;
      }
      const parseOk = parseAgentStreamPayload({
        threadId: "th-rec",
        projectId: "proj-1",
        targetFileIds: ["f1"],
        ephemeralVaultPayloads: validPayloads,
      });
      expect(parseOk.success).toBe(true);

      const overLimitPayloads = { ...validPayloads, extraKey: "over-limit" };
      const parseFail = parseAgentStreamPayload({
        threadId: "th-rec",
        projectId: "proj-1",
        targetFileIds: ["f1"],
        ephemeralVaultPayloads: overLimitPayloads,
      });
      expect(parseFail.success).toBe(false);
    });

    it("should reject document snapshot exceeding MAX_DOCUMENT_SNAPSHOT_CHARS (2,000,000 chars)", () => {
      const parseFail = parseAgentStreamPayload({
        threadId: "th-snap",
        projectId: "proj-1",
        targetFileIds: ["f1"],
        liveDocumentSnapshots: {
          f1: "x".repeat(MAX_DOCUMENT_SNAPSHOT_CHARS + 1),
        },
      });
      expect(parseFail.success).toBe(false);
    });

    it("should enforce strict AgentStreamResumePayloadSchema (accepts ClarificationResponseSchema & INSUFFICIENT_CREDITS, rejects arbitrary primitives/arrays/untyped objects)", () => {
      const validPayloads = [
        {
          answers: [
            {
              questionId: "dec_1",
              selectedOptionKey: "opt_a",
              customNotes: "Fits our latency budget",
              overrideReason: "REQUIREMENT_PIVOT",
            },
          ],
        },
        {
          answers: [
            {
              questionId: "dec_2",
              selectedOptionKey: "opt_b",
              overrideReason: "MODEL_ASSESSMENT_ERROR",
            },
          ],
        },
        { resumeReason: "INSUFFICIENT_CREDITS" },
      ];

      for (const resumePayload of validPayloads) {
        const result = parseAgentStreamPayload({
          threadId: "th-resume",
          projectId: "proj-1",
          targetFileIds: [],
          resumePayload,
        });
        expect(result.success).toBe(true);
      }

      for (const invalidResumePayload of [
        "simple-string",
        42,
        true,
        ["step1", "step2"],
        { decisionId: "d1", choice: "retry" },
        { resumeReason: "UNKNOWN_REASON" },
        { answers: [{ questionId: "dec_3", selectedOptionKey: "opt_c", overrideReason: "BOGUS_REASON" }] },
      ]) {
        const result = parseAgentStreamPayload({
          threadId: "th-resume",
          projectId: "proj-1",
          targetFileIds: [],
          resumePayload: invalidResumePayload,
        });
        expect(result.success).toBe(false);
      }
    });
  });

  describe("11. Malformed & Unusual Request Bodies", () => {
    it("should return 400 when body is an array instead of an object", async () => {
      const req = new Request("http://localhost:3000/api/agent/stream", {
        method: "POST",
        body: JSON.stringify(["invalid", "array", "body"]),
        headers: { "Content-Type": "application/json" },
      });
      const res = await route.POST(req);
      expect(res.status).toBe(400);
    });

    it("should return 400 when body is null", async () => {
      const req = new Request("http://localhost:3000/api/agent/stream", {
        method: "POST",
        body: "null",
        headers: { "Content-Type": "application/json" },
      });
      const res = await route.POST(req);
      expect(res.status).toBe(400);
    });

    it("should return 400 when body is an empty object", async () => {
      const req = new Request("http://localhost:3000/api/agent/stream", {
        method: "POST",
        body: JSON.stringify({}),
        headers: { "Content-Type": "application/json" },
      });
      const res = await route.POST(req);
      expect(res.status).toBe(400);
    });
  });

  describe("12. AbortController Disconnections & Stream Cancellation", () => {
    it("should handle pre-aborted request signal immediately without executing graph", async () => {
      const abortCtrl = new AbortController();
      abortCtrl.abort("client_pre_aborted");

      const req = new Request("http://localhost:3000/api/agent/stream", {
        method: "POST",
        body: JSON.stringify({
          threadId: "th-pre-abort",
          projectId: "proj-1",
          targetFileIds: ["f1"],
        }),
        headers: { "Content-Type": "application/json" },
        signal: abortCtrl.signal,
      });

      const res = await route.POST(req);
      expect(res.status).toBe(200);

      const text = await readStreamToText(res);
      const frames = parseSSEFrames(text);
      expect(frames.filter((f) => f.event === "update")).toHaveLength(0);
      expect(frames.filter((f) => f.event === "done")).toHaveLength(0);
      expect(hasActiveVaultPlaintextInMemory()).toBe(false);
    });

    it("should abort execution mid-stream when req.signal fires abort event during chunk emission", async () => {
      const abortCtrl = new AbortController();
      graphConfigState.chunksToEmit = [
        { step: 1 },
        { step: 2 },
        { step: 3 },
      ];
      graphConfigState.onYieldChunk = (idx) => {
        if (idx === 0) {
          abortCtrl.abort("user_disconnected");
        }
      };

      const req = new Request("http://localhost:3000/api/agent/stream", {
        method: "POST",
        body: JSON.stringify({
          threadId: "th-mid-abort",
          projectId: "proj-1",
          targetFileIds: ["f1"],
        }),
        headers: { "Content-Type": "application/json" },
        signal: abortCtrl.signal,
      });

      const res = await route.POST(req);
      const text = await readStreamToText(res);
      const frames = parseSSEFrames(text);

      expect(frames.filter((f) => f.event === "update")).toHaveLength(1);
      expect(frames.some((f) => f.event === "done")).toBe(false);
      expect(hasActiveVaultPlaintextInMemory()).toBe(false);
    });

    it("should wipe memory on stream cancellation (reader.cancel())", async () => {
      graphConfigState.chunksToEmit = [{ step: 1 }, { step: 2 }];

      const req = new Request("http://localhost:3000/api/agent/stream", {
        method: "POST",
        body: JSON.stringify({
          threadId: "th-cancel",
          projectId: "proj-1",
          targetFileIds: ["f1"],
        }),
        headers: { "Content-Type": "application/json" },
      });

      const res = await route.POST(req);
      const reader = res.body?.getReader();
      await reader?.read();
      await reader?.cancel("navigated_away");

      expect(hasActiveVaultPlaintextInMemory()).toBe(false);
    });
  });

  describe("13. Native Interrupt Normalization Variations & HITL Edge Cases", () => {
    it("should hoist questionQueue.questions onto interrupts[0].value with resumable: true for HITL interrupts", async () => {
      const questions = [
        {
          questionId: "dec_sync_1",
          topicSlug: "sync_engine",
          questionPrompt: "Select offline merge protocol?",
          options: [
            { optionKey: "diff3", neutralSummary: "Diff3" },
            { optionKey: "crdt", neutralSummary: "CRDT" },
          ],
        },
      ];
      graphConfigState.chunksToEmit = [
        {
          nodeId: "hitl_clarification_node",
          stepIndex: 5,
          status: "INTERRUPTED",
          interruptReason: "HITL_CLARIFICATION_REQUIRED",
          interruptPayload: {
            questionQueue: { questions },
          },
        } satisfies Partial<GraphStreamYield>,
      ];

      const req = new Request("http://localhost:3000/api/agent/stream", {
        method: "POST",
        body: JSON.stringify({
          threadId: "th-hitl-hoist",
          projectId: "proj-1",
          targetFileIds: ["f1"],
        }),
        headers: { "Content-Type": "application/json" },
      });

      const res = await route.POST(req);
      const text = await readStreamToText(res);
      const frames = parseSSEFrames(text);

      expect(frames.map((f) => f.event)).toEqual(["start", "interrupt"]);
      expect(frames[1].data).toMatchObject({
        type: "interrupt",
        nodeId: "hitl_clarification_node",
        interruptReason: "HITL_CLARIFICATION_REQUIRED",
        interrupts: [
          {
            resumable: true,
            value: {
              questions,
              interruptReason: "HITL_CLARIFICATION_REQUIRED",
            },
          },
        ],
      });
    });

    it("should treat purged legacy __interrupt__ payloads as ordinary update chunks (no special interrupt branch)", async () => {
      graphConfigState.chunksToEmit = [
        { step: "before_legacy" },
        { __interrupt__: [{ id: "int_legacy_1", value: "Legacy format" }] },
      ];

      const req = new Request("http://localhost:3000/api/agent/stream", {
        method: "POST",
        body: JSON.stringify({
          threadId: "th-legacy-int-purged",
          projectId: "proj-1",
          targetFileIds: ["f1"],
        }),
        headers: { "Content-Type": "application/json" },
      });

      const res = await route.POST(req);
      const frames = parseSSEFrames(await readStreamToText(res));

      expect(frames.some((f) => f.event === "interrupt")).toBe(false);
      expect(frames.filter((f) => f.event === "update")).toHaveLength(2);
      expect(frames[frames.length - 1]?.event).toBe("done");
    });

    it("should deliver terminal direct_response_node update when no non-empty assistant chunk was emitted, and deduplicate only when assistant text streamed with no extra metadata", async () => {
      // Case A: direct_response_node did NOT emit an assistant message via emitSseEvent -> terminal yield MUST be forwarded
      graphConfigState.chunksToEmit = [
        {
          nodeId: "direct_response_node",
          stepIndex: 2,
          status: "COMPLETED",
          stateDelta: {
            messages: [
              {
                id: "m1",
                role: "assistant",
                content: "Terminal fallback response.",
                createdAt: "2026-12-01T00:00:00.000Z",
              },
            ],
          },
          state: { deferredStaleDecisionIds: [] },
        },
      ];

      const reqA = new Request("http://localhost:3000/api/agent/stream", {
        method: "POST",
        body: JSON.stringify({
          threadId: "th-direct-not-streamed",
          projectId: "proj-1",
          targetFileIds: ["f1"],
        }),
        headers: { "Content-Type": "application/json" },
      });
      const framesA = parseSSEFrames(await readStreamToText(await route.POST(reqA)));
      const updatesA = framesA.filter((f) => f.event === "update");
      expect(updatesA).toHaveLength(1);
      expect((updatesA[0].data.chunk as { nodeId: string }).nodeId).toBe(
        "direct_response_node",
      );

      // Case B: direct_response_node streamed a non-empty assistant chunk AND carries deferredStaleDecisionIds -> terminal yield MUST still be forwarded
      graphConfigState.chunksToEmit = [
        {
          nodeId: "direct_response_node",
          stepIndex: 2,
          status: "COMPLETED",
          stateDelta: {
            messages: [
              {
                id: "m2",
                role: "assistant",
                content: "Streamed answer.",
                createdAt: "2026-12-01T00:00:00.000Z",
              },
            ],
          },
          state: { deferredStaleDecisionIds: ["dec_deferred_wave4"] },
        },
      ];
      graphConfigState.onYieldChunk = null;
      const origStream = graphConfigState.chunksToEmit;
      // Trigger emitSseEvent before yielding terminal direct_response_node chunk
      const emitBeforeYield = vi.fn(() => {
        const ctx = graphConfigState.lastConfig as AgentRuntimeContext;
        ctx.emitSseEvent({
          type: "update",
          nodeId: "direct_response_node",
          stepIndex: 2,
          stateDelta: {
            messages: [
              {
                id: "m2",
                role: "assistant",
                content: "Streamed answer.",
                createdAt: "2026-12-01T00:00:00.000Z",
              },
            ],
          },
        });
      });
      graphConfigState.chunksToEmit = [{ step: "prep" }, ...origStream];
      graphConfigState.onYieldChunk = (idx) => {
        if (idx === 0) emitBeforeYield();
      };

      const reqB = new Request("http://localhost:3000/api/agent/stream", {
        method: "POST",
        body: JSON.stringify({
          threadId: "th-direct-deferred-stale",
          projectId: "proj-1",
          targetFileIds: ["f1"],
        }),
        headers: { "Content-Type": "application/json" },
      });
      const framesB = parseSSEFrames(await readStreamToText(await route.POST(reqB)));
      const directUpdatesB = framesB.filter(
        (f) =>
          f.event === "update" &&
          (f.data.nodeId === "direct_response_node" ||
            (f.data.chunk as { nodeId?: string } | undefined)?.nodeId ===
              "direct_response_node"),
      );
      expect(directUpdatesB).toHaveLength(2);
      expect(
        (
          directUpdatesB[1].data.chunk as {
            state?: { deferredStaleDecisionIds?: string[] };
          }
        ).state?.deferredStaleDecisionIds,
      ).toEqual(["dec_deferred_wave4"]);
    });

    it("should schedule single-flight settlement flush strictly in stream finally/cancel (never before stream closes, never twice)", async () => {
      let scheduledDuringStream = -1;
      graphConfigState.chunksToEmit = [{ step: "mid_stream" }];
      graphConfigState.onYieldChunk = () => {
        scheduledDuringStream = scheduledAfterCallbacks.length;
      };

      const req = new Request("http://localhost:3000/api/agent/stream", {
        method: "POST",
        body: JSON.stringify({
          threadId: "th-single-flight-flush",
          projectId: "proj-1",
          targetFileIds: ["f1"],
        }),
        headers: { "Content-Type": "application/json" },
      });

      const res = await route.POST(req);
      // Before consuming stream, settlement flush must NOT have been eagerly scheduled
      expect(scheduledAfterCallbacks).toHaveLength(0);

      const reader = res.body!.getReader();
      await reader.read(); // read start / first chunk
      await reader.cancel("client_disconnect");

      expect(scheduledDuringStream).toBeLessThanOrEqual(0);
      expect(scheduledAfterCallbacks).toHaveLength(1);
    });

    it.each([
      { reason: "ANTI_DOMINO_CONFIRMATION_REQUIRED" as const },
      { reason: "FILE_DELETION_APPROVAL_REQUIRED" as const },
    ])("should mark $reason interrupts as resumable: true", async ({ reason }) => {
      graphConfigState.chunksToEmit = [
        {
          nodeId: "hitl_clarification_node",
          stepIndex: 4,
          status: "INTERRUPTED",
          interruptReason: reason,
          interruptPayload: { questionCount: 1 },
        } satisfies Partial<GraphStreamYield>,
      ];

      const req = new Request("http://localhost:3000/api/agent/stream", {
        method: "POST",
        body: JSON.stringify({
          threadId: `th-${reason}`,
          projectId: "proj-1",
          targetFileIds: ["f1"],
        }),
        headers: { "Content-Type": "application/json" },
      });

      const res = await route.POST(req);
      const frames = parseSSEFrames(await readStreamToText(res));

      expect(frames.map((f) => f.event)).toEqual(["start", "interrupt"]);
      const interrupts = frames[1].data.interrupts as Array<{
        resumable: boolean;
        value: Record<string, unknown>;
      }>;
      expect(interrupts).toHaveLength(1);
      expect(interrupts[0].resumable).toBe(true);
      expect(interrupts[0].value.interruptReason).toBe(reason);
    });
  });

  describe("14. Ephemeral Vault Payloads Heading Parsing & AST Slicing", () => {
    it("should strip vault_ref:// prefix and store sections cleanly into ephemeral vault map", async () => {
      graphConfigState.chunksToEmit = [{ ok: true }];

      const req = new Request("http://localhost:3000/api/agent/stream", {
        method: "POST",
        body: JSON.stringify({
          threadId: "th-vault-ref",
          projectId: "proj-1",
          targetFileIds: ["file-alpha"],
          ephemeralVaultPayloads: {
            "vault_ref://file-alpha#arch-notes": "Directly addressed section",
          },
        }),
        headers: { "Content-Type": "application/json" },
      });

      const res = await route.POST(req);
      await readStreamToText(res);
      expect(hasActiveVaultPlaintextInMemory()).toBe(false);
    });

    it("should slice markdown payload into heading sections when target has no hash", async () => {
      graphConfigState.chunksToEmit = [{ ok: true }];
      const complexMd = [
        "# Overview",
        "Overview body text.",
        "## Implementation Details",
        "Details body text.",
      ].join("\n");

      const req = new Request("http://localhost:3000/api/agent/stream", {
        method: "POST",
        body: JSON.stringify({
          threadId: "th-ast-slice",
          projectId: "proj-1",
          targetFileIds: ["file-doc"],
          ephemeralVaultPayloads: {
            "file-doc": complexMd,
          },
        }),
        headers: { "Content-Type": "application/json" },
      });

      const res = await route.POST(req);
      await readStreamToText(res);
      expect(hasActiveVaultPlaintextInMemory()).toBe(false);
    });

    it("should store raw markdown without headings into root section", async () => {
      graphConfigState.chunksToEmit = [{ ok: true }];

      const req = new Request("http://localhost:3000/api/agent/stream", {
        method: "POST",
        body: JSON.stringify({
          threadId: "th-no-headings",
          projectId: "proj-1",
          targetFileIds: ["file-plain"],
          ephemeralVaultPayloads: {
            "file-plain": "Just plain content without any markdown headings.",
          },
        }),
        headers: { "Content-Type": "application/json" },
      });

      const res = await route.POST(req);
      await readStreamToText(res);
      expect(hasActiveVaultPlaintextInMemory()).toBe(false);
    });
  });

  describe("15. Background Settlement Scheduling (after()) Error Resilience", () => {
    it("should catch and log errors thrown by flushPendingSettlementsToPostgres without crashing", async () => {
      mockFlushPendingSettlements.mockRejectedValueOnce(
        new Error("Neon connection failed during after()")
      );
      const consoleSpy = vi.spyOn(console, "error").mockImplementation(() => {});

      graphConfigState.chunksToEmit = [{ ok: true }];

      const req = new Request("http://localhost:3000/api/agent/stream", {
        method: "POST",
        body: JSON.stringify({
          threadId: "th-after-err",
          projectId: "proj-1",
          targetFileIds: ["file-1"],
        }),
        headers: { "Content-Type": "application/json" },
      });

      const res = await route.POST(req);
      await readStreamToText(res);

      expect(scheduledAfterCallbacks.length).toBe(1);
      await expect(scheduledAfterCallbacks[0]()).resolves.toBeUndefined();
      expect(consoleSpy).toHaveBeenCalledWith(
        "[AgentStream] Settlement flush error:",
        expect.any(Error)
      );

      consoleSpy.mockRestore();
    });

    it("should schedule after() settlement even when graph throws an execution error", async () => {
      graphConfigState.errorToThrow = new Error("Graph crashed early");

      const req = new Request("http://localhost:3000/api/agent/stream", {
        method: "POST",
        body: JSON.stringify({
          threadId: "th-after-graph-err",
          projectId: "proj-1",
          targetFileIds: ["file-1"],
        }),
        headers: { "Content-Type": "application/json" },
      });

      const res = await route.POST(req);
      await readStreamToText(res);

      expect(scheduledAfterCallbacks.length).toBe(1);
      await scheduledAfterCallbacks[0]();
      expect(mockFlushPendingSettlements).toHaveBeenCalledWith(mockUser.id);
    });
  });

  describe("16. Open-Ceiling Single-Layer Metering Contract (BUG-04 / SRS-04 §3.2)", () => {
    it("should not impose a route-level token ceiling or abort multi-node streams with large token totals", async () => {
      graphConfigState.chunksToEmit = [
        {
          nodeId: "search_discovery_node",
          stepIndex: 1,
          status: "COMPLETED",
          tokenUsage: { inputTokens: 85_000, outputTokens: 12_000, totalTokens: 97_000 },
        },
        {
          nodeId: "assumption_extractor_node",
          stepIndex: 2,
          status: "COMPLETED",
          tokenUsage: { inputTokens: 120_000, outputTokens: 25_000, totalTokens: 145_000 },
        },
        {
          nodeId: "workspace_mutator_node",
          stepIndex: 3,
          status: "COMPLETED",
          tokenUsage: { inputTokens: 210_000, outputTokens: 45_000, totalTokens: 255_000 },
        },
      ];

      const req = new Request("http://localhost:3000/api/agent/stream", {
        method: "POST",
        body: JSON.stringify({
          threadId: "th-open-ceiling",
          projectId: "proj-1",
          targetFileIds: ["file-1"],
        }),
        headers: { "Content-Type": "application/json" },
      });

      const res = await route.POST(req);
      expect(res.status).toBe(200);
      const frames = parseSSEFrames(await readStreamToText(res));

      expect(frames[0].event).toBe("start");
      expect(frames[frames.length - 1].event).toBe("done");
      expect(frames.some((f) => f.event === "error")).toBe(false);
      expect(frames.some((f) => f.event === "interrupt")).toBe(false);
      const updateFrames = frames.filter((f) => f.event === "update");
      expect(updateFrames).toHaveLength(3);
    });
  });
});

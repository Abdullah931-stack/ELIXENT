# 04. Credit-Based Metering, Stream Governor & Financial Settlement Architecture

| Standard Field | Approved Value |
| :--- | :--- |
| **Document ID** | `ELIXENT-ARCH-04` |
| **Classification** | `LIVING SUBSYSTEM SPEC` (`src/lib/metering/*`, `src/server/services/ai-settlement-service.ts`, `src/server/services/billing-service.ts`) |
| **Version & Status** | `v3.6 — Updated in Phase 1 (v0.30.0 — Multi-Provider Model Registry, AI Gateway Resilience, Lua Hardening & Balance Reconciliation), Phase 4 (v0.33.0 — calibrationPriors Retired & Multi-Model SystemOneProvider Cost Aggregation), Phase 5 (v0.34.0 — 7 Metered Canonical Nodes Wired Once via withMeteredNodeGate & Single-Flight Post-Stream Settlement Flush in agent.routes.ts), Phase 6 (v0.35.0 — Exact Decimal Credit Balance Display in DashboardPage & AccountPage) & Phase 7 (v0.36.0 — AI Gateway Resilience v2, Lua Hardening & Balance Reconciliation Suites, Drizzle gte() Date Binding in getTodayUsage & Decimal Billing E2E Verified)` |
| **SSOT Scope** | Economic model specification (`Micro-Credits` / `BigInt`), Lean Dynamic Model Registry (`Lean Model Registry`), automatic derivation equations for the three execution modes, idempotent pre-node gate wrapper (`withMeteredNodeGate`), stream governor and backpressure valve (`StreamGovernor`), bifurcated settlement engine (`Redis Lua + scheduleAfterResponse()`), and cold-start protocol (`Flush-First Cold Start`). |
| **Suite Index** | • [01_architecture_vision_and_adrs](./01_architecture_vision_and_adrs.md)<br>• [02_agent_orchestration_and_decision_engine](./02_agent_orchestration_and_decision_engine.md)<br>• [03_workspace_ast_editor_and_vault_integration](./03_workspace_ast_editor_and_vault_integration.md)<br>• [05_data_contracts_and_lugx_migration_plan](./05_data_contracts_and_lugx_migration_plan.md) |

## 1. Context of Transitioning from Word Counting to Actual Token and Credit Metering

In its legacy model, the **LUGX (`v1.46.3`)** platform relied on counting words in AI-generated outputs (`countWords` in `src/lib/utils.ts`) and persisting them in the `usage` and `ai_reservations` tables via direct pessimistic database locking (`SELECT ... FOR UPDATE` inside `src/server/services/ai-settlement-service.ts`). With the transition to the **Elixent** architectural agent, that legacy model became obsolete for three fundamental reasons:

1. **High Asymmetry Between Input Volume and Output Volume:** The agent inspects dozens of architectural sections and passes them as inputs (`input_tokens` and `cached_input_tokens`) to ultimately produce a concise structured decision or a targeted section edit, making billing based on "output words" a guaranteed financial loss.
2. **Multi-Modal Execution Paradigms Within a Single Cycle (`Multi-Modal Execution Paradigms`):**
   - **Single-Pass Decision Models (`SINGLE_PASS_DECISION`):** Comprising `google/gemini-decision-1`, `openai/gpt-6-luna-decisions`, `microsoft/decision-1`, `typesafe/jev-1.13`, and `fastino/glide`, configured with `V: 0`, `creditsPer1kOutput: 0`, and structured `offlineCalibration` tables; billed exclusively on input/cache-read tokens.
   - **Closed Structured Steps (`DISCRETE_THINKING`):** Supported in `src/lib/metering/derivation.ts` for bounded non-streaming structured steps (pessimistic ceiling $B_{\text{discrete}} = 1,500$ tokens via `B_DISCRETE_DEFAULT_TOKENS`).
   - **Extended Generative Streaming Flows (`STREAMING_GENERATIVE`):** Comprising `google/gemini-4-argon`, `google/gemini-3.8-flash`, and `google/gemini-3.1-pro` with dynamic chunk sizing and acyclic `fallbackModelIds` circuit-breaker chains.
3. **Internal Reasoning and Thinking Tokens (`Reasoning / Thinking Tokens`):** Reasoning models consume internal thinking tokens that the platform is billed for in full without appearing as final words in the user's document.

## 2. Economic Model and Lean Dynamic Model Registry (Economic Model & Lean Registry)

### 2.1. Credit Unit and Precision-Lossless Mathematical Representation (`Micro-Credits & BigInt`)

> **Amended by [ADR-009](./adrs/adr_009_native_graph_orchestration_engine.md) and [SRS-04](../specs/srs_04_multi_provider_ai_gateway_and_wallet_metering.md):** References to `LangGraph` state below are superseded by the `Elixent Native Graph Engine` (`agent_checkpoints`), which eliminates node-replay double-billing and introduces single-layer open-ceiling wallet-bounded metering.

- **Standard Credit Valuation:** One credit unit ($1 \text{ Credit}$) is defined as a fixed, system-wide standard monetary unit.
- **Fraction-Free Integer Representation:** All balances and arithmetic computations inside Redis and PostgreSQL are stored as exact integers denominated in **Micro-Credits (`Micro-Credits`)**, where:
  $$1 \text{ Credit} = 1,000,000 \text{ Micro-Credits}$$
  The `BigInt` primitive is used at runtime in TypeScript, `BIGINT` in PostgreSQL, and base-10 string representation (`Decimal String`) inside `LangGraph` state to guarantee lossless serialization in `JSONB`.
- **Fundamental Token-to-Micro-Credit Conversion Formula:**
  $$\text{Cost}_{\text{micro}} = \left\lceil \frac{\text{Tokens} \times \text{CreditsPer1k} \times 1,000,000}{1,000} \right\rceil = \left\lceil \text{Tokens} \times \text{CreditsPer1k} \times 1,000 \right\rceil$$

### 2.2. System-Level Infrastructure Constants (System-Level Constants)

These constants are centrally defined in `src/lib/metering/constants.ts`:

- **Safety Runway Window ($T_{\text{runway}} = 3\text{s} = 3,000\text{ ms}$):** A fixed temporal window to absorb network round-trip latency to Upstash Redis over HTTP in cloud server environments and complete the next chunk extension reservation before the active slice is exhausted.
- **Chunk Stability Duration ($T_{\text{chunk}} = 10\text{s}$):** The target operational lifetime of a reservation slice to avoid saturating Redis with overly frequent extension requests.
- **Standard Minimum Chunk Floor ($L_{\min} = 500\text{ tokens}$):** An algebraic token floor preventing tiny reservation slices for lower-velocity models under normal operating conditions.
- **Pessimistic Thinking Ceiling for Discrete Steps ($B_{\text{discrete}} = 1,500\text{ tokens}$):** The pessimistic output/thinking token cap reserved up front for non-streaming steps (`generateObject` or `Fastino GLiDE`), tunable per node schema.

### 2.3. Lean Dynamic Model Registry (`Lean Dynamic Model Registry`)

The model registry in `src/config/models.config.json` is indexed by unique model identifier (`modelId`) rather than the legacy five-operation taxonomy, containing the following fields:

| Registry Field | Type | Description and Computational Role |
| :--- | :--- | :--- |
| **`modelId`** | `string` | Unique provider-qualified identifier of the model (e.g., `google/gemini-decision-1`, `openai/gpt-6-luna-decisions`, `typesafe/jev-1.13`, `fastino/glide`, `google/gemini-3.1-pro`). |
| **`executionMode`** | `enum` | Execution and metering paradigm (`ModelExecutionMode` in `src/lib/metering/derivation.ts`):<br>1. `SINGLE_PASS_DECISION`: Single forward pass with zero text output (`output_tokens = 0`).<br>2. `DISCRETE_THINKING`: Non-streaming closed step consuming input tokens + bounded thinking/output tokens.<br>3. `STREAMING_GENERATIVE`: Extended generative stream governed by dynamic chunk equations and `fallbackModelIds`. |
| **`V` (`tokensPerSecond`)** | `number` | Reference generation velocity in tokens per second (used exclusively in `STREAMING_GENERATIVE` mode; set to `0` in `SINGLE_PASS_DECISION`). |
| **`creditsPer1kInput`** | `number` | Pricing rate per $1,000$ uncached base input tokens. |
| **`creditsPer1kCacheRead`** | `number \| null` | Pricing rate per $1,000$ cached input tokens read from prompt cache. Explicitly `null` when the model/provider does not support context caching (cached tokens bill at `creditsPer1kInput`). |
| **`creditsPer1kOutput`** | `number` | Pricing rate per $1,000$ output tokens including visible text and reasoning tokens (`0` for all five `SINGLE_PASS_DECISION` entries). |
| **`fallbackModelIds`** | `string[] \| undefined` | Ordered fallback candidates traversed on `503` overload or `CircuitBreakerOpenError` failover on `STREAMING_GENERATIVE` models (`visitedModels` prevents cycles). |
| **`offlineCalibration`** | `ModelOfflineCalibrationTable \| null \| undefined` | Paired offline conformal calibration table (`unified` + optional `localePartitions.en`/`ar` with `STRICT_05`, `MODERATE_10`, `RELAXED_20` quantile entries, validated fail-closed at startup by `validateOfflineCalibrationTable` in `src/lib/jev/calibration-store.ts`) for System 1 triage models; `null` for System 2 generative models. *(Legacy `calibrationPriors` retired in Phase 4 `v0.33.0`.)* |

```json
{
  "models": {
    "google/gemini-decision-1": {
      "modelId": "google/gemini-decision-1",
      "executionMode": "SINGLE_PASS_DECISION",
      "V": 0,
      "creditsPer1kInput": 0.10,
      "creditsPer1kCacheRead": null,
      "creditsPer1kOutput": 0,
      "offlineCalibration": {
        "modelId": "google/gemini-decision-1",
        "unified": {
          "sampleSizePass1": 250,
          "arabicShareRatio": 0.36,
          "sampleSizePass2": 220,
          "tiers": {
            "STRICT_05": { "qHatPlus": 0.30, "qHatMinus": 0.36, "tauInMin": 0.72 },
            "MODERATE_10": { "qHatPlus": 0.22, "qHatMinus": 0.28, "tauInMin": 0.78 },
            "RELAXED_20": { "qHatPlus": 0.14, "qHatMinus": 0.20, "tauInMin": 0.86 }
          },
          "qHatApsCond": 0.26,
          "enablePass2StrictAutoApproval": false,
          "calibratedAt": "2026-11-01T00:00:00.000Z"
        }
      }
    },
    "google/gemini-3.1-pro": {
      "modelId": "google/gemini-3.1-pro",
      "executionMode": "STREAMING_GENERATIVE",
      "V": 95,
      "creditsPer1kInput": 1.25,
      "creditsPer1kCacheRead": 0.3125,
      "creditsPer1kOutput": 5.00,
      "fallbackModelIds": ["google/gemini-3.8-flash"],
      "offlineCalibration": null
    }
  }
}
```

## 3. Automatic Parameter Derivation Equations and Full Balance Drain Policy (Runtime Derivation & Zero-Dust Drain)

### 3.1. Execution-Mode Automatic Derivation (`Execution-Mode Derivation`)

1. **For Single-Pass Decision Mode (`SINGLE_PASS_DECISION` where `creditsPer1kOutput == 0`):**
   - $L_{\text{allocated}} = 0$ and $\text{Trigger} = 0$.
   - Atomic pre-flight reservation is strictly limited to the **pessimistic input cost only ($\text{Cost}_{\text{input\_pessimistic}}$)**, eliminating any division by zero.
2. **For Closed Discrete Steps and Thinking Decision Models (`DISCRETE_THINKING`):**
   - Exempt from the streaming extension loop; pre-flight reservation is computed as:
     $$\text{Reserved}_{\text{micro}} = \text{Cost}_{\text{input\_pessimistic}} + \left\lceil B_{\text{discrete}} \times \text{creditsPer1kOutput} \times 1,000 \right\rceil$$
   - Immediately upon receiving the structured object from the model, **Immediate Atomic Step Settlement (`Discrete Step Settlement`)** is executed in Redis before `LangGraph` transitions to the next node.
3. **For Extended Generative Streaming Mode (`STREAMING_GENERATIVE` where `creditsPer1kOutput > 0`):**
   - **Computed Operational Chunk Size ($L_{\text{calc}}$):**
     $$L_{\text{calc}} = \max(L_{\min}, V \times T_{\text{chunk}})$$
   - **User Available Output Token Capacity After Covering Inputs ($\text{UserAvailableTokensCapacity}$):**
     $$\text{UserAvailableTokensCapacity} = \left\lfloor \frac{\text{AvailableMicroCredits} - \text{Cost}_{\text{input\_pessimistic}}}{\text{creditsPer1kOutput} \times 1,000} \right\rfloor$$
   - **Actual Allocated Chunk Size After Financial Clamping ($L_{\text{allocated}}$):**
     $$L_{\text{allocated}} = \min(L_{\text{calc}}, \text{UserAvailableTokensCapacity})$$
   - **Extension Trigger Threshold in Remaining Tokens ($\text{Trigger}$):**
     $$\text{Trigger} = V \times T_{\text{runway}}$$

### 3.2. Full Account Zero-Dust Drain Policy (`Zero-Dust Drain Policy`)

1. **Exception to the Minimum Chunk Floor ($L_{\min}$) at Stream Initialization:** If the remaining balance after reserving input costs in `STREAMING_GENERATIVE` mode covers a number of output tokens strictly greater than zero and less than $L_{\min}$ ($0 < \text{UserAvailableTokensCapacity} < L_{\min}$), the $L_{\min}$ constraint is waived as an exception: the entire remaining balance is reserved to generate exactly $\text{UserAvailableTokensCapacity}$ tokens, after which the stream closes cleanly with a balance of **exactly zero**.
2. **Mid-Stream Terminal Micro-Extension Slice (`Mid-Stream Terminal Drain`):** If an active stream reaches the extension threshold ($\text{Trigger}$) and the remaining account balance in Redis is less than the cost of a full $L_{\text{calc}}$ slice but strictly greater than zero, the entire remaining balance is reserved as a terminal micro-extension slice until the last financially covered token is consumed.

### 3.3. Native Pre-Node Gate Wrapper (`withMeteredNodeGate` in `src/lib/metering/node-gate.ts`)

> **Implemented in Phase 3 (`v0.26.0`), Hardened in Phase 4 (`v0.27.0`) & Phase 1 (`v0.30.0`) per [ADR-009](./adrs/adr_009_native_graph_orchestration_engine.md), [SRS-01](../specs/srs_01_agent_orchestration_decision_graph_and_weight_engine.md), and [SRS-04](../specs/srs_04_multi_provider_ai_gateway_and_wallet_metering.md):** `withMeteredNodeGate(nodeName, modelId, nodeFn, options)` accepts the native `(state: Readonly<AgentGraphState>, ctx: AgentRuntimeContext) => Promise<NodeExecutionResult>` signature with zero `@langchain/*` imports. When `options.isSystem2Node === true`, it dynamically resolves the user's selected model from `ctx.selectedSystem2ModelId || modelId`.

1. **Deterministic Step Idempotency Key (`stepAttempt` Preserved):**
   $$\text{StepKey} = \text{SHA256}(\text{threadId} : \text{checkpointId} : \text{nodeName} : \text{stepAttempt})$$
   where `stepAttempt = options?.stepAttempt ?? ctx.currentStepIndex ?? 1`.
2. **Pre-Execution Idempotency & Flush-First Hydration:** Checks `credit:step_done:${stepKey}` before invocation (and handles concurrent `ALREADY_DONE` returns from Lua), then warms `credit:wallet:${userId}` via `ensureWalletLoadedFlushFirst`.
3. **Pessimistic Input Extraction:** `extractPessimisticInputTokens` sums prompt text, conversation messages, `search_report` (`evidenceItems`, `inspectedPaths`), and active `master_ledger` entries (`!supersededByDecisionId`).
4. **Native Financial Interrupt & Error Rollback:** When balance is insufficient, returns `{ status: "INTERRUPTED", interruptReason: "INSUFFICIENT_CREDITS", stateDelta: {}, interruptPayload }`. When `nodeFn` throws, `withMeteredNodeGate` executes `executeSettleOperation` with `STATUS: "ABORTED"`, `actualTotalCostMicro: 0`, `deltaMicro: "0"`, and **`writeStepDone: false`** so failed attempts never poison `credit:step_done:${stepKey}`.
5. **Post-Execution Billing & Settlement:** Bills against `usage?.executedModelId ?? effectiveModelId` (charging `outputTokens` once inclusive of `reasoningTokens`, gating `cachedInputTokens` on `creditsPer1kCacheRead !== null`, settling zero usage as `0n`, and recording signed `deltaMicro = -BigInt(actualCostMicro)`).

## 4. Atomic Pre-Flight Reservation and In-Flight Stream Governance (`Pre-Flight Reservation & In-Flight StreamGovernor`)

```mermaid
sequenceDiagram
    autonumber
    participant Client as Browser (SSE Client)
    participant Gov as Stream Governor (StreamGovernor)
    participant Redis as Upstash Redis (Lua Atomic)
    participant LLM as Model Provider (AI SDK / Decisions)
    participant PG as PostgreSQL (via scheduleAfterResponse())

    Client->>Gov: Initiate step or stream (Request + targetFileIds)
    Gov->>Gov: Compute pessimistic input estimate (Tokenizer + 15% Safety Margin)
    Gov->>Redis: Execute reserve_or_extend.lua (Fail-Closed Gate)
    alt Insufficient credits or Redis unreachable
        Redis-->>Gov: INSUFFICIENT_CREDITS or 503
        Gov-->>Client: Safe pause notification (Interrupt / 503)
    else Sufficient credits
        Redis-->>Gov: Reservation succeeded (Lease TTL = 120s, L_allocated, Trigger)
        Gov->>LLM: Open model connection (with AbortController)
        loop On each streaming delta chunk (text-delta / reasoning-delta)
            LLM-->>Gov: New token chunk
            Gov->>Gov: Increment cumulative counter and check (Remaining <= Trigger)
            opt Extension threshold reached (Runway = 3,000ms)
                Gov-)Redis: Non-blocking extension request (Async Lua Extension)
            end
            opt Slice 100% exhausted before Redis response arrives
                Gov->>Gov: Engage local hold gate (Hold Output <= 500ms)
                alt Extension failed or 500ms elapsed
                    Gov->>LLM: AbortController.abort() immediately
                    Gov-->>Client: Close stream at last financially covered token
                end
            end
            Gov-->>Client: Forward financially covered chunk
        end
        Gov->>Redis: Execute settle_operation.lua (refund surplus + HSET pending_settlements)
        Gov-->>Client: Close stream response (Done Frame)
        Gov-)PG: Execute asynchronous scheduleAfterResponse() (INSERT ON CONFLICT DO NOTHING + HDEL)
    end
```

### 4.1. Server-Side Pessimistic Pre-Estimation (`Server-Side Pessimistic Estimation`)

- **Lightweight Text Tokenizer:** Input token counts are computed server-side using a lightweight TypeScript tokenizer (`js-tiktoken` without heavy WASM binaries) with a **fixed algebraic safety margin ($+15\%$)** added to cover multilingual and code tokenization variances across providers.
- **Pessimistic Input Pricing:** Input tokens are reserved up front at the full base input rate (`creditsPer1kInput`); when actual `usageMetadata` arrives from the provider (whether in the initial frame for Anthropic or the final frame for Gemini/OpenAI), the actual cache read rate (`creditsPer1kCacheRead`) is applied and the surplus is refunded immediately to the user's Redis wallet.
- **Fail-Closed Credit Gate (`Fail-Closed Credit Gate`):** If Upstash Redis is unreachable, the request is rejected immediately with `503 Service Unavailable`; fail-open execution (`Fail-Open`) is strictly prohibited.

### 4.2. Local Hold Gate and Hard Abort Timeout (`500ms Local Hold & Hard Abort`)

If the reserved token slice is $100\%$ consumed during streaming before the Redis extension confirmation returns:

1. `StreamGovernor` temporarily holds incoming delta chunks in server memory without forwarding them to the client browser.
2. It waits up to a maximum of **$500$ milliseconds** for the Redis extension response to arrive.
3. If the $500\text{ ms}$ timeout elapses or the extension is rejected due to credit exhaustion, the server immediately fires **`AbortController.abort()`** to sever the network connection with the external provider and halt GPU billing, then settles the operation at the exact last financially covered token.

## 5. Bifurcated Settlement Engine and Race-Free Cold Start Protocol (Bifurcated Settlement & Cold Start)

> **Phase 1 Standardization (`ELIXENT_EXECUTION_PLAN.md` / [SRS-04](../specs/srs_04_multi_provider_ai_gateway_and_wallet_metering.md)):** All Redis metering, calibration-drift, and AI gateway keys are centralized in `REDIS_KEYS` (`src/lib/metering/constants.ts`): `credit:wallet:${userId}`, `credit:lease:${operationId}`, `credit:step_done:${stepKey}`, `credit:pending_settlements:${userId}`, `credit:dirty_wallets`, `calibration:drift:*`, and `ai:*`. `SETTLE_OPERATION_LUA` enforces wallet `EXISTS` guards (returning `cjson.null` + `walletWarm: false` on cold wallets without creating phantom zero-balance keys), tracks `overrunDebitedMicro`, and gates `credit:step_done:${stepKey}` writes via `ARGV[5]` (`writeStepDone`, `false` on `ABORTED` rollbacks).

### 5.1. Atomic Settlement and Asynchronous Draining via `scheduleAfterResponse()` (`Non-Blocking Durability`)

1. **In Redis (`settle_operation.lua`):** Upon completion of a step or stream (or upon `ABORTED` rollback), `SETTLE_OPERATION_LUA` atomically computes surplus refund (`math.max(0, totalReserved - actualCost)`) or capped overrun debit (`overrunDebitedMicro`), updates `credit:wallet:${userId}` with `EXPIRE 86400` only if warm (`EXISTS == 1`), writes the settlement payload stamped with `created_at_ms` and signed `deltaMicro` into `credit:pending_settlements:${userId}`, adds the user to `credit:dirty_wallets`, and conditionally stamps `credit:step_done:${stepKey}` when `writeStepDone == 1`.
2. **In `scheduleAfterResponse()`:** Immediately after closing the stream response to the user, the `scheduleAfterResponse()` callback pulls pending records from `credit:pending_settlements:${userId}` and commits them to PostgreSQL in a single idempotent transaction:
   `INSERT INTO credit_ledger_transactions ... ON CONFLICT (operation_id) DO NOTHING`
   deducting the net newly inserted amounts from `users.credit_balance_micro`, and then removes the committed keys from Redis via `HDEL`.
3. **The $30$-Second Grace Guard in the Cron Job (`/api/cron/expire-reservations`):** The periodic Cron job cleans up expired orphan reservations (`TTL = 120s`) and drains pending records in `credit:pending_settlements:${userId}` whose `created_at_ms` timestamp is **older than $30,000\text{ ms}$** only, preventing any race condition with an active `scheduleAfterResponse()` callback.

### 5.2. Race-Free Flush-First Cold Start Protocol (`Flush-First Cold Start Protocol`)

When a request arrives for a user whose wallet key `credit:wallet:${userId}` is absent from Redis (due to `TTL` expiration or a cold start):

- **It is strictly prohibited** to read the balance from PostgreSQL and manually subtract `credit:pending_settlements` in memory (because a concurrent `scheduleAfterResponse()` callback may have just deducted the amount from PostgreSQL without having executed `HDEL` yet, which would cause a double deduction).
- **Mandatory Rule (`Flush-First`):** The cold-start routine first checks `HLEN credit:pending_settlements:${userId}`; if pending records exist, **it flushes them to PostgreSQL first (`INSERT ... ON CONFLICT DO NOTHING` + `HDEL`)**, and only then reads the updated, authoritative `users.credit_balance_micro` from PostgreSQL and populates Redis via `SETNX credit:wallet:${userId}`.

### 5.3. Webhook Dual-Write Protocol for Stripe Top-Up Events (`Webhook Dual-Write Protocol`)

When a payment or subscription renewal event is received in `src/server/routes/stripe.routes.ts` (mounted at `/api/stripe/webhook`):

1. `users.credit_balance_micro` is updated and the event is recorded in `subscription_events` and `credit_ledger_transactions` inside a PostgreSQL transaction first.
2. A Redis Lua script (`stripe_dual_write.lua`) is invoked to increment `credit:wallet:${userId}` by the top-up amount via `INCRBY` **only if the key currently exists in memory (`EXISTS == 1`)**; otherwise, it is left to be hydrated via the `Flush-First Cold Start` protocol on the next user request.

### 5.4. Client Credit Balance Views (`Dashboard & Account Pages`)

In Phase 11, user-facing quota displays were migrated from legacy word-count metrics to the server-authoritative micro-credit architecture:

- **Dashboard (`src/client/routes/dashboard-page.tsx`):** Calls `getCreditBalance()` from `@/client/rpc-client` (`GET /api/rpc/billing/credit-balance`, backed server-side by `getEffectiveUserCreditBalance(user.id)` in `src/server/services/ai-settlement-service.ts`, which reconciles `users.creditBalanceMicro` with unflushed signed `deltaMicro` records in `credit:pending_settlements:${userId}` and clamps `>= 0n`) to fetch the live `creditBalanceMicro` as a decimal string converted to `bigint` and displays available credits alongside a percentage progress bar derived from `TIER_LIMITS[tier].creditsDisplay`.
- **Account (`src/client/routes/account-page.tsx`):** Fetches the live micro-credit balance via `getCreditBalance()` from `@/client/rpc-client` (`GET /api/rpc/billing/credit-balance`), replacing legacy `getRemainingQuota` word counters with tier breakdown and direct Stripe top-up / upgrade actions.

## 6. Standard Verification and Acceptance Criteria (Verification & Acceptance Criteria)

| Criterion ID | Verification Test Scenario | Expected Deterministic Passing Behavior |
| :--- | :--- | :--- |
| **`MTR-01`** | Invoke a single-pass decision model (`Jev 1.13` / `MS-Decision-1` where `creditsPer1kOutput = 0`). | Reserves input cost only ($L_{\text{allocated}} = 0, \text{Trigger} = 0$) with zero division-by-zero errors and settles the step atomically. |
| **`MTR-02`** | Dispatch $10$ concurrent requests for an account holding enough balance for only $3$ requests. | Accepts exactly $3$ requests and rejects the remaining $7$ immediately while maintaining Redis and PostgreSQL balances $\ge 0$ at all times. |
| **`MTR-03`** | Disable Upstash Redis connectivity while sending a request to `/api/agent/stream`. | Enforces `Fail-Closed` policy and returns `503 Service Unavailable` immediately without invoking any external model. |
| **`MTR-04`** | Account holds balance covering inputs plus $80$ output tokens only ($< L_{\min}$). | Opens the stream under the exception policy (`Zero-Dust Drain`), generates exactly $80$ tokens, and closes cleanly with $0$ micro-credits remaining. |
| **`MTR-05`** | Balance runs out after `search_synthesizer_node` and before `decision_scorer_node`, followed by balance top-up and `Command({ resume })`. | Agent pauses via `interrupt('INSUFFICIENT_CREDITS')` before invoking the decision model; upon resume, the node executes and is billed exactly once (`StepKey`). |
| **`MTR-06`** | Key `credit:wallet:${userId}` expires from Redis while an unsettled record exists in `credit:pending_settlements:${userId}`. | `Flush-First Cold Start` flushes the pending record to PostgreSQL first with `ON CONFLICT DO NOTHING` and then reads the net balance without double deduction. |

---

## 7. Implementation Artifacts & Phase Closure References

- **Implementation Modules:**
  - `src/lib/metering/cold-start.ts` — `ensureWalletLoadedFlushFirst`
  - `src/lib/metering/stream-governor.ts` — `StreamGovernor` (`initializeLease`, 500ms Local Hold & Abort)
  - `src/lib/metering/node-gate.ts` — `withMeteredNodeGate` (Higher-Order Metered Node Gate)
  - `src/lib/jev/client.ts` — `computeSystemOneMultiModelCostMicro` (`$0`-output multi-model input/cache-read cost aggregation for `SystemOneProvider`)
  - `src/server/services/ai-settlement-service.ts` — `flushPendingSettlementsToPostgres`, `getUserCreditBalance`, `getEffectiveUserCreditBalance`
  - `src/config/tiers.config.ts` — `creditAllocationMicro` and `creditsDisplay` per tier
  - `src/server/services/billing-service.ts` — `recordCreditTopup`, `executeRedisDualWrite`
  - `src/server/routes/stripe.routes.ts` — Authoritative Stripe webhook handler with dual-write protocol (mounted at `/api/stripe/webhook`)
  - `src/server/routes/cron.routes.ts` — Batch-draining cron job with 30s grace window (mounted at `/api/cron/expire-reservations`)
- **Acceptance & Verification Suites:**
  - `src/test/metering/derivation-and-lua.unit.test.ts` — Token derivation and Redis Lua script unit tests (18 tests)
  - `src/test/metering/cold-start.unit.test.ts` — Flush-First cold start unit tests (13 tests)
  - `src/test/metering/stream-governor.unit.test.ts` — Real-time stream governor unit tests (17 tests)
  - `src/test/metering/node-gate.unit.test.ts` — Metered node gate unit tests (12 tests)
  - `src/test/metering/native-node-gate.test.ts` — Native `(state, ctx)` metered node gate & System 2 dynamic model routing unit tests (10 tests)
  - `src/test/metering/ai-settlement-service.unit.test.ts` — AI settlement service unit tests (21 tests)
  - `src/test/infrastructure/cron-expire-reservations.test.ts` — Cron batch draining tests (10 tests)
  - `src/test/metering/wave1-contracts.unit.test.ts` — Model registry, Lua hardening, `withMeteredNodeGate`, and `getEffectiveUserCreditBalance` contract tests
  - `src/test/metering/lua-hardening-and-balance-reconciliation.test.ts` — `RESERVE_OR_EXTEND_LUA` / `SETTLE_OPERATION_LUA` boundary guards, `stepAttempt` loop metering, post-stream single-flight flush, and signed `deltaMicro` balance reconciliation tests (Phase 7)
  - `src/test/ai/ai-wave1-gateway.test.ts` — Multi-provider `resolveLanguageModel`, key cooldown scoping, pre-TTFT stream replay, and acyclic fallback chain tests
  - `src/test/ai/gateway-resilience-v2.test.ts` — Per-`(modelId, keyIndex)` `429` isolation, `ProviderNotConfiguredError` dispatch, circuit-breaker exclusion, pre-TTFT `fullStream` error throw, and acyclic `503` failover billing tests (Phase 7)
  - `src/test/server/billing-service.test.ts` — Billing service and top-up unit tests
  - `src/test/api/stripe-webhook.test.ts` — Stripe webhook and dual-write tests
- **Phase Closure Dossiers:** [`docs/records/closures/elixent-execution/phase-04-flush-first-cold-start-and-settlement.md`](../records/closures/elixent-execution/phase-04-flush-first-cold-start-and-settlement.md), [`docs/records/closures/architectural-stabilization/phase-01-multi-provider-model-registry-ai-gateway-resilience-and-metering-hardening.md`](../records/closures/architectural-stabilization/phase-01-multi-provider-model-registry-ai-gateway-resilience-and-metering-hardening.md), [`docs/records/closures/architectural-stabilization/phase-04-unified-system-one-provider-dual-space-conformal-triage-and-calibration.md`](../records/closures/architectural-stabilization/phase-04-unified-system-one-provider-dual-space-conformal-triage-and-calibration.md), [`docs/records/closures/architectural-stabilization/phase-05-9-plus-1-canonical-nodes-psvg-drift-guard-occ-rebase-and-sse.md`](../records/closures/architectural-stabilization/phase-05-9-plus-1-canonical-nodes-psvg-drift-guard-occ-rebase-and-sse.md), [`docs/records/closures/architectural-stabilization/phase-07-comprehensive-verification-popperian-7-gate-harness-e2e-and-plan-archival.md`](../records/closures/architectural-stabilization/phase-07-comprehensive-verification-popperian-7-gate-harness-e2e-and-plan-archival.md)


/**
 * System-level financial metering and Redis infrastructure constants for Elixent.
 * Denominated in Micro-Credits (1 Credit = 1,000,000 Micro-Credits).
 */

/** Number of micro-credits per 1 display credit (10^6). */
export const MICRO_PER_CREDIT = BigInt(1_000_000);

/** Safety runway window in seconds to absorb network latency before slice exhaustion. */
export const T_RUNWAY_SECONDS = 3;

/** Safety runway window in milliseconds (3,000 ms). */
export const T_RUNWAY_MS = 3_000;

/** Target operational chunk duration in seconds. */
export const T_CHUNK_SECONDS = 10;

/** Standard algebraic minimum chunk floor in tokens. */
export const L_MIN_TOKENS = 500;

/** Pessimistic thinking ceiling for discrete/non-streaming steps in tokens. */
export const B_DISCRETE_DEFAULT_TOKENS = 1500;

/** Multiplier for server-side pessimistic token estimation (+15% safety margin). */
export const PESSIMISTIC_TOKEN_MARGIN = 1.15;

/** Maximum duration in milliseconds to hold local stream output while waiting for Redis extension. */
export const LOCAL_HOLD_TIMEOUT_MS = 500;

/** TTL in seconds for active streaming leases (120s). */
export const LEASE_TTL_SECONDS = 120;

/** TTL in seconds for user balance cache in Redis (24 hours = 86,400s). */
export const WALLET_TTL_SECONDS = 86400;

/** TTL in seconds for LangGraph completed step idempotency receipts (1 hour = 3,600s). */
export const STEP_DONE_TTL_SECONDS = 3600;

/** Maximum grace period in milliseconds for pending settlement records before background sweep. */
export const DIRTY_SETTLEMENT_GRACE_MS = 30_000;

/**
 * Canonical Redis key builder functions.
 */
export const REDIS_KEYS = {
  // Credit Wallet & Metering
  wallet: (userId: string) => `credit:wallet:${userId}`,
  lease: (operationId: string) => `credit:lease:${operationId}`,
  stepDone: (stepKey: string) => `credit:step_done:${stepKey}`,
  pendingSettlements: (userId: string) => `credit:pending_settlements:${userId}`,
  dirtyWallets: () => `credit:dirty_wallets`,

  // Dual-Layer Conformal Drift Monitoring
  calibrationDriftGlobal: (modelId: string) => `calibration:drift:global:${modelId}`,
  calibrationDriftUser: (modelId: string, userId: string) =>
    `calibration:drift:user:${modelId}:${userId}`,

  // AI Gateway Key Rotation & Circuit Breaker
  aiCurrentKeyIndex: () => `ai:current_key_index`,
  aiKeyUsageCount: (keyIndex: number) => `ai:usage_count:${keyIndex}`,
  aiKeyCooldown: (modelId: string, keyIndex: number) => `ai:key_cooldown:${modelId}:${keyIndex}`,
  aiKeyDisabled: (keyIndex: number) => `ai:key_disabled:${keyIndex}`,
  aiCircuitBreaker: (modelId: string) => `ai:circuit_breaker:${modelId}`,
  aiModelFailures: (modelId: string) => `ai:model_failures:${modelId}`,
  aiCircuitProbe: (modelId: string) => `ai:circuit_probe:${modelId}`,
} as const;

/**
 * Converts a micro-credit BigInt balance into a floating-point decimal credit value
 * for UI progress calculations without integer truncation.
 */
export function microCreditsToDecimal(balanceMicro: bigint): number {
  const sign = balanceMicro < BigInt(0) ? -1 : 1;
  const abs = balanceMicro < BigInt(0) ? -balanceMicro : balanceMicro;
  const whole = abs / MICRO_PER_CREDIT;
  const frac = abs % MICRO_PER_CREDIT;
  return sign * (Number(whole) + Number(frac) / 1_000_000);
}

/**
 * Formats a micro-credit BigInt balance into a fixed/bounded decimal string using
 * exact BigInt floor-truncation so displayed credit balances never overstate spendable funds.
 */
export function formatMicroCredits(
  balanceMicro: bigint,
  options?: {
    readonly minFractionDigits?: number;
    readonly maxFractionDigits?: number;
  }
): string {
  const minFrac = Math.max(0, Math.min(6, options?.minFractionDigits ?? 2));
  const maxFrac = Math.max(minFrac, Math.min(6, options?.maxFractionDigits ?? 4));
  const isNegative = balanceMicro < BigInt(0);
  const abs = isNegative ? -balanceMicro : balanceMicro;

  // Floor-truncate at maxFrac decimal places using exact BigInt arithmetic so
  // displayed credit balance never overstates spendable wallet funds.
  const scaleDivisor = BigInt(10 ** (6 - maxFrac));
  const scaledUnits = abs / scaleDivisor;
  const fracScale = BigInt(10 ** maxFrac);
  const displayWhole = scaledUnits / fracScale;
  const rawFrac = (scaledUnits % fracScale).toString().padStart(maxFrac, "0");
  const trimmedFrac = rawFrac.replace(/0+$/, "").padEnd(minFrac, "0");
  const formattedWhole = displayWhole.toLocaleString("en-US");
  const prefix = isNegative && scaledUnits > BigInt(0) ? "-" : "";

  return trimmedFrac.length > 0
    ? `${prefix}${formattedWhole}.${trimmedFrac}`
    : `${prefix}${formattedWhole}`;
}

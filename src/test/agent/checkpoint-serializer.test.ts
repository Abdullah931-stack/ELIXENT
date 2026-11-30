/**
 * Test Suite: Native Encrypted Checkpoint Serializer (`src/core/agent/checkpoint-serializer.ts`)
 *
 * Verifies authenticated AES-256-GCM encryption with HKDF-SHA-256 key derivation for
 * `AgentGraphState` blobs persisted into `agent_checkpoints.encrypted_state_blob`:
 * 1. `isEncryptedCheckpointEnvelope` type guard validation (v1 uncompressed & v2 gzip).
 * 2. Full `AgentGraphState` v2 gzip roundtrip, pre-encryption compression gain & unique 12-byte IVs.
 * 3. Legacy v1 backward read compatibility & fail-closed corrupt gzip stream rejection.
 * 4. Tampering rejection (ciphertext, GCM auth tag, IV, AAD `innerType`, mismatched secret/HKDF).
 * 5. Sacred Zero-Knowledge Regression: active ephemeral vault plaintext leak detection
 *    (`CheckpointVaultLeakError` / `VAULT_PLAINTEXT_LEAK_DETECTED`).
 * 6. Environment key resolution (`CHECKPOINT_ENCRYPTION_KEY`, `AUTH_SECRET`, `NEXTAUTH_SECRET`)
 *    and fail-closed production enforcement.
 */

import crypto from "node:crypto";
import zlib from "node:zlib";
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import {
  encryptAgentGraphState,
  decryptAgentGraphState,
  assertNoVaultPlaintextLeak,
  CheckpointVaultLeakError,
  isEncryptedCheckpointEnvelope,
  type EncryptedCheckpointEnvelope,
  type EncryptedCheckpointEnvelopeV1,
  type EncryptedCheckpointEnvelopeV2,
} from "@/core/agent/checkpoint-serializer";
import {
  createInitialAgentGraphState,
  type AgentGraphState,
} from "@/core/agent/state";
import {
  runWithEphemeralVaultScope,
  storeEphemeralVaultSection,
  zeroOutEphemeralVaultMemory,
} from "@/lib/vault/ephemeral-memory-map";

describe("Native Encrypted Checkpoint Serializer (AES-256-GCM & ZK Leak Guard)", () => {
  const TEST_SECRET = "test-agent-checkpoint-master-key-32bytes!";

  /**
   * Encrypts arbitrary raw payload bytes with the canonical HKDF-SHA-256 + AES-256-GCM
   * parameters so tests can construct authentic v1 legacy envelopes and v2 envelopes
   * wrapping corrupt gzip streams without mocking crypto primitives.
   */
  function buildRawEncryptedFields(
    payload: Buffer,
    secretKey: string = TEST_SECRET,
    innerType: string = "agent_graph_state",
  ): { innerType: string; iv: string; tag: string; ct: string } {
    const derivedKey = Buffer.from(
      crypto.hkdfSync(
        "sha256",
        Buffer.from(secretKey, "utf-8"),
        Buffer.alloc(32, 0),
        "elixent:v1:checkpoint-encryption",
        32,
      ),
    );
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv("aes-256-gcm", derivedKey, iv);
    cipher.setAAD(Buffer.from(`elixent:v1:checkpoint:${innerType}`, "utf-8"));
    const ct = Buffer.concat([cipher.update(payload), cipher.final()]);
    const tag = cipher.getAuthTag();
    return {
      innerType,
      iv: iv.toString("base64"),
      tag: tag.toString("base64"),
      ct: ct.toString("base64"),
    };
  }

  describe("1. Envelope Validation & Type Guard", () => {
    it("returns true for well-formed v1 (uncompressed) and v2 (gzip) envelopes", () => {
      const validV1: EncryptedCheckpointEnvelopeV1 = {
        __elixentEncrypted: true,
        v: 1,
        alg: "AES-256-GCM",
        innerType: "agent_graph_state",
        iv: Buffer.alloc(12, 1).toString("base64"),
        tag: Buffer.alloc(16, 2).toString("base64"),
        ct: Buffer.from("encrypted-payload").toString("base64"),
      };
      const validV2: EncryptedCheckpointEnvelopeV2 = {
        __elixentEncrypted: true,
        v: 2,
        alg: "AES-256-GCM",
        encoding: "gzip",
        innerType: "agent_graph_state",
        iv: Buffer.alloc(12, 3).toString("base64"),
        tag: Buffer.alloc(16, 4).toString("base64"),
        ct: Buffer.from("encrypted-gzip-payload").toString("base64"),
      };

      expect(isEncryptedCheckpointEnvelope(validV1)).toBe(true);
      expect(isEncryptedCheckpointEnvelope(validV2)).toBe(true);
    });

    it.each([
      { label: "null", candidate: null },
      { label: "undefined", candidate: undefined },
      { label: "primitive string", candidate: "string" },
      { label: "primitive number", candidate: 12345 },
      { label: "empty object", candidate: {} },
      {
        label: "__elixentEncrypted false",
        candidate: {
          __elixentEncrypted: false,
          v: 1,
          alg: "AES-256-GCM",
          innerType: "agent_graph_state",
          iv: "iv",
          tag: "tag",
          ct: "ct",
        },
      },
      {
        label: "v: 2 missing encoding: 'gzip'",
        candidate: {
          __elixentEncrypted: true,
          v: 2,
          alg: "AES-256-GCM",
          innerType: "agent_graph_state",
          iv: "iv",
          tag: "tag",
          ct: "ct",
        },
      },
      {
        label: "v: 2 with invalid encoding 'brotli'",
        candidate: {
          __elixentEncrypted: true,
          v: 2,
          alg: "AES-256-GCM",
          encoding: "brotli",
          innerType: "agent_graph_state",
          iv: "iv",
          tag: "tag",
          ct: "ct",
        },
      },
      {
        label: "v: 1 with unexpected encoding 'gzip'",
        candidate: {
          __elixentEncrypted: true,
          v: 1,
          alg: "AES-256-GCM",
          encoding: "gzip",
          innerType: "agent_graph_state",
          iv: "iv",
          tag: "tag",
          ct: "ct",
        },
      },
      {
        label: "unsupported version v: 3",
        candidate: {
          __elixentEncrypted: true,
          v: 3,
          alg: "AES-256-GCM",
          encoding: "gzip",
          innerType: "agent_graph_state",
          iv: "iv",
          tag: "tag",
          ct: "ct",
        },
      },
      {
        label: "unsupported algorithm AES-128-CBC",
        candidate: {
          __elixentEncrypted: true,
          v: 1,
          alg: "AES-128-CBC",
          innerType: "agent_graph_state",
          iv: "iv",
          tag: "tag",
          ct: "ct",
        },
      },
      {
        label: "missing ct field",
        candidate: {
          __elixentEncrypted: true,
          v: 1,
          alg: "AES-256-GCM",
          innerType: "agent_graph_state",
          iv: "iv",
          tag: "tag",
        },
      },
    ])("returns false for invalid candidate: $label", ({ candidate }) => {
      expect(isEncryptedCheckpointEnvelope(candidate)).toBe(false);
    });
  });

  describe("2. AgentGraphState v2 Gzip Roundtrip, Compression Gain & Legacy v1 Compatibility", () => {
    it("emits v2 gzip envelope and roundtrips a populated AgentGraphState without leaking plaintext", () => {
      const sensitivePrompt = "The secret recipe is 42 units of coriander.";
      const state: AgentGraphState = createInitialAgentGraphState({
        classified_intent: "ARCHITECTURAL_MODIFICATION",
        user_request: {
          prompt: sensitivePrompt,
          workspaceId: "ws-crypto-1",
          projectId: "proj-crypto-1",
          turnId: "turn-1",
          targetFileIds: ["doc-alpha.md"],
          permissionMode: "semi_auto",
          selectedSystem2ModelId: "google/gemini-4-argon",
        },
        messages: [
          {
            id: "msg-1",
            role: "user",
            content: "Synthesize section vault_ref://doc-alpha#financial-summary",
            createdAt: "2026-11-20T12:00:00.000Z",
          },
          {
            id: "msg-2",
            role: "assistant",
            content: "Prepared synthesis from pointer dereferencing.",
            createdAt: "2026-11-20T12:00:01.000Z",
          },
        ],
        budget_tracking: { reservedMicro: "9007199254740993", spentMicro: "1500" },
        search_loop_count: 2,
      });

      const blob = encryptAgentGraphState(state, { secretKey: TEST_SECRET });
      expect(Buffer.isBuffer(blob)).toBe(true);

      const wireJson = blob.toString("utf-8");
      expect(wireJson).not.toContain(sensitivePrompt);
      expect(wireJson).not.toContain("Prepared synthesis");

      const envelope = JSON.parse(wireJson) as EncryptedCheckpointEnvelopeV2;
      expect(isEncryptedCheckpointEnvelope(envelope)).toBe(true);
      expect(envelope.v).toBe(2);
      expect(envelope.encoding).toBe("gzip");
      expect(envelope.alg).toBe("AES-256-GCM");
      expect(envelope.innerType).toBe("agent_graph_state");
      expect(Buffer.from(envelope.iv, "base64")).toHaveLength(12);
      expect(Buffer.from(envelope.tag, "base64")).toHaveLength(16);
      expect(Buffer.from(envelope.ct, "base64").length).toBeGreaterThan(0);

      const restored = decryptAgentGraphState(blob, { secretKey: TEST_SECRET });
      expect(restored).toEqual(state);
    });

    it("compresses repetitive state payloads via gzip strictly prior to AES-256-GCM encryption", () => {
      const repetitiveEvidence = Array.from({ length: 40 }, (_, idx) => ({
        fileId: "docs/architecture/decision-ledger.md",
        headingSlug: `section-invariant-${idx}`,
        breadcrumb: ["Architecture", "ATMS", "Persistence", `Invariant ${idx}`],
        textExcerpt:
          "Deterministic ATMS persistence invariant requiring zero-knowledge encryption, " +
          "optimistic concurrency control, and idempotent checkpoint serialization across turns.",
        evidenceKind: "section_body" as const,
        ownBodyHash: "abcdef0123456789abcdef0123456789",
      }));

      const largeState = createInitialAgentGraphState({
        classified_intent: "ARCHITECTURAL_MODIFICATION",
        search_report: {
          evidenceItems: repetitiveEvidence,
          inspectedPaths: repetitiveEvidence.map(
            (item) => `${item.fileId}#${item.headingSlug}`,
          ),
          summary: "Repetitive multi-section discovery report for compression verification.",
        },
      });

      const rawJsonBytes = Buffer.byteLength(JSON.stringify(largeState), "utf-8");
      const blob = encryptAgentGraphState(largeState, { secretKey: TEST_SECRET });
      const envelope = JSON.parse(blob.toString("utf-8")) as EncryptedCheckpointEnvelopeV2;
      const ciphertextBytes = Buffer.from(envelope.ct, "base64").length;

      // Pre-encryption gzip must yield dramatic size reduction on repetitive state JSON
      expect(envelope.v).toBe(2);
      expect(envelope.encoding).toBe("gzip");
      expect(ciphertextBytes).toBeLessThan(rawJsonBytes * 0.3);
      expect(blob.length).toBeLessThan(rawJsonBytes * 0.5);

      // Verify decrypted raw stream starts with gzip magic bytes (0x1f 0x8b) and gunzips to exact JSON
      const derivedKey = Buffer.from(
        crypto.hkdfSync(
          "sha256",
          Buffer.from(TEST_SECRET, "utf-8"),
          Buffer.alloc(32, 0),
          "elixent:v1:checkpoint-encryption",
          32,
        ),
      );
      const decipher = crypto.createDecipheriv(
        "aes-256-gcm",
        derivedKey,
        Buffer.from(envelope.iv, "base64"),
      );
      decipher.setAAD(Buffer.from(`elixent:v1:checkpoint:${envelope.innerType}`, "utf-8"));
      decipher.setAuthTag(Buffer.from(envelope.tag, "base64"));
      const decryptedRaw = Buffer.concat([
        decipher.update(Buffer.from(envelope.ct, "base64")),
        decipher.final(),
      ]);
      expect(decryptedRaw[0]).toBe(0x1f);
      expect(decryptedRaw[1]).toBe(0x8b);
      expect(JSON.parse(zlib.gunzipSync(decryptedRaw).toString("utf-8"))).toEqual(
        largeState,
      );

      // Full public API round-trip fidelity
      expect(decryptAgentGraphState(blob, { secretKey: TEST_SECRET })).toEqual(
        largeState,
      );
    });

    it("maintains full backward read compatibility with legacy v1 uncompressed envelopes", () => {
      const legacyState = createInitialAgentGraphState({
        classified_intent: "WORKSPACE_READ_SEARCH",
        messages: [
          {
            id: "legacy-msg-1",
            role: "user",
            content: "Resume legacy v1 checkpoint seamlessly",
            createdAt: "2026-10-01T08:00:00.000Z",
          },
        ],
        budget_tracking: { reservedMicro: "4200", spentMicro: "900" },
        search_loop_count: 1,
      });

      const rawJsonPayload = Buffer.from(JSON.stringify(legacyState), "utf-8");
      const v1Envelope: EncryptedCheckpointEnvelopeV1 = {
        __elixentEncrypted: true,
        v: 1,
        alg: "AES-256-GCM",
        ...buildRawEncryptedFields(rawJsonPayload, TEST_SECRET),
      };

      expect(isEncryptedCheckpointEnvelope(v1Envelope)).toBe(true);

      const v1Blob = Buffer.from(JSON.stringify(v1Envelope), "utf-8");
      const restored = decryptAgentGraphState(v1Blob, { secretKey: TEST_SECRET });
      expect(restored).toEqual(legacyState);
    });

    it("generates distinct random IVs and ciphertexts for repeated encryption of identical state", () => {
      const state = createInitialAgentGraphState({
        classified_intent: "CHAT_ONLY",
      });

      const blob1 = encryptAgentGraphState(state, { secretKey: TEST_SECRET });
      const blob2 = encryptAgentGraphState(state, { secretKey: TEST_SECRET });

      const env1 = JSON.parse(blob1.toString("utf-8")) as EncryptedCheckpointEnvelope;
      const env2 = JSON.parse(blob2.toString("utf-8")) as EncryptedCheckpointEnvelope;

      expect(env1.iv).not.toBe(env2.iv);
      expect(env1.ct).not.toBe(env2.ct);
    });
  });

  describe("3. Authenticated Cryptography Tampering Rejection", () => {
    it.each([
      {
        label: "ciphertext byte flip",
        mutate: (env: EncryptedCheckpointEnvelope) => {
          const buf = Buffer.from(env.ct, "base64");
          buf[0] ^= 0xff;
          return { ...env, ct: buf.toString("base64") };
        },
        decryptOpts: { secretKey: TEST_SECRET },
      },
      {
        label: "GCM authentication tag byte flip",
        mutate: (env: EncryptedCheckpointEnvelope) => {
          const buf = Buffer.from(env.tag, "base64");
          buf[0] ^= 0xff;
          return { ...env, tag: buf.toString("base64") };
        },
        decryptOpts: { secretKey: TEST_SECRET },
      },
      {
        label: "IV byte flip",
        mutate: (env: EncryptedCheckpointEnvelope) => {
          const buf = Buffer.from(env.iv, "base64");
          buf[0] ^= 0xff;
          return { ...env, iv: buf.toString("base64") };
        },
        decryptOpts: { secretKey: TEST_SECRET },
      },
      {
        label: "AAD innerType tampering",
        mutate: (env: EncryptedCheckpointEnvelope) => ({
          ...env,
          innerType: "tampered_inner_type",
        }),
        decryptOpts: { secretKey: TEST_SECRET },
      },
      {
        label: "mismatched master secret key",
        mutate: (env: EncryptedCheckpointEnvelope) => env,
        decryptOpts: { secretKey: "key-bravo-32-bytes-long-string!!" },
      },
      {
        label: "mismatched HKDF info context",
        mutate: (env: EncryptedCheckpointEnvelope) => env,
        decryptOpts: { secretKey: TEST_SECRET, hkdfInfo: "custom-info-v2" },
      },
      {
        label: "mismatched HKDF salt",
        mutate: (env: EncryptedCheckpointEnvelope) => env,
        decryptOpts: { secretKey: TEST_SECRET, hkdfSalt: Buffer.alloc(32, 9) },
      },
    ])("rejects decryption on $label", ({ mutate, decryptOpts }) => {
      const state = createInitialAgentGraphState({ classified_intent: "CHAT_ONLY" });
      const blob = encryptAgentGraphState(state, { secretKey: TEST_SECRET });
      const envelope = JSON.parse(blob.toString("utf-8")) as EncryptedCheckpointEnvelope;
      const tampered = Buffer.from(JSON.stringify(mutate(envelope)), "utf-8");

      expect(() => decryptAgentGraphState(tampered, decryptOpts)).toThrow();
    });

    it("rejects non-envelope JSON, invalid version/encoding envelopes, and malformed buffers in decryptAgentGraphState", () => {
      const state = createInitialAgentGraphState({ classified_intent: "CHAT_ONLY" });
      const validV2 = JSON.parse(
        encryptAgentGraphState(state, { secretKey: TEST_SECRET }).toString("utf-8"),
      ) as EncryptedCheckpointEnvelopeV2;

      const invalidBlobs: Array<{ label: string; payload: string }> = [
        { label: "non-envelope object", payload: JSON.stringify({ plain: true }) },
        {
          label: "v2 missing encoding",
          payload: JSON.stringify({
            __elixentEncrypted: true,
            v: 2,
            alg: "AES-256-GCM",
            innerType: validV2.innerType,
            iv: validV2.iv,
            tag: validV2.tag,
            ct: validV2.ct,
          }),
        },
        {
          label: "v1 with unexpected encoding",
          payload: JSON.stringify({ ...validV2, v: 1, encoding: "gzip" }),
        },
        {
          label: "unsupported v3",
          payload: JSON.stringify({ ...validV2, v: 3 }),
        },
      ];

      for (const { payload } of invalidBlobs) {
        expect(() =>
          decryptAgentGraphState(Buffer.from(payload, "utf-8"), {
            secretKey: TEST_SECRET,
          }),
        ).toThrow(/Invalid encrypted checkpoint envelope format/);
      }

      const invalidJson = Buffer.from("{not-valid-json", "utf-8");
      expect(() =>
        decryptAgentGraphState(invalidJson, { secretKey: TEST_SECRET }),
      ).toThrow();
    });

    it("fails closed when a valid AES-256-GCM v2 envelope contains a corrupt gzip stream", () => {
      const corruptGzipBytes = Buffer.from("definitely-not-a-valid-gzip-payload", "utf-8");
      const corruptV2Envelope: EncryptedCheckpointEnvelopeV2 = {
        __elixentEncrypted: true,
        v: 2,
        alg: "AES-256-GCM",
        encoding: "gzip",
        ...buildRawEncryptedFields(corruptGzipBytes, TEST_SECRET),
      };

      const blob = Buffer.from(JSON.stringify(corruptV2Envelope), "utf-8");
      expect(() =>
        decryptAgentGraphState(blob, { secretKey: TEST_SECRET }),
      ).toThrow(/Failed to decompress v2 encrypted checkpoint payload/);
    });

    it("fails closed when legacy v1 envelope GCM tag or AAD is tampered", () => {
      const legacyState = createInitialAgentGraphState({ classified_intent: "CHAT_ONLY" });
      const v1Envelope: EncryptedCheckpointEnvelopeV1 = {
        __elixentEncrypted: true,
        v: 1,
        alg: "AES-256-GCM",
        ...buildRawEncryptedFields(
          Buffer.from(JSON.stringify(legacyState), "utf-8"),
          TEST_SECRET,
        ),
      };

      const tamperedTag = Buffer.from(v1Envelope.tag, "base64");
      tamperedTag[0] ^= 0xff;
      const badTagBlob = Buffer.from(
        JSON.stringify({ ...v1Envelope, tag: tamperedTag.toString("base64") }),
        "utf-8",
      );
      expect(() =>
        decryptAgentGraphState(badTagBlob, { secretKey: TEST_SECRET }),
      ).toThrow();

      const badAadBlob = Buffer.from(
        JSON.stringify({ ...v1Envelope, innerType: "forged_v1_type" }),
        "utf-8",
      );
      expect(() =>
        decryptAgentGraphState(badAadBlob, { secretKey: TEST_SECRET }),
      ).toThrow();
    });
  });

  describe("4. Sacred Zero-Knowledge Regression: Active Vault Plaintext Leak Guard", () => {
    it("permits checkpoints containing canonical vault_ref:// pointers while active secrets exist", async () => {
      await runWithEphemeralVaultScope(async () => {
        const ptr = storeEphemeralVaultSection(
          "doc-medical",
          "oncology-findings",
          "CRITICAL_BIOPSY_DIAGNOSIS_CONFIDENTIAL_123",
        );

        const safeState = createInitialAgentGraphState({
          messages: [
            {
              id: "msg-safe",
              role: "user",
              content: `Please review section ${ptr}`,
              createdAt: "2026-11-20T12:00:00.000Z",
            },
          ],
        });

        const blob = encryptAgentGraphState(safeState, { secretKey: TEST_SECRET });
        const restored = decryptAgentGraphState(blob, { secretKey: TEST_SECRET });
        expect(restored.messages[0].content).toBe(`Please review section ${ptr}`);
      });
    });

    it("throws CheckpointVaultLeakError (VAULT_PLAINTEXT_LEAK_DETECTED) when raw active vault plaintext leaks into state", async () => {
      await runWithEphemeralVaultScope(async () => {
        const rawSecret = "UNRELEASED_FINANCIAL_EARNINGS_LEAK_TARGET";
        storeEphemeralVaultSection("doc-finance", "q3-numbers", rawSecret);

        const leakyState = createInitialAgentGraphState({
          messages: [
            {
              id: "msg-leak",
              role: "assistant",
              content: `Here are the unreleased numbers: ${rawSecret}`,
              createdAt: "2026-11-20T12:00:00.000Z",
            },
          ],
        });

        try {
          encryptAgentGraphState(leakyState, { secretKey: TEST_SECRET });
          expect.fail("Expected CheckpointVaultLeakError to be thrown");
        } catch (err) {
          expect(err).toBeInstanceOf(CheckpointVaultLeakError);
          const leakErr = err as CheckpointVaultLeakError;
          expect(leakErr.name).toBe("CheckpointVaultLeakError");
          expect(leakErr.code).toBe("VAULT_PLAINTEXT_LEAK_DETECTED");
        }
      });
    });

    it("detects leaked plaintext when surrounded by whitespace or JSON-escaped", async () => {
      await runWithEphemeralVaultScope(async () => {
        const trimmedSecret = "SECRET_TOKEN_WITH_WHITESPACE";
        storeEphemeralVaultSection("doc-auth", "token", `   ${trimmedSecret}   `);
        expect(() =>
          assertNoVaultPlaintextLeak(JSON.stringify({ token: trimmedSecret })),
        ).toThrow(CheckpointVaultLeakError);

        const escapedSecret = 'SECRET_WITH_"QUOTES"_AND_\\SLASHES';
        storeEphemeralVaultSection("doc-esc", "sec", escapedSecret);
        const leakyEscaped = createInitialAgentGraphState({
          messages: [
            {
              id: "msg-esc",
              role: "assistant",
              content: escapedSecret,
              createdAt: "2026-11-20T12:00:00.000Z",
            },
          ],
        });
        expect(() =>
          encryptAgentGraphState(leakyEscaped, { secretKey: TEST_SECRET }),
        ).toThrow(CheckpointVaultLeakError);
      });
    });

    it("does not falsely trigger leak detection on short strings (< 4 chars)", async () => {
      await runWithEphemeralVaultScope(async () => {
        storeEphemeralVaultSection("doc-short", "sec", "abc");

        const stateWithShort = createInitialAgentGraphState({
          messages: [
            {
              id: "msg-short",
              role: "user",
              content: "abc is a normal prefix",
              createdAt: "2026-11-20T12:00:00.000Z",
            },
          ],
        });

        const blob = encryptAgentGraphState(stateWithShort, { secretKey: TEST_SECRET });
        expect(decryptAgentGraphState(blob, { secretKey: TEST_SECRET })).toEqual(
          stateWithShort,
        );
      });
    });

    it("triggers CheckpointVaultLeakError at the exact 4-character boundary inside nested state channels prior to gzip", async () => {
      await runWithEphemeralVaultScope(async () => {
        storeEphemeralVaultSection("doc-boundary", "pin", "9Z4X");

        const leakyNestedState = createInitialAgentGraphState({
          search_report: {
            evidenceItems: [
              {
                fileId: "doc-boundary",
                headingSlug: "pin",
                breadcrumb: ["Root", "Pin"],
                textExcerpt: "Leaked exact 4-char token: 9Z4X",
                evidenceKind: "section_body",
              },
            ],
            inspectedPaths: ["doc-boundary#pin"],
            summary: "Summary",
          },
        });

        expect(() =>
          encryptAgentGraphState(leakyNestedState, { secretKey: TEST_SECRET }),
        ).toThrow(CheckpointVaultLeakError);
      });
    });

    it("succeeds cleanly once ephemeral vault memory is zeroed out", async () => {
      const rawSecret = "TRANSIENT_ACTIVE_SECRET_WIPED_CLEAN";

      await runWithEphemeralVaultScope(async () => {
        storeEphemeralVaultSection("doc-wipe", "sec", rawSecret);

        const state = createInitialAgentGraphState({
          messages: [
            {
              id: "msg-wipe",
              role: "user",
              content: rawSecret,
              createdAt: "2026-11-20T12:00:00.000Z",
            },
          ],
        });

        expect(() =>
          encryptAgentGraphState(state, { secretKey: TEST_SECRET }),
        ).toThrow(CheckpointVaultLeakError);

        zeroOutEphemeralVaultMemory();

        const blob = encryptAgentGraphState(state, { secretKey: TEST_SECRET });
        expect(decryptAgentGraphState(blob, { secretKey: TEST_SECRET })).toEqual(state);
      });
    });
  });

  describe("5. Environment Configuration & Production Key Enforcement", () => {
    const originalEnv = { ...process.env };

    beforeEach(() => {
      process.env = { ...originalEnv };
    });

    afterEach(() => {
      process.env = originalEnv;
    });

    it("throws a security violation in production when no encryption key env var is configured", () => {
      (process.env as Record<string, string | undefined>).NODE_ENV = "production";
      delete process.env.CHECKPOINT_ENCRYPTION_KEY;
      delete process.env.AUTH_SECRET;
      delete process.env.NEXTAUTH_SECRET;

      expect(() =>
        encryptAgentGraphState(createInitialAgentGraphState()),
      ).toThrow(
        /Security Violation: Missing checkpoint encryption key in production environment/,
      );
    });

    it.each([
      { envKey: "CHECKPOINT_ENCRYPTION_KEY", value: "env-checkpoint-key-1234567890123456" },
      { envKey: "AUTH_SECRET", value: "env-auth-secret-fallback-1234567890" },
      { envKey: "NEXTAUTH_SECRET", value: "env-nextauth-secret-fallback-123456" },
    ])("derives encryption key from $envKey when explicit secretKey is omitted", ({ envKey, value }) => {
      delete process.env.CHECKPOINT_ENCRYPTION_KEY;
      delete process.env.AUTH_SECRET;
      delete process.env.NEXTAUTH_SECRET;
      process.env[envKey] = value;

      const state = createInitialAgentGraphState({
        classified_intent: "WORKSPACE_READ_SEARCH",
      });
      const blob = encryptAgentGraphState(state);
      expect(decryptAgentGraphState(blob)).toEqual(state);
    });
  });
});

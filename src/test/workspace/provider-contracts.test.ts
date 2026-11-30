/**
 * Contract Verification Suite: IWorkspaceProvider & Domain Errors (provider.ts)
 *
 * Verifies Wave 2.1 cross-module contract invariants without binding to
 * CloudPostgresWorkspaceProvider (which is updated in Wave 2.3):
 * 1. Single SSOT re-export of canonical `DecisionLedgerDocument` from `@/core/agent/atms/dag`.
 * 2. `SectionReadResult` carries `ownBodyHash` & `sectionHash` aligned with `HeadingNode`.
 * 3. `DecisionLedgerReadResult` and `IWorkspaceProvider.readDecisionLedger` / `writeDecisionLedger`
 *    OCC token signatures (`version`, `etag`, `expectedVersion`, `expectedEtag`).
 * 4. Workspace domain error status codes, machine codes, and prototype chains.
 */

import { describe, it, expect, expectTypeOf } from "vitest";
import type { DecisionLedgerDocument as DagDecisionLedgerDocument } from "@/core/agent/atms/dag";
import type { HeadingNode } from "@/core/ast/heading-slicer";
import {
  type DecisionLedgerDocument as ProviderDecisionLedgerDocument,
  type DecisionLedgerReadResult,
  type SectionReadResult,
  type IWorkspaceProvider,
  VaultAIAccessDeniedError,
  WorkspaceFileAccessDeniedError,
  WorkspaceSectionNotFoundError,
  EncryptedPayloadMissingError,
  CrossWorkspaceAccessForbiddenError,
  DecisionLedgerConflictError,
} from "@/core/workspace/provider";

describe("Workspace Provider Contracts (provider.ts)", () => {
  it("re-exports canonical DecisionLedgerDocument from atms/dag as single SSOT", () => {
    expectTypeOf<ProviderDecisionLedgerDocument>().toEqualTypeOf<DagDecisionLedgerDocument>();
  });

  it("exposes ownBodyHash and sectionHash on SectionReadResult matching HeadingNode hash types", () => {
    expectTypeOf<SectionReadResult["ownBodyHash"]>().toEqualTypeOf<HeadingNode["ownBodyHash"]>();
    expectTypeOf<SectionReadResult["sectionHash"]>().toEqualTypeOf<HeadingNode["contentHash"]>();
  });

  it("defines DecisionLedgerReadResult and OCC read/write signatures on IWorkspaceProvider", () => {
    expectTypeOf<DecisionLedgerReadResult>().toEqualTypeOf<{
      readonly document: DagDecisionLedgerDocument;
      readonly version: number;
      readonly etag: string;
    }>();

    expectTypeOf<IWorkspaceProvider["readDecisionLedger"]>().returns.toEqualTypeOf<
      Promise<DecisionLedgerReadResult>
    >();

    expectTypeOf<IWorkspaceProvider["writeDecisionLedger"]>().parameters.toEqualTypeOf<
      [
        document: DagDecisionLedgerDocument,
        options?: { expectedVersion?: number; expectedEtag?: string },
      ]
    >();

    expectTypeOf<IWorkspaceProvider["writeDecisionLedger"]>().returns.toEqualTypeOf<
      Promise<{ etag: string; version: number }>
    >();
  });

  it.each([
    [DecisionLedgerConflictError, 409, "DECISION_LEDGER_CONFLICT", "DecisionLedgerConflictError"],
    [VaultAIAccessDeniedError, 403, "VAULT_AI_ACCESS_DENIED", "VaultAIAccessDeniedError"],
    [WorkspaceFileAccessDeniedError, 404, "WORKSPACE_FILE_ACCESS_DENIED", "WorkspaceFileAccessDeniedError"],
    [WorkspaceSectionNotFoundError, 404, "WORKSPACE_SECTION_NOT_FOUND", "WorkspaceSectionNotFoundError"],
    [EncryptedPayloadMissingError, 400, "ENCRYPTED_PAYLOAD_MISSING", "EncryptedPayloadMissingError"],
    [CrossWorkspaceAccessForbiddenError, 403, "CROSS_WORKSPACE_ACCESS_FORBIDDEN", "CrossWorkspaceAccessForbiddenError"],
  ])(
    "%s preserves HTTP status %i, code %s, and prototype chain",
    (ErrorClass, expectedStatus, expectedCode, expectedName) => {
      const err = new ErrorClass("custom reason");
      expect(err).toBeInstanceOf(Error);
      expect(err).toBeInstanceOf(ErrorClass);
      expect(err.status).toBe(expectedStatus);
      expect(err.code).toBe(expectedCode);
      expect(err.name).toBe(expectedName);
      expect(err.message).toBe("custom reason");
    }
  );
});

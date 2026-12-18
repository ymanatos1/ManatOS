import type { CompiledExpression, ExpressionEvaluationCaller } from '@manatos/shared/modern';
import type { UiEntryRecordExpressionContext } from './EntryMetadata.js';

/** Only the facts Entry's historical change observer reads from a notification. */
export interface UiEntryContextChange {
  readonly revision: number;
  readonly paths: readonly string[];
  readonly originPath: string | null;
}

/** Optional policy evaluation. The native Entry evaluates records directly. */
export interface UiEntryPolicyEvaluator {
  evaluateCompiledExpression(
    compiled: CompiledExpression,
    currentCtxNode: unknown,
    caller: ExpressionEvaluationCaller,
  ): unknown;
}

/** Capabilities used by the shared Entry business runtime, not a CTX owner. */
export interface UiEntryContextCapabilities
  extends UiEntryRecordExpressionContext, UiEntryPolicyEvaluator {
  readonly revision: number;
  readonly currentOriginPath: string | null;
  canonicalPath(path: string): string;
  get(path: string): unknown;
  registerDeclaredType(path: string, type: string): void;
  unregisterDeclaredType(path: string): void;
  setMembers(path: string, members: Readonly<Record<string, unknown>>): void;
  withOriginPath<T>(path: string, work: () => T): T;
  subscribe(
    listener: (mutation: UiEntryContextChange) => void,
    options?: Readonly<{ label?: string; async?: boolean }>,
  ): () => void;
}

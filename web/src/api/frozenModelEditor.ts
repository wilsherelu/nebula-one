import { api, requestJson } from './client';
import type { SolvedSystemSnapshot, SolveAndFreezeRequest, SystemRevision } from './types';

/** One amount change prepared by the inventory view. Identity is the exact process/port pair. */
export interface FrozenModelAmountEdit {
  process_id: string;
  port_id: string;
  amount: number;
}

export interface FrozenModelPortOperation {
  operation_type: 'flow.update_port';
  payload: {
    process_id: string;
    port_id: string;
    changes: { amount: number };
  };
}

export interface FrozenModelOperationBatchRequest {
  parent_revision_id: string;
  expected_parent_content_sha256: string;
  idempotency_key: string;
  operations: FrozenModelPortOperation[];
  label: string;
}

export interface FrozenModelOperationRecord {
  id: string;
  system_revision_id: string;
  operation_batch_id: string | null;
  batch_sequence: number;
  operation_type: string;
  target_kind: string;
  target_id: string | null;
  payload: Record<string, unknown>;
  before_content_sha256: string;
  after_content_sha256: string;
  created_at: string;
}

export interface FrozenModelOperationBatchResult {
  batch_id: string;
  idempotency_key: string;
  idempotent_replay: boolean;
  revision: SystemRevision;
  operations: FrozenModelOperationRecord[];
}

export interface FrozenModelDemandItem {
  reference_exchange_id: string;
  amount: number;
  unit: string;
}

export interface FrozenModelSolveRequest {
  demand: FrozenModelDemandItem[];
  idempotency_key: string;
}

async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
}

/** The same source version plus the same edits always names the same attempt, so a retry replays
 * the existing batch instead of writing a second child. Edited amounts are part of the identity. */
export async function operationBatchIdempotencyKey(
  modelId: string,
  parentRevisionId: string,
  parentContentSha256: string,
  edits: FrozenModelAmountEdit[],
): Promise<string> {
  const signature = edits
    .map(edit => [edit.process_id, edit.port_id, edit.amount])
    .sort((left, right) => `${left[0]}::${left[1]}`.localeCompare(`${right[0]}::${right[1]}`));
  return `frozen-editor-${await sha256Hex(JSON.stringify([
    'inventory-amount',
    modelId,
    parentRevisionId,
    parentContentSha256,
    signature,
  ]))}`;
}

/** A freeze is identified by the exact child revision and the exact demand it was asked to solve. */
export async function frozenModelSolveIdempotencyKey(
  applicationId: string,
  revisionId: string,
  demand: FrozenModelDemandItem,
): Promise<string> {
  return `frozen-solve-${await sha256Hex(JSON.stringify([
    'frozen-mfa',
    applicationId,
    revisionId,
    demand.reference_exchange_id,
    demand.amount,
    demand.unit,
  ]))}`;
}

export async function applyModelOperationBatch(
  modelId: string,
  payload: FrozenModelOperationBatchRequest,
): Promise<FrozenModelOperationBatchResult> {
  return requestJson<FrozenModelOperationBatchResult>(
    `/api/v1/system-models/${encodeURIComponent(modelId)}/operation-batches`,
    { method: 'POST', body: JSON.stringify(payload) },
  );
}

/**
 * The provider solve contract accepts `reference_exchange_id`, while the shared frontend demand
 * type only names the flow-UUID selector. The frozen editor deliberately uses an exact graph port
 * reference, so the request is cast at this single boundary instead of widening the shared type.
 */
export async function solveFrozenRevision(
  applicationId: string,
  revisionId: string,
  payload: FrozenModelSolveRequest,
): Promise<SolvedSystemSnapshot> {
  return api.solveAndFreeze(
    applicationId,
    revisionId,
    payload as unknown as SolveAndFreezeRequest,
  );
}

export const frozenModelEditorApi = {
  /** Thin indirection keeps one exact save request shape for every caller. */
  operationBatch: (modelId: string, payload: FrozenModelOperationBatchRequest) =>
    frozenModelEditorApi.applyOperationBatch(modelId, payload),
  applyOperationBatch: (modelId: string, payload: FrozenModelOperationBatchRequest) =>
    applyModelOperationBatch(modelId, payload),
  /** Freezing goes through the existing One method so provider receipts stay on one path. */
  solve: (applicationId: string, revisionId: string, payload: FrozenModelSolveRequest) =>
    frozenModelEditorApi.freezeAndSolve(applicationId, revisionId, payload),
  freezeAndSolve: (applicationId: string, revisionId: string, payload: FrozenModelSolveRequest) =>
    solveFrozenRevision(applicationId, revisionId, payload),
};

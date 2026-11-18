import { requestJson } from './client';
import type { SolvedSystemSnapshot, SystemRevision } from './types';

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

export async function solveFrozenRevision(
  applicationId: string,
  revisionId: string,
  payload: FrozenModelSolveRequest,
): Promise<SolvedSystemSnapshot> {
  return requestJson<SolvedSystemSnapshot>(
    `/api/v1/applications/${encodeURIComponent(applicationId)}/system-revisions/${encodeURIComponent(revisionId)}/solve`,
    { method: 'POST', body: JSON.stringify(payload) },
  );
}

export const frozenModelEditorApi = {
  operationBatch: applyModelOperationBatch,
  solve: solveFrozenRevision,
};

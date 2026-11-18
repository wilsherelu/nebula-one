import { requestJson } from './client';
import type { Application } from './types';

/** The active park/facility records the workbench scopes its links to. */
export interface ParkPtsEntity {
  id: string;
  application_id: string;
  parent_id: string | null;
  entity_type: string;
  name: string;
  external_id: string | null;
  attributes: Record<string, unknown>;
  status: string;
  created_at: string;
  updated_at: string;
}

export interface ParkPtsBoundarySource {
  source_id: string;
  project_id: string;
  model_version_id: string;
  model_version_number: number;
  artifact_id: string;
  published_version: number;
  version_graph_sha256: string;
}

export interface ParkPtsBoundaryProduct {
  port_id: string;
  flow_id: string;
  unit: string;
}

export interface ParkPtsBoundaryInput {
  port_id: string;
  flow_id: string;
  unit: string;
  amount: number;
}

export interface ParkPtsBoundaryElementary {
  flow_id: string;
  unit: string;
  direction: 'input' | 'output';
  amount: number;
}

export interface ParkPtsBoundaryProductEntry {
  product: ParkPtsBoundaryProduct;
  label: string;
  inputs: ParkPtsBoundaryInput[];
  elementary: ParkPtsBoundaryElementary[];
}

/** One exact operator-selected LCA park PTS boundary package. */
export interface ParkPtsDocument {
  schema_version: 'park-pts-boundary/v1';
  source: ParkPtsBoundarySource;
  products: ParkPtsBoundaryProductEntry[];
  sha256: string;
}

export interface ParkPtsPin {
  source_id: string;
  project_id: string;
  model_version_id: string;
  artifact_id: string;
  sha256: string;
}

export interface ParkPtsBinding {
  activity_id: string;
  facility_id: string;
  product_port_id: string;
  expected_pin: ParkPtsPin;
}

export interface ParkPtsLink {
  supplier_id: string;
  supplier_port_id: string;
  consumer_id: string;
  input_port_id: string;
  share: number;
}

export interface ParkPtsDemandRow {
  activity_id: string;
  port_id: string;
  amount: number;
}

export interface ParkPtsPosition {
  x: number;
  y: number;
}

export interface ParkPtsContent {
  period_start: string;
  period_end: string;
  documents: ParkPtsDocument[];
  bindings: ParkPtsBinding[];
  links: ParkPtsLink[];
  demand: ParkPtsDemandRow[];
  positions: Record<string, ParkPtsPosition>;
}

export type ParkPtsStatus = 'draft' | 'frozen';

export interface ParkPtsRevisionSummary {
  id: string;
  number: number;
  parent_id: string | null;
  status: ParkPtsStatus;
  content_sha256: string;
  created_at: string;
  frozen_at: string | null;
}

export interface ParkPtsInventoryActivity {
  activity_id: string;
  amount: number;
}

export interface ParkPtsInventoryElementary {
  flow_id: string;
  unit: string;
  amount: number;
}

export interface ParkPtsInventoryExternalInput {
  activity_id: string;
  port_id: string;
  flow_id: string;
  unit: string;
  amount: number;
}

export interface ParkPtsInventoryInternalExchange {
  supplier_id: string;
  supplier_port_id: string;
  consumer_id: string;
  input_port_id: string;
  share: number;
  coefficient: number;
  amount: number;
}

export interface ParkPtsInventoryCoverage {
  scope: 'foreground_inventory';
  background: 'unresolved' | 'not_required';
}

export interface ParkPtsSolveReceipt {
  schema_version: string;
  basis_sha256: string;
  activity_ids: string[];
  activity: number[];
  condition_number: number;
  max_relative_residual: number;
  engine: { version: string; commit: string | null };
}

export interface ParkPtsInventory {
  schema_version: string;
  basis_sha256: string;
  activities: ParkPtsInventoryActivity[];
  elementary_inventory: ParkPtsInventoryElementary[];
  external_inputs: ParkPtsInventoryExternalInput[];
  internal_exchanges: ParkPtsInventoryInternalExchange[];
  coverage: ParkPtsInventoryCoverage;
  solve_receipt: ParkPtsSolveReceipt;
}

export interface ParkPtsResultBinding {
  activity_id: string;
  label: string;
  source: ParkPtsBoundarySource;
  elementary_by_direction: ParkPtsBoundaryElementary[];
}

export interface ParkPtsResult {
  inventory: ParkPtsInventory;
  bindings: ParkPtsResultBinding[];
  source_content_sha256: string;
}

export interface ParkPtsRevisionDetail extends ParkPtsRevisionSummary {
  application_id: string;
  park_id: string;
  content: ParkPtsContent;
  result: ParkPtsResult | null;
}

export interface ParkPtsSaveBody {
  request_id: string;
  parent_id: string | null;
  content: ParkPtsContent;
}

const base = (applicationId: string, parkId: string) =>
  `/api/v1/applications/${encodeURIComponent(applicationId)}/parks/${encodeURIComponent(parkId)}/pts-revisions`;

export const parkPtsApi = {
  application: (applicationId: string) =>
    requestJson<Application>(`/api/v1/applications/${encodeURIComponent(applicationId)}`),
  entities: (applicationId: string) =>
    requestJson<ParkPtsEntity[]>(`/api/v1/applications/${encodeURIComponent(applicationId)}/entities`),
  revisions: (applicationId: string, parkId: string) =>
    requestJson<ParkPtsRevisionSummary[]>(base(applicationId, parkId)),
  revision: (applicationId: string, parkId: string, revisionId: string) =>
    requestJson<ParkPtsRevisionDetail>(`${base(applicationId, parkId)}/${encodeURIComponent(revisionId)}`),
  save: (applicationId: string, parkId: string, body: ParkPtsSaveBody) =>
    requestJson<ParkPtsRevisionDetail>(base(applicationId, parkId), {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  freeze: (applicationId: string, parkId: string, revisionId: string) =>
    requestJson<ParkPtsRevisionDetail>(
      `${base(applicationId, parkId)}/${encodeURIComponent(revisionId)}/freeze`,
      { method: 'POST' },
    ),
};

export function isActivePark(entity: ParkPtsEntity): boolean {
  return entity.entity_type === 'park' && entity.status === 'active';
}

/** Active facilities that descend from the exact park, never a sibling or a stray facility. */
export function activeParkFacilities(entities: ParkPtsEntity[], parkId: string): ParkPtsEntity[] {
  const byId = new Map(entities.map(entity => [entity.id, entity]));
  return entities.filter(entity => {
    if (entity.entity_type !== 'facility' || entity.status !== 'active') return false;
    const visited = new Set<string>();
    let cursor: ParkPtsEntity | undefined = entity;
    while (cursor?.parent_id && !visited.has(cursor.id)) {
      visited.add(cursor.id);
      if (cursor.parent_id === parkId) return true;
      cursor = byId.get(cursor.parent_id);
    }
    return false;
  });
}

export function findPark(entities: ParkPtsEntity[], parkId: string): ParkPtsEntity | undefined {
  const entity = entities.find(item => item.id === parkId);
  return entity && isActivePark(entity) ? entity : undefined;
}

export type ParkPtsDocumentParse =
  | { ok: true; document: ParkPtsDocument }
  | { ok: false; reason: 'unreadable' | 'unsupported' | 'source' | 'products' | 'sha256'; detail: string };

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const trimmedText = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0 && value === value.trim();

const finiteNumber = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value);

const positiveInteger = (value: unknown): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value > 0;

/** Shape-only inspection for rendering and local feedback; the server still verifies the digest. */
export function parseParkPtsDocument(text: string): ParkPtsDocumentParse {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { ok: false, reason: 'unreadable', detail: 'JSON' };
  }
  if (!isRecord(parsed) || parsed.schema_version !== 'park-pts-boundary/v1') {
    return { ok: false, reason: 'unsupported', detail: String(isRecord(parsed) ? parsed.schema_version : typeof parsed) };
  }
  const source = parsed.source;
  if (!isRecord(source)
    || !trimmedText(source.source_id)
    || !trimmedText(source.project_id)
    || !trimmedText(source.model_version_id)
    || !positiveInteger(source.model_version_number)
    || !trimmedText(source.artifact_id)
    || !positiveInteger(source.published_version)
    || typeof source.version_graph_sha256 !== 'string'
    || !/^[0-9a-fA-F]{64}$/.test(source.version_graph_sha256)) {
    return { ok: false, reason: 'source', detail: 'source' };
  }
  const products = parsed.products;
  if (!Array.isArray(products) || products.length === 0) {
    return { ok: false, reason: 'products', detail: 'products' };
  }
  const seenPorts = new Set<string>();
  for (const entry of products) {
    if (!isRecord(entry) || !isRecord(entry.product) || !trimmedText(entry.label)
      || !trimmedText(entry.product.port_id) || !trimmedText(entry.product.flow_id) || !trimmedText(entry.product.unit)
      || !Array.isArray(entry.inputs) || !Array.isArray(entry.elementary)) {
      return { ok: false, reason: 'products', detail: 'product entry' };
    }
    if (seenPorts.has(entry.product.port_id)) {
      return { ok: false, reason: 'products', detail: 'duplicate product port' };
    }
    seenPorts.add(entry.product.port_id);
    for (const input of entry.inputs) {
      if (!isRecord(input) || !trimmedText(input.port_id) || !trimmedText(input.flow_id)
        || !trimmedText(input.unit) || !finiteNumber(input.amount) || input.amount <= 0) {
        return { ok: false, reason: 'products', detail: 'input' };
      }
    }
    for (const elementary of entry.elementary) {
      if (!isRecord(elementary) || !trimmedText(elementary.flow_id) || !trimmedText(elementary.unit)
        || (elementary.direction !== 'input' && elementary.direction !== 'output')
        || !finiteNumber(elementary.amount) || elementary.amount < 0) {
        return { ok: false, reason: 'products', detail: 'elementary' };
      }
    }
  }
  if (typeof parsed.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(parsed.sha256)) {
    return { ok: false, reason: 'sha256', detail: 'sha256' };
  }
  return { ok: true, document: parsed as unknown as ParkPtsDocument };
}

export interface ResolvedParkPtsBinding {
  binding: ParkPtsBinding;
  document: ParkPtsDocument;
  product: ParkPtsBoundaryProductEntry;
}

export function resolveParkPtsBinding(content: ParkPtsContent, activityId: string): ResolvedParkPtsBinding | null {
  const binding = content.bindings.find(item => item.activity_id === activityId);
  if (!binding) return null;
  const document = content.documents.find(item => item.sha256 === binding.expected_pin.sha256);
  const product = document?.products.find(item => item.product.port_id === binding.product_port_id);
  return document && product ? { binding, document, product } : null;
}

export function findConsumerInput(content: ParkPtsContent, activityId: string, portId: string): ParkPtsBoundaryInput | null {
  const resolved = resolveParkPtsBinding(content, activityId);
  return resolved?.product.inputs.find(input => input.port_id === portId) ?? null;
}

export function parkPtsLinkKey(link: ParkPtsLink): string {
  return [link.supplier_id, link.supplier_port_id, link.consumer_id, link.input_port_id].join('\u0000');
}

export function remainingInputShare(
  content: ParkPtsContent,
  consumerId: string,
  inputPortId: string,
  excludeIndex = -1,
): number {
  let total = 0;
  content.links.forEach((link, index) => {
    if (index === excludeIndex) return;
    if (link.consumer_id === consumerId && link.input_port_id === inputPortId) total += link.share;
  });
  return Math.max(0, 1 - total);
}

export type ParkPtsLinkError =
  | 'supplier_missing'
  | 'consumer_missing'
  | 'wrong_direction'
  | 'product_port_mismatch'
  | 'input_port_missing'
  | 'flow_mismatch'
  | 'share_invalid'
  | 'duplicate'
  | 'share_exceeded';

export type ParkPtsLinkValidation = { ok: true } | { ok: false; code: ParkPtsLinkError };

export const PARK_PTS_SHARE_TOLERANCE = 1e-12;

/**
 * The single acceptance rule for both the keyboard form and an XYFlow drag. It keeps
 * the identity checks exact and allows cycles; only a flowed, in-unit, non-duplicate
 * input that still has share budget is accepted.
 */
export function validateParkPtsLink(
  content: ParkPtsContent,
  candidate: ParkPtsLink,
  options: { excludeIndex?: number } = {},
): ParkPtsLinkValidation {
  const excludeIndex = options.excludeIndex ?? -1;
  const supplier = resolveParkPtsBinding(content, candidate.supplier_id);
  const consumer = resolveParkPtsBinding(content, candidate.consumer_id);
  if (!supplier) return { ok: false, code: 'supplier_missing' };
  if (!consumer) return { ok: false, code: 'consumer_missing' };
  if (candidate.supplier_port_id !== supplier.product.product.port_id) {
    return { ok: false, code: 'product_port_mismatch' };
  }
  const input = consumer.product.inputs.find(item => item.port_id === candidate.input_port_id);
  if (!input) return { ok: false, code: 'input_port_missing' };
  if (input.flow_id !== supplier.product.product.flow_id || input.unit !== supplier.product.product.unit) {
    return { ok: false, code: 'flow_mismatch' };
  }
  if (!Number.isFinite(candidate.share) || candidate.share <= 0 || candidate.share > 1) {
    return { ok: false, code: 'share_invalid' };
  }
  const duplicate = content.links.some((link, index) =>
    index !== excludeIndex
    && link.supplier_id === candidate.supplier_id
    && link.supplier_port_id === candidate.supplier_port_id
    && link.consumer_id === candidate.consumer_id
    && link.input_port_id === candidate.input_port_id);
  if (duplicate) return { ok: false, code: 'duplicate' };
  const used = content.links.reduce((total, link, index) =>
    index !== excludeIndex && link.consumer_id === candidate.consumer_id
      && link.input_port_id === candidate.input_port_id ? total + link.share : total, 0);
  if (used + candidate.share > 1 + PARK_PTS_SHARE_TOLERANCE) {
    return { ok: false, code: 'share_exceeded' };
  }
  return { ok: true };
}

export function defaultParkPtsContent(now = new Date()): ParkPtsContent {
  const year = now.getFullYear();
  return {
    period_start: `${year}-01-01`,
    period_end: `${year + 1}-01-01`,
    documents: [],
    bindings: [],
    links: [],
    demand: [],
    positions: {},
  };
}

export function nextActivityPosition(content: ParkPtsContent): ParkPtsPosition {
  const index = content.bindings.length;
  return { x: 48 + (index % 3) * 300, y: 48 + Math.floor(index / 3) * 210 };
}

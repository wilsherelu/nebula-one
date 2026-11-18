import { Alert, Button } from '@arco-design/web-react';
import { useI18n, type Lang } from '../../i18n';
import { ErrorState } from '../ui/States';

export type FrozenPortGroup = 'inputs' | 'outputs' | 'emissions';

/** Reasons a row can never be edited here; graph quantities remain with the LCA tools. */
export type FrozenReadOnlyReason =
  | 'locked'
  | 'connected'
  | 'reference'
  | 'not_elementary'
  | 'invalid_amount'
  | 'unrecognized';

export interface FrozenInventoryRow {
  key: string;
  nodeId: string;
  portId: string;
  processName: string;
  flowName: string;
  group: FrozenPortGroup;
  direction: 'input' | 'output';
  sourceAmount: number | null;
  unit: string;
  type: string | null;
  editable: boolean;
  readOnlyReason: FrozenReadOnlyReason | null;
}

export interface FrozenReferenceProduct {
  value: string;
  nodeId: string;
  portId: string;
  label: string;
  unit: string;
  amount: number | null;
}

export interface FrozenGraphSelection {
  rows: FrozenInventoryRow[];
  referenceProducts: FrozenReferenceProduct[];
  malformedCount: number;
  nodeIds: Set<string>;
  portKeys: Set<string>;
}

export function asFrozenRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

export function frozenText(value: unknown): string {
  return typeof value === 'string' ? value.trim() : typeof value === 'number' ? String(value) : '';
}

export function frozenAmount(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string' && value.trim()) {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

export function readFrozenGraphPositions(
  graph: Record<string, unknown> | undefined,
): Record<string, { x: number; y: number }> {
  const result: Record<string, { x: number; y: number }> = {};
  const raw = graph?.node_positions ?? graph?.positions;
  const records: Record<string, unknown>[] = Array.isArray(raw)
    ? raw.map(asFrozenRecord).filter((item): item is Record<string, unknown> => item !== null)
    : Object.entries(asFrozenRecord(raw) ?? {})
      .map(([id, value]) => ({ id, ...(asFrozenRecord(value) ?? {}) }));
  for (const item of records) {
    const id = frozenText(item.id);
    const x = frozenAmount(item.x);
    const y = frozenAmount(item.y);
    if (id && x !== null && y !== null) result[id] = { x, y };
  }
  return result;
}

function portName(port: Record<string, unknown>): string {
  return frozenText(port.name ?? port.label ?? port.flowName ?? port.flow_name);
}

/** Only references the graph itself declares. A flow name is never used to guess a product link. */
export function readFrozenReferenceOutputIds(
  node: Record<string, unknown>,
  outputs: Record<string, unknown>[],
): Set<string> {
  const ids = new Set<string>();
  for (const port of outputs) {
    const id = frozenText(port.id);
    if (!id) continue;
    if (port.reference_product === true || port.is_reference_product === true
      || port.referenceProduct === true || port.isReferenceProduct === true) {
      ids.add(id);
    }
  }
  const explicitPortId = frozenText(
    node.reference_product_port_id
      ?? node.referenceProductPortId
      ?? node.reference_product_output_id
      ?? node.referenceProductOutputId,
  );
  if (explicitPortId) {
    for (const port of outputs) {
      if (frozenText(port.id) === explicitPortId) ids.add(explicitPortId);
    }
  }
  const declared = node.reference_product ?? node.referenceProduct;
  if (typeof declared === 'string' && declared.trim()) {
    const target = declared.trim();
    // An exact port id is unambiguous even when another output reuses its name.
    const idMatches = outputs.filter(port => frozenText(port.id) === target);
    if (idMatches.length === 1) {
      ids.add(target);
    } else {
      const nameMatches = outputs.filter(port => portName(port) === target);
      // A name shared by two outputs is ambiguous, so it cannot identify a reference port.
      if (nameMatches.length === 1) ids.add(frozenText(nameMatches[0].id));
    }
  }
  return ids;
}

function readPortArray(
  node: Record<string, unknown>,
  group: FrozenPortGroup,
): { ports: Record<string, unknown>[]; malformed: number } {
  const raw = node[group];
  if (raw === undefined || raw === null) return { ports: [], malformed: 0 };
  if (!Array.isArray(raw)) return { ports: [], malformed: 1 };
  const ports: Record<string, unknown>[] = [];
  let malformed = 0;
  for (const item of raw) {
    const port = asFrozenRecord(item);
    if (port && frozenText(port.id)) ports.push(port);
    else malformed += 1;
  }
  return { ports, malformed };
}

function isElementary(port: Record<string, unknown>, group: FrozenPortGroup): boolean {
  // The emissions bucket is elementary by construction; inputs/outputs must declare it.
  if (group === 'emissions') return true;
  const type = frozenText(port.type ?? port.flow_type ?? port.flowType).toLowerCase();
  return type === 'elementary' || type === 'biosphere';
}

/**
 * One display adapter for both the canvas and the inventory. Rows are keyed by the exact graph
 * `processId::portId` identity, never by flow names or array position.
 */
export function selectFrozenGraph(
  graph: Record<string, unknown> | undefined,
  lang: Lang,
  locked: boolean,
): FrozenGraphSelection {
  const rows: FrozenInventoryRow[] = [];
  const referenceProducts: FrozenReferenceProduct[] = [];
  const nodeIds = new Set<string>();
  const portKeys = new Set<string>();
  let malformedCount = 0;
  const unnamedProcess = lang === 'zh' ? '未命名过程' : 'Unnamed process';
  const unnamedFlow = lang === 'zh' ? '未命名流' : 'Unnamed flow';

  const connections = new Set<string>();
  const rawExchanges = Array.isArray(graph?.exchanges) ? graph?.exchanges as unknown[] : [];
  for (const raw of rawExchanges) {
    const exchange = asFrozenRecord(raw);
    if (!exchange) continue;
    const from = frozenText(exchange.fromNode ?? exchange.from_node);
    const to = frozenText(exchange.toNode ?? exchange.to_node);
    const sourcePort = frozenText(exchange.sourcePortId ?? exchange.source_port_id);
    const targetPort = frozenText(exchange.targetPortId ?? exchange.target_port_id);
    if (from && sourcePort) connections.add(`${from}::${sourcePort}`);
    if (to && targetPort) connections.add(`${to}::${targetPort}`);
  }

  const rawNodes = Array.isArray(graph?.nodes) ? graph?.nodes as unknown[] : [];
  for (const rawNode of rawNodes) {
    const node = asFrozenRecord(rawNode);
    const nodeId = frozenText(node?.id);
    if (!node || !nodeId) {
      malformedCount += 1;
      continue;
    }
    if (nodeIds.has(nodeId)) continue;
    nodeIds.add(nodeId);
    const processName = frozenText(node.name ?? node.label) || unnamedProcess;
    const outputs = readPortArray(node, 'outputs').ports;
    const referenceIds = readFrozenReferenceOutputIds(node, outputs);

    for (const group of ['inputs', 'outputs', 'emissions'] as const) {
      const parsed = readPortArray(node, group);
      malformedCount += parsed.malformed;
      for (const port of parsed.ports) {
        const portId = frozenText(port.id);
        const key = `${nodeId}::${portId}`;
        const named = portName(port);
        const flowName = named || unnamedFlow;
        const unit = frozenText(port.unit);
        const amount = frozenAmount(port.amount);
        const type = frozenText(port.type ?? port.flow_type ?? port.flowType) || null;
        const connected = connections.has(key);
        const reference = group === 'outputs' && referenceIds.has(portId);
        const elementary = isElementary(port, group);
        let readOnlyReason: FrozenReadOnlyReason | null = null;
        if (locked) readOnlyReason = 'locked';
        else if (connected) readOnlyReason = 'connected';
        else if (reference) readOnlyReason = 'reference';
        else if (!elementary) readOnlyReason = 'not_elementary';
        else if (amount === null || !unit) readOnlyReason = 'invalid_amount';
        else if (!named) readOnlyReason = 'unrecognized';
        portKeys.add(key);
        rows.push({
          key,
          nodeId,
          portId,
          processName,
          flowName,
          group,
          direction: group === 'inputs' ? 'input' : 'output',
          sourceAmount: amount,
          unit,
          type,
          editable: readOnlyReason === null,
          readOnlyReason,
        });
        if (reference && unit) {
          referenceProducts.push({
            value: key,
            nodeId,
            portId,
            label: `${processName} · ${flowName}`,
            unit,
            amount,
          });
        }
      }
    }
  }
  return { rows, referenceProducts, malformedCount, nodeIds, portKeys };
}

function directionLabel(row: FrozenInventoryRow, lang: Lang): string {
  if (lang === 'en') return row.group === 'inputs' ? 'Input' : row.group === 'outputs' ? 'Output' : 'Emission';
  return row.group === 'inputs' ? '输入' : row.group === 'outputs' ? '输出' : '排放';
}

function reasonLabel(reason: FrozenReadOnlyReason, lang: Lang): string {
  const pairs: Record<FrozenReadOnlyReason, [string, string]> = {
    locked: ['模板已锁定', 'Template locked'],
    connected: ['已连接', 'Connected'],
    reference: ['参考产品输出', 'Reference output'],
    not_elementary: ['非基础流', 'Not elementary'],
    invalid_amount: ['缺少数量或单位', 'Missing amount or unit'],
    unrecognized: ['无法识别', 'Unrecognized'],
  };
  return pairs[reason][lang === 'zh' ? 0 : 1];
}

export interface FrozenModelInventoryProps {
  rows: FrozenInventoryRow[];
  malformedCount: number;
  selectedNodeId: string | null;
  deriving: boolean;
  draftValues: Record<string, string>;
  locked: boolean;
  readOnly: boolean;
  dirty: boolean;
  saving: boolean;
  saveError: unknown;
  savedNotice: string | null;
  onDerive: () => void;
  onDraftChange: (key: string, value: string) => void;
  onSave: () => void;
}

export function FrozenModelInventory({
  rows,
  malformedCount,
  selectedNodeId,
  deriving,
  draftValues,
  locked,
  readOnly,
  dirty,
  saving,
  saveError,
  savedNotice,
  onDerive,
  onDraftChange,
  onSave,
}: FrozenModelInventoryProps) {
  const { lang, formatNumber } = useI18n();
  const canDerive = !readOnly && rows.some(row => row.editable);
  const headers = lang === 'zh'
    ? ['过程', '流', '方向', '源数量', '草稿数量', '单位']
    : ['Process', 'Flow', 'Direction', 'Source amount', 'Draft amount', 'Unit'];
  return <section className="frozen-inventory" aria-label={lang === 'zh' ? '库存数量编辑' : 'Inventory amount editor'}>
    <div className="frozen-inventory__toolbar">
      <div>
        <h2>{lang === 'zh' ? '过程库存' : 'Process inventory'}</h2>
        <p className="helper-text">{lang === 'zh'
          ? '只有未连接的基础流输入、输出或排放数量可在此派生修改；工艺拓扑与普通图数量仍由 Nebula LCA 工具维护。'
          : 'Only unconnected elementary inputs, outputs and emissions can be adjusted in a derived draft. Graph topology and ordinary graph quantities remain with Nebula LCA.'}</p>
      </div>
      <Button type="outline" disabled={!canDerive || deriving} onClick={onDerive}>
        {lang === 'zh' ? '从此版本派生' : 'Derive from this version'}
      </Button>
    </div>
    {locked ? <Alert type="info" content={lang === 'zh'
      ? '该应用使用锁定模板。此编辑器只读，请返回应用在生产数据表中填写允许修改的参数。'
      : 'This application uses a locked template. This editor is read-only; return to the application and use its production-data form instead.'} /> : null}
    {!locked && readOnly ? <Alert type="info" content={lang === 'zh'
      ? '当前窄屏为只读模式。请在更宽的屏幕上派生并保存草稿。'
      : 'The narrow layout is read-only. Derive and save drafts on a wider screen.'} /> : null}
    {malformedCount > 0 ? <p className="helper-text" role="status">
      {lang === 'zh'
        ? `已跳过 ${malformedCount} 个无法识别的图元素。`
        : `${malformedCount} unrecognized graph element${malformedCount === 1 ? '' : 's'} skipped.`}
    </p> : null}
    {rows.length === 0 ? <p className="frozen-inventory__empty">
      {lang === 'zh' ? '该数据版本没有可显示的过程库存。' : 'This data version has no process inventory to show.'}
    </p> : <div className="frozen-inventory__scroll">
      <table className="frozen-inventory__table">
        <thead>
          <tr>{headers.map(header => <th key={header} scope="col">{header}</th>)}</tr>
        </thead>
        <tbody>
          {rows.map(row => {
            const draft = draftValues[row.key];
            const value = draft ?? (row.sourceAmount === null ? '' : String(row.sourceAmount));
            const selected = selectedNodeId === row.nodeId;
            return <tr key={row.key} className={selected ? 'is-selected' : undefined}
              title={row.readOnlyReason ? reasonLabel(row.readOnlyReason, lang) : undefined}>
              <td>{row.processName}</td>
              <td>{row.flowName}</td>
              <td>{directionLabel(row, lang)}</td>
              <td className="frozen-inventory__number">{formatNumber(row.sourceAmount)}</td>
              <td className="frozen-inventory__draft">
                {row.editable
                  ? <input
                    type="number"
                    step="any"
                    min={0}
                    aria-label={`${lang === 'zh' ? '草稿数量' : 'Draft amount'} · ${row.flowName}`}
                    value={value}
                    disabled={!deriving || saving || readOnly}
                    onChange={event => onDraftChange(row.key, event.target.value)}
                  />
                  : <span className="frozen-inventory__readonly">
                    {lang === 'zh' ? '只读' : 'Read-only'}
                    {row.readOnlyReason ? ` · ${reasonLabel(row.readOnlyReason, lang)}` : ''}
                  </span>}
              </td>
              <td>{row.unit || '—'}</td>
            </tr>;
          })}
        </tbody>
      </table>
    </div>}
    <div className="frozen-inventory__actions">
      <span className="helper-text" role="status">
        {savedNotice ?? (saving
          ? (lang === 'zh' ? '正在保存草稿…' : 'Saving draft…')
          : dirty
            ? (lang === 'zh' ? '有未保存的草稿数量。' : 'Draft amounts are not saved yet.')
            : deriving
              ? (lang === 'zh' ? '已派生草稿，可修改符合条件的数量。' : 'Draft derived; eligible amounts can now be edited.')
              : '')}
      </span>
      <Button type="primary" disabled={!dirty || saving || readOnly} loading={saving} onClick={onSave}>
        {lang === 'zh' ? '保存草稿' : 'Save draft'}
      </Button>
    </div>
    {saveError ? <ErrorState error={saveError} /> : null}
  </section>;
}

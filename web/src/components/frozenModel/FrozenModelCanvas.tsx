import '@xyflow/react/dist/style.css';
import {
  ReactFlowProvider,
  type Edge,
  type EdgeProps,
  type Node,
  type NodeProps,
} from '@xyflow/react';
import { useMemo } from 'react';
import { useI18n, type Lang } from '../../i18n';
import { EditableGraphSurface } from '../../vendor/nebula-lca-graph/EditableGraphSurface';
import { ExchangeEdgeView } from '../../vendor/nebula-lca-graph/ExchangeEdgeView';
import { GraphPortRow } from '../../vendor/nebula-lca-graph/GraphPortRow';
import {
  asFrozenRecord,
  frozenAmount,
  frozenText,
  readFrozenGraphPositions,
} from './FrozenModelInventory';

type FrozenCanvasPort = { portId: string; label: string };

export type FrozenCanvasNodeData = {
  [key: string]: unknown;
  label: string;
  subtitle: string;
  inputs: FrozenCanvasPort[];
  outputs: FrozenCanvasPort[];
  emissions: FrozenCanvasPort[];
};

export type FrozenCanvasNode = Node<FrozenCanvasNodeData, 'frozenProcess'>;

export type FrozenCanvasEdgeData = {
  [key: string]: unknown;
  quantityMode: 'single' | 'dual';
  normalizedSourceHandleId: string;
  normalizedTargetHandleId: string;
  edgeCount: number;
  routeStyle: 'classic_curve' | 'orthogonal_avoid';
  isNodeDragging: boolean;
  isDragAffected: boolean;
};

export type FrozenCanvasEdge = Edge<FrozenCanvasEdgeData, 'frozenExchange'>;

interface Props {
  graph: Record<string, unknown> | undefined;
  selectedNodeId: string | null;
  draftValues: Record<string, string>;
  onSelectNode: (nodeId: string) => void;
  onClearSelection?: () => void;
}

function FrozenProcessNode({ data, selected }: NodeProps<FrozenCanvasNode>) {
  const renderPort = (port: FrozenCanvasPort, direction: 'input' | 'output') => <GraphPortRow
    key={`${direction}:${port.portId}`}
    direction={direction}
    portId={port.portId}
    label={port.label}
    rowStyle={{
      position: 'relative',
      display: 'flex',
      alignItems: 'center',
      justifyContent: direction === 'input' ? 'flex-start' : 'flex-end',
      minWidth: 0,
      minHeight: 28,
    }}
    labelStyle={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
  />;
  return <div className={`frozen-node${selected ? ' is-selected' : ''}`}>
    <div className="frozen-node__head">
      <strong title={data.label}>{data.label}</strong>
      {data.subtitle ? <span title={data.subtitle}>{data.subtitle}</span> : null}
    </div>
    <div className="frozen-node__ports">
      {data.inputs.map(port => renderPort(port, 'input'))}
      {data.outputs.map(port => renderPort(port, 'output'))}
      {data.emissions.map(port => renderPort(port, 'output'))}
    </div>
  </div>;
}

function FrozenExchangeEdge(props: EdgeProps<FrozenCanvasEdge>) {
  const data = props.data;
  return <ExchangeEdgeView
    {...props}
    quantityMode={data?.quantityMode ?? 'single'}
    normalizedSourceHandleId={data?.normalizedSourceHandleId ?? null}
    normalizedTargetHandleId={data?.normalizedTargetHandleId ?? null}
    edgeCount={data?.edgeCount ?? 0}
    routeStyle={data?.routeStyle ?? 'classic_curve'}
    isNodeDragging={data?.isNodeDragging ?? false}
    isDragAffected={data?.isDragAffected ?? true}
    animation={{ enabled: false, epoch: 0 }}
  />;
}

const nodeTypes = { frozenProcess: FrozenProcessNode };
const edgeTypes = { frozenExchange: FrozenExchangeEdge };

function readPorts(
  node: Record<string, unknown>,
  group: 'inputs' | 'outputs' | 'emissions',
  nodeId: string,
  draftValues: Record<string, string>,
  lang: Lang,
  formatNumber: (value: number | null | undefined) => string,
): { ports: FrozenCanvasPort[]; ids: Set<string>; malformed: number } {
  const raw = node[group];
  if (raw === undefined || raw === null) return { ports: [], ids: new Set(), malformed: 0 };
  if (!Array.isArray(raw)) return { ports: [], ids: new Set(), malformed: 1 };
  const ports: FrozenCanvasPort[] = [];
  const ids = new Set<string>();
  let malformed = 0;
  for (const item of raw) {
    const port = asFrozenRecord(item);
    const portId = frozenText(port?.id);
    if (!port || !portId || ids.has(portId)) {
      malformed += 1;
      continue;
    }
    ids.add(portId);
    const name = frozenText(port.name ?? port.label ?? port.flowName ?? port.flow_name)
      || (lang === 'zh' ? '未命名流' : 'Unnamed flow');
    const unit = frozenText(port.unit);
    const draft = frozenAmount(draftValues[`${nodeId}::${portId}`]);
    const amount = draft ?? frozenAmount(port.amount);
    const parts = [name];
    if (unit) parts.push(unit);
    if (amount !== null) parts.push(formatNumber(amount));
    ports.push({ portId, label: parts.join(' · ') });
  }
  return { ports, ids, malformed };
}

function buildCanvas(
  graph: Record<string, unknown> | undefined,
  lang: Lang,
  draftValues: Record<string, string>,
  formatNumber: (value: number | null | undefined) => string,
): { nodes: FrozenCanvasNode[]; edges: FrozenCanvasEdge[]; malformedCount: number } {
  const nodes: FrozenCanvasNode[] = [];
  const edges: FrozenCanvasEdge[] = [];
  const positions = readFrozenGraphPositions(graph);
  const knownPorts = new Map<string, Set<string>>();
  let malformedCount = 0;
  const rawNodes = Array.isArray(graph?.nodes) ? graph?.nodes as unknown[] : [];
  const fallbackProcess = lang === 'zh' ? '未命名过程' : 'Unnamed process';

  rawNodes.forEach((rawNode, index) => {
    const node = asFrozenRecord(rawNode);
    const nodeId = frozenText(node?.id);
    if (!node || !nodeId || knownPorts.has(nodeId)) {
      malformedCount += 1;
      return;
    }
    const inputs = readPorts(node, 'inputs', nodeId, draftValues, lang, formatNumber);
    const outputs = readPorts(node, 'outputs', nodeId, draftValues, lang, formatNumber);
    const emissions = readPorts(node, 'emissions', nodeId, draftValues, lang, formatNumber);
    malformedCount += inputs.malformed + outputs.malformed + emissions.malformed;
    knownPorts.set(nodeId, new Set([...inputs.ids, ...outputs.ids, ...emissions.ids]));
    const declaredPosition = asFrozenRecord(node.position ?? node.positions);
    const x = frozenAmount(declaredPosition?.x) ?? frozenAmount(node.x) ?? positions[nodeId]?.x;
    const y = frozenAmount(declaredPosition?.y) ?? frozenAmount(node.y) ?? positions[nodeId]?.y;
    const position = x !== null && y !== null && x !== undefined && y !== undefined
      ? { x, y }
      : { x: 48 + (index % 3) * 320, y: 48 + Math.floor(index / 3) * 220 };
    nodes.push({
      id: nodeId,
      type: 'frozenProcess',
      position,
      selected: false,
      data: {
        label: frozenText(node.name ?? node.label) || fallbackProcess,
        subtitle: frozenText(node.location),
        inputs: inputs.ports,
        outputs: outputs.ports,
        emissions: emissions.ports,
      },
    });
  });

  const rawExchanges = Array.isArray(graph?.exchanges) ? graph?.exchanges as unknown[] : [];
  const edgeIds = new Set<string>();
  const validEdges: Array<{
    id: string; from: string; to: string; sourcePort: string; targetPort: string; quantityMode: 'single' | 'dual';
  }> = [];
  for (const raw of rawExchanges) {
    const exchange = asFrozenRecord(raw);
    if (!exchange) {
      malformedCount += 1;
      continue;
    }
    const id = frozenText(exchange.id);
    const from = frozenText(exchange.fromNode ?? exchange.from_node);
    const to = frozenText(exchange.toNode ?? exchange.to_node);
    const sourcePort = frozenText(exchange.sourcePortId ?? exchange.source_port_id);
    const targetPort = frozenText(exchange.targetPortId ?? exchange.target_port_id);
    const mode = frozenText(exchange.quantityMode ?? exchange.quantity_mode);
    if (!id || edgeIds.has(id) || !from || !to || !sourcePort || !targetPort
      || !knownPorts.get(from)?.has(sourcePort) || !knownPorts.get(to)?.has(targetPort)) {
      malformedCount += 1;
      continue;
    }
    edgeIds.add(id);
    validEdges.push({
      id, from, to, sourcePort, targetPort,
      quantityMode: mode === 'dual' ? 'dual' : 'single',
    });
  }
  for (const edge of validEdges) {
    edges.push({
      id: edge.id,
      type: 'frozenExchange',
      source: edge.from,
      target: edge.to,
      sourceHandle: `out:${edge.sourcePort}`,
      targetHandle: `in:${edge.targetPort}`,
      data: {
        quantityMode: edge.quantityMode,
        normalizedSourceHandleId: `out:${edge.sourcePort}`,
        normalizedTargetHandleId: `in:${edge.targetPort}`,
        edgeCount: validEdges.length,
        routeStyle: 'classic_curve',
        isNodeDragging: false,
        isDragAffected: true,
      },
    });
  }
  return { nodes, edges, malformedCount };
}

export function FrozenModelCanvas({
  graph,
  selectedNodeId,
  draftValues,
  onSelectNode,
  onClearSelection,
}: Props) {
  const { lang, formatNumber } = useI18n();
  const canvas = useMemo(
    () => buildCanvas(graph, lang, draftValues, formatNumber),
    [draftValues, formatNumber, graph, lang],
  );
  const nodes = useMemo(
    () => canvas.nodes.map(node => ({ ...node, selected: node.id === selectedNodeId })),
    [canvas.nodes, selectedNodeId],
  );
  return <ReactFlowProvider>
    <div className="frozen-canvas" data-testid="frozen-model-canvas">
      <EditableGraphSurface<FrozenCanvasNode, FrozenCanvasEdge>
        nodes={nodes}
        edges={canvas.edges}
        nodeTypes={nodeTypes}
        edgeTypes={edgeTypes}
        nodesDraggable={false}
        nodesConnectable={false}
        deleteKeyCode={null}
        fitView
        fitViewOptions={{ padding: 0.24, maxZoom: 1 }}
        onNodeClick={(_event, node) => onSelectNode(node.id)}
        onPaneClick={() => onClearSelection?.()}
      />
      {canvas.nodes.length === 0 ? <p className="frozen-canvas__empty">
        {lang === 'zh' ? '该数据版本没有可显示的工艺图。' : 'This data version has no process graph to show.'}
      </p> : null}
      {canvas.malformedCount > 0 ? <p className="frozen-canvas__notice" role="status">
        {lang === 'zh'
          ? `已跳过 ${canvas.malformedCount} 个无法识别的图元素。`
          : `${canvas.malformedCount} unrecognized graph element${canvas.malformedCount === 1 ? '' : 's'} skipped.`}
      </p> : null}
    </div>
  </ReactFlowProvider>;
}

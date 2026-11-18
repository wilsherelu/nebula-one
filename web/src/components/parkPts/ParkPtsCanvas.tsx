import '@xyflow/react/dist/style.css';
import {
  applyNodeChanges,
  ReactFlowProvider,
  type Connection,
  type Edge,
  type EdgeProps,
  type Node,
  type NodeChange,
  type NodeProps,
} from '@xyflow/react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useI18n } from '../../i18n';
import {
  resolveParkPtsBinding,
  type ParkPtsContent,
  type ParkPtsPosition,
} from '../../api/parkPts';
import {
  EditableGraphSurface,
} from '../../vendor/nebula-lca-graph/EditableGraphSurface';
import { ExchangeEdgeView } from '../../vendor/nebula-lca-graph/ExchangeEdgeView';
import { GraphPortRow } from '../../vendor/nebula-lca-graph/GraphPortRow';

export type ParkPtsNodeData = {
  [key: string]: unknown;
  label: string;
  facility: string;
  productLabel: string;
  productPortId: string;
  productUnit: string;
  inputs: { portId: string; label: string; unit: string }[];
};

export type ParkPtsFlowNode = Node<ParkPtsNodeData, 'ptsActivity'>;

export type ParkPtsEdgeData = {
  [key: string]: unknown;
  quantityMode: 'single' | 'dual';
  normalizedSourceHandleId: string;
  normalizedTargetHandleId: string;
  edgeCount: number;
  routeStyle: 'classic_curve' | 'orthogonal_avoid';
  isNodeDragging: boolean;
  isDragAffected: boolean;
};

export type ParkPtsFlowEdge = Edge<ParkPtsEdgeData, 'parkPtsExchange'>;

export interface ParkPtsGraphConnection {
  source: string;
  target: string;
  sourceHandle: string | null;
  targetHandle: string | null;
}

interface Props {
  content: ParkPtsContent;
  facilities: Record<string, string>;
  readOnly: boolean;
  selectedActivityId: string | null;
  selectedConnectionIndex: number | null;
  onSelectActivity: (activityId: string) => void;
  onSelectConnection: (index: number) => void;
  onClearSelection: () => void;
  onNodePosition: (activityId: string, position: ParkPtsPosition) => void;
  onConnect: (connection: ParkPtsGraphConnection) => void;
}

function ParkPtsActivityNode({ data, selected }: NodeProps<ParkPtsFlowNode>) {
  return <div className={`park-pts-node${selected ? ' is-selected' : ''}`}>
    <div className="park-pts-node__head">
      <strong title={data.label}>{data.label}</strong>
      <span title={data.facility}>{data.facility}</span>
    </div>
    <div className="park-pts-node__ports">
      {data.inputs.map(input => <GraphPortRow
        key={input.portId}
        direction="input"
        portId={input.portId}
        label={`${input.label} · ${input.unit}`}
        rowStyle={{ position: 'relative', display: 'flex', alignItems: 'center', minWidth: 0, minHeight: 28 }}
        labelStyle={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
      />)}
      <GraphPortRow
        direction="output"
        portId={data.productPortId}
        label={`${data.productLabel} · ${data.productUnit}`}
        rowStyle={{ position: 'relative', display: 'flex', alignItems: 'center', justifyContent: 'flex-end', minWidth: 0, minHeight: 32, color: 'var(--no-color-primary)', fontWeight: 600 }}
        labelStyle={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
      />
    </div>
  </div>;
}

function ParkPtsExchangeEdge(props: EdgeProps<ParkPtsFlowEdge>) {
  const data = props.data;
  return <ExchangeEdgeView
    {...props}
    quantityMode={data?.quantityMode ?? 'single'}
    normalizedSourceHandleId={data?.normalizedSourceHandleId ?? null}
    normalizedTargetHandleId={data?.normalizedTargetHandleId ?? null}
    edgeCount={data?.edgeCount ?? 0}
    routeStyle={data?.routeStyle ?? 'classic_curve'}
    isNodeDragging={data?.isNodeDragging ?? false}
    isDragAffected={data?.isDragAffected ?? false}
    animation={{ enabled: false, epoch: 0 }}
  />;
}

const nodeTypes = { ptsActivity: ParkPtsActivityNode };
const edgeTypes = { parkPtsExchange: ParkPtsExchangeEdge };

/** Pure display adapter: every identity comes from the PTS content, never from a view-only id. */
export function ParkPtsCanvas({
  content,
  facilities,
  readOnly,
  selectedActivityId,
  selectedConnectionIndex,
  onSelectActivity,
  onSelectConnection,
  onClearSelection,
  onNodePosition,
  onConnect,
}: Props) {
  const { lang } = useI18n();
  const [nodes, setNodes] = useState<ParkPtsFlowNode[]>([]);
  const [dragging, setDragging] = useState(false);
  const lastLayoutKey = useRef('');

  const layout = useMemo(() => content.bindings.map((binding, index) => {
    const resolved = resolveParkPtsBinding(content, binding.activity_id);
    const position = content.positions[binding.activity_id]
      ?? { x: 48 + (index % 3) * 300, y: 48 + Math.floor(index / 3) * 210 };
    return { binding, resolved, position };
  }), [content]);

  const layoutKey = useMemo(() => JSON.stringify({
    // Labels are language-dependent even when the model itself is unchanged.
    lang,
    layout: layout.map(item => [
      item.binding.activity_id,
      item.binding.facility_id,
      item.binding.product_port_id,
      item.position.x,
      item.position.y,
      item.resolved?.product.label ?? '',
      item.resolved?.product.product.unit ?? '',
      item.resolved?.product.inputs.map(input => input.port_id) ?? [],
    ]),
    facilities: layout.map(item => facilities[item.binding.facility_id] ?? ''),
  }), [facilities, lang, layout]);

  useEffect(() => {
    if (layoutKey === lastLayoutKey.current) return;
    lastLayoutKey.current = layoutKey;
    setNodes(layout.map(({ binding, resolved, position }) => ({
      id: binding.activity_id,
      type: 'ptsActivity' as const,
      position,
      data: {
        label: resolved?.product.label ?? (lang === 'zh' ? '活动' : 'Activity'),
        facility: facilities[binding.facility_id] ?? (lang === 'zh' ? '未命名设施' : 'Unnamed facility'),
        productLabel: resolved?.product.label ?? (lang === 'zh' ? '产品' : 'Product'),
        productPortId: binding.product_port_id,
        productUnit: resolved?.product.product.unit ?? '',
        inputs: (resolved?.product.inputs ?? []).map((input, index) => ({
          portId: input.port_id,
          label: lang === 'zh' ? `投入 ${index + 1}` : `Input ${index + 1}`,
          unit: input.unit,
        })),
      },
      selected: binding.activity_id === selectedActivityId,
    })));
  }, [facilities, lang, layout, layoutKey, selectedActivityId]);

  useEffect(() => {
    setNodes(current => current.map(node => ({ ...node, selected: node.id === selectedActivityId })));
  }, [selectedActivityId]);

  const edges = useMemo<ParkPtsFlowEdge[]>(() => content.links.map((link, index) => ({
    id: `connection-${index}`,
    type: 'parkPtsExchange' as const,
    source: link.supplier_id,
    target: link.consumer_id,
    sourceHandle: `out:${link.supplier_port_id}`,
    targetHandle: `in:${link.input_port_id}`,
    selected: selectedConnectionIndex === index,
    data: {
      quantityMode: 'single' as const,
      normalizedSourceHandleId: `out:${link.supplier_port_id}`,
      normalizedTargetHandleId: `in:${link.input_port_id}`,
      edgeCount: content.links.length,
      routeStyle: 'classic_curve' as const,
      isNodeDragging: dragging,
      isDragAffected: true,
    },
  })), [content.links, dragging, selectedConnectionIndex]);

  const onNodesChange = useCallback((changes: NodeChange<ParkPtsFlowNode>[]) => {
    setNodes(current => applyNodeChanges(changes, current));
    for (const change of changes) {
      if (change.type === 'position' && change.position && change.dragging === false) {
        onNodePosition(change.id, change.position);
      }
    }
  }, [onNodePosition]);

  const handleConnect = useCallback((connection: Connection) => {
    onConnect({
      source: connection.source,
      target: connection.target,
      sourceHandle: connection.sourceHandle ?? null,
      targetHandle: connection.targetHandle ?? null,
    });
  }, [onConnect]);

  return <ReactFlowProvider>
    <div className="park-pts-canvas" data-testid="park-pts-canvas">
      <EditableGraphSurface<ParkPtsFlowNode, ParkPtsFlowEdge>
        nodes={nodes}
        edges={edges}
        nodeTypes={nodeTypes}
        edgeTypes={edgeTypes}
        deleteKeyCode={null}
        nodesDraggable={!readOnly}
        nodesConnectable={!readOnly}
        fitView
        fitViewOptions={{ padding: 0.24, maxZoom: 1 }}
        onNodesChange={onNodesChange}
        onNodeClick={(_event, node) => onSelectActivity(node.id)}
        onEdgeClick={(_event, edge) => {
          const index = Number(edge.id.replace('connection-', ''));
          if (Number.isInteger(index)) onSelectConnection(index);
        }}
        onPaneClick={onClearSelection}
        onConnect={handleConnect}
        onNodeDragStart={() => setDragging(true)}
        onNodeDragStop={(_event, node) => {
          setDragging(false);
          onNodePosition(node.id, node.position);
        }}
        connectionLineStyle={{ stroke: 'var(--no-color-primary)', strokeWidth: 2 }}
      />
      {content.bindings.length === 0 ? <p className="park-pts-canvas__empty">
        {lang === 'zh' ? '导入 PTS 并加入活动后，可在此连接供应端与消费端。' : 'Import a PTS document and add an activity to connect suppliers and consumers here.'}
      </p> : null}
    </div>
  </ReactFlowProvider>;
}

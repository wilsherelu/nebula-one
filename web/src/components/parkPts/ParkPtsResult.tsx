import { Alert, Button } from '@arco-design/web-react';
import { useI18n } from '../../i18n';
import {
  findConsumerInput,
  resolveParkPtsBinding,
  type ParkPtsContent,
  type ParkPtsRevisionDetail,
  type ParkPtsRevisionSummary,
} from '../../api/parkPts';

function activityLabel(content: ParkPtsContent, activityId: string, fallback: string): string {
  return resolveParkPtsBinding(content, activityId)?.product.label ?? fallback;
}

export function ParkPtsInventoryView({ detail }: { detail: ParkPtsRevisionDetail }) {
  const { lang, formatNumber, formatDate } = useI18n();
  const result = detail.result;
  if (!result) return <Alert type="info" content={lang === 'zh'
    ? '该版本尚未冻结，暂无可查看的前景清单。'
    : 'This revision is not frozen yet, so no foreground inventory is available.'} />;
  const content = detail.content;
  const inventory = result.inventory;
  const unresolved = inventory.coverage.background === 'unresolved';
  const bindingByActivity = new Map(result.bindings.map(binding => [binding.activity_id, binding]));

  return <div className="park-pts-result">
    <div className="park-pts-result__notice" role="note">
      <strong>{lang === 'zh' ? '前景清单' : 'Foreground inventory'}</strong>
      <span>{lang === 'zh'
        ? '仅表示园区前景活动及其内部流，不代表完整生命周期足迹或上游 LCA 结果。'
        : 'Covers foreground park activities and their internal flows only; it is not a full lifecycle footprint or upstream LCA result.'}</span>
    </div>
    {unresolved ? <Alert type="warning" content={lang === 'zh' ? '外购背景未覆盖' : 'Purchased background is not covered'} /> : null}
    <p className="helper-text">
      {lang === 'zh' ? '冻结时间' : 'Frozen'}: {formatDate(detail.frozen_at)}
    </p>

    <section className="park-pts-result__section" aria-label={lang === 'zh' ? '活动量' : 'Activity amounts'}>
      <h3>{lang === 'zh' ? '活动量' : 'Activity amounts'}</h3>
      <div className="park-pts-result__rows">
        {inventory.activities.map(row => {
          const resolved = resolveParkPtsBinding(content, row.activity_id);
          const label = bindingByActivity.get(row.activity_id)?.label ?? resolved?.product.label
            ?? (lang === 'zh' ? '活动' : 'Activity');
          const unit = resolved?.product.product.unit ?? '';
          return <div key={row.activity_id} className="park-pts-result__row">
            <span>{label}</span>
            <strong>{formatNumber(row.amount)} {unit}</strong>
            <details><summary>{lang === 'zh' ? '标识' : 'Identity'}</summary>
              <pre>{JSON.stringify({ activity_id: row.activity_id }, null, 2)}</pre>
            </details>
          </div>;
        })}
      </div>
    </section>

    <section className="park-pts-result__section" aria-label={lang === 'zh' ? '内部交换' : 'Internal exchanges'}>
      <h3>{lang === 'zh' ? '内部交换' : 'Internal exchanges'}</h3>
      {inventory.internal_exchanges.length ? <div className="park-pts-result__rows">
        {inventory.internal_exchanges.map((row, index) => {
          const supplier = resolveParkPtsBinding(content, row.supplier_id);
          const unit = supplier?.product.product.unit ?? '';
          return <div key={`${row.supplier_id}-${row.consumer_id}-${index}`} className="park-pts-result__row">
            <span title={`${supplier?.product.label ?? ''} → ${activityLabel(content, row.consumer_id, '')}`}>
              {supplier?.product.label ?? (lang === 'zh' ? '内部流' : 'Internal flow')}
              {' → '}
              {activityLabel(content, row.consumer_id, lang === 'zh' ? '消费活动' : 'Consumer')}
            </span>
            <strong>{formatNumber(row.amount)} {unit}</strong>
            <details><summary>{lang === 'zh' ? '份额与端口' : 'Share and ports'}</summary>
              <pre>{JSON.stringify({
                supplier_id: row.supplier_id,
                supplier_port_id: row.supplier_port_id,
                consumer_id: row.consumer_id,
                input_port_id: row.input_port_id,
                share: row.share,
              }, null, 2)}</pre>
            </details>
          </div>;
        })}
      </div> : <p className="helper-text">{lang === 'zh' ? '没有内部交换。' : 'No internal exchanges.'}</p>}
    </section>

    <section className="park-pts-result__section" aria-label={lang === 'zh' ? '外部投入' : 'External inputs'}>
      <h3>{lang === 'zh' ? '外部投入' : 'External inputs'}</h3>
      {inventory.external_inputs.length ? <div className="park-pts-result__rows">
        {inventory.external_inputs.map(row => {
          const consumer = resolveParkPtsBinding(content, row.activity_id);
          const portIndex = consumer?.product.inputs.findIndex(port => port.port_id === row.port_id) ?? -1;
          const matchingLabels = new Set(content.documents.flatMap(document =>
            document.products.filter(product => product.product.flow_id === row.flow_id
              && product.product.unit === row.unit).map(product => product.label)));
          const inputLabel = matchingLabels.size === 1 ? [...matchingLabels][0]
            : portIndex >= 0 ? (lang === 'zh' ? `投入 ${portIndex + 1}` : `Input ${portIndex + 1}`)
            : (lang === 'zh' ? '外部投入' : 'External input');
          return <div key={`${row.activity_id}-${row.port_id}`} className="park-pts-result__row">
            <span>{inputLabel}</span>
            <strong>{formatNumber(row.amount)} {row.unit}</strong>
            {consumer ? <small>{lang === 'zh' ? '供给' : 'Supplied to'} {consumer.product.label}</small> : null}
            <details><summary>{lang === 'zh' ? '标识' : 'Identity'}</summary>
              <pre>{JSON.stringify({
                activity_id: row.activity_id,
                port_id: row.port_id,
                flow_id: row.flow_id,
                unit: row.unit,
              }, null, 2)}</pre>
            </details>
          </div>;
        })}
      </div> : <p className="helper-text">{lang === 'zh' ? '没有未覆盖的外部投入。' : 'No uncovered external inputs.'}</p>}
    </section>

    <section className="park-pts-result__section" aria-label={lang === 'zh' ? '基本流净量' : 'Net elementary flows'}>
      <h3>{lang === 'zh' ? '基本流净量' : 'Net elementary flows'}</h3>
      {inventory.elementary_inventory.length ? <div className="park-pts-result__rows">
        {inventory.elementary_inventory.map((row, index) => <div key={`${row.flow_id}-${row.unit}-${index}`} className="park-pts-result__row">
          <span>{lang === 'zh' ? '基本流' : 'Elementary flow'} {index + 1}</span>
          <strong className={row.amount < 0 ? 'is-negative' : row.amount > 0 ? 'is-positive' : undefined}>
            {row.amount > 0 ? '+' : ''}{formatNumber(row.amount)} {row.unit}
          </strong>
          <details><summary>{lang === 'zh' ? '标识' : 'Identity'}</summary>
            <pre>{JSON.stringify({ flow_id: row.flow_id, unit: row.unit }, null, 2)}</pre>
          </details>
        </div>)}
      </div> : <p className="helper-text">{lang === 'zh' ? '没有基本流行。' : 'No elementary rows.'}</p>}
    </section>

    <details className="park-pts-result__sources">
      <summary>{lang === 'zh' ? '来源引用' : 'Source references'}</summary>
      <div className="park-pts-result__source-list">
        {result.bindings.map(binding => <div key={binding.activity_id} className="park-pts-result__source">
          <strong>{binding.label}</strong>
          <pre>{JSON.stringify({
            activity_id: binding.activity_id,
            source_id: binding.source.source_id,
            project_id: binding.source.project_id,
            model_version_id: binding.source.model_version_id,
            artifact_id: binding.source.artifact_id,
            published_version: binding.source.published_version,
            model_version_number: binding.source.model_version_number,
            version_graph_sha256: binding.source.version_graph_sha256,
          }, null, 2)}</pre>
        </div>)}
      </div>
      <details className="park-pts-result__receipt">
        <summary>{lang === 'zh' ? '计算凭据' : 'Solve receipt'}</summary>
        <pre>{JSON.stringify(inventory.solve_receipt, null, 2)}</pre>
      </details>
    </details>
  </div>;
}

export function ParkPtsVersionsView({
  revisions,
  currentId,
  latestId,
  busy,
  onOpen,
  onDerive,
}: {
  revisions: ParkPtsRevisionSummary[];
  currentId: string | null;
  latestId: string | null;
  busy: boolean;
  onOpen: (revisionId: string) => void;
  onDerive: (revision: ParkPtsRevisionSummary) => void;
}) {
  const { lang, formatDate } = useI18n();
  if (!revisions.length) return <p className="helper-text">{lang === 'zh' ? '尚无已保存版本。' : 'No saved revisions yet.'}</p>;
  return <div className="park-pts-versions" role="list">
    {revisions.map(revision => {
      const canDerive = revision.status === 'frozen' || revision.id !== latestId;
      return <div key={revision.id} role="listitem"
        className={`park-pts-version${revision.id === currentId ? ' is-current' : ''}`}>
        <div className="park-pts-version__identity">
          <strong>{lang === 'zh' ? `版本 ${revision.number}` : `Revision ${revision.number}`}</strong>
          <span className={`park-pts-status park-pts-status--${revision.status}`}>
            {revision.status === 'frozen' ? (lang === 'zh' ? '已冻结' : 'Frozen') : (lang === 'zh' ? '草稿' : 'Draft')}
          </span>
          {revision.id === latestId ? <span className="park-pts-version__latest">{lang === 'zh' ? '最新' : 'Latest'}</span> : null}
          {revision.id === currentId ? <span className="park-pts-version__current">{lang === 'zh' ? '当前打开' : 'Open now'}</span> : null}
        </div>
        <div className="park-pts-version__dates">
          <span>{lang === 'zh' ? '创建' : 'Created'}: {formatDate(revision.created_at)}</span>
          {revision.frozen_at ? <span>{lang === 'zh' ? '冻结' : 'Frozen'}: {formatDate(revision.frozen_at)}</span> : null}
        </div>
        <div className="inline-actions">
          <Button size="small" disabled={busy} aria-label={lang === 'zh' ? `打开版本 ${revision.number}` : `Open revision ${revision.number}`}
            onClick={() => onOpen(revision.id)}>{lang === 'zh' ? '打开' : 'Open'}</Button>
          {canDerive ? <Button size="small" disabled={busy}
            onClick={() => onDerive(revision)}>{lang === 'zh' ? '基于此版本编辑' : 'Edit from this revision'}</Button> : null}
        </div>
      </div>;
    })}
  </div>;
}

/** 375px reading layout: the graph editor stays a desktop tool, but the model remains inspectable. */
export function ParkPtsCompactModel({
  content,
  facilities,
}: {
  content: ParkPtsContent;
  facilities: Record<string, string>;
}) {
  const { lang, formatNumber } = useI18n();
  if (!content.bindings.length) return <p className="helper-text">{lang === 'zh'
    ? '此版本没有活动。请在桌面宽度下编辑画布。'
    : 'This revision has no activities. Edit the canvas at desktop width.'}</p>;
  return <div className="park-pts-compact">
    <section aria-label={lang === 'zh' ? '活动' : 'Activities'}>
      <h3>{lang === 'zh' ? '活动' : 'Activities'}</h3>
      {content.bindings.map((binding, index) => {
        const resolved = resolveParkPtsBinding(content, binding.activity_id);
        return <div key={binding.activity_id} className="park-pts-compact__row">
          <strong>{resolved?.product.label ?? (lang === 'zh' ? `活动 ${index + 1}` : `Activity ${index + 1}`)}</strong>
          <span>{facilities[binding.facility_id] ?? (lang === 'zh' ? '未命名设施' : 'Unnamed facility')}</span>
          <span>{resolved?.product.product.unit ?? ''}</span>
        </div>;
      })}
    </section>
    <section aria-label={lang === 'zh' ? '连接' : 'Connections'}>
      <h3>{lang === 'zh' ? '连接' : 'Connections'}</h3>
      {content.links.length ? content.links.map((link, index) => {
        const supplier = resolveParkPtsBinding(content, link.supplier_id);
        const consumer = resolveParkPtsBinding(content, link.consumer_id);
        const input = findConsumerInput(content, link.consumer_id, link.input_port_id);
        return <div key={`${link.consumer_id}-${link.input_port_id}-${index}`} className="park-pts-compact__row">
          <strong>{supplier?.product.label ?? (lang === 'zh' ? '供应端' : 'Supply')}</strong>
          <span>{lang === 'zh' ? '至' : 'to'} {consumer?.product.label ?? (lang === 'zh' ? '消费端' : 'Consumer')}</span>
          <span>{Number((link.share * 100).toFixed(6))}% · {formatNumber((input?.amount ?? 0) * link.share)} {input?.unit ?? ''}</span>
        </div>;
      }) : <p className="helper-text">{lang === 'zh' ? '没有连接。' : 'No connections.'}</p>}
    </section>
    <p className="helper-text">{lang === 'zh' ? '画布编辑仅在桌面宽度可用。' : 'Canvas editing is available at desktop width only.'}</p>
  </div>;
}

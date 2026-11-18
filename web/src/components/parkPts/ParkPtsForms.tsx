import { Alert, Button } from '@arco-design/web-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useI18n, type Lang } from '../../i18n';
import {
  findConsumerInput,
  parseParkPtsDocument,
  remainingInputShare,
  resolveParkPtsBinding,
  validateParkPtsLink,
  type ParkPtsContent,
  type ParkPtsDocument,
  type ParkPtsEntity,
  type ParkPtsLink,
  type ParkPtsLinkError,
  type ParkPtsLinkValidation,
} from '../../api/parkPts';

const text = (lang: Lang, zh: string, en: string) => lang === 'zh' ? zh : en;

export function parkPtsLinkErrorText(code: ParkPtsLinkError, lang: Lang): string {
  const messages: Record<ParkPtsLinkError, [string, string]> = {
    supplier_missing: ['请选择供应端。', 'Choose a supply endpoint.'],
    consumer_missing: ['请选择消费端。', 'Choose a consumption endpoint.'],
    wrong_direction: ['连接方向不正确：必须从产品输出连到投入输入。', 'Wrong direction: connect a product output to an input.'],
    product_port_mismatch: ['供应端必须是该活动的产品端口。', 'The supply endpoint must be that activity product port.'],
    input_port_missing: ['消费端输入端口不属于该活动。', 'The consumption port is not an input of that activity.'],
    flow_mismatch: ['供应与消费的流或单位不一致。', 'The supply and consumption flow or unit do not match.'],
    share_invalid: ['供应份额必须在 0–100% 之间。', 'The share must be between 0 and 100%.'],
    duplicate: ['该连接已存在。', 'That connection already exists.'],
    share_exceeded: ['供应份额超过该投入的剩余额度。', 'The share exceeds the remaining budget of this input.'],
  };
  const pair = messages[code];
  return text(lang, pair[0], pair[1]);
}

function selectedDocument(documents: ParkPtsDocument[], sha: string | null): ParkPtsDocument | null {
  return documents.find(document => document.sha256 === sha) ?? null;
}

export function ParkPtsImportForm({
  documents,
  selectedSha,
  onSelect,
  onImport,
  readOnly,
}: {
  documents: ParkPtsDocument[];
  selectedSha: string | null;
  onSelect: (sha256: string) => void;
  onImport: (document: ParkPtsDocument, fileName: string) => 'added' | 'duplicate';
  readOnly: boolean;
}) {
  const { lang } = useI18n();
  const [message, setMessage] = useState<{ kind: 'error' | 'info'; body: string } | null>(null);
  const input = useRef<HTMLInputElement>(null);

  const importFile = async (file: File | undefined) => {
    if (!file) return;
    // Clearing the control lets the operator pick the same file again after any failure.
    if (input.current) input.current.value = '';
    let body = '';
    try {
      body = await file.text();
    } catch {
      setMessage({ kind: 'error', body: text(lang, '无法读取该文件，请重新选择。', 'This file could not be read; choose it again.') });
      return;
    }
    const parsed = parseParkPtsDocument(body);
    if (!parsed.ok) {
      const reason = parsed.reason === 'unreadable'
        ? text(lang, '无法读取该 JSON 文件，请选择有效的 PTS 包。', 'This is not readable JSON. Choose a valid PTS document.')
        : parsed.reason === 'unsupported'
          ? text(lang, '不支持该文件：需要 park-pts-boundary/v1 版本的 PTS 包。', 'Unsupported file: a park-pts-boundary/v1 PTS document is required.')
          : parsed.reason === 'source'
            ? text(lang, 'PTS 包缺少有效的来源信息。', 'The PTS document has no valid source block.')
            : parsed.reason === 'products'
              ? text(lang, 'PTS 包缺少有效的产品或投入信息。', 'The PTS document has no valid product or input rows.')
              : text(lang, 'PTS 包缺少有效的文档摘要。', 'The PTS document has no valid digest.');
      setMessage({ kind: 'error', body: reason });
      return;
    }
    const outcome = onImport(parsed.document, file.name);
    setMessage(outcome === 'duplicate'
      ? { kind: 'info', body: text(lang, '该 PTS 包已导入，将复用同一份文档。', 'That PTS document is already imported and will be reused.') }
      : { kind: 'info', body: text(lang, '已导入 PTS 包。', 'PTS document imported.') });
    onSelect(parsed.document.sha256);
  };

  const current = selectedDocument(documents, selectedSha);
  return <section className="park-pts-panel park-pts-import" aria-label={text(lang, '导入 PTS', 'Import PTS')}>
    <div className="park-pts-panel__head">
      <h3>{text(lang, '导入 PTS', 'Import PTS')}</h3>
      <span className="helper-text">{text(lang, '仅读取你明确选择的本地 JSON 文件。', 'Only the local JSON file you explicitly choose is read.')}</span>
    </div>
    <label className="park-pts-field">
      <span>{text(lang, '导入 PTS', 'Import PTS')}</span>
      <input ref={input} type="file" accept="application/json,.json" disabled={readOnly}
        onChange={event => { void importFile(event.target.files?.[0]); }} />
    </label>
    {message ? <Alert type={message.kind === 'error' ? 'error' : 'info'} content={message.body} /> : null}
    {documents.length ? <div className="park-pts-documents" role="radiogroup" aria-label={text(lang, '已导入的 PTS 包', 'Imported PTS documents')}>
      {documents.map(document => <label key={document.sha256} className={`park-pts-document${current?.sha256 === document.sha256 ? ' is-selected' : ''}`}>
        <input type="radio" name="park-pts-document" checked={current?.sha256 === document.sha256}
          onChange={() => onSelect(document.sha256)} />
        <span className="park-pts-document__copy">
          <strong title={document.source.source_id}>{document.source.source_id}</strong>
          <small>{text(lang,
            `发布版本 ${document.source.published_version} · 模型版本 ${document.source.model_version_number}`,
            `Published ${document.source.published_version} · Model ${document.source.model_version_number}`)}</small>
          <small>{text(lang, `${document.products.length} 个产品`, `${document.products.length} products`)}</small>
        </span>
        <details className="park-pts-document__details">
          <summary>{text(lang, '标识详情', 'Identity details')}</summary>
          <pre>{JSON.stringify({
            source_id: document.source.source_id,
            project_id: document.source.project_id,
            model_version_id: document.source.model_version_id,
            artifact_id: document.source.artifact_id,
            sha256: document.sha256,
          }, null, 2)}</pre>
        </details>
      </label>)}
    </div> : <p className="helper-text">{text(lang, '尚未导入 PTS 包。', 'No PTS document imported yet.')}</p>}
  </section>;
}

export function ParkPtsActivityForm({
  document,
  facilities,
  onAdd,
  readOnly,
}: {
  document: ParkPtsDocument | null;
  facilities: ParkPtsEntity[];
  onAdd: (facilityId: string, productPortId: string) => void;
  readOnly: boolean;
}) {
  const { lang } = useI18n();
  const [facilityId, setFacilityId] = useState('');
  const [productPortId, setProductPortId] = useState('');

  useEffect(() => {
    if (!document) {
      setProductPortId('');
      return;
    }
    setProductPortId(document.products[0]?.product.port_id ?? '');
  }, [document]);

  useEffect(() => {
    if (!facilities.some(facility => facility.id === facilityId)) {
      setFacilityId(facilities[0]?.id ?? '');
    }
  }, [facilities, facilityId]);

  const chosen = document?.products.find(item => item.product.port_id === productPortId) ?? null;
  return <section className="park-pts-panel" aria-label={text(lang, '加入画布', 'Add to canvas')}>
    <div className="park-pts-panel__head">
      <h3>{text(lang, '加入画布', 'Add to canvas')}</h3>
      {document ? <span className="helper-text" title={document.source.source_id}>{document.source.source_id}</span> : null}
    </div>
    {document ? <>
      <label className="park-pts-field">
        <span>{text(lang, '设施', 'Facility')}</span>
        <select value={facilityId} disabled={readOnly || !facilities.length}
          onChange={event => setFacilityId(event.target.value)}>
          {facilities.length === 0 ? <option value="">{text(lang, '暂无在园设施', 'No active facility in this park')}</option> : null}
          {facilities.map(facility => <option key={facility.id} value={facility.id}>{facility.name}</option>)}
        </select>
      </label>
      <label className="park-pts-field">
        <span>{text(lang, '产品', 'Product')}</span>
        <select value={productPortId} disabled={readOnly}
          onChange={event => setProductPortId(event.target.value)}>
          {document.products.map(item => <option key={item.product.port_id} value={item.product.port_id}>
            {item.label} · {item.product.unit}
          </option>)}
        </select>
      </label>
      {chosen ? <p className="helper-text">
        {text(lang, '产品单位', 'Product unit')}: {chosen.product.unit}
      </p> : null}
      <Button type="primary" disabled={readOnly || !facilityId || !productPortId}
        onClick={() => onAdd(facilityId, productPortId)}>{text(lang, '加入画布', 'Add to canvas')}</Button>
    </> : <p className="helper-text">{text(lang, '请先导入并选择一个 PTS 包。', 'Import and select a PTS document first.')}</p>}
  </section>;
}

interface SupplierOption { key: string; activityId: string; portId: string; label: string; }
interface ConsumerOption { key: string; activityId: string; portId: string; label: string; unit: string; remaining: number; }

export function ParkPtsConnectionForm({
  content,
  facilities,
  onAddLink,
  readOnly,
}: {
  content: ParkPtsContent;
  facilities: Record<string, string>;
  onAddLink: (link: ParkPtsLink) => ParkPtsLinkValidation;
  readOnly: boolean;
}) {
  const { lang } = useI18n();
  const [open, setOpen] = useState(true);
  const [supplierKey, setSupplierKey] = useState('');
  const [consumerKey, setConsumerKey] = useState('');
  const [sharePercent, setSharePercent] = useState('100');
  const [error, setError] = useState<string | null>(null);

  const suppliers = useMemo<SupplierOption[]>(() => content.bindings.flatMap((binding, index) => {
    const resolved = resolveParkPtsBinding(content, binding.activity_id);
    if (!resolved) return [];
    const facility = facilities[binding.facility_id] ?? '';
    return [{
      key: `s${index}`,
      activityId: binding.activity_id,
      portId: resolved.product.product.port_id,
      label: [resolved.product.label, resolved.product.product.unit, facility].filter(Boolean).join(' · '),
    }];
  }), [content, facilities]);

  const consumers = useMemo<ConsumerOption[]>(() => content.bindings.flatMap((binding, activityIndex) => {
    const resolved = resolveParkPtsBinding(content, binding.activity_id);
    if (!resolved) return [];
    const facility = facilities[binding.facility_id] ?? '';
    return resolved.product.inputs.map((input, inputIndex) => ({
      key: `c${activityIndex}-${inputIndex}`,
      activityId: binding.activity_id,
      portId: input.port_id,
      label: [
        resolved.product.label,
        text(lang, `投入 ${inputIndex + 1}`, `Input ${inputIndex + 1}`),
        input.unit,
        facility,
      ].filter(Boolean).join(' · '),
      unit: input.unit,
      remaining: remainingInputShare(content, binding.activity_id, input.port_id),
    }));
  }), [content, facilities, lang]);

  useEffect(() => {
    if (!suppliers.some(option => option.key === supplierKey)) setSupplierKey(suppliers[0]?.key ?? '');
  }, [supplierKey, suppliers]);
  useEffect(() => {
    if (!consumers.some(option => option.key === consumerKey)) setConsumerKey(consumers[0]?.key ?? '');
  }, [consumerKey, consumers]);

  const consumer = consumers.find(option => option.key === consumerKey) ?? null;
  useEffect(() => {
    if (consumer) setSharePercent(String(Number((consumer.remaining * 100).toFixed(6))));
  }, [consumer?.key]); // eslint-disable-line react-hooks/exhaustive-deps

  const submit = () => {
    const supplier = suppliers.find(option => option.key === supplierKey);
    if (!supplier) { setError(parkPtsLinkErrorText('supplier_missing', lang)); return; }
    if (!consumer) { setError(parkPtsLinkErrorText('consumer_missing', lang)); return; }
    const share = Number(sharePercent) / 100;
    const result = onAddLink({
      supplier_id: supplier.activityId,
      supplier_port_id: supplier.portId,
      consumer_id: consumer.activityId,
      input_port_id: consumer.portId,
      share,
    });
    if (!result.ok) { setError(parkPtsLinkErrorText(result.code, lang)); return; }
    setError(null);
    setSharePercent(String(Number((Math.max(0, consumer.remaining - share) * 100).toFixed(6))));
  };

  return <section className="park-pts-panel" aria-label={text(lang, '添加连接', 'Add connection')}>
    <div className="park-pts-panel__head">
      <h3>{text(lang, '添加连接', 'Add connection')}</h3>
      <Button size="small" onClick={() => setOpen(value => !value)} aria-expanded={open}>
        {text(lang, '添加连接', 'Add connection')}
      </Button>
    </div>
    {open ? <>
      <label className="park-pts-field">
        <span>{text(lang, '供应端', 'Supply endpoint')}</span>
        <select value={supplierKey} disabled={readOnly || !suppliers.length}
          onChange={event => setSupplierKey(event.target.value)}>
          {suppliers.length === 0 ? <option value="">{text(lang, '暂无可供应的产品', 'No product available')}</option> : null}
          {suppliers.map(option => <option key={option.key} value={option.key}>{option.label}</option>)}
        </select>
      </label>
      <label className="park-pts-field">
        <span>{text(lang, '消费端', 'Consumption endpoint')}</span>
        <select value={consumerKey} disabled={readOnly || !consumers.length}
          onChange={event => {
            setConsumerKey(event.target.value);
            const next = consumers.find(option => option.key === event.target.value);
            if (next) setSharePercent(String(Number((next.remaining * 100).toFixed(6))));
          }}>
          {consumers.length === 0 ? <option value="">{text(lang, '暂无可消费的投入', 'No input available')}</option> : null}
          {consumers.map(option => <option key={option.key} value={option.key}>{option.label}</option>)}
        </select>
      </label>
      <label className="park-pts-field">
        <span>{text(lang, '供应份额 (0–100%)', 'Share (0–100%)')}</span>
        <input type="number" min={0} max={100} step="any" value={sharePercent} disabled={readOnly}
          onChange={event => setSharePercent(event.target.value)} />
      </label>
      <p className="helper-text">{text(lang, '剩余额度', 'Remaining budget')}: {
        consumer ? `${Number((consumer.remaining * 100).toFixed(6))}%` : '—'
      }</p>
      {error ? <Alert type="error" content={error} /> : null}
      <Button type="primary" disabled={readOnly || !suppliers.length || !consumers.length}
        onClick={submit}>{text(lang, '确认连接', 'Confirm connection')}</Button>
    </> : null}
  </section>;
}

export function ParkPtsConnectionTable({
  content,
  selectedIndex,
  onSelect,
  onRemove,
  readOnly,
}: {
  content: ParkPtsContent;
  selectedIndex: number | null;
  onSelect: (index: number) => void;
  onRemove: (index: number) => void;
  readOnly: boolean;
}) {
  const { lang } = useI18n();
  if (!content.links.length) return null;
  return <section className="park-pts-panel" aria-label={text(lang, '连接', 'Connections')}>
    <div className="park-pts-panel__head">
      <h3>{text(lang, '连接', 'Connections')}</h3>
      <span className="helper-text">{text(lang, `${content.links.length} 条`, `${content.links.length} total`)}</span>
    </div>
    <div className="park-pts-connection-rows">
      {content.links.map((link, index) => {
        const supplier = resolveParkPtsBinding(content, link.supplier_id);
        const consumer = resolveParkPtsBinding(content, link.consumer_id);
        const input = findConsumerInput(content, link.consumer_id, link.input_port_id);
        return <div key={`${link.supplier_id}-${link.consumer_id}-${link.input_port_id}-${index}`}
          className={`park-pts-connection-row${selectedIndex === index ? ' is-selected' : ''}`}>
          <button type="button" className="park-pts-connection-row__main" onClick={() => onSelect(index)}>
            <strong>{supplier?.product.label ?? text(lang, '供应端', 'Supply')}</strong>
            <span>{text(lang, '至', 'to')} {consumer?.product.label ?? text(lang, '消费端', 'Consumer')}</span>
            <span>{Number((link.share * 100).toFixed(6))}% · {formatAmount((input?.amount ?? 0) * link.share)} {input?.unit ?? ''}</span>
          </button>
          <Button size="small" status="danger" disabled={readOnly}
            onClick={() => onRemove(index)}>{text(lang, '移除连接', 'Remove connection')}</Button>
        </div>;
      })}
    </div>
  </section>;
}

export function formatAmount(value: number): string {
  if (!Number.isFinite(value)) return '—';
  return new Intl.NumberFormat('zh-CN', { maximumSignificantDigits: 10 }).format(value);
}

export function ParkPtsDemandForm({
  content,
  facilities,
  onUpsert,
  onRemove,
  readOnly,
}: {
  content: ParkPtsContent;
  facilities: Record<string, string>;
  onUpsert: (activityId: string, portId: string, amount: number) => void;
  onRemove: (activityId: string, portId: string) => void;
  readOnly: boolean;
}) {
  const { lang } = useI18n();
  const [productKey, setProductKey] = useState('');
  const [amount, setAmount] = useState('');
  const [error, setError] = useState<string | null>(null);

  const products = useMemo(() => content.bindings.flatMap((binding, index) => {
    const resolved = resolveParkPtsBinding(content, binding.activity_id);
    if (!resolved) return [];
    const facility = facilities[binding.facility_id] ?? '';
    return [{
      key: `p${index}`,
      activityId: binding.activity_id,
      portId: resolved.product.product.port_id,
      label: [resolved.product.label, facility].filter(Boolean).join(' · '),
      unit: resolved.product.product.unit,
    }];
  }), [content, facilities]);

  useEffect(() => {
    if (!products.some(product => product.key === productKey)) setProductKey(products[0]?.key ?? '');
  }, [productKey, products]);
  const chosen = products.find(product => product.key === productKey) ?? null;

  const save = () => {
    if (!chosen) return;
    const parsed = Number(amount);
    if (!Number.isFinite(parsed) || parsed < 0) {
      setError(text(lang, '交付量必须是非负数字。', 'The delivered amount must be a non-negative number.'));
      return;
    }
    onUpsert(chosen.activityId, chosen.portId, parsed);
    setError(null);
  };

  return <section className="park-pts-panel" aria-label={text(lang, '外部需求', 'External demand')}>
    <div className="park-pts-panel__head"><h3>{text(lang, '外部需求', 'External demand')}</h3></div>
    <label className="park-pts-field">
      <span>{text(lang, '交付产品', 'Delivered product')}</span>
      <select value={productKey} disabled={readOnly || !products.length}
        onChange={event => setProductKey(event.target.value)}>
        {products.length === 0 ? <option value="">{text(lang, '请先加入活动', 'Add an activity first')}</option> : null}
        {products.map(product => <option key={product.key} value={product.key}>{product.label}</option>)}
      </select>
    </label>
    <label className="park-pts-field">
      <span>{text(lang, '交付量', 'Delivered amount')}</span>
      <span className="park-pts-inline-field">
        <input type="number" min={0} step="any" value={amount} disabled={readOnly || !chosen}
          onChange={event => setAmount(event.target.value)} />
        <span>{chosen?.unit ?? ''}</span>
      </span>
    </label>
    {error ? <Alert type="error" content={error} /> : null}
    <Button disabled={readOnly || !chosen} onClick={save}>{text(lang, '保存需求', 'Save demand')}</Button>
    {content.demand.length ? <div className="park-pts-demand-rows">
      {content.demand.map(row => {
        const resolved = resolveParkPtsBinding(content, row.activity_id);
        const facility = resolved ? facilities[resolved.binding.facility_id] ?? '' : '';
        return <div key={`${row.activity_id}-${row.port_id}`} className="park-pts-demand-row">
          <span>{[resolved?.product.label ?? text(lang, '交付产品', 'Product'), facility].filter(Boolean).join(' · ')}</span>
          <strong>{formatAmount(row.amount)} {resolved?.product.product.unit ?? ''}</strong>
          <Button size="small" status="danger" disabled={readOnly}
            onClick={() => onRemove(row.activity_id, row.port_id)}>{text(lang, '移除需求', 'Remove')}</Button>
        </div>;
      })}
    </div> : null}
  </section>;
}

export type ParkPtsInspectorSelection =
  | { kind: 'activity'; activityId: string }
  | { kind: 'connection'; index: number }
  | null;

export function ParkPtsInspector({
  selection,
  content,
  facilities,
  periodStart,
  periodEnd,
  readOnly,
  onUpdateShare,
  onRemoveLink,
}: {
  selection: ParkPtsInspectorSelection;
  content: ParkPtsContent;
  facilities: Record<string, string>;
  periodStart: string;
  periodEnd: string;
  readOnly: boolean;
  onUpdateShare: (index: number, share: number) => ParkPtsLinkValidation;
  onRemoveLink: (index: number) => void;
}) {
  const { lang } = useI18n();
  const [sharePercent, setSharePercent] = useState('');
  const [error, setError] = useState<string | null>(null);
  const connectionIndex = selection?.kind === 'connection' ? selection.index : null;
  const connection = connectionIndex === null ? null : content.links[connectionIndex] ?? null;
  const activity = selection?.kind === 'activity'
    ? resolveParkPtsBinding(content, selection.activityId)
    : null;
  const input = connection ? findConsumerInput(content, connection.consumer_id, connection.input_port_id) : null;

  useEffect(() => {
    setSharePercent(connection ? String(Number((connection.share * 100).toFixed(6))) : '');
    setError(null);
  }, [connection]);

  if (!selection) return <aside className="park-pts-inspector" aria-label={text(lang, '检查器', 'Inspector')}>
    <p className="helper-text">{text(lang, '选择一个活动或连接以查看详情。', 'Select an activity or connection to inspect it.')}</p>
  </aside>;

  if (activity) return <aside className="park-pts-inspector" aria-label={text(lang, '检查器', 'Inspector')}>
    <h3>{text(lang, '所选活动', 'Selected activity')}</h3>
    <dl className="park-pts-inspector__facts">
      <div><dt>{text(lang, '产品', 'Product')}</dt><dd>{activity.product.label}</dd></div>
      <div><dt>{text(lang, '设施', 'Facility')}</dt><dd>{facilities[activity.binding.facility_id] ?? text(lang, '未命名设施', 'Unnamed facility')}</dd></div>
      <div><dt>{text(lang, '单位', 'Unit')}</dt><dd>{activity.product.product.unit}</dd></div>
      <div><dt>{text(lang, '期间', 'Period')}</dt><dd>{periodStart} – {periodEnd}</dd></div>
    </dl>
    {activity.product.inputs.length ? <div className="park-pts-inspector__inputs">
      <h4>{text(lang, '投入', 'Inputs')}</h4>
      {activity.product.inputs.map((row, index) => <div key={row.port_id} className="park-pts-inspector__input-row">
        <span>{text(lang, `投入 ${index + 1}`, `Input ${index + 1}`)}</span>
        <strong>{formatAmount(row.amount)} {row.unit}</strong>
      </div>)}
    </div> : null}
    <details className="park-pts-inspector__details">
      <summary>{text(lang, '来源引用', 'Source reference')}</summary>
      <pre>{JSON.stringify({
        source_id: activity.document.source.source_id,
        project_id: activity.document.source.project_id,
        model_version_id: activity.document.source.model_version_id,
        artifact_id: activity.document.source.artifact_id,
        sha256: activity.document.sha256,
        product_port_id: activity.product.product.port_id,
        inputs: activity.product.inputs.map(input => ({
          port_id: input.port_id,
          flow_id: input.flow_id,
          unit: input.unit,
          amount: input.amount,
        })),
      }, null, 2)}</pre>
    </details>
  </aside>;

  if (connection && connectionIndex !== null) {
    const supplier = resolveParkPtsBinding(content, connection.supplier_id);
    const consumer = resolveParkPtsBinding(content, connection.consumer_id);
    const amount = (input?.amount ?? 0) * connection.share;
    return <aside className="park-pts-inspector" aria-label={text(lang, '检查器', 'Inspector')}>
      <h3>{text(lang, '所选连接', 'Selected connection')}</h3>
      <dl className="park-pts-inspector__facts">
        <div><dt>{text(lang, '供应端', 'Supply endpoint')}</dt><dd>{supplier?.product.label ?? '—'}</dd></div>
        <div><dt>{text(lang, '消费端', 'Consumption endpoint')}</dt><dd>{consumer?.product.label ?? '—'}</dd></div>
        <div><dt>{text(lang, '连接数量（按消费单位）', 'Linked amount (per consumer unit)')}</dt>
          <dd>{formatAmount(amount)} {input?.unit ?? ''}</dd></div>
      </dl>
      <label className="park-pts-field">
        <span>{text(lang, '供应份额 (0–100%)', 'Share (0–100%)')}</span>
        <input type="number" min={0} max={100} step="any" value={sharePercent} disabled={readOnly}
          onChange={event => setSharePercent(event.target.value)} />
      </label>
      {error ? <Alert type="error" content={error} /> : null}
      <div className="inline-actions">
        <Button size="small" disabled={readOnly} onClick={() => {
          const result = onUpdateShare(connectionIndex, Number(sharePercent) / 100);
          setError(result.ok ? null : parkPtsLinkErrorText(result.code, lang));
        }}>{text(lang, '应用份额', 'Apply share')}</Button>
        <Button size="small" status="danger" disabled={readOnly}
          onClick={() => onRemoveLink(connectionIndex)}>{text(lang, '移除连接', 'Remove connection')}</Button>
      </div>
      <details className="park-pts-inspector__details">
        <summary>{text(lang, '端口标识', 'Port identities')}</summary>
        <pre>{JSON.stringify({
          supplier_activity_id: connection.supplier_id,
          supplier_port_id: connection.supplier_port_id,
          consumer_activity_id: connection.consumer_id,
          input_port_id: connection.input_port_id,
          share: connection.share,
        }, null, 2)}</pre>
      </details>
    </aside>;
  }

  return <aside className="park-pts-inspector" aria-label={text(lang, '检查器', 'Inspector')}>
    <Alert type="warning" content={selection.kind === 'activity'
      ? text(lang, '所选活动已不存在。', 'The selected activity no longer exists.')
      : text(lang, '所选连接已不存在。', 'The selected connection no longer exists.')} />
  </aside>;
}

/** Shared local edit feedback used before a save; the server still validates the same identities. */
export function validateLinkForEditing(content: ParkPtsContent, link: ParkPtsLink, excludeIndex = -1): ParkPtsLinkValidation {
  return validateParkPtsLink(content, link, { excludeIndex });
}

import { Alert, Button, Modal } from '@arco-design/web-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo, useState, type MouseEvent } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { api } from '../api/client';
import {
  frozenModelEditorApi,
  frozenModelSolveIdempotencyKey,
  operationBatchIdempotencyKey,
  type FrozenModelAmountEdit,
  type FrozenModelDemandItem,
  type FrozenModelOperationBatchResult,
} from '../api/frozenModelEditor';
import type { SolvedSystemSnapshot, SystemModel, SystemRevision } from '../api/types';
import { FrozenModelCanvas } from '../components/frozenModel/FrozenModelCanvas';
import {
  FrozenModelInventory,
  selectFrozenGraph,
  type FrozenReferenceProduct,
} from '../components/frozenModel/FrozenModelInventory';
import { ErrorState, LoadingState } from '../components/ui/States';
import { PageHeader } from '../components/ui/PageHeader';
import { StatusBadge } from '../components/ui/StatusBadge';
import { useNarrowViewport } from '../hooks/useNarrowViewport';
import { useI18n, type Lang } from '../i18n';
import '../styles/frozenModelEditor.css';

type EditorView = 'canvas' | 'inventory' | 'versions';

const VIEW_LABELS: Record<EditorView, [string, string]> = {
  inventory: ['库存', 'Inventory'],
  canvas: ['画布', 'Canvas'],
  versions: ['版本', 'Versions'],
};

const tr = (lang: Lang, zh: string, en: string) => lang === 'zh' ? zh : en;

function readView(value: string | null): EditorView {
  return value === 'canvas' || value === 'versions' ? value : 'inventory';
}

function revisionKindLabel(kind: string, lang: Lang): string {
  const pairs: Record<string, [string, string]> = {
    base: ['基线版本', 'Base version'],
    operation: ['操作版本', 'Operation revision'],
    operation_batch: ['批量操作版本', 'Operation batch revision'],
    data: ['数据版本', 'Data revision'],
    modeling: ['建模版本', 'Modelling revision'],
  };
  const pair = pairs[kind];
  return pair ? pair[lang === 'zh' ? 0 : 1] : kind;
}

function validDraftAmount(raw: string | undefined): number | null {
  if (raw === undefined || raw.trim() === '') return null;
  const amount = Number(raw);
  return Number.isFinite(amount) && amount >= 0 ? amount : null;
}

function amountChanges(parent: SystemRevision | null, child: SystemRevision | null, lang: Lang) {
  if (!parent?.graph_snapshot || !child?.graph_snapshot) return [];
  const parentRows = selectFrozenGraph(parent.graph_snapshot, lang, false).rows;
  const childRows = selectFrozenGraph(child.graph_snapshot, lang, false).rows;
  const parentByKey = new Map(parentRows.map(row => [row.key, row]));
  return childRows.flatMap(row => {
    const before = parentByKey.get(row.key);
    if (!before || before.sourceAmount === null || row.sourceAmount === null) return [];
    if (before.sourceAmount === row.sourceAmount) return [];
    return [{
      key: row.key,
      processName: row.processName,
      flowName: row.flowName,
      unit: row.unit,
      before: before.sourceAmount,
      after: row.sourceAmount,
    }];
  });
}

interface VersionPaneProps {
  applicationId: string;
  lang: Lang;
  revisions: SystemRevision[];
  selectedRevision: SystemRevision;
  snapshots: SolvedSystemSnapshot[];
  snapshotsLoading: boolean;
  snapshotsError: unknown;
  onRetrySnapshots: () => void;
  formatNumber: (value: number | null | undefined) => string;
  formatDate: (value: string | null | undefined) => string;
}

function VersionPane({
  applicationId,
  lang,
  revisions,
  selectedRevision,
  snapshots,
  snapshotsLoading,
  snapshotsError,
  onRetrySnapshots,
  formatNumber,
  formatDate,
}: VersionPaneProps) {
  const byId = new Map(revisions.map(revision => [revision.id, revision]));
  const chain: SystemRevision[] = [];
  const seen = new Set<string>();
  let cursor: SystemRevision | undefined = selectedRevision;
  while (cursor && !seen.has(cursor.id)) {
    seen.add(cursor.id);
    chain.push(cursor);
    cursor = cursor.parent_revision_id ? byId.get(cursor.parent_revision_id) : undefined;
  }
  const parentRevision = selectedRevision.parent_revision_id
    ? byId.get(selectedRevision.parent_revision_id) ?? null
    : null;
  const changes = useMemo(
    () => amountChanges(parentRevision, selectedRevision, lang),
    [lang, parentRevision, selectedRevision],
  );
  const differenceUnavailable = Boolean(selectedRevision.parent_revision_id) && !parentRevision;
  return <section className="frozen-versions section-panel">
    <div className="frozen-versions__head">
      <h2>{tr(lang, '版本链', 'Version chain')}</h2>
      <p className="helper-text">{tr(lang,
        '冻结结果按精确的数据版本标识列出，一个数据版本可以对应一个或多个冻结结果。',
        'Frozen results are listed by the exact data revision identity; one revision can have one or more frozen results.')}</p>
    </div>
    <div className="frozen-versions__difference">
      <h3>{tr(lang, '数量差异', 'Amount difference')}</h3>
      {!selectedRevision.parent_revision_id
        ? <p className="helper-text">{tr(lang, '这是基线版本，没有父版本可比较。', 'This is the base version, so there is no parent to compare.')}</p>
        : differenceUnavailable
          ? <p className="helper-text">{tr(lang, '父版本不在当前可读版本列表中。', 'The parent revision is not in the currently readable revision list.')}</p>
          : changes.length === 0
            ? <p className="helper-text">{tr(lang, '该版本与父版本之间没有基础流数量差异。', 'There is no elementary amount difference between this revision and its parent.')}</p>
            : <div className="frozen-versions__scroll">
              <table className="frozen-versions__table">
                <thead><tr>
                  <th scope="col">{tr(lang, '过程', 'Process')}</th>
                  <th scope="col">{tr(lang, '流', 'Flow')}</th>
                  <th scope="col">{tr(lang, '源数量', 'Source amount')}</th>
                  <th scope="col">{tr(lang, '子版本数量', 'Child amount')}</th>
                  <th scope="col">{tr(lang, '单位', 'Unit')}</th>
                </tr></thead>
                <tbody>
                  {changes.map(change => <tr key={change.key}>
                    <td>{change.processName}</td>
                    <td>{change.flowName}</td>
                    <td>{formatNumber(change.before)}</td>
                    <td>{formatNumber(change.after)}</td>
                    <td>{change.unit || '—'}</td>
                  </tr>)}
                </tbody>
              </table>
            </div>}
      {changes.length > 0 ? <details className="frozen-versions__raw">
        <summary>{tr(lang, '精确过程/端口标识', 'Exact process/port identities')}</summary>
        <ul>{changes.map(change => <li key={change.key}>{change.key}</li>)}</ul>
      </details> : null}
    </div>
    {snapshotsLoading ? <LoadingState rows={2} /> : snapshotsError ? <ErrorState error={snapshotsError} onRetry={onRetrySnapshots} /> : null}
    <ol className="frozen-versions__chain">
      {chain.map((revision, index) => {
        const frozen = snapshots.filter(snapshot =>
          snapshot.application_id === applicationId && snapshot.system_revision_id === revision.id);
        return <li key={revision.id} className={index === 0 ? 'is-current' : undefined}>
          <div className="frozen-versions__item-head">
            <strong>{tr(lang, '数据版本', 'Data version')} v{revision.revision_number}</strong>
            <span>{revision.label || revisionKindLabel(revision.revision_kind, lang)}</span>
            <StatusBadge status={revision.status} />
            <span className="helper-text">{formatDate(revision.created_at)}</span>
          </div>
          <p className="helper-text">
            {revision.parent_revision_id
              ? tr(lang, `父版本 v${byId.get(revision.parent_revision_id)?.revision_number ?? '—'}`,
                `Parent v${byId.get(revision.parent_revision_id)?.revision_number ?? '—'}`)
              : tr(lang, '基线版本', 'Base version')}
          </p>
          <div className="frozen-versions__results">
            <span>{tr(lang, '冻结结果', 'Frozen results')}</span>
            {frozen.length
              ? frozen.map(snapshot => <Link key={snapshot.id}
                to={`/applications/${encodeURIComponent(applicationId)}/results?snapshot=${encodeURIComponent(snapshot.id)}&view=mfa`}>
                {tr(lang, '查看冻结结果', 'View frozen result')}
              </Link>)
              : <span className="helper-text">{tr(lang, '暂无冻结结果', 'No frozen result yet')}</span>}
          </div>
          <details className="frozen-versions__raw">
            <summary>{tr(lang, '原始标识', 'Raw identifiers')}</summary>
            <dl>
              <dt>{tr(lang, '版本标识', 'Revision id')}</dt><dd>{revision.id}</dd>
              <dt>{tr(lang, '内容摘要', 'Content hash')}</dt><dd>{revision.content_sha256}</dd>
              <dt>{tr(lang, '图摘要', 'Graph hash')}</dt><dd>{revision.graph_sha256}</dd>
            </dl>
          </details>
        </li>;
      })}
    </ol>
  </section>;
}

export function FrozenModelEditorPage() {
  const { applicationId = '' } = useParams();
  const [searchParams, setSearchParams] = useSearchParams();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { lang, formatNumber, formatDate } = useI18n();
  const narrow = useNarrowViewport(767);

  const applicationQuery = useQuery({
    queryKey: ['application', applicationId, lang],
    queryFn: () => api.application(applicationId, lang),
    enabled: Boolean(applicationId),
  });
  const modelsQuery = useQuery({
    queryKey: ['models', applicationId],
    queryFn: () => api.models(applicationId),
    enabled: Boolean(applicationId) && applicationQuery.isSuccess,
  });
  const accessibleModels = useMemo(
    () => (modelsQuery.data ?? []).filter(model => model.application_id === applicationId),
    [applicationId, modelsQuery.data],
  );
  const requestedModelId = searchParams.get('model') ?? '';
  const selectedModel = requestedModelId
    ? accessibleModels.find(model => model.id === requestedModelId) ?? null
    : accessibleModels[0] ?? null;
  const modelSelectionInvalid = Boolean(requestedModelId) && modelsQuery.isSuccess && !selectedModel;

  const revisionsQuery = useQuery({
    queryKey: ['revisions', selectedModel?.id],
    queryFn: () => api.revisions(selectedModel!.id),
    enabled: Boolean(selectedModel),
  });
  const orderedRevisions = useMemo(
    () => (revisionsQuery.data ?? [])
      .filter(revision => !selectedModel || revision.system_model_id === selectedModel.id)
      .slice()
      .sort((left, right) => left.revision_number - right.revision_number),
    [revisionsQuery.data, selectedModel],
  );
  const requestedRevisionId = searchParams.get('revision') ?? '';
  const selectedRevision = requestedRevisionId
    ? orderedRevisions.find(revision => revision.id === requestedRevisionId) ?? null
    : orderedRevisions.at(-1) ?? null;
  const revisionSelectionInvalid = Boolean(requestedRevisionId)
    && revisionsQuery.isSuccess
    && !selectedRevision;

  const snapshotsQuery = useQuery({
    queryKey: ['solved-snapshots', applicationId],
    queryFn: () => api.solvedSnapshots(applicationId),
    enabled: Boolean(applicationId),
  });
  const snapshots = useMemo(
    () => (snapshotsQuery.data ?? []).filter(snapshot => snapshot.application_id === applicationId),
    [applicationId, snapshotsQuery.data],
  );

  const view = readView(searchParams.get('view'));
  const locked = Boolean(applicationQuery.data?.context.template_locked);
  const readOnly = locked || narrow;
  const graph = selectedRevision?.graph_snapshot;
  const parsed = useMemo(
    () => selectFrozenGraph(graph, lang, locked),
    [graph, lang, locked],
  );

  const [deriving, setDeriving] = useState(false);
  const [draftValues, setDraftValues] = useState<Record<string, string>>({});
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [savedNotice, setSavedNotice] = useState<string | null>(null);
  const [selectedReference, setSelectedReference] = useState('');
  const [demandAmount, setDemandAmount] = useState('');
  const [pending, setPending] = useState<null | { kind: 'model' | 'revision' | 'navigate'; value: string }>(null);

  const invalidDraft = useMemo(() => deriving && parsed.rows.some(row => {
    if (!row.editable) return false;
    const raw = draftValues[row.key];
    // A cleared or non-numeric draft cannot be saved as a finite amount.
    return raw !== undefined && validDraftAmount(raw) === null;
  }), [deriving, draftValues, parsed.rows]);
  const changedEdits = useMemo<FrozenModelAmountEdit[]>(() => {
    if (!deriving) return [];
    return parsed.rows.flatMap(row => {
      if (!row.editable) return [];
      const amount = validDraftAmount(draftValues[row.key]);
      if (amount === null) return [];
      if (row.sourceAmount !== null && amount === row.sourceAmount) return [];
      return [{ process_id: row.nodeId, port_id: row.portId, amount }];
    }).sort((left, right) =>
      `${left.process_id}::${left.port_id}`.localeCompare(`${right.process_id}::${right.port_id}`));
  }, [deriving, draftValues, parsed.rows]);
  const dirty = deriving && changedEdits.length > 0;
  // A valid, unchanged draft is not a pending edit, so it must not block leaving or freezing.
  const pendingDraft = dirty || invalidDraft;

  useEffect(() => {
    setDeriving(false);
    setDraftValues({});
    setSelectedNodeId(null);
  }, [selectedModel?.id, selectedRevision?.id]);

  useEffect(() => {
    if (!pendingDraft) return undefined;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [pendingDraft]);

  const referenceProducts = parsed.referenceProducts;
  useEffect(() => {
    if (!referenceProducts.length) {
      setSelectedReference('');
      return;
    }
    setSelectedReference(previous => referenceProducts.some(item => item.value === previous)
      ? previous
      : referenceProducts[0].value);
  }, [referenceProducts]);
  const selectedReferenceProduct: FrozenReferenceProduct | null =
    referenceProducts.find(item => item.value === selectedReference) ?? null;
  useEffect(() => {
    if (!selectedReferenceProduct) {
      setDemandAmount('');
      return;
    }
    setDemandAmount(previous => {
      const parsedPrevious = Number(previous);
      if (previous.trim() && Number.isFinite(parsedPrevious) && parsedPrevious > 0) return previous;
      return selectedReferenceProduct.amount !== null && selectedReferenceProduct.amount > 0
        ? String(selectedReferenceProduct.amount)
        : '1';
    });
  }, [selectedReferenceProduct]);

  const saveMutation = useMutation<FrozenModelOperationBatchResult, Error, void>({
    mutationFn: async () => {
      if (!selectedModel || !selectedRevision) {
        throw new Error(tr(lang, '当前模型或数据版本不可用。', 'The current model or data version is unavailable.'));
      }
      if (!deriving) {
        throw new Error(tr(lang, '请先从此版本派生草稿。', 'Derive a draft from this version first.'));
      }
      if (invalidDraft) {
        throw new Error(tr(lang, '草稿数量必须是有效的非负数字。', 'Draft amounts must be finite non-negative numbers.'));
      }
      if (!changedEdits.length) {
        throw new Error(tr(lang, '没有需要保存的草稿数量。', 'There are no draft amounts to save.'));
      }
      const operations = changedEdits.map(edit => ({
        operation_type: 'flow.update_port' as const,
        payload: {
          process_id: edit.process_id,
          port_id: edit.port_id,
          changes: { amount: edit.amount },
        },
      }));
      const idempotencyKey = await operationBatchIdempotencyKey(
        selectedModel.id, selectedRevision.id, selectedRevision.content_sha256, changedEdits);
      const result = await frozenModelEditorApi.operationBatch(selectedModel.id, {
        parent_revision_id: selectedRevision.id,
        expected_parent_content_sha256: selectedRevision.content_sha256,
        idempotency_key: idempotencyKey,
        operations,
        label: tr(lang, '库存数量调整', 'Inventory amount adjustment'),
      });
      if (result.revision.system_model_id !== selectedModel.id
        || result.revision.parent_revision_id !== selectedRevision.id) {
        throw new Error(tr(lang,
          '保存返回的版本与当前模型或父版本不一致，未切换到新版本。',
          'The saved revision does not match this model and parent, so the editor did not switch to it.'));
      }
      return result;
    },
    onSuccess: result => {
      if (!selectedModel) return;
      // Keep the returned child in the scoped cache so the URL switch resolves immediately.
      queryClient.setQueryData<SystemRevision[]>(['revisions', selectedModel.id], previous => {
        if (!previous) return [result.revision];
        return previous.some(item => item.id === result.revision.id)
          ? previous.map(item => item.id === result.revision.id ? result.revision : item)
          : [...previous, result.revision];
      });
      setSearchParams(previous => {
        const next = new URLSearchParams(previous);
        next.set('model', selectedModel.id);
        next.set('revision', result.revision.id);
        if (!next.get('view')) next.set('view', view);
        return next;
      }, { replace: true });
      setSavedNotice(tr(lang, '已保存子版本；旧版本保持可读。', 'Child revision saved; the old revision remains readable.'));
      setDeriving(false);
      setDraftValues({});
      setSelectedNodeId(null);
    },
  });

  const freezeMutation = useMutation<SolvedSystemSnapshot, Error, void>({
    mutationFn: async () => {
      if (!selectedRevision) {
        throw new Error(tr(lang, '当前数据版本不可用。', 'The current data version is unavailable.'));
      }
      if (pendingDraft) {
        throw new Error(tr(lang, '请先保存草稿后再冻结计算。', 'Save the draft before freezing a calculation.'));
      }
      if (!selectedReferenceProduct) {
        throw new Error(tr(lang,
          '没有可用的精确参考产品输出，无法冻结计算。',
          'No exact reference product output is available, so the calculation cannot be frozen.'));
      }
      const amount = Number(demandAmount);
      if (!Number.isFinite(amount) || amount <= 0) {
        throw new Error(tr(lang, '交付量必须是大于零的数字。', 'Delivery amount must be a number greater than zero.'));
      }
      const demand: FrozenModelDemandItem = {
        reference_exchange_id: selectedReferenceProduct.value,
        amount,
        unit: selectedReferenceProduct.unit,
      };
      const idempotencyKey = await frozenModelSolveIdempotencyKey(
        applicationId, selectedRevision.id, demand);
      const result = await frozenModelEditorApi.solve(applicationId, selectedRevision.id, {
        demand: [demand],
        idempotency_key: idempotencyKey,
      });
      if (!result?.id || result.system_revision_id !== selectedRevision.id) {
        throw new Error(tr(lang,
          '冻结结果没有对应到当前数据版本，未记录为已冻结。',
          'The frozen result does not belong to the current data revision, so it is not shown as frozen.'));
      }
      return result;
    },
    onSuccess: result => {
      queryClient.setQueryData<SolvedSystemSnapshot[]>(['solved-snapshots', applicationId], previous => {
        if (!previous) return [result];
        return previous.some(item => item.id === result.id)
          ? previous.map(item => item.id === result.id ? result : item)
          : [...previous, result];
      });
    },
  });

  useEffect(() => {
    // A mutation result belongs to the revision that produced it, never to the newly selected one.
    saveMutation.reset();
    freezeMutation.reset();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedRevision?.id]);

  const applyModelChange = (modelId: string) => {
    setDeriving(false);
    setDraftValues({});
    setSavedNotice(null);
    setSearchParams(previous => {
      const next = new URLSearchParams(previous);
      next.set('model', modelId);
      next.delete('revision');
      if (!next.get('view')) next.set('view', view);
      return next;
    });
  };
  const applyRevisionChange = (revisionId: string) => {
    setDeriving(false);
    setDraftValues({});
    setSavedNotice(null);
    setSearchParams(previous => {
      const next = new URLSearchParams(previous);
      if (selectedModel) next.set('model', selectedModel.id);
      next.set('revision', revisionId);
      if (!next.get('view')) next.set('view', view);
      return next;
    });
  };
  const requestModelChange = (modelId: string) => {
    if (modelId === selectedModel?.id || saveMutation.isPending || freezeMutation.isPending) return;
    if (pendingDraft) {
      setPending({ kind: 'model', value: modelId });
      return;
    }
    applyModelChange(modelId);
  };
  const requestRevisionChange = (revisionId: string) => {
    if (revisionId === selectedRevision?.id || saveMutation.isPending || freezeMutation.isPending) return;
    if (pendingDraft) {
      setPending({ kind: 'revision', value: revisionId });
      return;
    }
    applyRevisionChange(revisionId);
  };
  const confirmPending = () => {
    const action = pending;
    setPending(null);
    if (!action) return;
    if (action.kind === 'navigate') {
      if (action.value) navigate(action.value);
      return;
    }
    if (action.kind === 'model') applyModelChange(action.value);
    else applyRevisionChange(action.value);
  };
  const guardBack = (event: MouseEvent<HTMLAnchorElement>) => {
    if (saveMutation.isPending || freezeMutation.isPending) {
      event.preventDefault();
      return;
    }
    if (pendingDraft) {
      event.preventDefault();
      setPending({ kind: 'navigate', value: event.currentTarget.getAttribute('href') ?? '' });
    }
  };
  const applyView = (next: EditorView) => {
    setSearchParams(previous => {
      const params = new URLSearchParams(previous);
      params.set('view', next);
      return params;
    });
  };
  const derive = () => {
    if (readOnly) return;
    setDraftValues(Object.fromEntries(parsed.rows
      .filter(row => row.editable)
      .map(row => [row.key, row.sourceAmount === null ? '' : String(row.sourceAmount)] as const)));
    setDeriving(true);
    setSavedNotice(null);
  };
  const handleSave = () => {
    if (saveMutation.isPending) return;
    saveMutation.mutate();
  };
  const handleFreeze = () => {
    if (freezeMutation.isPending) return;
    freezeMutation.mutate();
  };

  const backLink = <Link className="frozen-editor__back" to={`/applications/${encodeURIComponent(applicationId)}/workbench`}
    onClick={guardBack}>{tr(lang, '返回应用', 'Back to application')}</Link>;

  if (!applicationId) {
    return <main className="app-page frozen-editor-page"><Alert type="error"
      content={tr(lang, '缺少应用标识，无法打开模型编辑器。', 'The application identity is missing.')} /></main>;
  }
  if (applicationQuery.isLoading) {
    return <main className="app-page frozen-editor-page"><LoadingState /></main>;
  }
  if (applicationQuery.isError) {
    return <main className="app-page frozen-editor-page">
      <ErrorState error={applicationQuery.error} onRetry={() => applicationQuery.refetch()} />
      {backLink}
    </main>;
  }
  if (!applicationQuery.data) {
    return <main className="app-page frozen-editor-page">
      <Alert type="error" content={tr(lang, '该应用不存在或当前不可访问。', 'This application does not exist or is not accessible.')} />
      {backLink}
    </main>;
  }
  if (modelsQuery.isLoading) {
    return <main className="app-page frozen-editor-page"><LoadingState /></main>;
  }
  if (modelsQuery.isError) {
    return <main className="app-page frozen-editor-page">
      <ErrorState error={modelsQuery.error} onRetry={() => modelsQuery.refetch()} />
      {backLink}
    </main>;
  }
  if (!accessibleModels.length) {
    return <main className="app-page frozen-editor-page">
      <PageHeader title={tr(lang, '模型数据编辑', 'Model data editor')} description={applicationQuery.data.name}
        action={backLink} />
      <Alert type="info" content={tr(lang,
        '当前应用没有可访问的模型。请先在应用中关联模型后再使用模型数据编辑。',
        'This application has no accessible model. Link a model to the application before using the model data editor.')} />
    </main>;
  }
  if (modelSelectionInvalid || !selectedModel) {
    return <main className="app-page frozen-editor-page">
      <PageHeader title={tr(lang, '模型数据编辑', 'Model data editor')} description={applicationQuery.data.name}
        action={backLink} />
      <Alert type="error" content={tr(lang,
        '所请求的模型不属于当前应用或已不可访问，未读取任何不匹配的版本。',
        'The requested model does not belong to this application or is unavailable; no mismatched revision was read.')}
        action={<Button onClick={() => setSearchParams(previous => {
          const next = new URLSearchParams(previous);
          next.delete('model');
          next.delete('revision');
          return next;
        })}>{tr(lang, '清除选择', 'Clear selection')}</Button>} />
    </main>;
  }
  if (revisionsQuery.isLoading) {
    return <main className="app-page frozen-editor-page"><LoadingState /></main>;
  }
  if (revisionsQuery.isError) {
    return <main className="app-page frozen-editor-page">
      <ErrorState error={revisionsQuery.error} onRetry={() => revisionsQuery.refetch()} />
      {backLink}
    </main>;
  }
  if (!orderedRevisions.length) {
    return <main className="app-page frozen-editor-page">
      <PageHeader title={tr(lang, '模型数据编辑', 'Model data editor')} description={applicationQuery.data.name}
        action={backLink} />
      <Alert type="info" content={tr(lang,
        '该模型还没有可访问的数据版本。',
        'This model has no accessible data revision yet.')} />
    </main>;
  }
  if (revisionSelectionInvalid || !selectedRevision) {
    return <main className="app-page frozen-editor-page">
      <PageHeader title={tr(lang, '模型数据编辑', 'Model data editor')} description={applicationQuery.data.name}
        action={backLink} />
      <Alert type="error" content={tr(lang,
        '所请求的数据版本不可用或不属于当前模型，未读取该版本。',
        'The requested data revision is unavailable or does not belong to this model, so it was not read.')}
        action={<Button onClick={() => setSearchParams(previous => {
          const next = new URLSearchParams(previous);
          next.delete('revision');
          return next;
        })}>{tr(lang, '使用最新版本', 'Use latest version')}</Button>} />
    </main>;
  }

  const graphAvailable = Boolean(graph && typeof graph === 'object');
  const revisionSnapshots = snapshots.filter(snapshot => snapshot.system_revision_id === selectedRevision.id);
  return <main className="app-page frozen-editor-page">
    <PageHeader
      title={tr(lang, '模型数据编辑', 'Model data editor')}
      description={`${applicationQuery.data.name} · ${selectedModel.name} · ${tr(lang, '数据版本', 'Data version')} v${selectedRevision.revision_number}`}
      action={backLink}
    />
    <section className="frozen-editor__selection section-panel">
      <div className="frozen-editor__selectors">
        <label className="frozen-editor__field">
          <span>{tr(lang, '模型', 'Model')}</span>
          <select aria-label={tr(lang, '模型', 'Model')} value={selectedModel.id}
            onChange={event => requestModelChange(event.target.value)}
            disabled={saveMutation.isPending || freezeMutation.isPending}>
            {accessibleModels.map(model => <option key={model.id} value={model.id}>
              {model.name} · {tr(lang, '来源', 'Source')}: {sourceLabel(model, lang)}
            </option>)}
          </select>
        </label>
        <label className="frozen-editor__field">
          <span>{tr(lang, '数据版本', 'Data version')}</span>
          <select aria-label={tr(lang, '数据版本', 'Data version')} value={selectedRevision.id}
            onChange={event => requestRevisionChange(event.target.value)}
            disabled={saveMutation.isPending || freezeMutation.isPending}>
            {orderedRevisions.map(revision => <option key={revision.id} value={revision.id}>
              v{revision.revision_number} · {revision.label || revisionKindLabel(revision.revision_kind, lang)} · {formatDate(revision.created_at)}
            </option>)}
          </select>
        </label>
        <div className="frozen-editor__source">
          <span>{tr(lang, '来源', 'Source')}：{sourceLabel(selectedModel, lang)}</span>
          <span>{tr(lang, '已保存', 'Saved')} · {revisionKindLabel(selectedRevision.revision_kind, lang)} · {formatDate(selectedRevision.created_at)}</span>
          {revisionSnapshots.length
            ? <span>{tr(lang, '已冻结', 'Frozen')} · {revisionSnapshots.length}</span>
            : <span>{tr(lang, '暂无冻结结果', 'No frozen result yet')}</span>}
        </div>
      </div>
      <details className="frozen-editor__raw">
        <summary>{tr(lang, '原始版本标识', 'Raw version identities')}</summary>
        <dl>
          <dt>{tr(lang, '模型', 'Model')}</dt><dd>{selectedModel.id}</dd>
          <dt>{tr(lang, '数据版本', 'Data revision')}</dt><dd>{selectedRevision.id}</dd>
          <dt>{tr(lang, '内容摘要', 'Content hash')}</dt><dd>{selectedRevision.content_sha256}</dd>
          <dt>{tr(lang, '图摘要', 'Graph hash')}</dt><dd>{selectedRevision.graph_sha256}</dd>
        </dl>
      </details>
      <nav className="frozen-editor__views" aria-label={tr(lang, '编辑视图', 'Editor views')}>
        {(Object.keys(VIEW_LABELS) as EditorView[]).map(item => <button key={item} type="button"
          className={item === view ? 'is-active' : undefined}
          aria-pressed={item === view}
          onClick={() => applyView(item)}>
          {VIEW_LABELS[item][lang === 'zh' ? 0 : 1]}
        </button>)}
      </nav>
    </section>
    {!graphAvailable ? <Alert type="warning" content={tr(lang,
      '该数据版本没有可用的图快照，无法显示库存、画布或选择参考产品；版本链仍可查看。',
      'This data version has no graph snapshot, so inventory, canvas and reference products are unavailable; the version chain remains readable.')} /> : null}
    {view !== 'versions' && snapshotsQuery.isError
      ? <ErrorState error={snapshotsQuery.error} onRetry={() => snapshotsQuery.refetch()} />
      : null}
    {view === 'inventory' ? <>
      <FrozenModelInventory
        rows={parsed.rows}
        malformedCount={parsed.malformedCount}
        selectedNodeId={selectedNodeId}
        deriving={deriving}
        draftValues={draftValues}
        locked={locked}
        readOnly={readOnly}
        dirty={dirty}
        saving={saveMutation.isPending}
        saveError={saveMutation.error}
        savedNotice={savedNotice}
        onDerive={derive}
        onDraftChange={(key, value) => setDraftValues(previous => ({ ...previous, [key]: value }))}
        onSave={handleSave}
      />
      <section className="frozen-freeze section-panel" aria-label={tr(lang, '冻结计算', 'Freeze calculation')}>
        <div className="frozen-freeze__head">
          <h2>{tr(lang, '冻结物质流计算', 'Freeze material-flow calculation')}</h2>
          <p className="helper-text">{tr(lang,
            '只冻结所选数据版本的物质流结果。产品碳足迹等完整表征结果需在结果页使用已绑定的完整方法。',
            'Only the material-flow result of the selected data revision is frozen. Fully characterized results such as product carbon footprint require a complete bound method on the results page.')}</p>
        </div>
        {!graphAvailable ? <p className="helper-text">{tr(lang, '缺少图快照，无法确定精确参考产品。', 'Without a graph snapshot no exact reference product can be determined.')}</p>
          : !referenceProducts.length
            ? <Alert type="warning" content={tr(lang,
              '没有可用的精确参考产品输出。请先在专业建模中声明参考产品及精确端口。',
              'No exact reference product output is available. Declare the reference product and exact port in professional modelling first.')} />
            : <>
              <div className="frozen-freeze__fields">
                <label className="frozen-editor__field">
                  <span>{tr(lang, '参考产品', 'Reference product')}</span>
                  <select aria-label={tr(lang, '参考产品', 'Reference product')} value={selectedReference}
                    onChange={event => setSelectedReference(event.target.value)}
                    disabled={saveMutation.isPending || freezeMutation.isPending || readOnly}>
                    {referenceProducts.map(item => <option key={item.value} value={item.value}>{item.label}</option>)}
                  </select>
                </label>
                <label className="frozen-editor__field">
                  <span>{tr(lang, '交付量', 'Delivery amount')}{selectedReferenceProduct ? ` · ${selectedReferenceProduct.unit}` : ''}</span>
                  <input type="number" step="any" min={Number.EPSILON}
                    aria-label={tr(lang, '交付量', 'Delivery amount')}
                    value={demandAmount}
                    onChange={event => setDemandAmount(event.target.value)}
                    disabled={saveMutation.isPending || freezeMutation.isPending || readOnly} />
                </label>
              </div>
              <div className="frozen-freeze__actions">
                {locked ? <p className="helper-text">{tr(lang, '锁定模板为只读，请返回应用使用原有数据入口。', 'Locked templates are read-only; return to the application and use its original data entry.')}</p> : null}
                {!locked && pendingDraft ? <p className="helper-text">{tr(lang,
                  '请先保存草稿后再冻结计算。',
                  'Save the draft before freezing a calculation.')}</p> : null}
                <Button type="primary" loading={freezeMutation.isPending}
                  disabled={saveMutation.isPending || freezeMutation.isPending || readOnly || pendingDraft
                    || !selectedReferenceProduct || !(Number(demandAmount) > 0)}
                  onClick={handleFreeze}>
                  {tr(lang, '冻结并计算', 'Freeze and calculate')}
                </Button>
              </div>
            </>}
        {freezeMutation.error ? <ErrorState error={freezeMutation.error} /> : null}
        {freezeMutation.data && freezeMutation.data.system_revision_id === selectedRevision.id
          ? <div className="frozen-freeze__result" role="status">
            <strong>{tr(lang, '已冻结', 'Frozen')}</strong>
            <Link to={`/applications/${encodeURIComponent(applicationId)}/results?snapshot=${encodeURIComponent(freezeMutation.data.id)}&view=mfa`}>
              {tr(lang, '查看冻结结果', 'View frozen result')}
            </Link>
          </div>
          : null}
      </section>
    </> : view === 'canvas' ? <section className="section-panel frozen-canvas-panel">
      <div className="frozen-canvas-panel__head">
        <h2>{tr(lang, '工艺画布', 'Process canvas')}</h2>
        <p className="helper-text">{tr(lang,
          '画布为只读工艺拓扑。可平移、缩放并点选过程以对应库存行；数量修改在库存视图中派生。',
          'The canvas is a read-only topology. Pan, zoom and click a process to match its inventory rows; amount changes are derived in the inventory view.')}</p>
      </div>
      <FrozenModelCanvas graph={graph} selectedNodeId={selectedNodeId} draftValues={draftValues}
        onSelectNode={setSelectedNodeId} onClearSelection={() => setSelectedNodeId(null)} />
    </section> : <VersionPane
      applicationId={applicationId}
      lang={lang}
      revisions={orderedRevisions}
      selectedRevision={selectedRevision}
      snapshots={snapshots}
      snapshotsLoading={snapshotsQuery.isLoading}
      snapshotsError={snapshotsQuery.error}
      onRetrySnapshots={() => snapshotsQuery.refetch()}
      formatNumber={formatNumber}
      formatDate={formatDate}
    />}
    <Modal className="frozen-editor__leave"
      title={tr(lang, '有未保存的草稿', 'Unsaved draft')}
      visible={Boolean(pending)}
      onCancel={() => setPending(null)}
      footer={<div className="form-actions">
        <Button onClick={() => setPending(null)}>{tr(lang, '继续编辑', 'Keep editing')}</Button>
        <Button type="primary" onClick={confirmPending}>{tr(lang, '放弃草稿并继续', 'Discard draft and continue')}</Button>
      </div>}>
      {tr(lang, '当前草稿数量尚未保存，切换后将丢失。', 'The current draft amounts are not saved and will be lost if you switch.')}
    </Modal>
  </main>;
}

function sourceLabel(model: SystemModel, lang: Lang): string {
  if (model.provider === 'nebula_lca' || model.provider === 'nebula-lca') {
    return tr(lang, `Nebula LCA · 上游模型版本 ${model.upstream_version}`,
      `Nebula LCA · upstream model version ${model.upstream_version}`);
  }
  return model.provider;
}

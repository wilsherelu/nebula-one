import { Alert, Button, Modal } from '@arco-design/web-react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { ApiError } from '../api/client';
import {
  activeParkFacilities,
  defaultParkPtsContent,
  findPark,
  nextActivityPosition,
  parkPtsApi,
  remainingInputShare,
  resolveParkPtsBinding,
  validateParkPtsLink,
  type ParkPtsContent,
  type ParkPtsDocument,
  type ParkPtsLink,
  type ParkPtsLinkValidation,
  type ParkPtsRevisionDetail,
  type ParkPtsRevisionSummary,
} from '../api/parkPts';
import { useI18n } from '../i18n';
import { useNarrowViewport } from '../hooks/useNarrowViewport';
import { ErrorState, LoadingState } from '../components/ui/States';
import { ParkPtsCanvas, type ParkPtsGraphConnection } from '../components/parkPts/ParkPtsCanvas';
import {
  ParkPtsActivityForm,
  ParkPtsConnectionForm,
  ParkPtsConnectionTable,
  ParkPtsDemandForm,
  ParkPtsImportForm,
  ParkPtsInspector,
  parkPtsLinkErrorText,
  type ParkPtsInspectorSelection,
} from '../components/parkPts/ParkPtsForms';
import {
  ParkPtsCompactModel,
  ParkPtsInventoryView,
  ParkPtsVersionsView,
} from '../components/parkPts/ParkPtsResult';
import '../styles/parkPtsWorkspace.css';

type View = 'canvas' | 'inventory' | 'versions';

const VIEWS: View[] = ['canvas', 'inventory', 'versions'];
const isView = (value: string | null): value is View => value !== null && (VIEWS as string[]).includes(value);

interface WorkingDraft {
  scope: string;
  content: ParkPtsContent;
  baseRevisionId: string | null;
  savedRevisionId: string | null;
  dirty: boolean;
  derivedFromRevisionId: string | null;
}

const draftBufferKey = (scope: string) => `nebula-one:park-pts:draft:${scope}`;

type PendingAction =
  | { kind: 'open'; revisionId: string }
  | { kind: 'derive'; revision: ParkPtsRevisionSummary }
  | { kind: 'return' }
  | null;

const cloneContent = (content: ParkPtsContent): ParkPtsContent =>
  JSON.parse(JSON.stringify(content)) as ParkPtsContent;

function stripHandle(handle: string | null, direction: 'out' | 'in'): string | null {
  if (!handle) return null;
  const prefix = direction === 'out' ? /^out[lr]?:/ : /^in[lr]?:/;
  return prefix.test(handle) ? handle.replace(prefix, '') : null;
}

function periodFeedback(content: ParkPtsContent, lang: 'zh' | 'en'): string | null {
  const exact = /^\d{4}-\d{2}-\d{2}$/;
  if (!content.period_start || !content.period_end) {
    return lang === 'zh' ? '请填写开始日期和结束日期。' : 'Enter both the start and end date.';
  }
  if (!exact.test(content.period_start) || !exact.test(content.period_end)) {
    return lang === 'zh' ? '日期必须使用 YYYY-MM-DD 格式。' : 'Dates must use the YYYY-MM-DD form.';
  }
  if (content.period_start >= content.period_end) {
    return lang === 'zh' ? '开始日期必须早于结束日期。' : 'The start date must be before the end date.';
  }
  return null;
}

export function ParkPtsWorkspacePage() {
  const { applicationId = '', parkId = '' } = useParams();
  const { lang, errorText } = useI18n();
  const navigate = useNavigate();
  const client = useQueryClient();
  const [params, setParams] = useSearchParams();
  const narrow = useNarrowViewport(767);

  const applicationKey = ['park-pts-application', applicationId] as const;
  const entitiesKey = ['park-pts-entities', applicationId] as const;
  const revisionsKey = ['park-pts-revisions', applicationId, parkId] as const;
  const detailKey = (revisionId: string) => ['park-pts-revision', applicationId, parkId, revisionId] as const;
  const scope = `${applicationId}:${parkId}`;
  const bufferKey = draftBufferKey(scope);
  const storedViewKey = `nebula-one:park-pts:view:${applicationId}:${parkId}`;

  const applicationQuery = useQuery({
    queryKey: applicationKey,
    queryFn: () => parkPtsApi.application(applicationId),
    enabled: Boolean(applicationId),
  });
  const entitiesQuery = useQuery({
    queryKey: entitiesKey,
    queryFn: () => parkPtsApi.entities(applicationId),
    enabled: Boolean(applicationId),
  });
  const revisionsQuery = useQuery({
    queryKey: revisionsKey,
    queryFn: () => parkPtsApi.revisions(applicationId, parkId),
    enabled: Boolean(applicationId && parkId),
  });

  const revisions = useMemo(() => [...(revisionsQuery.data ?? [])].sort((a, b) => b.number - a.number), [revisionsQuery.data]);
  const latest = revisions[0] ?? null;
  const requestedRevision = params.get('revision');
  const revisionMissing = revisionsQuery.isSuccess
    && Boolean(requestedRevision)
    && !revisions.some(revision => revision.id === requestedRevision);
  const selectedRevisionId = revisionMissing ? '' : (requestedRevision ?? latest?.id ?? '');
  const detailQuery = useQuery({
    queryKey: detailKey(selectedRevisionId),
    queryFn: () => parkPtsApi.revision(applicationId, parkId, selectedRevisionId),
    enabled: Boolean(applicationId && parkId && selectedRevisionId && !revisionMissing),
  });
  const currentDetail: ParkPtsRevisionDetail | null =
    detailQuery.data && detailQuery.data.id === selectedRevisionId ? detailQuery.data : null;

  const park = entitiesQuery.data ? findPark(entitiesQuery.data, parkId) : undefined;
  const facilities = useMemo(() => entitiesQuery.data && park
    ? activeParkFacilities(entitiesQuery.data, parkId)
    : [], [entitiesQuery.data, park, parkId]);
  const facilityLabels = useMemo(() => Object.fromEntries(facilities.map(facility => [facility.id, facility.name])), [facilities]);

  const [draft, setDraft] = useState<WorkingDraft | null>(null);
  // A draft belongs to the exact app/park it was created for; the route may change one frame
  // before the initialization effect replaces it, and that frame must not act on another park.
  const activeDraft = draft && draft.scope === scope ? draft : null;
  const [selection, setSelection] = useState<ParkPtsInspectorSelection>(null);
  const [selectedDocumentSha, setSelectedDocumentSha] = useState<string | null>(null);
  const [busy, setBusy] = useState<'save' | 'freeze' | 'derive' | null>(null);
  const [actionError, setActionError] = useState<unknown>(null);
  const [shortError, setShortError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [conflict, setConflict] = useState(false);
  const [confirmReload, setConfirmReload] = useState(false);
  const [pendingAction, setPendingAction] = useState<PendingAction>(null);
  const [recovery, setRecovery] = useState<{ content: ParkPtsContent; baseRevisionId: string | null } | null>(null);

  const initializedKey = useRef<string | null>(null);
  const saveRequest = useRef<{ fingerprint: string; requestId: string } | null>(null);
  // A save moves the URL to its own new revision. That transition is ours, so it must not
  // invalidate a freeze that is still in flight against the revision we just saved.
  const expectedRevision = useRef<string | null>(null);
  const epoch = useRef(0);
  const viewRef = useRef<View>('canvas');

  const storedView = (() => {
    if (isView(params.get('view'))) return params.get('view') as View;
    try {
      const saved = window.localStorage.getItem(storedViewKey);
      if (isView(saved)) return saved;
    } catch {
      // Storage is optional; the URL remains the source of truth.
    }
    return 'canvas';
  })();
  viewRef.current = storedView;

  const readBuffer = useCallback((baseRevisionId: string | null): ParkPtsContent | null => {
    try {
      const raw = window.localStorage.getItem(bufferKey);
      if (!raw) return null;
      const stored = JSON.parse(raw) as { baseRevisionId?: string | null; content?: ParkPtsContent };
      if (stored.baseRevisionId !== baseRevisionId || !stored.content) return null;
      if (!Array.isArray(stored.content.documents) || !Array.isArray(stored.content.bindings)
        || !Array.isArray(stored.content.links) || !Array.isArray(stored.content.demand)
        || typeof stored.content.positions !== 'object' || stored.content.positions === null
        || Array.isArray(stored.content.positions)
        || typeof stored.content.period_start !== 'string' || typeof stored.content.period_end !== 'string') return null;
      return stored.content;
    } catch {
      return null;
    }
  }, [bufferKey]);

  const clearBuffer = useCallback(() => {
    try {
      window.localStorage.removeItem(bufferKey);
    } catch {
      // A full or disabled storage is not a reason to block a successful save.
    }
  }, [bufferKey]);

  useEffect(() => {
    epoch.current += 1;
    saveRequest.current = null;
  }, [applicationId, parkId]);
  useEffect(() => {
    if (expectedRevision.current !== null && selectedRevisionId === expectedRevision.current) {
      expectedRevision.current = null;
      return;
    }
    expectedRevision.current = null;
    epoch.current += 1;
    saveRequest.current = null;
  }, [selectedRevisionId]);

  // One initialization per exact app/park/revision selection. An explicit revision never falls back.
  useEffect(() => {
    if (!revisionsQuery.isSuccess) return;
    if (revisionMissing) {
      if (activeDraft?.dirty) return;
      setDraft(null);
      setSelection(null);
      setRecovery(null);
      initializedKey.current = `missing:${applicationId}|${parkId}|${requestedRevision ?? ''}`;
      return;
    }
    const key = `${applicationId}|${parkId}|${selectedRevisionId}`;
    if (initializedKey.current === key) return;
    // A background list refresh can move the latest revision while the operator edits;
    // only an explicit open/derive/return action may replace unsaved content.
    if (activeDraft?.dirty) return;
    if (!selectedRevisionId) {
      initializedKey.current = key;
      const buffered = readBuffer(null);
      const content = buffered ?? defaultParkPtsContent();
      setDraft({
        scope,
        content,
        baseRevisionId: null,
        savedRevisionId: null,
        dirty: Boolean(buffered),
        derivedFromRevisionId: null,
      });
      setSelectedDocumentSha(content.documents[0]?.sha256 ?? null);
      setSelection(null);
      setActionError(null);
      setShortError(null);
      setNotice(buffered ? (lang === 'zh' ? '已恢复上次未保存的修改。' : 'Restored your last unsaved edits.') : null);
      setRecovery(null);
      return;
    }
    if (!currentDetail) return;
    initializedKey.current = key;
    setSelectedDocumentSha(currentDetail.content.documents[0]?.sha256 ?? null);
    setSelection(null);
    setActionError(null);
    setShortError(null);
    const editable = currentDetail.id === latest?.id && currentDetail.status === 'draft';
    if (editable) {
      const buffered = readBuffer(latest?.id ?? null);
      setDraft({
        scope,
        content: buffered ?? cloneContent(currentDetail.content),
        baseRevisionId: latest?.id ?? null,
        savedRevisionId: currentDetail.id,
        dirty: Boolean(buffered),
        derivedFromRevisionId: null,
      });
      setNotice(buffered ? (lang === 'zh' ? '已恢复上次未保存的修改。' : 'Restored your last unsaved edits.') : null);
      setRecovery(null);
    } else {
      setDraft(null);
      setNotice(null);
      const buffered = readBuffer(latest?.id ?? null);
      setRecovery(buffered ? { content: buffered, baseRevisionId: latest?.id ?? null } : null);
    }
  }, [activeDraft?.dirty, applicationId, currentDetail, latest?.id, lang, parkId, readBuffer, requestedRevision, revisionMissing, revisionsQuery.isSuccess, selectedRevisionId]);

  useEffect(() => {
    if (!draft?.dirty) return;
    try {
      window.localStorage.setItem(draftBufferKey(draft.scope), JSON.stringify({
        baseRevisionId: draft.baseRevisionId,
        content: draft.content,
        savedAt: new Date().toISOString(),
      }));
    } catch {
      // Keeping the edits in memory still beats losing them to a storage quota.
    }
  }, [draft]);

  useEffect(() => {
    if (!activeDraft?.dirty) return undefined;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [activeDraft?.dirty]);

  const setView = (view: View) => {
    viewRef.current = view;
    try {
      window.localStorage.setItem(storedViewKey, view);
    } catch {
      // The URL below still preserves the chosen tab.
    }
    setParams(previous => {
      const next = new URLSearchParams(previous);
      next.set('view', view);
      return next;
    }, { replace: true });
  };

  const mutateContent = (updater: (content: ParkPtsContent) => ParkPtsContent) => {
    setActionError(null);
    setShortError(null);
    setDraft(current => current ? { ...current, content: updater(current.content), dirty: true } : current);
  };

  const describeError = (error: unknown): string => {
    if (error instanceof ApiError) return errorText(error.code) ?? error.message;
    if (error instanceof Error && error.message) return error.message;
    return lang === 'zh' ? '请求未完成，请稍后重试。' : 'The request could not be completed. Try again.';
  };

  const applyError = (error: unknown) => {
    setActionError(error);
    setShortError(describeError(error));
    setConflict(error instanceof ApiError && error.status === 409);
  };

  const importDocument = (document: ParkPtsDocument, _fileName: string): 'added' | 'duplicate' => {
    if (!activeDraft) return 'duplicate';
    if (activeDraft.content.documents.some(item => item.sha256 === document.sha256)) return 'duplicate';
    mutateContent(content => ({ ...content, documents: [...content.documents, document] }));
    setSelectedDocumentSha(document.sha256);
    return 'added';
  };

  const addActivity = (facilityId: string, productPortId: string) => {
    const content = activeDraft?.content;
    if (!content) return;
    const document = content.documents.find(item => item.sha256 === selectedDocumentSha) ?? content.documents[0];
    const product = document?.products.find(item => item.product.port_id === productPortId);
    if (!document || !product) {
      setShortError(lang === 'zh' ? '所选产品不在 PTS 包中。' : 'The chosen product is not in the PTS document.');
      return;
    }
    const activityId = crypto.randomUUID();
    const position = nextActivityPosition(content);
    mutateContent(current => ({
      ...current,
      bindings: [...current.bindings, {
        activity_id: activityId,
        facility_id: facilityId,
        product_port_id: productPortId,
        expected_pin: {
          source_id: document.source.source_id,
          project_id: document.source.project_id,
          model_version_id: document.source.model_version_id,
          artifact_id: document.source.artifact_id,
          sha256: document.sha256,
        },
      }],
      positions: { ...current.positions, [activityId]: position },
    }));
    setSelection({ kind: 'activity', activityId });
  };

  const linkErrorMessage = (result: Exclude<ParkPtsLinkValidation, { ok: true }>): string =>
    parkPtsLinkErrorText(result.code, lang);

  const appendLink = (candidate: ParkPtsLink): ParkPtsLinkValidation => {
    const content = activeDraft?.content;
    if (!content) return { ok: false, code: 'supplier_missing' };
    const result = validateParkPtsLink(content, candidate);
    if (!result.ok) {
      setShortError(linkErrorMessage(result));
      return result;
    }
    mutateContent(current => ({ ...current, links: [...current.links, candidate] }));
    setSelection({ kind: 'connection', index: content.links.length });
    return result;
  };

  const connectFromCanvas = (connection: ParkPtsGraphConnection) => {
    const content = activeDraft?.content;
    if (!content) return;
    const supplierPortId = stripHandle(connection.sourceHandle, 'out');
    const inputPortId = stripHandle(connection.targetHandle, 'in');
    if (!supplierPortId || !inputPortId) {
      setShortError(parkPtsLinkErrorText('wrong_direction', lang));
      return;
    }
    const remaining = remainingInputShare(content, connection.target, inputPortId);
    if (remaining <= 1e-12) {
      setShortError(parkPtsLinkErrorText('share_exceeded', lang));
      return;
    }
    const supplier = resolveParkPtsBinding(content, connection.source)?.product.label
      ?? (lang === 'zh' ? '供应端' : 'Supply');
    const consumer = resolveParkPtsBinding(content, connection.target)?.product.label
      ?? (lang === 'zh' ? '消费端' : 'Consumer');
    const result = appendLink({
      supplier_id: connection.source,
      supplier_port_id: supplierPortId,
      consumer_id: connection.target,
      input_port_id: inputPortId,
      share: Math.min(1, remaining),
    });
    if (!result.ok) setShortError(`${supplier} → ${consumer}: ${linkErrorMessage(result)}`);
  };

  const updateLinkShare = (index: number, share: number): ParkPtsLinkValidation => {
    const content = activeDraft?.content;
    const link = content?.links[index];
    if (!content || !link) return { ok: false, code: 'share_invalid' };
    const result = validateParkPtsLink(content, { ...link, share }, { excludeIndex: index });
    if (!result.ok) {
      setShortError(linkErrorMessage(result));
      return result;
    }
    mutateContent(current => ({
      ...current,
      links: current.links.map((item, itemIndex) => itemIndex === index ? { ...item, share } : item),
    }));
    return result;
  };

  const removeLink = (index: number) => {
    mutateContent(content => ({ ...content, links: content.links.filter((_item, itemIndex) => itemIndex !== index) }));
    setSelection(null);
  };

  const updatePosition = (activityId: string, position: { x: number; y: number }) => {
    if (!Number.isFinite(position.x) || !Number.isFinite(position.y)) return;
    mutateContent(content => {
      if (!content.bindings.some(binding => binding.activity_id === activityId)) return content;
      return {
        ...content,
        positions: { ...content.positions, [activityId]: { x: position.x, y: position.y } },
      };
    });
  };

  const upsertDemand = (activityId: string, portId: string, amount: number) => {
    mutateContent(content => ({
      ...content,
      demand: content.demand.some(row => row.activity_id === activityId && row.port_id === portId)
        ? content.demand.map(row => row.activity_id === activityId && row.port_id === portId ? { ...row, amount } : row)
        : [...content.demand, { activity_id: activityId, port_id: portId, amount }],
    }));
  };

  const removeDemand = (activityId: string, portId: string) => {
    mutateContent(content => ({
      ...content,
      demand: content.demand.filter(row => !(row.activity_id === activityId && row.port_id === portId)),
    }));
  };

  const persistDraft = async (): Promise<ParkPtsRevisionDetail | null> => {
    const current = activeDraft;
    if (!current) return null;
    const feedback = periodFeedback(current.content, lang);
    if (feedback) {
      setShortError(feedback);
      return null;
    }
    const fingerprint = JSON.stringify({ parent_id: current.baseRevisionId, content: current.content });
    let requestId: string;
    if (saveRequest.current && saveRequest.current.fingerprint === fingerprint) {
      requestId = saveRequest.current.requestId;
    } else {
      requestId = crypto.randomUUID();
    }
    saveRequest.current = { fingerprint, requestId };
    const startedAt = epoch.current;
    const response = await parkPtsApi.save(applicationId, parkId, {
      request_id: requestId,
      parent_id: current.baseRevisionId,
      content: current.content,
    });
    if (startedAt !== epoch.current) return null;
    saveRequest.current = null;
    clearBuffer();
    setRecovery(null);
    initializedKey.current = `${applicationId}|${parkId}|${response.id}`;
    setDraft({
      scope: current.scope,
      content: cloneContent(response.content),
      baseRevisionId: response.id,
      savedRevisionId: response.id,
      dirty: false,
      derivedFromRevisionId: current.derivedFromRevisionId,
    });
    setSelectedDocumentSha(response.content.documents[0]?.sha256 ?? null);
    client.setQueryData(detailKey(response.id), response);
    client.setQueryData<ParkPtsRevisionSummary[]>(revisionsKey, previous => {
      const summary: ParkPtsRevisionSummary = {
        id: response.id,
        number: response.number,
        parent_id: response.parent_id,
        status: response.status,
        content_sha256: response.content_sha256,
        created_at: response.created_at,
        frozen_at: response.frozen_at,
      };
      return [summary, ...(previous ?? []).filter(item => item.id !== summary.id)]
        .sort((a, b) => b.number - a.number);
    });
    void client.invalidateQueries({ queryKey: revisionsKey });
    expectedRevision.current = response.id;
    setParams(previous => {
      const next = new URLSearchParams(previous);
      next.set('revision', response.id);
      next.set('view', viewRef.current);
      return next;
    }, { replace: true });
    setActionError(null);
    setShortError(null);
    setConflict(false);
    setNotice(lang === 'zh' ? '草稿已保存。' : 'Draft saved.');
    return response;
  };

  const handleSave = async () => {
    if (busy || !activeDraft) return;
    if (!activeDraft.dirty && activeDraft.savedRevisionId) {
      setNotice(lang === 'zh' ? '没有未保存的修改。' : 'There are no unsaved changes.');
      return;
    }
    setBusy('save');
    setActionError(null);
    setShortError(null);
    try {
      await persistDraft();
    } catch (error) {
      applyError(error);
    } finally {
      setBusy(null);
    }
  };

  const handleFreeze = async () => {
    if (busy) return;
    if (!activeDraft && currentDetail?.status === 'frozen') {
      setView('inventory');
      return;
    }
    if (!activeDraft && (!currentDetail || currentDetail.id !== latest?.id || currentDetail.status !== 'draft')) return;
    setBusy('freeze');
    setActionError(null);
    setShortError(null);
    try {
      let target: ParkPtsRevisionDetail | null = null;
      if (activeDraft) {
        if (activeDraft.dirty || !activeDraft.savedRevisionId) {
          target = await persistDraft();
          if (!target) return;
        } else if (currentDetail?.id === activeDraft.savedRevisionId) {
          target = currentDetail;
        } else {
          target = await parkPtsApi.revision(applicationId, parkId, activeDraft.savedRevisionId);
        }
      } else if (currentDetail) {
        target = currentDetail;
      }
      if (!target) {
        setShortError(lang === 'zh' ? '没有可冻结的草稿。' : 'There is no draft to freeze.');
        return;
      }
      if (target.status === 'frozen') {
        const alreadyFrozen = target;
        setDraft(null);
        setSelection(null);
        setView('inventory');
        setParams(previous => {
          const next = new URLSearchParams(previous);
          next.set('revision', alreadyFrozen.id);
          next.set('view', 'inventory');
          return next;
        }, { replace: true });
        return;
      }
      const startedAt = epoch.current;
      const frozen = await parkPtsApi.freeze(applicationId, parkId, target.id);
      if (startedAt !== epoch.current) return;
      clearBuffer();
      setRecovery(null);
      setDraft(null);
      setSelection(null);
      initializedKey.current = `${applicationId}|${parkId}|${frozen.id}`;
      client.setQueryData(detailKey(frozen.id), frozen);
      client.setQueryData<ParkPtsRevisionSummary[]>(revisionsKey, previous =>
        (previous ?? []).map(item => item.id === frozen.id ? {
          id: frozen.id,
          number: frozen.number,
          parent_id: frozen.parent_id,
          status: frozen.status,
          content_sha256: frozen.content_sha256,
          created_at: frozen.created_at,
          frozen_at: frozen.frozen_at,
        } : item));
      void client.invalidateQueries({ queryKey: revisionsKey });
      setNotice(lang === 'zh' ? '已冻结并计算。' : 'Frozen and calculated.');
      setParams(previous => {
        const next = new URLSearchParams(previous);
        next.set('revision', frozen.id);
        next.set('view', 'inventory');
        return next;
      }, { replace: true });
      try {
        window.localStorage.setItem(storedViewKey, 'inventory');
      } catch {
        // The URL above already carries the chosen tab.
      }
    } catch (error) {
      applyError(error);
    } finally {
      setBusy(null);
    }
  };

  const openRevisionNow = (revisionId: string) => {
    setDraft(null);
    setSelection(null);
    setActionError(null);
    setShortError(null);
    setNotice(null);
    setConflict(false);
    initializedKey.current = null;
    setParams(previous => {
      const next = new URLSearchParams(previous);
      next.set('revision', revisionId);
      return next;
    });
  };

  const requestOpenRevision = (revisionId: string) => {
    if (busy) return;
    if (activeDraft?.dirty) setPendingAction({ kind: 'open', revisionId });
    else openRevisionNow(revisionId);
  };

  const deriveNow = async (revision: ParkPtsRevisionSummary) => {
    if (!latest) return;
    setBusy('derive');
    setActionError(null);
    setShortError(null);
    setConflict(false);
    const startedAt = epoch.current;
    try {
      const source = currentDetail?.id === revision.id
        ? currentDetail
        : await parkPtsApi.revision(applicationId, parkId, revision.id);
      if (startedAt !== epoch.current) return;
      initializedKey.current = `${applicationId}|${parkId}|${latest.id}`;
      setDraft({
        scope,
        content: cloneContent(source.content),
        baseRevisionId: latest.id,
        savedRevisionId: null,
        dirty: true,
        derivedFromRevisionId: source.id,
      });
      setSelectedDocumentSha(source.content.documents[0]?.sha256 ?? null);
      setSelection(null);
      setNotice(lang === 'zh'
        ? '已复制该版本内容；保存时将在最新版本之上创建新草稿。'
        : 'Revision content copied; saving creates a new draft on top of the latest revision.');
      setParams(previous => {
        const next = new URLSearchParams(previous);
        next.delete('revision');
        return next;
      }, { replace: true });
    } catch (error) {
      applyError(error);
    } finally {
      setBusy(null);
    }
  };

  const requestDerive = (revision: ParkPtsRevisionSummary) => {
    if (busy) return;
    if (activeDraft?.dirty) setPendingAction({ kind: 'derive', revision });
    else void deriveNow(revision);
  };

  const returnToWorkbench = () => {
    navigate(`/applications/${applicationId}/workbench`);
  };

  const requestReturn = () => {
    if (busy) return;
    if (activeDraft?.dirty) setPendingAction({ kind: 'return' });
    else returnToWorkbench();
  };

  const runPendingAction = (discard: boolean) => {
    const action = pendingAction;
    setPendingAction(null);
    if (discard) clearBuffer();
    if (!action) return;
    if (action.kind === 'return') returnToWorkbench();
    if (action.kind === 'open') openRevisionNow(action.revisionId);
    if (action.kind === 'derive') void deriveNow(action.revision);
  };

  const reloadAfterConflict = async () => {
    setConfirmReload(false);
    clearBuffer();
    setDraft(null);
    setSelection(null);
    setRecovery(null);
    setActionError(null);
    setShortError(null);
    setConflict(false);
    initializedKey.current = null;
    saveRequest.current = null;
    setParams(previous => {
      const next = new URLSearchParams(previous);
      next.delete('revision');
      return next;
    }, { replace: true });
    await Promise.all([
      client.invalidateQueries({ queryKey: revisionsKey }),
      client.invalidateQueries({ queryKey: ['park-pts-revision', applicationId, parkId] }),
    ]);
  };

  const recoverBufferedDraft = () => {
    if (!recovery) return;
    initializedKey.current = `${applicationId}|${parkId}|${latest?.id ?? ''}`;
    setDraft({
      scope,
      content: cloneContent(recovery.content),
      baseRevisionId: recovery.baseRevisionId,
      savedRevisionId: null,
      dirty: true,
      derivedFromRevisionId: null,
    });
    setSelectedDocumentSha(recovery.content.documents[0]?.sha256 ?? null);
    setRecovery(null);
    setActionError(null);
    setShortError(null);
    setConflict(false);
    setNotice(lang === 'zh' ? '已恢复上次未保存的修改。' : 'Restored your last unsaved edits.');
    // The recovered content commits on top of the latest revision, so the URL must show that base.
    setParams(previous => {
      const next = new URLSearchParams(previous);
      next.delete('revision');
      return next;
    }, { replace: true });
  };

  const retryLoads = () => {
    void applicationQuery.refetch();
    void entitiesQuery.refetch();
    void revisionsQuery.refetch();
    if (selectedRevisionId) void detailQuery.refetch();
  };

  const content = activeDraft?.content ?? currentDetail?.content ?? null;
  const selectedDocument = content?.documents.find(item => item.sha256 === selectedDocumentSha)
    ?? content?.documents[0]
    ?? null;
  const editable = activeDraft !== null;
  const editableNow = editable && busy === null;
  const status = activeDraft ? 'draft' : currentDetail?.status ?? 'draft';
  // A derived or recovered draft is editable even when its source revision is no longer latest.
  const historical = !activeDraft && Boolean(currentDetail && currentDetail.id !== latest?.id);
  const loadError = applicationQuery.error ?? entitiesQuery.error ?? revisionsQuery.error
    ?? (revisionMissing ? null : detailQuery.error);
  const loading = !loadError && (applicationQuery.isLoading || entitiesQuery.isLoading || revisionsQuery.isLoading
    || (Boolean(selectedRevisionId) && detailQuery.isLoading)
    || (!content && revisionsQuery.isSuccess && !revisionMissing && !detailQuery.isError));
  const currentView: View = isView(params.get('view')) ? params.get('view') as View : storedView;

  // The same leave decision is offered on every screen that can still hold a dirty draft.
  const leaveModal = <Modal className="park-pts-leave-modal" title={lang === 'zh' ? '尚未保存的修改' : 'Unsaved changes'}
    visible={pendingAction !== null} onCancel={() => setPendingAction(null)}
    footer={<div className="form-actions">
      <Button onClick={() => setPendingAction(null)}>{lang === 'zh' ? '取消' : 'Cancel'}</Button>
      <Button onClick={() => runPendingAction(true)}>{lang === 'zh' ? '放弃修改并继续' : 'Discard and continue'}</Button>
      <Button type="primary" onClick={() => runPendingAction(false)}>{lang === 'zh' ? '保留草稿并继续' : 'Keep draft and continue'}</Button>
    </div>}>
    {pendingAction?.kind === 'return'
      ? (lang === 'zh' ? '返回应用会离开当前编辑。未保存的修改只保留在浏览器草稿中，不会提交到服务器。' : 'Returning leaves this editor. Unsaved edits stay in the browser draft and are not submitted.')
      : (lang === 'zh' ? '切换版本会替换当前编辑。你可以保留浏览器草稿或放弃它。' : 'Switching revisions replaces the current edits. Keep the browser draft or discard it.')}
  </Modal>;

  const guardReturn = (event: ReactMouseEvent) => {
    if (busy) { event.preventDefault(); return; }
    if (activeDraft?.dirty) { event.preventDefault(); setPendingAction({ kind: 'return' }); }
  };

  if (loadError) return <main className="app-page park-pts-page">
    <ErrorState error={loadError} onRetry={retryLoads} />
    <p><Link to={`/applications/${applicationId}/workbench`} onClick={guardReturn}>{lang === 'zh' ? '返回应用' : 'Back to application'}</Link></p>
    {leaveModal}
  </main>;

  if (loading) return <main className="app-page park-pts-page"><LoadingState /></main>;

  if (entitiesQuery.isSuccess && !park) return <main className="app-page park-pts-page">
    <Alert type="error" content={lang === 'zh'
      ? '该园区不存在、已停用，或不属于当前应用。'
      : 'This park does not exist, is inactive, or belongs to another application.'} />
    <p><Link to={`/applications/${applicationId}/workbench`} onClick={guardReturn}>{lang === 'zh' ? '返回应用' : 'Back to application'}</Link></p>
    {leaveModal}
  </main>;

  if (revisionMissing) return <main className="app-page park-pts-page">
    <div className="park-pts-missing">
      <Alert type="error" content={lang === 'zh'
        ? '未找到指定的 PTS 版本。请从版本列表重新选择，页面不会自动切换到其他版本。'
        : 'The requested PTS revision was not found. Open a revision from the list; this page does not switch quietly.'} />
      <div className="inline-actions">
        <Button onClick={() => {
          setParams(previous => {
            const next = new URLSearchParams(previous);
            next.delete('revision');
            return next;
          }, { replace: true });
        }}>{lang === 'zh' ? '打开最近版本' : 'Open the latest revision'}</Button>
        <Button onClick={requestReturn}>{lang === 'zh' ? '返回应用' : 'Back to application'}</Button>
      </div>
    </div>
    {leaveModal}
  </main>;

  if (!content) return <main className="app-page park-pts-page"><LoadingState /></main>;

  const selectedActivityId = selection?.kind === 'activity' ? selection.activityId : null;
  const selectedConnectionIndex = selection?.kind === 'connection' ? selection.index : null;
  const canSave = editable && busy === null;
  const canFreeze = editable && busy === null;
  const parkName = park?.name ?? (lang === 'zh' ? '园区模型' : 'Park model');

  return <main className="app-page park-pts-page">
    <header className="park-pts-header">
      <div className="park-pts-header__top">
        <div className="park-pts-header__identity">
          <Link className="park-pts-back" to={`/applications/${applicationId}/workbench`}
            onClick={guardReturn}>{lang === 'zh' ? '返回应用' : 'Back to application'}</Link>
          <div>
            <h1>{parkName}</h1>
            <span className="helper-text">{applicationQuery.data?.name ?? ''}</span>
          </div>
        </div>
        <div className="park-pts-header__actions">
          <span className={`park-pts-status park-pts-status--${status}`}>
            {status === 'frozen' ? (lang === 'zh' ? '已冻结' : 'Frozen') : (lang === 'zh' ? '草稿' : 'Draft')}
          </span>
          {historical ? <span className="park-pts-readonly">{lang === 'zh' ? '历史版本只读' : 'Historical revision, read only'}</span> : null}
          {!editable && currentDetail && latest ? <Button disabled={busy !== null}
            onClick={() => requestDerive(currentDetail)}>{lang === 'zh' ? '基于此版本编辑' : 'Edit from this revision'}</Button> : null}
          {recovery && !activeDraft ? <Button disabled={busy !== null}
            onClick={recoverBufferedDraft}>{lang === 'zh' ? '恢复上次未保存的修改' : 'Restore unsaved edits'}</Button> : null}
          <Button disabled={!canSave} loading={busy === 'save'}
            onClick={() => { void handleSave(); }}>{lang === 'zh' ? '保存草稿' : 'Save draft'}</Button>
          <Button type="primary" disabled={!canFreeze} loading={busy === 'freeze'}
            onClick={() => { void handleFreeze(); }}>{lang === 'zh' ? '冻结并计算' : 'Freeze and calculate'}</Button>
        </div>
      </div>
      <div className="park-pts-header__period">
        <label>
          <span>{lang === 'zh' ? '开始日期' : 'Start date'}</span>
          <input type="date" value={content.period_start} disabled={!editableNow}
            onChange={event => mutateContent(current => ({ ...current, period_start: event.target.value }))} />
        </label>
        <label>
          <span>{lang === 'zh' ? '结束日期' : 'End date'}</span>
          <input type="date" value={content.period_end} disabled={!editableNow}
            onChange={event => mutateContent(current => ({ ...current, period_end: event.target.value }))} />
        </label>
        <span className="helper-text">{lang === 'zh' ? `${revisions.length} 个已保存版本` : `${revisions.length} saved revisions`}</span>
      </div>
    </header>

    {notice ? <Alert type="info" content={notice} closable onClose={() => setNotice(null)} /> : null}
    {conflict ? <Alert type="error" content={shortError ?? (lang === 'zh' ? '版本发生冲突。' : 'The revision changed.')}
      action={<Button size="small" onClick={() => setConfirmReload(true)}>{lang === 'zh' ? '重新加载' : 'Reload'}</Button>} />
      : actionError ? <ErrorState error={actionError} /> : shortError ? <Alert type="error" content={shortError} /> : null}

    <div className="park-pts-tabs" role="tablist" aria-label={lang === 'zh' ? '园区模型视图' : 'Park model views'}>
      {VIEWS.map(view => <button key={view} type="button" role="tab" aria-selected={currentView === view}
        className={currentView === view ? 'is-active' : ''} onClick={() => setView(view)}>
        {view === 'canvas' ? (lang === 'zh' ? '画布' : 'Canvas') : view === 'inventory' ? (lang === 'zh' ? '清单' : 'Inventory') : (lang === 'zh' ? '版本' : 'Versions')}
      </button>)}
    </div>

    {currentView === 'canvas' ? (narrow
      ? <ParkPtsCompactModel content={content} facilities={facilityLabels} />
      : <div className="park-pts-canvas-layout">
        <div className="park-pts-canvas-main">
          <ParkPtsCanvas
            content={content}
            facilities={facilityLabels}
            readOnly={!editableNow}
            selectedActivityId={selectedActivityId}
            selectedConnectionIndex={selectedConnectionIndex}
            onSelectActivity={activityId => setSelection({ kind: 'activity', activityId })}
            onSelectConnection={index => setSelection({ kind: 'connection', index })}
            onClearSelection={() => setSelection(null)}
            onNodePosition={updatePosition}
            onConnect={connectFromCanvas}
          />
        </div>
        <aside className="park-pts-side">
          {editable ? <>
            <ParkPtsImportForm documents={content.documents} selectedSha={selectedDocumentSha}
              onSelect={setSelectedDocumentSha} onImport={importDocument}
              readOnly={!editableNow} />
            <ParkPtsActivityForm document={selectedDocument} facilities={facilities}
              onAdd={addActivity} readOnly={!editableNow} />
            <ParkPtsConnectionForm content={content} facilities={facilityLabels}
              onAddLink={appendLink} readOnly={!editableNow} />
            <ParkPtsDemandForm content={content} facilities={facilityLabels}
              onUpsert={upsertDemand} onRemove={removeDemand} readOnly={!editableNow} />
          </> : <Alert type="info" content={lang === 'zh'
            ? '此版本只读。要修改内容，请选择“基于此版本编辑”创建新草稿。'
            : 'This revision is read only. Choose “Edit from this revision” to create a new draft.'} />}
          <ParkPtsConnectionTable content={content} selectedIndex={selectedConnectionIndex}
            onSelect={index => setSelection({ kind: 'connection', index })} onRemove={removeLink}
            readOnly={!editableNow} />
          <ParkPtsInspector selection={selection} content={content} facilities={facilityLabels}
            periodStart={content.period_start} periodEnd={content.period_end} readOnly={!editableNow}
            onUpdateShare={updateLinkShare} onRemoveLink={removeLink} />
        </aside>
      </div>)
      : currentView === 'inventory' ? (activeDraft || !currentDetail || !currentDetail.result
        ? <Alert type="info" content={lang === 'zh'
          ? '保存草稿并“冻结并计算”后，可在此查看前景清单。'
          : 'Save the draft and choose “Freeze and calculate” to see the foreground inventory here.'} />
        : <ParkPtsInventoryView detail={currentDetail} />)
      : <ParkPtsVersionsView revisions={revisions} currentId={selectedRevisionId} latestId={latest?.id ?? null}
        busy={busy !== null} onOpen={requestOpenRevision} onDerive={requestDerive} />}

    {leaveModal}

    <Modal className="park-pts-conflict-modal" title={lang === 'zh' ? '重新加载版本' : 'Reload revisions'}
      visible={confirmReload} onCancel={() => setConfirmReload(false)}
      footer={<div className="form-actions">
        <Button onClick={() => setConfirmReload(false)}>{lang === 'zh' ? '取消' : 'Cancel'}</Button>
        <Button type="primary" onClick={() => { void reloadAfterConflict(); }}>{lang === 'zh' ? '确认重新加载' : 'Reload now'}</Button>
      </div>}>
      {lang === 'zh'
        ? '服务器上的版本已经变化。重新加载会放弃当前未保存的修改并从最新版本恢复。'
        : 'The server revisions changed. Reloading discards the current unsaved edits and resumes from the latest revision.'}
    </Modal>
  </main>;
}

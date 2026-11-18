import { Route, Routes, useSearchParams } from 'react-router-dom';
import { HomePage } from './pages/HomePage';
import { ProjectCreateDialog, ProjectTemplatesPage } from './pages/ProjectTemplatesPage';
import { ProjectWorkspacePage } from './pages/ProjectWorkspacePage';
import { ParkPtsWorkspacePage } from './pages/ParkPtsWorkspacePage';
import { AppShell } from './layout/AppShell';
import { ApplicationsPage } from './pages/ApplicationsPage';
import { ComparisonResultsPage } from './pages/ComparisonResultsPage';
import { ScenariosPage } from './pages/ScenariosPage';
import { NotFoundState } from './components/ui/States';
import { CasePacksPage } from './pages/CasePacksPage';
import { AnalysisResultsPage } from './pages/AnalysisResultsPage';
import { ModelImportPage } from './pages/ModelImportPage';
import { ModelingPage } from './pages/ModelingPage';
import { ModelingReturnPage } from './pages/ModelingReturnPage';
import { ProjectHistoryPage } from './pages/ProjectHistoryPage';
import { OrganizationCalculationPage } from './pages/OrganizationCalculationPage';
import { CalculationInputsPage } from './pages/CalculationInputsPage';
import { CalculationMethodsPage } from './pages/CalculationMethodsPage';
import { TemplateConfigPage } from './pages/TemplateConfigPage';
import { FrozenModelEditorPage } from './pages/FrozenModelEditorPage';

export function App() {
  const [params, setParams] = useSearchParams();
  const closeCreate = () => setParams(previous => { const next = new URLSearchParams(previous); next.delete('create'); next.delete('template'); return next; }, { replace: true });
  return (
    <AppShell>
      <Routes>
        <Route path="/" element={<HomePage />} />
        <Route path="/templates" element={<ProjectTemplatesPage />} />
        <Route path="/templates/:templateId/config" element={<TemplateConfigPage />} />
        <Route path="/casepacks" element={<CasePacksPage />} />
        <Route path="/applications" element={<ApplicationsPage />} />
        <Route path="/model-import" element={<ModelImportPage />} />
        <Route path="/modeling" element={<ModelingPage />} />
        <Route path="/modeling/return" element={<ModelingReturnPage />} />
        <Route path="/applications/:applicationId/scenarios" element={<ScenariosPage />} />
        <Route path="/applications/:applicationId/workbench" element={<ProjectWorkspacePage />} />
        <Route path="/applications/:applicationId/model-editor" element={<FrozenModelEditorPage />} />
        <Route path="/applications/:applicationId/parks/:parkId/model" element={<ParkPtsWorkspacePage />} />
        <Route path="/applications/:applicationId/history" element={<ProjectHistoryPage />} />
        <Route path="/applications/:applicationId/calculation-inputs" element={<CalculationInputsPage />} />
        <Route path="/applications/:applicationId/calculation-methods" element={<CalculationMethodsPage />} />
        <Route path="/applications/:applicationId/organization" element={<OrganizationCalculationPage />} />
        <Route path="/applications/:applicationId/results" element={<AnalysisResultsPage />} />
        <Route path="/comparison-runs/:runId" element={<ComparisonResultsPage />} />
        <Route path="*" element={<main className="app-page"><NotFoundState /></main>} />
      </Routes>
      {params.get('create') === 'project' ? <ProjectCreateDialog initialSelection={params.get('template') ?? ''} onClose={closeCreate} /> : null}
    </AppShell>
  );
}

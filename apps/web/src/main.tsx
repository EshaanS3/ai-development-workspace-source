import { Suspense, lazy, useCallback, useEffect, useRef, useState } from 'react';
import type { FormEvent, ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import {
  Activity, ArrowDownRight, ArrowRight, BookOpen, Check, ChevronDown, ChevronRight,
  CircleHelp, Code2, FileCode2, FileJson, FileText, Files as FilesIcon, Folder, Gauge,
  GitBranch, GitPullRequest, Layers3, LayoutGrid, ListChecks, Monitor, Plus, Save,
  Sparkles, SquareTerminal, X, Zap
} from 'lucide-react';
import { api } from './client.ts';
import type { Files, Metrics, Session } from './client.ts';
import type { JobTiming, Project, State, Task, Template, Trace } from '../../server/src/domain.ts';
import { states, terminal } from '../../server/src/domain.ts';
import './style.css';

const Editor = lazy(() => import('./EditorPane.tsx'));
const stateLabel: Record<State, string> = {
  QUEUED: 'Queued', RUNNING: 'Inspecting', PROPOSAL_READY: 'Proposal ready', AWAITING_APPROVAL: 'Needs review',
  TESTING: 'Verifying', COMPLETED: 'Completed', FAILED: 'Failed', CANCELLED: 'Cancelled', REJECTED: 'Rejected'
};
const language: Record<Template, string> = { typescript: 'TypeScript', javascript: 'JavaScript', python: 'Python' };
const readable = (error: unknown) => error instanceof Error ? error.message : 'Something went wrong.';
const clock = (date: string) => new Date(date).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });

function Badge({ state }: { state: State }) {
  return <span className={`badge state-${state.toLowerCase()}`}><i />{stateLabel[state]}</span>;
}

function FileGlyph({ path }: { path: string }) {
  const ext = path.split('.').at(-1);
  if (ext === 'ts' || ext === 'js' || ext === 'py') {
    return <span className={`file-glyph glyph-${ext}`}>{ext === 'py' ? 'Py' : ext.toUpperCase()}</span>;
  }
  return ext === 'json' ? <FileJson size={15} className="json-icon" /> : <FileText size={15} className="text-icon" />;
}

function FileTree({ data, selected, choose }: { data: Files; selected: string; choose: (path: string) => void }) {
  const groups = new Map<string, Files['files']>();
  for (const file of data.files) {
    const group = file.path.includes('/') ? file.path.split('/')[0] : '';
    const entries = groups.get(group) ?? [];
    entries.push(file);
    groups.set(group, entries);
  }
  function row(path: string, nested: boolean) {
    return <button key={path} className={`tree-file ${nested ? 'nested' : ''} ${selected === path ? 'selected' : ''}`}
      onClick={() => choose(path)}><FileGlyph path={path} /><span>{path.split('/').at(-1)}</span></button>;
  }
  return <div className="file-tree">
    {[...groups].filter(([group]) => group).map(([group, files]) =>
      <details key={group} open>
        <summary><ChevronRight size={13} /><Folder size={15} />{group}</summary>
        {files.map(file => row(file.path, true))}
      </details>
    )}
    {groups.get('')?.map(file => row(file.path, false))}
  </div>;
}

function Modal({ title, close, children }: { title: string; close: () => void; children: ReactNode }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => { dialog.current?.showModal(); }, []);
  return <dialog ref={dialog} aria-label={title} onCancel={close} onClick={event => { if (event.target === event.currentTarget) close(); }}>
    <div className="modal-inner"><div className="modal-title"><h2>{title}</h2>
      <button aria-label="Close dialog" className="icon-button" onClick={close}><X size={19} /></button>
    </div>{children}</div>
  </dialog>;
}

function App() {
  const [session, setSession] = useState<Session>();
  const [projects, setProjects] = useState<Project[]>([]);
  const [projectId, setProjectId] = useState('');
  const [data, setData] = useState<Files>();
  const [path, setPath] = useState('');
  const [draft, setDraft] = useState('');
  const [task, setTask] = useState<Task>();
  const [traces, setTraces] = useState<Trace[]>([]);
  const [jobTimings, setJobTimings] = useState<JobTiming[]>([]);
  const [view, setView] = useState<'workspace' | 'dashboard'>('workspace');
  const [tab, setTab] = useState<'editor' | 'diff'>('editor');
  const [lower, setLower] = useState<'output' | 'timeline'>('output');
  const [metrics, setMetrics] = useState<Metrics>();
  const [history, setHistory] = useState<Task[]>([]);
  const [filter, setFilter] = useState<State | ''>('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState('');
  const [connection, setConnection] = useState(false);
  const [modal, setModal] = useState<'guide' | 'project' | null>(null);
  const [name, setName] = useState('');
  const [template, setTemplate] = useState<Template>('typescript');
  const [instruction, setInstruction] = useState('');
  const [sample, setSample] = useState(true);
  const [projectMenu, setProjectMenu] = useState(false);
  const submitKey = useRef<{ fingerprint: string; id: string } | null>(null);
  const saveAction = useRef<() => void>(() => {});
  const currentFile = data?.files.find(file => file.path === path);
  const dirty = Boolean(currentFile && currentFile.content !== draft);
  const dirtyRef = useRef(dirty);
  dirtyRef.current = dirty;
  const currentTask = useRef(task);
  currentTask.current = task;
  const currentProject = useRef(projectId);
  currentProject.current = projectId;

  const boot = useCallback(async () => {
    setError('');
    try {
      const active = await api<Session>('/session', { method: 'POST' });
      const list = await api<Project[]>('/projects');
      setSession(active);
      setProjects(list);
      const previous = localStorage.getItem('workspace-project');
      setProjectId(list.find(item => item.id === previous)?.id ?? list[0]?.id ?? '');
    } catch (error) { setError(readable(error)); }
  }, []);
  useEffect(() => { void boot(); }, [boot]);

  useEffect(() => {
    if (!projectId) return;
    localStorage.setItem('workspace-project', projectId);
    let active = true;
    void api<Files>(`/projects/${projectId}/files`).then(result => {
      if (!active) return;
      setData(result);
      const file = result.files.find(file => file.path === result.recipe.path) ?? result.files[0];
      setPath(file?.path ?? '');
      setDraft(file?.content ?? '');
      setInstruction(result.recipe.instruction);
      setSample(true);
    }).catch(error => { if (active) setError(readable(error)); });
    return () => { active = false; };
  }, [projectId]);

  const refreshMetrics = useCallback(() => {
    void api<Metrics>('/status').then(setMetrics).catch(() => setMetrics(undefined));
  }, []);
  useEffect(() => {
    if (!session) return;
    refreshMetrics();
    const interval = setInterval(refreshMetrics, 3500);
    return () => clearInterval(interval);
  }, [session, refreshMetrics]);

  useEffect(() => {
    if (view !== 'dashboard') return;
    let active = true;
    const refresh = () => void api<Task[]>(`/tasks${filter ? `?state=${filter}` : ''}`).then(items => {
      if (active) setHistory(items);
    }).catch(error => { if (active) setError(readable(error)); });
    refresh();
    const interval = setInterval(refresh, 3500);
    return () => { active = false; clearInterval(interval); };
  }, [view, filter]);

  const taskId = task?.id;
  const taskState = task?.state;
  useEffect(() => {
    if (!taskId || lower !== 'timeline') return;
    let current = true;
    void api<JobTiming[]>(`/tasks/${taskId}/jobs`).then(jobs => {
      if (current) setJobTimings(jobs);
    }).catch(error => { if (current) setError(readable(error)); });
    return () => { current = false; };
  }, [taskId, taskState, lower]);
  useEffect(() => {
    if (!taskId) return;
    let active = true;
    let refresh: ReturnType<typeof setTimeout> | undefined;
    let reconnect: ReturnType<typeof setTimeout> | undefined;
    let greatestEvent = 0n;
    let source: EventSource | undefined;
    let backoff = 750;

    function connect() {
      if (!active) return;
      const stream = new EventSource(`/api/tasks/${taskId}/events?after=${greatestEvent}`);
      source = stream;
      stream.onopen = () => {
        if (!active) return;
        backoff = 750;
        setConnection(true);
      };
      stream.onerror = () => {
        if (!active) return;
        stream.close();
        setConnection(false);
        reconnect = setTimeout(connect, backoff);
        backoff = Math.min(backoff * 2, 8000);
      };
      stream.addEventListener('trace', (event: MessageEvent<string>) => {
        if (!active) return;
        const trace = JSON.parse(event.data) as Trace;
        const id = BigInt(trace.id);
        if (id <= greatestEvent) return;
        greatestEvent = id;
        setTraces(items => [...items, trace]);
        if (trace.kind !== 'state' && trace.kind !== 'result') return;
        clearTimeout(refresh);
        refresh = setTimeout(() => {
          void api<Task>(`/tasks/${taskId}`).then(next => {
            if (!active || currentTask.current?.id !== taskId) return;
            const previous = currentTask.current;
            setTask(next);
            if (next.state === 'AWAITING_APPROVAL' && previous?.state !== next.state) setTab('diff');
            if (terminal.includes(next.state)) {
              clearTimeout(reconnect);
              source?.close();
              setConnection(false);
              refreshMetrics();
            }
          }).catch(error => { if (active) setError(readable(error)); });
        }, 80);
      });
    }

    connect();
    return () => {
      active = false;
      clearTimeout(refresh);
      clearTimeout(reconnect);
      source?.close();
      setConnection(false);
    };
  }, [taskId, refreshMetrics]);

  function chooseProject(id: string) {
    if (id === projectId) { setProjectMenu(false); return true; }
    if (dirty && !window.confirm('Switch projects and discard unsaved edits?')) return false;
    setProjectId(id); setData(undefined); setTask(undefined); setTraces([]); setJobTimings([]); setPath(''); setTab('editor'); setProjectMenu(false);
    return true;
  }

  async function action(label: string, work: () => Promise<void>) {
    if (busy) return;
    setBusy(label); setError('');
    try { await work(); } catch (error) { setError(readable(error)); }
    finally { setBusy(''); }
  }

  function chooseFile(next: string) {
    if (next !== path && dirty && !window.confirm('Discard unsaved edits to this file?')) return;
    setPath(next);
    if (next !== path) setDraft(data?.files.find(file => file.path === next)?.content ?? '');
    setTab('editor');
  }

  function save() {
    if (!data || !dirty) return;
    const editingProject = data.project.id;
    void action('save', async () => {
      const { revision } = await api<{ revision: number }>(`/projects/${editingProject}/files`, {
        method: 'PUT', body: { path, content: draft, revision: data.project.revision }
      });
      if (currentProject.current !== editingProject) return;
      setData({ ...data, project: { ...data.project, revision }, files: data.files.map(file => file.path === path ? { path, content: draft } : file) });
    });
  }
  saveAction.current = save;
  const onEditorSave = useCallback(() => saveAction.current(), []);

  function runTask(event: FormEvent) {
    event.preventDefault();
    if (!data || !instruction.trim()) return;
    const fingerprint = JSON.stringify([projectId, instruction.trim(), sample]);
    if (submitKey.current?.fingerprint !== fingerprint) submitKey.current = { fingerprint, id: crypto.randomUUID() };
    const requestId = submitKey.current.id;
    void action('submit', async () => {
      const next = await api<Task>(`/projects/${projectId}/tasks`, {
        method: 'POST', body: { requestId, instruction, ...(sample ? { recipe: data.recipe.id } : {}) }
      });
      submitKey.current = null;
      if (currentProject.current !== projectId) return;
      setTraces([]); setJobTimings([]); setTask(next); setLower('output'); refreshMetrics();
    });
  }

  function review(decision: 'approve' | 'reject' | 'cancel') {
    if (!task) return;
    if (decision === 'approve' && dirty) { setError('Save or discard your unsaved edit before approving.'); return; }
    const targetProject = task.project_id;
    void action(decision, async () => {
      const next = await api<Task>(`/tasks/${task.id}/${decision}`, { method: 'POST' });
      if (currentTask.current?.id !== next.id) return;
      setTask(next);
      if (decision === 'approve') {
        const result = await api<Files>(`/projects/${targetProject}/files`);
        if (currentProject.current === targetProject && !dirtyRef.current) {
          setData(result);
          setDraft(result.files.find(file => file.path === path)?.content ?? '');
        }
      }
      refreshMetrics();
    });
  }

  function openHistory(entry: Task) {
    if (!chooseProject(entry.project_id)) return;
    if (entry.id !== task?.id) { setTraces([]); setJobTimings([]); }
    setTask(entry);
    setTab(entry.proposal ? 'diff' : 'editor');
    setView('workspace');
  }

  function newProject(event: FormEvent) {
    event.preventDefault();
    if (dirty && !window.confirm('Create a project and discard unsaved edits?')) return;
    void action('project', async () => {
      const next = await api<Project>('/projects', { method: 'POST', body: { name, template } });
      setProjects(items => [...items, next]); setProjectId(next.id); setTask(undefined);
      setData(undefined); setTraces([]); setJobTimings([]); setPath(''); setTab('editor'); setView('workspace');
      setModal(null); setProjectMenu(false); setName('');
    });
  }

  const project = projects.find(item => item.id === projectId);
  const logs = traces.filter(trace => trace.kind === 'log' || trace.kind === 'result');
  const active = task && !terminal.includes(task.state);
  const approving = task?.state === 'AWAITING_APPROVAL';
  const subtitle = data?.project.template === 'python' ? 'Text processing sample' : 'Transaction utilities sample';

  return <div className="shell">
    <header className="topbar">
      <button className="brand" onClick={() => setView('workspace')} aria-label="Workspace home">
        <span className="brand-mark"><Code2 size={21} strokeWidth={2.5} /></span>
        <span>AI Development <strong>Workspace</strong></span>
      </button>
      <nav aria-label="Main navigation">
        <button className={view === 'workspace' ? 'nav-active' : ''} onClick={() => setView('workspace')}><Layers3 size={16} /> Workspace</button>
        <button className={view === 'dashboard' ? 'nav-active' : ''} onClick={() => setView('dashboard')}><LayoutGrid size={16} /> Dashboard</button>
      </nav>
      <div className="header-right">
        <span className={`system-chip ${metrics?.workers ? 'online' : ''}`}><i />{metrics?.workers ? 'Worker online' : 'Worker offline'}</span>
        <button className="icon-button" title="Demo walkthrough" aria-label="Demo walkthrough" onClick={() => setModal('guide')}><CircleHelp size={20} /></button>
      </div>
    </header>

    {error && <div className="error-banner" role="alert"><span>{error}</span>
      {!session && <button onClick={() => void boot()}>Retry</button>}
      <button className="icon-button" aria-label="Dismiss error" onClick={() => setError('')}><X size={17} /></button>
    </div>}

    {view === 'workspace' ? <main className="workspace">
      <aside className="sidebar">
        <div className="side-section">
          <div className="panel-label">PROJECT <button className="icon-button" onClick={() => setModal('project')} aria-label="New project"><Plus size={17} /></button></div>
          <div className="project-switch">
            <button className="project-select" aria-expanded={projectMenu} onClick={() => setProjectMenu(value => !value)}>
              <span className="project-icon"><GitBranch size={18} /></span>
              <span className="project-name"><strong>{project?.name ?? 'Loading projects'}</strong><small>{project ? language[project.template] : 'Workspace'}</small></span>
              <ChevronDown size={15} />
            </button>
            {projectMenu && <div className="project-menu">
              {projects.map(item => <button key={item.id} onClick={() => chooseProject(item.id)}>{item.name}{item.id === projectId && <Check size={14} />}</button>)}
              <button onClick={() => setModal('project')}><span>New project</span><Plus size={15} /></button>
            </div>}
          </div>
        </div>
        <div className="side-section explorer">
          <div className="panel-label"><span><FilesIcon size={15} /> EXPLORER</span></div>
          {data ? <FileTree data={data} selected={path} choose={chooseFile} /> : <p className="muted small">{projectId ? 'Loading files…' : 'Open a project to browse files.'}</p>}
        </div>
        <div className="sidebar-bottom">
          <div className="sample-mark"><Monitor size={15} /> {session?.mode === 'local' ? 'Local workspace' : 'Demo workspace'}</div>
          <button className="guide-link" onClick={() => setModal('guide')}><BookOpen size={15} /> Demo walkthrough <ArrowRight size={14} /></button>
        </div>
      </aside>

      <section className="main-panel" aria-label="Project workspace">
        <div className="project-heading">
          <div><div className="breadcrumb">Projects <ChevronRight size={12} /> <span>{project?.name ?? 'Workspace'}</span></div>
          <h1>{project?.name ?? 'Workspace'}</h1><p>{project ? subtitle : 'Loading your project'}</p></div>
          {data && <span className="revision"><GitBranch size={15} /> main <span>·</span> rev {data.project.revision}</span>}
        </div>
        <div className="editor-card">
          <div className="editor-tabs">
            <button className={tab === 'editor' ? 'selected' : ''} onClick={() => setTab('editor')}><FileCode2 size={15} /> {path.split('/').at(-1) || 'Editor'} {dirty && <i />}</button>
            <button className={tab === 'diff' ? 'selected' : ''} onClick={() => setTab('diff')}><GitPullRequest size={15} /> Changes {task?.proposal && <span>{task.proposal.length}</span>}</button>
            <button className="save" disabled={!dirty || Boolean(busy)} onClick={save}><Save size={15} /> Save</button>
          </div>
          {tab === 'editor' ? <>
            <div className="editor-path"><FileGlyph path={path} /> {path || 'No file selected'}</div>
            <div className="editor-content">
              {data && path ? <Suspense fallback={<div className="editor-loading">Loading editor…</div>}>
                <Editor key={data.project.id + path} path={`${data.project.id}/${path}`} value={draft} onChange={setDraft} onSave={onEditorSave} />
              </Suspense> : <div className="editor-loading">Select a file to start editing.</div>}
            </div>
          </> : <div className="diff-view">
            {task?.proposal?.length ? task.proposal.map(change => <div key={change.path} className="diff-file">
              <div className="editor-path"><FileGlyph path={change.path} /> {change.path}</div>
              <pre>{change.patch.split('\n').filter(line => !/^(Index:|={5,}|--- a\/|\+\+\+ b\/)/.test(line)).map((line, index) =>
                <span key={index} className={line.startsWith('+') ? 'diff-add' : line.startsWith('-') ? 'diff-del' : line.startsWith('@@') ? 'diff-hunk' : ''}>{line || ' '}</span>
              )}</pre>
            </div>) : <div className="editor-loading"><GitPullRequest size={21} /> A proposal will appear here when it’s ready for review.</div>}
          </div>}
        </div>

        <section className="execution" aria-label="Execution console">
          <div className="execution-tabs">
            <button className={lower === 'output' ? 'selected' : ''} onClick={() => setLower('output')}><SquareTerminal size={15} /> Output</button>
            <button className={lower === 'timeline' ? 'selected' : ''} onClick={() => setLower('timeline')}><ListChecks size={15} /> Timeline</button>
            <span>{task?.result ? (task.result.mode === 'simulated' ? 'Simulated checks' : 'Docker tests') : 'Execution console'}</span>
          </div>
          <div className="console-body" aria-live="polite">
            {lower === 'output' ? (
              logs.length ? logs.map(trace => <div className="log-line" key={trace.id}><time>{clock(trace.created_at)}</time><span>{trace.message}</span></div>)
                : <div className="console-empty"><SquareTerminal size={17} /><span>{task ? 'Test output appears after you approve the changes.' : 'Test output will appear here when a task runs.'}</span></div>
            ) : (
              traces.length ? <>
                {jobTimings.length > 0 && <div className="job-timings">{jobTimings.map(job => <span key={job.id}>
                  {job.kind === 'propose' ? 'Proposal' : 'Verification'} · {job.status} · {job.attempt ? `attempt ${job.attempt}` : 'waiting'}
                  {job.started_at && job.finished_at ? ` · ${((Date.parse(job.finished_at) - Date.parse(job.started_at)) / 1000).toFixed(1)}s` : ''}
                </span>)}</div>}
                {traces.map(trace => <div className="trace-line" key={trace.id}><time>{clock(trace.created_at)}</time><span>{trace.kind}</span><p>{trace.message}</p></div>)}
              </>
                : <div className="console-empty"><Activity size={17} /> Submit a task to see its execution timeline.</div>
            )}
          </div>
        </section>
      </section>

      <aside className="agent-panel" aria-label="Agent">
        <div className="agent-title"><span className="agent-mark"><Sparkles size={19} /></span><div><h2>Coding agent</h2>
          <p>{session?.provider === 'model' ? 'OpenAI-compatible provider' : 'Deterministic provider'}</p></div>
          <span className="agent-tag">{session?.mode === 'local' ? 'LOCAL' : 'DEMO'}</span></div>
        <div className="agent-body">
          <form onSubmit={runTask}>
            <label htmlFor="task-instruction">Task instruction</label>
            <textarea id="task-instruction" maxLength={1800} value={instruction} readOnly={session?.mode === 'demo'}
              onChange={event => { setInstruction(event.target.value); setSample(false); }} placeholder="Describe the code change you want to make" />
            <button className="primary run-button" disabled={!data || !instruction.trim() || Boolean(busy) || Boolean(active) || dirty}>
              <Zap size={16} /> {busy === 'submit' ? 'Submitting…' : 'Run task'} <ArrowRight size={16} />
            </button>
          </form>
          {!task && data && <button className="recipe-card" onClick={() => { setInstruction(data.recipe.instruction); setSample(true); chooseFile(data.recipe.path); }}>
            <span className="recipe-icon"><ArrowDownRight size={16} /></span><span><small>SAMPLE TASK</small><strong>{data.recipe.title}</strong></span><ChevronRight size={15} />
          </button>}
          <div className="activity-head"><h3>Task activity</h3>{task && <Badge state={task.state} />}</div>
          {task ? <div className="task-content">
            <p className="task-summary">{task.summary ?? task.instruction}</p>
            {task.error && <p className="task-error">{task.error}</p>}
            {task.result && <p className={`result ${task.result.passed ? 'success' : ''}`}>{task.result.passed && <Check size={15} />}{task.result.detail}</p>}
            {approving && <div className="review-card">
              <div><GitPullRequest size={16} /> {task.proposal?.length} {task.proposal?.length === 1 ? 'file' : 'files'} changed</div>
              <button className="text-button" onClick={() => setTab('diff')}>Review changes <ArrowRight size={14} /></button>
              <div className="review-actions"><button className="primary" disabled={Boolean(busy)} onClick={() => review('approve')}>Approve</button>
                <button className="secondary" disabled={Boolean(busy)} onClick={() => review('reject')}>Reject</button></div>
            </div>}
            <ol className="agent-events">
              {traces.filter(trace => trace.kind !== 'log').slice(-6).map(trace =>
                <li key={trace.id}><i /><span>{trace.message}<small>{clock(trace.created_at)}</small></span></li>
              )}
            </ol>
            {active && <button className="text-button cancel" disabled={Boolean(busy)} onClick={() => review('cancel')}>Cancel task</button>}
          </div> : <div className="empty-activity"><Activity size={19} /><p>No task activity yet</p><span>Run the sample task to inspect files and review a proposed change.</span></div>}
        </div>
        <div className="agent-footer"><i className={connection ? 'live' : ''} />{connection ? 'Live event stream' : 'Persisted execution history'}</div>
      </aside>
    </main> : <main className="dashboard">
      <div className="breadcrumb">Workspace <ChevronRight size={12} /> <span>Dashboard</span></div>
      <div className="dashboard-title"><div><h1>Execution dashboard</h1><p>Monitor queue activity and open previous task runs.</p></div>
        <button className="secondary" onClick={() => setView('workspace')}><Code2 size={16} /> Open workspace</button></div>
      <div className="metric-grid">
        {([
          ['Workers online', metrics?.workers, Activity], ['Queued jobs', metrics?.queued, Layers3],
          ['Running jobs', metrics?.running, Zap], ['Verified runs', metrics?.completed, Check],
          ['Job retries', metrics?.retries, GitBranch], ['Avg. verification', metrics?.average_ms == null ? undefined : `${(metrics.average_ms / 1000).toFixed(1)}s`, Gauge]
        ] as const).map(([label, value, Icon]) => <div className="metric" key={label}><Icon size={18} /><strong>{value ?? '—'}</strong><span>{label}</span></div>)}
      </div>
      <section className="dashboard-projects" aria-label="Projects">
        <div className="history-head"><h2>Projects</h2><button className="text-button" onClick={() => setModal('project')}><Plus size={15} /> New project</button></div>
        <div className="dashboard-project-list">
          {projects.map(item => <button key={item.id} onClick={() => { if (chooseProject(item.id)) setView('workspace'); }}>
            <span className="project-icon"><GitBranch size={16} /></span><span><strong>{item.name}</strong><small>{language[item.template]}</small></span><ArrowRight size={15} />
          </button>)}
        </div>
      </section>
      <section className="history">
        <div className="history-head"><h2>Task history</h2><label>Status <select value={filter} onChange={event => setFilter(event.target.value as State | '')}>
          <option value="">All statuses</option>{states.map(state => <option key={state} value={state}>{stateLabel[state]}</option>)}
        </select></label></div>
        {history.length ? <div className="table-wrap"><table><thead><tr><th>Task</th><th>Project</th><th>Status</th><th>Created</th><th>Duration</th><th aria-label="Open task" /></tr></thead>
          <tbody>{history.map(entry => <tr key={entry.id}>
            <td><button className="history-link" onClick={() => openHistory(entry)}>{entry.summary ?? entry.instruction}</button></td>
            <td>{projects.find(item => item.id === entry.project_id)?.name ?? 'Sample project'}</td>
            <td><Badge state={entry.state} /></td><td>{new Date(entry.created_at).toLocaleString()}</td>
            <td>{entry.completed_at ? `${Math.round((Date.parse(entry.completed_at) - Date.parse(entry.created_at)) / 1000)}s` : '—'}</td>
            <td><button className="icon-button" aria-label={`Open task ${entry.summary ?? entry.instruction}`} onClick={() => openHistory(entry)}><ArrowRight size={17} /></button></td>
          </tr>)}</tbody></table></div> : <div className="history-empty"><ListChecks size={22} /><p>{filter ? 'No tasks match this status.' : 'No tasks yet. Run a sample task in the workspace.'}</p></div>}
      </section>
    </main>}

    {modal === 'guide' && <Modal title="Demo walkthrough" close={() => setModal(null)}>
      <p className="muted">Start with a seeded project and follow a change from task submission to verification.</p>
      <ol className="guide-steps">
        <li><strong>Open a project</strong><span>Ledger Toolkit includes a TypeScript task. Text Utilities includes a Python task.</span></li>
        <li><strong>Run the suggested task</strong><span>The deterministic agent inspects the project and prepares an edit.</span></li>
        <li><strong>Review and approve the diff</strong><span>Approval writes the change and queues the verification job.</span></li>
        <li><strong>Inspect the result</strong><span>Follow the output and timeline. Reopen any run from Dashboard.</span></li>
      </ol>
      <p className="guide-note">{session?.execution === 'docker' ? 'Verification runs the fixed sample suite in Docker.' : 'Demo verification checks a known sample snapshot and labels the results as simulated.'}</p>
      <button className="primary" onClick={() => { setModal(null); setView('workspace'); }}>Open workspace <ArrowRight size={16} /></button>
    </Modal>}
    {modal === 'project' && <Modal title="New project" close={() => setModal(null)}>
      <form className="new-project-form" onSubmit={newProject}>
        <label>Project name <input value={name} onChange={event => setName(event.target.value)} maxLength={60} required autoFocus /></label>
        <label>Sample template <select value={template} onChange={event => setTemplate(event.target.value as Template)}>
          {Object.entries(language).map(([value, title]) => <option key={value} value={value}>{title}</option>)}
        </select></label>
        <button className="primary" disabled={!name.trim() || Boolean(busy)}><Plus size={17} /> Create project</button>
      </form>
    </Modal>}
  </div>;
}

createRoot(document.getElementById('root')!).render(<App />);

import type { Project, ProjectUpdate } from '@relay/contract';
import { useEffect, useId, useRef, useState, type JSX, type SubmitEvent } from 'react';
import { childrenOf, parentChoices } from '../app/project-tree.js';
import { Button } from '../components/button.js';
import { ConfirmDialog } from '../components/confirm-dialog.js';
import { ErrorBanner } from '../components/error-banner.js';
import {
  DIALOG_ACTIONS,
  DialogBusy,
  DialogCancel,
  PanelFormDialog,
} from '../components/form-dialog.js';
import { ICON, Plus } from '../components/icons.js';
import { Panel, PANEL_LIST, PANEL_ROW } from '../components/panel.js';
import { Loading } from '../components/loading.js';
import { useProjects, useProjectWrites } from '../hooks/use-projects.js';
import { ProjectAccess } from './project-access.js';

const CONTROL = 'min-h-8 rounded-control border border-border-strong bg-surface px-2';
const ROOT = '';

/** Indents an option by its level, since a select can't nest. */
function ParentField(props: {
  label?: string;
  projects: readonly Project[];
  moving: Project | null;
  value: string;
}): JSX.Element {
  const { label, projects, moving, value } = props;
  const [chosen, setChosen] = useState(value);
  const choices = parentChoices(projects, moving?.id ?? null);
  // A select whose chosen option goes away (deleted, or now under this project or too deep) falls
  // back to its first, Top level, which would move the project there unasked; keeping the choice
  // lets the submit refuse it instead.
  const gone = chosen !== ROOT && !choices.some(({ project }) => project.id === chosen);
  return (
    <select
      name="parent"
      {...(label === undefined ? {} : { 'aria-label': label })}
      value={chosen}
      onChange={(event) => {
        setChosen(event.target.value);
      }}
      className={CONTROL}
    >
      <option value={ROOT}>Top level</option>
      {gone && <option value={chosen}>Unavailable project</option>}
      {choices.map(({ project, level }) => (
        <option key={project.id} value={project.id}>
          {`${' '.repeat(level - 1)}${project.name}`}
        </option>
      ))}
    </select>
  );
}

/** True when the picked parent is no longer one the project can go under. */
function parentGone(projects: readonly Project[], moving: Project | null, parent: string): boolean {
  if (parent === ROOT || parent === (moving?.parent_id ?? ROOT)) return false;
  return !parentChoices(projects, moving?.id ?? null).some(({ project }) => project.id === parent);
}

function fieldText(fields: FormData, name: string): string {
  const value = fields.get(name);
  return typeof value === 'string' ? value : '';
}

/** Only what changed, so a plain rename never sends a move (and writes no move audit row). */
export function projectChange(project: Project, name: string, parent: string): ProjectUpdate {
  const change: ProjectUpdate = {};
  const trimmed = name.trim();
  if (trimmed !== '' && trimmed !== project.name) change.name = trimmed;
  const parentId = parent === ROOT ? null : parent;
  if (parentId !== project.parent_id) change.parent_id = parentId;
  return change;
}

/** One level of the tree as a list, each project's own projects nested inside its item. */
function ProjectBranch(props: {
  label?: string;
  parent: string | null;
  tree: ReadonlyMap<string | null, readonly Project[]>;
  render: (project: Project) => JSX.Element;
}): JSX.Element | null {
  const { label, parent, tree, render } = props;
  const projects = tree.get(parent) ?? [];
  if (projects.length === 0) return null;
  return (
    <ul
      aria-label={label}
      className={`m-0 list-none p-0 ${parent === null ? PANEL_LIST : 'mt-2 ms-6 grid gap-2 border-l border-border ps-3'}`}
    >
      {projects.map((project) => (
        <li key={project.id} className={parent === null ? PANEL_ROW : ''}>
          {render(project)}
          <ProjectBranch parent={project.id} tree={tree} render={render} />
        </li>
      ))}
    </ul>
  );
}

/**
 * Settings > Projects (REQ-451): the workspace's projects as a tree, five levels at most. Admins
 * and owners create, rename, move and delete, and cap members per project; everyone else reads.
 * The api checks every write.
 */
export function ProjectsPage({ writable }: { writable: boolean }): JSX.Element {
  // Admin only mounts this page after its own flags read showed projects on.
  const { projects } = useProjects(true);
  const [notice, setNotice] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<Project | null>(null);
  const [creating, setCreating] = useState(false);
  const [createProblem, setCreateProblem] = useState<string | null>(null);
  const createTitleId = useId();
  const status = useRef<HTMLParagraphElement>(null);

  // A save remounts the form and a delete removes it, so focus moves to the outcome instead.
  useEffect(() => {
    if (notice !== null) status.current?.focus();
  }, [notice]);

  const { create, update, remove } = useProjectWrites(({ kind, project }) => {
    const verb = kind === 'created' ? 'Created' : kind === 'saved' ? 'Saved' : 'Deleted';
    if (kind === 'created') setCreating(false);
    setNotice(`${verb} ${project.name}.`);
  });

  function start(): void {
    setNotice(null);
    create.reset();
    update.reset();
    remove.reset();
  }

  function submitCreate(event: SubmitEvent<HTMLFormElement>): void {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    const name = fieldText(fields, 'name').trim();
    const parent = fieldText(fields, 'parent');
    start();
    if (name === '') {
      setCreateProblem('Give the project a name.');
      return;
    }
    if (parentGone(projects.data ?? [], null, parent)) {
      setCreateProblem('That parent project is no longer available. Pick another.');
      return;
    }
    setCreateProblem(null);
    create.mutate(parent === ROOT ? { name } : { name, parent_id: parent });
  }

  function submitUpdate(event: SubmitEvent<HTMLFormElement>, project: Project): void {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    const parent = fieldText(fields, 'parent');
    start();
    if (parentGone(projects.data ?? [], project, parent)) {
      setNotice(`The parent picked for ${project.name} is no longer available. Pick another.`);
      return;
    }
    const body = projectChange(project, fieldText(fields, 'name'), parent);
    if (Object.keys(body).length === 0) {
      setNotice(`No changes to ${project.name}.`);
      return;
    }
    update.mutate({ id: project.id, body });
  }

  if (projects.isPending) return <Loading />;
  if (projects.data === undefined)
    return <ErrorBanner error={projects.error} onRetry={() => void projects.refetch()} />;

  const all = projects.data;
  const tree = childrenOf(all);
  const pending = create.isPending || update.isPending || remove.isPending;
  // A create's refusal shows in its dialog, which stays open until the create answers.
  const error = update.error ?? remove.error;

  function renderProject(project: Project): JSX.Element {
    if (!writable)
      return (
        <span className="font-medium">
          {project.name}
          {project.is_default && <span className="text-fg-muted"> (default)</span>}
        </span>
      );
    return (
      <>
        <form
          // A new key after a save resets the fields to what the api now holds.
          key={`${project.name}:${project.parent_id ?? ''}`}
          aria-label={project.name}
          onSubmit={(event) => {
            submitUpdate(event, project);
          }}
          className="flex flex-wrap items-center gap-2"
        >
          <input
            name="name"
            aria-label={`Name of ${project.name}`}
            defaultValue={project.name}
            required
            maxLength={120}
            className={CONTROL}
          />
          {project.is_default ? (
            <span className="text-sm text-fg-muted">Default project, stays at the top level</span>
          ) : (
            <ParentField
              label={`Parent of ${project.name}`}
              projects={all}
              moving={project}
              value={project.parent_id ?? ROOT}
            />
          )}
          <Button type="submit" variant="secondary" disabled={pending}>
            Save
          </Button>
          {!project.is_default && (
            <Button
              variant="secondary"
              disabled={pending}
              onClick={() => {
                setConfirm(project);
              }}
            >
              Delete
            </Button>
          )}
        </form>
        <ProjectAccess project={project} />
      </>
    );
  }

  return (
    <>
      <p className="m-0 text-sm text-fg-muted">
        Projects hold workflows like folders and nest up to five levels deep.
      </p>
      {notice !== null && (
        <p role="status" ref={status} tabIndex={-1}>
          {notice}
        </p>
      )}
      {error !== null && <ErrorBanner error={error} />}
      <Panel
        titleId="projects-tree"
        title="All projects"
        flush
        actions={
          <>
            <span className="text-sm text-fg-subtle">
              {all.length === 1 ? '1 project' : `${String(all.length)} projects`}
            </span>
            {writable && (
              <Button
                disabled={pending}
                onClick={() => {
                  start();
                  setCreateProblem(null);
                  setCreating(true);
                }}
              >
                <Plus {...ICON} />
                New project
              </Button>
            )}
          </>
        }
      >
        <ProjectBranch label="Projects" parent={null} tree={tree} render={renderProject} />
      </Panel>
      {writable && (
        <PanelFormDialog
          open={creating}
          titleId={createTitleId}
          title="New project"
          // A created project's status line takes focus; Cancel returns to the button.
          returnFocus={notice === null}
          onClose={() => {
            create.reset();
            setCreating(false);
          }}
        >
          <DialogBusy busy={create.isPending} />
          <form aria-labelledby={createTitleId} onSubmit={submitCreate} className="grid gap-3">
            <label className="grid min-w-0 gap-1 text-sm">
              Project name
              <input name="name" required maxLength={120} className={CONTROL} />
            </label>
            <label className="grid gap-1 text-sm">
              Inside
              <ParentField projects={all} moving={null} value={ROOT} />
            </label>
            {createProblem !== null && <p role="alert">{createProblem}</p>}
            {create.error !== null && <ErrorBanner error={create.error} />}
            <div className={DIALOG_ACTIONS}>
              <DialogCancel disabled={create.isPending} />
              <Button type="submit" disabled={pending}>
                Create project
              </Button>
            </div>
          </form>
        </PanelFormDialog>
      )}
      <ConfirmDialog
        copy={
          confirm === null
            ? null
            : {
                title: 'Delete project?',
                description: `Delete ${confirm.name}. A project that still holds workflows or projects can't be deleted; move them out first.`,
                confirm: 'Delete project',
                destructive: true,
              }
        }
        onCancel={() => {
          setConfirm(null);
        }}
        onConfirm={() => {
          if (confirm === null) return;
          start();
          remove.mutate(confirm);
          setConfirm(null);
        }}
      />
    </>
  );
}

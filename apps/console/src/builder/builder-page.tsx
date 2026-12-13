import { useContext, useMemo, useState, type JSX } from 'react';
import type { StepCategory } from '@relay/contract';
import { hrefFor } from '../app/router.js';
import { buttonClass } from '../components/button.js';
import { ArrowLeft, ICON } from '../components/icons.js';
import { ErrorBanner } from '../components/error-banner.js';
import { Loading } from '../components/loading.js';
import { useCatalog } from '../hooks/use-catalog.js';
import { useWorkflow } from '../hooks/use-workflows.js';
import { BuilderEditor } from './builder-editor.js';
import { useBuilderLayout } from './use-builder-layout.js';
import { CategoryContext } from './categories.js';
import { ContextualHint } from '../components/contextual-hint.js';
import { BarSlotsContext } from './bar-slots.js';
import { ShellChromeContext } from '../components/shell-slot.js';
import { TraceMark } from '../components/trace-mark.js';
import { BuilderMore } from './builder-more.js';

/**
 * The builder (REQ-315, REQ-316): the workflow's current definition on the canvas, cards movable
 * and tidied, and the definition edited in place. Keeping positions and drafts is REQ-313/314.
 * Cards and the Steps list show their step's category from the catalog (REQ-510, REQ-317).
 */
export function BuilderPage(props: { workflowId: string }): JSX.Element {
  const { workflowId } = props;
  const workflow = useWorkflow(workflowId);
  const layout = useBuilderLayout(workflowId);
  // Same query the editor's picker reads, so this adds no request.
  const catalog = useCatalog();
  const categoryOf = useMemo(() => {
    const byType = new Map<string, StepCategory>();
    for (const n of catalog.data?.nodes ?? []) if (n.ui !== null) byType.set(n.type, n.ui.category);
    return (type: string): StepCategory | null => byType.get(type) ?? null;
  }, [catalog.data]);
  const [status, setStatus] = useState<HTMLElement | null>(null);
  const [actions, setActions] = useState<HTMLElement | null>(null);
  const [tools, setTools] = useState<HTMLElement | null>(null);
  const slots = useMemo(() => ({ status, actions, tools }), [status, actions, tools]);
  const chrome = useContext(ShellChromeContext);
  const name = workflow.data?.name ?? workflowId;
  return (
    <section aria-labelledby="builder-title" className="grid gap-3">
      {/*
       * The builder owns the viewport, as in the preview (D-3207): a strip that leads back, the
       * bar with the name and Publish, and the editor's tools row under it.
       */}
      <div data-builder-bar className="-mx-4 -mt-4 bg-surface md:-mx-7 md:-mt-6">
        <p
          data-builder-strip=""
          className="m-0 flex min-h-10 flex-wrap items-center gap-x-2.5 border-b bg-[color-mix(in_srgb,var(--accent)_8%,var(--surface))] px-4 py-1 text-sm text-fg md:px-6"
        >
          <a
            href={hrefFor({ name: 'workflow', workflowId })}
            className={buttonClass('ghost', 'min-h-7 px-2! py-0! text-xs')}
          >
            <ArrowLeft {...ICON} />
            Back to workflow
          </a>
          <span className="min-w-0">
            Editing <b className="font-semibold">{name}</b>
            {workflow.data !== undefined &&
              (workflow.data.status === 'published'
                ? ' · edits stay a draft until you publish · live runs keep the published version'
                : ' · a draft, not published yet')}
          </span>
        </p>
        <header className="flex flex-wrap items-center gap-x-2.5 gap-y-2 border-b px-4 py-2 md:flex-nowrap md:px-6">
          <span aria-hidden="true" className="inline-flex shrink-0">
            <TraceMark plot />
          </span>
          {/* Below lg the crumb gives its room to the name; the strip still leads out. */}
          <a
            href={hrefFor({ name: 'workflows' })}
            className="shrink-0 text-sm text-fg-muted no-underline hover:underline md:max-lg:hidden"
          >
            Workflows
          </a>
          <span aria-hidden="true" className="text-sm text-fg-subtle md:max-lg:hidden">
            /
          </span>
          <h1
            id="builder-title"
            tabIndex={-1}
            title={name}
            className="m-0 min-w-0 truncate text-base font-semibold"
          >
            {/* The page's name stays "Builder: …" for screen readers; the crumb shows the rest. */}
            <span className="sr-only">Builder:</span> {name}
          </h1>
          <span ref={setStatus} className="flex shrink-0 empty:hidden max-lg:hidden" />
          {/* The name gives way first, so Publish stays on this row (D-3028). */}
          <div
            ref={setActions}
            className="ms-auto flex shrink-0 flex-wrap items-center gap-2 empty:hidden"
          />
          {chrome !== null && <BuilderMore chrome={chrome} />}
        </header>
        <div
          ref={setTools}
          className="flex flex-wrap items-center gap-1 border-b px-4 py-1.5 md:px-6 empty:hidden"
        />
      </div>
      {/* Only beside a canvas: a tip about moving steps means nothing on a load error. */}
      {workflow.data !== undefined && layout !== 'loading' && (
        <ContextualHint
          screen="builder"
          heading={() => document.getElementById('builder-title')}
          // The tip is about moving steps, which a viewer can't save.
          hiddenFor={['viewer']}
        />
      )}
      {workflow.isPending && <Loading />}
      {workflow.isError && <ErrorBanner error={workflow.error} />}
      {workflow.data !== undefined && layout !== 'loading' && (
        // The first read seeds the edits; a background refetch must not throw them away.
        <CategoryContext value={categoryOf}>
          <BarSlotsContext value={slots}>
            <BuilderEditor
              key={workflowId}
              workflowId={workflowId}
              definition={workflow.data.definition}
              layout={layout}
            />
          </BarSlotsContext>
        </CategoryContext>
      )}
    </section>
  );
}

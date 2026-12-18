import { Combobox } from '@base-ui/react/combobox';
import { useQueryClient, type QueryClient } from '@tanstack/react-query';
import { useRouter } from '@tanstack/react-router';
import type { MyOrgs } from '@relay/contract';
import { lazy, Suspense, useCallback, useEffect, useRef, useState, type JSX } from 'react';
import { clearFreshSignIn, isFreshSignIn } from '../app/fresh-sign-in.js';
import { useTwoStepPrompt } from '../app/two-step-prompt.js';
import {
  findWorkspaceAddress,
  replaceWorkspaceSearch,
  workspaceAddress,
  workspaceAddressForId,
  workspaceSearchFromLocation,
} from '../app/workspace-address.js';
import {
  currentSpace,
  useActiveWorkspace,
  useCreateOrg,
  useCreateWorkspace,
  useEnterWorkspace,
  useSettleWorkspace,
  useMyOrgs,
} from '../hooks/use-org-settings.js';
import { CreateSpaceDialog } from '../routes/org/create-space-dialog.js';
import { buttonClass } from './button.js';
import { ChevronDown, ICON } from './icons.js';
import { initials } from './initials.js';
import { workspaceCaption } from './workspace-card.js';
import { OrgPicker } from './org-picker.js';
import { useToast } from './toaster.js';

const ITEM =
  'flex w-full cursor-pointer items-center gap-2 rounded-control px-2 py-1 text-left text-fg no-underline data-highlighted:bg-hover data-disabled:cursor-not-allowed data-disabled:bg-transparent data-disabled:text-fg-muted';
/**
 * Focus the menu button still owes after the org picker closes. A switch re-reads the org list,
 * which remounts this whole menu however long that takes, so the debt is spent by the first
 * button placed rather than timed out. One per app (its query client), so no other app shares it.
 */
interface HandOver {
  focusMenu: boolean;
  /** Set while a switch waits for the overview to open: the menu remounts once it lands. */
  switching: boolean;
}
const handOvers = new WeakMap<QueryClient, HandOver>();
function handOverFor(cache: QueryClient): HandOver {
  let handOver = handOvers.get(cache);
  if (handOver === undefined) {
    handOver = { focusMenu: false, switching: false };
    handOvers.set(cache, handOver);
  }
  return handOver;
}
function oweMenuFocus(cache: QueryClient): void {
  handOverFor(cache).focusMenu = true;
}
function markSwitching(cache: QueryClient, switching: boolean): void {
  handOverFor(cache).switching = switching;
}
/** Focuses the button if focus is owed; kept owing while a switch will remount it again. */
function payMenuFocus(cache: QueryClient, button: HTMLButtonElement | null): void {
  const handOver = handOverFor(cache);
  if (button === null || !handOver.focusMenu) return;
  // On a phone the trigger lives in a hidden column, so focus goes to the page instead.
  if (button.closest('[hidden]') === null) button.focus();
  else focusPageHeading();
  if (!handOver.switching) handOver.focusMenu = false;
}
const LABEL = 'label-caps px-2 pt-2 pb-1 text-fg-muted';
const INPUT =
  'mb-1 w-full rounded-control border border-border bg-surface px-2 py-1 text-fg placeholder:text-fg-muted';
const LIST = 'max-h-[calc(70vh-5rem)] overflow-auto';

const matchesQuery = (name: string, query: string): boolean =>
  name.toLocaleLowerCase().includes(query.toLocaleLowerCase());

// Only a link to another workspace opens it, so it loads then and stays out of the first paint
// (REQ-244).
const WorkspaceLinkDialog = lazy(async () => {
  const m = await import('./workspace-link-dialog.js');
  return { default: m.WorkspaceLinkDialog };
});

function focusPageHeading(): void {
  requestAnimationFrame(() => {
    document.querySelector<HTMLElement>('main h1')?.focus();
  });
}

/**
 * The header's org and workspace switcher (REQ-731, D-2295): a search box over every org the user
 * is in with its workspaces (archived ones greyed and not pickable), the current one checked,
 * and create entries where the user may create. Picking a
 * workspace makes this tab send it with every call and reloads what the pages show. Hidden
 * when the api has no `/me/orgs` (single mode before v3).
 */
export function OrgSwitcher(props: {
  /**
   * Where the trigger sits: the sidebar's workspace card (D-3312), its rail square, or the
   * header's button that came before it.
   */
  variant?: 'bar' | 'card' | 'rail';
}): JSX.Element | null {
  const variant = props.variant ?? 'bar';
  const switchTo = useEnterWorkspace();
  const router = useRouter();
  const cache = useQueryClient();
  const orgs = useMyOrgs();
  const active = useActiveWorkspace();
  const [creating, setCreating] = useState<'org' | 'workspace' | null>(null);
  const [openMenu, setOpenMenu] = useState(false);
  const [afterClose, setAfterClose] = useState<'org' | 'workspace' | null>(null);
  const [query, setQuery] = useState('');
  // The link address this tab last answered (Switch or Stay here), so one link asks once; a
  // link that arrives later starts over (D-2500).
  const [answered, setAnswered] = useState<string | null>(null);
  const [, setArrivals] = useState(0);
  const linkedAddress = workspaceSearchFromLocation();
  const linkedMatch = orgs.data ? findWorkspaceAddress(orgs.data, linkedAddress) : null;
  const linkedUsable = linkedMatch !== null && !linkedMatch.workspace.archived;
  const here = orgs.data ? currentSpace(orgs.data, active) : null;
  const createWorkspace = useCreateWorkspace(here?.org.slug ?? null);
  const createOrg = useCreateOrg();
  const toast = useToast();
  // Read in render (a pure read) and spent in an effect, so StrictMode's second render agrees.
  const [asking, setAsking] = useState(isFreshSignIn);
  // Two-step is account-wide, so its guide comes first and the org ask waits for it (REQ-799).
  const twoStep = useTwoStepPrompt();
  useEffect(() => {
    clearFreshSignIn();
  }, []);
  // The picker opens with no button behind it, so on close focus goes to the menu that does
  // the same job later. Moving to another workspace reloads the shell's reads, which can remount
  // this whole menu, so the hand-over is kept outside the component until a button takes it.
  const trigger = useRef<HTMLButtonElement | null>(null);
  // Bumped by each Create and each Cancel, so a create that answers after Cancel stays put.
  const createRun = useRef(0);
  useEffect(() => {
    if (!asking) payMenuFocus(cache, trigger.current);
  }, [asking, cache]);
  const closePicker = (): void => {
    oweMenuFocus(cache);
    setAsking(false);
  };
  const placeTrigger = useCallback(
    (element: HTMLButtonElement | null) => {
      trigger.current = element;
      payMenuFocus(cache, element);
    },
    [cache],
  );
  useSettleWorkspace(orgs.data, active === null && linkedUsable ? linkedMatch.workspace.id : null);
  // Derived, not stored: a link asks only while its `in` differs from this tab's workspace and
  // hasn't been answered here (D-2500).
  const current = here?.workspace ? workspaceAddress(here.org, here.workspace) : null;
  const adopting = active === null && linkedUsable;
  const sameSpace = linkedUsable && linkedMatch.workspace.id === here?.workspace?.id;
  const prompt =
    linkedAddress !== null &&
    current !== null &&
    linkedAddress !== current &&
    linkedAddress !== answered &&
    !adopting &&
    !sameSpace
      ? linkedAddress
      : null;
  useEffect(() => {
    if (current === null || prompt !== null || adopting) return;
    replaceWorkspaceSearch(current);
    // A navigation drops the search value, so put it back after each one; one that brings a
    // different workspace's address re-renders so the link is weighed like a fresh load.
    return router.subscribe('onResolved', () => {
      const linked = workspaceSearchFromLocation();
      if (linked === null || linked === current) replaceWorkspaceSearch(current);
      else {
        setAnswered(null);
        setArrivals((n) => n + 1);
      }
    });
  }, [router, current, prompt, adopting]);

  if (!orgs.data || here === null || switchTo === null) return null;
  const data = orgs.data;

  // `list` is the re-read one after a create: this render's list predates the new workspace.
  const enter = (workspaceId: string, list: MyOrgs = data): void => {
    if (workspaceId === here.workspace?.id && active !== null) return;
    // The overview is the one page sure to exist in the new workspace. Leave first: a page still
    // mounted when the cache moves would read its own ids in the new workspace, and 404.
    const move = (): void => {
      const nextAddress = workspaceAddressForId(list, workspaceId);
      if (nextAddress !== null) replaceWorkspaceSearch(nextAddress);
      markSwitching(cache, false);
      switchTo(workspaceId);
    };
    markSwitching(cache, true);
    // A navigation that fails still switches: the pick is what the person asked for.
    void router.navigate({ to: '/' }).then(move, move);
  };
  const canAddWorkspace = here.org.role === 'owner' || here.org.role === 'admin';
  const label = here.workspace ? `${here.org.name} / ${here.workspace.name}` : here.org.name;
  const normalizedQuery = query.trim();
  const shownOrgs = data.orgs
    .map((org) => {
      const orgMatches = matchesQuery(org.name, normalizedQuery);
      const workspaces = org.workspaces.filter(
        (workspace) => orgMatches || matchesQuery(workspace.name, normalizedQuery),
      );
      return { org, workspaces };
    })
    .filter((org) => org.workspaces.length > 0);
  const prompted = prompt === null ? null : findWorkspaceAddress(data, prompt);
  // Moves in only once the re-read list has what was made: a pick the list lacks would be
  // dropped as unusable. A list that lags gets a word instead of a silent close.
  const enterOnceListed = (
    run: number,
    name: string,
    pick: (fresh: MyOrgs) => string | null,
  ): void => {
    void orgs.refetch().then((fresh) => {
      if (run !== createRun.current) return;
      setCreating(null);
      const list = fresh.data;
      const id = list ? pick(list) : null;
      if (list && id !== null) {
        enter(id, list);
        return;
      }
      toast({
        title: `${name} was created`,
        description: 'It isn’t in the menu yet. Reload the page to open it.',
        tone: 'error',
      });
    });
  };
  // The dialog opens once the popup has finished closing, so the popup's focus return to the
  // trigger is done before the dialog takes focus, not racing it (D-2299).
  const open = (kind: 'org' | 'workspace'): void => {
    setAfterClose(kind);
    setOpenMenu(false);
  };

  return (
    <>
      <Combobox.Root
        modal={false}
        open={openMenu}
        value={here.workspace?.id ?? null}
        // The list is filtered here by workspace and org name; the built-in filter would match ids.
        filter={null}
        onOpenChange={(nextOpen) => {
          setOpenMenu(nextOpen);
          if (!nextOpen) setQuery('');
        }}
        onOpenChangeComplete={(isOpen) => {
          if (isOpen || afterClose === null) return;
          createWorkspace.reset();
          createOrg.reset();
          setCreating(afterClose);
          setAfterClose(null);
        }}
        inputValue={query}
        onInputValueChange={setQuery}
        onValueChange={(workspaceId) => {
          if (typeof workspaceId === 'string') enter(workspaceId);
        }}
      >
        <Combobox.Trigger
          ref={placeTrigger}
          // A combobox takes no name from its text, so the label is spelled out.
          aria-label={
            variant === 'card'
              ? // Starts with the card's own text, so speech input can say what it sees (WCAG 2.5.3).
                `${here.org.name}, ${here.workspace === null ? 'No workspace' : workspaceCaption(here.workspace.name)}, switch organization or workspace`
              : `Organization and workspace: ${label}`
          }
          title={variant === 'rail' ? label : undefined}
          data-workspace-card={variant === 'bar' ? undefined : ''}
          className={
            variant === 'bar'
              ? buttonClass('secondary', 'max-w-72 truncate text-left')
              : variant === 'rail'
                ? 'mx-auto mt-3 mb-1 hidden size-9 cursor-pointer place-items-center rounded-control border border-border bg-transparent p-0 hover:bg-hover md:grid'
                : 'mx-3 mt-3 mb-1 flex min-w-0 cursor-pointer items-center gap-2 rounded-control border border-border bg-transparent px-2 py-1.5 text-left text-fg hover:bg-hover max-md:order-2 max-md:mx-2 max-md:my-2'
          }
        >
          {variant === 'bar' ? (
            label
          ) : (
            <>
              <span
                data-workspace-mark=""
                aria-hidden="true"
                className="grid size-6 shrink-0 place-items-center rounded-control border border-border-strong bg-fg font-mono text-2xs font-semibold text-bg"
              >
                {initials(here.org.name)}
              </span>
              {variant === 'card' && (
                <>
                  <span aria-hidden="true" className="min-w-0 flex-1">
                    <span className="block truncate text-sm leading-4 font-semibold">
                      {here.org.name}
                    </span>
                    <span className="block truncate text-2xs leading-3.5 text-fg-subtle">
                      {here.workspace === null
                        ? 'No workspace'
                        : workspaceCaption(here.workspace.name)}
                    </span>
                  </span>
                  <ChevronDown {...ICON} size={14} aria-hidden="true" className="text-fg-subtle" />
                </>
              )}
            </>
          )}
        </Combobox.Trigger>
        <Combobox.Portal>
          <Combobox.Positioner align="start" sideOffset={4} className="z-20">
            <Combobox.Popup className="max-h-[70vh] max-w-[calc(100vw-2rem)] rounded-control border border-border-strong bg-surface p-1 text-sm shadow-popover">
              <Combobox.Input
                aria-label="Find a workspace"
                placeholder="Find a workspace or organization"
                className={INPUT}
              />
              <Combobox.List className={LIST}>
                {shownOrgs.map(({ org, workspaces }) => (
                  <Combobox.Group key={org.id}>
                    <Combobox.GroupLabel className={LABEL}>
                      {org.name}
                      {org.personal && ' (personal)'}
                    </Combobox.GroupLabel>
                    {workspaces.map((workspace) => (
                      <Combobox.Item
                        key={workspace.id}
                        value={workspace.id}
                        className={ITEM}
                        disabled={workspace.archived}
                      >
                        <span className="w-4" aria-hidden="true">
                          <Combobox.ItemIndicator>✓</Combobox.ItemIndicator>
                        </span>
                        <span>
                          {workspace.name}
                          {workspace.archived && ' (archived)'}
                        </span>
                      </Combobox.Item>
                    ))}
                  </Combobox.Group>
                ))}
                {shownOrgs.length === 0 && (
                  <Combobox.Empty className="px-2 py-3 text-fg-muted">
                    No workspace matches.
                  </Combobox.Empty>
                )}
              </Combobox.List>
              {(canAddWorkspace || data.can_create_org) && (
                <div className="my-1 border-t border-border" />
              )}
              {canAddWorkspace && (
                <button
                  type="button"
                  className={ITEM}
                  onClick={() => {
                    open('workspace');
                  }}
                >
                  New workspace in {here.org.name}
                </button>
              )}
              {data.can_create_org && (
                <button
                  type="button"
                  className={ITEM}
                  onClick={() => {
                    open('org');
                  }}
                >
                  New organization
                </button>
              )}
            </Combobox.Popup>
          </Combobox.Positioner>
        </Combobox.Portal>
      </Combobox.Root>
      {prompt !== null && here.workspace !== null && (
        <Suspense fallback={null}>
          <WorkspaceLinkDialog
            linked={prompted}
            current={{ org: here.org, workspace: here.workspace }}
            onSwitch={() => {
              // The dialog offers Switch only for a reachable workspace.
              if (prompted === null) return;
              replaceWorkspaceSearch(workspaceAddress(prompted.org, prompted.workspace));
              setAnswered(prompt);
              switchTo(prompted.workspace.id);
              focusPageHeading();
            }}
            onStay={() => {
              if (here.workspace !== null)
                replaceWorkspaceSearch(workspaceAddress(here.org, here.workspace));
              setAnswered(prompt);
              focusPageHeading();
            }}
          />
        </Suspense>
      )}
      {asking &&
        // Held while the two-step check is still deciding, not just while the guide shows.
        !twoStep.check &&
        !twoStep.showing &&
        data.orgs.length > 1 &&
        creating === null &&
        prompt === null && (
          <OrgPicker
            orgs={data}
            current={here.org.id}
            onCancel={closePicker}
            onPick={(orgId) => {
              closePicker();
              if (orgId === here.org.id) return;
              // The org's last used workspace isn't known here, so its first open one is taken.
              const workspace = data.orgs
                .find((o) => o.id === orgId)
                ?.workspaces.find((w) => !w.archived);
              if (workspace !== undefined) enter(workspace.id);
            }}
          />
        )}
      {creating !== null && (
        <CreateSpaceDialog
          kind={creating}
          open
          orgSlug={creating === 'workspace' ? here.org.slug : null}
          busy={createWorkspace.isPending || createOrg.isPending}
          error={creating === 'workspace' ? createWorkspace.error : createOrg.error}
          onCancel={() => {
            createRun.current += 1;
            setCreating(null);
          }}
          onCreate={(body) => {
            createRun.current += 1;
            const run = createRun.current;
            if (creating === 'workspace') {
              createWorkspace.mutate(body, {
                onSuccess: (made) => {
                  enterOnceListed(run, body.name, (fresh) =>
                    fresh.orgs.some((o) => o.workspaces.some((w) => w.id === made.id))
                      ? made.id
                      : null,
                  );
                },
              });
              return;
            }
            createOrg.mutate(body, {
              onSuccess: () => {
                enterOnceListed(
                  run,
                  body.name,
                  (fresh) =>
                    fresh.orgs
                      .find((o) => o.slug === body.slug)
                      ?.workspaces.find((w) => !w.archived)?.id ?? null,
                );
              },
            });
          }}
        />
      )}
    </>
  );
}

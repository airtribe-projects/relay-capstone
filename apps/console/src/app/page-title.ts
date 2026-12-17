import type { Route } from './router.js';
import { shortRunId } from '../components/short-id.js';
import { isOrgSettingsPage, SETTINGS_PAGES } from './settings.js';
import type { View } from './view.js';

const PRODUCT = 'Relay';

/** The browser tab title for a route (REQ-241, WCAG 2.4.2): the page first, then the product. */
export function titleFor(route: Route): string {
  switch (route.name) {
    case 'overview':
      return `Overview · ${PRODUCT}`;
    case 'sign_in':
    case 'workflows':
      return `Workflows · ${PRODUCT}`;
    case 'workflow':
      return `Workflow ${route.workflowId} · ${PRODUCT}`;
    case 'builder':
      return `Builder: ${route.workflowId} · ${PRODUCT}`;
    case 'workflow_tests':
      return `Tests: ${route.workflowId} · ${PRODUCT}`;
    case 'runs':
      return route.workflowId === null
        ? `Runs · ${PRODUCT}`
        : `Runs of ${route.workflowId} · ${PRODUCT}`;
    case 'run':
      return `Run ${route.runId} · ${PRODUCT}`;
    case 'sample_run':
      return `Sample run · ${PRODUCT}`;
    case 'approvals':
      return `Approvals · ${PRODUCT}`;
    case 'approval_card':
      return `Approval ${route.approvalId} · ${PRODUCT}`;
    case 'slack_link':
      return `Link Slack · ${PRODUCT}`;
    case 'teams_link':
      return `Link Teams · ${PRODUCT}`;
    case 'audit':
      return `Audit log · ${PRODUCT}`;
    case 'ai_requests':
      return `AI requests · ${PRODUCT}`;
    case 'ai_usage':
      return `AI usage · ${PRODUCT}`;
    case 'ai_evals':
      return `AI evals · ${PRODUCT}`;
    case 'ai_addons':
      return `AI add-ons · ${PRODUCT}`;
    case 'integrations':
      return `Integrations · ${PRODUCT}`;
    case 'integration_import':
      return `Import OpenAPI · ${PRODUCT}`;
    case 'integration_changes':
      return `${route.integration} changes · ${PRODUCT}`;
    case 'knowledge_base':
      return `${route.base} knowledge base · ${PRODUCT}`;
    case 'templates':
      return `Templates · ${PRODUCT}`;
    case 'help':
      return `Help · ${PRODUCT}`;
    case 'describe':
      return `Start from plain English · ${PRODUCT}`;
    case 'new_workflow':
      return `New workflow · ${PRODUCT}`;
    case 'template_use':
      return `Use template ${route.templateId} · ${PRODUCT}`;
    case 'support_desk':
      return `Support desk · ${PRODUCT}`;
    case 'operator_orgs':
      return `Organizations · Operator · ${PRODUCT}`;
    case 'operator_org':
      return `${route.orgId} · Operator · ${PRODUCT}`;
    case 'settings':
      return `${SETTINGS_PAGES[route.page]} · ${PRODUCT}`;
    case 'two_step':
      return `Set up two-step sign-in · ${PRODUCT}`;
    case 'not_found':
      return `Page not found · ${PRODUCT}`;
  }
}

/** Which main-nav section a route belongs to, so its link shows as current. */
export type NavSection =
  | 'overview'
  | 'workflows'
  | 'runs'
  | 'approvals'
  | 'audit'
  | 'ai'
  | 'integrations'
  | 'templates'
  | 'operator';

export function sectionOf(route: Route): NavSection | null {
  switch (route.name) {
    case 'overview':
    case 'sample_run':
      return 'overview';
    case 'sign_in':
    case 'workflows':
    case 'describe':
    case 'new_workflow':
    case 'workflow':
    case 'builder':
    case 'workflow_tests':
      return 'workflows';
    case 'runs':
    case 'run':
      return 'runs';
    case 'approvals':
    case 'approval_card':
      return 'approvals';
    case 'audit':
      return 'audit';
    case 'ai_requests':
    case 'ai_usage':
    case 'ai_evals':
    case 'ai_addons':
      return 'ai';
    case 'integrations':
    case 'integration_changes':
    case 'integration_import':
    case 'knowledge_base':
      return 'integrations';
    case 'templates':
    case 'template_use':
      return 'templates';
    case 'operator_orgs':
    case 'operator_org':
      return 'operator';
    case 'slack_link':
    case 'teams_link':
    case 'two_step':
    case 'support_desk':
    case 'help':
    case 'settings':
    case 'not_found':
      return null;
  }
}

/** Pages that sit under a section in the preview's crumbs (D-3323). */
const BAR_CRUMBS: Partial<Record<Route['name'], readonly string[]>> = {
  builder: ['Workflows', 'Builder'],
  approval_card: ['Approvals', 'Phone card'],
  ai_usage: ['AI', 'Usage and cost'],
  ai_requests: ['AI', 'Request log'],
  ai_evals: ['AI', 'Evals'],
  ai_addons: ['AI', 'AI add-ons'],
  template_use: ['Templates', 'Use a template'],
  integration_changes: ['Integrations', 'Changes'],
  integration_import: ['Integrations', 'Import OpenAPI'],
};

const BAR_SECTION: Partial<Record<Route['name'], string>> = {
  workflow: 'Workflows',
  workflow_tests: 'Workflows',
  builder: 'Builder',
  runs: 'Runs',
  run: 'Runs',
  approval_card: 'Approvals',
  template_use: 'Templates',
  integration_changes: 'Integrations',
  knowledge_base: 'Knowledge base',
  operator_org: 'Operator',
};

/**
 * The top bar's crumbs, as the preview's (D-3323): the section, then the page within it. A
 * workflow page names its workflow once the name is loaded; ids never show in the Simple view
 * (REQ-359), and the Developer view keeps the run's short id, "Runs / b73e0c21" (D-3203).
 */
export function barCrumbsFor(
  route: Route,
  view: View = 'simple',
  workflowName: string | null = null,
): readonly string[] {
  if (route.name === 'run')
    return view === 'developer' ? ['Runs', shortRunId(route.runId)] : ['Runs'];
  if (route.name === 'workflow')
    return workflowName === null ? ['Workflows'] : ['Workflows', workflowName];
  if (route.name === 'workflow_tests')
    return workflowName === null ? ['Workflows', 'Tests'] : ['Workflows', workflowName, 'Tests'];
  if (route.name === 'settings') {
    // The organization's pages have their own nav (D-3221), so they sit under it here too;
    // the account page is the user's own, outside settings.
    const page = SETTINGS_PAGES[route.page];
    if (route.page === 'account') return [page];
    return [isOrgSettingsPage(route.page) ? 'Organization' : 'Settings', page];
  }
  return (
    BAR_CRUMBS[route.name] ?? [BAR_SECTION[route.name] ?? titleFor(route).replace(/ · Relay$/, '')]
  );
}

/** The crumbs as one line, for anything that reads the bar as text. */
export function barTitleFor(route: Route, view: View = 'simple'): string {
  return barCrumbsFor(route, view).join(' / ');
}

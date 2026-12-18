// @vitest-environment jsdom
import '../support/dom.js';
import { render, screen } from '@testing-library/react';
import type { Workflow } from '@relay/contract';
import { describe, expect, it } from 'vitest';
import { WorkflowTrigger } from '../../src/routes/workflow-overview-panels.js';
import { workflowFor } from '../support/fixtures.js';

const ORIGIN = 'https://relay.example.test';

function withTrigger(trigger: Workflow['definition']['trigger']): Workflow {
  const wf = workflowFor('wf_expense_approval');
  return { ...wf, definition: { ...wf.definition, trigger } };
}

describe('the overview Trigger panel (REQ-250)', () => {
  it('REQ-250: an on_failure workflow says failure routing starts it and offers no manual request', () => {
    render(<WorkflowTrigger workflow={withTrigger({ type: 'on_failure' })} origin={ORIGIN} />);
    expect(screen.getByText(/Starts when a workflow that names it in/)).toBeInTheDocument();
    expect(screen.queryByText(/Run now or the API/)).toBeNull();
    expect(screen.queryByText('Example request')).toBeNull();
  });

  it('REQ-250: a signed webhook names its signature and offers no secret-only request', () => {
    const { unmount } = render(
      <WorkflowTrigger
        workflow={withTrigger({ type: 'webhook', secret: '[Redacted]', signing_secret: 'hooks' })}
        origin={ORIGIN}
      />,
    );
    expect(screen.getByText(/sign each request with Standard Webhooks headers/)).toHaveTextContent(
      'using the secret named “hooks”',
    );
    expect(screen.queryByText('Example request')).toBeNull();
    unmount();
    render(
      <WorkflowTrigger
        workflow={withTrigger({
          type: 'webhook',
          secret: '[Redacted]',
          signing_secret: 'gh',
          signature_scheme: 'github',
        })}
        origin={ORIGIN}
      />,
    );
    expect(screen.getByText(/^Signed by github/)).toHaveTextContent(
      'callers send no X-Relay-Secret',
    );
    expect(screen.queryByText('Example request')).toBeNull();
  });

  it('REQ-250: a secret-only webhook keeps its example request', () => {
    render(
      <WorkflowTrigger
        workflow={withTrigger({ type: 'webhook', secret: '[Redacted]' })}
        origin={ORIGIN}
      />,
    );
    expect(screen.getByText('Example request')).toBeInTheDocument();
  });
});

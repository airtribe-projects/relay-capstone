// @vitest-environment jsdom
import '../support/dom.js';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState, type JSX } from 'react';
import { describe, expect, it } from 'vitest';
import { ConditionForm, type ConditionData } from '../../src/builder/condition-form.js';

const DATA: ConditionData = {
  choices: ['', 'paid'],
  numeric: null,
  names: {},
  onNames: () => {},
  group: { join: null, ids: ['route'] },
  maxSteps: 50,
  onAddToGroup: () => {},
  onSwitchJoin: () => {},
  onRemoveFromGroup: () => {},
};

function Form(props: { start: string }): JSX.Element {
  const [right, setRight] = useState(props.start);
  return (
    <ConditionForm
      data={DATA}
      right={right}
      leftField={null}
      opField={null}
      rightField={null}
      onRight={setRight}
      onLeave={() => {}}
    />
  );
}

describe('condition form choices (REQ-320)', () => {
  it('REQ-320: an empty choice stays selected under a visible label', async () => {
    const user = userEvent.setup();
    render(<Form start="paid" />);
    const choice = screen.getByRole('combobox', { name: 'Compare with' });
    expect(screen.getAllByRole('option').map((o) => o.textContent)).toEqual([
      'Empty value',
      'paid',
      'Other value…',
    ]);
    await user.selectOptions(choice, 'Empty value');
    expect(choice).toHaveDisplayValue('Empty value');
  });
});

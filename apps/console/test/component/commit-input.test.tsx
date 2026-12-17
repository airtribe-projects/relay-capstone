// @vitest-environment jsdom
import '../support/dom.js';
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { Commit } from '../../src/builder/commit-input.js';

describe('commit-on-leave text box (REQ-321)', () => {
  it('REQ-321: Enter that confirms an IME composition does not commit; a plain Enter does', () => {
    const onCommit = vi.fn();
    render(
      <Commit label="Choice" value="a" check={() => null} onCommit={onCommit} onLeave={() => {}} />,
    );
    const box = screen.getByRole('textbox', { name: 'Choice' });
    fireEvent.change(box, { target: { value: 'あ' } });
    fireEvent.keyDown(box, { key: 'Enter', isComposing: true });
    expect(onCommit).not.toHaveBeenCalled();
    fireEvent.keyDown(box, { key: 'Enter' });
    expect(onCommit).toHaveBeenCalledWith('あ');
  });

  it("REQ-321: Safari's composition-ending Enter, flagged only by keyCode 229, does not commit", () => {
    const onCommit = vi.fn();
    render(
      <Commit label="Choice" value="a" check={() => null} onCommit={onCommit} onLeave={() => {}} />,
    );
    const box = screen.getByRole('textbox', { name: 'Choice' });
    fireEvent.change(box, { target: { value: 'あ' } });
    fireEvent.keyDown(box, { key: 'Enter', keyCode: 229 });
    expect(onCommit).not.toHaveBeenCalled();
  });
});

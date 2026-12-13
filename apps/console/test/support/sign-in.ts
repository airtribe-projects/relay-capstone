import { screen } from '@testing-library/react';
import type { UserEvent } from '@testing-library/user-event';

/** Types the code into the six boxes, starting at the first, as a person or an autofill would. */
export async function enterCode(user: UserEvent, code: string): Promise<void> {
  await user.click(screen.getByLabelText('Digit 1 of 6'));
  await user.keyboard(code);
}

/** Sign-in's two steps: email and password, Continue, then the code and Verify and sign in. */
export async function signInWithCode(
  user: UserEvent,
  creds: { email: string; password: string; code: string },
): Promise<void> {
  await user.type(await screen.findByLabelText('Work email'), creds.email);
  await user.type(screen.getByLabelText('Password'), creds.password);
  await user.click(screen.getByRole('button', { name: 'Continue' }));
  await enterCode(user, creds.code);
  await user.click(screen.getByRole('button', { name: 'Verify and sign in' }));
}

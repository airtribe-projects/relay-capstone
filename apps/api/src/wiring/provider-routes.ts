import type { RouteRegistrar } from '../app.js';
import type { LoginService } from '../services/login-service.js';
import type { ProviderSignInService } from '../services/provider-sign-in-service.js';
import { createProviderController } from '../controllers/provider-controller.js';
import { providerRoutes } from '../routes/provider-routes.js';

/**
 * Google and GitHub sign-in's routes (REQ-722): production only, answering 404 there when no
 * provider is set up, so the production document always lists them.
 */
export function providerRoutesFor(
  production: boolean,
  service: ProviderSignInService | undefined,
  sessions: Pick<LoginService, 'current' | 'logout'>,
): RouteRegistrar[] {
  if (!production) return [];
  return [
    service === undefined
      ? providerRoutes(null, [])
      : providerRoutes(createProviderController({ service, sessions }), service.providers),
  ];
}

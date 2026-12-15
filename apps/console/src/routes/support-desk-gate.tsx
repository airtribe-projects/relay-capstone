import type { FlagName } from '@relay/contract';
import { lazy, Suspense, type JSX } from 'react';
import { Loading } from '../components/loading.js';
import { ErrorBanner } from '../components/error-banner.js';
import { FeatureOff } from '../components/feature-off.js';
import { PageHeader } from '../components/page-header.js';
import { useBootFlagsQuery } from '../hooks/use-profile.js';

const flag: FlagName = 'RELAY_SUPPORT_DESK';
const Page = lazy(async () => {
  const module = await import('./support-desk/page.js');
  return { default: module.SupportDeskPage };
});

export function SupportDeskGate(): JSX.Element {
  // The shell reads the same flags; one parsed cache entry serves both.
  const settings = useBootFlagsQuery();
  if (settings.isPending) return <Loading />;
  if (settings.isError)
    return <ErrorBanner error={settings.error} onRetry={() => void settings.refetch()} />;
  if (
    settings.data.profile !== 'production' ||
    !settings.data.flags.some((entry) => entry.name === flag && entry.value)
  ) {
    return (
      <section aria-labelledby="support-desk-title">
        <PageHeader
          titleId="support-desk-title"
          eyebrow="TrustDesk · AI triage"
          title="Support desk"
        />
        <FeatureOff
          name="Support desk"
          what="AI triage of support tickets, with a person deciding every reply and refund."
        >
          It needs the production profile with RELAY_SUPPORT_DESK on.
        </FeatureOff>
      </section>
    );
  }
  return (
    <Suspense fallback={<Loading />}>
      <Page />
    </Suspense>
  );
}

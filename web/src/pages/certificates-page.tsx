import { useCallback, useState } from 'react';
import { useSearchParams } from 'react-router';

import { CaTab } from '@/components/certificates/ca-tab';
import { AccountsTab } from '@/components/certificates/accounts-tab';
import type { AcmeAccount, AcmeDns } from '@/components/certificates/acme';
import { useCertificateElapsed } from '@/components/certificates/certificate';
import { CertificatesTab } from '@/components/certificates/certificates-tab';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Card, CardHeader } from '@/components/ui/card';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import type { CertItem, Website } from '@/components/websites/types';
import { useAuth } from '@/hooks/use-auth';
import { useI18n } from '@/hooks/use-i18n';
import { usePanelTab } from '@/hooks/use-panel-cache-state';
import { usePolling, type PollFetcher } from '@/hooks/use-polling';

const labels = {
  certs: 'cert.ssl',
  acme: 'acme.accounts',
  dns: 'acme.dnsProviders',
  ca: 'cert.authorities',
} as const;

export function CertificatesPage() {
  const { t } = useI18n();
  const { isAdmin } = useAuth();
  const [params, setParams] = useSearchParams();
  const tabs = isAdmin ? (['certs', 'acme', 'dns', 'ca'] as const) : (['certs'] as const);
  const tab = usePanelTab('certificates', params.get('tab'), tabs, 'certs');
  const select = (value: string) => setParams({ tab: value }, { replace: true });

  return (
    <Card>
      <CardHeader>
        <Tabs className="min-w-0" value={tab} onValueChange={select}>
          <TabsList>
            {tabs.map((value) => (
              <TabsTrigger key={value} value={value}>
                {t(labels[value])}
              </TabsTrigger>
            ))}
          </TabsList>
        </Tabs>
      </CardHeader>
      {tab === 'certs' || !isAdmin ? (
        <SslCertificates isAdmin={isAdmin} onAccounts={() => select('acme')} />
      ) : tab === 'ca' ? (
        <CaTab />
      ) : (
        <AccountsTab key={tab} tab={tab} />
      )}
    </Card>
  );
}

function SslCertificates({ isAdmin, onAccounts }: { isAdmin: boolean; onAccounts: () => void }) {
  const { t } = useI18n();
  const [certs, setCerts] = useState<CertItem[]>([]);
  const [sites, setSites] = useState<Website[]>([]);
  const [accounts, setAccounts] = useState<AcmeAccount[]>([]);
  const [dnsList, setDnsList] = useState<AcmeDns[]>([]);
  const [loadedAt, setLoadedAt] = useState(0);
  const elapsed = useCertificateElapsed(loadedAt);
  const load = useCallback(
    async (read: PollFetcher) => {
      const [certs, sites, accounts, providers] = await Promise.all([
        read<CertItem[]>('/certificates'),
        isAdmin ? read<Website[]>('/websites') : [],
        isAdmin ? read<AcmeAccount[]>('/acme/accounts') : [],
        isAdmin ? read<AcmeDns[]>('/acme/dns-providers') : [],
      ]);
      setCerts(certs);
      setLoadedAt(Date.now());
      setSites(sites);
      setAccounts(accounts);
      setDnsList(providers);
    },
    [isAdmin],
  );
  const { loadError, refreshSilent } = usePolling(load, { pollMs: 0, trackProgress: true });

  return (
    <>
      {loadError && (
        <Alert variant="destructive">
          <AlertDescription className="flex flex-wrap items-center gap-2">
            <span className="min-w-0 flex-1 break-words">{loadError}</span>
            <Button size="sm" variant="outline" onClick={() => void refreshSilent()}>
              {t('common.refresh')}
            </Button>
          </AlertDescription>
        </Alert>
      )}
      <CertificatesTab
        sites={sites}
        certs={certs}
        elapsed={elapsed}
        isAdmin={isAdmin}
        onReload={refreshSilent}
        accounts={accounts}
        dnsList={dnsList}
        onAccounts={onAccounts}
      />
    </>
  );
}

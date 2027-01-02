import { CardContent } from '@/components/ui/card';
import type { CertItem, Website } from '@/components/websites/types';
import type { AcmeAccount, AcmeDns } from './acme';
import { AcmeOrders } from './acme-orders';
import { CertificateList } from './certificate-list';

interface CertificatesTabProps {
  accounts: AcmeAccount[];
  dnsList: AcmeDns[];
  onAccounts: () => void;
  certs: CertItem[];
  elapsed: number | null;
  isAdmin: boolean;
  sites: Website[];
  onReload: () => Promise<void>;
}

export function CertificatesTab({
  certs,
  accounts,
  dnsList,
  onAccounts,
  elapsed,
  isAdmin,
  sites,
  onReload,
}: CertificatesTabProps) {
  const list = { certs, elapsed, reload: onReload };
  return (
    <CardContent className="space-y-4">
      {isAdmin ? (
        <AcmeOrders
          sites={sites}
          accounts={accounts}
          dnsList={dnsList}
          list={list}
          onApplyWithoutAccount={onAccounts}
        />
      ) : (
        <CertificateList {...list} />
      )}
    </CardContent>
  );
}

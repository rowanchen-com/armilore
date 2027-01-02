import { usePanelTab } from '@/hooks/use-panel-cache-state';
import { useSearchParams } from 'react-router';

import { AccessSettingsTab } from '@/components/settings/access-tab';
import { GeneralSettingsTab } from '@/components/settings/general-tab';
import { MembersSettingsTab } from '@/components/settings/members-tab';
import { SessionsCard } from '@/components/settings/sessions-card';
import { PasswordMfaCard } from '@/components/settings/password-mfa-card';
import { TokensSettingsTab } from '@/components/settings/tokens-tab';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useAuth } from '@/hooks/use-auth';
import { useI18n } from '@/hooks/use-i18n';

type SettingsTab = 'general' | 'account' | 'access' | 'members' | 'tokens';

export function SettingsPage() {
  const { t } = useI18n();
  const { isAdmin } = useAuth();
  const [params, setParams] = useSearchParams();

  const tabs = isAdmin
    ? ([
        ['general', t('set.general')],
        ['access', t('set.access')],
        ['members', t('set.members')],
        ['tokens', t('set.tokens')],
      ] as const)
    : ([
        ['general', t('set.general')],
        ['account', t('set.account')],
      ] as const);

  const tab = usePanelTab<SettingsTab>(
    'settings',
    params.get('tab'),
    tabs.map(([key]) => key),
    'general',
  );

  function changeTab(nextTab: string) {
    const next = new URLSearchParams(params);
    next.set('tab', nextTab);
    setParams(next, { replace: true });
  }

  return (
    <div className="space-y-grid">
      <Tabs value={tab} onValueChange={changeTab}>
        <TabsList>
          {tabs.map(([key, label]) => (
            <TabsTrigger key={key} value={key}>
              {label}
            </TabsTrigger>
          ))}
        </TabsList>
      </Tabs>

      {!isAdmin && (
        <Alert variant="warning" className="text-xs">
          <AlertDescription>{t('set.readOnly')}</AlertDescription>
        </Alert>
      )}

      {tab === 'general' && <GeneralSettingsTab />}

      {!isAdmin && tab === 'account' && (
        <div className="space-y-grid">
          <div className="rounded-md border bg-muted px-3.5 py-2.5 text-xs text-subtle-foreground">
            {t('set.accountHint')}
          </div>
          <div className="grid grid-cols-1 gap-grid xl:grid-cols-2">
            <PasswordMfaCard isAdmin={false} />
            <SessionsCard />
          </div>
        </div>
      )}

      {isAdmin && tab === 'access' && <AccessSettingsTab />}
      {isAdmin && tab === 'members' && <MembersSettingsTab />}
      {isAdmin && tab === 'tokens' && <TokensSettingsTab />}
    </div>
  );
}

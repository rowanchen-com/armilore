import { useRef, useState } from 'react';
import { toast } from 'sonner';
import { AsyncButton } from '@/components/common/async-button';
import { FormSection } from '@/components/common/form-section';
import { Button } from '@/components/ui/button';
import { DialogFooter } from '@/components/ui/dialog';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { useI18n } from '@/hooks/use-i18n';
import { api } from '@/lib/api';
import { AccountFields } from './account-fields';
import { emptyAccount, accountValues } from '@/lib/databases/sql-account';
import { profileTarget, type DbProfile } from '@/lib/databases/profiles';

interface Props {
  profile: DbProfile;
  choices: string[];
  initialDatabase: string;
  busy: boolean;
  setBusy: (value: boolean) => void;
  onCancel: () => void;
  onCreated: () => void;
}

export function RemoteAccountForm({
  profile,
  choices,
  initialDatabase,
  busy,
  setBusy,
  onCancel,
  onCreated,
}: Props) {
  const { t } = useI18n();
  const submitButton = useRef<HTMLButtonElement>(null);
  const [account, setAccount] = useState(emptyAccount);
  const [database, setDatabase] = useState(initialDatabase);
  const { valid, body } = accountValues(profile, account);
  async function save() {
    setBusy(true);
    try {
      await api.post('/databases/ops/create-user', {
        ...profileTarget(profile),
        expected_created_at: profile.created_at,
        ...body,
        database,
        privilege: database ? body.privilege : undefined,
      });
      toast.success(t('dbops.created', { name: body.username }));
      onCreated();
    } finally {
      setBusy(false);
    }
  }

  return (
    <form
      className="space-y-4"
      onSubmit={(e) => {
        e.preventDefault();
        submitButton.current?.click();
      }}
    >
      <FormSection>
        <fieldset disabled={busy} className="grid min-w-0 gap-4 text-sm sm:grid-cols-2">
          <AccountFields profile={profile} draft={account} onChange={setAccount} database={database}>
            <label className="grid min-w-0 gap-1.5 font-medium">
              {t('dbops.grantDb')}
              <NativeSelect
                value={database}
                onChange={(e) => {
                  setDatabase(e.target.value);
                  setAccount({ ...account, privilege: 'readonly' });
                }}
              >
                <NativeSelectOption value="">{t('dbops.noGrant')}</NativeSelectOption>
                {choices.map((db) => (
                  <NativeSelectOption key={db} value={db}>
                    {db}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
            </label>
          </AccountFields>
        </fieldset>
      </FormSection>
      <DialogFooter>
        <Button type="button" variant="outline" disabled={busy} onClick={onCancel}>
          {t('common.cancel')}
        </Button>
        <AsyncButton ref={submitButton} disabled={busy || !valid} onClick={save}>
          {t('sql.user')}
        </AsyncButton>
      </DialogFooter>
    </form>
  );
}

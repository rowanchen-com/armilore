import { Link } from 'react-router';
import { toast } from 'sonner';
import { CurrentDirectorySize } from '@/components/files/directory-size';
import { AsyncButton } from '@/components/common/async-button';
import { FormSection } from '@/components/common/form-section';
import { runtimeLink } from '@/lib/apps/fastcgi';
import { profileDatabaseLink } from '@/lib/databases/profiles';
import { api } from '@/lib/api';
import { useI18n } from '@/hooks/use-i18n';
import { useSiteResources } from './use-site-resources';
import type { Website } from './types';

export function SiteResources({ site, revision }: { site: Website; revision: number }) {
  const { t } = useI18n();
  const { value, loadError, refresh } = useSiteResources(site);
  const db = site.spec?.database;
  const cert = site.spec?.certificate_id;
  const local = ['static', 'php'].includes(site.site_type);
  const link = 'text-(--link) hover:underline wrap-anywhere';
  return (
    <FormSection title={t('wb.resources')}>
      <div className="grid gap-3 text-sm sm:grid-cols-2">
        {local && (
          <>
            <Link className={link} to={'/files?path=' + encodeURIComponent(site.document_root)}>
              {site.document_root}
            </Link>
            <CurrentDirectorySize path={site.document_root} />
          </>
        )}
        {db && (
          <Link className={link} to={profileDatabaseLink(db.profile, db.name)}>
            {t('nav.databases')} · {db.profile} / {db.name}
          </Link>
        )}
        {cert && (
          <Link className={link} to={'/certificates?tab=certs&detail=' + cert}>
            {t('web.cert')} #{cert}
          </Link>
        )}
        {site.php_install_id && (
          <Link className={link} to={runtimeLink(site.php_install_id)}>
            {t('nav.runtimes')} · {site.php_label}
          </Link>
        )}
        {value?.plans.map((p) => (
          <Link className={link} key={p.id} to={'/schedules?job=' + p.id}>
            {t('nav.schedules')} · {p.name}
          </Link>
        ))}
        {loadError && (
          <button className="text-destructive" onClick={refresh}>
            {loadError} · {t('common.refresh')}
          </button>
        )}
      </div>
      {local && (
        <AsyncButton
          type="button"
          size="sm"
          variant="outline"
          confirm={{
            title: t('wb.permissions'),
            description: t('wb.permissionsHint') + ' ' + site.document_root,
          }}
          onClick={async () => {
            await api.post('/websites/' + site.id + '/permissions', { revision });
            toast.success(t('common.success'));
          }}
        >
          {t('wb.permissions')}
        </AsyncButton>
      )}
    </FormSection>
  );
}

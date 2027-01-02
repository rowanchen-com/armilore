import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Switch } from '@/components/ui/switch';
import {
  Table,
  TableHeader,
  TableHead,
  TableBody,
  TableCell,
  TableRow,
} from '@/components/ui/table';
import { useI18n } from '@/hooks/use-i18n';
import { pickLocalized } from '@/lib/apps/fields';
import { PresetPicker } from '../extension-selector';
import type { WebModule } from '@/lib/apps/types';
import { CapabilityPanel } from './capability-panel';

const buildStates = {
  ready: { label: 'apps.modules.ready', variant: 'success' },
  pending: { label: 'status.pending', variant: 'warning' },
  failed: { label: 'common.failed', variant: 'destructive' },
} as const;

export function ModulesTab({
  installId,
  defaults,
  busy,
  draft,
  onChange,
  onApply,
}: {
  installId: number;
  defaults: string[];
  busy: boolean;
  draft?: string[];
  onChange: (modules?: string[]) => void;
  onApply: (modules: string[]) => void;
}) {
  const { t, locale } = useI18n();
  return (
    <CapabilityPanel<WebModule[]>
      title={t('apps.tab.modules')}
      path={`/apps/installed/${installId}/modules`}
      busy={busy}
      dirty={!!draft}
    >
      {(modules) => {
        if (!modules.length) return <p className="text-muted-foreground">{t('common.empty')}</p>;
        const selected = draft ?? modules.filter((m) => m.enabled).map((m) => m.name);
        const selectable = (m: WebModule) =>
          m.build_mode === 'dynamic' && (m.status === 'ready' || m.enabled);
        const normalize = (names: string[]) =>
          modules
            .filter((m) => (selectable(m) ? names.includes(m.name) : m.enabled))
            .map((m) => m.name);
        function change(next: string[]) {
          onChange(modules.some((m) => next.includes(m.name) !== m.enabled) ? next : undefined);
        }
        function toggle(name: string, checked: boolean) {
          const next = modules
            .filter((m) => (m.name === name ? checked : selected.includes(m.name)))
            .map((m) => m.name);
          change(next);
        }
        return (
          <>
            <PresetPicker
              value={selected}
              onChange={change}
              disabled={busy}
              presets={[
                { id: 'default', label: t('apps.selection.defaults'), values: normalize(defaults) },
                {
                  id: 'all',
                  label: t('common.all'),
                  values: normalize(modules.map((m) => m.name)),
                },
              ]}
            />
            <div className="overflow-hidden rounded-lg border">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>{t('common.name')}</TableHead>
                    <TableHead>{t('apps.modules.mode')}</TableHead>
                    <TableHead>{t('apps.modules.build')}</TableHead>
                    <TableHead>{t('common.enabled')}</TableHead>
                    <TableHead>{t('apps.modules.description')}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {modules.map((item) => {
                    const state = buildStates[item.status];
                    const enabled = selected.includes(item.name);
                    return (
                      <TableRow key={item.name}>
                        <TableCell className="font-mono" title={item.files.join('\n')}>
                          {item.name}
                        </TableCell>
                        <TableCell>
                          <Badge variant="info">
                            {item.build_mode === 'dynamic'
                              ? t('apps.modules.dynamic')
                              : item.build_mode}
                          </Badge>
                        </TableCell>
                        <TableCell>
                          <Badge variant={state.variant}>{t(state.label)}</Badge>
                        </TableCell>
                        <TableCell>
                          <Switch
                            aria-label={item.name}
                            checked={enabled}
                            disabled={busy || !selectable(item)}
                            onCheckedChange={(checked) => toggle(item.name, checked)}
                          />
                        </TableCell>
                        <TableCell className="min-w-52 text-muted-foreground wrap-anywhere">
                          {pickLocalized(item.description, locale, item.files.join(', '))}
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            </div>
            <div className="flex flex-wrap items-center justify-end gap-2">
              <Button
                variant="ghost"
                disabled={busy || !selected.length}
                onClick={() => change(normalize([]))}
              >
                {t('apps.clearSelection')}
              </Button>
              <Button variant="outline" disabled={!draft} onClick={() => onChange(undefined)}>
                {t('common.cancel')}
              </Button>
              <Button disabled={!draft} onClick={() => onApply(selected)}>
                {t('apps.modules.apply')}
              </Button>
            </div>
          </>
        );
      }}
    </CapabilityPanel>
  );
}

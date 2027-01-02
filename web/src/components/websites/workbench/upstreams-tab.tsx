import { Plus, Trash } from '@phosphor-icons/react';
import { FormField, FormSection } from '@/components/common/form-section';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { useI18n } from '@/hooks/use-i18n';
import { newStreamUpstream } from '../site-stream';
import { UpstreamNodes } from '../site-stream-field';
import type { HttpUpstream } from '../types';
import type { WorkbenchForm } from './use-workbench-form';

export function UpstreamsTab({
  groups,
  setGroups,
  proxyRules,
  setProxyRules,
}: WorkbenchForm['proxy']) {
  const { t } = useI18n();
  function update(index: number, patch: Partial<HttpUpstream>) {
    const old = groups[index].name;
    if (old && patch.name !== undefined) {
      const name = patch.name;
      setProxyRules((rules) =>
        rules.map((rule) =>
          rule.group === old
            ? { ...rule, group: name, upstream: rule.upstream.split('://')[0] + '://' + name }
            : rule,
        ),
      );
    }
    setGroups((prev) => prev.map((group, i) => (index === i ? { ...group, ...patch } : group)));
  }
  return (
    <div className="space-y-4">
      <Button
        size="sm"
        disabled={groups.length >= 16}
        onClick={() =>
          setGroups((groups) => [
            ...groups,
            { name: '', algorithm: 'round_robin', nodes: [newStreamUpstream()] },
          ])
        }
      >
        <Plus />
        {t('common.create')}
      </Button>
      {groups.map((group, index) => {
        const bound = proxyRules.filter((rule) => rule.group && rule.group === group.name);
        return (
          <FormSection key={index}>
            <div className="flex flex-wrap gap-3 items-end">
              <FormField className="min-w-36 flex-1" label={t('common.name')}>
                <Input
                  value={group.name}
                  maxLength={48}
                  aria-invalid={
                    !/^[a-z0-9_-]+$/.test(group.name) ||
                    groups.some((g, i) => i !== index && g.name === group.name)
                  }
                  onChange={(e) => update(index, { name: e.target.value })}
                />
              </FormField>
              <FormField className="min-w-36 flex-1" label={t('web.streamAlgorithm')}>
                <NativeSelect
                  value={group.algorithm}
                  onChange={(e) =>
                    update(index, { algorithm: e.target.value as HttpUpstream['algorithm'] })
                  }
                >
                  <NativeSelectOption value="round_robin">
                    {t('web.streamAlgorithmRoundRobin')}
                  </NativeSelectOption>
                  <NativeSelectOption value="weighted">{t('wb.weighted')}</NativeSelectOption>
                  <NativeSelectOption value="least_conn">
                    {t('web.streamAlgorithmLeastConn')}
                  </NativeSelectOption>
                  <NativeSelectOption value="ip_hash">
                    {t('web.streamAlgorithmIpHash')}
                  </NativeSelectOption>
                </NativeSelect>
              </FormField>
              <Button
                variant="outline"
                type="button"
                disabled={!!bound.length}
                onClick={() => setGroups(groups.filter((_, i) => index !== i))}
              >
                <Trash />
                {t('common.delete')}
              </Button>
            </div>
            {bound.length > 0 && (
              <p className="text-xs text-muted-foreground">
                {t('wb.proxyRules')} · {bound.map((r) => r.path).join(', ')}
              </p>
            )}
            <UpstreamNodes
              algorithm={group.algorithm}
              upstreams={group.nodes}
              onUpstreamsChange={(nodes) => update(index, { nodes })}
              invalidUpstreams={
                !group.nodes.some((n) => n.strategy === 'primary') ||
                group.nodes.some(
                  (n) =>
                    !n.server.trim() || (n.strategy === 'backup' && group.algorithm === 'ip_hash'),
                )
              }
            />
          </FormSection>
        );
      })}
    </div>
  );
}

import { useState } from 'react';
import { toast } from 'sonner';
import { AsyncButton } from '@/components/common/async-button';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { useI18n } from '@/hooks/use-i18n';
import { api } from '@/lib/api';
import type { InstalledAppInstance } from '@/lib/apps/types';

const statuses = {
  current: 'apps.recipeCurrent',
  original: 'apps.recipeStoreOriginal',
  available: 'apps.recipeAvailable',
  missing: 'apps.recipeMissing',
  unreadable: 'apps.recipeUnreadable',
  incompatible: 'apps.recipeUnavailable',
  damaged: 'apps.recipeDamaged',
  original_unavailable: 'apps.recipeLost',
  repairable: 'apps.recipeRepairable',
} as const;

const kinds = {
  added: ['apps.recipeAdded', 'success'],
  modified: ['apps.recipeModified', 'default'],
  removed: ['apps.recipeRemoved', 'destructive'],
} as const;

interface FileChange {
  path: string;
  kind: keyof typeof kinds;
}

type RecipePlan = {
  package: string;
  name: string;
  version: string;
  current: string;
  original: string;
  rollback: FileChange[] | null;
} & (
  | { status: 'available'; candidate: string; changes: FileChange[] }
  | { status: 'repairable'; changes: FileChange[] }
  | { status: Exclude<keyof typeof statuses, 'available' | 'repairable'> }
);

interface Props {
  instance: InstalledAppInstance;
  busy: boolean;
  onUpdated: () => Promise<void>;
}

export function RecipeControl(props: Props) {
  const { install_id, version, installed_at } = props.instance;
  return <InstanceRecipe key={[install_id, version, installed_at].join('/')} {...props} />;
}

function InstanceRecipe({ instance, busy, onUpdated }: Props) {
  const { t } = useI18n();
  const [plan, setPlan] = useState<RecipePlan>();
  const [selection, setSelection] = useState<'update' | 'restore' | 'repair'>();
  const [saving, setSaving] = useState(false);
  const path = '/apps/installed/' + instance.install_id + '/recipe';

  async function check() {
    setPlan(undefined);
    const result = await api.get<RecipePlan>(path, true);
    if (
      result.package !== instance.package ||
      result.name !== instance.name ||
      result.version !== instance.version
    ) {
      throw new Error(t('bk.planChanged'));
    }
    setPlan(result);
  }

  const restore = selection === 'restore';
  const repair = selection === 'repair';
  const target =
    selection === 'update' && plan?.status === 'available' ? plan.candidate : plan?.original;
  const changes = restore ? plan?.rollback : plan && 'changes' in plan ? plan.changes : undefined;
  const action = t(
    repair ? 'apps.recipeRepair' : restore ? 'apps.recipeOriginal' : 'apps.recipeUpdate',
  );

  async function apply() {
    if (!plan || !selection || !target || (!repair && target === plan.current) || busy) return;
    setSaving(true);
    try {
      await api.put(
        path,
        { target, repair, current: plan.current, original: plan.original, version: plan.version },
        true,
      );
      toast.success(t(repair ? 'apps.recipeRepaired' : 'apps.recipeSaved'));
      setSelection(undefined);
      await Promise.all([onUpdated(), check()]);
    } catch (err) {
      setSelection(undefined);
      setPlan(undefined);
      throw err;
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="mt-4 flex flex-wrap items-center gap-2 border-t pt-3 text-sm">
      <div className="min-w-0 flex-1 basis-44">
        <span className="font-medium">{t('apps.recipe')}</span>
        {plan && (
          <div className="mt-1 text-xs text-subtle-foreground" role="status">
            <code title={plan.current}>{plan.current.slice(0, 12)}</code>
            {' · '}
            {t(statuses[plan.status])}
          </div>
        )}
      </div>
      <AsyncButton size="sm" variant="ghost" disabled={busy || saving} onClick={check}>
        {t('apps.recipeCheck')}
      </AsyncButton>
      {plan?.status === 'repairable' && (
        <Button
          type="button"
          size="sm"
          disabled={busy || saving}
          onClick={() => setSelection('repair')}
        >
          {t('apps.recipeRepair')}
        </Button>
      )}
      {plan && (plan.rollback || plan.status === 'damaged') && (
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={busy || saving}
          onClick={() => setSelection('restore')}
        >
          {t('apps.recipeOriginal')}
        </Button>
      )}
      {plan?.status === 'available' && (
        <Button
          type="button"
          size="sm"
          disabled={busy || saving}
          onClick={() => setSelection('update')}
        >
          {t('apps.recipeUpdate')}
        </Button>
      )}
      <Dialog
        open={!!selection}
        onOpenChange={(open) => {
          if (!open && !saving) setSelection(undefined);
        }}
      >
        {plan && target && (
          <DialogContent className="max-w-[620px]" showCloseButton={!saving}>
            <DialogHeader>
              <DialogTitle className="break-words">
                {action} · {plan.name}
              </DialogTitle>
              <DialogDescription>
                {t(
                  repair
                    ? 'apps.recipeRepairHint'
                    : restore
                      ? 'apps.recipeRevertHint'
                      : 'apps.recipeHint',
                )}
              </DialogDescription>
            </DialogHeader>
            <div className="mb-3 flex flex-wrap items-center gap-2 text-sm">
              <Badge variant="secondary">{plan.version}</Badge>
              {repair ? (
                <code className="break-all text-xs">SHA-256 · {target}</code>
              ) : (
                <>
                  <code title={plan.current}>{plan.current.slice(0, 12)}</code>
                  <span>→</span>
                  <code title={target}>{target.slice(0, 12)}</code>
                </>
              )}
            </div>
            {changes ? (
              <RecipeFiles changes={changes} />
            ) : (
              <p
                role="alert"
                className="rounded-md border border-amber-500/40 bg-amber-500/5 p-3 text-sm"
              >
                {t('apps.recipeDamaged')}
              </p>
            )}
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                disabled={saving}
                onClick={() => setSelection(undefined)}
              >
                {t('common.cancel')}
              </Button>
              <AsyncButton disabled={busy || saving} onClick={apply}>
                {action}
              </AsyncButton>
            </DialogFooter>
          </DialogContent>
        )}
      </Dialog>
    </div>
  );
}

function RecipeFiles({ changes }: { changes: FileChange[] }) {
  const { t } = useI18n();
  const [filter, setFilter] = useState<FileChange['kind']>();
  const counts = { added: 0, modified: 0, removed: 0 };
  for (const { kind } of changes) counts[kind]++;
  const visible = filter ? changes.filter((c) => c.kind === filter) : changes;
  return (
    <section className="overflow-hidden rounded-md border">
      <div className="flex flex-wrap items-center gap-1 border-b bg-muted/40 p-2">
        <span className="mr-auto px-1 text-sm font-medium">
          {t('apps.recipeFiles')} · {changes.length}
        </span>
        {(Object.keys(kinds) as FileChange['kind'][]).map(
          (kind) =>
            counts[kind] > 0 && (
              <Button
                type="button"
                key={kind}
                size="xs"
                variant={filter === kind ? 'secondary' : 'ghost'}
                aria-pressed={filter === kind}
                onClick={() => setFilter(filter === kind ? undefined : kind)}
              >
                {t(kinds[kind][0])} {counts[kind]}
              </Button>
            ),
        )}
      </div>
      <ul
        className="max-h-[min(38vh,340px)] divide-y overflow-y-auto"
        tabIndex={0}
        aria-label={t('apps.recipeFiles')}
      >
        {visible.map(({ kind, path }) => (
          <li className="flex items-start gap-3 px-3 py-2" key={path}>
            <Badge variant={kinds[kind][1]}>{t(kinds[kind][0])}</Badge>
            <bdi
              dir="ltr"
              className="min-w-0 pt-0.5 font-mono text-xs break-all whitespace-pre-wrap"
            >
              {path}
            </bdi>
          </li>
        ))}
      </ul>
    </section>
  );
}

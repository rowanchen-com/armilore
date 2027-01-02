import { useState } from 'react';
import { toast } from 'sonner';
import { AsyncButton } from '@/components/common/async-button';
import { Input } from '@/components/ui/input';
import { TaskLogView } from '@/components/tasks/task-log-dialog';
import { useConfirm } from '@/hooks/use-confirm';
import { useI18n } from '@/hooks/use-i18n';
import { api } from '@/lib/api';

interface Props {
  data: { id: number; fingerprint: string; push_dir: string; post_hook: string };
  busy: boolean;
  setBusy: (flag: boolean) => void;
}

export function PublishFields({ data, busy, setBusy }: Props) {
  const { t } = useI18n();
  const confirm = useConfirm();
  const [dir, setDir] = useState(data.push_dir);
  const [hook, setHook] = useState(data.post_hook);
  const [task, setTask] = useState<number | null>(null);
  async function submit() {
    if (
      !(await confirm({
        title: t('cert.publish'),
        description: t('cert.pushWarn') + '\n' + [dir, hook].filter(Boolean).join('\n'),
        destructive: true,
      }))
    )
      return;
    setBusy(true);
    try {
      const result = await api.put<{ task_id: number | null }>(
        '/certificates/' + data.id + '/publish',
        { push_dir: dir, post_hook: hook, fingerprint: data.fingerprint, confirmed: true },
      );
      setTask(result.task_id);
      toast.success(t('common.success'));
    } finally {
      setBusy(false);
    }
  }
  return (
    <fieldset disabled={busy} className="mt-4 grid min-w-0 gap-3 rounded-xl border p-4 text-sm">
      <legend className="px-1 font-medium">{t('cert.publish')}</legend>
      <label className="grid gap-1">
        {t('cert.pushDir')}
        <Input
          value={dir}
          placeholder="/srv/tls/example.org"
          onChange={(e) => setDir(e.target.value)}
        />
      </label>
      <label className="grid gap-1">
        {t('cert.hook')}
        <Input
          value={hook}
          placeholder="systemctl reload example.service"
          onChange={(e) => setHook(e.target.value)}
        />
      </label>
      <code className="text-xs wrap-anywhere">
        docker kill --signal=HUP &lt;container&gt; · docker restart &lt;container&gt; · systemctl
        reload &lt;unit.service&gt; · systemctl try-reload-or-restart &lt;unit.service&gt;
      </code>
      <p className="text-muted-foreground">{t('cert.pushWarn')}</p>
      <AsyncButton className="justify-self-end" variant="outline" onClick={submit}>
        {t('common.save')}
      </AsyncButton>
      {task && <TaskLogView embedded taskId={task} onClose={() => setTask(null)} />}
    </fieldset>
  );
}

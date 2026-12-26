import { useEffect, useState } from 'react';
import { Broom } from '@phosphor-icons/react';
import { toast } from 'sonner';

import { AsyncButton } from '@/components/async-button';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import { useI18n } from '@/hooks/use-i18n';
import { api, errorMessage } from '@/lib/api';
import type { Operation } from '@/lib/docker';

interface DaemonCfg {
  registry_mirrors: string[];
  insecure_registries: string[];
  log_driver: string;
  log_max_size: string;
  log_max_file: string;
  data_root: string;
  live_restore: boolean;
  ipv6: boolean;
}

interface DaemonResp {
  editable: boolean;
  config: DaemonCfg;
}

interface Props {
  open: boolean;
  onClose: () => void;
  submitDockerOp: (op: Operation) => Promise<boolean>;
}

export function DaemonConfigDialog({ open, onClose, submitDockerOp }: Props) {
  const { t } = useI18n();
  const [editable, setEditable] = useState(false);
  const [mirrors, setMirrors] = useState('');
  const [insecure, setInsecure] = useState('');
  const [logDriver, setLogDriver] = useState('json-file');
  const [logMaxSize, setLogMaxSize] = useState('50m');
  const [logMaxFile, setLogMaxFile] = useState('3');
  const [dataRoot, setDataRoot] = useState('');
  const [liveRestore, setLiveRestore] = useState(true);
  const [ipv6, setIpv6] = useState(false);
  const [restart, setRestart] = useState(false);

  useEffect(() => {
    if (!open) return;
    void api
      .get<DaemonResp>('/containers/daemon')
      .then((res) => {
        setEditable(Boolean(res.editable));
        const c = res.config;
        setMirrors((c.registry_mirrors || []).join('\n'));
        setInsecure((c.insecure_registries || []).join('\n'));
        setLogDriver(c.log_driver || 'json-file');
        setLogMaxSize(c.log_max_size || '50m');
        setLogMaxFile(c.log_max_file || '3');
        setDataRoot(c.data_root || '');
        setLiveRestore(Boolean(c.live_restore));
        setIpv6(Boolean(c.ipv6));
      })
      .catch((e: unknown) => toast.error(errorMessage(e)));
  }, [open]);

  async function save() {
    try {
      await api.put('/containers/daemon', {
        config: {
          registry_mirrors: mirrors
            .split(/\r?\n/)
            .map((s) => s.trim())
            .filter(Boolean),
          insecure_registries: insecure
            .split(/\r?\n/)
            .map((s) => s.trim())
            .filter(Boolean),
          log_driver: logDriver.trim(),
          log_max_size: logMaxSize.trim(),
          log_max_file: logMaxFile.trim(),
          data_root: dataRoot.trim(),
          live_restore: liveRestore,
          ipv6,
        },
        restart,
      });
      toast.success(t('dk.daemonSaved'));
      onClose();
    } catch (e) {
      toast.error(errorMessage(e));
    }
  }

  async function runPrune(action: string) {
    const ok = await submitDockerOp({ action, target: 'system' });
    if (ok) toast.success(t('dk.pruneDone'));
  }

  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[86vh] max-w-2xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{t('dk.daemonConfig')}</DialogTitle>
        </DialogHeader>
        <div className="space-y-4">
          <div className="space-y-1.5">
            <Label className="text-xs font-medium">{t('dk.mirrors')}</Label>
            <Textarea
              rows={3}
              className="font-mono text-xs"
              value={mirrors}
              onChange={(e) => setMirrors(e.target.value)}
              placeholder="https://mirror.example.com"
            />
          </div>
          <div className="space-y-1.5">
            <Label className="text-xs font-medium">{t('dk.insecureRegistries')}</Label>
            <Textarea
              rows={2}
              className="font-mono text-xs"
              value={insecure}
              onChange={(e) => setInsecure(e.target.value)}
              placeholder="10.0.0.5:5000"
            />
          </div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div className="space-y-1">
              <Label className="text-xs">{t('dk.logDriver')}</Label>
              <Input
                className="font-mono"
                value={logDriver}
                onChange={(e) => setLogDriver(e.target.value)}
              />
            </div>
            <div className="space-y-1">
              <Label className="text-xs">{t('dk.logMaxSize')}</Label>
              <Input
                className="font-mono"
                value={logMaxSize}
                onChange={(e) => setLogMaxSize(e.target.value)}
              />
            </div>
            <div className="space-y-1">
              <Label className="text-xs">{t('dk.logMaxFile')}</Label>
              <Input
                className="font-mono"
                value={logMaxFile}
                onChange={(e) => setLogMaxFile(e.target.value)}
              />
            </div>
          </div>
          <div className="space-y-1">
            <Label className="text-xs">{t('dk.dataRoot')}</Label>
            <Input
              className="font-mono"
              value={dataRoot}
              onChange={(e) => setDataRoot(e.target.value)}
              placeholder="/var/lib/docker"
            />
          </div>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <label className="flex items-center justify-between rounded-md border px-3 py-2 text-xs">
              {t('dk.liveRestore')}
              <Switch checked={liveRestore} onCheckedChange={setLiveRestore} />
            </label>
            <label className="flex items-center justify-between rounded-md border px-3 py-2 text-xs">
              {t('dk.ipv6')}
              <Switch checked={ipv6} onCheckedChange={setIpv6} />
            </label>
          </div>
          <label className="flex items-center justify-between rounded-md border px-3 py-2 text-xs">
            {t('dk.restartDocker')}
            <Switch checked={restart} onCheckedChange={setRestart} />
          </label>

          <div className="space-y-2 rounded-md border bg-muted/20 p-3">
            <div className="flex items-center gap-1.5 text-xs font-semibold">
              <Broom className="size-3.5 text-primary" />
              {t('dk.prune')}
            </div>
            <div className="flex flex-wrap gap-2">
              <AsyncButton size="sm" variant="outline" onClick={() => runPrune('image.prune')}>
                {t('dk.pruneImages')}
              </AsyncButton>
              <AsyncButton size="sm" variant="outline" onClick={() => runPrune('container.prune')}>
                {t('dk.pruneContainers')}
              </AsyncButton>
              <AsyncButton size="sm" variant="outline" onClick={() => runPrune('volume.prune')}>
                {t('dk.pruneVolumes')}
              </AsyncButton>
              <AsyncButton size="sm" variant="outline" onClick={() => runPrune('network.prune')}>
                {t('dk.pruneNetworks')}
              </AsyncButton>
            </div>
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            {t('common.close')}
          </Button>
          <AsyncButton disabled={!editable} onClick={save}>
            {t('common.save')}
          </AsyncButton>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

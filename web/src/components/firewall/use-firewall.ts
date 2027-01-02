import { getCachedResponse } from '@/lib/query-cache';
import { useCallback, useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { useConfirm } from '@/hooks/use-confirm';
import { useI18n } from '@/hooks/use-i18n';
import { usePolling, type PollFetcher } from '@/hooks/use-polling';
import { api, apiRequest, errorMessage } from '@/lib/api';

interface ManagedFirewallRule {
  backend: string;
  verified: boolean;
  restorable: boolean;
  forgettable: boolean;
  id: number;
  port: string;
  protocol: 'tcp' | 'udp' | 'any';
  action: 'allow' | 'deny';
  source: string;
  comment: string;
  created_at: number;
}

interface HostRule {
  port: string;
  action: string;
  source: string;
  comment: string;
}

interface PendingSwitch {
  id: string;
  backend: string;
  enabled: boolean;
  remaining: number;
  retrying: boolean;
}

export interface FirewallData {
  input_policy?: string;
  reports: { tool: string; error: boolean; text: string; truncated?: boolean }[];
  backend: string;
  enabled: boolean;
  editable: boolean;
  forwardable: boolean;
  toggleable: boolean;
  can_forget: boolean;
  ping_enabled: boolean | null;
  ssh_ports: number[];
  panel_ports: number[];
  managed_rules: ManagedFirewallRule[];
  rules: HostRule[];
}

export function useFirewall() {
  const { t } = useI18n();
  const confirm = useConfirm();
  const [revision, setRevision] = useState(0);
  const [writes, setWrites] = useState(0);
  const writing = writes > 0;
  const [switchError, setSwitchError] = useState('');
  const [checking, setChecking] = useState(true);
  const [pingBusy, setPingBusy] = useState(false);
  const [data, setData] = useState<FirewallData | null>(
    () => getCachedResponse<FirewallData>('/firewall') ?? null,
  );
  const [toggling, setToggling] = useState(false);
  const [pending, setPending] = useState<PendingSwitch | null>(null);
  const [seconds, setSeconds] = useState(0);
  const switchRequest = useRef<AbortController | null>(null);
  const cancelSwitchRead = useCallback(() => {
    switchRequest.current?.abort();
  }, []);
  const load = useCallback(async (read: PollFetcher) => {
    setData(await read<FirewallData>('/firewall'));
  }, []);
  const { loading, loadError } = usePolling(load, {
    trackProgress: true,
    delayMs: 0,
    pollMs: 0,
    timeoutMs: 30000,
    refreshKey: revision,
  });

  const updateSwitch = useCallback((next: PendingSwitch | null) => {
    setChecking(false);
    setSwitchError('');
    setPending(next);
    setSeconds(next?.remaining ?? 0);
  }, []);

  const readSwitch = useCallback(
    async (poll = false) => {
      if (poll && switchRequest.current) return;
      cancelSwitchRead();
      const controller = new AbortController();
      switchRequest.current = controller;
      if (!poll) setChecking(true);
      try {
        const res = await apiRequest<{ pending: PendingSwitch | null }>('/firewall/pending', {
          silent: poll,
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(8000)]),
        });
        if (controller.signal.aborted) return;
        updateSwitch(res.pending);
        if (poll && !res.pending) {
          setRevision((n) => n + 1);
        }
      } catch (e) {
        if (controller.signal.aborted) return;
        setChecking(false);
        setSwitchError(errorMessage(e));
      } finally {
        if (switchRequest.current === controller) switchRequest.current = null;
      }
    },
    [cancelSwitchRead, updateSwitch],
  );

  useEffect(() => {
    let mounted = true;
    queueMicrotask(() => {
      if (mounted) {
        void readSwitch();
      }
    });
    return () => {
      mounted = false;
      cancelSwitchRead();
    };
  }, [cancelSwitchRead, readSwitch]);

  function refresh() {
    setRevision((n) => n + 1);
    void readSwitch();
  }

  const refreshing = checking || loading;
  const blocked =
    checking || !data || pingBusy || toggling || !!pending || !!switchError || !!loadError;

  async function change(work: () => Promise<void>) {
    if (blocked) return;
    setWrites((n) => n + 1);
    try {
      await work();
    } finally {
      setWrites((n) => n - 1);
      setRevision((n) => n + 1);
    }
  }

  useEffect(() => {
    if (!pending || toggling) return;
    const until = Date.now() + pending.remaining * 1000;
    const countdown = window.setInterval(() => {
      setSeconds(Math.max(0, Math.ceil((until - Date.now()) / 1000)));
    }, 1000);
    const poll = window.setInterval(
      () => {
        void readSwitch(true);
      },
      pending.remaining > 0 ? 5000 : 3000,
    );
    return () => {
      window.clearInterval(countdown);
      window.clearInterval(poll);
    };
  }, [pending, readSwitch, toggling]);

  async function handleToggle(enabled: boolean) {
    if (blocked || writing || !data?.toggleable) return;
    if (
      !(await confirm({
        title: t('fw.toggleTitle', { backend: data.backend }),
        description:
          data.backend === 'iptables'
            ? t(enabled ? 'fw.policyEnable' : 'fw.policyDisable')
            : t('fw.toggleWarning'),
        destructive: true,
      }))
    )
      return;
    setToggling(true);
    try {
      cancelSwitchRead();
      const res = await api.post<{ pending: PendingSwitch }>('/firewall/toggle', {
        enabled,
        backend: data.backend,
      });
      updateSwitch(res.pending);
    } catch (e) {
      toast.error(errorMessage(e));
      refresh();
    } finally {
      setToggling(false);
    }
  }

  async function decideSwitch(keep: boolean) {
    if (!pending || toggling) return;
    setToggling(true);
    cancelSwitchRead();
    try {
      await api.post('/firewall/pending', { id: pending.id, keep });
      updateSwitch(null);
      toast.success(
        keep ? t(pending.enabled ? 'fw.enabledToast' : 'fw.disabledToast') : t('fw.reverted'),
      );
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      refresh();
      setToggling(false);
    }
  }

  async function handlePing(v: boolean) {
    if (blocked || writing || data?.ping_enabled == null) return;
    setPingBusy(true);
    try {
      const saved = await api.post<{ ping_enabled: boolean }>('/firewall/ping', {
        enabled: v,
      });
      setData((current) => current && { ...current, ping_enabled: saved.ping_enabled });
      toast.success(t(saved.ping_enabled ? 'fwx.pingAllowed' : 'fwx.pingBlocked'));
    } catch (e) {
      toast.error(errorMessage(e));
      refresh();
    } finally {
      setPingBusy(false);
    }
  }
  return {
    data,
    loadError: loadError || switchError,
    loading: refreshing,
    writing,
    revision,
    blocked,
    change,
    toggling,
    pending,
    seconds,
    pingEnabled: data?.ping_enabled ?? null,
    pingBusy,
    refresh,
    handleToggle,
    decideSwitch,
    handlePing,
  };
}

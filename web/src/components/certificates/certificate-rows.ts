import type { CertItem } from '@/components/websites/types';
import type { AcmeOrder } from './acme';
import { certificateLabels, describeCertificate, primaryDomain } from './certificate';

export const orderLabels = {
  pending: 'acme.unissued',
  issuing: 'acme.issuing',
  deploying: 'acme.deploying',
  error: 'acme.issueError',
  deploy_error: 'acme.deployError',
} as const;
export const statuses = { ...certificateLabels, ...orderLabels };
export const usageLabels = {
  website: 'cert.sites',
  panel: 'cert.panel',
  acme: 'cert.order',
  unused: 'cert.unused',
} as const;

export interface Management {
  orders: AcmeOrder[];
  create: (domains?: string[]) => void;
  manage: (order?: AcmeOrder) => void;
  bind: (target: AcmeOrder | CertItem) => void;
  policy: (order: AcmeOrder) => void;
  start: (order: AcmeOrder, action: 'renew' | 'deploy') => Promise<void>;
  showTask: (id: number, title: string) => void;
}

export type Editor = { mode: 'upload' | 'self_signed' | 'note'; cert?: CertItem };
export type CertificateRow = ReturnType<typeof row>;

function row(cert: CertItem | undefined, order: AcmeOrder | undefined, elapsed: number) {
  const summary = cert && describeCertificate(cert, elapsed);
  const state = order?.status || cert?.order_status;
  const status =
    state && Object.hasOwn(orderLabels, state)
      ? (state as keyof typeof orderLabels)
      : (summary?.status ?? 'pending');
  const busy = status === 'issuing' || status === 'deploying';
  const inUse =
    !cert ||
    cert.bound_panel ||
    !!cert.bound_sites.length ||
    (cert.bound_acme && (!order || busy || !!order.pending_sites.length));
  return {
    key: cert ? 'cert-' + cert.id : 'order-' + order?.id,
    cert,
    order,
    primary: cert ? primaryDomain(cert) : (order?.domains[0] ?? '—'),
    others: cert?.other_domains ?? order?.domains.slice(1) ?? [],
    source: cert?.source ?? 'acme',
    staging: cert?.staging ?? order?.staging,
    account: order?.account_name ?? cert?.account_name,
    dns: order?.dns_provider_name ?? cert?.dns_provider_name,
    task: order ? order.task_id : cert?.last_task_id,
    status,
    busy,
    inUse,
    error: order?.last_error ?? cert?.last_error,
    remaining: summary?.remaining ?? 0,
    valid: summary?.status === 'valid' || summary?.status === 'expiring',
    uses: summary?.uses ?? { website: false, panel: false, acme: true, unused: false },
  };
}

export function certificateRows(certs: CertItem[], orders: AcmeOrder[], elapsed: number) {
  const byId = new Map(orders.map((order) => [order.id, order]));
  // Include orders that have never issued a certificate. Only certificate rows
  // can be exported or selected for deletion.
  return [
    ...orders
      .filter((order) => !order.certificate_id)
      .map((order) => row(undefined, order, elapsed)),
    ...certs.map((cert) => row(cert, byId.get(cert.acme_order_id ?? 0), elapsed)),
  ];
}

export function matches(row: CertificateRow, term: string) {
  const { cert, order } = row;
  return (
    !term ||
    [
      row.primary,
      ...row.others,
      row.account,
      row.dns,
      row.source,
      cert?.name,
      cert?.issuer_org,
      cert?.issuer_dn,
      cert?.description,
      cert?.fingerprint,
      ...(cert?.bound_sites.flatMap((site) => [site.name, site.domain]) ?? []),
      ...(order?.pending_sites ?? []),
    ].some((value) => value?.toLowerCase().includes(term))
  );
}

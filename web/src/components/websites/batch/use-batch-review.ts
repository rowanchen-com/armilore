import { useEffect, useMemo, useState } from 'react';
import { apiRequest, errorMessage } from '@/lib/api';
import type { MessageKey } from '@/lib/i18n';
import type { CertItem } from '../types';
import { parseEntries, type Kind } from './operations';

function useReview<T>(path: string, body: string, delay = 0) {
  const [version, setVersion] = useState(0);
  const [result, setResult] = useState<{
    path: string;
    body: string;
    version: number;
    data?: T;
    error?: string;
  }>();

  useEffect(() => {
    if (!body) return;
    const controller = new AbortController();
    const { signal } = controller;
    const timer = window.setTimeout(() => {
      apiRequest<T>(path, { method: 'POST', body, signal })
        .then((data) => {
          if (!signal.aborted) setResult({ path, body, version, data });
        })
        .catch((err: unknown) => {
          if (!signal.aborted) setResult({ path, body, version, error: errorMessage(err) });
        });
    }, delay);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [path, body, version, delay]);

  // A response for a previous selection must never unlock submission.
  const current =
    result && result.path === path && result.body === body && result.version === version
      ? result
      : undefined;
  return {
    data: current?.data,
    loading: !!body && !current,
    error: current?.error,
    refresh: () => setVersion((value) => value + 1),
  };
}

interface Coverage {
  fingerprint: string;
  missing: string[];
}

export function useCertificateCoverage(cert: CertItem | undefined, names: string[]) {
  const review = useReview<Coverage>(
    '/certificates/' + cert?.id + '/coverage',
    cert ? JSON.stringify(names) : '',
  );
  const { data } = review;
  const changed = !!data && data.fingerprint !== cert?.fingerprint;
  return {
    ...review,
    changed,
    missing: new Set(data?.missing),
    valid: !!data && !changed && data.missing.length === 0,
  };
}

const reasons = {
  columns: 'siteBatch.columns',
  domain: 'siteBatch.domain',
  duplicate: 'siteBatch.duplicate',
  in_use: 'siteBatch.inUse',
  folder: 'siteBatch.folder',
  directory: 'siteBatch.directory',
  proxy: 'web.invalidUpstream',
} as const satisfies Record<string, MessageKey>;

interface Issue {
  line: number;
  reason: keyof typeof reasons;
  detail: string;
}

export function useImportReview(
  content: string,
  kind: Kind,
  drafts: ReadonlyMap<string, string[]>,
) {
  const parsed = useMemo(() => parseEntries(content, kind, drafts), [content, kind, drafts]);
  const body = useMemo(() => {
    if (!parsed.length || parsed.length > 100) return '';
    const entries = parsed.filter((row) => !row.error).map((row) => row.entry);
    return entries.length ? JSON.stringify({ kind, entries }) : '';
  }, [kind, parsed]);
  const review = useReview<Issue[]>('/websites/batches/review', body, 280);
  const issues = new Map(review.data?.map((issue) => [issue.line, issue]));
  const entries = parsed.map(({ entry, error, ...row }) => {
    const issue = issues.get(entry.line);
    return { entry, ...row, error: issue ? reasons[issue.reason] : error, detail: issue?.detail };
  });
  return { ...review, entries };
}

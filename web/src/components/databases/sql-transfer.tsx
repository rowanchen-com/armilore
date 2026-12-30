import type { SubmittedTask } from '@/lib/tasks/status';
import type { SqlConnection } from '@/lib/databases/sql-diagnostics';
import { SqlCopy } from './sql-copy';
import { SqlImport } from './sql-import';

export type TransferProps = SqlConnection & {
  database: string;
  busy: boolean;
  setBusy: (busy: boolean) => void;
  onSubmitted: (job: SubmittedTask) => void;
};

export function SqlTransfer(props: TransferProps & { kind: 'import' | 'copy' }) {
  const key = JSON.stringify(['profile' in props ? props.profile : props.instance, props.database]);
  return props.kind === 'copy' ? (
    <SqlCopy key={key} {...props} />
  ) : (
    <SqlImport key={key} {...props} />
  );
}

import { BackupWorkspace } from '@/components/backups/backup-workspace';
import {
  DialogPresence,
  Dialog,
  DialogHeader,
  DialogTitle,
  DialogContent,
  DialogDescription,
} from '@/components/ui/dialog';
import { useI18n } from '@/hooks/use-i18n';
import { instanceSource } from '@/lib/databases/instance';
import { LocalActionDialog } from './local-action-dialog';
import { SqlDiagnostics } from './sql-diagnostics';
import { SqlTransfer } from './sql-transfer';
import type { LocalInventory } from './use-local-inventory';

export function LocalInventoryDialogs({
  inventory,
  onUpdated,
}: {
  inventory: LocalInventory;
  onUpdated: () => void;
}) {
  const { t } = useI18n();
  const { instance, snapshot, failure, transfers, setLastBackup, setQuery, setTab } = inventory;
  const {
    actionLabel,
    operation,
    setOperation,
    transfer,
    setTransfer,
    transferring,
    setTransferring,
  } = inventory.actions;

  return (
    <>
      <DialogPresence>
        {transfer && (
          <Dialog
            open
            onOpenChange={(open) => {
              if (!open && !transferring) setTransfer(undefined);
            }}
          >
            <DialogContent className="max-w-3xl" showCloseButton={!transferring}>
              <DialogHeader>
                <DialogTitle className="break-all">
                  {t(transfer.kind === 'copy' ? 'dbCopy.title' : 'sqlImport.title')} ·{' '}
                  {transfer.database}
                </DialogTitle>
                <DialogDescription>{instance.name}</DialogDescription>
              </DialogHeader>
              <SqlTransfer
                instance={instance.install_id}
                {...transfer}
                busy={transferring}
                setBusy={setTransferring}
                onSubmitted={(job) => {
                  setTransfer(undefined);
                  transfers.submitted(job);
                }}
              />
            </DialogContent>
          </Dialog>
        )}
      </DialogPresence>
      {transfers.dialog}
      <DialogPresence>
        {operation?.action === 'dump' && snapshot?.sql_import ? (
          <Dialog
            open
            onOpenChange={(open) => {
              if (!open) setOperation(undefined);
            }}
          >
            <DialogContent className="max-w-5xl">
              <DialogHeader>
                <DialogTitle className="break-all">
                  {actionLabel('dump')} · {operation.name}
                </DialogTitle>
                <DialogDescription>{instance.name}</DialogDescription>
              </DialogHeader>
              <div className="min-w-0 space-y-4">
                <BackupWorkspace
                  onLeave={() => {
                    setOperation(undefined);
                    onUpdated();
                  }}
                  fixedInstance={{
                    source: instanceSource(instance, snapshot.diagnostics),
                    all: false,
                    names: [operation.name],
                  }}
                />
              </div>
            </DialogContent>
          </Dialog>
        ) : operation?.action === 'tables' && snapshot?.diagnostics ? (
          <Dialog
            open
            onOpenChange={(open) => {
              if (!open) setOperation(undefined);
            }}
          >
            <DialogContent className="max-w-5xl">
              <DialogHeader>
                <DialogTitle className="break-all">
                  {t('sql.tables')} · {operation.name}
                </DialogTitle>
                <DialogDescription>{instance.name}</DialogDescription>
              </DialogHeader>
              <SqlDiagnostics
                instance={instance.install_id}
                engine={snapshot.diagnostics}
                database={operation.name}
              />
            </DialogContent>
          </Dialog>
        ) : (
          snapshot &&
          operation &&
          !failure && (
            <LocalActionDialog
              instance={instance}
              snapshot={snapshot}
              operation={operation}
              title={actionLabel(operation.action)}
              onChanged={(account, backupId) => {
                if (backupId) setLastBackup(backupId);
                setOperation(undefined);
                setQuery('');
                setTab(account ? 'accounts' : 'objects');
                onUpdated();
              }}
              onClose={() => setOperation(undefined)}
            />
          )
        )}
      </DialogPresence>
    </>
  );
}

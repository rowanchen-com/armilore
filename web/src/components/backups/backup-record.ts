import type { InstanceSource } from '@/lib/databases/instance';
import type { RestoreRecord } from './restore';
import type { scopeLabels } from './backup-sources';

export interface BackupRecord extends RestoreRecord {
  scope: keyof typeof scopeLabels;
  instance_install_id: number | null;
  instance_source: InstanceSource | null;
  instance_restore_instance: InstanceSource | null;
  instance_restore_target: string | null;
  directory_excludes?: string;
  directory_identity?: string;
  restored_directory?: string;
  site_unavailable: boolean;
  binding_changed: boolean;
  needs_maintenance: boolean;
  app_unavailable: boolean;
  rollback_install_id: number | null;
  app_install_id: number | null;
  app_package: string | null;
  upgrade_tag: string | null;
  upgrade_image: string | null;
  external_sources: number;
  project_backup: boolean;
  resume_failed: boolean;
  resume_task_id: number | null;
  storage_name: string;
  storage_id: number;
  has_storage: boolean;
  filename: string;
  remote_path: string;
  remote_checked_at: number;
  remote_check_ok: boolean;
  remote_check_task: number | null;
  local_released_at: number;
  size: number;
  status: string;
  error: string;
  created_at: number;
  local: boolean;
  revision: string | null;
  active_task: number | null;
  import_task_id: number | null;
  restore_state: keyof typeof restoreStates | '';
  restore_time: number;
  restore_error: string;
  restore_task_id: number | null;
  restore_task_status: string | null;
  protected: boolean;
}

export function recordLabel(r: BackupRecord) {
  return r.database_name
    ? r.target_name + ' / ' + r.database_name
    : r.current_domain || r.target_name;
}

export const restoreStates = {
  applying: 'bk.applying',
  interrupted: 'bk.interrupted',
  failed: 'bk.restoreFailed',
  recovered: 'bk.recovered',
  files_recovered: 'bk.filesRecovered',
  restored: 'bk.restored',
} as const;

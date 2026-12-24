/**
 * App Store catalog types and task helpers shared by the Apps, Runtimes and Databases pages.
 * The shapes mirror `src/catalog` and `src/handlers/apps.rs` on the backend.
 */
import { api } from '@/lib/api';

export type LocalizedText = Record<string, string>;

export type AppActionFieldType = 'text' | 'password' | 'select' | 'multiple' | 'directory';

export interface AppActionField {
  key: string;
  label?: LocalizedText;
  hint?: LocalizedText;
  type: AppActionFieldType;
  required: boolean;
  default?: string;
  options?: string[];
  /** Optional regex enforced by the backend; declared here for completeness. */
  pattern?: string;
  /** Optional manifest-defined dynamic choices; only `catalog/versions` is resolved locally. */
  choices?: string;
  /** Ask for the package's current version when no explicit default exists. */
  version_default?: boolean;
}

export interface AppAction {
  id: string;
  destructive: boolean;
  label: LocalizedText;
  /** Parameter form definition. Older backends may omit it entirely. */
  fields?: AppActionField[];
}

export interface AppPreference {
  package: string;
  home: boolean;
  position: number;
  ignored_update?: string;
}

export interface AppPackage {
  id: string;
  name: string;
  version: string;
  versions: string[];
  group: string;
  kind: string;
  deployment: string;
  homepage: string;
  description: LocalizedText;
  capabilities: string[];
  actions: AppAction[];
  installed: boolean;
  state: string;
  has_logo: boolean;
  preference: AppPreference;
}

/** Picks `locale` from a manifest label map, falling back to zh-CN, then en, then `fallback`. */
export function pickLocalized(
  value: LocalizedText | undefined | null,
  locale: string,
  fallback: string,
): string {
  if (!value) return fallback;
  return value[locale] || value['zh-CN'] || value.en || fallback;
}

/** Static `options` win; the one dynamic catalog source resolved locally is the app's own versions. */
export function actionFieldOptions(app: AppPackage, field: AppActionField): string[] {
  if (field.options && field.options.length > 0) return field.options;
  if (field.choices === 'catalog/versions') {
    return app.versions?.length ? app.versions : [app.version];
  }
  return [];
}

const TASK_POLL_INTERVAL_MS = 1000;
// Backend actions may run for up to 30 minutes (TASK_TIMEOUT in src/handlers/apps.rs). Keep a
// margin so a task is never reported as failed while the installer is still working.
const TASK_POLL_TIMEOUT_MS = 31 * 60 * 1000;

export type TaskOutcome = 'success' | 'failed' | 'timeout' | 'cancelled';

/** Polls `GET /tasks/{id}` until the task leaves `running`, or until the bounded deadline. */
export async function waitForTask(
  taskId: number,
  isCancelled: () => boolean = () => false,
): Promise<TaskOutcome> {
  const deadline = Date.now() + TASK_POLL_TIMEOUT_MS;
  while (!isCancelled()) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) return 'timeout';
    await new Promise<void>((resolve) => {
      window.setTimeout(resolve, Math.min(TASK_POLL_INTERVAL_MS, remaining));
    });
    if (isCancelled()) return 'cancelled';
    const task = await api.get<{ id: number; status: string }>(`/tasks/${taskId}`, true);
    if (isCancelled()) return 'cancelled';
    if (task && task.status !== 'running') {
      return task.status === 'success' ? 'success' : 'failed';
    }
  }
  return 'cancelled';
}

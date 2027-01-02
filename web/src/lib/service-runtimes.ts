import type { DaemonItem } from './daemon-types';

export const serviceRuntimes = [
  { id: 'node', label: 'Node.js', example: '/usr/bin/node server.js' },
  { id: 'python', label: 'Python', example: '/usr/bin/python3 app.py' },
  { id: 'go', label: 'Go', example: '/srv/api/bin/server' },
  { id: 'java', label: 'Java', example: '/usr/bin/java -jar app.jar' },
  { id: 'dotnet', label: '.NET', example: '/usr/bin/dotnet App.dll' },
] as const;

export type ServiceRuntime = (typeof serviceRuntimes)[number]['id'];

// Older units have no runtime label. Recognize interpreter commands, but never
// guess the language of a compiled executable based on the project's name.
export function serviceRuntime(item: DaemonItem): ServiceRuntime | undefined {
  const explicit = serviceRuntimes.find(({ id }) => id === item.runtime);
  if (explicit) return explicit.id;
  const command = item.exec_start.trim().replace(/^(?:\/usr\/bin\/)?env\s+(?:\w+=\S+\s+)*/, '');
  const program = command.match(/^(?:"([^"]+)"|'([^']+)'|(\S+))/);
  const executable = (program?.[1] ?? program?.[2] ?? program?.[3] ?? '').split('/').pop() ?? '';
  if (/^(node(js)?\d*|npm|npx|pnpm|yarn|pm2)$/.test(executable)) return 'node';
  if (
    /^(python(w)?|gunicorn|uvicorn|hypercorn|flask|django-admin|celery)(\d+(\.\d+)*)?$/.test(
      executable,
    )
  )
    return 'python';
  if (/^go(\d+(\.\d+)*)?$/.test(executable)) return 'go';
  if (/^java(\d+)?$/.test(executable)) return 'java';
  if (executable === 'dotnet') return 'dotnet';
}

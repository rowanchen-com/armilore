export const formTitles = {
  'container.create': 'containers.newContainer',
  'image.pull': 'containers.pull',
  'image.tag': 'containers.tag',
  'volume.create': 'containers.newVolume',
  'network.create': 'containers.newNetwork',
  'compose.save': 'containers.newProject',
  update: 'containers.update',
  rename: 'containers.rename',
  'network.connect': 'containers.connect',
  'network.disconnect': 'containers.disconnect',
} as const;

type FormAction = keyof typeof formTitles;

export type Editor = {
  action: FormAction;
  target?: string;
  name?: string;
  value?: string;
  yaml?: string;
  templateId?: number;
  archived?: boolean;
};
export type Operation = { action: string; target: string; [key: string]: unknown };

export const dockerLines = (text: string) =>
  text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);

/** Convert named form controls. The component owns mount and port rows. */
export function dockerOperation(
  action: FormAction,
  target: string | undefined,
  data: FormData,
): Operation {
  const payload: Operation = { action, target: target || String(data.get('target') || '').trim() };
  const options: Record<string, unknown> = {};
  const endpoint: Record<string, unknown> = {};
  const health: Record<string, unknown> = {};
  for (const [key, val] of data.entries()) {
    if (key === 'target' || key.startsWith('limit.') || typeof val !== 'string' || !val.trim())
      continue;
    if (action === 'network.create' || action === 'volume.create') {
      if (['options', 'labels', 'reserved'].includes(key)) options[key] = dockerLines(val);
      else if (['internal', 'ipv6'].includes(key)) options[key] = true;
      else options[key] = key === 'size' ? Number(val) : val.trim();
    } else if (key.startsWith('endpoint.')) {
      const name = key.slice(9);
      endpoint[name] = name === 'aliases' ? dockerLines(val) : val.trim();
    } else if (key.startsWith('opt.')) {
      const name = key.slice(4);
      if (
        [
          'init',
          'tty',
          'read_only',
          'open_stdin',
          'no_new_privileges',
          'drop_caps',
          'privileged',
          'auto_remove',
        ].includes(name)
      )
        options[name] = true;
      else if (['shm', 'log_files', 'log_size', 'stop_timeout'].includes(name))
        options[name] = Number(val);
      else if (name === 'command')
        options[name] = val.split(/\r?\n/).filter((arg) => arg.length > 0);
      else if (['labels', 'dns', 'extra_hosts', 'devices', 'cap_add', 'cap_drop'].includes(name))
        options[name] = dockerLines(val);
      else options[name] = val.trim();
    } else if (key.startsWith('health.')) {
      const name = key.slice(7);
      health[name] = ['mode', 'command'].includes(name) ? val.trim() : Number(val);
    } else if (
      ['memory', 'cpus', 'pids', 'memory_reservation', 'cpu_shares', 'restart_retries'].includes(
        key,
      )
    )
      payload[key] = Number(val);
    else payload[key] = key === 'yaml' || key === 'environment' ? val : val.trim();
  }
  if (Object.keys(endpoint).length) payload.endpoint = endpoint;
  if (action === 'volume.create') payload.volume_options = options;
  if (action === 'network.create') payload.network_options = options;
  if (action === 'container.create') {
    if (health.mode) options.health = health;
    const limits = data.getAll('limit.name');
    if (limits.length) {
      const soft = data.getAll('limit.soft'),
        hard = data.getAll('limit.hard');
      options.ulimits = limits.map((name, index) => ({
        name,
        soft: Number(soft[index]),
        hard: Number(hard[index] || soft[index]),
      }));
    }
    payload.options = options;
  }
  return payload;
}

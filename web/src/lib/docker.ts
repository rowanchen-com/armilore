export type FormAction =
  | 'container.create'
  | 'image.pull'
  | 'image.tag'
  | 'volume.create'
  | 'network.create'
  | 'compose.save'
  | 'update'
  | 'rename'
  | 'network.connect'
  | 'network.disconnect';
export type Editor = { action: FormAction; target?: string; value?: string; yaml?: string };
export type Operation = { action: string; target: string; [key: string]: unknown };
export type Detail = {
  kind: 'image' | 'logs' | 'compose_logs' | 'inspect' | 'stats' | 'volume' | 'network';
  target: string;
  name: string;
};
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

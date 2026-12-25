import type { Messages } from '../types';
import type source from '../zh-CN/runtimes';

export default {
  'runtime.configureInStore': 'Configure install options in the App Store',
  'runtime.dbProfiles': 'Remote Database Connections',
  'runtime.addConnection': 'Add Connection',
  'runtime.engine': 'Engine',
  'runtime.address': 'Address',
  'runtime.username': 'Username',
  'runtime.password': 'Password',
  'runtime.addRemoteDb': 'Add Remote Database',
  'runtime.connectionName': 'Connection name',
  'runtime.deleteProfileTitle': 'Delete connection {name}?',
  'runtime.deleteProfileDesc':
    'Only the saved connection is removed. The database itself is not changed.',
} satisfies Messages<typeof source>;

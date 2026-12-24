import type { Messages } from '../types';
import type source from '../zh-CN/files';

export default {
  'fs.bin': 'Recycle Bin',
  'fs.create': 'New File',
  'fs.mkdir': 'New Folder',
  'fs.rename': 'Rename',
  'fs.delete': 'Delete',
  'fs.discard': 'Discard unsaved changes?',
  'fs.invalid': 'Invalid name: cannot contain path separators or be . or ..',
  'fs.history': 'History',
  'fs.trash': 'Trash',
  'fs.copy': 'Save Copy',
  'fs.restore': 'Restore',
  'fs.size': 'Size',
  'fs.modified': 'Modified',
  'fs.namePlaceholder': 'folder-name',
} satisfies Messages<typeof source>;

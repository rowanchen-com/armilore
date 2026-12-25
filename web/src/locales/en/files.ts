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
  'fs.deleteTitle': 'Delete {name}?',
  'fs.deleteDesc': 'It moves to the recycle bin, where you can restore it.',
  'fs.restoreTitle': 'Restore {name}?',
  'fs.restoreDesc': 'It goes back to its original location.',
  'fs.copyTitle': 'Save a copy of {name}?',
  'fs.copyDesc':
    'This version is saved as a new file next to the original. The original is not changed.',
  'fs.discardConfirm': 'Discard',
} satisfies Messages<typeof source>;

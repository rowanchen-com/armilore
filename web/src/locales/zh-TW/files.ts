import type { Messages } from '../types';
import type source from '../zh-CN/files';

export default {
  'fs.bin': '回收桶',
  'fs.create': '新增檔案',
  'fs.mkdir': '新增資料夾',
  'fs.rename': '重新命名',
  'fs.delete': '刪除',
  'fs.discard': '捨棄未儲存的變更？',
  'fs.invalid': '名稱無效：不可包含路徑分隔符，也不能是 . 或 ..',
  'fs.history': '歷史版本',
  'fs.trash': '回收桶',
  'fs.copy': '建立副本',
  'fs.restore': '還原',
  'fs.size': '大小',
  'fs.modified': '修改時間',
  'fs.namePlaceholder': '資料夾名稱',
} satisfies Messages<typeof source>;

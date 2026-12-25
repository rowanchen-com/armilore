import type { Messages } from '../types';
import type source from '../zh-CN/runtimes';

export default {
  'runtime.configureInStore': '請在應用商店中設定安裝參數',
  'runtime.dbProfiles': '遠端資料庫連線設定',
  'runtime.addConnection': '新增連線',
  'runtime.engine': '引擎',
  'runtime.address': '位址',
  'runtime.username': '使用者名稱',
  'runtime.password': '密碼',
  'runtime.addRemoteDb': '新增遠端資料庫',
  'runtime.connectionName': '連線名稱',
  'runtime.deleteProfileTitle': '刪除連線 {name}？',
  'runtime.deleteProfileDesc': '只刪除面板儲存的連線設定，資料庫本身不受影響。',
} satisfies Messages<typeof source>;

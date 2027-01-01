import type { Messages } from '../types';
import type source from '../zh-CN/terminal';

export default {
  'term.sessionClosed': '[đã đóng phiên]',
  'term.newTab': 'Thẻ mới',
  'term.closeTab': 'Đóng thẻ',
  'term.libraryUpdated': 'Đã cập nhật thư viện lệnh',
  'term.libraryChanged': 'Lệnh đã thay đổi trên thiết bị khác. Mở lại để sửa.',
  'term.sessionTarget': 'Đích kết nối',
  'term.noContainers': 'Không có vùng chứa đang chạy',
  'term.snippets': 'Lệnh nhanh',
  'term.addSnippet': 'Thêm lệnh',
  'term.snippetName': 'Tên',
  'term.snippetCommand': 'Nội dung lệnh',
  'term.runSnippet': 'Chạy',
  'term.insertSnippet': 'Chèn',
  'term.openHere': 'Mở terminal tại đây',
} satisfies Messages<typeof source>;

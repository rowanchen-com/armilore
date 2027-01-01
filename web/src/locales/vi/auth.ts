import type { Messages } from '../types';
import type source from '../zh-CN/auth';

export default {
  'auth.signInAgain': 'Vui lòng đăng nhập lại.',
  'auth.adminRequired': 'Cần quyền quản trị',
  'login.username': 'Tên người dùng',
  'login.usernamePlaceholder': 'Nhập tên người dùng',
  'login.password': 'Mật khẩu',
  'login.passwordPlaceholder': 'Nhập mật khẩu',
  'login.mfaCode': 'Mã xác thực hai yếu tố',
  'login.mfaPlaceholder': 'Nhập mã 6 chữ số từ ứng dụng xác thực',
  'login.submit': 'Đăng nhập',
  'login.signingIn': 'Đang đăng nhập…',
  'login.tooMany': 'Quá nhiều lần thử. Hãy đăng nhập lại sau 1 phút.',
  'login.denied': 'Tài khoản này hiện không thể đăng nhập. Hãy liên hệ quản trị viên.',
  'login.invalidCode': 'Mã không hợp lệ. Hãy nhập mã 6 chữ số mới nhất.',
  'login.sessionFailed':
    'Không thể tạo phiên đăng nhập. Kiểm tra xem trình duyệt có cho phép cookie của trang này không.',
  'login.unavailable': 'Tạm thời không thể đăng nhập. Vui lòng thử lại sau.',
  'login.error': 'Sai tên người dùng hoặc mật khẩu',
  'factor.code': 'Nhập mã 6 chữ số',
  'factor.hint':
    'Quét mã QR bằng ứng dụng xác thực hoặc nhập khóa bí mật thủ công, rồi nhập mã 6 chữ số để hoàn tất.',
  'factor.setup': 'Thiết lập xác thực hai yếu tố',
  'factor.enable': 'Xác minh và bật',
  'factor.off': 'Tắt xác thực hai yếu tố',
  'factor.expired': 'Mã QR đã hết hạn. Hãy thiết lập lại xác thực hai yếu tố.',
} satisfies Messages<typeof source>;

import type { Messages } from '../types';
import type source from '../zh-CN/backups';

export default {
  'backups.scope': 'Ảnh chụp bảng điều khiển',
  'backups.scopeHint': 'Bảo vệ bản chụp chứa SQLite, cấu hình và khóa riêng. Sao lưu riêng trang web, CSDL và ổ đĩa.',
  'backups.trust': 'Chỉ nhập ảnh chụp đáng tin cậy tối đa 1 GiB. Khôi phục là bước riêng.',
  'backups.restartRestore': 'Khôi phục và khởi động lại bảng điều khiển',
  'bk.ftpWarning': 'FTP truyền mật khẩu và bản sao lưu dưới dạng văn bản thuần. Nên dùng SFTP.',
  'bk.importApp': 'Nhập bản sao lưu',
  'bk.manageApp': 'Bản sao lưu ứng dụng',
  'bk.appArchiveHint':
    'Khôi phục từ lịch sử bên dưới hoặc tải lên bản sao lưu {name} từ nguồn tin cậy. Nếu không có bản ghi gốc, tên thư mục phiên bản, tệp Compose, .env và các điểm gắn kết phải khớp với cấu hình hiện tại. Hãy dừng ứng dụng và xác nhận trước khi khôi phục.',
  'bk.appArchiveLimit': 'Chọn tệp .tar.gz, .tar.zst hoặc .zip có dung lượng tối đa 2 GiB.',
  'bk.appArchiveReady': 'Đã xác minh bản sao lưu #{id}. Bạn có thể khôi phục ở bên dưới.',
  'backups.business': 'Sao lưu cơ sở dữ liệu ứng dụng',
  'backups.verified': 'Đã kiểm tra bản chụp',
  'backups.unregistered': 'Chưa đăng ký mã kiểm tra',
  'backups.restore': 'Khôi phục ngoại tuyến',
  'backups.warning':
    'Khôi phục sẽ hoàn nguyên người dùng và cài đặt, xóa phiên, mã API và quyền vận hành, tắt khóa MCP và lịch. Đăng nhập lại để kiểm tra quyền và tác vụ.',
  'backups.procedure':
    'Đảm bảo có thể dùng tài khoản quản trị trong bản chụp. Chạy từng dòng trong terminal độc lập của máy chủ. Hệ thống kiểm tra lược đồ và sao lưu bảng điều khiển trước.',
  'backups.fileName': 'Tên tệp',
  'backups.size': 'Kích thước',
  'backups.time': 'Thời gian',
  'backups.download': 'Tải bản chụp',
  'backups.deleted': 'Đã xóa bản chụp',
  'backups.deleteTitle': 'Xóa bản chụp {name}?',
  'backups.deleteDesc': 'Xóa vĩnh viễn tệp sao lưu và mã kiểm tra đã đăng ký.',
  'bk.pair': 'Tệp trang web và cơ sở dữ liệu',
  'bk.includeDatabase': 'Sao lưu cả cơ sở dữ liệu liên kết',
  'bk.pairHint':
    'Sao chép tệp trước rồi xuất cơ sở dữ liệu. Tạm dừng ghi để dữ liệu nhất quán. Bản sao không bao gồm cấu hình và chứng chỉ lưu trong bảng điều khiển.',
  'bk.pairMaintenance':
    'Trước khi khôi phục, tắt trang web hoặc bật bảo trì và đóng các kết nối cơ sở dữ liệu.',
  'bk.pairRestore':
    'Dữ liệu hiện tại sẽ được sao lưu trước khi thay thư mục trang web và nhập cơ sở dữ liệu. Đối tượng trùng tên có thể bị ghi đè. Nếu nhập lỗi, hệ thống sẽ cố khôi phục tệp. Hãy kiểm tra dữ liệu nhập dở trước khi mở lại truy cập.',
  'bk.filesRecovered': 'Chỉ khôi phục tệp. Kiểm tra riêng cơ sở dữ liệu.',
  'bk.pairFiles': 'Đang sao lưu tệp trang web',
  'bk.pairSql': 'Đang xuất cơ sở dữ liệu liên kết',
  'bk.pairPack': 'Đang xác minh và đóng gói hai bản sao',
  'bk.pairApply': 'Đang khôi phục tệp trang web và cơ sở dữ liệu',
  'bk.bindingChanged': 'Cơ sở dữ liệu liên kết đã thay đổi hoặc không khả dụng. Hãy chọn lại.',
  'bk.siteFiles': 'Tệp trang web',
  'bk.chooseSite': 'Chọn trang web',
  'bk.filesOnly':
    'Chỉ sao lưu thư mục trang web. Cơ sở dữ liệu và cấu hình trang web được lưu riêng.',
  'bk.databaseOnly': 'Chỉ sao lưu cơ sở dữ liệu liên kết hiển thị ở trên.',
  'bk.history': 'Tất cả bản sao lưu',
  'bk.targetHistory': 'Bản sao lưu của đối tượng này',
  'bk.siteUnavailable': 'Trang web hoặc thư mục gốc đã thay đổi. Không thể khôi phục trực tiếp.',
  'bk.previousDomain': 'Tên khi sao lưu là {domain}',
  'bk.selectAgain': 'Trang web không khả dụng. Hãy chọn lại.',
  'bk.schedule': 'Lên lịch sao lưu',
  'bk.scheduleSaved': 'Đã lưu lịch sao lưu. Bạn có thể quản lý trong mục Tác vụ định kỳ.',
  'bk.afterDeletion':
    'Lịch sao lưu tệp của trang web sẽ tạm dừng. Bạn vẫn có thể tải các bản sao lưu, nhưng không thể khôi phục trực tiếp sang trang web mới cùng tên miền.',
  'bk.tabSnapshots': 'Bản chụp bảng điều khiển',
  'bk.tabObjects': 'Sao lưu đối tượng',
  'bk.tabCloud': 'Lưu trữ đám mây',
  'bk.createObject': 'Tạo bản sao lưu',
  'bk.scope': 'Phạm vi sao lưu',
  'bk.scopePanel': 'Cơ sở dữ liệu bảng điều khiển',
  'bk.scopeWebsite': 'Thư mục trang web',
  'bk.scopeDatabase': 'Cơ sở dữ liệu SQL',
  'bk.scopeApp': 'Thư mục ứng dụng',
  'bk.scopeDirectory': 'Thư mục tùy chọn',
  'bk.previousDirectory': 'Bản sao lưu này thuộc thư mục trước đây tại đường dẫn này.',
  'bk.invalidDirectory': 'Nhập đường dẫn tuyệt đối, không chọn thư mục gốc.',
  'bk.directoryReady': 'Đã kiểm tra thư mục nguồn. Hãy tạm dừng ghi khi sao lưu.',
  'bk.directoryReplaced':
    'Đường dẫn hiện trỏ đến thư mục khác. Hãy kiểm tra nội dung và nơi tải lên.',
  'bk.acceptDirectory': 'Dùng thư mục này cho các bản sao lưu sau',
  'bk.directoryExcludes': 'Quy tắc loại trừ',
  'bk.excludeHint':
    'Mỗi dòng một mẫu, tối đa 128. Đường dẫn cache/tmp tính từ thư mục nguồn, còn *.log áp dụng ở mọi cấp.',
  'bk.lastDirectory': 'Vị trí khôi phục gần nhất',
  'bk.backupDirectory': 'Sao lưu thư mục',
  'bk.directoryPath': 'Thư mục nguồn',
  'bk.directoryHint':
    'Bao gồm tệp ẩn. Chọn thư mục thực ngoài dữ liệu bảng điều khiển và bản sao lưu, không có điểm gắn lồng nhau.',
  'bk.restoreDirectory': 'Khôi phục vào thư mục mới',
  'bk.restoreParent': 'Thư mục cha đích',
  'bk.restoredName': 'Tên thư mục mới',
  'bk.restoreDirectoryHint':
    'Bản sao được xác minh và giải nén vào thư mục mới. Không ghi đè thư mục gốc hoặc thư mục đã có.',
  'bk.chooseApp': 'Chọn ứng dụng đã cài đặt',
  'bk.noApps': 'Không có ứng dụng phù hợp để sao lưu.',
  'bk.appMissing': 'Bản cài đặt gốc đã bị xóa. Vui lòng chọn lại.',
  'bk.appUnavailable':
    'Bản cài đặt gốc đã bị xóa hoặc thay đổi phiên bản. Không thể khôi phục trực tiếp.',
  'bk.coldApp':
    'Dừng dịch vụ trước khi sao lưu thư mục dữ liệu. Tác vụ theo lịch cũng sẽ dừng nếu dịch vụ đang chạy.',
  'bk.liveSql': 'Sao lưu một cơ sở dữ liệu khi đang chạy',
  'bk.sqlUnavailable': 'Phiên bản cơ sở dữ liệu đã chọn không khả dụng. Vui lòng chọn lại.',
  'bk.appFiles':
    'Tệp nén chứa thư mục này. Tham số phiên bản cài đặt được lưu trong bản ghi sao lưu của bảng điều khiển. Hãy sao lưu riêng các điểm gắn ngoài, ổ đĩa Docker và cơ sở dữ liệu.',
  'bk.appBusy': 'Dừng {name} trước khi khôi phục',
  'bk.appBusyHint':
    'Dừng các dịch vụ hoặc vùng chứa sau trong thẻ trạng thái dịch vụ rồi thử khôi phục lại.\n\n{services}',
  'bk.unpacking': 'Đang giải nén và kiểm tra thư mục',
  'bk.appSettings': 'Toàn bộ thư mục ứng dụng và tham số cài đặt sẽ được khôi phục từ bản sao lưu.',
  'bk.rollbackStopped': 'Hoàn tác và giữ dừng',
  'bk.rollbackBeforeRestore':
    'Hãy hoàn tác ảnh và cấu hình trước, sau đó xác nhận khôi phục dữ liệu.',
  'bk.externalSources': 'Nguồn dữ liệu ngoài đã lưu · {count}',
  'bk.projectDowntime':
    'Container sẽ dừng trong lúc lưu trữ. Bảng điều khiển sẽ thử khởi động lại trước khi tải bản sao lên.',
  'bk.remainStopped': 'Container đang dừng và sẽ không được khởi động sau khi sao lưu.',
  'bk.projectSchedule':
    'Mỗi lần sao lưu sẽ dừng container đang chạy và thử khởi động lại sau khi lưu trữ. Container đã dừng sẽ vẫn dừng. Hãy xác nhận lại lịch khi ảnh, cấu hình hoặc điểm gắn thay đổi.',
  'bk.projectScope':
    'Bao gồm thư mục dự án và các điểm gắn đã liệt kê, không gồm lớp ghi và ảnh. Cần bản cài đặt, ảnh gốc và bản ghi sao lưu trong bảng điều khiển để khôi phục.',
  'bk.projectChanged':
    'Ảnh, cấu hình hoặc điểm gắn đã thay đổi. Tôi đã xem và đồng ý với phạm vi sao lưu mới.',
  'bk.resuming': 'Đang khởi động lại container gốc',
  'bk.resumed': 'Container gốc đang chạy',
  'bk.resumeFailed': 'Chưa xác nhận được việc khởi động lại. Hãy kiểm tra dịch vụ.',
  'bk.notEnoughSpace': 'Hãy giải phóng dung lượng trên ổ sao lưu rồi làm mới.',
  'bk.archiveCapacity':
    'Ước tính cần {required}, gồm 512 MiB dự phòng. Dung lượng trống hiện có là {available}.',
  'bk.scopeCompose': 'Dự án Compose',
  'bk.composeEntry': 'Sao lưu và khôi phục',
  'bk.pickCompose': 'Chọn dự án cục bộ',
  'bk.noCompose': 'Chưa có dự án cục bộ được quản lý',
  'bk.composeMembers': 'Số container: {count} · Đang chạy: {running}',
  'bk.composePause':
    'Khi sao lưu, các container đang chạy sẽ dừng. Sau khi lưu trữ, hệ thống thử khởi động lại theo thứ tự phụ thuộc. Container đã dừng vẫn tắt.',
  'bk.composeScope':
    'Bao gồm thư mục dự án, .env và các điểm gắn đã liệt kê, có thể chứa mật khẩu. Không gồm ảnh và lớp ghi của container.',
  'bk.restoreCompose': 'Khôi phục thành dự án mới',
  'bk.newCompose': 'Tên dự án mới',
  'bk.composeNameHint':
    'Chọn tên khác bắt đầu bằng chữ thường hoặc số. Có thể dùng dấu gạch ngang và gạch dưới.',
  'bk.composeRestoreHint':
    'Khôi phục vào thư mục và ổ đĩa mới, giữ nguyên dự án gốc. Kiểm tra cổng, .env và kết nối bên ngoài trước khi khởi động thủ công.',
  'bk.cloudCopies': 'Quản lý bản sao',
  'bk.localPresent': 'Có bản sao cục bộ',
  'bk.unchecked': 'Chưa xác minh bản sao đám mây',
  'bk.verifyLocal': 'Xác minh bản sao cục bộ',
  'bk.savedDigest': 'SHA-256 đã ghi nhận',
  'bk.localDigest': 'SHA-256 của tệp cục bộ',
  'bk.localMismatch':
    'Tệp khác với bản ghi sao lưu. Hãy kiểm tra tệp cục bộ hoặc tải lại bản sao đã xác minh từ đám mây.',
  'bk.verifyCloud': 'Xác minh bản sao đám mây',
  'bk.cloudVerified': 'Đã xác minh bản sao đám mây',
  'bk.cloudFailed': 'Xác minh đám mây thất bại',
  'bk.localReleased': 'Đã xóa bản sao cục bộ',
  'bk.releaseLocal': 'Xóa bản sao cục bộ',
  'bk.readCost':
    'Mỗi thao tác đọc {size} từ đám mây để kiểm tra dung lượng và SHA-256. Có thể phát sinh phí lưu lượng. SFTP cần thêm dung lượng đĩa tạm.',
  'bk.releaseConfirm':
    'Xác minh lại cả hai bản. Nếu hợp lệ, chỉ xóa tệp cục bộ {name}, giữ bản sao đám mây và bản ghi.',
  'bk.removeLastCloud':
    'Không còn tệp cục bộ. Sau khi xóa {name} trên đám mây và bản ghi, bảng điều khiển sẽ không còn bản sao này để khôi phục.',
  'bk.upgradeImage':
    'Bảng điều khiển sẽ sao lưu dự án hiện tại và dữ liệu gắn kết, sau đó tạo lại vùng chứa bằng ảnh gốc {image}.',
  'bk.restoreStorage':
    'Dữ liệu sẽ được khôi phục vào các ổ đĩa Docker mới hoặc thư mục mới trong dự án. Compose sẽ dùng các điểm gắn kết mới. Các ổ đĩa và thư mục ngoài ban đầu được giữ lại.',
  'bk.appRestore':
    'Tạm dừng các thao tác ghi khác. Khởi động ứng dụng theo cách thủ công sau khi khôi phục.',
  'bk.manualName': 'Nhập thủ công',
  'bk.keepAgents': 'Giữ liên kết tác nhân hiện tại',
  'bk.keepHint':
    'Mặc định xóa mọi liên kết tác nhân. Chỉ giữ các nút khớp với thông tin xác thực cục bộ đã kiểm tra. Quản trị viên được khôi phục sẽ có thể điều khiển các nút này.',
  'bk.profile': 'Hồ sơ cơ sở dữ liệu',
  'bk.single': 'Tên cơ sở dữ liệu',
  'bk.byName': 'Một cơ sở dữ liệu',
  'bk.instance': 'Toàn bộ máy chủ (một tệp)',
  'bk.instanceHint':
    'Tất cả cơ sở dữ liệu trên kết nối này dùng chung một tệp. Khôi phục sẽ ảnh hưởng đến toàn bộ máy chủ cơ sở dữ liệu.',
  'bk.listDatabases': 'Liệt kê cơ sở dữ liệu',
  'bk.planChanged': 'Bản sao hoặc đích đã thay đổi. Hãy tải lại danh sách và thử lại.',
  'bk.recreateTitle': 'Tạo lại cơ sở dữ liệu {name} và khôi phục dữ liệu?',
  'bk.recreateDefaults': 'Cơ sở dữ liệu sẽ dùng bộ mã và quy tắc sắp xếp đã lưu ({settings}).',
  'bk.instanceDestination': 'Phiên bản đích',
  'bk.instanceChoose': 'Phiên bản gốc đã thay đổi hoặc bị xóa. Chọn phiên bản đích khi khôi phục.',
  'bk.instanceAbsent':
    'Không có phiên bản {package} khả dụng. Cài đặt bản {version} trở lên rồi làm mới.',
  'bk.instanceSwitch':
    'Phiên bản đích đã thay đổi. Kiểm tra quyền tài khoản và kết nối trang web sau khi khôi phục. Cấu hình kết nối hiện tại sẽ được giữ nguyên.',
  'bk.instanceTotals':
    'Bảng {tables} · Khung nhìn {views} · Trình tự {sequences} · Hàm và thủ tục {routines} · Trình kích hoạt {triggers} · Sự kiện {events}',
  'bk.instanceOlder': 'Phiên bản đích cũ hơn nguồn sao lưu. Hãy chọn cùng phiên bản hoặc mới hơn.',
  'bk.instanceCase':
    'Quy tắc phân biệt chữ hoa và chữ thường của tên bảng khác nhau. Chọn phiên bản có cùng giá trị lower_case_table_names.',
  'bk.instanceGone':
    'Không tìm thấy cơ sở dữ liệu {name} trên phiên bản này. Hãy làm mới hoặc xem tất cả cơ sở dữ liệu.',
  'bk.instanceCheck': 'Đang kiểm tra số đối tượng theo loại',
  'bk.instanceChecked': 'Số đối tượng từng loại khớp',
  'bk.instanceFetch': 'Tác vụ sẽ tải bản sao từ {storage}, xác minh và giữ lại bản sao cục bộ.',
  'bk.instanceAlternate': 'Dùng tên mới',
  'bk.instanceOriginal': 'Dùng tên gốc',
  'bk.instanceOccupied':
    'Cơ sở dữ liệu đích đã có đối tượng. Hãy chọn cơ sở dữ liệu mới hoặc trống để tránh ghi đè dữ liệu.',
  'bk.instanceSettings':
    'Cấu hình đích là {current}, còn bản sao là {archived}. Hãy chọn cơ sở dữ liệu mới.',
  'bk.instanceEmpty': 'Bản sao sẽ được khôi phục vào cơ sở dữ liệu trống hiện có {name}.',
  'bk.instanceCreate': 'Tác vụ sẽ tạo cơ sở dữ liệu {name} và khôi phục bản sao vào đó.',
  'bk.restoreInstanceHint':
    'Chỉ khôi phục bản sao đáng tin cậy. Tạm dừng ghi từ bên ngoài và kiểm tra quyền tài khoản sau khi khôi phục. Nếu thất bại, cơ sở dữ liệu đích sẽ được giữ lại để kiểm tra.',
  'bk.instanceFetchRestore': 'Tải về và khôi phục',
  'bk.recreateHint':
    'Cơ sở dữ liệu gốc không tồn tại hoặc tài khoản này không thấy nó. Thao tác sẽ dừng nếu tên đã tồn tại. Nếu nhập thất bại, cơ sở dữ liệu mới sẽ được giữ lại để kiểm tra. Hãy kiểm tra quyền tài khoản sau khi khôi phục.',
  'bk.differentDefaults':
    'Thiết lập hiện tại ({current}) khác với bản sao ({archived}). Quá trình nhập sẽ giữ thiết lập hiện tại.',
  'bk.recreate': 'Tạo lại và khôi phục',
  'bk.verifying': 'Đang xác minh tệp sao lưu',
  'bk.safeguard': 'Đang tạo bản sao trước khi khôi phục',
  'bk.recreating': 'Đang tạo lại cơ sở dữ liệu',
  'bk.importing': 'Đang nhập dữ liệu',
  'bk.recreated': 'Đã tạo lại cơ sở dữ liệu',
  'bk.restoreSingle':
    'Chỉ khôi phục cơ sở dữ liệu này. Có thể thay thế đối tượng hiện có. Sẽ tạo bản sao cục bộ trước. Dừng ghi và nhập tên cơ sở dữ liệu để xác nhận.',
  'bk.storage': 'Đích tải lên đám mây',
  'bk.localOnly': 'Chỉ cục bộ',
  'bk.addStorage': 'Thêm nơi lưu trữ',
  'bk.editStorage': 'Sửa lưu trữ từ xa',
  'bk.storageSaved': 'Đã lưu cấu hình lưu trữ từ xa',
  'bk.keepSecret': 'Để trống để giữ thông tin xác thực hiện tại',
  'bk.storageUsage': '{schedules} lịch · {copies} bản sao lưu',
  'bk.storageLinked':
    'Có {schedules} lịch và {copies} bản sao lưu đang dùng vị trí này. Bạn có thể đổi thông tin xác thực. Để đổi vị trí, hãy thêm đích mới.',
  'bk.deleteStorage': 'Xóa bộ lưu trữ từ xa “{name}”?',
  'bk.sftpKeyPath': 'Đường dẫn tệp khóa riêng (không bắt buộc)',
  'bk.sftpKeyPem': 'Hoặc dán khóa riêng OpenSSH',
  'bk.virtualHost': 'Dùng tên miền phụ của bucket',
  'bk.storageType': 'Giao thức',
  'bk.endpoint': 'Điểm cuối / máy chủ',
  'bk.region': 'Khu vực',
  'bk.bucket': 'Bucket',
  'bk.prefix': 'Tiền tố đường dẫn từ xa',
  'bk.testTarget': 'Kiểm tra kết nối',
  'bk.testOk': 'Đã kết nối nơi lưu trữ',
  'bk.restore': 'Khôi phục',
  'bk.restoreDatabase':
    'Nhập tất cả cơ sở dữ liệu của hồ sơ sau khi tạo bản sao cục bộ. Nếu bị gián đoạn, dữ liệu có thể chỉ thay đổi một phần và cần khôi phục thủ công. Nhập tên hồ sơ để xác nhận.',
  'bk.removeCopies':
    'Xóa bản ghi, bản sao từ xa và tệp cục bộ của {name}. Bản chụp bảng điều khiển được quản lý riêng.',
  'bk.remoteOnly': 'Chỉ trên đám mây',
  'bk.missing': 'Thiếu tệp',
  'bk.protected': 'Bản sao an toàn được bảo vệ',
  'bk.applying': 'Đang khôi phục',
  'bk.interrupted': 'Khôi phục bị gián đoạn',
  'bk.restoreFailed': 'Khôi phục thất bại',
  'bk.recovered': 'Đã phục hồi bản sao an toàn',
  'bk.safety': 'Bản sao an toàn số {id}',
  'bk.recover': 'Phục hồi bản sao an toàn',
  'bk.recoverHint': 'Thay dữ liệu {name} bằng bản sao an toàn số {id}. Xác nhận đã dừng ghi.',
  'bk.retrieve': 'Lấy về',
  'bk.retrieved': 'Đã lấy và kiểm tra bản sao đám mây.',
  'bk.restoreTitle': 'Khôi phục {name} từ bản sao?',
  'bk.restoreDesc': 'Kiểm tra SHA-256 trước rồi khôi phục vào thư mục hoặc cơ sở dữ liệu đích.',
  'bk.restored': 'Đã khôi phục bản sao',
  'bk.sftpPort': 'Cổng SSH',
} satisfies Messages<typeof source>;

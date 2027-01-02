import type { Messages } from '../types';
import type source from '../zh-CN/backups';

export default {
  'backups.scope': '패널 스냅샷',
  'backups.scopeHint': 'SQLite, 설정, 인증서 개인 키가 포함되므로 안전하게 보관하세요. 사이트, 업무 DB와 볼륨은 별도로 백업하세요.',
  'backups.trust': '신뢰할 수 있는 스냅샷만 가져오세요(최대 1 GiB). 복원은 별도 작업입니다.',
  'backups.restartRestore': '복원 후 패널 재시작',
  'bk.ftpWarning': 'FTP는 비밀번호와 백업을 평문으로 보냅니다. SFTP를 권장합니다.',
  'bk.importApp': '백업 가져오기',
  'bk.manageApp': '앱 백업',
  'bk.appArchiveHint':
    '아래 기록에서 복원하거나 신뢰할 수 있는 {name} 백업을 업로드하세요. 기존 기록이 없는 경우 인스턴스 디렉터리 이름, Compose 파일, .env 및 마운트 구성이 현재 배포와 일치해야 합니다. 복원 전에 앱을 중지하고 복원을 확인하세요.',
  'bk.appArchiveLimit': '2 GiB 이하의 .tar.gz, .tar.zst 또는 .zip 파일을 선택하세요.',
  'bk.appArchiveReady': '백업 #{id} 검증이 완료되었습니다. 아래에서 복원할 수 있습니다.',
  'backups.business': '애플리케이션 데이터베이스 백업',
  'backups.verified': '스냅샷 검증 완료',
  'backups.unregistered': '등록된 체크섬 없음',
  'backups.restore': '오프라인 복원',
  'backups.warning':
    '복원하면 사용자와 설정이 이전 상태로 돌아갑니다. 세션, API 토큰 및 운영자 권한이 삭제되고 MCP 키와 일정이 비활성화됩니다. 다시 로그인하여 권한과 작업을 검토하세요.',
  'backups.procedure':
    '스냅샷에 있는 관리자 계정으로 로그인할 수 있는지 확인하세요. 별도의 서버 터미널에서 한 줄씩 실행하세요. 복원 전에 스키마 호환성을 검사하고 현재 패널을 백업합니다.',
  'backups.fileName': '파일 이름',
  'backups.size': '크기',
  'backups.time': '시각',
  'backups.download': '스냅샷 다운로드',
  'backups.deleted': '백업 스냅샷 삭제 완료',
  'backups.deleteTitle': '{name} 스냅샷을 삭제할까요?',
  'backups.deleteDesc': '이 백업 파일과 등록된 체크섬을 영구 삭제합니다.',
  'bk.pair': '웹사이트 파일 및 데이터베이스',
  'bk.includeDatabase': '연결된 데이터베이스 포함',
  'bk.pairHint':
    '데이터베이스를 덤프하기 전에 파일을 복사합니다. 일관성을 유지하려면 쓰기 작업을 일시 중지하세요. 패널에 저장된 사이트 설정과 인증서는 압축 파일에 포함되지 않습니다.',
  'bk.pairMaintenance':
    '사이트를 비활성화하거나 점검 모드를 켠 다음 데이터베이스 세션을 모두 종료한 후 복원하세요.',
  'bk.pairRestore':
    '기존 데이터를 백업한 후 웹사이트 디렉터리를 교체하고 연결된 데이터베이스로 데이터를 가져옵니다. 이름이 같은 객체는 덮어쓸 수 있습니다. 가져오기에 실패하면 패널에서 파일 롤백을 시도합니다. 트래픽을 다시 허용하기 전에 데이터베이스에 일부 데이터만 반영되었는지 확인하세요.',
  'bk.filesRecovered': '파일만 복구했습니다. 데이터베이스는 별도로 확인하세요.',
  'bk.pairFiles': '웹사이트 파일 백업 중',
  'bk.pairSql': '연결된 데이터베이스 내보내는 중',
  'bk.pairPack': '두 백업 검증 및 압축 중',
  'bk.pairApply': '웹사이트 파일 및 데이터베이스 복원 중',
  'bk.bindingChanged': '연결된 데이터베이스가 변경되었거나 사용할 수 없습니다. 다시 선택하세요.',
  'bk.siteFiles': '사이트 파일',
  'bk.chooseSite': '웹사이트 선택',
  'bk.filesOnly': '사이트 디렉터리만 포함합니다. 데이터베이스와 웹사이트 설정은 별도입니다.',
  'bk.databaseOnly': '위에 표시된 연결 대상 데이터베이스만 백업합니다.',
  'bk.history': '모든 백업 기록',
  'bk.targetHistory': '이 대상의 백업',
  'bk.siteUnavailable': '기존 사이트 또는 폴더가 변경되어 바로 복원할 수 없습니다.',
  'bk.previousDomain': '{domain} 이름으로 저장됨',
  'bk.selectAgain': '웹사이트를 사용할 수 없습니다. 다른 사이트를 선택하세요.',
  'bk.schedule': '백업 일정 설정',
  'bk.scheduleSaved': '백업 일정을 저장했습니다. 예약 작업에서 관리할 수 있습니다.',
  'bk.afterDeletion':
    '이 사이트의 파일 백업 일정이 일시 중지됩니다. 기존 백업은 계속 다운로드할 수 있습니다. 같은 도메인으로 새 사이트를 만들어도 해당 백업을 바로 복원할 수 없습니다.',
  'bk.tabSnapshots': '패널 스냅샷',
  'bk.tabObjects': '대상별 백업',
  'bk.tabCloud': '클라우드 스토리지',
  'bk.createObject': '백업 만들기',
  'bk.scope': '백업 범위',
  'bk.scopePanel': '패널 데이터베이스',
  'bk.scopeWebsite': '웹사이트 디렉터리',
  'bk.scopeDatabase': 'SQL 데이터베이스',
  'bk.scopeApp': '애플리케이션 디렉터리',
  'bk.scopeDirectory': '사용자 지정 디렉터리',
  'bk.previousDirectory': '이 경로에 이전에 있던 디렉터리의 백업입니다.',
  'bk.invalidDirectory': '루트 디렉터리를 제외한 절대 경로를 입력하세요.',
  'bk.directoryReady': '원본을 확인했습니다. 백업 중에는 쓰기 작업을 일시 중지하세요.',
  'bk.directoryReplaced':
    '이 경로는 현재 다른 디렉터리를 가리킵니다. 디렉터리 내용과 업로드 대상을 확인하세요.',
  'bk.acceptDirectory': '이후 백업에 이 디렉터리 사용',
  'bk.directoryExcludes': '제외 항목',
  'bk.excludeHint':
    '한 줄에 패턴 하나씩 최대 128개까지 입력하세요. 원본 기준 상대 경로는 cache/tmp, 모든 하위 경로의 로그 파일은 *.log와 같이 지정하세요.',
  'bk.lastDirectory': '마지막 복원 위치',
  'bk.backupDirectory': '디렉터리 백업',
  'bk.directoryPath': '원본 디렉터리',
  'bk.directoryHint':
    '숨김 파일도 포함됩니다. 패널 데이터 및 백업 경로 밖에 있고 하위 마운트가 없는 실제 디렉터리를 사용하세요.',
  'bk.restoreDirectory': '새 디렉터리에 복원',
  'bk.restoreParent': '대상 상위 디렉터리',
  'bk.restoredName': '새 디렉터리 이름',
  'bk.restoreDirectoryHint':
    '검증이 완료된 압축 파일을 새 디렉터리에 풉니다. 원본과 기존 대상은 변경되지 않습니다.',
  'bk.chooseApp': '설치된 애플리케이션 선택',
  'bk.noApps': '백업 가능한 애플리케이션이 없습니다.',
  'bk.appMissing': '기존 인스턴스가 삭제되었습니다. 다른 인스턴스를 선택하세요.',
  'bk.appUnavailable': '기존 인스턴스가 삭제되었거나 버전이 변경되어 바로 복원할 수 없습니다.',
  'bk.coldApp':
    '데이터 디렉터리를 백업하기 전에 서비스를 중지하세요. 서비스가 실행 중이면 예약 백업도 중단됩니다.',
  'bk.liveSql': '단일 데이터베이스 온라인 백업',
  'bk.sqlUnavailable':
    '요청한 데이터베이스 인스턴스를 사용할 수 없습니다. 다른 인스턴스를 선택하세요.',
  'bk.appFiles':
    '이 디렉터리는 압축 파일에 포함됩니다. 인스턴스 설정은 패널의 백업 기록에 보관됩니다. 외부 마운트, Docker 볼륨 및 데이터베이스는 별도로 백업하세요.',
  'bk.appBusy': '복원 전에 {name} 중지 필요',
  'bk.appBusyHint':
    '서비스 상태 탭에서 다음 서비스 또는 컨테이너를 중지한 후 복원을 다시 시도하세요.\n\n{services}',
  'bk.unpacking': '압축 해제 및 디렉터리 확인 중',
  'bk.appSettings': '이 백업에서 앱 디렉터리 전체와 인스턴스 설정을 복원합니다.',
  'bk.rollbackStopped': '시작하지 않고 롤백',
  'bk.rollbackBeforeRestore': '먼저 이미지와 설정을 롤백한 후 데이터 복원을 확인하세요.',
  'bk.externalSources': '포함된 외부 데이터 원본 · {count}개',
  'bk.projectDowntime':
    '압축 중에는 컨테이너가 중지됩니다. 패널에서 업로드 전에 컨테이너 재시작을 시도합니다.',
  'bk.remainStopped': '컨테이너가 중지되어 있으며 중지 상태가 유지됩니다.',
  'bk.projectSchedule':
    '실행할 때마다 가동 중인 컨테이너를 중지하고 압축 후 재시작을 시도합니다. 중지된 컨테이너는 그대로 유지됩니다. 이미지, 설정 또는 마운트가 변경되면 일정을 다시 검토하세요.',
  'bk.projectScope':
    '프로젝트 파일과 목록에 표시된 마운트를 포함합니다. 쓰기 가능한 레이어와 이미지는 제외됩니다. 복원하려면 기존 설치 환경, 이미지 및 패널 백업 기록이 필요합니다.',
  'bk.projectChanged':
    '이미지, 설정 또는 마운트가 변경되었습니다. 새 백업 범위를 검토했으며 이에 동의합니다.',
  'bk.resuming': '기존 컨테이너 재시작 중',
  'bk.resumed': '기존 컨테이너 실행 중',
  'bk.resumeFailed': '재시작 여부를 확인할 수 없습니다. 서비스를 확인하세요.',
  'bk.notEnoughSpace': '백업 디스크의 여유 공간을 확보한 후 새로 고치세요.',
  'bk.archiveCapacity':
    '예비 공간 512 MiB를 포함해 약 {required}의 디스크 공간이 필요합니다. 사용 가능한 공간은 {available}입니다.',
  'bk.scopeCompose': 'Compose 프로젝트',
  'bk.composeEntry': '백업 및 복원',
  'bk.pickCompose': '로컬 프로젝트 선택',
  'bk.noCompose': '관리 중인 로컬 프로젝트 없음',
  'bk.composeMembers': '컨테이너 {count}개 · 실행 중 {running}개',
  'bk.composePause':
    '백업 시 실행 중인 컨테이너를 중지하고 압축 후 의존성 순서에 따라 재시작을 시도합니다. 중지된 컨테이너는 그대로 유지됩니다.',
  'bk.composeScope':
    '프로젝트 폴더, .env 및 목록에 표시된 마운트 데이터를 포함하며 비밀번호가 포함될 수 있습니다. 이미지와 쓰기 가능한 컨테이너 레이어는 제외됩니다.',
  'bk.restoreCompose': '새 프로젝트로 복원',
  'bk.newCompose': '새 프로젝트 이름',
  'bk.composeNameHint':
    '영문 소문자나 숫자로 시작하는 다른 이름을 선택하세요. 하이픈과 밑줄을 사용할 수 있습니다.',
  'bk.composeRestoreHint':
    '새 디렉터리와 볼륨에 데이터를 복원합니다. 원본은 그대로 유지됩니다. 포트, .env 및 외부 연결을 확인한 후 새 프로젝트를 직접 시작하세요.',
  'bk.cloudCopies': '백업 사본 관리',
  'bk.localPresent': '로컬 파일 있음',
  'bk.unchecked': '클라우드 사본 검증 전',
  'bk.verifyLocal': '로컬 사본 검증',
  'bk.savedDigest': '기록된 SHA-256',
  'bk.localDigest': '로컬 SHA-256',
  'bk.localMismatch':
    '파일이 백업 기록과 일치하지 않습니다. 로컬 파일을 확인하거나 검증된 클라우드 사본을 가져오세요.',
  'bk.verifyCloud': '클라우드 사본 검증',
  'bk.cloudVerified': '클라우드 검증 통과',
  'bk.cloudFailed': '클라우드 검증 실패',
  'bk.localReleased': '로컬 사본 삭제됨',
  'bk.releaseLocal': '로컬 사본 삭제',
  'bk.readCost':
    '각 작업은 크기와 SHA-256을 확인하기 위해 스토리지에서 {size}의 데이터를 읽습니다. 전송 요금이 발생할 수 있습니다. SFTP는 임시 디스크 공간도 필요합니다.',
  'bk.releaseConfirm':
    '두 사본을 다시 검증합니다. 모두 통과하면 로컬 파일 {name}을 삭제하고 클라우드 사본과 기록을 유지합니다.',
  'bk.removeLastCloud':
    '로컬 파일이 없습니다. 클라우드 스토리지에서 {name} 파일과 해당 기록을 삭제하면 이 패널에서 복원할 수 있는 사본이 남지 않습니다.',
  'bk.upgradeImage':
    '패널에서 현재 프로젝트와 마운트된 데이터를 백업한 후 기존 이미지 {image}로 컨테이너를 다시 만듭니다.',
  'bk.restoreStorage':
    '새 Docker 볼륨 또는 프로젝트 내 새 디렉터리에 데이터를 복원합니다. Compose는 새 마운트를 사용합니다. 기존 볼륨과 외부 디렉터리는 유지됩니다.',
  'bk.appRestore': '다른 쓰기 작업을 일시 중지하세요. 복원 후 앱을 직접 시작하세요.',
  'bk.manualName': '직접 입력',
  'bk.keepAgents': '현재 에이전트 등록 정보 유지',
  'bk.keepHint':
    '기본적으로 모든 에이전트 등록 정보가 삭제됩니다. 로컬 인증 정보가 검증된 일치하는 노드의 등록 정보만 유지하세요. 복원된 패널의 관리자는 해당 노드를 제어할 수 있습니다.',
  'bk.profile': '데이터베이스 프로필',
  'bk.single': '데이터베이스 이름',
  'bk.byName': '단일 데이터베이스',
  'bk.instance': '전체 인스턴스(파일 하나)',
  'bk.instanceHint':
    '이 연결의 모든 데이터베이스를 하나의 압축 파일에 저장합니다. 복원하면 전체 인스턴스에 영향을 줍니다.',
  'bk.listDatabases': '데이터베이스 목록 조회',
  'bk.planChanged': '백업 또는 대상이 변경되었습니다. 목록을 새로 고친 후 다시 시도하세요.',
  'bk.recreateTitle': '{name} 데이터베이스를 다시 만들고 데이터를 복원할까요?',
  'bk.recreateDefaults': '저장된 인코딩 및 정렬 규칙 설정({settings})으로 데이터베이스를 만듭니다.',
  'bk.instanceDestination': '대상 인스턴스',
  'bk.instanceChoose': '기존 인스턴스가 변경되었거나 삭제되었습니다. 복원 시 대상을 선택하세요.',
  'bk.instanceAbsent':
    '사용 가능한 {package} 인스턴스가 없습니다. {version} 이상 버전을 설치하고 새로 고치세요.',
  'bk.instanceSwitch':
    '대상이 변경되었습니다. 복원 후 계정 권한과 웹사이트 연결을 확인하세요. 기존 연결은 변경되지 않습니다.',
  'bk.instanceTotals':
    '테이블 {tables}개 · 뷰 {views}개 · 시퀀스 {sequences}개 · 루틴 {routines}개 · 트리거 {triggers}개 · 이벤트 {events}개',
  'bk.instanceOlder': '대상 버전이 백업 원본보다 낮습니다. 같거나 더 높은 버전을 선택하세요.',
  'bk.instanceCase':
    '테이블 이름의 대소문자 구분 규칙이 다릅니다. lower_case_table_names 설정이 원본과 같은 인스턴스를 선택하세요.',
  'bk.instanceGone':
    '이 인스턴스에서 {name} 데이터베이스를 찾지 못했습니다. 새로 고치거나 모든 데이터베이스를 확인하세요.',
  'bk.instanceCheck': '데이터베이스 객체 수를 유형별로 확인 중',
  'bk.instanceChecked': '유형별 객체 수가 모두 일치합니다.',
  'bk.instanceFetch': '작업 중에 {storage}에서 백업을 가져와 검증한 후 로컬 사본을 보관합니다.',
  'bk.instanceAlternate': '새 이름 사용',
  'bk.instanceOriginal': '기존 이름 사용',
  'bk.instanceOccupied':
    '대상에 객체가 있습니다. 데이터를 덮어쓰지 않으려면 새 데이터베이스 또는 빈 데이터베이스를 선택하세요.',
  'bk.instanceSettings':
    '대상은 {current} 설정을, 백업은 {archived} 설정을 사용합니다. 새 데이터베이스를 선택하세요.',
  'bk.instanceEmpty': '기존의 빈 데이터베이스 {name}에 백업을 복원합니다.',
  'bk.instanceCreate': '{name} 데이터베이스를 만들고 해당 데이터베이스에 백업을 복원합니다.',
  'bk.restoreInstanceHint':
    '신뢰할 수 있는 백업만 복원하세요. 먼저 외부 쓰기 작업을 일시 중지하고 복원 후 계정 권한을 검토하세요. 작업이 실패해도 대상은 유지되므로 상태를 확인할 수 있습니다.',
  'bk.instanceFetchRestore': '가져온 후 복원',
  'bk.recreateHint':
    '기존 데이터베이스가 없거나 이 계정에서 볼 수 없습니다. 같은 이름이 이미 있으면 생성이 중단됩니다. 가져오기에 실패해도 새 데이터베이스가 남아 있어 상태를 확인할 수 있습니다. 복원 후 계정에 부여된 권한을 확인하세요.',
  'bk.differentDefaults':
    '현재 설정({current})이 백업 설정({archived})과 다릅니다. 가져올 때 현재 설정을 유지합니다.',
  'bk.recreate': '다시 만들고 복원',
  'bk.verifying': '백업 파일 검증 중',
  'bk.safeguard': '복원 전 백업 생성 중',
  'bk.recreating': '데이터베이스 다시 만드는 중',
  'bk.importing': '데이터 가져오는 중',
  'bk.recreated': '데이터베이스 다시 만들기 완료',
  'bk.restoreSingle':
    '이 데이터베이스만 복원합니다. 기존 객체는 교체될 수 있습니다. 먼저 로컬에 안전 사본을 만듭니다. 쓰기 작업을 중지하고 데이터베이스 이름을 입력해 확인하세요.',
  'bk.storage': '클라우드 업로드 대상',
  'bk.localOnly': '로컬에만 저장',
  'bk.addStorage': '스토리지 대상 추가',
  'bk.editStorage': '원격 저장소 편집',
  'bk.storageSaved': '원격 저장소를 저장했습니다',
  'bk.keepSecret': '비워 두면 기존 인증 정보를 유지합니다',
  'bk.storageUsage': '일정 {schedules}개 · 백업 {copies}개',
  'bk.storageLinked':
    '일정 {schedules}개와 백업 {copies}개에서 사용 중입니다. 인증 정보는 변경할 수 있습니다. 위치를 바꾸려면 저장소를 새로 추가하세요.',
  'bk.deleteStorage': '원격 저장소 ‘{name}’을 삭제할까요?',
  'bk.sftpKeyPath': '개인 키 파일 경로 (선택)',
  'bk.sftpKeyPem': '또는 OpenSSH 개인 키 붙여넣기',
  'bk.virtualHost': '버킷 하위 도메인 사용',
  'bk.storageType': '프로토콜',
  'bk.endpoint': '엔드포인트 / 호스트',
  'bk.region': '리전',
  'bk.bucket': '버킷',
  'bk.prefix': '원격 경로 접두사',
  'bk.testTarget': '연결 테스트',
  'bk.testOk': '스토리지 대상에 연결할 수 있습니다.',
  'bk.restore': '복원',
  'bk.restoreDatabase':
    '이 프로필의 모든 데이터베이스를 가져옵니다. 먼저 로컬에 안전 백업을 만듭니다. 가져오기가 중단되면 일부 변경만 적용되어 직접 복구해야 할 수 있습니다. 프로필 이름을 입력해 확인하세요.',
  'bk.removeCopies':
    '{name}의 백업 기록, 원격 사본 및 로컬 백업 파일을 삭제합니다. 패널 스냅샷은 별도로 관리합니다.',
  'bk.remoteOnly': '클라우드에만 있음',
  'bk.missing': '파일 없음',
  'bk.protected': '안전 사본 보호됨',
  'bk.applying': '복원 중',
  'bk.interrupted': '복원 중단됨',
  'bk.restoreFailed': '복원 실패',
  'bk.recovered': '안전 사본 복원 완료',
  'bk.safety': '안전 사본 #{id}',
  'bk.recover': '안전 사본 복원',
  'bk.recoverHint':
    '{name}의 현재 데이터를 안전 사본 #{id}로 교체합니다. 쓰기 작업이 중지되었는지 확인하세요.',
  'bk.retrieve': '가져오기',
  'bk.retrieved': '클라우드 사본을 가져와 검증했습니다.',
  'bk.restoreTitle': '백업에서 {name}을 복원할까요?',
  'bk.restoreDesc':
    '먼저 SHA-256으로 무결성을 검증한 후 대상 디렉터리 또는 데이터베이스에 복원합니다.',
  'bk.restored': '백업 복원 완료',
  'bk.sftpPort': 'SSH 포트',
} satisfies Messages<typeof source>;

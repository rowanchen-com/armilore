import type { Messages } from '../types';
import type source from '../zh-CN/backups';

export default {
  'backups.scope': 'パネルのスナップショット',
  'backups.scopeHint': 'SQLite、設定と証明書の秘密鍵を含むため安全に保管してください。サイト、業務 DB、ボリュームは別途保存します。',
  'backups.trust': '信頼できるスナップショットのみ（最大 1 GiB）。インポート後の復元は手動です。',
  'backups.restartRestore': '復元してパネルを再起動',
  'bk.ftpWarning': 'FTP はパスワードとバックアップを平文で送信します。SFTP を推奨します。',
  'bk.importApp': 'バックアップをインポート',
  'bk.manageApp': 'アプリのバックアップ',
  'bk.appArchiveHint':
    '下の履歴から復元するか、信頼できる {name} のバックアップをアップロードしてください。元の記録がない場合、インスタンスのディレクトリ名、Compose ファイル、.env、マウント構成が現在の環境と一致する必要があります。復元前にアプリを停止し、復元を確定してください。',
  'bk.appArchiveLimit': '2 GiB 以下の .tar.gz、.tar.zst、.zip ファイルを選択してください。',
  'bk.appArchiveReady': 'バックアップ #{id} の検証が完了しました。下の一覧から復元できます。',
  'backups.business': 'アプリのデータベースバックアップ',
  'backups.verified': 'スナップショットを検証しました',
  'backups.unregistered': 'チェックサム未登録',
  'backups.restore': 'オフライン復元',
  'backups.warning':
    '復元するとユーザーと設定が以前の状態に戻ります。セッション、API トークン、オペレーターに付与した権限は削除され、MCP キーとスケジュールは無効になります。再度ログインして権限とジョブを確認してください。',
  'backups.procedure':
    'スナップショットに含まれる管理者アカウントでログインできることを確認してください。サーバー上の独立したターミナルで各行を個別に実行します。復元処理では、先にスキーマの互換性を確認し、現在のパネルをバックアップします。',
  'backups.fileName': 'ファイル名',
  'backups.size': 'サイズ',
  'backups.time': '日時',
  'backups.download': 'スナップショットをダウンロード',
  'backups.deleted': 'バックアップのスナップショットを削除しました',
  'backups.deleteTitle': 'スナップショット「{name}」を削除しますか？',
  'backups.deleteDesc': 'このバックアップファイルと登録済みのチェックサムを完全に削除します。',
  'bk.pair': 'サイトのファイルとデータベース',
  'bk.includeDatabase': '関連付けられたデータベースを含める',
  'bk.pairHint':
    'ファイルをコピーしてからデータベースをダンプします。整合性を保つため、書き込みを一時停止してください。パネルに保存されたサイト設定と証明書はアーカイブに含まれません。',
  'bk.pairMaintenance':
    '復元前にサイトを無効にするかメンテナンスモードを有効にし、データベースのセッションを閉じてください。',
  'bk.pairRestore':
    '既存のデータをバックアップしてからサイトのディレクトリを置き換え、関連付けられたデータベースにインポートします。同名のオブジェクトは上書きされる場合があります。インポートが失敗した場合、パネルはファイルの復元を試みます。アクセスを再開する前に、データベースが一部だけインポートされていないか確認してください。',
  'bk.filesRecovered': 'ファイルのみ復元しました。データベースは別途確認してください。',
  'bk.pairFiles': 'サイトのファイルをバックアップ中',
  'bk.pairSql': '関連付けられたデータベースをエクスポート中',
  'bk.pairPack': '両方のバックアップを検証してアーカイブを作成中',
  'bk.pairApply': 'サイトのファイルとデータベースを復元中',
  'bk.bindingChanged':
    '関連付けられたデータベースが変更されたか、利用できません。選択し直してください。',
  'bk.siteFiles': 'サイトのファイル',
  'bk.chooseSite': 'サイトを選択',
  'bk.filesOnly':
    'サイトのディレクトリのみ含まれます。データベースとサイト設定は別にバックアップしてください。',
  'bk.databaseOnly': '上に表示された関連付け済みのデータベースのみバックアップします。',
  'bk.history': 'すべてのバックアップ履歴',
  'bk.targetHistory': 'この対象のバックアップ',
  'bk.siteUnavailable': '元のサイトまたはフォルダーが変更されたため、直接復元できません。',
  'bk.previousDomain': '保存時のドメイン：{domain}',
  'bk.selectAgain': 'サイトを利用できません。別のサイトを選択してください。',
  'bk.schedule': 'バックアップをスケジュール',
  'bk.scheduleSaved': 'バックアップスケジュールを保存しました。「スケジュール」から管理できます。',
  'bk.afterDeletion':
    'このサイトのファイルバックアップスケジュールは一時停止されます。既存のバックアップは引き続きダウンロードできます。同じドメインでサイトを作り直しても、直接復元することはできません。',
  'bk.tabSnapshots': 'パネルのスナップショット',
  'bk.tabObjects': '対象別バックアップ',
  'bk.tabCloud': 'クラウドストレージ',
  'bk.createObject': 'バックアップを作成',
  'bk.scope': 'バックアップ対象',
  'bk.scopePanel': 'パネルのデータベース',
  'bk.scopeWebsite': 'サイトのディレクトリ',
  'bk.scopeDatabase': 'SQL データベース',
  'bk.scopeApp': 'アプリのディレクトリ',
  'bk.scopeDirectory': '任意のディレクトリ',
  'bk.previousDirectory': 'このバックアップは、以前このパスにあった別のディレクトリのものです。',
  'bk.invalidDirectory': 'ルートディレクトリ以外の絶対パスを入力してください。',
  'bk.directoryReady': '対象を確認しました。バックアップ中は書き込みを一時停止してください。',
  'bk.directoryReplaced':
    'このパスが指すディレクトリが変わりました。内容とアップロード先を確認してください。',
  'bk.acceptDirectory': '今後のバックアップにこのディレクトリを使用',
  'bk.directoryExcludes': '除外対象',
  'bk.excludeHint':
    '1 行に 1 パターンずつ、最大 128 件まで指定できます。バックアップ元からの相対パス（cache/tmp）や、すべての階層に適用するパターン（*.log）を使用できます。',
  'bk.lastDirectory': '前回の復元先',
  'bk.backupDirectory': 'ディレクトリをバックアップ',
  'bk.directoryPath': 'バックアップ元ディレクトリ',
  'bk.directoryHint':
    '隠しファイルを含めます。パネルデータとバックアップの保存先を避け、配下に別のマウントがない実ディレクトリを指定してください。',
  'bk.restoreDirectory': '新しいディレクトリに復元',
  'bk.restoreParent': '復元先の親ディレクトリ',
  'bk.restoredName': '新しいディレクトリ名',
  'bk.restoreDirectoryHint':
    '検証済みのアーカイブを新しいディレクトリに展開します。バックアップ元と既存の復元先は変更されません。',
  'bk.chooseApp': 'インストール済みのアプリを選択',
  'bk.noApps': '対象となるアプリがありません。',
  'bk.appMissing': '元のインスタンスは削除されました。別のインスタンスを選択してください。',
  'bk.appUnavailable':
    '元のインスタンスが削除されたか、バージョンが変更されたため、直接復元できません。',
  'bk.coldApp':
    'データディレクトリをバックアップする前にサービスを停止してください。スケジュール実行時も、サービスが稼働中ならバックアップは中止されます。',
  'bk.liveSql': '単一データベースをオンラインでバックアップ',
  'bk.sqlUnavailable':
    '指定されたデータベースインスタンスを利用できません。別のインスタンスを選択してください。',
  'bk.appFiles':
    'このディレクトリをアーカイブに含めます。インスタンス設定はパネルのバックアップ記録に保存されます。外部マウント、Docker ボリューム、データベースは別途バックアップしてください。',
  'bk.appBusy': '復元する前に {name} を停止してください',
  'bk.appBusyHint':
    '「サービスの状態」タブで次のサービスまたはコンテナを停止してから、再度復元してください。\n\n{services}',
  'bk.unpacking': 'ディレクトリを展開して確認中',
  'bk.appSettings': 'このバックアップからアプリのディレクトリ全体とインスタンス設定を復元します。',
  'bk.rollbackStopped': '起動せずにロールバック',
  'bk.rollbackBeforeRestore':
    '先にイメージと設定をロールバックしてから、データの復元を確定してください。',
  'bk.externalSources': '含まれる外部データソース · {count} 件',
  'bk.projectDowntime':
    'アーカイブ作成中はコンテナを停止します。アップロード前にパネルが再起動を試みます。',
  'bk.remainStopped': 'コンテナは現在停止中で、処理後も停止したままです。',
  'bk.projectSchedule':
    '実行のたびに稼働中のコンテナを停止し、アーカイブ作成後に再起動を試みます。停止中のコンテナは停止したままです。イメージ、設定、マウントが変わった場合はスケジュールを再確認してください。',
  'bk.projectScope':
    'プロジェクトファイルと一覧のマウントを含みます。書き込み可能なレイヤーとイメージは含みません。復元には元のインストール環境、イメージ、パネルのバックアップ記録が必要です。',
  'bk.projectChanged':
    'イメージ、設定、またはマウントが変更されました。新しいバックアップ対象を確認し、同意します。',
  'bk.resuming': '元のコンテナを再起動中',
  'bk.resumed': '元のコンテナは稼働中です',
  'bk.resumeFailed': '再起動を確認できませんでした。サービスの状態を確認してください。',
  'bk.notEnoughSpace': 'バックアップ先ディスクの空き容量を増やしてから、表示を更新してください。',
  'bk.archiveCapacity':
    '必要なディスク容量は予備の 512 MiB を含めて約 {required} です。空き容量は {available} です。',
  'bk.scopeCompose': 'Compose プロジェクト',
  'bk.composeEntry': 'バックアップと復元',
  'bk.pickCompose': 'ローカルプロジェクトを選択',
  'bk.noCompose': '管理対象のローカルプロジェクトはありません',
  'bk.composeMembers': 'コンテナ数：{count} · 稼働中：{running}',
  'bk.composePause':
    'バックアップ時は稼働中のコンテナを停止し、アーカイブ作成後に依存関係の順に再起動を試みます。停止中のコンテナは停止したままです。',
  'bk.composeScope':
    'プロジェクトフォルダー、.env、一覧のマウントデータを含みます。パスワードが含まれる場合があります。イメージとコンテナの書き込み可能なレイヤーは含みません。',
  'bk.restoreCompose': '新規プロジェクトとして復元',
  'bk.newCompose': '新しいプロジェクト名',
  'bk.composeNameHint':
    '英小文字または数字で始まる別の名前を指定してください。ハイフンとアンダースコアも使用できます。',
  'bk.composeRestoreHint':
    'データは新しいディレクトリとボリュームに復元され、元のデータは保持されます。ポート、.env、外部接続を確認してから新しいプロジェクトを手動で起動してください。',
  'bk.cloudCopies': 'コピーを管理',
  'bk.localPresent': 'ローカルファイルあり',
  'bk.unchecked': 'クラウド上のコピーは未検証です',
  'bk.verifyLocal': 'ローカルのコピーを検証',
  'bk.savedDigest': '記録された SHA-256',
  'bk.localDigest': 'ローカルの SHA-256',
  'bk.localMismatch':
    'ファイルがバックアップ記録と一致しません。ローカルファイルを確認するか、検証済みのコピーをクラウドから取得してください。',
  'bk.verifyCloud': 'クラウド上のコピーを検証',
  'bk.cloudVerified': 'クラウド上のコピーの検証に成功しました',
  'bk.cloudFailed': 'クラウド上のコピーの検証に失敗しました',
  'bk.localReleased': 'ローカルのコピーを削除しました',
  'bk.releaseLocal': 'ローカルのコピーを削除',
  'bk.readCost':
    '操作のたびにストレージから {size} を読み取り、サイズと SHA-256 を確認します。転送料金が発生する場合があります。SFTP では一時ファイル用のディスク容量も必要です。',
  'bk.releaseConfirm':
    '両方のコピーを再検証します。両方とも検証に成功した場合はローカルファイル {name} を削除し、クラウド上のコピーと記録を残します。',
  'bk.removeLastCloud':
    'ローカルファイルがありません。クラウドストレージから {name} を削除して記録も消すと、このパネルから復元できるコピーがなくなります。',
  'bk.upgradeImage':
    '現在のプロジェクトとマウントデータをバックアップしてから、元のイメージ {image} を使ってコンテナを再作成します。',
  'bk.restoreStorage':
    '新しい Docker ボリュームまたはプロジェクト内のディレクトリにデータを復元します。Compose は新しいマウントを使用します。元のボリュームと外部ディレクトリは保持されます。',
  'bk.appRestore': '他の書き込みを一時停止してください。復元後はアプリを手動で起動してください。',
  'bk.manualName': '手動で入力',
  'bk.keepAgents': '現在のエージェント登録を保持',
  'bk.keepHint':
    '既定ではすべてのエージェント登録が解除されます。保持できるのは、登録情報が一致し、ローカルの認証情報を検証できたノードのみです。復元後のパネル管理者はそれらのノードを操作できるようになります。',
  'bk.profile': 'データベース接続設定',
  'bk.single': 'データベース名',
  'bk.byName': '単一データベース',
  'bk.instance': 'インスタンス全体（単一ファイル）',
  'bk.instanceHint':
    'この接続のすべてのデータベースを 1 つのアーカイブにまとめます。復元するとインスタンス全体に影響します。',
  'bk.listDatabases': 'データベース一覧を取得',
  'bk.planChanged':
    'バックアップまたは対象が変更されました。一覧を更新してから再試行してください。',
  'bk.recreateTitle': '{name} を再作成してデータを復元しますか？',
  'bk.recreateDefaults':
    '保存済みの文字エンコーディングと照合順序（{settings}）を使用してデータベースを作成します。',
  'bk.instanceDestination': '復元先インスタンス',
  'bk.instanceChoose':
    '元のインスタンスが変更または削除されました。復元時に復元先を選択してください。',
  'bk.instanceAbsent':
    '利用可能な {package} インスタンスがありません。バージョン {version} 以降をインストールしてから一覧を更新してください。',
  'bk.instanceSwitch':
    '復元先が変更されました。復元後にアカウントの権限とサイトの接続設定を確認してください。既存の接続設定は変更されません。',
  'bk.instanceTotals':
    'テーブル {tables} · ビュー {views} · シーケンス {sequences} · ルーチン {routines} · トリガー {triggers} · イベント {events}',
  'bk.instanceOlder':
    '復元先のバージョンがバックアップ元より古いため、同じバージョンまたはそれ以降を選択してください。',
  'bk.instanceCase':
    'テーブル名の大文字と小文字の扱いが異なります。バックアップ元と lower_case_table_names の設定が同じインスタンスを選択してください。',
  'bk.instanceGone':
    'このインスタンスにデータベース {name} が見つかりません。一覧を更新するか、すべてのデータベースを表示してください。',
  'bk.instanceCheck': 'データベースのオブジェクト数を種類別に確認中',
  'bk.instanceChecked': 'すべての種類でオブジェクト数が一致しました',
  'bk.instanceFetch':
    'タスクは {storage} からバックアップを取得して検証し、ローカルにコピーを保持します。',
  'bk.instanceAlternate': '新しい名前を使用',
  'bk.instanceOriginal': '元の名前を使用',
  'bk.instanceOccupied':
    '復元先にオブジェクトが存在します。データの上書きを避けるため、新規または空のデータベースを選択してください。',
  'bk.instanceSettings':
    '復元先の設定は {current}、バックアップの設定は {archived} です。新しいデータベースを選択してください。',
  'bk.instanceEmpty': '既存の空のデータベース {name} にバックアップを復元します。',
  'bk.instanceCreate': 'タスクは {name} を作成し、そこにバックアップを復元します。',
  'bk.restoreInstanceHint':
    '信頼できるバックアップのみ復元してください。事前に外部からの書き込みを一時停止し、復元後にアカウントの権限を確認してください。タスクが失敗した場合は確認用に復元先を残します。',
  'bk.instanceFetchRestore': '取得して復元',
  'bk.recreateHint':
    '元のデータベースが存在しないか、このアカウントからは参照できません。同名のデータベースがある場合は作成を中止します。インポートが失敗した場合は確認用に新しいデータベースを残します。復元後にアカウントの権限を確認してください。',
  'bk.differentDefaults':
    '現在の設定（{current}）とバックアップの設定（{archived}）が異なります。インポート後も現在の設定を維持します。',
  'bk.recreate': '再作成して復元',
  'bk.verifying': 'バックアップファイルを検証中',
  'bk.safeguard': '復元前のバックアップを作成中',
  'bk.recreating': 'データベースを再作成中',
  'bk.importing': 'データをインポート中',
  'bk.recreated': 'データベースを再作成しました',
  'bk.restoreSingle':
    'このデータベースのみ復元します。既存のオブジェクトが置き換わる可能性があります。事前にローカルに退避用のコピーを作成します。書き込みを停止し、確認のためデータベース名を入力してください。',
  'bk.storage': 'クラウドのアップロード先',
  'bk.localOnly': 'ローカルのみ',
  'bk.addStorage': '保存先を追加',
  'bk.editStorage': 'リモートストレージを編集',
  'bk.storageSaved': 'リモートストレージを保存しました',
  'bk.keepSecret': '空欄の場合は現在の認証情報を保持',
  'bk.storageUsage': 'スケジュール {schedules} 件 · バックアップ {copies} 件',
  'bk.storageLinked':
    'スケジュール {schedules} 件とバックアップ {copies} 件が使用中です。認証情報は更新できます。保存先を変更するには新しいストレージを追加してください。',
  'bk.deleteStorage': 'リモートストレージ「{name}」を削除しますか？',
  'bk.sftpKeyPath': '秘密鍵ファイルのパス（任意）',
  'bk.sftpKeyPem': 'または OpenSSH 秘密鍵を貼り付ける',
  'bk.virtualHost': 'バケットのサブドメインを使用',
  'bk.storageType': 'プロトコル',
  'bk.endpoint': 'エンドポイント / ホスト',
  'bk.region': 'リージョン',
  'bk.bucket': 'バケット',
  'bk.prefix': 'リモートパスのプレフィックス',
  'bk.testTarget': '接続をテスト',
  'bk.testOk': '保存先に接続できました',
  'bk.restore': '復元',
  'bk.restoreDatabase':
    'この接続設定のすべてのデータベースをインポートします。事前にローカルに退避用のバックアップを作成します。中断すると一部の変更のみが残り、手動での復旧が必要になる場合があります。確認のため接続設定名を入力してください。',
  'bk.removeCopies':
    '{name} の記録、リモートのコピー、ローカルのオブジェクトファイルを削除します。パネルのスナップショットは別途管理されます。',
  'bk.remoteOnly': 'クラウドのみ',
  'bk.missing': 'ファイルなし',
  'bk.protected': '退避用コピーを保護中',
  'bk.applying': '復元中',
  'bk.interrupted': '復元が中断されました',
  'bk.restoreFailed': '復元に失敗しました',
  'bk.recovered': '退避用コピーを復元しました',
  'bk.safety': '退避用コピー #{id}',
  'bk.recover': '退避用コピーを復元',
  'bk.recoverHint':
    '{name} の現在のデータを退避用コピー #{id} で置き換えます。書き込みが停止していることを確認してください。',
  'bk.retrieve': '取得',
  'bk.retrieved': 'クラウド上のコピーを取得して検証しました。',
  'bk.restoreTitle': 'バックアップから {name} を復元しますか？',
  'bk.restoreDesc':
    '先に SHA-256 で整合性を検証してから、対象のディレクトリまたはデータベースに復元します。',
  'bk.restored': 'バックアップを復元しました',
  'bk.sftpPort': 'SSH ポート',
} satisfies Messages<typeof source>;

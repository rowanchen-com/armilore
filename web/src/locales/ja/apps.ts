import type { Messages } from '../types';
import type source from '../zh-CN/apps';

export default {
  'apps.runtimeOptions': 'バージョン管理',
  'apps.runtimeChanged':
    '選択したインスタンスを特定できません。インストール済みの一覧を更新してから再試行してください。',
  'apps.rebuildScope':
    '再構築すると現在のバージョンのプログラムが置き換わり、サービスが中断します。サイトの使用バージョンを切り替える場合は元のインスタンスを残せます。',
  'apps.chooseRuntime': '切り替え先のバージョンを選択',
  'apps.noRuntime': '他のバージョンがありません。先にアプリストアを同期してください。',
  'apps.switchScope':
    '現在のバージョンを {count} 件のサイトが使用しています。別のバージョンを選ぶと、拡張機能を確認してサイトごとに切り替えられます。',
  'apps.runtimeStopped':
    '切り替え先の FPM ソケットを利用できません。該当バージョンを起動してから一覧を更新してください。',
  'apps.moduleReportEmpty': '読み込み済みの拡張機能を取得できませんでした。',
  'apps.moduleReportFailed': '拡張機能を照合できません。',
  'apps.missingModules': '切り替え先に不足している拡張機能：{modules}',
  'apps.modulesMatch':
    '現在読み込まれている {count} 件の拡張機能は、切り替え先でもすべて読み込まれています。',
  'apps.reviewModules':
    'サイトの依存関係を確認し、拡張機能の不足によりサイトが正常に動作しない可能性があることを理解しました。',
  'apps.parallelInstall':
    '新しいバージョンは別途インストールされます。引き続き利用できるビルドオプションと拡張機能は選択済みになります。設定ファイルはコピーされません。インストール後にここで確認し、サイトを切り替えてください。',
  'apps.noBoundSites': '現在のバージョンを使用するサイトはありません。',
  'apps.confirmSwitch':
    '{count} 件のサイトを {from} から {to} に切り替えます。サイトごとに設定を検証し、再読み込みします。元のバージョンは保持されるため、切り替え後も元に戻せます。',
  'apps.templates': 'テンプレートを選択',
  'apps.templateScope':
    '同じホスト上の {app} の各バージョンでこの選択内容を再利用できます。テンプレートの適用で変わるのはチェック項目のみです。',
  'apps.saveChoices': '新しいテンプレートとして保存',
  'apps.chooseFirst': '保存する項目を選択してください。',
  'apps.useCurrentChoices': '現在の選択内容でテンプレートを上書き',
  'apps.templateConflict':
    'テンプレートが変更されたか、名前が重複しているか、上限の 64 件に達しています。一覧を確認してください。',
  'apps.templateUnavailable': '一覧にない項目が含まれるため、そのまま適用できません。',
  'apps.applySelection': '適用',
  'apps.deleteTemplateHint':
    'テンプレートのみ削除します。インストール済みのアプリやモジュールに影響はありません。',
  'apps.allModules': 'すべての拡張機能',
  'apps.skippedExtensions':
    '読み込み済みの拡張機能 {count} 件はスキップし、現在のバージョンを維持しました。',
  'apps.addBuildModules': 'ビルドに追加するモジュール：{items}',
  'apps.removeBuildModules':
    'ビルド対象から {items} を削除します。これらのモジュールに依存するサービスが起動できなくなる可能性があります。',
  'apps.buildModulesChanged':
    'ビルド対象のモジュールが変更されました。インスタンスの情報を更新してから再度確認してください。',
  'apps.checkExtension': '先にこの拡張機能が {version} に対応していることを確認してください。',
  'apps.notPreselected': '次の拡張機能は手動での確認が必要なため、自動選択されていません：{items}',
  'apps.installMissing': '{version} に拡張機能を追加',
  'apps.extensionScope':
    '{version} にのみインストールします。インストール後に拡張機能を再確認します。サイトは引き続き元のバージョンを使用します。',
  'apps.snap.title': '設定履歴',
  'apps.snap.create': '現在の設定を保存',
  'apps.snap.scope':
    '設定のみ保存します。サイトのファイルとデータベースの内容は含まれません。編集または再設定前のスナップショットを直近 20 件まで自動で保持します。',
  'apps.snap.unavailable': '{count} 件の記録を読み込めないか、このインスタンスと一致しません。',
  'apps.snap.manual': '手動保存',
  'apps.snap.upgrade': 'アップグレード前',
  'apps.snap.reconfigure': '再設定前',
  'apps.snap.restore': '復元前',
  'apps.snap.edit': '変更前',
  'apps.snap.compare': '差分を表示',
  'apps.snap.apply': '設定を復元',
  'apps.snap.confirm':
    '現在の設定を保存してから、このアプリの保存ルールに従ってスナップショットから設定ファイルを復元します。アプリのデータは復元しません。',
  'apps.snap.useDraft': '下書きに読み込む',
  'apps.snap.draftConfirm':
    '未保存の下書きが上書きされます。パラメーターを確認し、「保存して再構築」をクリックすると反映されます。',
  'apps.snap.draftNote':
    '保存済みのパラメーターと Compose YAML を読み込みます。再構築時にパラメーターから .env とオーバーライドファイルを再生成します。これらのファイルへの手動編集とボリューム内のデータは復元されません。',
  'apps.snap.list': '履歴に戻る',
  'apps.snap.layout':
    '設定ファイルまたはパラメーターの構造が変更されたため、差分の確認のみ可能です。',
  'apps.snap.version': 'バージョンが異なり、互換性を確認できないため、差分の確認のみ可能です。',
  'apps.snap.stale': '設定が更新されました。アプリの設定を開き直して比較してください。',
  'apps.snap.noRevision': '現在の設定を読み込めないため、再構築できません。',
  'apps.snap.delete': 'この設定スナップショットを削除しますか？',
  'apps.snap.direction':
    '現在の設定 → スナップショットの内容（パスワードが含まれる可能性があります）',
  'apps.snap.reveal': '内容を表示',
  'apps.snap.hide': '内容を隠す',
  'apps.snap.same': '現在の設定はスナップショットと一致しています。',
  'apps.storeSettings.uninstallDeleteBackup':
    'アンインストール時に設定スナップショットの削除を既定で選択',
  'apps.storeSettings.uninstallDeleteBackupDesc':
    'アンインストール時に選択を解除できます。削除対象はこのインスタンスの設定スナップショットのみです。サイト、データベース、データボリュームのバックアップは保持されます。',
  'apps.snap.purge': 'このインスタンスの設定スナップショット {count} 件（{size}）を削除',
  'apps.snap.purgeHint':
    '手動保存した設定やアップグレード前の設定も対象です。削除後は復元できません。その他のバックアップは残ります。',
  'apps.snap.keepHint':
    '設定スナップショットは保持されます。「バックアップと復元 → アプリ設定」で管理できます。',
  'apps.snap.tab': 'アプリ設定',
  'apps.snap.filter': 'インスタンス名、ID、バージョンで検索',
  'apps.snap.library':
    'アンインストール後に残したスナップショットをダウンロードできます。使用中のインスタンスではアプリ設定から比較や復元を行えます。',
  'apps.snap.secrets':
    '圧縮した JSON ファイルには元の設定内容が含まれます。パスワードや鍵が含まれる可能性があるため、安全な場所に保管してください。',
  'apps.initialFields':
    '次の項目は初期化時にのみ使用します。再構築時は元の値を維持します。{fields}',
  'apps.composeChanged':
    'ディスク上の Compose ファイルとパネルの記録が異なります。エディターにはディスク上の内容を読み込みました。カスタム編集をオフにするとインストール用テンプレートに戻ります。',
  'apps.beforeUpgrade': 'アップグレード前のバックアップ',
  'apps.skipArchive': 'バックアップしない',
  'apps.backupConfigOnly': '設定のみ保存',
  'apps.backupProject': '停止してアプリとマウントデータをバックアップ',
  'apps.checkDirectory': 'マウントと空き容量を確認中…',
  'apps.archiveRunning':
    'コンテナを停止し、バックアップ完了後にアップグレードします。バックアップに失敗した場合はアップグレードを取りやめ、元のコンテナの起動を試みます。',
  'apps.archiveStopped':
    'コンテナは停止中です。バックアップに失敗した場合は停止状態を維持します。アップグレードに成功すると起動します。',
  'apps.stoppingForBackup': 'コンテナを停止し、アプリの書き込み完了を待っています',
  'apps.archivingProject': 'アプリディレクトリと設定を圧縮中',
  'apps.projectBackupReady': 'アップグレード前のバックアップが完了しました',
  'apps.archiveSpace':
    '他の書き込みを一時停止してください。アーカイブ作成時に、バックアップ先に一時ファイルと完成したアーカイブを同時に保存できるか確認します。',
  'apps.archiveScope':
    'プロジェクトディレクトリ、設定、一覧のマウントをバックアップします。コンテナの書き込み可能レイヤーは含まれません。元のイメージはローカルに残ります。復元時は先にロールバックし、停止したままバックアップ履歴からデータを復元してください。',
  'apps.keepStopped': 'ロールバック後もコンテナを停止したままにする',
  'apps.stoppedRollbackHint':
    'イメージと設定のみ元に戻します。データの復元が必要な場合はバックアップ履歴から復元し、内容を確認してから手動でコンテナを起動してください。',
  'apps.startRollbackHint':
    'サービスが一時的に中断します。データは元に戻らず、旧イメージが現在のデータを使って起動します。事前にデータの互換性を確認してください。',
  'apps.upgradeBackupHint':
    'アップグレード後に比較できるよう、現在の設定を保存します。データベースとサイトのコンテンツは別途バックアップしてください。',
  'apps.storeSettings.upgradeBackupDesc':
    'アップグレード前に設定スナップショットを保存します。アプリ設定で比較し、互換性があれば復元できます。',
  'apps.snap.files': '{count} ファイル',
  'apps.snap.onlySaved': 'スナップショットにのみ存在（パスワードが含まれる可能性があります）',
  'apps.snap.onlyLive': '現在の設定にのみ存在（パスワードが含まれる可能性があります）',
  'apps.storeSettings.upgradeDeleteImageDesc':
    'イメージのダイジェストが記録されている場合にのみ古いタグを削除します。ロールバック時に再ダウンロードが必要になることがあります。',
  'apps.recoveryInProgress':
    '操作前のデプロイを復元しています。結果が表示されるまでお待ちください。',
  'apps.recoveryStopped':
    '元のイメージと設定を復元しました。コンテナは停止中です。新しいバージョンでデータが変更された可能性があります。バックアップ履歴を確認し、必要に応じてデータを復元してから手動で起動してください。',
  'apps.recoveryRestored': '今回の変更は反映されませんでした。操作前のデプロイに戻しました。',
  'apps.recoveryUnconfirmed':
    '復元に成功したことを確認できませんでした。サービス、設定、データを確認してから再試行してください。',
  'apps.rollbackAction': '前回のデプロイ',
  'apps.rollbackTarget': 'コンテナ {name}・テンプレート {version}・イメージ {tag}（{image}）',
  'apps.rollbackNone': '検証可能な前回のデプロイはありません。',
  'apps.rollbackLocal': '元のイメージがローカルに見つかりました。',
  'apps.rollbackPull':
    '元のイメージがローカルにないため、ダイジェストを指定してダウンロードし、イメージ ID を確認します。',
  'apps.rollbackMissing':
    '元のイメージは削除されており、利用可能なリポジトリダイジェストもないため、ロールバックできません。',
  'apps.rollbackScope':
    '元のイメージと設定でコンテナを再構築します。サービスが一時的に中断します。マウントデータとデータベースの内容は元に戻りません。先にバックアップしてください。',
  'apps.managedImage':
    '現在のイメージは {tag} です。バージョンの切り替えには「アップグレード」を使用してください。',
  'apps.rollbackMigration':
    '前回のデプロイのバージョンは許可された範囲外です。データを別途移行または復元してからバージョンを切り替えてください。',
  'apps.rebuildImage': 'イメージタグ',
  'apps.rebuildExternal':
    'パネル外で Compose ファイルが変更されました。先に設定で内容を確認して保存してください。',
  'apps.rebuildUnavailable':
    'コンテナの状態が {state} のため、現在は再構築できません。コンテナの復旧後に一覧を更新してください。',
  'apps.rebuildMissing':
    '元のコンテナがありません。ディスク上の Compose 設定でコンテナを作成し直して起動します。削除済みのデータは再構築では復元できません。',
  'apps.rebuildStopped':
    'コンテナは停止中です。再構築後に起動します。マウント先のディレクトリは残りますが、マウント外のコンテナ内の変更は失われます。',
  'apps.rebuildRunning':
    '再構築中はサービスが一時的に中断します。マウント先のディレクトリは残りますが、マウント外のコンテナ内の変更は失われます。',
  'apps.rebuildPinned':
    'ロールバック時に固定したローカルイメージを引き続き使用します。イメージを変更する場合は「アップグレード」を使用してください。',
  'apps.rebuildPull':
    '同じタグのイメージをレジストリから再取得します。内容が変わる可能性があるため、アプリのデータを先にバックアップしてください。',
  'apps.rebuildLocalTag':
    'このタグに対応するローカルイメージを使用します。ローカルにない場合はイメージの取得を選択してください。',
  'apps.rebuildLocal':
    'イメージ ID で現在のイメージを再利用します。レジストリからはダウンロードしません。',
  'apps.selectionCount': '{count} 件選択中',
  'apps.clearSelection': 'すべて解除',
  'apps.editPackages': '拡張パッケージとバージョンを編集',
  'apps.packageHelp': '複数のパッケージ名はカンマで区切ってください。',
  'apps.fixedModules':
    'クイックインストールでは標準モジュールを使用します。選択したビルドオプションはソースからビルドする場合のみ適用されます。',
  'apps.recommended': '推奨',
  'apps.versionInUse':
    'このバージョンは既にインストールされています。別のバージョンを選択するか、インストール済みの一覧から再構築してください。',
  'apps.trySource': '対応するパッケージがない場合にソースから自動でビルド',
  'apps.quickHelp': 'OS とバージョンに合ったビルド済みパッケージをダウンロードします。',
  'apps.compileHelp': 'このサーバー上でビルドするため、時間がかかります。',
  'apps.deploy.prebuilt': 'クイックインストール',
  'apps.deploy.source': 'ソースからビルド',
  'apps.all': 'すべてのアプリ',
  'apps.installed': 'インストール済み',
  'apps.nativeTab': 'ネイティブ・ランタイム',
  'apps.containerTab': 'コンテナアプリ',
  'apps.settingsTab': 'ストア設定',
  'apps.sortMode': '並べ替えモード',
  'apps.sortDone': '順序を確定',
  'apps.sortCancel': '並べ替えをキャンセル',
  'apps.sortHint':
    'アプリのカードをドラッグするか矢印ボタンで並べ替え、完了したら順序を確定してください。',
  'apps.pinHome': 'ホームに表示',
  'apps.install': 'インストール',
  'apps.installNew': '新規インスタンス',
  'apps.installedCount': '{count} 件インストール済み',
  'apps.singleInstanceInstalledHint':
    'このアプリは 1 インスタンスのみインストールできます。「インストール済み」から管理してください。',
  'apps.manage': '管理',
  'apps.settings': '設定',
  'apps.params': 'パラメーター',
  'apps.detail': '詳細',
  'apps.upgrade': 'アップグレード',
  'apps.rollback': 'ロールバック',
  'apps.uninstall': 'アンインストール',
  'apps.rebuild': '再構築',
  'apps.start': '起動',
  'apps.stop': '停止',
  'apps.restart': '再起動',
  'apps.reload': '再読み込み',
  'apps.refresh': '状態を更新',
  'apps.syncStore': 'ストアを同期',
  'apps.syncLocal': 'ローカルカタログを更新',
  'apps.syncTaskTitle': 'アプリストアを同期',
  'apps.searchPlaceholder': 'アプリ名またはカテゴリで検索…',
  'apps.actionRun': '実行',
  'apps.actionRunning': '実行中…',
  'apps.actionQueued': 'タスクを登録しました。バックグラウンドで実行しています。',
  'apps.actionFailed': '操作に失敗しました。タスクログを確認してください。',
  'apps.actionSuccess': '操作が完了しました',
  'apps.adminOnly': '管理者のみ操作できます',
  'apps.requiredFields': '必須項目を入力してください：{fields}',
  'apps.confirmTitle': '{app} を{action}しますか？',
  'apps.confirmDestructive':
    '稼働中のサービスに影響する可能性があります。内容を確認してから続行してください。',
  'apps.group.cert': '証明書ツール',
  'apps.group.container': 'コンテナ',
  'apps.group.database': 'データベース',
  'apps.group.runtime': 'ランタイム',
  'apps.group.system': 'システムツール',
  'apps.group.web': 'Web サービス',
  'apps.installModalTitle': 'インストール・{app}',
  'apps.paramsModalTitle': 'パラメーター設定・{app}',
  'apps.detailModalTitle': 'アプリの詳細・{app}',
  'apps.upgradeModalTitle': 'アップグレード・{app}',
  'apps.uninstallModalTitle': 'アンインストール・{app}',
  'apps.startInstall': 'インストールを確定',
  'apps.installing': 'インストール中…',
  'apps.deploy.standalone': 'ネイティブインストール',
  'apps.deploy.container': 'コンテナにデプロイ',
  'apps.instanceName': '名前',
  'apps.instanceNamePlaceholder': 'アプリインスタンスの識別子（英数字、ハイフン）',
  'apps.multipleVersions': '複数のバージョン',
  'apps.unknownVersion': 'バージョン不明',
  'apps.version': 'バージョン',
  'apps.generatePassword': 'ランダム生成',
  'apps.mounts': 'データ・設定ディレクトリ',
  'apps.requires': '前提条件：{items}',
  'apps.requiresMissing':
    'このアプリには {items} が必要です。先にインストールして起動してください。',
  'apps.goInstallDep': 'インストール画面へ',
  'apps.conflicts': '同時にネイティブインストールできないアプリ：{items}（コンテナなら併用可能）',
  'apps.conflictsInstalled':
    '{items} が既にシステムにインストールされています。ディレクトリと既定ポートが重複するため、同時にネイティブインストールできません。競合するコンポーネントをアンインストールするか、別のポートを指定してコンテナにデプロイしてください。',
  'apps.switchToContainer': 'コンテナでのデプロイに変更',
  'apps.serviceControl': 'サービス操作',
  'apps.output': '実行ログ',
  'apps.back': '戻る',
  'apps.advanced': '詳細設定',
  'apps.containerName': 'コンテナ名',
  'apps.containerNamePlaceholder': '空欄の場合は自動生成（既定値は armilore-{id}）',
  'apps.allowPort': 'ポートへの外部アクセス',
  'apps.allowPortHint':
    'オンにすると外部から公開ポートに直接アクセスできます。オフの場合は 127.0.0.1 のみで待ち受けます（Nginx リバースプロキシとの併用を推奨）。',
  'apps.specifyIP': '待ち受け IP アドレスを指定',
  'apps.specifyIPPlaceholder': '空欄なら 0.0.0.0。特定のインターフェースの IP も指定できます。',
  'apps.restartPolicy': '再起動ポリシー',
  'apps.restart.always': '常に再起動 (always)',
  'apps.restart.unlessStopped': '手動停止しない限り再起動 (unless-stopped)',
  'apps.restart.onFailure': '失敗時のみ再起動 (on-failure)',
  'apps.restart.no': '自動再起動しない (no)',
  'apps.cpuQuota': 'CPU 上限',
  'apps.cpuUnit': 'コア数',
  'apps.cpuLimitHint': '0 で無制限。このホストでは最大 {max} コアを使用できます。',
  'apps.memoryLimit': 'メモリ上限',
  'apps.memoryLimitHint': '0 で無制限。このホストでは最大 {max} {unit} を使用できます。',
  'apps.pullImage': 'イメージを取得',
  'apps.pullImageHint': 'アプリの起動前に docker compose pull を実行し、イメージを取得します。',
  'apps.editCompose': 'Compose ファイルを編集',
  'apps.editComposeHint':
    'オンにすると、今回のデプロイに使用する docker-compose.yml を直接編集できます。',
  'apps.resetCompose': 'テンプレートに戻す',
  'apps.showDiff': '変更内容を比較',
  'apps.composeDiffTitle': 'Compose ファイルの変更差分',
  'apps.catalogBusy': 'アプリストアは処理中です。しばらくしてからもう一度お試しください。',
  'apps.releaseUnavailable':
    'このアプリまたはバージョンは利用できません。アプリ一覧を更新してください。',
  'apps.updates': 'アプリの更新',
  'apps.updateChanged':
    'インスタンスまたはバージョンが変更されました。再読み込みして選択し直してください。',
  'apps.submitUpdates': '選択した項目を更新（{count}）',
  'apps.skipBackup': '設定のスナップショットは保存しません。',
  'apps.updateAvailable': '利用可能な更新（{count}）',
  'apps.selectUpdates': '一括更新できる項目を選択',
  'apps.oneUpdatePerPackage': '同じアプリで一度に更新できるのは 1 インスタンスです。',
  'apps.ignoredUpdate': '無視済み',
  'apps.showUpdate': '通知を再開',
  'apps.ignoreUpdate': 'このバージョンを無視',
  'apps.manualUpdate': '個別に更新',
  'apps.updateOptions': '更新オプション',
  'apps.updateSubmitted': '送信済みのタスク（{count}）',
  'apps.batchUpdateHint':
    'ビルド設定は引き継がれます。コンテナは新しいイメージを取得し、古いイメージも残します。設定のスナップショットにはデータが含まれません。停止してバックアップする場合は個別に更新してください。',
  'apps.templateChanged':
    'Compose テンプレートが更新されました。差分を確認し、下書きを使うか最新のテンプレートに戻してください。',
  'apps.keepComposeDraft': '下書きを使う',
  'apps.updateHistoryGone': 'タスク履歴を取得できません',
  'apps.composeUnavailable':
    'このバージョンの Compose テンプレートは変更されたか、利用できません。再読み込みしてからもう一度お試しください。',
  'apps.composeEmpty': 'docker-compose.yml を空にすることはできません',
  'apps.status.running': '稼働中',
  'apps.status.stopped': '停止中',
  'apps.status.error': '異常',
  'apps.openFolder': 'ディレクトリを開く',
  'apps.openLogs': 'ログを表示',
  'apps.openTerminal': 'ターミナルを開く',
  'apps.openWebUI': 'URL を開く',
  'apps.webUI': 'Web UI の URL',
  'apps.webUICustom': 'カスタム',
  'apps.webUIPlaceholder': '例：example.com:4224 または 192.168.1.10:4224',
  'apps.editParams': 'パラメーターを編集',
  'apps.saveAndRebuild': '保存して再構築',
  'apps.resetComposeWarn':
    '保存すると、カスタム Compose ファイルがインストール済みバージョンの既定テンプレートに置き換わり、コンテナが再構築されます。',
  'apps.reconfigureWarn':
    'パラメーターを変更して保存すると、設定が自動で更新され、アプリのサービスが再構築されて再起動します。',
  'apps.portRange': 'ポートは 1～65535 の整数で指定してください。',
  'apps.portConflict': 'サービスごとに異なるホストポートを指定してください。',
  'apps.port': 'ポート',
  'apps.installedAt': 'インストール日時',
  'apps.homepage': '公式サイト',
  'apps.requirements': '動作要件',
  'apps.panelMismatch': 'このアプリには別のバージョンのパネルが必要です。',
  'apps.platformMismatch': 'この OS とアーキテクチャに対応するパッケージがありません。',
  'apps.architectures': '対応アーキテクチャ',
  'apps.readme': '使い方',
  'apps.noReadme': 'このアプリのドキュメントはありません。',
  'apps.tab.status': 'サービスの状態',
  'apps.tab.tune': 'パフォーマンス調整',
  'apps.tab.config': '設定の編集',
  'apps.tab.extensions': '拡張機能の管理',
  'apps.recipe': '管理スクリプト',
  'apps.recipeCheck': 'ローカルストアを確認',
  'apps.recipeOriginal': '元のスクリプトに戻す',
  'apps.recipeUpdate': '管理スクリプトを更新',
  'apps.recipeHint':
    '今後の管理操作ではローカルストアのスクリプトを使用します。管理者権限で実行される場合があるため、ストアの提供元が信頼できることを確認してください。今回はスクリプトのみ切り替え、ソフトウェアの更新やサービスの再起動は行いません。',
  'apps.recipeRevertHint':
    '今後の管理操作では、インストール時または前回のアップグレード時に保存したスクリプトを使用します。ソフトウェアとデータは変更しません。',
  'apps.recipeSaved': '管理スクリプトを切り替えました',
  'apps.recipeUnavailable': '同じバージョンの互換レシピがストアにありません',
  'apps.recipeCurrent': 'ローカルストアと一致',
  'apps.recipeAvailable': '互換性のあるスクリプトの更新があります',
  'apps.recipeStoreOriginal': 'ローカルストアは元のスクリプトと一致します',
  'apps.recipeMissing': 'ローカルストアにこのパッケージがありません',
  'apps.recipeUnreadable':
    'ローカルレシピを読み取れません。ストアを同期してから再確認してください。',
  'apps.recipeDamaged':
    '現在のスクリプトを検証できないため、ファイルを比較できません。検証済みの元のスクリプトに戻せます。',
  'apps.recipeLost':
    '元のレシピを利用できません。インストール記録と一致するバックアップから復元してください。',
  'apps.recipeRepairable': '元のレシピがありません。同じ内容のローカルコピーがあります。',
  'apps.recipeRepair': '元のレシピを復元',
  'apps.recipeRepairHint':
    '不足しているコピーだけを復元します。保存前にインストール記録の SHA-256 と照合します。選択したスクリプトや実行中のサービスは変更しません。',
  'apps.recipeRepaired': '元のレシピを復元しました',
  'apps.recipeFiles': 'ファイルの変更',
  'apps.recipeAdded': '追加',
  'apps.recipeModified': '変更',
  'apps.recipeRemoved': '削除',
  'apps.tab.tools': '運用ツール',
  'apps.tab.logs': '実行ログ',
  'apps.tab.readme': '使い方',
  'apps.refreshLogs': 'ログを更新',
  'apps.clearLogs': 'ログを消去',
  'apps.upgradeTarget': '移行先のバージョン',
  'apps.upgradeBackup': 'アップグレード前に現在の設定をバックアップ',
  'apps.upgradeWarn':
    'アップグレード中はサービスが一時的に中断します。事前に重要なデータをバックアップしたことを確認してください。',
  'apps.confirmUpgrade': 'アップグレードを実行',
  'apps.uninstallForce': '強制アンインストール',
  'apps.uninstallForceHint':
    'コンテナの停止やクリーンアップ中のエラーを無視し、アプリの登録情報を強制的に削除します。',
  'apps.uninstallDeleteImage': '関連イメージを削除',
  'apps.uninstallDeleteImageHint':
    'アンインストールと同時にこのアプリのローカル Docker イメージを削除します。',
  'apps.uninstallDeleteData': '永続データのディレクトリも削除',
  'apps.uninstallDeleteDataHint':
    'データ保護のため既定ではオフです。選択すると {dir} 配下のすべてのファイルが完全に削除されます。',
  'apps.uninstallRefsWarn':
    'アンインストールするには、次の関連付けを解除するか、対象のバックアップを一時停止してください。',
  'apps.pauseBackupHint':
    '自動バックアップを一時停止します。アンインストールを取り消しても停止したままです。スケジュールから再開できます。',
  'apps.backupPaused': 'バックアップ「{name}」を一時停止しました',
  'apps.uninstallConfirmLabel':
    'アンインストールを確定するにはアプリ識別子「{name}」を入力してください',
  'apps.autoFill': '自動入力',
  'apps.confirmUninstall': 'アンインストールを実行',
  'apps.taskLogTitle': 'タスク実行ログ',
  'apps.runInBackground': 'バックグラウンドで実行',
  'apps.taskRunning': 'タスクを実行中…',
  'apps.emptyInstalled':
    'インストール済みのアプリはありません。「ネイティブ・ランタイム」または「コンテナアプリ」からインストールしてください。',
  'apps.native.processCount': 'プロセス数',
  'apps.native.readOnlyConfig':
    '現在は読み取り専用です。Linux 環境で稼働していること、インスタンスがインストール済みで編集可能な設定ファイルがあることを確認してください。',
  'apps.native.configWarning':
    'メイン設定ファイルを編集中です。構文を確認し、保存後に必要に応じてサービスを再読み込みまたは再起動して反映してください。',
  'apps.native.configChecked': '保存時に設定を検証します。失敗した場合は元のファイルに戻します。',
  'apps.native.reloadConfig': '再読み込み',
  'apps.native.saveBoth': '両方の設定を保存',
  'apps.native.savedStopped':
    '設定を検証して保存しました。サービスは停止中です。次回起動時に反映されます。',
  'apps.native.settingSource': 'ファイルに書き込む',
  'apps.native.recipeChanged':
    '編集中に管理レシピが切り替わりました。最新の構成を読み込んで、設定を確認し直してください。',
  'apps.native.overrides':
    '次のファイルで一部のパラメーターが上書きされます。該当する値は「パフォーマンス調整」で変更してください。',
  'apps.native.sourceChanged':
    'パラメーターの参照元ファイルが変更されました。最新の設定を読み込んでから編集し直してください。',
  'apps.native.saveConfig': '設定を保存',
  'apps.native.saveTune': '調整パラメーターを保存',
  'apps.native.generatePreset': '推奨設定を生成',
  'apps.native.presetApplied':
    'このホストの CPU {cpu} コア、メモリ {mem} MB に合わせて推奨設定を生成しました。内容を確認して保存すると反映されます。',
  'apps.native.scenario': '最適化の用途',
  'apps.native.extSearch': '拡張機能の名前または説明で検索…',
  'apps.native.extCore': '組み込み',
  'apps.native.extInstalled': 'インストール済み',
  'apps.native.extNotInstalled': '未インストール',
  'apps.native.extInstall': '拡張機能をインストール',
  'apps.native.extRemove': 'アンインストール',
  'apps.native.fileLog': 'アプリのログファイル',
  'apps.composeNameHint':
    '先頭は英小文字または数字とし、英小文字、数字、ハイフン、アンダースコアを使用できます。',
  'apps.native.runtimeLog': 'サービス実行ログ',
  'apps.storeSettings.title': 'アプリストア設定',
  'apps.storeSettings.desc':
    'アプリストアを同期する GitHub / Git リポジトリと、インストール、アップグレード、アンインストール時の既定の動作を設定します。',
  'apps.storeSettings.repoTitle': 'アプリストアのリポジトリと同期',
  'apps.storeSettings.repoDesc':
    'GitHub または指定した Git ミラーから最新のアプリテンプレートを取得します。ローカルのカスタムテンプレートの変更は保持されます。',
  'apps.storeSettings.repoUrl': 'Git リポジトリ URL',
  'apps.storeSettings.repoUrlPlaceholder': 'https://github.com/rowanchen-com/armilore-appstore.git',
  'apps.storeSettings.repoBranch': '対象ブランチ',
  'apps.storeSettings.catalogPath': '現在のストアディレクトリ',
  'apps.storeSettings.saveRepo': 'リポジトリ設定を保存',
  'apps.storeSettings.syncNow': 'リモートから同期',
  'apps.storeSettings.lastSync': '最終同期',
  'apps.storeSettings.nextAutoSync': '次回の自動同期',
  'apps.storeSettings.neverSynced': '未同期',
  'apps.storeSettings.autoSyncLabel': '自動同期の頻度',
  'apps.storeSettings.autoSyncManual': '手動同期のみ（イントラネット・オフライン環境に推奨）',
  'apps.storeSettings.autoSyncHours': '{hours} 時間ごと',
  'apps.storeSettings.autoSyncHoursRecommended': '{hours} 時間ごと（推奨）',
  'apps.storeSettings.autoSyncHint':
    '自動同期ではリモートに新しいコミットがある場合のみメモリキャッシュを更新します。接続できない場合は再試行間隔を段階的に延ばし、3 回連続して失敗すると自動同期を一時停止します。ローカルストアは引き続き利用できます。手動で同期するとすぐに再開します。',
  'apps.storeSettings.saved': 'ストア設定を保存しました。',
  'apps.storeSettings.statusIdle': '準備完了',
  'apps.storeSettings.statusSyncing': '同期中',
  'apps.storeSettings.statusLocal': 'ローカル一覧を更新しました',
  'apps.storeSettings.statusSuccess': '同期完了',
  'apps.storeSettings.statusDegraded': '間隔を延ばして再試行',
  'apps.storeSettings.statusPaused': '自動同期を一時停止中',
  'apps.storeSettings.statusFailed': '同期失敗',
  'apps.status.busy': 'タスクを実行中',
  'apps.status.installed': 'インストール済み',
  'apps.status.starting': '起動中',
  'apps.status.paused': '一時停止中',
  'apps.status.absent': 'インスタンスが検出されません',
  'apps.status.offlineReadOnly': '管理スクリプトがありません',
  'apps.status.checked': '最終確認 {time}',
  'apps.status.unknown': '確認待ち',
  'apps.status.offlineManaged': 'オフライン管理',
  'apps.storeSettings.install': 'インストールの既定値',
  'apps.storeSettings.upgrade': 'アップグレードの既定値',
  'apps.storeSettings.uninstall': 'アンインストールの既定値',
  'apps.storeSettings.installAllowPort':
    'コンテナアプリのインストール時に「ポートへの外部アクセス」を既定で有効にする',
  'apps.storeSettings.installAllowPortDesc':
    'オフにすると既定で 127.0.0.1 のみで待ち受けます（Nginx リバースプロキシとの併用を推奨）。',
  'apps.storeSettings.upgradeBackup': 'アップグレード前に「現在の設定をバックアップ」を既定で選択',
  'apps.storeSettings.upgradeDeleteImage': 'アップグレード後に旧バージョンのイメージを削除',
  'apps.storeSettings.uninstallDeleteImage':
    'アンインストール時にローカル Docker イメージを既定で削除',
  'apps.storeSettings.uninstallDeleteImageDesc':
    'コンテナアプリのアンインストール時に対応するローカルイメージを自動で削除します。',
} satisfies Messages<typeof source>;

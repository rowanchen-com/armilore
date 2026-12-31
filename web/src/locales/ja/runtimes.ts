import type { Messages } from '../types';
import type source from '../zh-CN/runtimes';

export default {
  'sql.searchConnections': '名前・エンジン・ホスト・ユーザーで検索',
  'sql.invalidConnectionName':
    '接続名は128バイト以内で、スラッシュ、単独の . と .. は使用できません。',
  'sql.invalidHost': 'ホスト名または IP アドレスを入力してください。ポートは別の欄で指定します。',
  'sql.invalidUsername': 'ユーザー名は128バイト以内で入力してください。',
  'sql.local': 'ローカルデータベース',
  'sql.objects': 'データベース',
  'sql.accounts': 'アカウント',
  'sql.archives': 'データベース別バックアップ',
  'sql.encoding': '文字セット',
  'sql.collation': '照合順序',
  'sql.owner': '所有者',
  'sql.access': 'アクセス権',
  'sql.expiry': '有効期限',
  'sql.tables': 'テーブル',
  'sql.create': 'データベースを作成',
  'sql.user': 'アカウントを作成',
  'sql.grant': '権限を付与',
  'sql.revoke': '権限を取り消す',
  'sql.password': 'パスワードを変更',
  'sql.dump': 'バックアップ',
  'sql.restore': 'データベースを復元',
  'sql.exists': 'この名前は使用されています。別のデータベース名を指定してください。',
  'sql.drop': 'バックアップして削除',
  'sql.database': 'データベース名',
  'sql.emptyTarget':
    '作成済みの空のデータベースにのみ復元できます。信頼できるバックアップであることを確認してください。',
  'sql.dropHint':
    'このデータベースのバックアップを作成してから削除します。削除すると、このデータベースを利用するサービスが中断されます。',
  'sql.noInstance': 'ローカル SQL インスタンスはありません',
  'sql.linuxOnly':
    '現在の開発環境は Linux 以外の OS で動作しています。ローカル SQL インスタンスの一覧、アカウント管理、バックアップ管理は、Linux サーバーへのデプロイ後に自動で有効になります。',
  'sql.passwordRule': '12～100 文字。英数字と _!@%+=.:- が使用できます。',
  'sql.nameRule': '先頭は小文字の英字とし、英小文字、数字、アンダースコアのみを使用してください。',
  'sql.editProfile': '接続を編集',
  'sql.keepPassword':
    '空欄にすると現在のパスワードを維持します。接続先を変更した場合は再入力してください。',
  'sql.clear': '保存済みパスワードを削除',
  'sql.profileOnly':
    'テストでは、現在のアカウントで読み取り専用クエリまたは PING を実行します。保存時に更新するのはパネルの接続情報のみです。',
  'sql.testConnection': '接続テスト',
  'sql.reachable': '確認済み',
  'sql.unreachable': '確認失敗',
  'sql.testSuccess': '接続を確認しました（{ms} ms）',
  'sql.testFailed': '接続に失敗しました：{error}',
  'sql.timeout': 'タスクはまだ実行中の可能性があります。タスク画面で結果を確認してください。',
  'sql.selectTarget': 'データベースを選択してください',
  'sql.syncHost': 'ホストから同期',
  'sql.localHost': 'ローカルのみ',
  'sql.sourceIp': '指定 IP',
  'sql.source': 'データベースインスタンス',
  'sql.unmanaged': 'この名前はアプリパッケージでサポートされていない形式のため、表示のみ可能です。',
  'runtime.dbProfiles': 'リモートデータベース',
  'runtime.addConnection': '接続を追加',
  'runtime.engine': 'エンジン',
  'runtime.address': 'アドレス',
  'runtime.username': 'ユーザー名',
  'runtime.password': 'パスワード',
  'runtime.addRemoteDb': 'リモートデータベースを追加',
  'runtime.connectionName': '接続名',
  'runtime.deleteProfileTitle': '接続「{name}」を削除しますか？',
  'runtime.deleteProfileDesc':
    'パネルに保存された接続設定のみ削除します。データベース自体には影響しません。',
  'project.checking': 'プロジェクトを保存中…',
  'project.create': 'プロジェクトを作成',
  'project.destination': '公開先',
  'project.dynamic': '動的ユーザー',
  'project.empty': 'ローカル HTTP サービスを追加して、稼働状況を確認し、ドメインを割り当てます。',
  'project.endpoint': '接続先とサイト',
  'project.endpointHint':
    'アプリはこのアドレスで待ち受けます。起動時に指定のパスが HTTP 2xx を返すと準備完了です。',
  'project.portBusy': 'このポートは使用中です。空いているローカルポートを選択してください。',
  'project.executable':
    '起動プログラムが見つからないか、通常のファイルではありません。絶対パスを確認してください。',
  'project.permission': 'ファイルを実行できません。実行権限を確認してください。',
  'project.separateDir': '新旧のディレクトリは別々にし、入れ子にしないでください。',
  'project.oldCommand': '起動コマンドが前のバージョンを参照しています。',
  'project.invalidUser': 'root 以外の既存ユーザーを指定するか、空欄にしてください。',
  'project.health': 'ヘルスチェック',
  'project.impact': '以下のサイトへのリクエストが中断されます。',
  'project.linked':
    'ポートの変更やプロジェクトの削除を行う前に、プロキシの転送先を変更するか、関連サイトを削除してください。',
  'project.path': 'ヘルスチェックのパス',
  'project.port': 'ローカルポート',
  'project.publish': 'サイトを公開',
  'project.return': 'このプロジェクトに戻す',
  'project.switch': 'プロジェクトを切り替え',
  'project.detach':
    '手動設定や転送先の変更で「{name}」との関連付けが解除されます。プロジェクトは引き続き稼働します。',
  'project.switchHint':
    '主な転送先のみを切り替えます。証明書とその他のルールを維持し、切り戻せるよう元のプロジェクトも稼働を続けます。',
  'project.userHint':
    '空欄にすると専用の動的ユーザーを使用します。既存の root 以外のユーザーも指定できます。永続データは STATE_DIRECTORY に保存できます。',
  'project.prepare': '新バージョンを準備',
  'project.prepareHint':
    '別のディレクトリと空きポートを指定してください。新バージョンには専用のデータディレクトリが作成されます。切り替えるまでサイトは現在のプロジェクトを使用します。',
  'project.from': '作成元 {name}',
  'project.nameTaken': 'このサービス名は使用中です。',
  'project.portTaken': 'このポートは {name} が使用しています。',
  'project.restoreTo': '{name} に戻す',
  'project.startPrevious': '先に元のプロジェクトを起動してください。',
  'project.local': 'ローカルディレクトリ',
  'project.inspect': 'コミットを確認',
  'project.repoFolder': 'リポジトリ内のディレクトリ',
  'project.repoRoot': 'リポジトリのルート',
  'project.invalidFolder': 'services/api のような相対パスを入力してください。',
  'project.missingFolder': '選択したコミットにこのディレクトリはありません。',
  'project.gitLinks':
    'シンボリックリンクまたはサブモジュールがあります。準備済みのローカルディレクトリを使用してください。',
  'project.gitHint':
    'そのまま起動できる公開 HTTPS リポジトリを使用します。指定したコミットのみを取得し、依存関係のインストールやビルドは行いません。サブモジュールやシンボリックリンクを含む場合はローカルディレクトリを使用してください。',
  'project.keepFiles':
    'プロジェクトサービスを削除します。コードと実行データは保持されます。作業ディレクトリは {path} です。',
  'project.fetch': 'Git コミットを取得中',
  'project.stage': '専用ディレクトリを準備中',
  'project.ready': 'プロジェクトの準備が整いました。サイトの設定は変更されていません。',
  'project.gitChanged': 'ブランチが更新されました。コミットを再確認してください。',
  'project.gitMissing':
    'サーバーに Git をインストールするか、ローカルディレクトリを使用してください。',
  'project.gitReadFailed':
    'ブランチを読み取れません。公開 HTTPS URL、ブランチ、ネットワークを確認してください。',
  'project.gitExists':
    'ディレクトリが存在します。別の名前を選ぶか既存のローカルディレクトリを使用してください。',
  'runtime.projectHosting': 'プロジェクト管理',
} satisfies Messages<typeof source>;

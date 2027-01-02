import type { Messages } from '../types';
import type source from '../zh-CN/backups';

export default {
  'backups.scope': 'Panel snapshots',
  'backups.scopeHint': 'Protect these snapshots. They include SQLite, settings and private keys. Back up sites, databases and volumes separately.',
  'backups.trust': 'Import only trusted panel snapshots up to 1 GiB. Importing does not start a restore.',
  'backups.restartRestore': 'Restore snapshot and restart panel',
  'bk.ftpWarning': 'FTP sends passwords and backups in plain text. Prefer SFTP.',
  'bk.importApp': 'Import backup',
  'bk.manageApp': 'Application backups',
  'bk.appArchiveHint':
    'Restore a record below or upload a trusted backup of {name}. Without the original record, the instance directory name, Compose files, .env and mount layout must match this deployment. Stop the app and confirm before restoring.',
  'bk.appArchiveLimit': 'Choose a .tar.gz, .tar.zst or .zip file up to 2 GiB.',
  'bk.appArchiveReady': 'Backup #{id} is verified and ready to restore below.',
  'backups.business': 'Application database backups',
  'backups.verified': 'Snapshot verified',
  'backups.unregistered': 'No registered checksum',
  'backups.restore': 'Offline restore',
  'backups.warning':
    'Restore rolls back users and settings, clears sessions, API tokens and operator grants, and disables MCP keys and schedules. Sign in again to review permissions and jobs.',
  'backups.procedure':
    'Confirm you can access an administrator account from the snapshot. Run each line separately in an independent server terminal. Restore checks schema compatibility and backs up the current panel first.',
  'backups.fileName': 'File Name',
  'backups.size': 'Size',
  'backups.time': 'Time',
  'backups.download': 'Download Snapshot',
  'backups.deleted': 'Backup snapshot deleted',
  'backups.deleteTitle': 'Delete snapshot {name}?',
  'backups.deleteDesc': 'Permanently removes this backup file and its registered checksum.',
  'bk.pair': 'Website files and database',
  'bk.includeDatabase': 'Include linked database',
  'bk.pairHint':
    'Files are copied before the database dump. Pause writes for consistency. The archive excludes site settings and certificates stored in the panel.',
  'bk.pairMaintenance':
    'Disable the site or enable maintenance and close database sessions before restoring.',
  'bk.pairRestore':
    'Existing data will be backed up before replacing the website directory and importing into the linked database. Matching objects may be overwritten. If the import fails, the panel will try to roll back files. Check for a partial database import before resuming traffic.',
  'bk.filesRecovered': 'Files only. Check the database separately.',
  'bk.pairFiles': 'Backing up website files',
  'bk.pairSql': 'Exporting linked database',
  'bk.pairPack': 'Verifying and packing both copies',
  'bk.pairApply': 'Restoring website files and database',
  'bk.bindingChanged': 'The linked database changed or is unavailable. Select it again.',
  'bk.siteFiles': 'Site files',
  'bk.chooseSite': 'Select a website',
  'bk.filesOnly':
    'Includes the site directory only. The database and website configuration are separate.',
  'bk.databaseOnly': 'Only the linked database shown above will be backed up.',
  'bk.history': 'All backup records',
  'bk.targetHistory': 'Backups for this target',
  'bk.siteUnavailable': 'The original site or folder has changed. Direct restore is unavailable.',
  'bk.previousDomain': 'Saved as {domain}',
  'bk.selectAgain': 'Website unavailable. Select another site.',
  'bk.schedule': 'Schedule backup',
  'bk.scheduleSaved': 'Backup schedule saved. Manage it in Scheduled tasks.',
  'bk.afterDeletion':
    'File backup schedules for this site will pause. You can still download existing copies. A replacement site with the same domain cannot restore them directly.',
  'bk.tabSnapshots': 'Panel Snapshots',
  'bk.tabObjects': 'Object Backups',
  'bk.tabCloud': 'Cloud Storage',
  'bk.createObject': 'Create Backup',
  'bk.scope': 'Backup Scope',
  'bk.scopePanel': 'Panel Database',
  'bk.scopeWebsite': 'Website Directory',
  'bk.scopeDatabase': 'SQL Database',
  'bk.scopeApp': 'Application directory',
  'bk.scopeDirectory': 'Custom directory',
  'bk.previousDirectory': 'This backup is from an earlier directory at this path.',
  'bk.invalidDirectory': 'Enter an absolute path other than the root directory.',
  'bk.directoryReady': 'Source verified. Pause writes during backup.',
  'bk.directoryReplaced':
    'The path now points to a different directory. Check its contents and upload destination.',
  'bk.acceptDirectory': 'Use this directory for future backups',
  'bk.directoryExcludes': 'Exclusions',
  'bk.excludeHint':
    'One pattern per line, up to 128. Use cache/tmp relative to the source or *.log at any depth.',
  'bk.lastDirectory': 'Last restore location',
  'bk.backupDirectory': 'Back up directory',
  'bk.directoryPath': 'Source directory',
  'bk.directoryHint':
    'Includes hidden files. Use a real directory outside panel data and backups, with no nested mounts.',
  'bk.restoreDirectory': 'Restore to new directory',
  'bk.restoreParent': 'Destination parent',
  'bk.restoredName': 'New directory name',
  'bk.restoreDirectoryHint':
    'The verified archive is extracted into a new directory. The source and existing destinations remain untouched.',
  'bk.chooseApp': 'Select an installed application',
  'bk.noApps': 'No eligible applications.',
  'bk.appMissing': 'The original instance was removed. Select another instance.',
  'bk.appUnavailable':
    'The original instance was removed or its version changed. Direct restore is unavailable.',
  'bk.coldApp':
    'Stop the service before backing up its data directory. Scheduled backups also stop if the service is running.',
  'bk.liveSql': 'Back up a single database online',
  'bk.sqlUnavailable': 'The requested database instance is unavailable. Select another instance.',
  'bk.appFiles':
    'The archive contains this directory. Instance settings stay in the panel backup record. Back up external mounts, Docker volumes and databases separately.',
  'bk.appBusy': 'Stop {name} before restoring',
  'bk.appBusyHint':
    'Stop these services or containers in the service status tab, then retry the restore.\n\n{services}',
  'bk.unpacking': 'Extracting and checking the directory',
  'bk.appSettings':
    'The entire app directory and the instance settings will be restored from this backup.',
  'bk.rollbackStopped': 'Roll back without starting',
  'bk.rollbackBeforeRestore':
    'Roll back the image and settings first, then confirm data restoration.',
  'bk.externalSources': 'External data sources included · {count}',
  'bk.projectDowntime':
    'The container will stop during archiving. The panel will try to restart it before uploading.',
  'bk.remainStopped': 'The container is stopped and will stay stopped.',
  'bk.projectSchedule':
    'Each run stops the container if running and tries to restart it after archiving. Stopped containers stay stopped. Review the schedule again if the image, settings or mounts change.',
  'bk.projectScope':
    'Includes project files and listed mounts. The writable layer and image are excluded. Restore requires the original installation, image and panel backup record.',
  'bk.projectChanged':
    'The image, settings or mounts changed. I have reviewed and accept the new backup scope.',
  'bk.resuming': 'Restarting original container',
  'bk.resumed': 'Original container running',
  'bk.resumeFailed': 'Could not confirm restart. Check the service.',
  'bk.notEnoughSpace': 'Free up space on the backup disk, then refresh.',
  'bk.archiveCapacity':
    'Estimated disk space needed is {required}, including a 512 MiB reserve. Available space is {available}.',
  'bk.scopeCompose': 'Compose project',
  'bk.composeEntry': 'Backup and restore',
  'bk.pickCompose': 'Select a local project',
  'bk.noCompose': 'No managed local projects',
  'bk.composeMembers': 'Containers: {count} · Running: {running}',
  'bk.composePause':
    'Backup stops running containers and tries to restart them in dependency order after archiving. Stopped containers stay stopped.',
  'bk.composeScope':
    'Includes the project folder, .env and listed mount data, which may contain passwords. Images and writable container layers are excluded.',
  'bk.restoreCompose': 'Restore as new project',
  'bk.newCompose': 'New project name',
  'bk.composeNameHint':
    'Choose a different name starting with a lowercase letter or digit. Hyphens and underscores are allowed.',
  'bk.composeRestoreHint':
    'Data is restored into new directories and volumes. The source stays intact. Check ports, .env and external connections before starting the new project manually.',
  'bk.cloudCopies': 'Manage copies',
  'bk.localPresent': 'Local file present',
  'bk.unchecked': 'Cloud copy not verified yet',
  'bk.verifyLocal': 'Verify local copy',
  'bk.savedDigest': 'Recorded SHA-256',
  'bk.localDigest': 'Local SHA-256',
  'bk.localMismatch':
    'The file differs from the backup record. Check the local file or retrieve a verified cloud copy.',
  'bk.verifyCloud': 'Verify cloud copy',
  'bk.cloudVerified': 'Cloud check passed',
  'bk.cloudFailed': 'Cloud check failed',
  'bk.localReleased': 'Local copy released',
  'bk.releaseLocal': 'Release local copy',
  'bk.readCost':
    'Each action reads {size} from storage to check the size and SHA-256. Transfer charges may apply. SFTP also needs temporary disk space.',
  'bk.releaseConfirm':
    'Verify both copies again. If both pass, delete the local file {name} and keep the cloud copy and record.',
  'bk.removeLastCloud':
    'The local file is missing. Deleting {name} from cloud storage and removing its record will leave no copy to restore from this panel.',
  'bk.upgradeImage':
    'The panel will back up the current project and mounted data, then recreate the container using the original image {image}.',
  'bk.restoreStorage':
    'Data will be restored to new Docker volumes or directories inside the project. Compose will use the new mounts. The original volumes and external directories will be retained.',
  'bk.appRestore': 'Pause other writes. Start the app manually after restoring.',
  'bk.manualName': 'Enter manually',
  'bk.keepAgents': 'Keep current agent enrollments',
  'bk.keepHint':
    'By default, all agent enrollments are cleared. Keep only matching nodes with verified local credentials. Restored panel administrators will be able to operate those nodes.',
  'bk.profile': 'Database profile',
  'bk.single': 'Database name',
  'bk.byName': 'One database',
  'bk.instance': 'Whole instance (one file)',
  'bk.instanceHint':
    'All databases on this connection share one archive. Restoring it affects the entire instance.',
  'bk.listDatabases': 'List databases',
  'bk.planChanged': 'The backup or target changed. Refresh the list and try again.',
  'bk.recreateTitle': 'Recreate {name} and restore its data?',
  'bk.recreateDefaults':
    'The database will be created using the saved encoding and collation settings ({settings}).',
  'bk.instanceDestination': 'Destination instance',
  'bk.instanceChoose':
    'The original instance changed or was removed. Choose a destination when restoring.',
  'bk.instanceAbsent':
    'No available {package} instance. Install version {version} or later and refresh.',
  'bk.instanceSwitch':
    'The destination has changed. Check account permissions and website connections after restoring. Existing connections will stay unchanged.',
  'bk.instanceTotals':
    'Tables {tables} · Views {views} · Sequences {sequences} · Routines {routines} · Triggers {triggers} · Events {events}',
  'bk.instanceOlder':
    'The destination is older than the backup source. Choose the same version or a newer one.',
  'bk.instanceCase':
    'Table name case rules differ. Choose an instance with the same lower_case_table_names setting as the source.',
  'bk.instanceGone':
    'Database {name} was not found on this instance. Refresh or view all databases.',
  'bk.instanceCheck': 'Checking database object counts by type',
  'bk.instanceChecked': 'Object counts match for each type',
  'bk.instanceFetch':
    'The task will retrieve the backup from {storage}, verify it and keep a local copy.',
  'bk.instanceAlternate': 'Use a new name',
  'bk.instanceOriginal': 'Use original name',
  'bk.instanceOccupied':
    'The destination contains objects. Choose a new or empty database to avoid overwriting data.',
  'bk.instanceSettings':
    'The destination uses {current} and the backup uses {archived}. Choose a new database.',
  'bk.instanceEmpty': 'The backup will be restored to the existing empty database {name}.',
  'bk.instanceCreate': 'The task will create {name} and restore the backup into it.',
  'bk.restoreInstanceHint':
    'Restore trusted backups only. Pause external writes first and review account permissions afterwards. If the task fails, the destination is kept for inspection.',
  'bk.instanceFetchRestore': 'Retrieve and restore',
  'bk.recreateHint':
    'The original database is missing or hidden from this account. Creation stops if the name already exists. A failed import leaves the new database in place for inspection. Check account grants after restoring.',
  'bk.differentDefaults':
    'The current settings ({current}) differ from the backup ({archived}). Import keeps the current settings.',
  'bk.recreate': 'Recreate and restore',
  'bk.verifying': 'Verifying backup file',
  'bk.safeguard': 'Creating pre-restore backup',
  'bk.recreating': 'Recreating database',
  'bk.importing': 'Importing data',
  'bk.recreated': 'Database recreated',
  'bk.restoreSingle':
    'Restore only this database. Existing objects may be replaced. A local safety copy will be created first. Stop writes and enter the database name to confirm.',
  'bk.storage': 'Cloud Upload Target',
  'bk.localOnly': 'Local Only',
  'bk.addStorage': 'Add Storage Target',
  'bk.editStorage': 'Edit remote storage',
  'bk.storageSaved': 'Remote storage saved',
  'bk.keepSecret': 'Leave blank to keep the current credential',
  'bk.storageUsage': '{schedules} schedules · {copies} backups',
  'bk.storageLinked':
    'Used by {schedules} schedules and {copies} backups. You can rotate credentials. Add a new target to change the location.',
  'bk.deleteStorage': 'Delete remote storage “{name}”?',
  'bk.sftpKeyPath': 'Private key file path (optional)',
  'bk.sftpKeyPem': 'Or paste an OpenSSH private key',
  'bk.virtualHost': 'Use a bucket subdomain',
  'bk.storageType': 'Protocol',
  'bk.endpoint': 'Endpoint / Host',
  'bk.region': 'Region',
  'bk.bucket': 'Bucket',
  'bk.prefix': 'Remote Path Prefix',
  'bk.testTarget': 'Test Connection',
  'bk.testOk': 'Storage target reachable',
  'bk.restore': 'Restore',
  'bk.restoreDatabase':
    'This imports all databases in the profile. A local safety backup will be created first. An interrupted import can leave partial changes and require manual recovery. Enter the profile name to confirm.',
  'bk.removeCopies':
    'Delete the record, remote copy and local object file for {name}. Panel snapshots are managed separately.',
  'bk.remoteOnly': 'Cloud only',
  'bk.missing': 'File missing',
  'bk.protected': 'Safety copy protected',
  'bk.applying': 'Restoring',
  'bk.interrupted': 'Restore interrupted',
  'bk.restoreFailed': 'Restore failed',
  'bk.recovered': 'Safety copy restored',
  'bk.safety': 'Safety copy #{id}',
  'bk.recover': 'Restore safety copy',
  'bk.recoverHint':
    'Replace current data for {name} with safety copy #{id}. Confirm that writes have stopped.',
  'bk.retrieve': 'Retrieve',
  'bk.retrieved': 'Cloud copy retrieved and verified.',
  'bk.restoreTitle': 'Restore {name} from backup?',
  'bk.restoreDesc':
    'Verifies SHA-256 integrity first, then restores to the target directory or database.',
  'bk.restored': 'Backup restored successfully',
  'bk.sftpPort': 'SSH Port',
} satisfies Messages<typeof source>;

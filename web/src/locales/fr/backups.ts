import type { Messages } from '../types';
import type source from '../zh-CN/backups';

export default {
  'backups.scope': 'Instantanés du panneau',
  'backups.scopeHint': 'Protégez ces copies contenant SQLite, la configuration et les clés privées. Sauvegardez les sites, bases et volumes séparément.',
  'backups.trust': 'N’importez que des instantanés fiables de 1 Gio maximum. La restauration est séparée.',
  'backups.restartRestore': 'Restaurer et redémarrer le panneau',
  'bk.ftpWarning': 'FTP transmet les mots de passe et les sauvegardes en clair. Préférez SFTP.',
  'bk.importApp': 'Importer une sauvegarde',
  'bk.manageApp': 'Sauvegardes de l’application',
  'bk.appArchiveHint':
    'Restaurez une sauvegarde ci-dessous ou importez une archive fiable de {name}. Sans l’enregistrement d’origine, le nom du dossier de l’instance, les fichiers Compose, .env et les montages doivent correspondre au déploiement actuel. Arrêtez l’application et confirmez la restauration.',
  'bk.appArchiveLimit': 'Sélectionnez un fichier .tar.gz, .tar.zst ou .zip de 2 Gio maximum.',
  'bk.appArchiveReady':
    'La sauvegarde n° {id} a été vérifiée. Vous pouvez la restaurer ci-dessous.',
  'backups.business': 'Sauvegardes des bases applicatives',
  'backups.verified': 'Instantané vérifié',
  'backups.unregistered': 'Aucune somme de contrôle enregistrée',
  'backups.restore': 'Restauration hors ligne',
  'backups.warning':
    'La restauration rétablit les utilisateurs et paramètres, efface les sessions, jetons d’API et autorisations des opérateurs, puis désactive les clés MCP et les tâches planifiées. Reconnectez-vous pour vérifier les droits et les tâches.',
  'backups.procedure':
    'Vérifiez que vous pouvez accéder à un compte administrateur de l’instantané. Exécutez chaque ligne séparément dans un terminal indépendant sur le serveur. La restauration vérifie d’abord la compatibilité du schéma et sauvegarde l’état actuel du panneau.',
  'backups.fileName': 'Nom du fichier',
  'backups.size': 'Taille',
  'backups.time': 'Date',
  'backups.download': 'Télécharger l’instantané',
  'backups.deleted': 'Instantané de sauvegarde supprimé',
  'backups.deleteTitle': 'Supprimer l’instantané {name} ?',
  'backups.deleteDesc':
    'Supprime définitivement ce fichier de sauvegarde et sa somme de contrôle enregistrée.',
  'bk.pair': 'Fichiers du site et base de données',
  'bk.includeDatabase': 'Inclure la base associée',
  'bk.pairHint':
    'Les fichiers sont copiés avant l’exportation de la base. Suspendez les écritures pour assurer la cohérence. L’archive exclut les paramètres et certificats du site stockés dans le panneau.',
  'bk.pairMaintenance':
    'Désactivez le site ou activez la maintenance, puis fermez les sessions de la base avant la restauration.',
  'bk.pairRestore':
    'Les données existantes seront sauvegardées avant le remplacement du dossier du site et l’importation dans la base associée. Les objets correspondants pourront être écrasés. En cas d’échec, le panneau tentera de restaurer les fichiers. Vérifiez si la base a été partiellement importée avant de rétablir le trafic.',
  'bk.filesRecovered': 'Fichiers uniquement. Vérifiez la base séparément.',
  'bk.pairFiles': 'Sauvegarde des fichiers du site',
  'bk.pairSql': 'Exportation de la base associée',
  'bk.pairPack': 'Vérification et archivage des deux copies',
  'bk.pairApply': 'Restauration des fichiers du site et de la base',
  'bk.bindingChanged': 'La base associée a changé ou est indisponible. Sélectionnez-la à nouveau.',
  'bk.siteFiles': 'Fichiers du site',
  'bk.chooseSite': 'Sélectionner un site',
  'bk.filesOnly':
    'Inclut uniquement le dossier du site. La base et la configuration du site sont distinctes.',
  'bk.databaseOnly': 'Seule la base associée indiquée ci-dessus sera sauvegardée.',
  'bk.history': 'Toutes les sauvegardes',
  'bk.targetHistory': 'Sauvegardes de cette cible',
  'bk.siteUnavailable':
    'Le site ou dossier d’origine a changé. La restauration directe est indisponible.',
  'bk.previousDomain': 'Enregistré sous {domain}',
  'bk.selectAgain': 'Site indisponible. Choisissez un autre site.',
  'bk.schedule': 'Planifier la sauvegarde',
  'bk.scheduleSaved': 'Sauvegarde planifiée. Gérez-la dans Planification.',
  'bk.afterDeletion':
    'Les sauvegardes planifiées des fichiers de ce site seront suspendues. Vous pourrez encore télécharger les copies existantes. Un nouveau site utilisant le même domaine ne pourra pas les restaurer directement.',
  'bk.tabSnapshots': 'Instantanés du panneau',
  'bk.tabObjects': 'Sauvegardes par objet',
  'bk.tabCloud': 'Stockage cloud',
  'bk.createObject': 'Créer une sauvegarde',
  'bk.scope': 'Périmètre de sauvegarde',
  'bk.scopePanel': 'Base du panneau',
  'bk.scopeWebsite': 'Dossier du site',
  'bk.scopeDatabase': 'Base SQL',
  'bk.scopeApp': 'Dossier d’application',
  'bk.scopeDirectory': 'Dossier personnalisé',
  'bk.previousDirectory': 'Cette sauvegarde provient d’un ancien dossier qui occupait ce chemin.',
  'bk.invalidDirectory': 'Saisissez un chemin absolu autre que la racine.',
  'bk.directoryReady': 'Source vérifiée. Suspendez les écritures pendant la sauvegarde.',
  'bk.directoryReplaced':
    'Ce chemin pointe désormais vers un autre dossier. Vérifiez son contenu et la destination d’envoi.',
  'bk.acceptDirectory': 'Utiliser ce dossier pour les prochaines sauvegardes',
  'bk.directoryExcludes': 'Exclusions',
  'bk.excludeHint':
    'Un motif par ligne, 128 au maximum. Utilisez cache/tmp pour un chemin relatif à la source ou *.log à toute profondeur.',
  'bk.lastDirectory': 'Dernier emplacement de restauration',
  'bk.backupDirectory': 'Sauvegarder le dossier',
  'bk.directoryPath': 'Dossier source',
  'bk.directoryHint':
    'Inclut les fichiers cachés. Choisissez un dossier réel, sans montage imbriqué, hors des données et sauvegardes du panneau.',
  'bk.restoreDirectory': 'Restaurer dans un nouveau dossier',
  'bk.restoreParent': 'Dossier parent de destination',
  'bk.restoredName': 'Nom du nouveau dossier',
  'bk.restoreDirectoryHint':
    'L’archive vérifiée sera extraite dans un nouveau dossier. La source et les destinations existantes resteront intactes.',
  'bk.chooseApp': 'Choisir une application installée',
  'bk.noApps': 'Aucune application admissible.',
  'bk.appMissing': 'L’instance d’origine a été supprimée. Choisissez une autre instance.',
  'bk.appUnavailable':
    'L’instance d’origine a été supprimée ou sa version a changé. La restauration directe est indisponible.',
  'bk.coldApp':
    'Arrêtez le service avant de sauvegarder ses données. Les sauvegardes planifiées s’interrompent également si le service est actif.',
  'bk.liveSql': 'Sauvegarder une seule base à chaud',
  'bk.sqlUnavailable': 'L’instance demandée est indisponible. Choisissez une autre instance.',
  'bk.appFiles':
    'L’archive contient ce dossier. Les paramètres de l’instance restent dans la fiche de sauvegarde du panneau. Sauvegardez séparément les montages externes, volumes Docker et bases de données.',
  'bk.appBusy': 'Arrêtez {name} avant la restauration',
  'bk.appBusyHint':
    'Arrêtez ces services ou conteneurs dans l’onglet d’état du service, puis relancez la restauration.\n\n{services}',
  'bk.unpacking': 'Extraction et vérification du dossier',
  'bk.appSettings':
    'Le dossier complet de l’application et les paramètres de l’instance seront restaurés depuis cette sauvegarde.',
  'bk.rollbackStopped': 'Revenir en arrière sans démarrer',
  'bk.rollbackBeforeRestore':
    'Rétablissez d’abord l’image et les paramètres, puis confirmez la restauration des données.',
  'bk.externalSources': 'Sources externes incluses · {count}',
  'bk.projectDowntime':
    'Le conteneur sera arrêté pendant l’archivage. Le panneau tentera de le redémarrer avant l’envoi.',
  'bk.remainStopped': 'Le conteneur est arrêté et le restera.',
  'bk.projectSchedule':
    'Chaque exécution arrête le conteneur s’il est actif et tente de le redémarrer après l’archivage. Les conteneurs arrêtés le restent. Revérifiez la planification si l’image, les paramètres ou les montages changent.',
  'bk.projectScope':
    'Inclut les fichiers du projet et les montages indiqués. La couche inscriptible et l’image sont exclues. La restauration nécessite l’installation, l’image et la fiche de sauvegarde d’origine du panneau.',
  'bk.projectChanged':
    'L’image, les paramètres ou les montages ont changé. J’ai vérifié et j’accepte le nouveau périmètre de sauvegarde.',
  'bk.resuming': 'Redémarrage du conteneur d’origine',
  'bk.resumed': 'Conteneur d’origine en cours d’exécution',
  'bk.resumeFailed': 'Redémarrage non confirmé. Vérifiez le service.',
  'bk.notEnoughSpace': 'Libérez de l’espace sur le disque de sauvegarde, puis actualisez.',
  'bk.archiveCapacity':
    'Espace estimé nécessaire : {required}, dont une réserve de 512 Mio. Espace disponible : {available}.',
  'bk.scopeCompose': 'Projet Compose',
  'bk.composeEntry': 'Sauvegarde et restauration',
  'bk.pickCompose': 'Choisir un projet local',
  'bk.noCompose': 'Aucun projet local géré',
  'bk.composeMembers': 'Conteneurs : {count} · Actifs : {running}',
  'bk.composePause':
    'La sauvegarde arrête les conteneurs actifs et tente de les redémarrer dans l’ordre des dépendances après archivage. Les conteneurs arrêtés le restent.',
  'bk.composeScope':
    'Inclut le dossier du projet, .env et les données des montages indiqués, qui peuvent contenir des mots de passe. Les images et couches inscriptibles sont exclues.',
  'bk.restoreCompose': 'Restaurer comme nouveau projet',
  'bk.newCompose': 'Nom du nouveau projet',
  'bk.composeNameHint':
    'Choisissez un nom différent commençant par une minuscule ou un chiffre. Les tirets et traits de soulignement sont autorisés.',
  'bk.composeRestoreHint':
    'Les données seront restaurées dans de nouveaux dossiers et volumes. La source restera intacte. Vérifiez les ports, .env et les connexions externes avant de démarrer le projet manuellement.',
  'bk.cloudCopies': 'Gérer les copies',
  'bk.localPresent': 'Fichier local présent',
  'bk.unchecked': 'Copie cloud non vérifiée',
  'bk.verifyLocal': 'Vérifier la copie locale',
  'bk.savedDigest': 'SHA-256 enregistré',
  'bk.localDigest': 'SHA-256 local',
  'bk.localMismatch':
    'Le fichier diffère de la fiche de sauvegarde. Vérifiez le fichier local ou récupérez une copie cloud vérifiée.',
  'bk.verifyCloud': 'Vérifier la copie cloud',
  'bk.cloudVerified': 'Copie cloud vérifiée',
  'bk.cloudFailed': 'Échec de la vérification de la copie cloud',
  'bk.localReleased': 'Copie locale supprimée',
  'bk.releaseLocal': 'Libérer la copie locale',
  'bk.readCost':
    'Chaque opération lit {size} sur le stockage pour vérifier la taille et l’empreinte SHA-256. Des frais de transfert sont possibles. SFTP requiert aussi de l’espace disque temporaire.',
  'bk.releaseConfirm':
    'Revérifier les deux copies. Si les vérifications réussissent, supprimer le fichier local {name} et conserver la copie cloud et sa fiche.',
  'bk.removeLastCloud':
    'Le fichier local est absent. Supprimer {name} du cloud et sa fiche ne laissera aucune copie restaurable depuis ce panneau.',
  'bk.upgradeImage':
    'Le panneau sauvegardera le projet et les données montées actuels, puis recréera le conteneur avec l’image d’origine {image}.',
  'bk.restoreStorage':
    'Les données seront restaurées dans de nouveaux volumes Docker ou dossiers du projet. Compose utilisera les nouveaux montages. Les volumes et dossiers externes d’origine seront conservés.',
  'bk.appRestore':
    'Suspendez les autres écritures. Démarrez manuellement l’application après la restauration.',
  'bk.manualName': 'Saisir manuellement',
  'bk.keepAgents': 'Conserver les inscriptions actuelles des agents',
  'bk.keepHint':
    'Par défaut, toutes les inscriptions des agents sont effacées. Conservez uniquement les nœuds correspondants dont les identifiants locaux sont vérifiés. Les administrateurs du panneau restauré pourront gérer ces nœuds.',
  'bk.profile': 'Profil de base de données',
  'bk.single': 'Nom de la base',
  'bk.byName': 'Une base',
  'bk.instance': 'Instance entière (un fichier)',
  'bk.instanceHint':
    'Toutes les bases de cette connexion partagent une archive. Sa restauration affectera l’instance entière.',
  'bk.listDatabases': 'Lister les bases',
  'bk.planChanged': 'La sauvegarde ou la cible a changé. Actualisez la liste et réessayez.',
  'bk.recreateTitle': 'Recréer {name} et restaurer ses données ?',
  'bk.recreateDefaults':
    'La base sera créée avec les paramètres d’encodage et de classement enregistrés ({settings}).',
  'bk.instanceDestination': 'Instance de destination',
  'bk.instanceChoose':
    'L’instance d’origine a changé ou a été supprimée. Choisissez une destination lors de la restauration.',
  'bk.instanceAbsent':
    'Aucune instance {package} disponible. Installez la version {version} ou une version ultérieure et actualisez la liste.',
  'bk.instanceSwitch':
    'La destination a changé. Vérifiez les droits des comptes et les connexions des sites après la restauration. Les connexions existantes resteront inchangées.',
  'bk.instanceTotals':
    'Tables {tables} · Vues {views} · Séquences {sequences} · Routines {routines} · Déclencheurs {triggers} · Événements {events}',
  'bk.instanceOlder':
    'La destination est plus ancienne que la source de sauvegarde. Choisissez la même version ou une version plus récente.',
  'bk.instanceCase':
    'La gestion de la casse des noms de table diffère. Choisissez une instance ayant la même valeur de lower_case_table_names que la source.',
  'bk.instanceGone':
    'Base {name} introuvable sur cette instance. Actualisez ou affichez toutes les bases.',
  'bk.instanceCheck': 'Vérification du nombre d’objets par type',
  'bk.instanceChecked': 'Les nombres d’objets correspondent pour chaque type',
  'bk.instanceFetch':
    'La tâche récupérera la sauvegarde depuis {storage}, la vérifiera et en conservera une copie locale.',
  'bk.instanceAlternate': 'Utiliser un nouveau nom',
  'bk.instanceOriginal': 'Utiliser le nom d’origine',
  'bk.instanceOccupied':
    'La destination contient des objets. Choisissez une base neuve ou vide pour éviter d’écraser des données.',
  'bk.instanceSettings':
    'La destination utilise {current} et la sauvegarde {archived}. Choisissez une nouvelle base.',
  'bk.instanceEmpty': 'La sauvegarde sera restaurée dans la base vide existante {name}.',
  'bk.instanceCreate': 'La tâche créera la base {name} et y restaurera la sauvegarde.',
  'bk.restoreInstanceHint':
    'Restaurez uniquement des sauvegardes de confiance. Suspendez les écritures externes au préalable et vérifiez ensuite les droits des comptes. En cas d’échec, la destination sera conservée pour vérification.',
  'bk.instanceFetchRestore': 'Récupérer et restaurer',
  'bk.recreateHint':
    'La base d’origine est absente ou invisible pour ce compte. La création s’arrêtera si le nom existe déjà. En cas d’échec d’importation, la nouvelle base sera conservée pour vérification. Contrôlez les droits des comptes après la restauration.',
  'bk.differentDefaults':
    'Les paramètres actuels ({current}) diffèrent de ceux de la sauvegarde ({archived}). L’importation conservera les paramètres actuels.',
  'bk.recreate': 'Recréer et restaurer',
  'bk.verifying': 'Vérification du fichier de sauvegarde',
  'bk.safeguard': 'Création d’une sauvegarde avant restauration',
  'bk.recreating': 'Recréation de la base',
  'bk.importing': 'Importation des données',
  'bk.recreated': 'Base recréée',
  'bk.restoreSingle':
    'Restaurer uniquement cette base. Les objets existants pourront être remplacés. Une copie de sécurité locale sera créée au préalable. Arrêtez les écritures et saisissez le nom de la base pour confirmer.',
  'bk.storage': 'Destination cloud',
  'bk.localOnly': 'Local uniquement',
  'bk.addStorage': 'Ajouter une destination de stockage',
  'bk.editStorage': 'Modifier le stockage distant',
  'bk.storageSaved': 'Stockage distant enregistré',
  'bk.keepSecret': 'Laisser vide pour garder le secret actuel',
  'bk.storageUsage': '{schedules} planifications · {copies} sauvegardes',
  'bk.storageLinked':
    'Cet emplacement est utilisé par {schedules} planifications et {copies} sauvegardes. Vous pouvez modifier les identifiants. Pour changer d’emplacement, ajoutez une destination.',
  'bk.deleteStorage': 'Supprimer le stockage distant « {name} » ?',
  'bk.sftpKeyPath': 'Chemin du fichier de clé privée (facultatif)',
  'bk.sftpKeyPem': 'Ou collez une clé privée OpenSSH',
  'bk.virtualHost': 'Utiliser un sous-domaine du compartiment',
  'bk.storageType': 'Protocole',
  'bk.endpoint': 'Point de terminaison / hôte',
  'bk.region': 'Région',
  'bk.bucket': 'Compartiment',
  'bk.prefix': 'Préfixe du chemin distant',
  'bk.testTarget': 'Tester la connexion',
  'bk.testOk': 'Destination de stockage accessible',
  'bk.restore': 'Restaurer',
  'bk.restoreDatabase':
    'Toutes les bases du profil seront importées. Une copie de sécurité locale sera créée au préalable. Une interruption peut laisser des changements partiels et nécessiter une récupération manuelle. Saisissez le nom du profil pour confirmer.',
  'bk.removeCopies':
    'Supprimer la fiche, la copie distante et le fichier local de {name}. Les instantanés du panneau sont gérés séparément.',
  'bk.remoteOnly': 'Cloud uniquement',
  'bk.missing': 'Fichier manquant',
  'bk.protected': 'Copie de sécurité protégée',
  'bk.applying': 'Restauration',
  'bk.interrupted': 'Restauration interrompue',
  'bk.restoreFailed': 'Échec de la restauration',
  'bk.recovered': 'Copie de sécurité restaurée',
  'bk.safety': 'Copie de sécurité nº {id}',
  'bk.recover': 'Restaurer la copie de sécurité',
  'bk.recoverHint':
    'Remplacer les données actuelles de {name} par la copie de sécurité nº {id}. Confirmez l’arrêt des écritures.',
  'bk.retrieve': 'Récupérer',
  'bk.retrieved': 'Copie cloud récupérée et vérifiée.',
  'bk.restoreTitle': 'Restaurer {name} à partir d’une sauvegarde ?',
  'bk.restoreDesc':
    'Vérifie d’abord l’intégrité avec SHA-256, puis restaure la sauvegarde dans le dossier ou la base de destination.',
  'bk.restored': 'Sauvegarde restaurée',
  'bk.sftpPort': 'Port SSH',
} satisfies Messages<typeof source>;

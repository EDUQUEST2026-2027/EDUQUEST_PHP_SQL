<?php
/* =============================================================================
   OUTILS/SAUVEGARDE.PHP — EDUQUEST v3.4.0 — Sauvegarde complète de la base SQL
   -----------------------------------------------------------------------------
   Exécutable uniquement en CLI :
       php outils/sauvegarde.php            (garde les 10 dernières sauvegardes)
       php outils/sauvegarde.php --keep=20  (garde les 20 dernières)
       php outils/sauvegarde.php --dossier=quotidien --keep=14
            (sauvegarde planifiée, indépendante du déploiement : écrite dans
             storage/backups/quotidien/, avec sa propre rotation, pour ne pas
             faire disparaître les sauvegardes d'avant migration)

   SAUVEGARDE AUTOMATIQUE QUOTIDIENNE (AlwaysData, sans dépendance) :
       Administration AlwaysData > Avancé > Tâches planifiées > Ajouter
       Type « Exécuter la commande », fréquence quotidienne (ex. 03:30),
       commande : php DOSSIER_DU_SITE/outils/sauvegarde.php --dossier=quotidien --keep=14
       (DOSSIER_DU_SITE = valeur du secret GitHub DEPLOY_PATH).

   Appelé automatiquement par .github/workflows/deploy.yml AVANT chaque
   migration : si la sauvegarde échoue, la migration n'est pas lancée.

   Produit storage/backups/eduquest-AAAAMMJJ-HHMMSS.sql.gz (droits 600).
   Le dossier storage/ est interdit en HTTP (storage/.htaccess) et n'est
   jamais versionné. Le fichier contient des données personnelles : il ne
   doit pas être copié hors du serveur sans raison.

   RESTAURATION (manuelle, jamais automatique) :
       gunzip -c storage/backups/eduquest-....sql.gz | mysql -h HOTE -u USER -p BASE
   ou import du fichier décompressé dans phpMyAdmin (onglet Importer).
   ============================================================================= */

declare(strict_types=1);

if (PHP_SAPI !== 'cli') {
    http_response_code(404);
    exit;
}

require_once dirname(__DIR__) . '/includes/db.php';
require_once dirname(__DIR__) . '/includes/version.php';

require_once dirname(__DIR__) . '/includes/backup.php';

if (isset($_SERVER['argv'][0]) && realpath((string)$_SERVER['argv'][0]) === realpath(__FILE__)) {
    $keep = 10;
    $sub = '';
    foreach (array_slice($_SERVER['argv'], 1) as $arg) {
        if (preg_match('/^--keep=(\d+)$/', (string)$arg, $m)) {
            $keep = max(1, min(100, (int)$m[1]));
        } elseif (preg_match('/^--dossier=([a-z0-9_-]{1,32})$/', (string)$arg, $m)) {
            $sub = $m[1];
        } else {
            echo "  [ERR]  Option inconnue : {$arg}\n";
            exit(2);
        }
    }
    $rel = 'storage/backups' . ($sub !== '' ? '/' . $sub : '');
    echo "\n=== EDUQUEST " . EQ_VERSION . ' — Sauvegarde de la base ' . ($sub !== '' ? "({$sub})" : 'avant migration') . " ===\n\n";
    try {
        $res = eq_backup_database(eq_pdo(true), dirname(__DIR__) . '/' . $rel, $keep);
        printf(
            "  [OK]   %s (%d tables, %d lignes, %.1f Ko)\n\n",
            $rel . '/' . basename($res['file']),
            $res['tables'],
            $res['rows'],
            $res['bytes'] / 1024
        );
        exit(0);
    } catch (Throwable $e) {
        echo '  [ERR]  Sauvegarde impossible : ' . $e->getMessage() . "\n\n";
        exit(1);
    }
}

<?php
/* =============================================================================
   OUTILS/SAUVEGARDE.PHP — EDUQUEST v3.3.0 — Sauvegarde complète de la base SQL
   -----------------------------------------------------------------------------
   Exécutable uniquement en CLI :
       php outils/sauvegarde.php            (garde les 10 dernières sauvegardes)
       php outils/sauvegarde.php --keep=20  (garde les 20 dernières)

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
    foreach (array_slice($_SERVER['argv'], 1) as $arg) {
        if (preg_match('/^--keep=(\d+)$/', (string)$arg, $m)) {
            $keep = max(1, min(100, (int)$m[1]));
        }
    }
    echo "\n=== EDUQUEST " . EQ_VERSION . " — Sauvegarde de la base avant migration ===\n\n";
    try {
        $res = eq_backup_database(eq_pdo(true), dirname(__DIR__) . '/storage/backups', $keep);
        printf(
            "  [OK]   %s (%d tables, %d lignes, %.1f Ko)\n\n",
            'storage/backups/' . basename($res['file']),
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

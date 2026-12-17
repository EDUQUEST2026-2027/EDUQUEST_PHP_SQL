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

/**
 * Écrit une sauvegarde complète (structure + données) de toutes les tables de la base.
 *
 * @param PDO    $pdo  Connexion à la base
 * @param string $dir  Dossier de destination
 * @param int    $keep Nombre de sauvegardes à conserver (les plus anciennes sont supprimées)
 * @return array{file: string, tables: int, rows: int, bytes: int}
 */
function eq_backup_database(PDO $pdo, string $dir, int $keep = 10): array
{
    if (!is_dir($dir) && !@mkdir($dir, 0700, true) && !is_dir($dir)) {
        throw new RuntimeException("Impossible de créer le dossier de sauvegarde : {$dir}");
    }
    $gzip = function_exists('gzopen');
    $file = rtrim($dir, '/') . '/eduquest-' . date('Ymd-His') . ($gzip ? '.sql.gz' : '.sql');
    $tmp = $file . '.part';
    $old = umask(077);
    $fh = $gzip ? gzopen($tmp, 'wb6') : fopen($tmp, 'wb');
    umask($old);
    if (!$fh) {
        throw new RuntimeException("Impossible d'écrire {$tmp}");
    }
    $write = static function (string $s) use ($fh, $gzip): void {
        $ok = $gzip ? gzwrite($fh, $s) : fwrite($fh, $s);
        if ($ok === false || ($s !== '' && $ok === 0)) {
            throw new RuntimeException('Écriture de la sauvegarde interrompue (disque plein ?)');
        }
    };

    $tables = 0;
    $rows = 0;
    try {
        $write("-- Sauvegarde EDUQUEST " . EQ_VERSION . ' du ' . date('Y-m-d H:i:s') . "\n");
        $write("SET NAMES utf8mb4;\nSET FOREIGN_KEY_CHECKS = 0;\n\n");

        $list = $pdo->query("SHOW FULL TABLES WHERE Table_type = 'BASE TABLE'")->fetchAll(PDO::FETCH_NUM);
        foreach ($list as $t) {
            $table = (string)$t[0];
            $q = '`' . str_replace('`', '``', $table) . '`';
            $create = $pdo->query("SHOW CREATE TABLE {$q}")->fetch(PDO::FETCH_NUM);
            $write("DROP TABLE IF EXISTS {$q};\n" . $create[1] . ";\n\n");

            // Colonnes binaires écrites en hexadécimal (médias) pour rester valides quel que soit l'encodage
            $binary = [];
            foreach ($pdo->query("SHOW COLUMNS FROM {$q}")->fetchAll(PDO::FETCH_ASSOC) as $col) {
                $binary[$col['Field']] = (bool)preg_match('/blob|binary/i', (string)$col['Type']);
            }

            // Lecture en flux (non bufferisée) : les grosses tables de journaux ne chargent pas la mémoire
            $pdo->setAttribute(PDO::MYSQL_ATTR_USE_BUFFERED_QUERY, false);
            $stmt = $pdo->query("SELECT * FROM {$q}", PDO::FETCH_ASSOC);
            $batch = [];
            $cols = null;
            foreach ($stmt as $row) {
                if ($cols === null) {
                    $cols = '(' . implode(', ', array_map(static fn($c) => '`' . str_replace('`', '``', (string)$c) . '`', array_keys($row))) . ')';
                }
                $vals = [];
                foreach ($row as $c => $v) {
                    if ($v === null) {
                        $vals[] = 'NULL';
                    } elseif (!empty($binary[$c])) {
                        $vals[] = $v === '' ? "''" : '0x' . bin2hex((string)$v);
                    } else {
                        $vals[] = $pdo->quote((string)$v);
                    }
                }
                $batch[] = '(' . implode(', ', $vals) . ')';
                $rows++;
                if (count($batch) >= 200) {
                    $write("INSERT INTO {$q} {$cols} VALUES\n" . implode(",\n", $batch) . ";\n");
                    $batch = [];
                }
            }
            $stmt->closeCursor();
            $pdo->setAttribute(PDO::MYSQL_ATTR_USE_BUFFERED_QUERY, true);
            if ($batch) {
                $write("INSERT INTO {$q} {$cols} VALUES\n" . implode(",\n", $batch) . ";\n");
            }
            $write("\n");
            $tables++;
        }
        $write("SET FOREIGN_KEY_CHECKS = 1;\n-- Fin de la sauvegarde ({$tables} tables, {$rows} lignes)\n");
    } catch (Throwable $e) {
        $pdo->setAttribute(PDO::MYSQL_ATTR_USE_BUFFERED_QUERY, true);
        $gzip ? gzclose($fh) : fclose($fh);
        @unlink($tmp);
        throw $e;
    }
    $gzip ? gzclose($fh) : fclose($fh);
    if (!rename($tmp, $file)) {
        @unlink($tmp);
        throw new RuntimeException("Impossible de finaliser {$file}");
    }
    @chmod($file, 0600);

    // Rotation : on ne garde que les $keep sauvegardes les plus récentes
    $all = glob(rtrim($dir, '/') . '/eduquest-*.sql*') ?: [];
    $all = array_values(array_filter($all, static fn($f) => substr($f, -5) !== '.part'));
    rsort($all);
    foreach (array_slice($all, max(1, $keep)) as $f) {
        @unlink($f);
    }

    return ['file' => $file, 'tables' => $tables, 'rows' => $rows, 'bytes' => (int)filesize($file)];
}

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

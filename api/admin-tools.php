<?php
/**
 * API/ADMIN-TOOLS.PHP — EDUQUEST v3.3.0 — Contrôles « Qualité & système » du panneau admin
 *
 * Accès réservé aux administrateurs authentifiés (session + panneau déverrouillé + CSRF).
 *
 * Requêtes : POST JSON + CSRF
 *   - `{ action: 'coverage' }`                                   couverture de la banque SQL
 *   - `{ action: 'quality_scan', matiere?, level?, issue?, actif? }` questions à corriger
 *   - `{ action: 'quality_bulk', op: 'disable'|'enable'|'chapter'|'delete', ids[], chapitre? }`
 *   - `{ action: 'schema_report' }`                              tables hors schéma, colonnes manquantes / en trop
 *   - `{ action: 'backups_list' }`                               sauvegardes SQL complètes (storage/backups)
 *   - `{ action: 'backup_create', confirmPassword }`             sauvegarde à la demande
 *   - `{ action: 'backup_download', name, confirmPassword }`     téléchargement (flux binaire)
 *   - `{ action: 'error_log', lines? }`                          dernières lignes du journal PHP (masquées)
 *   - `{ action: 'reset_requests' }` / `{ action: 'reset_request_close', cible }`  demandes « mot de passe oublié »
 *
 * Les actions sensibles (sauvegarde, téléchargement) redemandent le mot de passe de l'admin
 * et sont tracées dans `logs_audit`.
 *
 * @package EduQuest\API
 */

declare(strict_types=1);

require __DIR__ . '/../includes/bootstrap.php';
require_once __DIR__ . '/../includes/admin-tools.php';
require_once __DIR__ . '/../includes/backup.php';

eq_api_init();

$admin = eq_current_user();
if (!$admin || !eq_is_admin($admin)) {
    eq_fail('Accès réservé aux administrateurs.', 403);
}
$adminEmail = (string)$admin['email'];

$in = eq_input();
$action = (string)($in['action'] ?? '');

/**
 * Redemande le mot de passe de l'administrateur courant avant une action sensible.
 * 5 essais / 15 min ; chaque refus est journalisé.
 *
 * @param array  $me      Administrateur courant
 * @param mixed  $password Mot de passe saisi
 * @param string $context Action protégée (pour le journal)
 */
function eq_tools_require_password(array $me, $password, string $context): void
{
    $pw = is_string($password) ? $password : '';
    if ($pw === '') {
        eq_fail('Confirmez votre mot de passe pour cette action.', 403, ['reauthRequired' => true]);
    }
    if (eq_counter_hit('eq_admin_reauth:' . (int)$me['id'], 900) > 5) {
        eq_log_audit_event((string)$me['email'], 'reauth_denied', 'Trop d\'essais (' . $context . ')');
        eq_fail('Trop d\'essais. Réessayez dans quelques minutes.', 429);
    }
    $hash = (string)eq_query('SELECT password_hash FROM joueurs WHERE id = ?', [(int)$me['id']])->fetchColumn();
    if ($hash === '' || strlen($pw) > EQ_PASSWORD_MAX_LEN || !password_verify($pw, $hash)) {
        eq_log_audit_event((string)$me['email'], 'reauth_denied', 'Mot de passe incorrect (' . $context . ')');
        eq_fail('Mot de passe incorrect.', 403, ['reauthRequired' => true]);
    }
}

switch ($action) {

    case 'coverage': {
        eq_json(['ok' => true] + eq_tools_bank_coverage());
        break;
    }

    case 'quality_scan': {
        $res = eq_tools_quality_scan([
            'matiere' => $in['matiere'] ?? '',
            'level'   => $in['level'] ?? '',
            'issue'   => $in['issue'] ?? '',
            'actif'   => isset($in['actif']) ? (string)$in['actif'] : '1',
        ], 300);
        eq_json(['ok' => true, 'labels' => eq_tools_issue_labels()] + $res);
        break;
    }

    case 'quality_bulk': {
        $op = (string)($in['op'] ?? '');
        $ids = [];
        foreach ((array)($in['ids'] ?? []) as $raw) {
            $i = (int)$raw;
            if ($i > 0) {
                $ids[$i] = $i;
            }
        }
        $ids = array_slice(array_values($ids), 0, 500);
        if (!$ids || !in_array($op, ['disable', 'enable', 'chapter', 'delete'], true)) {
            eq_fail('Sélection ou opération invalide.', 400);
        }
        $place = implode(',', array_fill(0, count($ids), '?'));
        if ($op === 'disable' || $op === 'enable') {
            $n = eq_query("UPDATE questions_bank SET actif = ?, modifie_le = NOW() WHERE id IN ({$place})", array_merge([$op === 'enable' ? 1 : 0], $ids))->rowCount();
        } elseif ($op === 'chapter') {
            $ch = eq_str_sub(trim((string)($in['chapitre'] ?? '')), 0, 150);
            if ($ch === '') {
                eq_fail('Indiquez le nouveau chapitre.', 400);
            }
            $n = eq_query("UPDATE questions_bank SET chapitre = ?, modifie_le = NOW() WHERE id IN ({$place})", array_merge([$ch], $ids))->rowCount();
        } else {
            $n = eq_query("DELETE FROM questions_bank WHERE id IN ({$place})", $ids)->rowCount();
        }
        eq_log_audit_event(
            $adminEmail,
            'questions_bulk_' . $op,
            $n . ' question(s) (' . implode(', ', array_slice($ids, 0, 15)) . (count($ids) > 15 ? '…' : '') . ')',
            'questions_bank'
        );
        eq_json(['ok' => true, 'affected' => $n]);
        break;
    }

    case 'schema_report': {
        eq_json(['ok' => true] + eq_tools_schema_report());
        break;
    }

    case 'backups_list': {
        eq_json(['ok' => true, 'backups' => eq_backup_list(), 'gzip' => function_exists('gzopen')]);
        break;
    }

    case 'backup_create': {
        eq_tools_require_password($admin, $in['confirmPassword'] ?? null, 'sauvegarde SQL');
        // Une sauvegarde à la demande par 10 minutes : évite de saturer l'hébergement
        if (eq_counter_hit('eq_backup_create', 600) > 1) {
            eq_fail('Une sauvegarde vient déjà d\'être lancée. Réessayez dans quelques minutes.', 429);
        }
        @set_time_limit(300);
        try {
            $res = eq_backup_database(eq_pdo(), eq_backup_dir(), 10);
        } catch (Throwable $e) {
            error_log('[EDUQUEST] Sauvegarde admin échouée : ' . $e->getMessage());
            eq_fail('Sauvegarde impossible : ' . $e->getMessage(), 500);
        }
        $name = basename($res['file']);
        eq_log_audit_event($adminEmail, 'backup_create', "{$name} ({$res['tables']} tables, {$res['rows']} lignes)");
        eq_json(['ok' => true, 'name' => $name, 'tables' => $res['tables'], 'rows' => $res['rows'], 'bytes' => $res['bytes']]);
        break;
    }

    case 'backup_download': {
        $name = basename((string)($in['name'] ?? ''));
        $path = eq_backup_path($name);
        if ($path === null) {
            eq_fail('Sauvegarde introuvable.', 404);
        }
        eq_tools_require_password($admin, $in['confirmPassword'] ?? null, 'téléchargement ' . $name);
        eq_log_audit_event($adminEmail, 'backup_download', $name . ' (' . (int)filesize($path) . ' octets)');
        if (function_exists('session_write_close')) {
            session_write_close();
        }
        while (ob_get_level() > 0) {
            ob_end_clean();
        }
        header('Content-Type: application/octet-stream');
        header('Content-Disposition: attachment; filename="' . $name . '"');
        header('Content-Length: ' . (int)filesize($path));
        header('Cache-Control: no-store');
        header('X-Content-Type-Options: nosniff');
        readfile($path);
        exit;
    }

    case 'error_log': {
        $lines = isset($in['lines']) ? (int)$in['lines'] : 200;
        eq_json(['ok' => true] + eq_tools_error_log_tail($lines));
        break;
    }

    case 'reset_requests': {
        // Demandes « mot de passe oublié » des 30 derniers jours, non encore traitées
        $since = date('Y-m-d H:i:s', time() - 30 * 86400);
        $reqs = eq_query(
            "SELECT id, cree_le, acteur, cible FROM logs_audit WHERE action = 'reset_request' AND cree_le >= ? ORDER BY cree_le DESC LIMIT 200",
            [$since]
        )->fetchAll();
        $done = [];
        foreach (eq_query("SELECT cible, MAX(cree_le) AS last FROM logs_audit WHERE action = 'reset_request_done' AND cree_le >= ? GROUP BY cible", [$since])->fetchAll() as $d) {
            $done[(string)$d['cible']] = (string)$d['last'];
        }
        $items = [];
        $seen = [];
        foreach ($reqs as $r) {
            $cible = (string)$r['cible'];
            if (isset($seen[$cible]) || (isset($done[$cible]) && $done[$cible] >= (string)$r['cree_le'])) {
                continue;
            }
            $seen[$cible] = true;
            $uid = (int)substr($cible, strlen('joueur:'));
            $u = eq_query('SELECT username, email, role FROM joueurs WHERE id = ?', [$uid])->fetch();
            if (!$u) {
                continue;
            }
            $items[] = ['date' => (string)$r['cree_le'], 'username' => (string)$u['username'], 'email' => (string)$u['email'], 'role' => (string)$u['role'], 'cible' => $cible];
        }
        eq_json(['ok' => true, 'items' => $items]);
        break;
    }

    case 'reset_request_close': {
        $cible = (string)($in['cible'] ?? '');
        if (!preg_match('/^joueur:\d+$/', $cible)) {
            eq_fail('Demande invalide.', 400);
        }
        eq_log_audit_sql_only($adminEmail, 'reset_request_done', 'Demande de mot de passe oublié traitée', $cible);
        eq_json(['ok' => true]);
        break;
    }

    default:
        eq_fail('Action inconnue.', 400);
}

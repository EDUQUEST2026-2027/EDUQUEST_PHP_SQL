<?php
/**
 * API/LOGS.PHP — EDUQUEST v3.4.0 — Journaux de connexion, détection brute-force & audit admin
 *
 * Accès réservé exclusivement aux administrateurs authentifiés (session + PIN validé + CSRF).
 *
 * Requêtes : POST JSON + CSRF
 *   - `{ action: 'list_auth', filters?, limit?, offset?, windowMinutes?, alertThreshold? }`
 *   - `{ action: 'list_audit', filters?, limit?, offset? }`
 *   - `{ action: 'unblock', ip?, email? }`
 *   - `{ action: 'purge', days? }`
 *   - `{ action: 'retention_preview' }` / `{ action: 'retention_run' }` : durées de conservation réglées dans l'admin (lot 6)
 *   - `{ action: 'export_csv', kind: 'auth' | 'audit', filters?, limit? }`
 *   - `{ action: 'csp_summary' }` : violations de la CSP stricte en mode observation (lot 8, V-14)
 *
 * @package EduQuest\API
 */

declare(strict_types=1);

require __DIR__ . '/../includes/bootstrap.php';

eq_api_init();

$admin = eq_current_user();
if (!$admin || !eq_is_admin($admin)) {
    eq_fail('Accès réservé aux administrateurs.', 403);
}
$adminEmail = (string)$admin['email'];

$in = eq_input();
$action = (string)($in['action'] ?? '');

switch ($action) {

    case 'list_auth': {
        $filters = is_array($in['filters'] ?? null) ? $in['filters'] : $in;
        $limit = isset($in['limit']) ? (int)$in['limit'] : 100;
        $offset = isset($in['offset']) ? (int)$in['offset'] : 0;
        $winMin = isset($in['windowMinutes']) ? (int)$in['windowMinutes'] : 15;
        $threshold = isset($in['alertThreshold']) ? (int)$in['alertThreshold'] : 5;

        $list = eq_list_auth_logs($filters, $limit, $offset);
        $bf = eq_bruteforce_summary($winMin, $threshold);

        eq_json([
            'ok'         => true,
            'items'      => $list['items'],
            'total'      => $list['total'],
            'bruteforce' => $bf,
        ]);
        break;
    }

    case 'csp_summary': {
        eq_json(['ok' => true, 'csp' => eq_csp_summary()]);
        break;
    }

    case 'list_audit': {
        $filters = is_array($in['filters'] ?? null) ? $in['filters'] : $in;
        $limit = isset($in['limit']) ? (int)$in['limit'] : 100;
        $offset = isset($in['offset']) ? (int)$in['offset'] : 0;

        $list = eq_list_audit_logs($filters, $limit, $offset);
        eq_json([
            'ok'    => true,
            'items' => $list['items'],
            'total' => $list['total'],
        ]);
        break;
    }

    case 'unblock': {
        $ip = isset($in['ip']) && is_string($in['ip']) && trim($in['ip']) !== '' ? trim($in['ip']) : null;
        $email = isset($in['email']) && is_string($in['email']) && trim($in['email']) !== '' ? trim($in['email']) : null;
        $counterKey = isset($in['counterKey']) && is_string($in['counterKey']) ? substr(trim($in['counterKey']), 0, 250) : null;
        if ($ip === null && $email === null && ($counterKey === null || $counterKey === '')) {
            eq_fail('Indiquez une adresse IP ou un e-mail à débloquer.', 400);
        }
        $cleared = eq_clear_bruteforce_lock($ip, $email, $counterKey);
        eq_log_audit_event(
            $adminEmail,
            'bruteforce_unblock',
            'Déblocage anti-brute-force (' . ($ip ? "IP={$ip}" : '') . ($ip && $email ? ', ' : '') . ($email ? "email={$email}" : '') . ") : {$cleared} compteur(s) levé(s)",
            $ip ?? $email
        );
        eq_json(['ok' => true, 'cleared' => $cleared]);
        break;
    }

    case 'purge': {
        $days = isset($in['days']) ? (int)$in['days'] : 90;
        $days = max(7, min(3650, $days));
        $deleted = eq_purge_old_logs($days);
        eq_log_audit_event(
            $adminEmail,
            'logs_purge',
            "Purge des journaux > {$days} jours : {$deleted['auth']} connexion(s), {$deleted['audit']} audit(s)",
            'logs'
        );
        eq_json(['ok' => true, 'days' => $days, 'deleted' => $deleted]);
        break;
    }

    case 'retention_preview': {
        // Conservation (V-12, V-29) : compte ce que la purge supprimerait avec les réglages du site, sans rien supprimer
        eq_json(['ok' => true, 'preview' => eq_retention_preview()]);
        break;
    }

    case 'retention_run': {
        $deleted = eq_retention_run();
        eq_log_audit_event(
            $adminEmail,
            'retention_purge',
            'Purge de conservation manuelle : ' . json_encode($deleted, JSON_UNESCAPED_UNICODE),
            'logs'
        );
        eq_json(['ok' => true, 'deleted' => $deleted]);
        break;
    }

    case 'export_csv': {
        $kind = (($in['kind'] ?? 'auth') === 'audit') ? 'audit' : 'auth';
        $filters = is_array($in['filters'] ?? null) ? $in['filters'] : [];
        $limit = max(1, min(2000, (int)($in['limit'] ?? 1000)));
        $lines = [];

        if ($kind === 'auth') {
            $rows = eq_list_auth_logs($filters, $limit, 0)['items'];
            $lines[] = implode(';', ['id', 'date', 'evenement', 'succes', 'email', 'role', 'ip', 'raison', 'compteur_fenetre', 'user_agent']);
            foreach ($rows as $r) {
                $lines[] = implode(';', [
                    eq_csv_cell($r['id'] ?? ''),
                    eq_csv_cell($r['cree_le'] ?? ''),
                    eq_csv_cell($r['evenement'] ?? ''),
                    eq_csv_cell(!empty($r['succes']) ? 'OK' : 'ECHEC'),
                    eq_csv_cell($r['email_tente'] ?? $r['email_cible'] ?? ''),
                    eq_csv_cell($r['role_cible'] ?? ''),
                    eq_csv_cell($r['ip'] ?? ''),
                    eq_csv_cell($r['raison'] ?? ''),
                    eq_csv_cell($r['compteur_fenetre'] ?? 0),
                    eq_csv_cell($r['user_agent'] ?? ''),
                ]);
            }
        } else {
            $rows = eq_list_audit_logs($filters, $limit, 0)['items'];
            $lines[] = implode(';', ['id', 'date', 'acteur', 'action', 'cible', 'detail', 'ip']);
            foreach ($rows as $r) {
                $lines[] = implode(';', [
                    eq_csv_cell($r['id'] ?? ''),
                    eq_csv_cell($r['cree_le'] ?? ''),
                    eq_csv_cell($r['acteur'] ?? ''),
                    eq_csv_cell($r['action'] ?? ''),
                    eq_csv_cell($r['cible'] ?? ''),
                    eq_csv_cell($r['detail'] ?? ''),
                    eq_csv_cell($r['ip'] ?? ''),
                ]);
            }
        }

        eq_log_audit_event($adminEmail, 'logs_export_csv', "Export CSV ({$kind}, " . (count($lines) - 1) . ' lignes)', 'logs');
        eq_json([
            'ok'       => true,
            'filename' => 'eduquest-logs-' . $kind . '-' . gmdate('Ymd-His') . '.csv',
            'csv'      => "\xEF\xBB\xBF" . implode("\r\n", $lines),
            'count'    => max(0, count($lines) - 1),
        ]);
        break;
    }

    default:
        eq_fail('Action inconnue.', 400);
}

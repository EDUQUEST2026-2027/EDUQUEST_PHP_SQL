<?php
/**
 * API/GATE.PHP — EDUQUEST v3.4.0 — Pilotage & déverrouillage du portail de tests
 *
 * Requête : POST JSON + jeton CSRF (X-CSRF-Token ou champ `csrf`)
 *   - Public (avec CSRF + anti-force brute IP + logs complets `logs_connexion`) :
 *       { action: 'status' }
 *       { action: 'unlock', code: '...' }
 *       { action: 'lock_session' }
 *   - Administrateur uniquement (session admin + PIN validé) :
 *       { action: 'toggle', enabled: true|false }
 *       { action: 'save', enabled, mode, title, message, code?, clearCode? }
 *       { action: 'revoke' }
 *
 * @package EduQuest\API
 */

declare(strict_types=1);

require __DIR__ . '/../includes/bootstrap.php';

eq_api_init();

$in = eq_input();
$action = (string)($in['action'] ?? '');

/**
 * Garde-fou : rejette la requête en HTTP 403 si l'appelant n'est pas administrateur actif.
 *
 * @return array<string, mixed> Utilisateur administrateur courant
 */
function eq_require_gate_admin(): array
{
    $user = eq_current_user();
    if (!$user || !eq_is_admin($user)) {
        eq_fail('Accès réservé aux administrateurs.', 403);
    }
    return $user;
}

switch ($action) {

    case 'status': {
        $isAdmin = eq_is_admin();
        eq_json([
            'ok'       => true,
            'gate'     => eq_gate_public_config($isAdmin),
            'unlocked' => eq_gate_is_allowed(),
        ]);
        break;
    }

    case 'unlock': {
        $cfg = eq_gate_config();
        if (!$cfg['enabled']) {
            eq_json(['ok' => true, 'csrf' => $_SESSION['csrf']]);
        }
        if ($cfg['mode'] === 'admin_only' || $cfg['codeHash'] === '') {
            eq_log_auth_event('gate_unlock', false, [
                'role'   => 'visiteur',
                'reason' => 'code_disabled',
            ]);
            eq_fail('L\'accès par code testeur est désactivé. Connectez-vous via le panneau administrateur.', 403);
        }

        $rlKey = 'eq_gate_ip:' . eq_counter_hash(eq_client_ip_bucket());
        // SÉCURITÉ : incrément atomique AVANT la vérification (empêche le contournement par requêtes
        // parallèles) + plafond global toutes IP confondues (résiste à la rotation d'adresses).
        // Le plafond global ne compte que les ÉCHECS d'IP non bloquées (une seule IP ne peut plus
        // à elle seule verrouiller le portail pour tous les testeurs).
        $cnt = eq_counter_hit($rlKey, EQ_GATE_RL_WINDOW);
        $cntGlobal = $cnt > EQ_GATE_RL_MAX_PER_IP ? 0 : eq_counter_get('eq_gate_global');
        if ($cnt > EQ_GATE_RL_MAX_PER_IP || $cntGlobal >= EQ_GATE_RL_MAX_GLOBAL) {
            eq_log_auth_event('rate_limit', false, [
                'role'    => 'visiteur',
                'reason'  => 'gate_rate_limited',
                'counter' => max($cnt, $cntGlobal),
            ]);
            eq_fail('Trop de tentatives incorrectes. Réessayez dans quelques minutes.', 429);
        }

        $code = trim((string)($in['code'] ?? ''));
        if (!eq_gate_verify_code($code, $cfg)) {
            eq_counter_hit('eq_gate_global', EQ_GATE_RL_WINDOW);
            eq_log_auth_event('gate_unlock', false, [
                'role'    => 'visiteur',
                'reason'  => 'bad_code',
                'counter' => $cnt,
            ]);
            // Journal SQL uniquement : un visiteur anonyme ne doit pas pouvoir évincer les
            // événements administrateur du miroir admin_audit (plafonné à 100 entrées).
            if (function_exists('eq_log_audit_sql_only')) {
                eq_log_audit_sql_only('visiteur', 'gate_unlock_fail', 'Code d\'accès portail refusé');
            }
            usleep(300000);
            eq_fail('Code d\'accès incorrect.', 401);
        }

        eq_counter_clear($rlKey);
        session_regenerate_id(true);
        $csrf = eq_rotate_csrf();
        $_SESSION['eq_gate_unlocked'] = true;
        $_SESSION['eq_gate_version'] = (int)$cfg['version'];
        eq_log_auth_event('gate_unlock', true, [
            'role'   => 'testeur',
            'reason' => 'ok',
        ]);
        eq_append_server_audit('testeur', 'gate_unlock_ok', 'Accès portail déverrouillé (session testeur)');

        eq_json([
            'ok'   => true,
            'csrf' => $csrf,
        ]);
        break;
    }

    case 'lock_session': {
        unset($_SESSION['eq_gate_unlocked'], $_SESSION['eq_gate_version']);
        eq_json(['ok' => true]);
        break;
    }

    case 'toggle': {
        $admin = eq_require_gate_admin();
        $cfg = eq_gate_config();
        $wantEnabled = !empty($in['enabled']);

        $cfg['enabled'] = $wantEnabled;
        $switchedAdminOnly = false;
        if ($wantEnabled && $cfg['mode'] !== 'admin_only' && $cfg['codeHash'] === '') {
            $cfg['mode'] = 'admin_only';
            $switchedAdminOnly = true;
        }
        $cfg['updatedAt'] = gmdate('Y-m-d\TH:i:s\Z');
        $cfg['updatedBy'] = (string)$admin['email'];

        eq_gate_save_config($cfg);
        eq_append_server_audit(
            (string)$admin['email'],
            $wantEnabled ? 'gate_on' : 'gate_off',
            $wantEnabled
                ? ('Portail de tests activé (' . ($cfg['mode'] === 'admin_only' ? 'admins uniquement' : 'code testeur + admins') . ')')
                : 'Portail de tests désactivé (site ouvert au public)'
        );

        eq_json([
            'ok'                => true,
            'gate'              => eq_gate_public_config(true),
            'switchedAdminOnly' => $switchedAdminOnly,
        ]);
        break;
    }

    case 'save': {
        $admin = eq_require_gate_admin();
        $cfg = eq_gate_config();

        $enabled = array_key_exists('enabled', $in) ? !empty($in['enabled']) : $cfg['enabled'];
        $mode = ($in['mode'] ?? $cfg['mode']) === 'admin_only' ? 'admin_only' : 'code_or_admin';
        $title = array_key_exists('title', $in) ? trim((string)$in['title']) : $cfg['title'];
        $message = array_key_exists('message', $in) ? trim((string)$in['message']) : $cfg['message'];
        $newCode = trim((string)($in['code'] ?? ''));
        $clearCode = !empty($in['clearCode']);

        $codeHash = $cfg['codeHash'];
        $version = (int)$cfg['version'];
        $codeChanged = false;

        if ($newCode !== '') {
            if (eq_str_len($newCode) < EQ_GATE_CODE_MIN_LEN || strlen($newCode) > EQ_GATE_CODE_MAX_LEN) {
                eq_fail('Le code d\'accès doit contenir entre ' . EQ_GATE_CODE_MIN_LEN . ' et ' . EQ_GATE_CODE_MAX_LEN . ' caractères.');
            }
            $codeHash = password_hash($newCode, PASSWORD_DEFAULT);
            $version++;
            $codeChanged = true;
        } elseif ($clearCode) {
            $codeHash = '';
            $version++;
            $codeChanged = true;
        }

        if ($enabled && $mode === 'code_or_admin' && $codeHash === '') {
            eq_fail('Définissez un code d\'accès testeur ou choisissez le mode « Administrateurs uniquement ».');
        }

        $wasEnabled = (bool)$cfg['enabled'];
        $updated = [
            'enabled'   => $enabled,
            'mode'      => $mode,
            'codeHash'  => $codeHash,
            'title'     => $title !== '' ? $title : EQ_GATE_DEFAULT_TITLE,
            'message'   => $message !== '' ? $message : EQ_GATE_DEFAULT_MESSAGE,
            'version'   => $version,
            'updatedAt' => gmdate('Y-m-d\TH:i:s\Z'),
            'updatedBy' => (string)$admin['email'],
        ];

        eq_gate_save_config($updated);

        $auditAction = $enabled !== $wasEnabled
            ? ($enabled ? 'gate_on' : 'gate_off')
            : 'gate_update';
        $detail = ($enabled ? 'Portail actif' : 'Portail inactif')
            . ' · mode=' . ($mode === 'admin_only' ? 'admins' : 'code+admins')
            . ($codeChanged ? ' · code mis à jour' : '');
        eq_append_server_audit((string)$admin['email'], $auditAction, $detail);

        eq_json([
            'ok'   => true,
            'gate' => eq_gate_public_config(true),
        ]);
        break;
    }

    case 'revoke': {
        $admin = eq_require_gate_admin();
        $cfg = eq_gate_config();
        $cfg['version'] = max(1, (int)$cfg['version']) + 1;
        $cfg['updatedAt'] = gmdate('Y-m-d\TH:i:s\Z');
        $cfg['updatedBy'] = (string)$admin['email'];

        eq_gate_save_config($cfg);
        eq_append_server_audit(
            (string)$admin['email'],
            'gate_revoke',
            'Sessions testeurs révoquées (version #' . $cfg['version'] . ')'
        );

        eq_json([
            'ok'   => true,
            'gate' => eq_gate_public_config(true),
        ]);
        break;
    }

    default:
        eq_fail('Action inconnue.', 400);
}

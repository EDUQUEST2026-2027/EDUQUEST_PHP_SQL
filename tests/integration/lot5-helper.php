<?php
/* =============================================================================
   TESTS/INTEGRATION/LOT5-HELPER.PHP — Aide de test (lot 5, V-06 et V-23)
   -----------------------------------------------------------------------------
   Prépare, dans la base de TEST, des situations héritées qu'aucune API ne sait
   plus produire : un ancien cookie « rester connecté » HMAC (format v2, avant le
   lot 5) et un ancien code PIN administrateur au format `sh2_` (SHA-256 simple).
   Appelé par tests/integration/api-smoke.js avec les variables EDUQUEST_DB_*.

   Usage : php tests/integration/lot5-helper.php v2cookie  <email@example.test>
           php tests/integration/lot5-helper.php legacypin <pin>
           php tests/integration/lot5-helper.php pinformat
           php tests/integration/lot5-helper.php clearpin
   Ne jamais lancer sur la base de production.
   ============================================================================= */

declare(strict_types=1);

if (PHP_SAPI !== 'cli') {
    http_response_code(404);
    exit;
}

require dirname(__DIR__, 2) . '/includes/bootstrap.php';

$mode = (string)($argv[1] ?? '');
$arg = (string)($argv[2] ?? '');

switch ($mode) {
    case 'v2cookie': {
        $email = strtolower(trim($arg));
        if (!str_ends_with($email, '@example.test')) {
            fwrite(STDERR, "Comptes de test @example.test uniquement\n");
            exit(2);
        }
        $row = eq_query('SELECT id, password_hash FROM joueurs WHERE email = ?', [$email])->fetch();
        $secret = eq_remember_secret();
        if (!$row || $secret === '') {
            fwrite(STDERR, "Compte ou secret introuvable\n");
            exit(1);
        }
        $uid = (int)$row['id'];
        $exp = time() + 10 * 86400;
        $fp = eq_password_fingerprint((string)$row['password_hash']);
        echo json_encode(['cookie' => "v2:{$uid}:{$exp}:" . hash_hmac('sha256', "v2|{$uid}|{$exp}|{$fp}", $secret), 'exp' => $exp]);
        break;
    }
    case 'legacypin': {
        $salt = bin2hex(random_bytes(8));
        eq_set_global('admin_security', json_encode([
            'pinEnabled'        => true,
            'pinHash'           => 'sh2_' . $salt . '_' . hash('sha256', $salt . ':' . $arg),
            'inactivityMinutes' => 15,
        ]));
        echo json_encode(['ok' => true]);
        break;
    }
    case 'pinformat': {
        $sec = eq_get_global_json('admin_security');
        $hash = is_array($sec) ? (string)($sec['pinHash'] ?? '') : '';
        echo json_encode(['format' => $hash === '' ? null : explode('_', $hash)[0]]);
        break;
    }
    case 'clearpin': {
        eq_set_global('admin_security', null);
        echo json_encode(['ok' => true]);
        break;
    }
    default:
        fwrite(STDERR, "Usage : php tests/integration/lot5-helper.php v2cookie|legacypin|pinformat|clearpin [argument]\n");
        exit(2);
}

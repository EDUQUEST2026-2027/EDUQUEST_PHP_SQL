<?php
/* =============================================================================
   API/AUTH.PHP — Connexion, inscription, déconnexion, profil et code PIN admin
   Requête : POST JSON { action: 'login' | 'register' | 'logout' | 'me' | 'profile' | 'verify_pin', … }
   ============================================================================= */

declare(strict_types=1);

require __DIR__ . '/../includes/bootstrap.php';

eq_api_init();

$in = eq_input();
$action = (string)($in['action'] ?? '');

const EQ_LOGIN_WINDOW = 900;      // 15 minutes
const EQ_LOGIN_MAX_PER_EMAIL = 8;
const EQ_LOGIN_MAX_PER_IP = 30;

/** Réponse commune après une connexion réussie. */
function eq_auth_success(int $uid): void
{
    session_regenerate_id(true);
    $_SESSION['uid'] = $uid;
    unset($_SESSION['pin_ok']);
    eq_query('UPDATE joueurs SET derniere_cnx = ? WHERE id = ?', [eq_now(), $uid]);
    eq_sync_profil($uid);
    eq_forget_user();
    $user = eq_current_user();
    eq_json([
        'ok'          => true,
        'user'        => eq_public_user($user),
        'username'    => $user['username'],
        'role'        => $user['role'],
        'pinRequired' => $user['role'] === 'admin' && eq_admin_pin_enabled(),
        'state'       => eq_build_state($user),
        'generatedAt' => eq_ms(),
    ]);
}


function eq_str_len(string $s): int
{
    return function_exists('mb_strlen') ? mb_strlen($s, 'UTF-8') : strlen($s);
}

/** Vérifie un secret contre un hash produit par js/db.js (PBKDF2-SHA256 ou SHA-256 salé). */
function eq_verify_js_hash(string $secret, string $stored): bool
{
    $parts = explode('_', $stored);
    if (count($parts) !== 3 || !ctype_xdigit($parts[1]) || strlen($parts[1]) % 2 !== 0) {
        return false;
    }
    [$kind, $salt, $hex] = $parts;
    if ($kind === 'pbkdf2') {
        return hash_equals($hex, hash_pbkdf2('sha256', $secret, (string)hex2bin($salt), 100000, 64));
    }
    if ($kind === 'sh2') {
        return hash_equals($hex, hash('sha256', $salt . ':' . $secret));
    }
    return false;
}

switch ($action) {

    case 'login': {
        $email = eq_normalize_email($in['email'] ?? '');
        $password = (string)($in['password'] ?? '');
        $ip = (string)($_SERVER['REMOTE_ADDR'] ?? 'unknown');
        $keyMail = 'eq_login_mail:' . sha1($email);
        $keyIp = 'eq_login_ip:' . $ip;

        if (eq_counter_get($keyMail) >= EQ_LOGIN_MAX_PER_EMAIL || eq_counter_get($keyIp) >= EQ_LOGIN_MAX_PER_IP) {
            eq_fail('Trop de tentatives de connexion. Réessayez dans quelques minutes.', 429);
        }

        $row = $email !== ''
            ? eq_query('SELECT id, password_hash FROM joueurs WHERE email = ?', [$email])->fetch()
            : false;

        $needsRehash = false;
        if (!$row || !eq_check_password($password, (string)$row['password_hash'], $needsRehash)) {
            eq_counter_hit($keyMail, EQ_LOGIN_WINDOW);
            eq_counter_hit($keyIp, EQ_LOGIN_WINDOW);
            usleep(300000);
            eq_fail('Email ou mot de passe incorrect.', 401);
        }

        // Mot de passe saisi en clair dans phpMyAdmin ou ancien algorithme → haché en bcrypt
        if ($needsRehash) {
            eq_query('UPDATE joueurs SET password_hash = ? WHERE id = ?', [password_hash($password, PASSWORD_DEFAULT), (int)$row['id']]);
        }
        eq_counter_clear($keyMail);
        eq_auth_success((int)$row['id']);
        break;
    }

    case 'register': {
        if (eq_site_config('allowRegistration', true) === false) {
            eq_fail('Les inscriptions sont temporairement fermées par l\'administrateur.', 403);
        }
        $res = eq_create_account(
            (string)($in['email'] ?? ''),
            (string)($in['username'] ?? ''),
            (string)($in['password'] ?? ''),
            'eleve'
        );
        if (is_string($res)) {
            eq_fail($res, $res === 'Cet e-mail est déjà utilisé.' ? 409 : 400);
        }
        eq_auth_success($res);
        break;
    }

    case 'logout': {
        unset($_SESSION['uid'], $_SESSION['pin_ok']);
        session_regenerate_id(true);
        eq_json(['ok' => true]); // le jeton CSRF est conservé pour les appels suivants
        break;
    }

    case 'me': {
        $user = eq_current_user();
        eq_json([
            'ok'          => true,
            'user'        => eq_public_user($user),
            'state'       => eq_build_state($user),
            'generatedAt' => eq_ms(),
        ]);
        break;
    }

    case 'profile': {
        $user = eq_current_user();
        if (!$user) {
            eq_fail('Aucune session active.', 401);
        }
        $patch = is_array($in['patch'] ?? null) ? $in['patch'] : [];
        if (array_key_exists('username', $patch)) {
            $username = trim((string)$patch['username']);
            if ($username === '' || eq_str_len($username) > 100) {
                eq_fail('Le pseudo ne peut pas être vide.');
            }
            eq_query('UPDATE joueurs SET username = ? WHERE id = ?', [$username, (int)$user['id']]);
            eq_sync_profil((int)$user['id']);
        }
        if (!empty($patch['password'])) {
            $pw = (string)$patch['password'];
            if (strlen($pw) < 6) {
                eq_fail('Mot de passe trop court (6 caractères minimum).');
            }
            eq_query('UPDATE joueurs SET password_hash = ? WHERE id = ?', [password_hash($pw, PASSWORD_DEFAULT), (int)$user['id']]);
        }
        eq_forget_user();
        eq_json(['ok' => true, 'data' => eq_public_user(eq_current_user())]);
        break;
    }

    case 'verify_pin': {
        $user = eq_current_user();
        if (!$user || $user['role'] !== 'admin') {
            eq_fail('Accès réservé aux administrateurs.', 403);
        }
        if (!eq_admin_pin_enabled()) {
            $_SESSION['pin_ok'] = true;
            eq_json(['ok' => true]);
        }
        $key = 'eq_pin:' . (int)$user['id'];
        if (eq_counter_get($key) >= 5) {
            eq_fail('Trop d\'essais de code PIN. Réessayez dans quelques minutes.', 429);
        }
        $sec = eq_get_global_json('admin_security');
        $pin = trim((string)($in['pin'] ?? ''));
        if ($pin === '' || !eq_verify_js_hash($pin, (string)($sec['pinHash'] ?? ''))) {
            eq_counter_hit($key, EQ_LOGIN_WINDOW);
            usleep(300000);
            eq_fail('Code PIN administrateur incorrect.', 401);
        }
        eq_counter_clear($key);
        $_SESSION['pin_ok'] = true;
        eq_json([
            'ok'          => true,
            'state'       => eq_build_state($user),
            'generatedAt' => eq_ms(),
        ]);
        break;
    }

    default:
        eq_fail('Action inconnue.', 400);
}

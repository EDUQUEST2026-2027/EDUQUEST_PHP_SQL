<?php
/* =============================================================================
   API/AUTH.PHP — EDUQUEST v2.1.2 — Authentification, profil, verrouillage & PIN
   -----------------------------------------------------------------------------
   Requête : POST JSON + jeton CSRF (X-CSRF-Token ou champ `csrf`)
     { action: 'login' | 'register' | 'logout' | 'lock_admin' | 'me' | 'profile' | 'verify_pin', … }
   Sécurité :
     - Limitation anti-force brute via kv_counters (8/e-mail, 30/IP, 10 inscriptions/IP, 5 PIN)
     - Régénération d'ID de session + rotation CSRF à chaque connexion/déconnexion
     - Égalisation temporelle bcrypt (eq_dummy_password_verify) anti-énumération
     - Migration automatique d'un mot de passe provisoire en clair vers bcrypt
   ============================================================================= */

declare(strict_types=1);

require __DIR__ . '/../includes/bootstrap.php';

eq_api_init();

$in = eq_input();
$action = (string)($in['action'] ?? '');

const EQ_LOGIN_WINDOW = 900;        // 15 minutes
const EQ_LOGIN_MAX_PER_EMAIL = 8;
const EQ_LOGIN_MAX_PER_IP = 30;
const EQ_REGISTER_WINDOW = 3600;    // 1 heure
const EQ_REGISTER_MAX_PER_IP = 10;
const EQ_PROFILE_WINDOW = 900;      // 15 minutes
const EQ_PROFILE_MAX_PER_USER = 15;

/** Réponse commune après une connexion ou inscription réussie. */
function eq_auth_success(int $uid): void
{
    session_regenerate_id(true);
    $csrf = eq_rotate_csrf();
    $_SESSION['uid'] = $uid;
    unset($_SESSION['pin_ok'], $_SESSION['admin_last_active'], $_SESSION['ai_pending']);
    eq_query('UPDATE joueurs SET derniere_cnx = ? WHERE id = ?', [eq_now(), $uid]);
    eq_sync_profil($uid);
    eq_forget_user();
    $user = eq_current_user();
    $pinRequired = $user && $user['role'] === 'admin' && eq_admin_pin_enabled();
    if ($user && $user['role'] === 'admin' && !$pinRequired) {
        $_SESSION['admin_last_active'] = time();
        eq_append_server_audit($user['email'], 'login_ok', 'Connexion administrateur (serveur)');
    }
    eq_json([
        'ok'          => true,
        'csrf'        => $csrf,
        'user'        => eq_public_user($user),
        'username'    => $user ? $user['username'] : '',
        'role'        => $user ? $user['role'] : 'eleve',
        'pinRequired' => $pinRequired,
        'state'       => eq_build_state($user),
        'gate'        => eq_gate_public_config((bool)($user && eq_is_admin($user))),
        'generatedAt' => eq_ms(),
    ]);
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
        $binSalt = hex2bin($salt);
        if ($binSalt === false) {
            return false;
        }
        return hash_equals($hex, hash_pbkdf2('sha256', $secret, $binSalt, 100000, 64));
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
        $keyIp = 'eq_login_ip:' . sha1($ip);

        if (eq_counter_get($keyMail) >= EQ_LOGIN_MAX_PER_EMAIL || eq_counter_get($keyIp) >= EQ_LOGIN_MAX_PER_IP) {
            eq_fail('Trop de tentatives de connexion. Réessayez dans quelques minutes.', 429);
        }

        $row = $email !== ''
            ? eq_query('SELECT id, role, password_hash FROM joueurs WHERE email = ?', [$email])->fetch()
            : false;

        $needsRehash = false;
        $valid = false;
        if ($row) {
            $valid = eq_check_password($password, (string)$row['password_hash'], $needsRehash);
        } else {
            // Égalise le temps de calcul bcrypt pour empêcher l'énumération d'e-mails
            eq_dummy_password_verify($password);
        }

        if (!$valid) {
            eq_counter_hit($keyMail, EQ_LOGIN_WINDOW);
            eq_counter_hit($keyIp, EQ_LOGIN_WINDOW);
            if ($row && $row['role'] === 'admin') {
                eq_append_server_audit($email, 'login_fail', 'Échec de connexion sur un compte administrateur');
            }
            usleep(300000);
            eq_fail('Email ou mot de passe incorrect.', 401);
        }

        // Mot de passe saisi en clair dans phpMyAdmin ou ancien algorithme → haché en bcrypt
        if ($needsRehash) {
            eq_query('UPDATE joueurs SET password_hash = ? WHERE id = ?', [password_hash($password, PASSWORD_DEFAULT), (int)$row['id']]);
        }
        // Si le portail de tests est actif, seuls les administrateurs (ou une session testeur déverrouillée) peuvent se connecter
        if (eq_gate_is_enabled() && $row['role'] !== 'admin' && !eq_gate_is_tester_unlocked()) {
            eq_fail('Accès restreint : le site est actuellement en phase de tests privés.', 503, ['gateLocked' => true]);
        }
        eq_counter_clear($keyMail);
        eq_auth_success((int)$row['id']);
        break;
    }

    case 'register': {
        if (!eq_gate_is_allowed()) {
            eq_fail('Accès restreint : le site est actuellement en phase de tests privés.', 503, ['gateLocked' => true]);
        }
        if (eq_site_config('allowRegistration', true) === false) {
            eq_fail('Les inscriptions sont temporairement fermées par l\'administrateur.', 403);
        }
        $ip = (string)($_SERVER['REMOTE_ADDR'] ?? 'unknown');
        $keyReg = 'eq_reg_ip:' . sha1($ip);
        if (eq_counter_get($keyReg) >= EQ_REGISTER_MAX_PER_IP) {
            eq_fail('Trop de créations de comptes depuis cette adresse. Réessayez plus tard.', 429);
        }
        $res = eq_create_account(
            (string)($in['email'] ?? ''),
            (string)($in['username'] ?? ''),
            (string)($in['password'] ?? ''),
            'eleve'
        );
        if (is_string($res)) {
            eq_counter_hit($keyReg, EQ_REGISTER_WINDOW);
            eq_fail($res, $res === 'Cet e-mail est déjà utilisé.' ? 409 : 400);
        }
        eq_counter_hit($keyReg, EQ_REGISTER_WINDOW);
        // Autorise la migration initiale unique de la progression invité vers ce nouveau compte (120 s max)
        $_SESSION['eq_guest_migration_uid'] = $res;
        $_SESSION['eq_guest_migration_until'] = time() + 120;
        eq_auth_success($res);
        break;
    }

    case 'logout': {
        unset($_SESSION['uid'], $_SESSION['pin_ok'], $_SESSION['admin_last_active'], $_SESSION['ai_pending']);
        session_regenerate_id(true);
        $csrf = eq_rotate_csrf();
        eq_json(['ok' => true, 'csrf' => $csrf]);
        break;
    }

    case 'lock_admin': {
        unset($_SESSION['pin_ok'], $_SESSION['admin_last_active']);
        eq_json(['ok' => true]);
        break;
    }

    case 'me': {
        $user = eq_current_user();
        if (!eq_gate_is_allowed($user)) {
            eq_json([
                'ok'          => true,
                'user'        => null,
                'state'       => [],
                'gateLocked'  => true,
                'generatedAt' => eq_ms(),
            ]);
        }
        eq_json([
            'ok'          => true,
            'user'        => eq_public_user($user),
            'state'       => eq_build_state($user),
            'gate'        => eq_gate_public_config((bool)($user && eq_is_admin($user))),
            'generatedAt' => eq_ms(),
        ]);
        break;
    }

    case 'profile': {
        if (!eq_gate_is_allowed()) {
            eq_fail('Accès restreint : le site est actuellement en phase de tests privés.', 503, ['gateLocked' => true]);
        }
        $user = eq_current_user();
        if (!$user) {
            eq_fail('Aucune session active.', 401);
        }
        $keyProf = 'eq_prof:' . (int)$user['id'];
        if (eq_counter_get($keyProf) >= EQ_PROFILE_MAX_PER_USER) {
            eq_fail('Trop de modifications de profil. Réessayez dans quelques minutes.', 429);
        }
        eq_counter_hit($keyProf, EQ_PROFILE_WINDOW);

        $patch = is_array($in['patch'] ?? null) ? $in['patch'] : [];
        if (array_key_exists('username', $patch)) {
            $username = trim(preg_replace('/[\x00-\x1F\x7F]+/u', ' ', (string)$patch['username']) ?? '');
            if ($username === '' || eq_str_len($username) > 100) {
                eq_fail('Le pseudo doit contenir entre 1 et 100 caractères.');
            }
            eq_query('UPDATE joueurs SET username = ? WHERE id = ?', [$username, (int)$user['id']]);
            eq_sync_profil((int)$user['id']);
        }
        if (!empty($patch['password'])) {
            $pw = (string)$patch['password'];
            if (strlen($pw) < EQ_PASSWORD_MIN_LEN || strlen($pw) > EQ_PASSWORD_MAX_LEN) {
                eq_fail('Le mot de passe doit contenir entre 6 et 128 caractères.');
            }
            // Compte administrateur : exige la politique de mot de passe robuste (et session admin active)
            if ($user['role'] === 'admin') {
                if (!eq_is_admin($user)) {
                    eq_fail('Validation administrateur (PIN) requise pour modifier ce mot de passe.', 403);
                }
                $pwErr = eq_validate_admin_password($pw);
                if ($pwErr !== null) {
                    eq_fail($pwErr);
                }
            } else {
                // Compte élève : exige le mot de passe actuel pour changer son mot de passe
                $currentPw = (string)($patch['currentPassword'] ?? '');
                $storedRow = eq_query('SELECT password_hash FROM joueurs WHERE id = ?', [(int)$user['id']])->fetch();
                $rehash = false;
                if (!$storedRow || !eq_check_password($currentPw, (string)$storedRow['password_hash'], $rehash)) {
                    eq_fail('Mot de passe actuel requis et valide pour modifier le mot de passe.', 401);
                }
            }
            eq_query('UPDATE joueurs SET password_hash = ? WHERE id = ?', [password_hash($pw, PASSWORD_DEFAULT), (int)$user['id']]);
            if ($user['role'] === 'admin') {
                eq_append_server_audit($user['email'], 'password_reset', 'Mot de passe administrateur mis à jour');
            }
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
            $_SESSION['admin_last_active'] = time();
            eq_json(['ok' => true]);
        }
        $key = 'eq_pin:' . (int)$user['id'];
        if (eq_counter_get($key) >= 5) {
            eq_fail('Trop d\'essais de code PIN. Réessayez dans quelques minutes.', 429);
        }
        $sec = eq_get_global_json('admin_security');
        $pin = trim((string)($in['pin'] ?? ''));
        if ($pin === '' || strlen($pin) > 64 || !eq_verify_js_hash($pin, (string)($sec['pinHash'] ?? ''))) {
            eq_counter_hit($key, EQ_LOGIN_WINDOW);
            eq_append_server_audit($user['email'], 'pin_fail', 'Échec de vérification du code PIN administrateur');
            usleep(300000);
            eq_fail('Code PIN administrateur incorrect.', 401);
        }
        eq_counter_clear($key);
        $_SESSION['pin_ok'] = true;
        $_SESSION['admin_last_active'] = time();
        eq_append_server_audit($user['email'], 'pin_ok', 'Code PIN administrateur validé');
        eq_json([
            'ok'          => true,
            'state'       => eq_build_state($user),
            'gate'        => eq_gate_public_config(true),
            'generatedAt' => eq_ms(),
        ]);
        break;
    }

    default:
        eq_fail('Action inconnue.', 400);
}

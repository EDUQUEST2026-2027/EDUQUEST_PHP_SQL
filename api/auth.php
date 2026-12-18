<?php
/**
 * API/AUTH.PHP — EDUQUEST v3.3.0 — Authentification, profil, PIN & journalisation sécurité
 *
 * Requête : POST JSON + jeton CSRF (X-CSRF-Token ou champ `csrf`)
 *   { action: 'login' | 'register' | 'logout' | 'logout_everywhere' | 'export_my_data' | 'delete_my_account' | 'lock_admin' | 'unlock_admin' | 'ping_admin' | 'me' | 'profile' | 'verify_pin', … }
 * Sécurité :
 *   - Limitation anti-force brute via `kv_counters` (8 par couple e-mail+IP, 100/IP réglable, 30 inscriptions/IP/h réglable, 5 PIN)
 *   - Journalisation systématique de TOUTES les tentatives (succès, échecs, HTTP 429) dans `logs_connexion`
 *     (aucun mot de passe ni code PIN n'est jamais enregistré)
 *   - Régénération d'ID de session + rotation CSRF à chaque connexion/déconnexion
 *   - Égalisation temporelle bcrypt (`eq_dummy_password_verify`) anti-énumération
 *   - Migration automatique d'un mot de passe provisoire en clair vers bcrypt (amorçage uniquement, V-22)
 *   - Jetons « rester connecté » révocables : déconnexion, « déconnecter tous mes appareils » (V-06)
 *   - Ancien format de PIN `sh2_` (SHA-256 simple) refusé seul ; converti en PBKDF2 au déverrouillage (V-23)
 *
 * @package EduQuest\API
 */

declare(strict_types=1);

require __DIR__ . '/../includes/bootstrap.php';

eq_api_init();

$in = eq_input();
$action = (string)($in['action'] ?? '');

const EQ_LOGIN_WINDOW = 900;        // 15 minutes
const EQ_LOGIN_MAX_PER_EMAIL = 8;          // par couple (e-mail, IP)
const EQ_LOGIN_MAX_PER_EMAIL_GLOBAL = 40;  // par e-mail, toutes IP confondues
const EQ_LOGIN_MAX_PER_IP = 100;           // par IP (échecs) : relevé pour les NAT d'établissement (V-25) ; réglage admin loginMaxPerIp
const EQ_REGISTER_WINDOW = 3600;    // 1 heure
const EQ_REGISTER_MAX_PER_IP = 30;         // inscriptions par IP et par heure ; réglage admin registerMaxPerIpPerHour (V-25)
const EQ_PROFILE_WINDOW = 900;      // 15 minutes
const EQ_PROFILE_MAX_PER_USER = 15;

/**
 * Finalise une connexion ou une inscription réussie, journalise l'événement dans `logs_connexion`
 * et renvoie l'état initial complet du joueur.
 *
 * @param int    $uid   Identifiant SQL du compte
 * @param string $event Type d'événement ('login' ou 'register')
 * @return void
 */
function eq_auth_success(int $uid, string $event = 'login'): void
{
    session_regenerate_id(true);
    $csrf = eq_rotate_csrf();
    $_SESSION['uid'] = $uid;
    $_SESSION['sid_refreshed_at'] = time();
    $_SESSION['auth_at'] = time(); // départ de l'expiration absolue de la connexion (V-06)
    unset($_SESSION['admin_panel_ok'], $_SESSION['pin_ok'], $_SESSION['pin_ver'], $_SESSION['pwfp'], $_SESSION['admin_last_active'], $_SESSION['ai_pending'], $_SESSION['sess_gen']);
    $gen = eq_session_generation($uid);
    if ($gen !== null) {
        $_SESSION['sess_gen'] = $gen;
    }
    eq_query('UPDATE joueurs SET derniere_cnx = ? WHERE id = ?', [eq_now(), $uid]);
    eq_sync_profil($uid);
    // Émet le jeton « rester connecté » de cet appareil (révocable, glissant sessionDurationDays, plafond sessionAbsoluteMaxDays)
    $pwRow = eq_query('SELECT password_hash FROM joueurs WHERE id = ?', [$uid])->fetch();
    if ($pwRow && !empty($pwRow['password_hash'])) {
        eq_issue_remember_cookie($uid, (string)$pwRow['password_hash']);
    }
    eq_forget_user();
    $user = eq_current_user();
    $role = $user ? (string)$user['role'] : 'eleve';
    $email = $user ? (string)$user['email'] : '';
    $pinRequired = $user && $role === 'admin' && eq_admin_pin_enabled();
    // Double authentification activée : la connexion ouvre le jeu, jamais le panneau (voir unlock_admin)
    $totpRequired = $user && $role === 'admin' && eq_totp_enabled((int)$user['id']);

    $logEvent = $event === 'register'
        ? 'register'
        : ($role === 'admin' ? 'login_admin' : 'login_eleve');
    eq_log_auth_event($logEvent, true, [
        'email'  => $email,
        'role'   => $role,
        'reason' => $totpRequired ? 'totp_pending' : ($pinRequired ? 'pin_pending' : 'ok'),
    ]);

    if ($user && $role === 'admin' && !$pinRequired && !$totpRequired) {
        $_SESSION['admin_panel_ok'] = true;
        $_SESSION['admin_last_active'] = time();
        eq_append_server_audit($email, 'login_ok', 'Connexion administrateur (serveur)');
    }
    if ($role === 'admin') {
        eq_retention_maybe_run(); // purge de conservation planifiée (au plus 1 fois / 20 h, avec verrou)
    }
    $isAdminUnlocked = (bool)($user && eq_is_admin($user));
    eq_json([
        'ok'                 => true,
        'csrf'               => $csrf,
        'user'               => eq_public_user($user),
        'username'           => $user ? $user['username'] : '',
        'role'               => $role,
        'pinRequired'        => $pinRequired,
        'totpRequired'       => $totpRequired,
        'adminPanelUnlocked' => $isAdminUnlocked,
        'mustChangePassword' => (bool)($user && !empty($user['doit_changer_mdp'])),
        'state'              => eq_build_state($user),
        'gate'               => eq_gate_public_config($isAdminUnlocked),
        'generatedAt'        => eq_ms(),
    ]);
}

/**
 * Vérifie un secret (code PIN) contre un hash produit par `js/db.js` (PBKDF2-SHA256).
 * Audit V-23 : l'ancien format `sh2_` (SHA-256 simple salé, trop rapide à casser hors ligne) est
 * REFUSÉ dès que PBKDF2 est disponible, sauf `$allowLegacy` (déverrouillage avec mot de passe,
 * qui convertit aussitôt le PIN en PBKDF2 : voir eq_upgrade_legacy_pin()).
 *
 * @param string $secret      Valeur saisie en clair
 * @param string $stored      Empreinte stockée en base
 * @param bool   $allowLegacy Accepter exceptionnellement le format `sh2_`
 * @return bool True si le secret correspond
 */
function eq_verify_js_hash(string $secret, string $stored, bool $allowLegacy = false): bool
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
    if ($kind === 'sh2' && ($allowLegacy || !function_exists('hash_pbkdf2'))) {
        return hash_equals($hex, hash('sha256', $salt . ':' . $secret));
    }
    return false;
}

/** Vrai si le PIN administrateur actif est encore à l'ancien format `sh2_` (audit V-23). */
function eq_admin_pin_is_legacy(): bool
{
    if (!eq_admin_pin_enabled() || !function_exists('hash_pbkdf2')) {
        return false;
    }
    $sec = eq_get_global_json('admin_security');
    return str_starts_with((string)($sec['pinHash'] ?? ''), 'sh2_');
}

/**
 * Convertit le PIN `sh2_` (vérifié juste avant, avec le mot de passe) au format PBKDF2-SHA256
 * de `js/db.js` (`pbkdf2_<sel>_<dérivé>`, 100 000 itérations) : l'ancien hash disparaît de la base.
 */
function eq_upgrade_legacy_pin(string $pin, string $actorEmail): void
{
    $sec = eq_get_global_json('admin_security');
    if (!is_array($sec)) {
        return;
    }
    $salt = random_bytes(16);
    $sec['pinHash'] = 'pbkdf2_' . bin2hex($salt) . '_' . hash_pbkdf2('sha256', $pin, $salt, 100000, 64);
    eq_set_global('admin_security', json_encode($sec));
    eq_append_server_audit($actorEmail, 'pin_upgraded', 'Code PIN administrateur converti de l\'ancien format SHA-256 vers PBKDF2');
}

/** Message affiché quand le PIN est encore à l'ancien format (V-23). */
const EQ_LEGACY_PIN_MESSAGE = 'Le code PIN administrateur utilise un ancien format de hachage (SHA-256) qui n\'est plus accepté seul. '
    . 'Déverrouillez le panneau avec votre mot de passe ET le code PIN : il sera converti au format sécurisé (PBKDF2). '
    . 'Redéfinissez-le ensuite dans Sécurité → Code PIN.';

switch ($action) {

    case 'login': {
        $email = eq_normalize_email(is_string($in['email'] ?? null) ? $in['email'] : '');
        $password = is_string($in['password'] ?? null) ? $in['password'] : '';
        $ipBucket = eq_client_ip_bucket();
        // Verrou par couple (e-mail, IP) : un tiers ne peut plus bloquer le compte d'autrui depuis
        // sa propre IP ; un plafond global par e-mail (plus large) freine l'attaque distribuée.
        $keyMail = 'eq_login_mail:' . eq_counter_hash($email) . ':' . eq_counter_hash($ipBucket); // préfixe effaçable par l'admin
        $keyMailGlobal = 'eq_login_mailg:' . eq_counter_hash($email);
        $keyIp = 'eq_login_ip:' . eq_counter_hash($ipBucket);
        // IP « connue » (connexion réussie récente pour cet e-mail) : exemptée du plafond global par
        // e-mail, afin qu'un attaquant distribué ne puisse pas verrouiller le titulaire légitime.
        $keyKnown = 'eq_login_known:' . eq_counter_hash($email) . ':' . eq_counter_hash($ipBucket);
        $isKnownIp = eq_counter_get($keyKnown) > 0;

        // V-25 : le verrou par COUPLE (e-mail, IP) est le seuil principal (réglage loginMaxAttempts). Le plafond
        // par IP seule (loginMaxPerIp) ne sert plus qu'à freiner un balayage de nombreux e-mails ; il est
        // relevé (100 par défaut) pour qu'un établissement derrière une seule IP (NAT) ne soit pas bloqué.
        $maxPerEmail = min(30, max(3, (int)eq_site_config('loginMaxAttempts', EQ_LOGIN_MAX_PER_EMAIL)));
        $maxPerIp = eq_privacy_int('loginMaxPerIp', EQ_LOGIN_MAX_PER_IP, 30, 1000);
        $cntMail = eq_counter_get($keyMail);
        $cntMailGlobal = $isKnownIp ? 0 : eq_counter_get($keyMailGlobal);
        $cntIp = eq_counter_get($keyIp);
        if ($cntMail >= $maxPerEmail || $cntIp >= $maxPerIp || $cntMailGlobal >= EQ_LOGIN_MAX_PER_EMAIL_GLOBAL) {
            eq_log_auth_event('rate_limit', false, [
                'email'   => $email,
                'role'    => 'eleve',
                'reason'  => 'login_rate_limited',
                'counter' => max($cntMail, $cntIp),
            ]);
            eq_fail('Trop de tentatives de connexion. Réessayez dans quelques minutes.', 429);
        }
        // SÉCURITÉ : réservation atomique d'une tentative AVANT la vérification bcrypt (anti requêtes
        // parallèles) ; les compteurs par e-mail sont remis à zéro en cas de succès.
        $preMail = eq_counter_hit($keyMail, EQ_LOGIN_WINDOW);
        $preMailGlobal = $isKnownIp ? 0 : eq_counter_hit($keyMailGlobal, EQ_LOGIN_WINDOW);
        if ($preMail > $maxPerEmail || $preMailGlobal > EQ_LOGIN_MAX_PER_EMAIL_GLOBAL) {
            eq_fail('Trop de tentatives de connexion. Réessayez dans quelques minutes.', 429);
        }

        // Portail de tests actif : on refuse AVANT de vérifier le mot de passe (pas d'oracle
        // « mot de passe correct mais portail fermé »), sauf compte administrateur ou session testeur.
        $gateBlocksStudents = eq_gate_is_enabled() && !eq_gate_is_tester_unlocked();

        $hasStatusCols = eq_column_exists('joueurs', 'statut');
        $loginCols = $hasStatusCols ? 'id, role, statut, motif_suspension, password_hash' : 'id, role, password_hash';
        $row = $email !== ''
            ? eq_query("SELECT {$loginCols} FROM joueurs WHERE email = ?", [$email])->fetch()
            : false;

        $needsRehash = false;
        $valid = false;
        $isAdminRow = $row && $row['role'] === 'admin';
        if ($isAdminRow) {
            $valid = eq_check_password($password, (string)$row['password_hash'], $needsRehash);
        } elseif ($row && !$gateBlocksStudents) {
            $valid = eq_check_password($password, (string)$row['password_hash'], $needsRehash);
        } else {
            // E-mail inconnu, ou compte élève alors que le portail est fermé : temps bcrypt égalisé
            eq_dummy_password_verify($password);
        }
        if ($gateBlocksStudents && !($isAdminRow && $valid)) {
            // Portail fermé : réponse UNIQUE (inconnu, élève, ou admin avec mauvais mot de passe) →
            // ni oracle « mot de passe correct », ni oracle « cet e-mail est administrateur ».
            eq_counter_hit($keyIp, EQ_LOGIN_WINDOW);
            eq_log_auth_event($isAdminRow ? 'login_admin' : 'login_eleve', false, [
                'email'  => $email,
                'role'   => $row ? (string)$row['role'] : 'eleve',
                'reason' => $isAdminRow ? 'bad_password' : 'gate_locked',
            ]);
            usleep(300000);
            eq_fail('Accès restreint : le site est actuellement en phase de tests privés.', 503, ['gateLocked' => true]);
        }

        if (!$valid) {
            $newMail = $preMail;
            $newIp = eq_counter_hit($keyIp, EQ_LOGIN_WINDOW);
            $isTargetAdmin = $row && ($row['role'] ?? '') === 'admin';
            eq_log_auth_event($isTargetAdmin ? 'login_admin' : 'login_eleve', false, [
                'email'   => $email,
                'role'    => $row ? (string)$row['role'] : 'eleve',
                'reason'  => $row ? 'bad_password' : 'unknown_email',
                'counter' => max($newMail, $newIp),
            ]);
            if ($isTargetAdmin) {
                eq_append_server_audit($email, 'login_fail', 'Échec de connexion sur un compte administrateur');
            }
            usleep(300000);
            eq_fail('Email ou mot de passe incorrect.', 401);
        }

        if ($hasStatusCols && (($row['statut'] ?? 'actif') === 'suspendu')) {
            eq_log_auth_event($isAdminRow ? 'login_admin' : 'login_eleve', false, [
                'email'  => $email,
                'role'   => (string)$row['role'],
                'reason' => 'account_suspended',
            ]);
            $reason = trim((string)($row['motif_suspension'] ?? ''));
            $msg = $reason !== ''
                ? 'Ce compte est temporairement suspendu : ' . $reason
                : 'Ce compte est temporairement suspendu. Contactez un administrateur.';
            eq_fail($msg, 403, ['suspended' => true]);
        }

        // V-19 : mot de passe temporaire (réinitialisation, compte créé par un enseignant) expiré.
        // Vérifié APRÈS le mot de passe : aucun oracle pour un tiers qui ne le connaît pas.
        if (eq_temp_password_expired((int)$row['id'])) {
            eq_log_auth_event($isAdminRow ? 'login_admin' : 'login_eleve', false, [
                'email'  => $email,
                'role'   => (string)$row['role'],
                'reason' => 'temp_password_expired',
            ]);
            eq_fail('Mot de passe temporaire expiré : demandez-en un nouveau à votre enseignant ou à un administrateur.', 403, ['tempPasswordExpired' => true]);
        }

        // Mot de passe saisi en clair dans phpMyAdmin ou ancien algorithme → haché en bcrypt
        if ($needsRehash) {
            eq_query('UPDATE joueurs SET password_hash = ? WHERE id = ?', [password_hash($password, PASSWORD_DEFAULT), (int)$row['id']]);
        }
        eq_counter_clear($keyMail);
        eq_counter_clear($keyMailGlobal);
        eq_counter_hit($keyKnown, 30 * 86400); // mémorise l'IP de confiance 30 jours
        eq_auth_success((int)$row['id'], 'login');
        break;
    }

    case 'register': {
        $normEmail = eq_normalize_email($in['email'] ?? '');
        if (!eq_gate_is_allowed()) {
            eq_log_auth_event('register', false, [
                'email'  => $normEmail,
                'role'   => 'eleve',
                'reason' => 'gate_locked',
            ]);
            eq_fail('Accès restreint : le site est actuellement en phase de tests privés.', 503, ['gateLocked' => true]);
        }
        if (eq_site_config('allowRegistration', true) === false) {
            eq_log_auth_event('register', false, [
                'email'  => $normEmail,
                'role'   => 'eleve',
                'reason' => 'registration_disabled',
            ]);
            eq_fail('Les inscriptions sont temporairement fermées par l\'administrateur.', 403);
        }
        // RGPD art. 8 + loi Informatique et Libertés art. 45 : en dessous de 15 ans, accord parental requis
        if (($in['ageOk'] ?? false) !== true) {
            eq_fail('Confirme que tu as 15 ans ou plus, ou qu\'un parent est d\'accord pour créer ce compte.', 400);
        }
        $keyReg = 'eq_reg_ip:' . eq_counter_hash(eq_client_ip_bucket());
        // Réservation atomique avant création (anti requêtes parallèles)
        $cntReg = eq_counter_hit($keyReg, EQ_REGISTER_WINDOW);
        if ($cntReg > eq_privacy_int('registerMaxPerIpPerHour', EQ_REGISTER_MAX_PER_IP, 1, 500)) {
            eq_log_auth_event('rate_limit', false, [
                'email'   => $normEmail,
                'role'    => 'eleve',
                'reason'  => 'register_rate_limited',
                'counter' => $cntReg,
            ]);
            eq_fail('Trop de créations de comptes depuis cette adresse. Réessayez plus tard.', 429);
        }
        $res = eq_create_account(
            is_string($in['email'] ?? null) ? $in['email'] : '',
            is_string($in['username'] ?? null) ? $in['username'] : '',
            is_string($in['password'] ?? null) ? $in['password'] : '',
            'eleve'
        );
        if (is_string($res)) {
            $exists = ($res === 'Cet e-mail est déjà utilisé.');
            eq_log_auth_event('register', false, [
                'email'   => $normEmail,
                'role'    => 'eleve',
                'reason'  => $exists ? 'email_exists' : 'invalid_input',
                'counter' => $cntReg,
            ]);
            if ($exists) {
                // V-15 : ni code 409 ni message « déjà utilisé » pour un visiteur anonyme (énumération des e-mails).
                // Le coût d'un bcrypt est payé aussi dans ce cas : la durée de réponse ne trahit plus l'existence.
                password_hash(is_string($in['password'] ?? null) ? substr($in['password'], 0, EQ_PASSWORD_MAX_LEN) : '', PASSWORD_DEFAULT);
                eq_fail('Impossible de créer ce compte avec ces informations. Si vous avez déjà un compte, connectez-vous.', 400);
            }
            eq_fail($res, 400);
        }
        // Preuve de la déclaration (article 7.1 du RGPD), conservée avec le compte et incluse dans l'export
        try {
            eq_upsert('donnees_joueur', [
                'joueur_id'  => $res,
                'cle'        => 'rgpd_inscription',
                'valeur'     => json_encode(['ageOuAccordParental' => true, 'le' => gmdate('Y-m-d\TH:i:s\Z')]),
                'modifie_le' => eq_now(),
            ], ['joueur_id', 'cle']);
        } catch (Throwable $e) {
            error_log('[EDUQUEST] rgpd_inscription: ' . $e->getMessage());
        }
        // Autorise la migration initiale unique de la progression invité vers ce nouveau compte (120 s max)
        $_SESSION['eq_guest_migration_uid'] = $res;
        $_SESSION['eq_guest_migration_until'] = time() + 120;
        eq_auth_success($res, 'register');
        break;
    }

    case 'logout': {
        $prevUser = eq_current_user();
        if ($prevUser) {
            eq_log_auth_event('logout', true, [
                'email'  => (string)$prevUser['email'],
                'role'   => (string)$prevUser['role'],
                'reason' => 'ok',
            ]);
        }
        eq_clear_remember_cookie($prevUser ? (int)$prevUser['id'] : null, false);
        unset(
            $_SESSION['uid'],
            $_SESSION['admin_panel_ok'],
            $_SESSION['pin_ok'],
            $_SESSION['pin_ver'],
            $_SESSION['pwfp'],
            $_SESSION['admin_last_active'],
            $_SESSION['sid_refreshed_at'],
            $_SESSION['ai_pending'],
            $_SESSION['auth_at'],
            $_SESSION['sess_gen']
        );
        session_regenerate_id(true);
        $csrf = eq_rotate_csrf();
        eq_json(['ok' => true, 'csrf' => $csrf]);
        break;
    }

    case 'logout_everywhere': {
        // « Déconnecter tous mes appareils » (V-06) : supprime tous les jetons « rester connecté » du
        // compte et ferme ses autres sessions PHP. L'appareil courant reste connecté avec un jeton neuf.
        $user = eq_current_user();
        if (!$user) {
            eq_fail('Aucune session active.', 401);
        }
        $uid = (int)$user['id'];
        $revoked = eq_revoke_all_devices($uid, true);
        session_regenerate_id(true);
        $csrf = eq_rotate_csrf();
        $pwRow = eq_query('SELECT password_hash FROM joueurs WHERE id = ?', [$uid])->fetch();
        if ($pwRow && !empty($pwRow['password_hash'])) {
            eq_issue_remember_cookie($uid, (string)$pwRow['password_hash']);
        }
        eq_log_auth_event('logout_all', true, [
            'email'  => (string)$user['email'],
            'role'   => (string)$user['role'],
            'reason' => 'user_request',
        ]);
        if ($user['role'] === 'admin') {
            eq_append_server_audit((string)$user['email'], 'sessions_revoked', 'Déconnexion de tous ses appareils');
        }
        eq_json(['ok' => true, 'csrf' => $csrf, 'revokedDevices' => $revoked]);
        break;
    }

    case 'lock_admin': {
        // Verrouille UNIQUEMENT le panneau d'administration : la session jeu ($_SESSION['uid']) reste active
        unset($_SESSION['admin_panel_ok'], $_SESSION['pin_ok'], $_SESSION['pin_ver'], $_SESSION['admin_last_active']);
        eq_json(['ok' => true, 'adminPanelUnlocked' => false]);
        break;
    }

    case 'unlock_admin': {
        // Déverrouille le panneau admin pour un administrateur déjà connecté au jeu (sans jamais le déconnecter du jeu en cas d'erreur)
        $user = eq_current_user();
        if (!$user || $user['role'] !== 'admin') {
            eq_fail('Accès réservé aux administrateurs.', 403);
        }
        $email = eq_normalize_email(is_string($in['email'] ?? null) ? $in['email'] : (string)$user['email']);
        $password = is_string($in['password'] ?? null) ? $in['password'] : '';
        $pin = trim(is_string($in['pin'] ?? null) ? $in['pin'] : '');
        if ($email !== eq_normalize_email((string)$user['email'])) {
            eq_fail('Utilisez l\'adresse e-mail de votre session administrateur active.', 401);
        }
        $ipBucket = eq_client_ip_bucket();
        $keyUnlock = 'eq_login_mail:' . eq_counter_hash($email) . ':' . eq_counter_hash($ipBucket);
        $maxUnlock = min(30, max(3, (int)eq_site_config('loginMaxAttempts', EQ_LOGIN_MAX_PER_EMAIL)));
        if (eq_counter_hit($keyUnlock, EQ_LOGIN_WINDOW) > $maxUnlock) {
            eq_log_auth_event('rate_limit', false, [
                'email'  => $email,
                'role'   => 'admin',
                'reason' => 'admin_unlock_rate_limited',
            ]);
            eq_fail('Trop de tentatives de déverrouillage. Réessayez dans quelques minutes.', 429);
        }
        $row = eq_query('SELECT password_hash FROM joueurs WHERE id = ?', [(int)$user['id']])->fetch();
        $needsRehash = false;
        if (!$row || !eq_check_password($password, (string)$row['password_hash'], $needsRehash)) {
            eq_log_auth_event('login_admin', false, [
                'email'  => $email,
                'role'   => 'admin',
                'reason' => 'bad_password',
            ]);
            eq_append_server_audit($email, 'login_fail', 'Échec de déverrouillage du panneau administrateur');
            usleep(300000);
            eq_fail('Mot de passe administrateur incorrect.', 401);
        }
        if (eq_totp_enabled((int)$user['id'])) {
            $totp = is_string($in['totp'] ?? null) ? $in['totp'] : '';
            if (!eq_totp_check_user((int)$user['id'], $totp)) {
                eq_log_auth_event('login_admin', false, [
                    'email'  => $email,
                    'role'   => 'admin',
                    'reason' => $totp === '' ? 'totp_missing' : 'bad_totp',
                ]);
                eq_append_server_audit($email, 'totp_fail', 'Code de double authentification absent ou incorrect');
                usleep(300000);
                eq_fail($totp === '' ? 'Code de double authentification requis.' : 'Code de double authentification incorrect.', 401, ['totpRequired' => true]);
            }
        }
        $pinLegacy = eq_admin_pin_is_legacy();
        if (eq_admin_pin_enabled()) {
            $sec = eq_get_global_json('admin_security');
            // V-23 : un PIN `sh2_` n'est accepté qu'ici, avec le mot de passe, puis converti aussitôt
            if ($pin === '' || strlen($pin) > 64 || !eq_verify_js_hash($pin, (string)($sec['pinHash'] ?? ''), $pinLegacy)) {
                eq_log_auth_event('pin_admin', false, [
                    'email'  => $email,
                    'role'   => 'admin',
                    'reason' => 'bad_pin',
                ]);
                eq_append_server_audit($email, 'pin_fail', 'Échec PIN au déverrouillage du panneau administrateur');
                usleep(300000);
                eq_fail('Code PIN administrateur incorrect.', 401);
            }
            if ($pinLegacy) {
                eq_upgrade_legacy_pin($pin, $email);
            }
            $_SESSION['pin_ok'] = true;
            $_SESSION['pin_ver'] = eq_admin_pin_version();
        }
        if ($needsRehash) {
            $newHash = password_hash($password, PASSWORD_DEFAULT);
            eq_query('UPDATE joueurs SET password_hash = ? WHERE id = ?', [$newHash, (int)$user['id']]);
            $_SESSION['pwfp'] = eq_password_fingerprint($newHash);
            eq_issue_remember_cookie((int)$user['id'], $newHash);
        }
        eq_counter_clear($keyUnlock);
        session_regenerate_id(true);
        $csrf = eq_rotate_csrf();
        $_SESSION['admin_panel_ok'] = true;
        $_SESSION['admin_last_active'] = time();
        eq_log_auth_event('login_admin', true, [
            'email'  => $email,
            'role'   => 'admin',
            'reason' => 'panel_unlock',
        ]);
        eq_append_server_audit($email, 'login_ok', 'Déverrouillage du panneau administrateur');
        eq_json([
            'ok'                 => true,
            'csrf'               => $csrf,
            'user'               => eq_public_user($user),
            'adminPanelUnlocked' => true,
            'pinUpgraded'        => $pinLegacy,
            'notice'             => $pinLegacy ? 'Ancien code PIN converti au format sécurisé (PBKDF2). Redéfinissez-le dans Sécurité → Code PIN.' : null,
            'state'              => eq_build_state($user),
            'gate'               => eq_gate_public_config(true),
            'generatedAt'        => eq_ms(),
        ]);
        break;
    }

    case 'ping_admin': {
        // Prolonge uniquement le minuteur d'inactivité du panneau admin tant que l'admin est actif sur admin.php
        $user = eq_current_user();
        $unlocked = (bool)($user && eq_is_admin($user));
        eq_json([
            'ok'                 => true,
            'unlocked'           => $unlocked,
            'adminPanelUnlocked' => $unlocked,
            'inactivityMinutes'  => (int)round(eq_admin_inactivity_seconds() / 60),
        ]);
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
        $isAdminUnlocked = (bool)($user && eq_is_admin($user));
        eq_json([
            'ok'                 => true,
            'user'               => eq_public_user($user),
            'adminPanelUnlocked' => $isAdminUnlocked,
            'state'              => eq_build_state($user),
            'gate'               => eq_gate_public_config($isAdminUnlocked),
            'generatedAt'        => eq_ms(),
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
        if (eq_counter_hit($keyProf, EQ_PROFILE_WINDOW) > EQ_PROFILE_MAX_PER_USER) {
            eq_fail('Trop de modifications de profil. Réessayez dans quelques minutes.', 429);
        }

        $patch = is_array($in['patch'] ?? null) ? $in['patch'] : [];
        if (array_key_exists('username', $patch)) {
            $username = eq_clean_username(is_scalar($patch['username']) ? (string)$patch['username'] : '');
            if ($username === '' || eq_str_len($username) > 100) {
                eq_fail('Le pseudo doit contenir entre 1 et 100 caractères.');
            }
            eq_query('UPDATE joueurs SET username = ? WHERE id = ?', [$username, (int)$user['id']]);
            eq_sync_profil((int)$user['id']);
        }
        if (!empty($patch['password'])) {
            $pw = is_string($patch['password']) ? $patch['password'] : '';
            if ($user['role'] === 'admin' && !eq_is_admin($user)) {
                eq_fail('Validation administrateur (PIN) requise pour modifier ce mot de passe.', 403);
            }
            // V-21 : politique commune (longueur minimale réglable, 72 octets max, mots de passe
            // courants refusés) + eq_validate_admin_password() pour les enseignants et admins.
            $pwErr = eq_password_policy_error($pw, (string)$user['role']);
            if ($pwErr !== null) {
                eq_fail($pwErr);
            }
            // SÉCURITÉ : mot de passe actuel exigé pour TOUS les rôles (une session volée ou laissée
            // ouverte ne permet plus de prendre définitivement le contrôle du compte).
            $currentPw = is_string($patch['currentPassword'] ?? null) ? $patch['currentPassword'] : '';
            $storedRow = eq_query('SELECT password_hash FROM joueurs WHERE id = ?', [(int)$user['id']])->fetch();
            $rehash = false;
            if (!$storedRow || !eq_check_password($currentPw, (string)$storedRow['password_hash'], $rehash)) {
                eq_fail('Mot de passe actuel requis et valide pour modifier le mot de passe.', 401);
            }
            if (eq_temp_password_expired((int)$user['id'])) {
                eq_fail('Mot de passe temporaire expiré : demandez-en un nouveau à votre enseignant ou à un administrateur.', 403, ['tempPasswordExpired' => true]);
            }
            if (!empty($user['doit_changer_mdp']) && hash_equals($currentPw, $pw)) {
                eq_fail('Le nouveau mot de passe doit être différent du mot de passe temporaire.');
            }
            $newHash = password_hash($pw, PASSWORD_DEFAULT);
            if (eq_column_exists('joueurs', 'doit_changer_mdp')) {
                eq_query('UPDATE joueurs SET password_hash = ?, doit_changer_mdp = 0 WHERE id = ?', [$newHash, (int)$user['id']]);
                eq_temp_password_clear_expiry((int)$user['id']);
            } else {
                eq_query('UPDATE joueurs SET password_hash = ? WHERE id = ?', [$newHash, (int)$user['id']]);
            }
            // Invalide les autres sessions/appareils du compte (jetons supprimés) et renouvelle celle-ci
            eq_clear_remember_cookie((int)$user['id'], true);
            if (eq_column_exists('joueurs', 'generation_sessions')) {
                $_SESSION['sess_gen'] = eq_session_generation((int)$user['id']);
            }
            session_regenerate_id(true);
            $_SESSION['pwfp'] = eq_password_fingerprint($newHash);
            eq_issue_remember_cookie((int)$user['id'], $newHash);
            if ($user['role'] === 'admin') {
                eq_append_server_audit((string)$user['email'], 'password_reset', 'Mot de passe administrateur mis à jour');
            }
        }
        eq_forget_user();
        eq_json(['ok' => true, 'data' => eq_public_user(eq_current_user())]);
        break;
    }

    case 'forgot_password': {
        // « Mot de passe oublié » sans e-mail sortant : la demande est tracée dans logs_audit et
        // apparaît dans le panneau admin (Système & SQL → Demandes de mot de passe oublié), où un
        // admin génère un mot de passe temporaire. Réponse identique que le compte existe ou non.
        $email = eq_normalize_email(is_string($in['email'] ?? null) ? $in['email'] : '');
        $ipKey = 'eq_forgot_ip:' . eq_counter_hash(eq_client_ip_bucket());
        if (eq_counter_hit($ipKey, 3600) > 5) {
            eq_fail('Trop de demandes. Réessayez plus tard.', 429);
        }
        $generic = ['ok' => true, 'message' => 'Demande transmise. Un administrateur ou ton enseignant va te donner un mot de passe temporaire.'];
        if ($email === '' || !filter_var($email, FILTER_VALIDATE_EMAIL)) {
            eq_fail('Indique l\'adresse e-mail de ton compte.', 400);
        }
        // Une seule demande tracée par compte et par 24 h (évite d'inonder le panneau)
        if (eq_counter_hit('eq_forgot_mail:' . eq_counter_hash($email), 86400) > 1) {
            eq_json($generic);
        }
        $row = eq_query('SELECT id FROM joueurs WHERE email = ?', [$email])->fetch();
        if ($row) {
            eq_log_audit_sql_only($email, 'reset_request', 'Demande de mot de passe oublié', 'joueur:' . (int)$row['id']);
        } else {
            usleep(200000);
        }
        eq_json($generic);
    }

    case 'totp_status': {
        $user = eq_current_user();
        if (!$user || !eq_is_admin($user)) {
            eq_fail('Accès réservé aux administrateurs.', 403);
        }
        $cfg = eq_totp_get((int)$user['id']);
        $admins = eq_query("SELECT id, username, email FROM joueurs WHERE role = 'admin' ORDER BY id")->fetchAll();
        $all = eq_totp_all();
        eq_json([
            'ok'        => true,
            'enabled'   => $cfg !== null,
            'enabledAt' => $cfg['enabledAt'] ?? null,
            'admins'    => array_map(static fn($a) => [
                'username' => (string)$a['username'],
                'email'    => (string)$a['email'],
                'totp'     => !empty($all[(string)$a['id']]['secret']),
            ], $admins),
        ]);
        break;
    }

    case 'export_my_data': {
        // V-12 : droit d'accès et de portabilité. Toutes les données du compte connecté, sans hash ni secret.
        if (!eq_gate_is_allowed()) {
            eq_fail('Accès restreint : le site est actuellement en phase de tests privés.', 503, ['gateLocked' => true]);
        }
        $user = eq_current_user();
        if (!$user) {
            eq_fail('Aucune session active.', 401);
        }
        if (eq_counter_hit('eq_export:' . (int)$user['id'], 3600) > 10) {
            eq_fail('Trop d\'exports de données. Réessayez plus tard.', 429);
        }
        $export = eq_export_account_data($user);
        eq_log_auth_event('export_data', true, [
            'email'  => (string)$user['email'],
            'role'   => (string)$user['role'],
            'userId' => (int)$user['id'],
            'reason' => 'user_request',
        ]);
        eq_json([
            'ok'       => true,
            'filename' => 'eduquest-mes-donnees-' . gmdate('Ymd-His') . '.json',
            'data'     => $export,
        ]);
        break;
    }

    case 'totp_setup': {
        // Prépare un secret (en session) : il n'est enregistré qu'après vérification d'un premier code
        $user = eq_current_user();
        if (!$user || !eq_is_admin($user)) {
            eq_fail('Accès réservé aux administrateurs.', 403);
        }
        $secret = eq_totp_new_secret();
        $_SESSION['totp_pending'] = $secret;
        eq_json(['ok' => true, 'secret' => $secret, 'uri' => eq_totp_uri($secret, (string)$user['email'])]);
        break;
    }

    case 'totp_enable': {
        $user = eq_current_user();
        if (!$user || !eq_is_admin($user)) {
            eq_fail('Accès réservé aux administrateurs.', 403);
        }
        $secret = (string)($_SESSION['totp_pending'] ?? '');
        $code = is_string($in['code'] ?? null) ? $in['code'] : '';
        if ($secret === '') {
            eq_fail('Générez d\'abord un nouveau secret.', 400);
        }
        if (eq_counter_hit('eq_totp_setup:' . (int)$user['id'], 900) > 10) {
            eq_fail('Trop d\'essais. Réessayez dans quelques minutes.', 429);
        }
        $counter = eq_totp_verify($secret, $code);
        if ($counter === null) {
            eq_fail('Code incorrect : vérifiez l\'heure de votre téléphone et réessayez.', 400);
        }
        eq_totp_save((int)$user['id'], ['secret' => $secret, 'enabledAt' => date('c'), 'lastCounter' => $counter]);
        unset($_SESSION['totp_pending']);
        eq_append_server_audit((string)$user['email'], 'totp_enable', 'Double authentification activée');
        eq_json(['ok' => true, 'enabled' => true]);
        break;
    }

    case 'totp_disable': {
        // Désactive SA double authentification (code actuel exigé) ou celle d'un autre admin
        // qui a perdu son téléphone (mot de passe de l'admin courant exigé).
        $user = eq_current_user();
        if (!$user || !eq_is_admin($user)) {
            eq_fail('Accès réservé aux administrateurs.', 403);
        }
        $targetEmail = eq_normalize_email(is_string($in['email'] ?? null) ? $in['email'] : '');
        if ($targetEmail === '' || $targetEmail === eq_normalize_email((string)$user['email'])) {
            $code = is_string($in['code'] ?? null) ? $in['code'] : '';
            if (!eq_totp_check_user((int)$user['id'], $code)) {
                eq_fail('Code de double authentification incorrect.', 400);
            }
            eq_totp_save((int)$user['id'], null);
            eq_append_server_audit((string)$user['email'], 'totp_disable', 'Double authentification désactivée');
            eq_json(['ok' => true, 'enabled' => false]);
        }
        $pw = is_string($in['confirmPassword'] ?? null) ? $in['confirmPassword'] : '';
        if (eq_counter_hit('eq_admin_reauth:' . (int)$user['id'], 900) > 5) {
            eq_fail('Trop d\'essais. Réessayez dans quelques minutes.', 429);
        }
        $hash = (string)eq_query('SELECT password_hash FROM joueurs WHERE id = ?', [(int)$user['id']])->fetchColumn();
        if ($pw === '' || strlen($pw) > EQ_PASSWORD_MAX_LEN || !password_verify($pw, $hash)) {
            eq_append_server_audit((string)$user['email'], 'totp_reset_denied', 'Mot de passe incorrect (cible : ' . $targetEmail . ')');
            eq_fail('Mot de passe de confirmation incorrect.', 403, ['reauthRequired' => true]);
        }
        $target = eq_query("SELECT id FROM joueurs WHERE email = ? AND role = 'admin'", [$targetEmail])->fetch();
        if (!$target) {
            eq_fail('Administrateur introuvable.', 404);
        }
        eq_totp_save((int)$target['id'], null);
        eq_append_server_audit((string)$user['email'], 'totp_reset', 'Double authentification réinitialisée pour ' . $targetEmail);
        eq_json(['ok' => true, 'enabled' => false]);
        break;
    }

    case 'delete_my_account': {
        // V-12 : droit à l'effacement. Mot de passe actuel ET confirmation explicite exigés ; le dernier
        // administrateur ne peut pas se supprimer. Même routine d'effacement que l'admin (eq_erase_account).
        $user = eq_current_user();
        if (!$user) {
            eq_fail('Aucune session active.', 401);
        }
        $uid = (int)$user['id'];
        if (eq_counter_hit('eq_delself:' . $uid, EQ_PROFILE_WINDOW) > 8) {
            eq_fail('Trop de tentatives. Réessayez dans quelques minutes.', 429);
        }
        $pw = is_string($in['password'] ?? null) ? $in['password'] : '';
        $row = eq_query('SELECT password_hash FROM joueurs WHERE id = ?', [$uid])->fetch();
        $rehash = false;
        if ($pw === '' || !$row || !eq_check_password($pw, (string)$row['password_hash'], $rehash)) {
            usleep(300000);
            eq_fail('Mot de passe actuel requis et valide pour supprimer le compte.', 401);
        }
        if (($in['confirm'] ?? null) !== true) {
            eq_fail('Confirmation requise pour supprimer définitivement le compte.', 400);
        }
        if ($user['role'] === 'admin') {
            $admins = (int)eq_query("SELECT COUNT(*) FROM joueurs WHERE role = 'admin'")->fetchColumn();
            if ($admins <= 1) {
                eq_fail('Impossible de supprimer le dernier administrateur.', 409);
            }
        }
        try {
            eq_erase_account($user);
        } catch (Throwable $e) {
            error_log('[EDUQUEST delete_my_account] ' . $e->getMessage());
            eq_fail('Impossible de supprimer le compte.', 500);
        }
        eq_append_server_audit('compte-supprime', 'account_self_deleted', 'Suppression du compte #' . $uid . ' à la demande de son titulaire');
        eq_log_auth_event('account_deleted', true, ['role' => (string)$user['role'], 'reason' => 'self_service']);
        eq_clear_remember_cookie($uid, true);
        unset(
            $_SESSION['uid'], $_SESSION['admin_panel_ok'], $_SESSION['pin_ok'], $_SESSION['pin_ver'], $_SESSION['pwfp'],
            $_SESSION['admin_last_active'], $_SESSION['sid_refreshed_at'], $_SESSION['ai_pending'], $_SESSION['auth_at'], $_SESSION['sess_gen']
        );
        session_regenerate_id(true);
        $csrf = eq_rotate_csrf();
        eq_json(['ok' => true, 'deleted' => true, 'csrf' => $csrf]);
        break;
    }

    case 'verify_pin': {
        $user = eq_current_user();
        if (!$user || $user['role'] !== 'admin') {
            eq_log_auth_event('pin_admin', false, [
                'email'  => $user ? (string)$user['email'] : '',
                'role'   => $user ? (string)$user['role'] : 'visiteur',
                'reason' => 'forbidden',
            ]);
            eq_fail('Accès réservé aux administrateurs.', 403);
        }
        if (eq_totp_enabled((int)$user['id'])) {
            // Double authentification activée : le PIN seul ne suffit plus (unlock_admin exige le code)
            eq_fail('Double authentification activée : déverrouillez avec mot de passe et code.', 403, ['totpRequired' => true]);
        }
        if (!eq_admin_pin_enabled()) {
            // Sans PIN configuré, verify_pin ne prouve rien : on n'ouvre JAMAIS le panneau ici
            // (une session admin volée suffirait). Le déverrouillage passe par unlock_admin (mot de passe exigé).
            eq_log_auth_event('pin_admin', false, [
                'email'  => (string)$user['email'],
                'role'   => 'admin',
                'reason' => 'pin_not_configured',
            ]);
            eq_fail('Code PIN non configuré : déverrouillez le panneau avec votre mot de passe.', 403);
        }
        if (eq_admin_pin_is_legacy()) {
            // V-23 : l'ancien format SHA-256 ne suffit plus seul (une session restaurée par cookie
            // ne prouve pas le mot de passe) : déverrouillage par mot de passe + PIN, qui le convertit.
            eq_log_auth_event('pin_admin', false, [
                'email'  => (string)$user['email'],
                'role'   => 'admin',
                'reason' => 'legacy_pin_format',
            ]);
            eq_fail(EQ_LEGACY_PIN_MESSAGE, 403, ['pinReconfigureRequired' => true]);
        }
        $key = 'eq_pin:' . (int)$user['id'];
        // Réservation atomique avant vérification + plafond global (le PIN est partagé par tous les admins)
        $cntPin = eq_counter_hit($key, EQ_LOGIN_WINDOW);
        $cntPinGlobal = eq_counter_get('eq_pin_global'); // n'augmente qu'en cas d'échec (voir plus bas)
        if ($cntPin > 5 || $cntPinGlobal >= 15) {
            eq_log_auth_event('rate_limit', false, [
                'email'   => (string)$user['email'],
                'role'    => 'admin',
                'reason'  => 'pin_rate_limited',
                'counter' => $cntPin,
            ]);
            eq_fail('Trop d\'essais de code PIN. Réessayez dans quelques minutes.', 429);
        }
        $sec = eq_get_global_json('admin_security');
        $pin = trim(is_string($in['pin'] ?? null) ? $in['pin'] : '');
        if ($pin === '' || strlen($pin) > 64 || !eq_verify_js_hash($pin, (string)($sec['pinHash'] ?? ''))) {
            $newPinCnt = $cntPin;
            eq_counter_hit('eq_pin_global', EQ_LOGIN_WINDOW);
            eq_log_auth_event('pin_admin', false, [
                'email'   => (string)$user['email'],
                'role'    => 'admin',
                'reason'  => 'bad_pin',
                'counter' => $newPinCnt,
            ]);
            eq_append_server_audit((string)$user['email'], 'pin_fail', 'Échec de vérification du code PIN administrateur');
            usleep(300000);
            eq_fail('Code PIN administrateur incorrect.', 401);
        }
        eq_counter_clear($key);
        // Élévation de privilège : nouvel identifiant de session + nouveau jeton CSRF
        session_regenerate_id(true);
        $csrf = eq_rotate_csrf();
        $_SESSION['admin_panel_ok'] = true;
        $_SESSION['pin_ok'] = true;
        $_SESSION['pin_ver'] = eq_admin_pin_version();
        $_SESSION['admin_last_active'] = time();
        eq_log_auth_event('pin_admin', true, [
            'email'  => (string)$user['email'],
            'role'   => 'admin',
            'reason' => 'ok',
        ]);
        eq_append_server_audit((string)$user['email'], 'pin_ok', 'Code PIN administrateur validé');
        eq_json([
            'ok'                 => true,
            'csrf'               => $csrf,
            'adminPanelUnlocked' => true,
            'state'              => eq_build_state($user),
            'gate'               => eq_gate_public_config(true),
            'generatedAt'        => eq_ms(),
        ]);
        break;
    }

    default:
        eq_fail('Action inconnue.', 400);
}

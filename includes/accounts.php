<?php
/* =============================================================================
   ACCOUNTS.PHP — EDUQUEST v3.4.0 — Gestion sécurisée des comptes utilisateurs
   -----------------------------------------------------------------------------
   - E-mail et pseudo : stockés en clair (visibles dans phpMyAdmin et admin.php).
   - Mot de passe : haché via password_hash() (bcrypt), jamais conservé en clair.
   - Protection anti-énumération : eq_dummy_password_verify() égalise le temps
     de réponse lorsque l'e-mail demandé n'existe pas.

   Premier administrateur (audit V-22) : script en ligne de commande qui hache
   directement le mot de passe, sans jamais l'écrire en clair dans la base :
     php outils/create-admin.php vous@exemple.fr "Admin"
   Repli historique (phpMyAdmin, mot de passe saisi en clair dans password_hash) :
   accepté UNIQUEMENT tant qu'aucun administrateur ne possède de mot de passe
   haché (amorçage), puis remplacé par un hash bcrypt dès la première connexion.
   Ensuite, toute valeur en clair est refusée et journalisée.

   Politique des NOUVEAUX mots de passe (audit V-21) : eq_password_policy_error().
   Les comptes existants se connectent toujours avec leur mot de passe actuel.
   ============================================================================= */

const EQ_PASSWORD_MIN_LEN = 6;          // Plancher absolu (réglage admin minimum, ancien défaut)
const EQ_PASSWORD_DEFAULT_MIN_LEN = 8;  // Défaut pour les nouveaux mots de passe élèves (V-21)
const EQ_PASSWORD_MIN_LEN_CAP = 64;     // Plafond du réglage admin `minPasswordLength`
const EQ_PASSWORD_MAX_LEN = 128;        // Longueur maximale acceptée à la CONNEXION (comptes existants)
const EQ_PASSWORD_MAX_BYTES = 72;       // bcrypt ignore tout au-delà de 72 octets : plafond des NOUVEAUX mots de passe

/** Longueur minimale de mot de passe configurée par l'admin (6 à 64 caractères, défaut 8). */
function eq_min_password_length(): int
{
    if (function_exists('eq_site_config') && function_exists('eq_db_ready') && eq_db_ready()) {
        $raw = eq_site_config('minPasswordLength', EQ_PASSWORD_DEFAULT_MIN_LEN);
        if (is_numeric($raw)) {
            return min(EQ_PASSWORD_MIN_LEN_CAP, max(EQ_PASSWORD_MIN_LEN, (int)$raw));
        }
    }
    return EQ_PASSWORD_DEFAULT_MIN_LEN;
}

/**
 * Mot de passe temporaire généré (« Eq » + caractères non ambigus + 2 chiffres) d'au moins
 * max(12, minPasswordLength) caractères, pour rester conforme au réglage admin de longueur minimale.
 */
function eq_generate_temp_password(): string
{
    $alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789';
    $total = max(12, eq_min_password_length());
    $temp = 'Eq';
    for ($i = 0; $i < $total - 4; $i++) {
        $temp .= $alphabet[random_int(0, strlen($alphabet) - 1)];
    }
    return $temp . (string)random_int(10, 99);
}

/** Vrai si le mot de passe figure dans la liste intégrée des mots de passe courants (insensible à la casse). */
function eq_password_is_common(string $password): bool
{
    static $list = null;
    if ($list === null) {
        $raw = @include __DIR__ . '/common-passwords.php';
        $list = is_array($raw) ? array_fill_keys(array_map('strval', $raw), true) : [];
    }
    $lower = function_exists('mb_strtolower') ? mb_strtolower(trim($password), 'UTF-8') : strtolower(trim($password));
    return isset($list[$lower]);
}

/**
 * Politique commune des NOUVEAUX mots de passe (inscription, changement, mot de passe fixé par
 * un admin, création de compte). Retourne null si valide, sinon le message d'erreur à afficher.
 * Élève : longueur minimale réglable (défaut 8). Enseignant / admin : en plus
 * eq_validate_admin_password() (lettre + chiffre). Tous : 72 octets maximum, pas de mot de passe courant.
 */
function eq_password_policy_error(string $password, string $role = 'eleve'): ?string
{
    $minPw = eq_min_password_length();
    $len = function_exists('mb_strlen') ? mb_strlen($password, 'UTF-8') : strlen($password);
    if ($len < $minPw) {
        return "Le mot de passe doit contenir au moins {$minPw} caractères.";
    }
    if (strlen($password) > EQ_PASSWORD_MAX_BYTES) {
        return 'Mot de passe trop long : 72 octets maximum (environ 72 caractères sans accents, moins avec des accents ou des emojis). Au-delà, la fin serait ignorée par le hachage.';
    }
    if (eq_password_is_common($password)) {
        return 'Ce mot de passe est trop courant et facile à deviner : choisissez-en un autre.';
    }
    if (($role === 'admin' || $role === 'enseignant') && function_exists('eq_validate_admin_password')) {
        return eq_validate_admin_password($password);
    }
    return null;
}

/** Solde initial de pièces configuré par l'admin pour les nouveaux comptes (défaut 30). */
function eq_starting_coins(): int
{
    if (function_exists('eq_get_global_json') && function_exists('eq_db_ready') && eq_db_ready()) {
        $ad = eq_get_global_json('admin_data');
        if (is_array($ad) && isset($ad['rewards']['startingCoins']) && is_numeric($ad['rewards']['startingCoins'])) {
            return min(5000, max(0, (int)$ad['rewards']['startingCoins']));
        }
    }
    return 30;
}

// Hash bcrypt factice utilisé pour égaliser le temps de réponse si l'e-mail n'existe pas (anti-énumération)
const EQ_DUMMY_BCRYPT = '$2y$10$usesomesillystringfore7hnbRJHxXVLeakoG8K30oukPsA.ztMG';

/** Normalise un e-mail (minuscules, sans espaces). */
function eq_normalize_email($email): string
{
    return strtolower(trim((string)$email));
}

/**
 * Exécute une vérification bcrypt factice (résistance aux attaques temporelles).
 * Le hash factice est généré avec PASSWORD_DEFAULT afin que son coût suive celui des vrais
 * hashs (PHP 8.4+ passe bcrypt à cost=12 : un hash figé en cost=10 trahirait les e-mails inconnus).
 */
function eq_dummy_password_verify(string $password): void
{
    static $dummy = null;
    if ($dummy === null) {
        $dummy = password_hash('eduquest-dummy-' . bin2hex(random_bytes(8)), PASSWORD_DEFAULT);
    }
    password_verify(substr($password, 0, EQ_PASSWORD_MAX_LEN), $dummy ?: EQ_DUMMY_BCRYPT);
}

/**
 * Nettoie un pseudo : supprime les caractères de contrôle ASCII/Unicode et les caractères de
 * format invisibles (bidi U+202A-202E, U+2066-2069, zero-width…) qui permettent l'usurpation visuelle.
 */
function eq_clean_username(string $username): string
{
    // Conserve U+200D (ZWJ) pour ne pas casser les emojis composés (ex. 👨‍👩‍👧)
    $clean = preg_replace('/(?:(?!\x{200D})[\p{Cc}\p{Cf}\p{Zl}\p{Zp}])+/u', ' ', $username);
    if ($clean === null) {
        $clean = preg_replace('/[\x00-\x1F\x7F]+/', ' ', $username) ?? '';
    }
    if (class_exists('Normalizer') && function_exists('normalizer_normalize')) { // V-47 : extension intl facultative
        $clean = Normalizer::normalize($clean, Normalizer::FORM_KC) ?: $clean;
    }
    return trim(preg_replace('/\s{2,}/u', ' ', $clean) ?? $clean);
}

/**
 * Vérifie un mot de passe. Accepte aussi un mot de passe saisi en clair dans
 * phpMyAdmin (compte créé à la main) : $needsRehash passe alors à true.
 */
function eq_check_password(string $password, string $stored, bool &$needsRehash = false): bool
{
    if ($password === '' || strlen($password) > EQ_PASSWORD_MAX_LEN || trim($stored) === '') {
        eq_dummy_password_verify($password);
        return false;
    }
    $info = password_get_info($stored);
    if (!empty($info['algo'])) {
        $needsRehash = password_needs_rehash($stored, PASSWORD_DEFAULT);
        return password_verify($password, $stored);
    }
    // Valeur qui n'est pas un hash : mot de passe provisoire saisi à la main dans phpMyAdmin
    // (exige au moins 6 caractères pour éviter les mots de passe vides ou triviaux).
    // Audit V-22 : accepté SEULEMENT pendant l'amorçage (aucun administrateur ne possède encore de
    // mot de passe haché). Ensuite refusé et journalisé : utiliser outils/create-admin.php.
    // SÉCURITÉ (anti « pass-the-hash ») : une valeur ressemblant à un ancien hash (MD5, SHA-1,
    // SHA-256, crypt « $… », base64 long) n'est JAMAIS acceptée comme mot de passe en clair :
    // quiconque lirait la base pourrait sinon se connecter en soumettant la chaîne stockée.
    $looksLikeHash = preg_match('/^[a-f0-9]{32,128}$/i', $stored) === 1
        || str_starts_with($stored, '$')
        || preg_match('/^[A-Za-z0-9+\/=]{40,}$/', $stored) === 1;
    if ($looksLikeHash) {
        eq_dummy_password_verify($password);
        return false;
    }
    eq_dummy_password_verify($password); // égalise le temps de réponse avec un compte haché
    if (!eq_plaintext_bootstrap_allowed()) {
        $msg = 'Mot de passe en clair refusé dans joueurs.password_hash (un administrateur haché existe déjà) : '
            . 'recréer le compte avec outils/create-admin.php ou réinitialiser son mot de passe.';
        error_log('[EDUQUEST] ' . $msg);
        if (function_exists('eq_log_audit_event')) {
            try {
                eq_log_audit_event('systeme', 'plaintext_password_refused', $msg, 'joueurs');
            } catch (Throwable $e) {
                // Journal indisponible : error_log ci-dessus suffit
            }
        }
        return false;
    }
    $needsRehash = true;
    return strlen($stored) >= EQ_PASSWORD_MIN_LEN && hash_equals($stored, $password);
}

/**
 * Amorçage (audit V-22) : vrai tant qu'AUCUN compte administrateur ne possède de mot de passe
 * haché (installation neuve où le premier admin a été saisi en clair dans phpMyAdmin).
 */
function eq_plaintext_bootstrap_allowed(): bool
{
    try {
        $hashes = eq_query("SELECT password_hash FROM joueurs WHERE role = 'admin'")->fetchAll(PDO::FETCH_COLUMN);
    } catch (Throwable $e) {
        return false;
    }
    foreach ($hashes as $h) {
        $info = password_get_info((string)$h);
        if (!empty($info['algo'])) {
            return false;
        }
    }
    return true;
}

/**
 * Crée un compte (mot de passe haché).
 * @return int|string identifiant du compte créé, ou message d'erreur
 */
function eq_create_account(string $email, string $username, string $password, string $role = 'eleve'): int|string
{
    $email = eq_normalize_email($email);
    $username = eq_clean_username($username);
    $len = function_exists('mb_strlen') ? mb_strlen($username, 'UTF-8') : strlen($username);
    if (!filter_var($email, FILTER_VALIDATE_EMAIL) || strlen($email) > 191) {
        return 'Adresse e-mail invalide.';
    }
    if ($username === '' || $len > 100) {
        return 'Le pseudo doit contenir entre 1 et 100 caractères.';
    }
    $safeRoleForPolicy = in_array($role, ['admin', 'enseignant'], true) ? $role : 'eleve';
    $pwErr = eq_password_policy_error($password, $safeRoleForPolicy);
    if ($pwErr !== null) {
        return $pwErr;
    }
    if (eq_query('SELECT 1 FROM joueurs WHERE email = ?', [$email])->fetchColumn()) {
        return 'Cet e-mail est déjà utilisé.';
    }
    $safeRole = function_exists('eq_normalize_role')
        ? eq_normalize_role($role)
        : ($role === 'admin' ? 'admin' : ($role === 'enseignant' ? 'enseignant' : 'eleve'));
    $defNiv = (function_exists('eq_site_config') && is_string(eq_site_config('defaultNiveau', '6eme')))
        ? (string)eq_site_config('defaultNiveau', '6eme')
        : '6eme';
    $defFil = (function_exists('eq_site_config') && is_string(eq_site_config('defaultFiliere', 'generale')))
        ? (string)eq_site_config('defaultFiliere', 'generale')
        : 'generale';
    $startCoins = eq_starting_coins();
    try {
        eq_query(
            'INSERT INTO joueurs (email, username, password_hash, role, niveau, filiere, coins, cree_le) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
            [$email, $username, password_hash($password, PASSWORD_DEFAULT), $safeRole, $defNiv ?: '6eme', $defFil ?: 'generale', $startCoins, eq_now()]
        );
    } catch (PDOException $e) {
        // Inscriptions concurrentes : la contrainte UNIQUE(email) tranche → message 409 propre
        if ((string)$e->getCode() === '23000') {
            return 'Cet e-mail est déjà utilisé.';
        }
        throw $e;
    }
    return (int)eq_pdo()->lastInsertId();
}

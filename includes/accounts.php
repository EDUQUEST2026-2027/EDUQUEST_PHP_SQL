<?php
/* =============================================================================
   ACCOUNTS.PHP — EDUQUEST v2.1.2 — Gestion sécurisée des comptes utilisateurs
   -----------------------------------------------------------------------------
   - E-mail et pseudo : stockés en clair (visibles dans phpMyAdmin et admin.php).
   - Mot de passe : haché via password_hash() (bcrypt), jamais conservé en clair.
   - Protection anti-énumération : eq_dummy_password_verify() égalise le temps
     de réponse lorsque l'e-mail demandé n'existe pas.

   Premier administrateur créé manuellement dans phpMyAdmin :
     INSERT INTO joueurs (email, username, password_hash, role)
     VALUES ('vous@exemple.fr', 'Admin', 'MotDePasseProvisoire1', 'admin');
   Le mot de passe provisoire saisi en clair n'est accepté qu'UNE seule fois,
   puis automatiquement remplacé par un hash bcrypt dès la première connexion.
   ============================================================================= */

const EQ_PASSWORD_MIN_LEN = 6;
const EQ_PASSWORD_MAX_LEN = 128;

/** Longueur minimale de mot de passe configurée par l'admin (6 à 32 caractères, défaut 6). */
function eq_min_password_length(): int
{
    if (function_exists('eq_site_config') && function_exists('eq_db_ready') && eq_db_ready()) {
        $raw = eq_site_config('minPasswordLength', EQ_PASSWORD_MIN_LEN);
        if (is_numeric($raw)) {
            return min(32, max(EQ_PASSWORD_MIN_LEN, (int)$raw));
        }
    }
    return EQ_PASSWORD_MIN_LEN;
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
    if (class_exists('Normalizer')) {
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
    $needsRehash = true;
    eq_dummy_password_verify($password); // égalise le temps de réponse avec un compte haché
    return strlen($stored) >= EQ_PASSWORD_MIN_LEN && hash_equals($stored, $password);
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
    $minPw = eq_min_password_length();
    if (strlen($password) < $minPw || strlen($password) > EQ_PASSWORD_MAX_LEN) {
        return "Le mot de passe doit contenir entre {$minPw} et " . EQ_PASSWORD_MAX_LEN . ' caractères.';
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

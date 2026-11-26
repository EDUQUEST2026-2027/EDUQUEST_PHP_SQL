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

// Hash bcrypt factice utilisé pour égaliser le temps de réponse si l'e-mail n'existe pas (anti-énumération)
const EQ_DUMMY_BCRYPT = '$2y$10$usesomesillystringfore7hnbRJHxXVLeakoG8K30oukPsA.ztMG';

/** Normalise un e-mail (minuscules, sans espaces). */
function eq_normalize_email($email): string
{
    return strtolower(trim((string)$email));
}

/** Exécute une vérification bcrypt factice (résistance aux attaques temporelles). */
function eq_dummy_password_verify(string $password): void
{
    password_verify(substr($password, 0, EQ_PASSWORD_MAX_LEN), EQ_DUMMY_BCRYPT);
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
    // (exige au moins 6 caractères pour éviter les mots de passe vides ou triviaux)
    $needsRehash = true;
    return strlen($stored) >= EQ_PASSWORD_MIN_LEN && hash_equals($stored, $password);
}

/**
 * Crée un compte (mot de passe haché).
 * @return int|string identifiant du compte créé, ou message d'erreur
 */
function eq_create_account(string $email, string $username, string $password, string $role = 'eleve'): int|string
{
    $email = eq_normalize_email($email);
    $username = trim(preg_replace('/[\x00-\x1F\x7F]+/u', ' ', $username) ?? $username);
    $len = function_exists('mb_strlen') ? mb_strlen($username, 'UTF-8') : strlen($username);
    if (!filter_var($email, FILTER_VALIDATE_EMAIL) || strlen($email) > 191) {
        return 'Adresse e-mail invalide.';
    }
    if ($username === '' || $len > 100) {
        return 'Le pseudo doit contenir entre 1 et 100 caractères.';
    }
    if (strlen($password) < EQ_PASSWORD_MIN_LEN || strlen($password) > EQ_PASSWORD_MAX_LEN) {
        return 'Le mot de passe doit contenir entre 6 et 128 caractères.';
    }
    if (eq_query('SELECT 1 FROM joueurs WHERE email = ?', [$email])->fetchColumn()) {
        return 'Cet e-mail est déjà utilisé.';
    }
    eq_query(
        'INSERT INTO joueurs (email, username, password_hash, role, cree_le) VALUES (?, ?, ?, ?, ?)',
        [$email, $username, password_hash($password, PASSWORD_DEFAULT), $role === 'admin' ? 'admin' : 'eleve', eq_now()]
    );
    return (int)eq_pdo()->lastInsertId();
}

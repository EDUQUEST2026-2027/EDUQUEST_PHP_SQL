<?php
/* =============================================================================
   ACCOUNTS.PHP — Comptes utilisateurs
   -----------------------------------------------------------------------------
   - E-mail et pseudo : en clair (visibles dans phpMyAdmin et le panneau admin).
   - Mot de passe : haché avec password_hash() (bcrypt), jamais stocké en clair.

   Premier administrateur créé à la main dans phpMyAdmin :
     INSERT INTO joueurs (email, username, password_hash, role)
     VALUES ('vous@exemple.fr', 'Admin', 'MotDePasseProvisoire1', 'admin');
   Le mot de passe saisi en clair est accepté UNE fois, puis remplacé
   automatiquement par sa version hachée dès la première connexion.
   ============================================================================= */

/** Normalise un e-mail (minuscules, sans espaces). */
function eq_normalize_email($email): string
{
    return strtolower(trim((string)$email));
}

/**
 * Vérifie un mot de passe. Accepte aussi un mot de passe saisi en clair dans
 * phpMyAdmin (compte créé à la main) : $needsRehash passe alors à true.
 */
function eq_check_password(string $password, string $stored, bool &$needsRehash = false): bool
{
    $info = password_get_info($stored);
    if (!empty($info['algo'])) {
        $needsRehash = password_needs_rehash($stored, PASSWORD_DEFAULT);
        return password_verify($password, $stored);
    }
    // Valeur qui n'est pas un hash : mot de passe saisi en clair à la main
    $needsRehash = true;
    return $stored !== '' && hash_equals($stored, $password);
}

/**
 * Crée un compte (mot de passe haché).
 * @return int|string identifiant du compte créé, ou message d'erreur
 */
function eq_create_account(string $email, string $username, string $password, string $role = 'eleve'): int|string
{
    $email = eq_normalize_email($email);
    $username = trim($username);
    $len = function_exists('mb_strlen') ? mb_strlen($username, 'UTF-8') : strlen($username);
    if (!filter_var($email, FILTER_VALIDATE_EMAIL) || strlen($email) > 191) {
        return 'Adresse e-mail invalide.';
    }
    if ($username === '' || $len > 100) {
        return 'Le pseudo doit contenir entre 1 et 100 caractères.';
    }
    if (strlen($password) < 6) {
        return 'Le mot de passe doit contenir au moins 6 caractères.';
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

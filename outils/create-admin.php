<?php
/* =============================================================================
   OUTILS/CREATE-ADMIN.PHP — EDUQUEST — Création / promotion d'un administrateur
   -----------------------------------------------------------------------------
   Audit du 17/12/2026, V-22 : remplace l'amorçage par mot de passe EN CLAIR
   saisi dans phpMyAdmin. Le mot de passe est haché directement (bcrypt,
   password_hash) et n'est jamais écrit en clair dans la base ni dans un
   journal. Ligne de commande uniquement (outils/ est aussi bloqué par
   .htaccess).

   Usage (depuis la racine du site, en SSH) :
     php outils/create-admin.php <email> [pseudo]
         → demande le mot de passe deux fois, saisie masquée (stty)
     php outils/create-admin.php <email> [pseudo] --password-stdin < fichier
         → lit le mot de passe sur l'entrée standard (scripts)
     php outils/create-admin.php <email> [pseudo] --password=<mot de passe>
         → déconseillé : le mot de passe reste dans l'historique du shell

   Compte inexistant : créé avec le rôle admin. Compte existant : promu admin,
   mot de passe remplacé, compte réactivé, appareils « rester connecté »
   révoqués. Politique : 8 caractères à 72 octets, une lettre et un chiffre,
   pas un mot de passe courant.
   ============================================================================= */

declare(strict_types=1);

if (PHP_SAPI !== 'cli') {
    http_response_code(404);
    exit;
}

require_once dirname(__DIR__) . '/includes/db.php';
require_once dirname(__DIR__) . '/includes/accounts.php';
date_default_timezone_set('Europe/Paris');

/** Affiche un message d'erreur et termine avec le code donné. */
function eq_cli_fail(string $msg, int $code = 1): never
{
    fwrite(STDERR, "Erreur : {$msg}\n");
    exit($code);
}

/** Lit une ligne sur STDIN, masquée si le terminal le permet (stty -echo). */
function eq_cli_read_secret(string $prompt): string
{
    fwrite(STDOUT, $prompt);
    // Masque la saisie si l'entrée standard est un terminal (stty -g échoue sinon)
    $masked = DIRECTORY_SEPARATOR === '/' && trim((string)@shell_exec('stty -g 2>/dev/null')) !== '';
    if ($masked) {
        @shell_exec('stty -echo 2>/dev/null');
    }
    $line = fgets(STDIN);
    if ($masked) {
        @shell_exec('stty echo 2>/dev/null');
        fwrite(STDOUT, "\n");
    }
    return $line === false ? '' : rtrim($line, "\r\n");
}

/** Politique administrateur (mêmes règles que eq_validate_admin_password() côté site). */
function eq_cli_admin_password_error(string $pw): ?string
{
    if (strlen($pw) < 8) {
        return 'au moins 8 caractères.';
    }
    if (strlen($pw) > EQ_PASSWORD_MAX_BYTES) {
        return '72 octets maximum (au-delà, bcrypt ignore la fin du mot de passe).';
    }
    if (!preg_match('/[A-Za-zÀ-ÿ]/u', $pw) || !preg_match('/[0-9]/', $pw)) {
        return 'au moins une lettre et un chiffre.';
    }
    if (eq_password_is_common($pw)) {
        return 'mot de passe trop courant, choisissez-en un autre.';
    }
    return null;
}

$args = array_slice($argv, 1);
$password = null;
$fromStdin = false;
$positional = [];
foreach ($args as $a) {
    if (str_starts_with($a, '--password=')) {
        $password = substr($a, 11);
    } elseif ($a === '--password-stdin') {
        $fromStdin = true;
    } elseif ($a === '--help' || $a === '-h') {
        fwrite(STDOUT, "Usage : php outils/create-admin.php <email> [pseudo] [--password-stdin | --password=...]\n");
        exit(0);
    } else {
        $positional[] = $a;
    }
}
$email = eq_normalize_email($positional[0] ?? '');
$username = eq_clean_username((string)($positional[1] ?? 'Admin'));
if (!filter_var($email, FILTER_VALIDATE_EMAIL) || strlen($email) > 191) {
    eq_cli_fail("adresse e-mail invalide.\nUsage : php outils/create-admin.php <email> [pseudo] [--password-stdin | --password=...]", 2);
}
if ($username === '' || (function_exists('mb_strlen') ? mb_strlen($username, 'UTF-8') : strlen($username)) > 100) {
    eq_cli_fail('le pseudo doit contenir entre 1 et 100 caractères.', 2);
}

if ($password === null) {
    if ($fromStdin) {
        $line = fgets(STDIN);
        $password = $line === false ? '' : rtrim($line, "\r\n");
    } else {
        $password = eq_cli_read_secret('Mot de passe administrateur : ');
        $confirm = eq_cli_read_secret('Confirmez le mot de passe : ');
        if (!hash_equals($password, $confirm)) {
            eq_cli_fail('les deux saisies diffèrent.');
        }
    }
}
$pwErr = eq_cli_admin_password_error($password);
if ($pwErr !== null) {
    eq_cli_fail('mot de passe refusé : ' . $pwErr);
}

try {
    $pdo = eq_pdo(true);
} catch (Throwable $e) {
    eq_cli_fail('connexion à la base impossible (vérifier includes/config.local.json ou les variables EDUQUEST_DB_*).');
}

$hash = password_hash($password, PASSWORD_DEFAULT);
$now = date('Y-m-d H:i:s');
$hasCol = static function (string $col) use ($pdo): bool {
    $st = $pdo->prepare('SELECT 1 FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ? LIMIT 1');
    $st->execute(['joueurs', $col]);
    return $st->fetchColumn() !== false;
};

$st = $pdo->prepare('SELECT id, role FROM joueurs WHERE email = ?');
$st->execute([$email]);
$existing = $st->fetch(PDO::FETCH_ASSOC);

if ($existing) {
    $sets = ["password_hash = ?", "role = 'admin'"];
    $params = [$hash];
    foreach (['doit_changer_mdp' => '0', 'statut' => "'actif'", 'mdp_temp_expire_le' => 'NULL'] as $col => $val) {
        if ($hasCol($col)) {
            $sets[] = "{$col} = {$val}";
        }
    }
    if ($hasCol('motif_suspension')) {
        $sets[] = 'motif_suspension = NULL';
    }
    if ($hasCol('generation_sessions')) {
        $sets[] = 'generation_sessions = generation_sessions + 1'; // ferme les sessions ouvertes du compte
    }
    $params[] = (int)$existing['id'];
    $pdo->prepare('UPDATE joueurs SET ' . implode(', ', $sets) . ' WHERE id = ?')->execute($params);
    try {
        $pdo->prepare('DELETE FROM sessions_appareils WHERE joueur_id = ?')->execute([(int)$existing['id']]);
    } catch (Throwable $e) {
        // Table absente (migration lot 5 non jouée) : rien à révoquer
    }
    $action = $existing['role'] === 'admin' ? 'admin_password_reset_cli' : 'admin_promoted_cli';
    $msg = $existing['role'] === 'admin'
        ? "Mot de passe de l'administrateur {$email} remplacé."
        : "Compte {$email} promu administrateur (ancien rôle : {$existing['role']}), mot de passe remplacé.";
} else {
    $pdo->prepare('INSERT INTO joueurs (email, username, password_hash, role, cree_le) VALUES (?, ?, ?, ?, ?)')
        ->execute([$email, $username, $hash, 'admin', $now]);
    $action = 'admin_created_cli';
    $msg = "Administrateur {$email} créé.";
}

try {
    $pdo->prepare('INSERT INTO logs_audit (acteur, action, detail, cible, cree_le) VALUES (?, ?, ?, ?, ?)')
        ->execute(['cli', $action, $msg, 'joueurs', $now]);
} catch (Throwable $e) {
    // Journal d'audit indisponible : le message ci-dessous reste affiché
}

fwrite(STDOUT, $msg . "\nConnectez-vous sur admin.php avec cette adresse, puis activez le code PIN (onglet Sécurité).\n");
exit(0);

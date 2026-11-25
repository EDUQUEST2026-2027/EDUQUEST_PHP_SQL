<?php
/* =============================================================================
   API/MEMBERS.PHP — Gestion des comptes depuis le panneau d'administration
   Requête : POST JSON { action: 'list' | 'create' | 'update' | 'update_data' | 'delete', … }
   Toutes les actions (sauf le comptage des admins) exigent un administrateur connecté.
   Les mots de passe sont hachés (bcrypt) ; e-mail et pseudo restent lisibles.
   ============================================================================= */

declare(strict_types=1);

require __DIR__ . '/../includes/bootstrap.php';

eq_api_init();

$in = eq_input();
$action = (string)($in['action'] ?? '');
$me = eq_current_user();

const EQ_MEMBER_COLS = 'id, email, username, role, niveau, filiere, xp, coins, cree_le';

function eq_admin_count(): int
{
    return (int)eq_query("SELECT COUNT(*) FROM joueurs WHERE role = 'admin'")->fetchColumn();
}

/** Retrouve un compte par e-mail. */
function eq_find_member(string $email): array
{
    $row = eq_query('SELECT ' . EQ_MEMBER_COLS . ' FROM joueurs WHERE email = ?', [eq_normalize_email($email)])->fetch();
    if (!$row) {
        eq_fail('Compte introuvable.', 404);
    }
    return $row;
}

function eq_require_admin_api(): void
{
    if (!eq_is_admin()) {
        eq_fail('Accès réservé aux administrateurs.', 403);
    }
}

/** Politique de mot de passe des comptes administrateurs (identique à js/db.js). */
function eq_check_admin_password(string $pw): void
{
    $weak = ['password1', 'admin123', 'admin1234', '12345678', 'azerty12', 'azerty123', 'qwerty12', 'eduquest1'];
    if (strlen($pw) < 8 || !preg_match('/[A-Za-zÀ-ÿ]/u', $pw) || !preg_match('/[0-9]/', $pw) || in_array(strtolower($pw), $weak, true)) {
        eq_fail('Mot de passe administrateur trop faible (8 caractères minimum, au moins une lettre et un chiffre).');
    }
}

switch ($action) {

    case 'list': {
        if (!eq_is_admin()) {
            // Un visiteur ne voit que le nombre d'administrateurs (écran de connexion admin)
            eq_json(['ok' => true, 'data' => [], 'adminCount' => eq_admin_count()]);
        }
        $rows = eq_query('SELECT ' . EQ_MEMBER_COLS . ' FROM joueurs ORDER BY cree_le, id')->fetchAll();
        $data = array_map('eq_member_row', $rows);
        eq_json(['ok' => true, 'data' => $data, 'adminCount' => eq_admin_count()]);
        break;
    }

    case 'create': {
        eq_require_admin_api();
        $role = ($in['role'] ?? 'eleve') === 'admin' ? 'admin' : 'eleve';
        $email = eq_normalize_email($in['email'] ?? '');
        $username = trim((string)($in['username'] ?? ''));
        $password = (string)($in['password'] ?? '');
        if ($role === 'admin') {
            eq_check_admin_password($password);
        }
        $res = eq_create_account($email, $username, $password, $role);
        if (is_string($res)) {
            eq_fail($res, $res === 'Cet e-mail est déjà utilisé.' ? 409 : 400);
        }
        eq_json(['ok' => true, 'data' => ['email' => $email, 'username' => $username, 'role' => $role]]);
        break;
    }

    case 'update': {
        eq_require_admin_api();
        $target = eq_find_member((string)($in['email'] ?? ''));
        $patch = is_array($in['patch'] ?? null) ? $in['patch'] : [];
        $uid = (int)$target['id'];

        if (array_key_exists('username', $patch)) {
            $username = trim((string)$patch['username']);
            if ($username === '') {
                eq_fail('Le pseudo ne peut pas être vide.');
            }
            eq_query('UPDATE joueurs SET username = ? WHERE id = ?', [mb_substr($username, 0, 100), $uid]);
            eq_sync_profil($uid);
        }
        if (!empty($patch['password'])) {
            $pw = (string)$patch['password'];
            if (strlen($pw) < 6) {
                eq_fail('Mot de passe trop court (6 caractères minimum).');
            }
            if ($target['role'] === 'admin') {
                eq_check_admin_password($pw);
            }
            eq_query('UPDATE joueurs SET password_hash = ? WHERE id = ?', [password_hash($pw, PASSWORD_DEFAULT), $uid]);
        }
        if (array_key_exists('role', $patch)) {
            $newRole = $patch['role'] === 'admin' ? 'admin' : 'eleve';
            if ($target['role'] === 'admin' && $newRole !== 'admin' && eq_admin_count() <= 1) {
                eq_fail('Impossible de rétrograder le dernier administrateur.');
            }
            eq_query('UPDATE joueurs SET role = ? WHERE id = ?', [$newRole, $uid]);
        }
        $fresh = eq_find_member($target['email']);
        eq_json(['ok' => true, 'data' => ['email' => $fresh['email'], 'username' => $fresh['username'], 'role' => $fresh['role']]]);
        break;
    }

    case 'update_data': {
        eq_require_admin_api();
        $target = eq_find_member((string)($in['email'] ?? ''));
        $patch = is_array($in['patch'] ?? null) ? $in['patch'] : [];
        $uid = (int)$target['id'];

        if (!empty($patch['niveau']) && is_string($patch['niveau'])) {
            eq_query('UPDATE joueurs SET niveau = ? WHERE id = ?', [substr(trim($patch['niveau']), 0, 50), $uid]);
        }
        if (!empty($patch['filiere']) && is_string($patch['filiere'])) {
            eq_query('UPDATE joueurs SET filiere = ? WHERE id = ?', [substr(strtolower(trim($patch['filiere'])), 0, 50), $uid]);
        }
        if (!empty($patch['resetProgress'])) {
            eq_reset_progress($uid);
        } else {
            foreach (['xp' => 'dash_xp', 'coins' => 'dash_coins'] as $col => $opt) {
                if (array_key_exists($col, $patch)) {
                    $val = max(0, (int)$patch[$col]);
                    eq_query("UPDATE joueurs SET $col = ? WHERE id = ?", [$val, $uid]);
                    eq_upsert('parametres', [
                        'joueur_id' => $uid, 'cle' => $opt, 'valeur' => (string)$val,
                        'type_valeur' => 'string', 'modifie_le' => eq_now(),
                    ], ['joueur_id', 'cle']);
                }
            }
        }
        eq_sync_profil($uid);
        eq_json(['ok' => true, 'stats' => eq_member_row(eq_find_member($target['email']))]);
        break;
    }

    case 'delete': {
        eq_require_admin_api();
        $target = eq_find_member((string)($in['email'] ?? ''));
        if ($target['role'] === 'admin' && eq_admin_count() <= 1) {
            eq_fail('Impossible de supprimer le dernier administrateur.');
        }
        $uid = (int)$target['id'];
        // Effacement RGPD : les tables liées sont vidées par ON DELETE CASCADE,
        // les tables n8n (sans clé étrangère) sont purgées explicitement.
        eq_query('DELETE FROM joueurs WHERE id = ?', [$uid]);
        eq_query('DELETE FROM profils WHERE user_id = ?', [(string)$uid]);
        eq_query('DELETE FROM questions_historique WHERE user_id = ?', [(string)$uid]);
        $self = $me && (int)$me['id'] === $uid;
        if ($self) {
            unset($_SESSION['uid'], $_SESSION['pin_ok']);
        }
        eq_json(['ok' => true, 'self' => $self]);
        break;
    }

    default:
        eq_fail('Action inconnue.', 400);
}

<?php
/* =============================================================================
   API/MEMBERS.PHP — EDUQUEST v2.1.2 — Gestion administrateur des comptes
   -----------------------------------------------------------------------------
   Requête : POST JSON + jeton CSRF
     { action: 'list' | 'create' | 'update' | 'update_data' | 'delete', … }
   Toutes les actions (hors statut minimal d'existence admin sur `list`) exigent
   une session administrateur active et PIN validé (`eq_require_admin_api()`).
   ============================================================================= */

declare(strict_types=1);

require __DIR__ . '/../includes/bootstrap.php';

eq_api_init();

$in = eq_input();
$action = (string)($in['action'] ?? '');
$me = eq_current_user();

function eq_member_select_cols(string $prefix = ''): string
{
    $p = $prefix !== '' ? ($prefix . '.') : '';
    $base = "{$p}id, {$p}email, {$p}username, {$p}role, {$p}niveau, {$p}filiere, {$p}xp, {$p}coins, {$p}cree_le, {$p}derniere_cnx";
    if (eq_column_exists('joueurs', 'statut')) {
        $base .= ", {$p}statut, {$p}motif_suspension, {$p}doit_changer_mdp";
    }
    return $base;
}

/** Retourne le nombre total de comptes possédant le rôle `admin` en base. */
function eq_admin_count(): int
{
    return (int)eq_query("SELECT COUNT(*) FROM joueurs WHERE role = 'admin'")->fetchColumn();
}

/** Retrouve un compte par e-mail (normalisé) ou répond immédiatement en HTTP 404. */
function eq_find_member(string $email): array
{
    $row = eq_query('SELECT ' . eq_member_select_cols() . ' FROM joueurs WHERE email = ?', [eq_normalize_email($email)])->fetch();
    if (!$row) {
        eq_fail('Compte introuvable.', 404);
    }
    return $row;
}

/** Garde-fou : rejette la requête en HTTP 403 si l'appelant n'est pas administrateur actif. */
function eq_require_admin_api(): void
{
    if (!eq_is_admin()) {
        eq_fail('Accès réservé aux administrateurs.', 403);
    }
}

switch ($action) {

    case 'list': {
        $isAdm = eq_is_admin();
        $isTch = !$isAdm && eq_is_teacher();
        if (!$isAdm && !$isTch) {
            // Ne divulgue pas le nombre exact d'administrateurs : indique seulement si un admin existe (0 ou 1)
            eq_json(['ok' => true, 'data' => [], 'adminCount' => eq_admin_count() > 0 ? 1 : 0]);
        }
        $whereSql = $isTch ? "WHERE j.role = 'eleve'" : '';
        $rows = eq_query(
            'SELECT ' . eq_member_select_cols('j') . ", p.valeur AS badges_raw
             FROM joueurs j
             LEFT JOIN parametres p ON p.joueur_id = j.id AND p.cle = 'dash_badges'
             {$whereSql}
             ORDER BY j.cree_le, j.id"
        )->fetchAll();
        $data = array_map('eq_member_row', $rows);
        $adminCount = $isAdm ? 0 : (eq_admin_count() > 0 ? 1 : 0);
        if ($isAdm) {
            foreach ($rows as $r) {
                if (($r['role'] ?? '') === 'admin') {
                    $adminCount++;
                }
            }
        }
        eq_json(['ok' => true, 'data' => $data, 'adminCount' => $adminCount]);
        break;
    }

    case 'create': {
        eq_require_admin_api();
        $role = eq_normalize_role($in['role'] ?? 'eleve');
        $email = eq_normalize_email($in['email'] ?? '');
        $username = trim((string)($in['username'] ?? ''));
        $password = (string)($in['password'] ?? '');
        if ($role === 'admin' || $role === 'enseignant') {
            $pwErr = eq_validate_admin_password($password);
            if ($pwErr !== null) {
                eq_fail($pwErr);
            }
        }
        $res = eq_create_account($email, $username, $password, $role);
        if (is_string($res)) {
            eq_fail($res, $res === 'Cet e-mail est déjà utilisé.' ? 409 : 400);
        }
        eq_append_server_audit($me ? $me['email'] : 'admin', 'member_created', "Création du compte $email ($role)");
        eq_json(['ok' => true, 'data' => ['email' => $email, 'username' => $username, 'role' => $role]]);
        break;
    }

    case 'update': {
        eq_require_admin_api();
        $target = eq_find_member((string)($in['email'] ?? ''));
        $patch = is_array($in['patch'] ?? null) ? $in['patch'] : [];
        $uid = (int)$target['id'];

        $effectiveRole = array_key_exists('role', $patch)
            ? eq_normalize_role($patch['role'])
            : eq_normalize_role($target['role'] ?? 'eleve');

        if (array_key_exists('role', $patch)) {
            if ($target['role'] === 'admin' && $effectiveRole !== 'admin' && eq_admin_count() <= 1) {
                eq_fail('Impossible de rétrograder le dernier administrateur.');
            }
            if ($me && (int)$me['id'] === $uid && $effectiveRole !== 'admin') {
                eq_fail('Vous ne pouvez pas rétrograder votre propre compte.');
            }
        }

        if (!empty($patch['password'])) {
            // SÉCURITÉ : son propre mot de passe se change via api/auth.php (profile), qui exige
            // le mot de passe actuel — une session admin volée ne peut pas le réinitialiser ici.
            if ($me && (int)$me['id'] === $uid) {
                eq_fail('Modifiez votre propre mot de passe depuis votre profil (mot de passe actuel requis).', 403);
            }
            $pw = is_string($patch['password']) ? $patch['password'] : '';
            if (strlen($pw) < EQ_PASSWORD_MIN_LEN || strlen($pw) > EQ_PASSWORD_MAX_LEN) {
                eq_fail('Le mot de passe doit contenir entre 6 et 128 caractères.');
            }
            // Vérifie la politique robuste sur le rôle EFFECTIF (bloque promotion + mot de passe faible)
            if ($effectiveRole === 'admin' || $effectiveRole === 'enseignant') {
                $pwErr = eq_validate_admin_password($pw);
                if ($pwErr !== null) {
                    eq_fail($pwErr);
                }
            }
        }

        if (array_key_exists('username', $patch)) {
            $username = eq_clean_username(is_scalar($patch['username']) ? (string)$patch['username'] : '');
            if ($username === '') {
                eq_fail('Le pseudo ne peut pas être vide.');
            }
            eq_query('UPDATE joueurs SET username = ? WHERE id = ?', [eq_str_sub($username, 0, 100), $uid]);
            eq_sync_profil($uid);
        }
        if (!empty($patch['password'])) {
            eq_query('UPDATE joueurs SET password_hash = ? WHERE id = ?', [password_hash((string)$patch['password'], PASSWORD_DEFAULT), $uid]);
            eq_append_server_audit($me ? $me['email'] : 'admin', 'password_reset', 'Mot de passe réinitialisé pour ' . $target['email']);
        }
        if (array_key_exists('role', $patch)) {
            eq_query('UPDATE joueurs SET role = ? WHERE id = ?', [$effectiveRole, $uid]);
            eq_append_server_audit($me ? $me['email'] : 'admin', 'member_role', 'Rôle de ' . $target['email'] . ' → ' . $effectiveRole);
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
        $pdo = eq_pdo();

        $pdo->beginTransaction();
        try {
            if (!empty($patch['niveau']) && is_string($patch['niveau'])) {
                $niv = eq_str_sub(trim($patch['niveau']), 0, 50);
                if (preg_match('/^[a-zA-Z0-9_-]{1,50}$/', $niv)) {
                    eq_query('UPDATE joueurs SET niveau = ? WHERE id = ?', [$niv, $uid]);
                }
            }
            if (!empty($patch['filiere']) && is_string($patch['filiere'])) {
                $fil = eq_str_sub(strtolower(trim($patch['filiere'])), 0, 50);
                if (preg_match('/^[a-zA-Z0-9_-]{1,50}$/', $fil)) {
                    eq_query('UPDATE joueurs SET filiere = ? WHERE id = ?', [$fil, $uid]);
                }
            }
            if (!empty($patch['resetProgress'])) {
                eq_reset_progress($uid);
            } else {
                foreach (['xp' => 'dash_xp', 'coins' => 'dash_coins'] as $col => $opt) {
                    if (array_key_exists($col, $patch)) {
                        $val = max(0, min(EQ_MAX_XP_TOTAL, (int)$patch[$col]));
                        eq_query("UPDATE joueurs SET `$col` = ? WHERE id = ?", [$val, $uid]);
                        eq_upsert('parametres', [
                            'joueur_id' => $uid, 'cle' => $opt, 'valeur' => (string)$val,
                            'type_valeur' => 'string', 'modifie_le' => eq_now(),
                        ], ['joueur_id', 'cle']);
                    }
                }
            }
            $pdo->commit();
        } catch (Throwable $e) {
            if ($pdo->inTransaction()) {
                $pdo->rollBack();
            }
            error_log('[EDUQUEST members update_data] ' . $e->getMessage());
            eq_fail('Impossible de mettre à jour les données du membre.', 500);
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
        $pdo = eq_pdo();
        $pdo->beginTransaction();
        try {
            // Effacement RGPD : les tables liées sont vidées par ON DELETE CASCADE
            eq_query('DELETE FROM joueurs WHERE id = ?', [$uid]);
            $pdo->commit();
        } catch (Throwable $e) {
            if ($pdo->inTransaction()) {
                $pdo->rollBack();
            }
            error_log('[EDUQUEST members delete] ' . $e->getMessage());
            eq_fail('Impossible de supprimer le compte.', 500);
        }
        // Tables n8n optionnelles (hors transaction pour ne jamais bloquer l'effacement si absentes)
        foreach (['profils', 'questions_historique'] as $n8nTable) {
            try {
                eq_query('DELETE FROM ' . eq_sql_ident($n8nTable) . ' WHERE user_id = ?', [(string)$uid]);
            } catch (Throwable $e) {
                // Table n8n facultative
            }
        }
        // RGPD : effacement des journaux de connexion liés au compte supprimé
        eq_erase_account_logs($uid, (string)$target['email']);
        eq_append_server_audit($me ? $me['email'] : 'admin', 'member_deleted', 'Suppression du compte #' . $uid);
        $self = $me && (int)$me['id'] === $uid;
        if ($self) {
            unset($_SESSION['uid'], $_SESSION['pin_ok'], $_SESSION['admin_last_active']);
        }
        eq_json(['ok' => true, 'self' => $self]);
        break;
    }

    case 'suspend': {
        eq_require_admin_api();
        if (!eq_column_exists('joueurs', 'statut')) {
            eq_fail('Exécutez d\'abord la migration SQL (Système & SQL → Migrer).', 400);
        }
        $target = eq_find_member((string)($in['email'] ?? ''));
        $uid = (int)$target['id'];
        $suspend = !empty($in['suspend']);
        if ($suspend && $me && (int)$me['id'] === $uid) {
            eq_fail('Vous ne pouvez pas suspendre votre propre compte.');
        }
        if ($suspend && ($target['role'] ?? '') === 'admin' && eq_admin_count() <= 1) {
            eq_fail('Impossible de suspendre le dernier administrateur.');
        }
        $reason = $suspend ? eq_str_sub(trim((string)($in['reason'] ?? '')), 0, 250) : null;
        $newStatus = $suspend ? 'suspendu' : 'actif';
        eq_query('UPDATE joueurs SET statut = ?, motif_suspension = ? WHERE id = ?', [$newStatus, $reason ?: null, $uid]);
        eq_append_server_audit(
            $me ? $me['email'] : 'admin',
            $suspend ? 'member_suspended' : 'member_reactivated',
            ($suspend ? 'Suspension' : 'Réactivation') . ' de ' . $target['email'] . ($reason ? " ($reason)" : '')
        );
        eq_json(['ok' => true, 'stats' => eq_member_row(eq_find_member($target['email']))]);
        break;
    }

    case 'reset_temp_password': {
        eq_require_admin_api();
        $target = eq_find_member((string)($in['email'] ?? ''));
        $uid = (int)$target['id'];
        if ($me && (int)$me['id'] === $uid) {
            eq_fail('Modifiez votre propre mot de passe depuis votre profil.', 403);
        }
        $alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789';
        $temp = 'Eq';
        for ($i = 0; $i < 8; $i++) {
            $temp .= $alphabet[random_int(0, strlen($alphabet) - 1)];
        }
        $temp .= (string)random_int(10, 99);
        if (eq_column_exists('joueurs', 'doit_changer_mdp')) {
            eq_query('UPDATE joueurs SET password_hash = ?, doit_changer_mdp = 1 WHERE id = ?', [password_hash($temp, PASSWORD_DEFAULT), $uid]);
        } else {
            eq_query('UPDATE joueurs SET password_hash = ? WHERE id = ?', [password_hash($temp, PASSWORD_DEFAULT), $uid]);
        }
        eq_append_server_audit($me ? $me['email'] : 'admin', 'temp_password_issued', 'Mot de passe temporaire généré pour ' . $target['email']);
        eq_json(['ok' => true, 'tempPassword' => $temp, 'email' => $target['email']]);
        break;
    }

    case 'promote_batch': {
        eq_require_capability('classes.manage');
        $fromNiveau = trim((string)($in['fromNiveau'] ?? ''));
        $toNiveau = trim((string)($in['toNiveau'] ?? ''));
        $filiere = trim((string)($in['filiere'] ?? ''));
        $classeId = (int)($in['classeId'] ?? 0);
        if (!preg_match('/^[a-zA-Z0-9_-]{1,50}$/', $toNiveau)) {
            eq_fail('Niveau de destination invalide.');
        }
        if ($classeId <= 0 && !preg_match('/^[a-zA-Z0-9_-]{1,50}$/', $fromNiveau)) {
            eq_fail('Précisez un niveau source ou une classe.');
        }
        $where = ["j.role = 'eleve'"];
        $params = [];
        $join = '';
        if ($classeId > 0 && eq_table_exists('classes_membres')) {
            $join = ' JOIN classes_membres cm ON cm.joueur_id = j.id';
            $where[] = 'cm.classe_id = ?';
            $params[] = $classeId;
            // Un enseignant ne peut promouvoir que ses propres classes
            if (eq_is_teacher($me) && eq_table_exists('classes_groupes')) {
                $owner = eq_query('SELECT prof_id FROM classes_groupes WHERE id = ?', [$classeId])->fetchColumn();
                if ((int)$owner !== (int)$me['id']) {
                    eq_fail('Vous ne pouvez promouvoir que vos propres classes.', 403);
                }
            }
        } else {
            if (!eq_is_admin($me)) {
                eq_fail('Seul un administrateur peut promouvoir globalement un niveau entier.', 403);
            }
            $where[] = 'j.niveau = ?';
            $params[] = $fromNiveau;
        }
        if ($filiere !== '' && preg_match('/^[a-zA-Z0-9_-]{1,50}$/', $filiere)) {
            $where[] = 'j.filiere = ?';
            $params[] = strtolower($filiere);
        }
        $ids = eq_query(
            'SELECT j.id FROM joueurs j' . $join . ' WHERE ' . implode(' AND ', $where),
            $params
        )->fetchAll(PDO::FETCH_COLUMN);
        $promoted = 0;
        foreach ($ids as $idVal) {
            $uid = (int)$idVal;
            eq_query('UPDATE joueurs SET niveau = ? WHERE id = ?', [$toNiveau, $uid]);
            eq_sync_profil($uid);
            $promoted++;
        }
        if ($classeId > 0 && eq_table_exists('classes_groupes')) {
            eq_query('UPDATE classes_groupes SET niveau_defaut = ?, modifie_le = ? WHERE id = ?', [$toNiveau, eq_now(), $classeId]);
        }
        eq_append_server_audit(
            $me ? $me['email'] : 'staff',
            'promote_batch',
            "Passage de classe ($promoted élève(s) → $toNiveau)" . ($classeId > 0 ? " [classe #$classeId]" : " [depuis $fromNiveau]")
        );
        eq_json(['ok' => true, 'promoted' => $promoted, 'toNiveau' => $toNiveau]);
        break;
    }

    default:
        eq_fail('Action inconnue.', 400);
}

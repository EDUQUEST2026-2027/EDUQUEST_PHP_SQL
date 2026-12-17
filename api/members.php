<?php
/* =============================================================================
   API/MEMBERS.PHP — EDUQUEST v3.3.0 — Gestion administrateur des comptes
   -----------------------------------------------------------------------------
   Requête : POST JSON + jeton CSRF
     { action: 'list' | 'create' | 'update' | 'update_data' | 'get_game_data' | 'save_game_data' | 'delete' | 'suspend' | 'reset_temp_password' | 'revoke_sessions' | 'promote_batch', … }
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

/**
 * Exige que l'administrateur courant reconfirme SON mot de passe avant d'agir sur le mot de passe
 * d'un autre administrateur (anti-mouvement latéral depuis une session admin volée).
 * Limité à 5 essais / 15 min par admin ; tout refus est journalisé.
 *
 * @param array|null $me       Compte administrateur courant
 * @param mixed      $password Mot de passe saisi par l'administrateur courant
 * @param array      $target   Compte administrateur visé
 */
function eq_members_require_reauth(?array $me, $password, array $target): void
{
    $actor = $me ? (string)$me['email'] : 'admin';
    $pw = is_string($password) ? $password : '';
    if ($pw === '') {
        eq_fail('Confirmez votre propre mot de passe pour modifier celui d\'un autre administrateur.', 403, ['reauthRequired' => true]);
    }
    if (!$me || eq_counter_hit('eq_admin_reauth:' . (int)$me['id'], 900) > 5) {
        eq_append_server_audit($actor, 'password_reset_denied', 'Trop d\'essais de confirmation (cible : ' . $target['email'] . ')');
        eq_fail('Trop d\'essais. Réessayez dans quelques minutes.', 429);
    }
    $hash = (string)eq_query('SELECT password_hash FROM joueurs WHERE id = ?', [(int)$me['id']])->fetchColumn();
    if ($hash === '' || strlen($pw) > EQ_PASSWORD_MAX_LEN || !password_verify($pw, $hash)) {
        eq_append_server_audit($actor, 'password_reset_denied', 'Confirmation de mot de passe incorrecte (cible : ' . $target['email'] . ')');
        eq_fail('Mot de passe de confirmation incorrect.', 403, ['reauthRequired' => true]);
    }
}

/** Garde-fou : rejette la requête en HTTP 403 si l'appelant n'est pas administrateur actif. */
function eq_require_admin_api(): void
{
    if (!eq_is_admin()) {
        eq_fail('Accès réservé aux administrateurs.', 403);
    }
}

/**
 * Assemble l'ensemble des données de jeu & suivi d'un compte (AUCUNE donnée personnelle modifiable).
 *
 * @param array       $target        Ligne joueur SQL
 * @param string|null $inspectNiveau Niveau scolaire inspecté pour la progression par matière
 * @return array<string, mixed>
 */
function eq_build_member_game_data(array $target, ?string $inspectNiveau = null): array
{
    $uid = (int)$target['id'];
    $curNiv = (string)($target['niveau'] ?: '6eme');
    $curFil = (string)($target['filiere'] ?: 'generale');
    $progNiv = ($inspectNiveau && preg_match('/^[a-zA-Z0-9_-]{1,50}$/', $inspectNiveau))
        ? $inspectNiveau
        : $curNiv;

    // 1. Options de jeu (parametres)
    $paramRows = eq_query('SELECT cle, valeur, type_valeur FROM parametres WHERE joueur_id = ?', [$uid])->fetchAll();
    $opts = [];
    foreach ($paramRows as $r) {
        $opts[(string)$r['cle']] = (string)$r['valeur'];
    }
    $badges = json_decode($opts['dash_badges'] ?? '[]', true);
    if (!is_array($badges)) {
        $badges = [];
    }
    $dashProg = json_decode($opts['dash_progress'] ?? '{}', true);
    if (!is_array($dashProg)) {
        $dashProg = [];
    }
    $ownedSkins = json_decode($opts['dash_ownedSkins'] ?? '[]', true);
    if (!is_array($ownedSkins)) {
        $ownedSkins = [];
    }

    // 2. Progression SQL (pour $progNiv + liste des niveaux ayant des données)
    $progRows = eq_query(
        'SELECT matiere, niveau, niveau_num, etoiles, debloque FROM progression WHERE joueur_id = ? ORDER BY matiere, niveau, niveau_num',
        [$uid]
    )->fetchAll();
    $progressBySubject = [];
    $storedNiveaux = [$curNiv => true];
    foreach ($progRows as $pr) {
        $m = (string)$pr['matiere'];
        $n = (string)$pr['niveau'];
        $storedNiveaux[$n] = true;
        if ($n !== $progNiv) {
            continue;
        }
        if (!isset($progressBySubject[$m])) {
            $progressBySubject[$m] = ['completed' => 0, 'maxUnlocked' => 1, 'totalStars' => 0, 'avgStars' => 3];
        }
        $num = (int)$pr['niveau_num'];
        $stars = (int)$pr['etoiles'];
        $unlocked = !empty($pr['debloque']);
        if ($unlocked && $num > $progressBySubject[$m]['maxUnlocked']) {
            $progressBySubject[$m]['maxUnlocked'] = $num;
        }
        if ($stars > 0) {
            $progressBySubject[$m]['completed']++;
            $progressBySubject[$m]['totalStars'] += $stars;
        }
    }
    foreach ($progressBySubject as $m => &$st) {
        $st['avgStars'] = $st['completed'] > 0
            ? max(1, min(3, (int)round($st['totalStars'] / $st['completed'])))
            : 3;
    }
    unset($st);
    // Complète avec dash_progress pour le niveau actif si la table progression est vide pour une matière
    if ($progNiv === $curNiv) {
        foreach ($dashProg as $m => $cnt) {
            $c = max(0, min(EQ_MAX_LEVEL, (int)$cnt));
            if (!isset($progressBySubject[$m]) && $c > 0) {
                $progressBySubject[$m] = ['completed' => $c, 'maxUnlocked' => min(EQ_MAX_LEVEL, $c + 1), 'totalStars' => $c * 3, 'avgStars' => 3];
            }
        }
    }

    // 3. Inventaire (boosters + articles)
    $invRows = eq_query('SELECT item_id, categorie, quantite FROM inventaire WHERE joueur_id = ?', [$uid])->fetchAll();
    $boosters = [
        'boost-xp'     => 0,
        'boost-shield' => 0,
        'boost-coins'  => 0,
        'boost-time'   => 0,
        'boost-combo'  => 0,
    ];
    foreach ($invRows as $ir) {
        $iid = (string)$ir['item_id'];
        if (($ir['categorie'] ?? '') === 'booster') {
            $boosters[$iid] = max(0, (int)$ir['quantite']);
        } elseif (($ir['categorie'] ?? '') === 'article' && !in_array($iid, $ownedSkins, true)) {
            $ownedSkins[] = $iid;
        }
    }

    // 4. Données de suivi structurées (donnees_joueur : streak, adaptive, attempts)
    $dataRows = eq_query('SELECT cle, valeur FROM donnees_joueur WHERE joueur_id = ?', [$uid])->fetchAll();
    $dj = [];
    foreach ($dataRows as $dr) {
        $dj[(string)$dr['cle']] = json_decode((string)$dr['valeur'], true);
    }
    $streakRaw = is_array($dj['streak'] ?? null) ? $dj['streak'] : [];
    $streakRow = eq_query('SELECT streak, max_streak FROM joueurs WHERE id = ?', [$uid])->fetch();
    $streakData = [
        'count'          => max(0, (int)($streakRaw['count'] ?? ($streakRow['streak'] ?? 0))),
        'best'           => max(0, (int)($streakRaw['best'] ?? ($streakRow['max_streak'] ?? 0))),
        'combo'          => max(0, (int)($streakRaw['combo'] ?? 0)),
        'maxCombo'       => max(0, (int)($streakRaw['maxCombo'] ?? 0)),
        'lastPlayedDate' => is_string($streakRaw['lastPlayedDate'] ?? null) ? $streakRaw['lastPlayedDate'] : null,
    ];

    $adaptiveRaw = is_array($dj['adaptive'] ?? null) ? $dj['adaptive'] : [];
    $adaptiveBuckets = [];
    foreach ($adaptiveRaw as $bucketKey => $bVal) {
        if (!is_array($bVal)) {
            continue;
        }
        $tier = (string)($bVal['tier'] ?? 'standard');
        if (!in_array($tier, ['remediation', 'standard', 'approfondissement'], true)) {
            $tier = 'standard';
        }
        $adaptiveBuckets[(string)$bucketKey] = [
            'tier'        => $tier,
            'seenCount'   => is_array($bVal['seenSignatures'] ?? null) ? count($bVal['seenSignatures']) : 0,
            'recentCount' => is_array($bVal['recentResults'] ?? null) ? count($bVal['recentResults']) : 0,
            'streak'      => (int)($bVal['streak'] ?? 0),
        ];
    }
    $attemptsRaw = is_array($dj['attempts'] ?? null) ? $dj['attempts'] : [];
    $attemptsCount = count($attemptsRaw);

    // 5. Quêtes du jour (dernière entrée)
    $qRow = eq_query(
        'SELECT date_quete, quetes_json, bonus_reclame FROM quetes_journalieres WHERE joueur_id = ? ORDER BY date_quete DESC LIMIT 1',
        [$uid]
    )->fetch();
    $dailyQuests = null;
    if ($qRow) {
        $qParsed = json_decode((string)$qRow['quetes_json'], true);
        $dailyQuests = [
            'date'         => (string)$qRow['date_quete'],
            'bonusClaimed' => !empty($qRow['bonus_reclame']),
            'quests'       => is_array($qParsed['quests'] ?? null) ? $qParsed['quests'] : [],
        ];
    }

    // 6. Classes / groupes
    $classesAll = [];
    $classesMemberOf = [];
    if (eq_table_exists('classes_groupes') && eq_table_exists('classes_membres')) {
        $classesAll = eq_query('SELECT id, nom, code_invitation, niveau_defaut, filiere_defaut FROM classes_groupes WHERE actif = 1 ORDER BY nom ASC')->fetchAll();
        $classesMemberOf = array_map('intval', eq_query('SELECT classe_id FROM classes_membres WHERE joueur_id = ?', [$uid])->fetchAll(PDO::FETCH_COLUMN));
    }

    return [
        'account' => [
            'id'         => $uid,
            'username'   => (string)$target['username'],
            'role'       => eq_normalize_role($target['role'] ?? 'eleve'),
            'statut'     => (string)($target['statut'] ?? 'actif'),
            'niveau'     => $curNiv,
            'filiere'    => $curFil,
            'xp'         => (int)$target['xp'],
            'coins'      => (int)$target['coins'],
            'totalScore' => (int)($opts['dash_total_score'] ?? 0),
            'lastLogin'  => !empty($target['derniere_cnx']) ? date('c', strtotime((string)$target['derniere_cnx'])) : null,
        ],
        'inspectNiveau'     => $progNiv,
        'storedNiveaux'     => array_keys($storedNiveaux),
        'streakData'        => $streakData,
        'progressBySubject' => (object)$progressBySubject,
        'badges'            => array_values(array_unique(array_map('strval', $badges))),
        'boosters'          => $boosters,
        'ownedSkins'        => array_values(array_unique(array_map('strval', $ownedSkins))),
        'equipped'          => [
            'aura'   => (string)($opts['dash_equippedAura'] ?? $opts['dash_equippedSkin'] ?? 'aurore'),
            'avatar' => (string)($opts['dash_equippedAvatar'] ?? 'robot'),
            'title'  => (string)($opts['dash_equippedTitle'] ?? ''),
            'theme'  => (string)($opts['dash_equippedTheme'] ?? 'default'),
        ],
        'adaptiveBuckets'   => (object)$adaptiveBuckets,
        'attemptsCount'     => $attemptsCount,
        'dailyQuests'       => $dailyQuests,
        'classes'           => [
            'all'      => $classesAll,
            'memberOf' => $classesMemberOf,
        ],
    ];
}

switch ($action) {

    case 'list': {
        $isAdm = eq_is_admin();
        $isTch = !$isAdm && eq_is_teacher();
        if (!$isAdm && !$isTch) {
            // Ne divulgue pas le nombre exact d'administrateurs : indique seulement si un admin existe (0 ou 1)
            eq_json(['ok' => true, 'data' => [], 'adminCount' => eq_admin_count() > 0 ? 1 : 0]);
        }
        if ($isTch && !eq_gate_is_allowed($me)) {
            eq_fail('Accès restreint : le site est actuellement en phase de tests privés.', 503, ['gateLocked' => true]);
        }
        $whereSql = '';
        $listParams = [];
        if ($isTch) {
            if (eq_table_exists('classes_groupes') && eq_table_exists('classes_membres')) {
                $whereSql = "WHERE j.role = 'eleve' AND EXISTS (SELECT 1 FROM classes_membres cm JOIN classes_groupes cg ON cg.id = cm.classe_id WHERE cm.joueur_id = j.id AND cg.prof_id = ?)";
                $listParams[] = (int)$me['id'];
            } else {
                $whereSql = 'WHERE 1 = 0';
            }
        }
        $rows = eq_query(
            'SELECT ' . eq_member_select_cols('j') . ", p.valeur AS badges_raw
             FROM joueurs j
             LEFT JOIN parametres p ON p.joueur_id = j.id AND p.cle = 'dash_badges'
             {$whereSql}
             ORDER BY j.cree_le, j.id",
            $listParams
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
            // SÉCURITÉ : fixer le mot de passe d'un AUTRE administrateur exige de reconfirmer le sien
            // (une session admin volée ne suffit pas à prendre le contrôle des autres comptes admin).
            if (($target['role'] ?? '') === 'admin') {
                eq_members_require_reauth($me, $patch['confirmPassword'] ?? null, $target);
            }
            $pw = is_string($patch['password']) ? $patch['password'] : '';
            // Politique des nouveaux mots de passe (V-21) sur le rôle EFFECTIF (bloque promotion + mot de passe faible)
            $pwErr = eq_password_policy_error($pw, $effectiveRole);
            if ($pwErr !== null) {
                eq_fail($pwErr);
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
            $newHash = password_hash((string)$patch['password'], PASSWORD_DEFAULT);
            if (eq_column_exists('joueurs', 'doit_changer_mdp')) {
                // Mot de passe connu de l'admin : l'utilisateur doit en choisir un nouveau à sa prochaine connexion
                eq_query('UPDATE joueurs SET password_hash = ?, doit_changer_mdp = 1 WHERE id = ?', [$newHash, $uid]);
            } else {
                eq_query('UPDATE joueurs SET password_hash = ? WHERE id = ?', [$newHash, $uid]);
            }
            eq_temp_password_set_expiry($uid); // V-19 : mot de passe fixé par l'admin = temporaire, limité dans le temps
            eq_revoke_all_devices($uid);       // V-06 : jetons « rester connecté » du compte révoqués
            eq_append_server_audit($me ? $me['email'] : 'admin', 'password_reset', 'Mot de passe réinitialisé pour ' . $target['email']);
        }
        if (array_key_exists('role', $patch)) {
            eq_query('UPDATE joueurs SET role = ? WHERE id = ?', [$effectiveRole, $uid]);
            // V-21 : le serveur ne peut pas vérifier qu'un mot de passe déjà haché respecte la politique
            // administrateur. Toute PROMOTION en admin impose donc d'en choisir un nouveau (soumis à
            // eq_validate_admin_password) à la prochaine connexion.
            if ($effectiveRole === 'admin' && ($target['role'] ?? '') !== 'admin' && eq_column_exists('joueurs', 'doit_changer_mdp')) {
                eq_query('UPDATE joueurs SET doit_changer_mdp = 1 WHERE id = ?', [$uid]);
            }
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
            $nowUpd = eq_now();
            if (!empty($patch['niveau']) && is_string($patch['niveau'])) {
                $niv = eq_str_sub(trim($patch['niveau']), 0, 50);
                if (preg_match('/^[a-zA-Z0-9_-]{1,50}$/', $niv)) {
                    eq_query('UPDATE joueurs SET niveau = ? WHERE id = ?', [$niv, $uid]);
                    eq_upsert('parametres', [
                        'joueur_id'   => $uid,
                        'cle'         => 'niveau_actuel',
                        'valeur'      => $niv,
                        'type_valeur' => 'string',
                        'modifie_le'  => $nowUpd,
                    ], ['joueur_id', 'cle']);
                }
            }
            if (!empty($patch['filiere']) && is_string($patch['filiere'])) {
                $fil = eq_str_sub(strtolower(trim($patch['filiere'])), 0, 50);
                if (preg_match('/^[a-zA-Z0-9_-]{1,50}$/', $fil)) {
                    eq_query('UPDATE joueurs SET filiere = ? WHERE id = ?', [$fil, $uid]);
                    eq_upsert('parametres', [
                        'joueur_id'   => $uid,
                        'cle'         => 'filiere_actuelle',
                        'valeur'      => $fil,
                        'type_valeur' => 'string',
                        'modifie_le'  => $nowUpd,
                    ], ['joueur_id', 'cle']);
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

    case 'get_game_data': {
        eq_require_admin_api();
        $target = eq_find_member((string)($in['email'] ?? ''));
        $inspectNiv = is_string($in['inspectNiveau'] ?? null) ? trim($in['inspectNiveau']) : null;
        eq_json([
            'ok'       => true,
            'gameData' => eq_build_member_game_data($target, $inspectNiv),
        ]);
        break;
    }

    case 'save_game_data': {
        // SÉCURITÉ / CONFIDENTIALITÉ : modifie UNIQUEMENT la progression, le suivi et l'inventaire jeu.
        // Aucune donnée personnelle (e-mail, pseudo, mot de passe, rôle) n'est acceptée ni modifiée ici.
        eq_require_admin_api();
        $target = eq_find_member((string)($in['email'] ?? ''));
        $uid = (int)$target['id'];
        $d = is_array($in['data'] ?? null) ? $in['data'] : [];
        $pdo = eq_pdo();
        $now = eq_now();

        $pdo->beginTransaction();
        try {
            // 1. Parcours scolaire (niveau / filière)
            $effectiveNiveau = (string)($target['niveau'] ?: '6eme');
            if (!empty($d['niveau']) && is_string($d['niveau'])) {
                $niv = eq_str_sub(trim($d['niveau']), 0, 50);
                if (preg_match('/^[a-zA-Z0-9_-]{1,50}$/', $niv)) {
                    eq_query('UPDATE joueurs SET niveau = ? WHERE id = ?', [$niv, $uid]);
                    eq_upsert('parametres', ['joueur_id' => $uid, 'cle' => 'niveau_actuel', 'valeur' => $niv, 'type_valeur' => 'string', 'modifie_le' => $now], ['joueur_id', 'cle']);
                    $effectiveNiveau = $niv;
                }
            }
            if (!empty($d['filiere']) && is_string($d['filiere'])) {
                $fil = eq_str_sub(strtolower(trim($d['filiere'])), 0, 50);
                if (preg_match('/^[a-zA-Z0-9_-]{1,50}$/', $fil)) {
                    eq_query('UPDATE joueurs SET filiere = ? WHERE id = ?', [$fil, $uid]);
                    eq_upsert('parametres', ['joueur_id' => $uid, 'cle' => 'filiere_actuelle', 'valeur' => $fil, 'type_valeur' => 'string', 'modifie_le' => $now], ['joueur_id', 'cle']);
                }
            }

            // 2. Compteurs XP, Pièces & Score total
            if (array_key_exists('xp', $d)) {
                $xp = max(0, min(EQ_MAX_XP_TOTAL, (int)$d['xp']));
                eq_query('UPDATE joueurs SET xp = ? WHERE id = ?', [$xp, $uid]);
                eq_upsert('parametres', ['joueur_id' => $uid, 'cle' => 'dash_xp', 'valeur' => (string)$xp, 'type_valeur' => 'string', 'modifie_le' => $now], ['joueur_id', 'cle']);
            }
            if (array_key_exists('coins', $d)) {
                $coins = max(0, min(EQ_MAX_COINS_TOTAL, (int)$d['coins']));
                eq_query('UPDATE joueurs SET coins = ? WHERE id = ?', [$coins, $uid]);
                eq_upsert('parametres', ['joueur_id' => $uid, 'cle' => 'dash_coins', 'valeur' => (string)$coins, 'type_valeur' => 'string', 'modifie_le' => $now], ['joueur_id', 'cle']);
            }
            if (array_key_exists('totalScore', $d)) {
                $score = max(0, min(99999999, (int)$d['totalScore']));
                eq_upsert('parametres', ['joueur_id' => $uid, 'cle' => 'dash_total_score', 'valeur' => (string)$score, 'type_valeur' => 'string', 'modifie_le' => $now], ['joueur_id', 'cle']);
            }

            // 3. Série (Streak) & Combo
            if (is_array($d['streakData'] ?? null)) {
                $sd = $d['streakData'];
                $prevStreakRow = eq_query("SELECT valeur FROM donnees_joueur WHERE joueur_id = ? AND cle = 'streak'", [$uid])->fetchColumn();
                $prevStreak = is_string($prevStreakRow) ? (json_decode($prevStreakRow, true) ?: []) : [];
                $sCount = max(0, min(99999, (int)($sd['count'] ?? ($prevStreak['count'] ?? 0))));
                $sBest = max($sCount, min(99999, (int)($sd['best'] ?? ($prevStreak['best'] ?? $sCount))));
                $sCombo = max(0, min(99999, (int)($sd['combo'] ?? ($prevStreak['combo'] ?? 0))));
                $sMaxCombo = max($sCombo, min(99999, (int)($sd['maxCombo'] ?? ($prevStreak['maxCombo'] ?? $sCombo))));
                $nextStreak = [
                    'count'          => $sCount,
                    'best'           => $sBest,
                    'combo'          => $sCombo,
                    'maxCombo'       => $sMaxCombo,
                    'lastPlayedDate' => $prevStreak['lastPlayedDate'] ?? date('Y-m-d'),
                ];
                eq_upsert('donnees_joueur', [
                    'joueur_id'  => $uid,
                    'cle'        => 'streak',
                    'valeur'     => (string)json_encode($nextStreak, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES),
                    'modifie_le' => $now,
                ], ['joueur_id', 'cle']);
                eq_query('UPDATE joueurs SET streak = ?, max_streak = ? WHERE id = ?', [$sCount, $sBest, $uid]);
            }

            // 4. Progression par matière pour le niveau inspecté (table progression + parametres.dash_progress)
            $inspectNiv = (is_string($d['inspectNiveau'] ?? null) && preg_match('/^[a-zA-Z0-9_-]{1,50}$/', trim($d['inspectNiveau'])))
                ? trim($d['inspectNiveau'])
                : $effectiveNiveau;
            if (is_array($d['subjectProgress'] ?? null)) {
                $dashProgRaw = eq_query("SELECT valeur FROM parametres WHERE joueur_id = ? AND cle = 'dash_progress'", [$uid])->fetchColumn();
                $dashProg = is_string($dashProgRaw) ? (json_decode($dashProgRaw, true) ?: []) : [];
                foreach ($d['subjectProgress'] as $subId => $cfg) {
                    $subId = trim((string)$subId);
                    if (!preg_match('/^[a-zA-Z0-9_-]{1,100}$/', $subId) || !is_array($cfg)) {
                        continue;
                    }
                    $completed = max(0, min(EQ_MAX_LEVEL, (int)($cfg['completed'] ?? 0)));
                    $starsVal = max(1, min(3, (int)($cfg['defaultStars'] ?? 3)));
                    // Réécrit proprement les niveaux 1..completed (étoiles) + niveau completed+1 débloqué en une seule requête multi-lignes
                    eq_query('DELETE FROM progression WHERE joueur_id = ? AND matiere = ? AND niveau = ?', [$uid, $subId, $inspectNiv]);
                    $bulkPlaceholders = [];
                    $bulkParams = [];
                    for ($lv = 1; $lv <= $completed; $lv++) {
                        $bulkPlaceholders[] = '(?, ?, ?, ?, ?, 1, ?, ?)';
                        array_push($bulkParams, $uid, $subId, $inspectNiv, $lv, $starsVal, $now, $now);
                    }
                    if ($completed < EQ_MAX_LEVEL) {
                        $bulkPlaceholders[] = '(?, ?, ?, ?, 0, 1, NULL, ?)';
                        array_push($bulkParams, $uid, $subId, $inspectNiv, $completed + 1, $now);
                    }
                    if ($bulkPlaceholders) {
                        eq_query(
                            'INSERT INTO progression (joueur_id, matiere, niveau, niveau_num, etoiles, debloque, termine_le, modifie_le) VALUES '
                            . implode(', ', $bulkPlaceholders),
                            $bulkParams
                        );
                    }
                    if ($inspectNiv === $effectiveNiveau) {
                        $dashProg[$subId] = $completed;
                    }
                }
                if ($inspectNiv === $effectiveNiveau) {
                    eq_upsert('parametres', [
                        'joueur_id'   => $uid,
                        'cle'         => 'dash_progress',
                        'valeur'      => (string)json_encode((object)$dashProg, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES),
                        'type_valeur' => 'string',
                        'modifie_le'  => $now,
                    ], ['joueur_id', 'cle']);
                }
            }

            // 5. Succès / Badges
            if (is_array($d['badges'] ?? null)) {
                $cleanBadges = array_values(array_unique(array_filter(
                    array_map('strval', array_filter($d['badges'], 'is_scalar')),
                    static fn($id) => preg_match('/^[a-zA-Z0-9_-]{1,100}$/', $id) === 1
                )));
                eq_upsert('parametres', [
                    'joueur_id'   => $uid,
                    'cle'         => 'dash_badges',
                    'valeur'      => (string)json_encode($cleanBadges, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES),
                    'type_valeur' => 'string',
                    'modifie_le'  => $now,
                ], ['joueur_id', 'cle']);
            }

            // 6. Boosters consommables
            if (is_array($d['boosters'] ?? null)) {
                eq_save_boosters($uid, (string)json_encode($d['boosters']), true);
            }

            // 7. Articles de boutique possédés & équipements actifs
            if (is_array($d['ownedSkins'] ?? null)) {
                $cleanSkins = array_values(array_unique(array_filter(
                    array_map('strval', array_filter($d['ownedSkins'], 'is_scalar')),
                    static fn($id) => preg_match('/^[a-zA-Z0-9_-]{1,100}$/', $id) === 1
                )));
                eq_upsert('parametres', [
                    'joueur_id'   => $uid,
                    'cle'         => 'dash_ownedSkins',
                    'valeur'      => (string)json_encode($cleanSkins, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES),
                    'type_valeur' => 'string',
                    'modifie_le'  => $now,
                ], ['joueur_id', 'cle']);
                eq_query("DELETE FROM inventaire WHERE joueur_id = ? AND categorie = 'article'", [$uid]);
                if ($cleanSkins) {
                    $artPh = [];
                    $artParams = [];
                    foreach ($cleanSkins as $sid) {
                        $artPh[] = "(?, ?, 'article', 1, 0, ?)";
                        array_push($artParams, $uid, $sid, $now);
                    }
                    eq_query(
                        'INSERT INTO inventaire (joueur_id, item_id, categorie, quantite, equipe, obtenu_le) VALUES '
                        . implode(', ', $artPh)
                        . ' ON DUPLICATE KEY UPDATE categorie = VALUES(categorie), quantite = VALUES(quantite)',
                        $artParams
                    );
                }
            }
            if (is_array($d['equipped'] ?? null)) {
                $eqMap = [
                    'aura'   => 'dash_equippedAura',
                    'avatar' => 'dash_equippedAvatar',
                    'title'  => 'dash_equippedTitle',
                    'theme'  => 'dash_equippedTheme',
                ];
                foreach ($eqMap as $k => $optCle) {
                    if (array_key_exists($k, $d['equipped']) && is_scalar($d['equipped'][$k])) {
                        $val = trim((string)$d['equipped'][$k]);
                        if ($val === '' || preg_match('/^[a-zA-Z0-9_-]{1,100}$/', $val)) {
                            eq_upsert('parametres', [
                                'joueur_id'   => $uid,
                                'cle'         => $optCle,
                                'valeur'      => $val,
                                'type_valeur' => 'string',
                                'modifie_le'  => $now,
                            ], ['joueur_id', 'cle']);
                            if ($k === 'aura' && $val !== '') {
                                eq_upsert('parametres', [
                                    'joueur_id'   => $uid,
                                    'cle'         => 'dash_equippedSkin',
                                    'valeur'      => $val,
                                    'type_valeur' => 'string',
                                    'modifie_le'  => $now,
                                ], ['joueur_id', 'cle']);
                            }
                        }
                    }
                }
            }

            // 8. Suivi adaptatif & verrou anti-triche des tentatives
            if (!empty($d['clearAdaptive'])) {
                eq_query("DELETE FROM donnees_joueur WHERE joueur_id = ? AND cle = 'adaptive'", [$uid]);
            } elseif (is_array($d['adaptiveTiers'] ?? null) && !empty($d['adaptiveTiers'])) {
                $adRaw = eq_query("SELECT valeur FROM donnees_joueur WHERE joueur_id = ? AND cle = 'adaptive'", [$uid])->fetchColumn();
                $adMap = is_string($adRaw) ? (json_decode($adRaw, true) ?: []) : [];
                foreach ($d['adaptiveTiers'] as $bKey => $tier) {
                    $bKey = trim((string)$bKey);
                    $tier = trim((string)$tier);
                    if ($bKey === '' || strlen($bKey) > 120 || !in_array($tier, ['remediation', 'standard', 'approfondissement'], true)) {
                        continue;
                    }
                    if (!isset($adMap[$bKey]) || !is_array($adMap[$bKey])) {
                        $adMap[$bKey] = ['tier' => $tier, 'seenSignatures' => [], 'recentQuestions' => [], 'recentResults' => [], 'streak' => 0];
                    } else {
                        $adMap[$bKey]['tier'] = $tier;
                    }
                }
                eq_upsert('donnees_joueur', [
                    'joueur_id'  => $uid,
                    'cle'        => 'adaptive',
                    'valeur'     => (string)json_encode($adMap, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES),
                    'modifie_le' => $now,
                ], ['joueur_id', 'cle']);
            }
            if (!empty($d['clearAttempts'])) {
                eq_query("DELETE FROM donnees_joueur WHERE joueur_id = ? AND cle = 'attempts'", [$uid]);
            }

            // 9. Quêtes du jour
            $qAction = is_string($d['questsAction'] ?? null) ? $d['questsAction'] : '';
            if ($qAction === 'reset_today') {
                eq_query('DELETE FROM quetes_journalieres WHERE joueur_id = ?', [$uid]);
            } elseif ($qAction === 'complete_all') {
                $qRow = eq_query('SELECT id, quetes_json FROM quetes_journalieres WHERE joueur_id = ? ORDER BY date_quete DESC LIMIT 1', [$uid])->fetch();
                if ($qRow) {
                    $qObj = json_decode((string)$qRow['quetes_json'], true);
                    if (is_array($qObj) && is_array($qObj['quests'] ?? null)) {
                        foreach ($qObj['quests'] as &$qi) {
                            if (is_array($qi) && isset($qi['target'])) {
                                $qi['progress'] = (int)$qi['target'];
                            }
                        }
                        unset($qi);
                        eq_query(
                            'UPDATE quetes_journalieres SET quetes_json = ?, modifie_le = ? WHERE id = ?',
                            [(string)json_encode($qObj, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES), $now, (int)$qRow['id']]
                        );
                    }
                }
            }

            // 10. Appartenance aux classes / groupes
            if (is_array($d['classIds'] ?? null) && eq_table_exists('classes_groupes') && eq_table_exists('classes_membres')) {
                $cleanClassIds = array_values(array_unique(array_filter(array_map('intval', $d['classIds']), static fn($id) => $id > 0)));
                // SÉCURITÉ : on ne fait plus DELETE + INSERT global, qui effaçait le marqueur ajoute_par_prof
                // des inscriptions existantes (un ajout par e-mail aurait alors donné un droit de reset au prof).
                $existingIds = array_map('intval', eq_query('SELECT classe_id FROM classes_membres WHERE joueur_id = ?', [$uid])->fetchAll(PDO::FETCH_COLUMN));
                foreach ($existingIds as $oldCid) {
                    if (!in_array($oldCid, $cleanClassIds, true)) {
                        eq_query('DELETE FROM classes_membres WHERE joueur_id = ? AND classe_id = ?', [$uid, $oldCid]);
                    }
                }
                foreach ($cleanClassIds as $cid) {
                    if (in_array($cid, $existingIds, true)) {
                        continue; // inscription existante conservée telle quelle (marqueur inclus)
                    }
                    $existsCls = eq_query('SELECT 1 FROM classes_groupes WHERE id = ? AND actif = 1', [$cid])->fetchColumn();
                    if ($existsCls) {
                        // Ajout par l'admin : l'élève n'a pas consenti via un code => marqueur = 1 (sans effet si colonne absente)
                        eq_class_member_add($cid, $uid, true, $now);
                    }
                }
            }

            $pdo->commit();
        } catch (Throwable $e) {
            if ($pdo->inTransaction()) {
                $pdo->rollBack();
            }
            error_log('[EDUQUEST members save_game_data] ' . $e->getMessage());
            eq_fail('Impossible d\'enregistrer les données de progression.', 500);
        }

        eq_sync_profil($uid);
        eq_append_server_audit($me ? $me['email'] : 'admin', 'member_game_data', 'Modification progression & suivi du compte #' . $uid);
        $freshTarget = eq_find_member($target['email']);
        eq_json([
            'ok'       => true,
            'stats'    => eq_member_row($freshTarget),
            'gameData' => eq_build_member_game_data($freshTarget, $inspectNiv),
        ]);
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
            eq_clear_remember_cookie($uid, true);
            unset($_SESSION['uid'], $_SESSION['admin_panel_ok'], $_SESSION['pin_ok'], $_SESSION['pin_ver'], $_SESSION['pwfp'], $_SESSION['admin_last_active']);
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
        if ($suspend) {
            eq_revoke_all_devices($uid); // V-06 : aucun appareil ne reste connecté après réactivation
        }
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
        // SÉCURITÉ : réinitialiser un AUTRE administrateur exige de reconfirmer son propre mot de passe
        if (($target['role'] ?? '') === 'admin') {
            eq_members_require_reauth($me, $in['confirmPassword'] ?? null, $target);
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
        eq_temp_password_set_expiry($uid); // V-19 : mot de passe temporaire limité dans le temps
        eq_revoke_all_devices($uid);       // V-06 : jetons « rester connecté » du compte révoqués
        eq_append_server_audit($me ? $me['email'] : 'admin', 'temp_password_issued', 'Mot de passe temporaire généré pour ' . $target['email']);
        eq_json(['ok' => true, 'tempPassword' => $temp, 'email' => $target['email']]);
        break;
    }

    case 'revoke_sessions': {
        // V-06 : « Déconnecter tous ses appareils » depuis la fiche membre (jetons « rester connecté »
        // supprimés + sessions ouvertes fermées à leur prochaine requête). Sur son propre compte,
        // la session courante de l'admin reste ouverte.
        eq_require_admin_api();
        $target = eq_find_member((string)($in['email'] ?? ''));
        $uid = (int)$target['id'];
        $isSelf = $me && (int)$me['id'] === $uid;
        $revoked = eq_revoke_all_devices($uid, $isSelf);
        eq_append_server_audit($me ? $me['email'] : 'admin', 'sessions_revoked', 'Déconnexion de tous les appareils de ' . $target['email'] . " ({$revoked} jeton(s))");
        eq_json(['ok' => true, 'revokedDevices' => $revoked, 'email' => $target['email']]);
        break;
    }

    case 'promote_batch': {
        eq_require_capability('classes.manage');
        if (!eq_is_admin($me) && !eq_gate_is_allowed($me)) {
            eq_fail('Accès restreint : le site est actuellement en phase de tests privés.', 503, ['gateLocked' => true]);
        }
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
        if ($classeId > 0) {
            if (!eq_table_exists('classes_membres') || !eq_table_exists('classes_groupes')) {
                eq_fail('Tables de classes absentes. Exécutez la migration SQL dans Système & SQL.', 503);
            }
            $clsRow = eq_query('SELECT id, prof_id FROM classes_groupes WHERE id = ?', [$classeId])->fetch();
            if (!$clsRow) {
                eq_fail('Classe introuvable.', 404);
            }
            // Un enseignant ne peut promouvoir que ses propres classes
            if (eq_is_teacher($me) && (int)($clsRow['prof_id'] ?? 0) !== (int)$me['id']) {
                eq_fail('Vous ne pouvez promouvoir que vos propres classes.', 403);
            }
            $join = ' JOIN classes_membres cm ON cm.joueur_id = j.id';
            $where[] = 'cm.classe_id = ?';
            $params[] = $classeId;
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
        $nowProm = eq_now();
        foreach ($ids as $idVal) {
            $uid = (int)$idVal;
            eq_query('UPDATE joueurs SET niveau = ? WHERE id = ?', [$toNiveau, $uid]);
            eq_upsert('parametres', [
                'joueur_id'   => $uid,
                'cle'         => 'niveau_actuel',
                'valeur'      => $toNiveau,
                'type_valeur' => 'string',
                'modifie_le'  => $nowProm,
            ], ['joueur_id', 'cle']);
            eq_sync_profil($uid);
            $promoted++;
        }
        if ($classeId > 0) {
            eq_query('UPDATE classes_groupes SET niveau_defaut = ?, modifie_le = ? WHERE id = ?', [$toNiveau, $nowProm, $classeId]);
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

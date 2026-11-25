<?php
/* =============================================================================
   STATE.PHP — Correspondance « clés du jeu » ⇄ tables SQL
   -----------------------------------------------------------------------------
   Le moteur JavaScript du jeu (js/app.js, js/db.js…) lit et écrit ses données
   sous forme de clés « eduquest_* ». Ce fichier fait le lien avec la base :

     eduquest_opts_<scope>              → table parametres (1 ligne par option)
                                           + joueurs.xp / joueurs.coins
                                           + inventaire (articles achetés)
     eduquest_niveau_<scope>            → joueurs.niveau   (+ profils n8n)
     eduquest_filiere_<scope>           → joueurs.filiere  (+ profils n8n)
     eduquest_prog_<scope>_<mat>_<niv>  → table progression (1 ligne par niveau)
     eduquest_quests_<scope>            → table quetes_journalieres
     eduquest_boosters_<scope>          → table inventaire (categorie 'booster')
     eduquest_streak_<scope>            → donnees_joueur 'streak' + joueurs.streak
     eduquest_boosters_history_<scope>  → donnees_joueur 'boosters_history'
     eduquest_attempts_<scope>          → donnees_joueur 'attempts'
     eduquest_adaptive_<scope>          → donnees_joueur 'adaptive'
     eduquest_admin_data                → configuration_globale (+ configuration_site / _ia)
     eduquest_admin_security            → configuration_globale (hash du PIN jamais renvoyé)
     eduquest_admin_audit               → configuration_globale

   <scope> = « u_ » + e-mail en minuscules, caractères non alphanumériques → « _ »
   (même règle que _userScope() dans js/db.js).
   ============================================================================= */

const EQ_DATA_KEYS = [
    'streak'           => 'eduquest_streak_',
    'boosters_history' => 'eduquest_boosters_history_',
    'attempts'         => 'eduquest_attempts_',
    'adaptive'         => 'eduquest_adaptive_',
];

const EQ_MAX_LEVEL = 100;

function eq_scope(string $email): string
{
    $lower = function_exists('mb_strtolower') ? mb_strtolower(trim($email), 'UTF-8') : strtolower(trim($email));
    return 'u_' . preg_replace('/[^a-z0-9]/u', '_', $lower);
}

/* ---------------------------------------------------------------------------
   Configuration globale (clé → JSON)
   --------------------------------------------------------------------------- */

function eq_get_global_raw(string $cle): ?string
{
    try {
        $row = eq_query('SELECT valeur FROM configuration_globale WHERE cle = ?', [$cle])->fetch();
    } catch (Throwable $e) {
        return null;
    }
    return $row ? (string)$row['valeur'] : null;
}

function eq_get_global_json(string $cle)
{
    $raw = eq_get_global_raw($cle);
    return $raw === null ? null : json_decode($raw, true);
}

function eq_set_global(string $cle, ?string $valeur): void
{
    if ($valeur === null) {
        eq_query('DELETE FROM configuration_globale WHERE cle = ?', [$cle]);
        return;
    }
    eq_upsert('configuration_globale', ['cle' => $cle, 'valeur' => $valeur, 'modifie_le' => eq_now()], ['cle']);
}

/** Lit un réglage de siteConfig (configuration du panneau admin). */
function eq_site_config(string $key, $default = null)
{
    $data = eq_get_global_json('admin_data');
    if (is_array($data) && isset($data['siteConfig']) && is_array($data['siteConfig'])
        && array_key_exists($key, $data['siteConfig'])) {
        return $data['siteConfig'][$key];
    }
    return $default;
}

/* ---------------------------------------------------------------------------
   LECTURE : construit l'état envoyé au navigateur
   --------------------------------------------------------------------------- */

/**
 * @return array<string,string> clé localStorage => valeur (chaîne)
 */
function eq_build_state(?array $user): array
{
    $state = [];

    // --- Données globales (configuration administrateur) ---
    $adminData = eq_get_global_raw('admin_data');
    if ($adminData !== null) {
        $state['eduquest_admin_data'] = $adminData;
    }
    $sec = eq_get_global_json('admin_security');
    if (is_array($sec)) {
        $pinOn = !empty($sec['pinEnabled']) && !empty($sec['pinHash']);
        $state['eduquest_admin_security'] = json_encode([
            'pinEnabled'        => $pinOn,
            'pinHash'           => $pinOn ? 'server' : '', // le vrai hash reste côté serveur
            'inactivityMinutes' => (int)($sec['inactivityMinutes'] ?? 15),
        ]);
    }
    if ($user && eq_is_admin($user)) {
        $audit = eq_get_global_raw('admin_audit');
        if ($audit !== null) {
            $state['eduquest_admin_audit'] = $audit;
        }
    }

    if (!$user) {
        return $state;
    }

    $uid = (int)$user['id'];
    $s = eq_scope($user['email']);

    // --- Options ---
    $rows = eq_query('SELECT cle, valeur, type_valeur FROM parametres WHERE joueur_id = ?', [$uid])->fetchAll();
    if ($rows) {
        $opts = new stdClass();
        foreach ($rows as $r) {
            $opts->{$r['cle']} = $r['type_valeur'] === 'json' ? json_decode((string)$r['valeur']) : (string)$r['valeur'];
        }
        $state['eduquest_opts_' . $s] = json_encode($opts, JSON_UNESCAPED_UNICODE);
    }

    // --- Classe & filière ---
    if (!empty($user['niveau'])) {
        $state['eduquest_niveau_' . $s] = (string)$user['niveau'];
    }
    if (!empty($user['filiere'])) {
        $state['eduquest_filiere_' . $s] = (string)$user['filiere'];
    }

    // --- Progression ---
    $rows = eq_query(
        'SELECT matiere, niveau, niveau_num, etoiles, debloque FROM progression WHERE joueur_id = ? ORDER BY matiere, niveau, niveau_num',
        [$uid]
    )->fetchAll();
    $groups = [];
    foreach ($rows as $r) {
        $k = 'eduquest_prog_' . $s . '_' . $r['matiere'] . '_' . $r['niveau'];
        $groups[$k][(int)$r['niveau_num']] = ['unlocked' => (bool)$r['debloque'], 'stars' => (int)$r['etoiles']];
    }
    foreach ($groups as $k => $levels) {
        $state[$k] = json_encode(['levels' => (object)$levels], JSON_UNESCAPED_UNICODE);
    }

    // --- Quêtes du jour (dernier état connu) ---
    $q = eq_query(
        'SELECT quetes_json FROM quetes_journalieres WHERE joueur_id = ? ORDER BY date_quete DESC LIMIT 1',
        [$uid]
    )->fetch();
    if ($q) {
        $state['eduquest_quests_' . $s] = (string)$q['quetes_json'];
    }

    // --- Potions ---
    $rows = eq_query("SELECT item_id, quantite FROM inventaire WHERE joueur_id = ? AND categorie = 'booster'", [$uid])->fetchAll();
    if ($rows) {
        $b = new stdClass();
        foreach ($rows as $r) {
            $b->{$r['item_id']} = (int)$r['quantite'];
        }
        $state['eduquest_boosters_' . $s] = json_encode($b);
    }

    // --- Données JSON (série, historique potions, anti-triche, moteur adaptatif) ---
    $rows = eq_query('SELECT cle, valeur FROM donnees_joueur WHERE joueur_id = ?', [$uid])->fetchAll();
    foreach ($rows as $r) {
        if (array_key_exists($r['cle'], EQ_DATA_KEYS)) {
            $state[EQ_DATA_KEYS[$r['cle']] . $s] = (string)$r['valeur'];
        }
    }

    return $state;
}

/* ---------------------------------------------------------------------------
   ÉCRITURE : applique une modification envoyée par le navigateur
   --------------------------------------------------------------------------- */

/**
 * @return bool true si la clé a été enregistrée, false si elle est ignorée (non autorisée / invalide)
 */
function eq_apply_change(array $user, string $key, ?string $value): bool
{
    $uid = (int)$user['id'];
    $s = eq_scope($user['email']);

    // --- Clés globales : réservées à l'administrateur ---
    if (in_array($key, ['eduquest_admin_data', 'eduquest_admin_security', 'eduquest_admin_audit'], true)) {
        if (!eq_is_admin($user)) {
            return false;
        }
        return eq_save_admin_key($key, $value);
    }

    if ($key === 'eduquest_opts_' . $s) {
        return eq_save_options($uid, $value);
    }
    if ($key === 'eduquest_niveau_' . $s || $key === 'eduquest_filiere_' . $s) {
        $col = $key === 'eduquest_niveau_' . $s ? 'niveau' : 'filiere';
        $clean = $value === null ? null : substr(trim($value), 0, 50);
        eq_query("UPDATE joueurs SET $col = ? WHERE id = ?", [$clean === '' ? null : $clean, $uid]);
        eq_sync_profil($uid);
        return true;
    }
    if ($key === 'eduquest_quests_' . $s) {
        return eq_save_quests($uid, $value);
    }
    if ($key === 'eduquest_boosters_' . $s) {
        return eq_save_boosters($uid, $value);
    }
    foreach (EQ_DATA_KEYS as $cle => $prefix) {
        if ($key === $prefix . $s) {
            return eq_save_data($uid, $cle, $value);
        }
    }
    $progPrefix = 'eduquest_prog_' . $s . '_';
    if (strncmp($key, $progPrefix, strlen($progPrefix)) === 0) {
        $rest = substr($key, strlen($progPrefix));
        $pos = strrpos($rest, '_');
        if ($pos === false || $pos === 0) {
            return false;
        }
        return eq_save_progress($uid, substr($rest, 0, $pos), substr($rest, $pos + 1), $value);
    }
    return false;
}

function eq_save_options(int $uid, ?string $value): bool
{
    if ($value === null) {
        eq_query('DELETE FROM parametres WHERE joueur_id = ?', [$uid]);
        return true;
    }
    $opts = json_decode($value);
    if (!($opts instanceof stdClass)) {
        return false;
    }
    $now = eq_now();
    eq_query('DELETE FROM parametres WHERE joueur_id = ?', [$uid]);
    $ins = eq_pdo()->prepare('INSERT INTO parametres (joueur_id, cle, valeur, type_valeur, modifie_le) VALUES (?, ?, ?, ?, ?)'
        . ' ON DUPLICATE KEY UPDATE valeur = VALUES(valeur), type_valeur = VALUES(type_valeur)');
    foreach (get_object_vars($opts) as $cle => $v) {
        $cle = (string)$cle;
        if ($cle === '' || strlen($cle) > 100) {
            continue;
        }
        if (is_string($v)) {
            $ins->execute([$uid, $cle, $v, 'string', $now]);
        } else {
            $ins->execute([$uid, $cle, json_encode($v, JSON_UNESCAPED_UNICODE), 'json', $now]);
        }
    }

    // Colonnes lisibles dans joueurs (classement, panneau admin)
    $xp = isset($opts->dash_xp) ? max(0, (int)$opts->dash_xp) : null;
    $coins = isset($opts->dash_coins) ? max(0, (int)$opts->dash_coins) : null;
    if ($xp !== null || $coins !== null) {
        eq_query('UPDATE joueurs SET xp = COALESCE(?, xp), coins = COALESCE(?, coins) WHERE id = ?', [$xp, $coins, $uid]);
    }

    // Miroir des articles de boutique possédés dans la table inventaire
    if (isset($opts->dash_ownedSkins) && is_string($opts->dash_ownedSkins)) {
        $owned = json_decode($opts->dash_ownedSkins, true);
        if (is_array($owned)) {
            $isList = $owned === [] || array_keys($owned) === range(0, count($owned) - 1);
            $ids = $isList ? $owned : array_keys(array_filter($owned));
            $ids = array_values(array_unique(array_filter(array_map('strval', array_filter($ids, 'is_scalar')), fn($id) => $id !== '' && strlen($id) <= 100)));
            $equipped = [];
            foreach (['dash_equippedSkin', 'dash_equippedAura', 'dash_equippedAvatar', 'dash_equippedTitle', 'dash_equippedTheme'] as $f) {
                if (isset($opts->$f) && is_string($opts->$f) && $opts->$f !== '') {
                    $equipped[$opts->$f] = true;
                }
            }
            $existing = eq_query("SELECT item_id FROM inventaire WHERE joueur_id = ? AND categorie = 'article'", [$uid])->fetchAll(PDO::FETCH_COLUMN);
            foreach ($ids as $id) {
                if (in_array($id, $existing, true)) {
                    eq_query('UPDATE inventaire SET equipe = ? WHERE joueur_id = ? AND item_id = ?', [isset($equipped[$id]) ? 1 : 0, $uid, $id]);
                } else {
                    eq_upsert('inventaire', [
                        'joueur_id' => $uid, 'item_id' => $id, 'categorie' => 'article',
                        'quantite' => 1, 'equipe' => isset($equipped[$id]) ? 1 : 0, 'obtenu_le' => eq_now(),
                    ], ['joueur_id', 'item_id'], ['equipe']);
                }
            }
            foreach (array_diff($existing, $ids) as $gone) {
                eq_query("DELETE FROM inventaire WHERE joueur_id = ? AND item_id = ? AND categorie = 'article'", [$uid, $gone]);
            }
        }
    }
    return true;
}

function eq_save_progress(int $uid, string $matiere, string $niveau, ?string $value): bool
{
    $matiere = substr($matiere, 0, 100);
    $niveau = substr($niveau, 0, 50);
    if ($value === null) {
        eq_query('DELETE FROM progression WHERE joueur_id = ? AND matiere = ? AND niveau = ?', [$uid, $matiere, $niveau]);
        return true;
    }
    $data = json_decode($value, true);
    if (!is_array($data) || !isset($data['levels']) || !is_array($data['levels'])) {
        return false;
    }

    $wanted = [];
    foreach ($data['levels'] as $num => $lvl) {
        $n = (int)$num;
        if ($n < 1 || $n > EQ_MAX_LEVEL || !is_array($lvl)) {
            continue;
        }
        $stars = max(0, min(3, (int)($lvl['stars'] ?? 0)));
        $unlocked = !empty($lvl['unlocked']) || $stars > 0;
        if ($unlocked) {
            $wanted[$n] = ['stars' => $stars, 'unlocked' => 1];
        }
    }

    $existing = [];
    foreach (eq_query(
        'SELECT niveau_num, etoiles, debloque, termine_le FROM progression WHERE joueur_id = ? AND matiere = ? AND niveau = ?',
        [$uid, $matiere, $niveau]
    )->fetchAll() as $r) {
        $existing[(int)$r['niveau_num']] = $r;
    }

    $now = eq_now();
    foreach ($wanted as $n => $w) {
        if (isset($existing[$n])) {
            $old = $existing[$n];
            if ((int)$old['etoiles'] !== $w['stars'] || (int)$old['debloque'] !== 1) {
                $termine = $old['termine_le'] ?: ($w['stars'] > 0 ? $now : null);
                eq_query(
                    'UPDATE progression SET etoiles = ?, debloque = 1, termine_le = ?, modifie_le = ? WHERE joueur_id = ? AND matiere = ? AND niveau = ? AND niveau_num = ?',
                    [$w['stars'], $termine, $now, $uid, $matiere, $niveau, $n]
                );
            }
        } else {
            eq_query(
                'INSERT INTO progression (joueur_id, matiere, niveau, niveau_num, etoiles, debloque, termine_le, modifie_le) VALUES (?, ?, ?, ?, ?, 1, ?, ?)',
                [$uid, $matiere, $niveau, $n, $w['stars'], $w['stars'] > 0 ? $now : null, $now]
            );
        }
    }
    foreach (array_diff_key($existing, $wanted) as $n => $_) {
        eq_query('DELETE FROM progression WHERE joueur_id = ? AND matiere = ? AND niveau = ? AND niveau_num = ?', [$uid, $matiere, $niveau, $n]);
    }
    return true;
}

function eq_save_quests(int $uid, ?string $value): bool
{
    if ($value === null) {
        eq_query('DELETE FROM quetes_journalieres WHERE joueur_id = ?', [$uid]);
        return true;
    }
    $data = json_decode($value, true);
    if (!is_array($data)) {
        return false;
    }
    $date = (isset($data['date']) && is_string($data['date']) && preg_match('/^\d{4}-\d{2}-\d{2}$/', $data['date']))
        ? $data['date'] : date('Y-m-d');
    eq_upsert('quetes_journalieres', [
        'joueur_id'     => $uid,
        'date_quete'    => $date,
        'quetes_json'   => $value,
        'bonus_reclame' => !empty($data['bonusClaimed']) ? 1 : 0,
        'modifie_le'    => eq_now(),
    ], ['joueur_id', 'date_quete']);
    return true;
}

function eq_save_boosters(int $uid, ?string $value): bool
{
    if ($value === null) {
        eq_query("DELETE FROM inventaire WHERE joueur_id = ? AND categorie = 'booster'", [$uid]);
        return true;
    }
    $map = json_decode($value, true);
    if (!is_array($map)) {
        return false;
    }
    $keep = [];
    foreach ($map as $id => $qty) {
        $id = (string)$id;
        if ($id === '' || strlen($id) > 100) {
            continue;
        }
        $keep[] = $id;
        eq_upsert('inventaire', [
            'joueur_id' => $uid, 'item_id' => $id, 'categorie' => 'booster',
            'quantite' => max(0, (int)$qty), 'equipe' => 0, 'obtenu_le' => eq_now(),
        ], ['joueur_id', 'item_id'], ['categorie', 'quantite']);
    }
    $existing = eq_query("SELECT item_id FROM inventaire WHERE joueur_id = ? AND categorie = 'booster'", [$uid])->fetchAll(PDO::FETCH_COLUMN);
    foreach (array_diff($existing, $keep) as $gone) {
        eq_query("DELETE FROM inventaire WHERE joueur_id = ? AND item_id = ? AND categorie = 'booster'", [$uid, $gone]);
    }
    return true;
}

function eq_save_data(int $uid, string $cle, ?string $value): bool
{
    if ($value === null) {
        eq_query('DELETE FROM donnees_joueur WHERE joueur_id = ? AND cle = ?', [$uid, $cle]);
        if ($cle === 'streak') {
            eq_query('UPDATE joueurs SET streak = 0 WHERE id = ?', [$uid]);
        }
        return true;
    }
    $decoded = json_decode($value, true);
    if ($decoded === null && trim($value) !== 'null') {
        return false;
    }
    eq_upsert('donnees_joueur', ['joueur_id' => $uid, 'cle' => $cle, 'valeur' => $value, 'modifie_le' => eq_now()], ['joueur_id', 'cle']);
    if ($cle === 'streak' && is_array($decoded)) {
        eq_query('UPDATE joueurs SET streak = ?, max_streak = ? WHERE id = ?', [
            max(0, (int)($decoded['count'] ?? 0)), max(0, (int)($decoded['best'] ?? 0)), $uid,
        ]);
    }
    return true;
}

function eq_save_admin_key(string $key, ?string $value): bool
{
    if ($key === 'eduquest_admin_data') {
        if ($value === null) {
            eq_set_global('admin_data', null);
            return true;
        }
        $data = json_decode($value, true);
        if (!is_array($data)) {
            return false;
        }
        eq_set_global('admin_data', $value);
        // Copies lisibles dans configuration_site / configuration_ia
        foreach (['siteConfig' => 'configuration_site', 'aiConfig' => 'configuration_ia'] as $field => $table) {
            if (!isset($data[$field]) || !is_array($data[$field])) {
                continue;
            }
            foreach ($data[$field] as $cle => $v) {
                if (strlen((string)$cle) > 100) {
                    continue;
                }
                $str = is_bool($v) ? ($v ? 'true' : 'false') : (is_scalar($v) ? (string)$v : json_encode($v, JSON_UNESCAPED_UNICODE));
                eq_upsert($table, ['cle' => (string)$cle, 'valeur' => (string)$str, 'modifie_le' => eq_now()], ['cle'], ['valeur', 'modifie_le']);
            }
        }
        return true;
    }

    if ($key === 'eduquest_admin_security') {
        if ($value === null) {
            eq_set_global('admin_security', null);
            return true;
        }
        $new = json_decode($value, true);
        if (!is_array($new)) {
            return false;
        }
        $old = eq_get_global_json('admin_security');
        $oldHash = is_array($old) ? (string)($old['pinHash'] ?? '') : '';
        $hash = (string)($new['pinHash'] ?? '');
        if ($hash === 'server') {
            $hash = $oldHash; // le navigateur ne connaît que le marqueur
        } elseif ($hash !== '' && $hash !== $oldHash) {
            $_SESSION['pin_ok'] = true; // l'admin qui vient de définir le PIN est déjà authentifié
        }
        eq_set_global('admin_security', json_encode([
            'pinEnabled'        => !empty($new['pinEnabled']) && $hash !== '',
            'pinHash'           => $hash,
            'inactivityMinutes' => min(120, max(1, (int)($new['inactivityMinutes'] ?? 15))),
        ]));
        return true;
    }

    // eduquest_admin_audit
    if ($value !== null && !is_array(json_decode($value, true))) {
        return false;
    }
    eq_set_global('admin_audit', $value);
    return true;
}

/** Met à jour la table profils (workflow n8n) : user_id = id du joueur. */
function eq_sync_profil(int $uid): void
{
    $u = eq_query('SELECT username, niveau, filiere FROM joueurs WHERE id = ?', [$uid])->fetch();
    if (!$u) {
        return;
    }
    $prefs = json_encode([
        'username' => $u['username'],
        'niveau'   => $u['niveau'],
        'filiere'  => $u['filiere'],
    ], JSON_UNESCAPED_UNICODE);
    eq_upsert('profils', [
        'user_id'       => (string)$uid,
        'niveau_global' => $u['niveau'],
        'preferences'   => $prefs,
    ], ['user_id'], ['niveau_global', 'preferences']);
}

/* ---------------------------------------------------------------------------
   Membres (panneau d'administration)
   --------------------------------------------------------------------------- */

function eq_member_row(array $j): array
{
    $badges = eq_query("SELECT valeur FROM parametres WHERE joueur_id = ? AND cle = 'dash_badges'", [(int)$j['id']])->fetchColumn();
    $list = $badges ? json_decode((string)$badges, true) : [];
    return [
        'email'       => $j['email'],
        'username'    => $j['username'],
        'role'        => $j['role'] === 'admin' ? 'admin' : 'eleve',
        'created'     => $j['cree_le'] ? date('c', strtotime((string)$j['cree_le'])) : null,
        'niveau'      => $j['niveau'] ?: '6eme',
        'filiere'     => $j['filiere'] ?: 'generale',
        'xp'          => (int)$j['xp'],
        'coins'       => (int)$j['coins'],
        'badgesCount' => is_array($list) ? count($list) : 0,
    ];
}

/** Remise à zéro de la progression d'un joueur (le compte et ses options sont conservés). */
function eq_reset_progress(int $uid): void
{
    eq_query('DELETE FROM progression WHERE joueur_id = ?', [$uid]);
    eq_query('DELETE FROM quetes_journalieres WHERE joueur_id = ?', [$uid]);
    eq_query("DELETE FROM inventaire WHERE joueur_id = ? AND categorie = 'booster'", [$uid]);
    eq_query('DELETE FROM donnees_joueur WHERE joueur_id = ?', [$uid]);
    foreach (['dash_xp' => '0', 'dash_coins' => '30', 'dash_badges' => '[]'] as $cle => $v) {
        eq_upsert('parametres', ['joueur_id' => $uid, 'cle' => $cle, 'valeur' => $v, 'type_valeur' => 'string', 'modifie_le' => eq_now()], ['joueur_id', 'cle']);
    }
    eq_query('UPDATE joueurs SET xp = 0, coins = 30, streak = 0, max_streak = 0 WHERE id = ?', [$uid]);
}

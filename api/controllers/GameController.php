<?php

declare(strict_types=1);

/**
 * =============================================================================
 * API/CONTROLLERS/GAMECONTROLLER.PHP — EDUQUEST v1.26.0
 * Options, Progression, Quêtes, Inventaire, Badges, Streak, Grimoire & Devoirs
 * =============================================================================
 */

class GameController
{
    /**
     * Upsert compatible à la fois MySQL et SQLite pour la table parametres.
     */
    public static function upsertOptionInternal(PDO $pdo, int $joueurId, string $cle, string $valeur): void
    {
        $driver = Database::getDriver();
        if ($driver === 'mysql') {
            $stmt = $pdo->prepare('INSERT INTO parametres (joueur_id, cle, valeur)
                                   VALUES (:jid, :cle, :val)
                                   ON DUPLICATE KEY UPDATE valeur = VALUES(valeur), modifie_le = CURRENT_TIMESTAMP');
        } else {
            $stmt = $pdo->prepare('INSERT INTO parametres (joueur_id, cle, valeur)
                                   VALUES (:jid, :cle, :val)
                                   ON CONFLICT(joueur_id, cle) DO UPDATE SET valeur = excluded.valeur, modifie_le = CURRENT_TIMESTAMP');
        }
        $stmt->execute([
            ':jid' => $joueurId,
            ':cle' => $cle,
            ':val' => $valeur,
        ]);

        // Synchronise automatiquement joueurs.xp et joueurs.coins pour le classement SQL
        if ($cle === 'dash_xp') {
            $xp = max(0, (int)$valeur);
            $pdo->prepare('UPDATE joueurs SET xp = :xp WHERE id = :id')->execute([':xp' => $xp, ':id' => $joueurId]);
        } elseif ($cle === 'dash_coins') {
            $coins = max(0, (int)$valeur);
            $pdo->prepare('UPDATE joueurs SET coins = :coins WHERE id = :id')->execute([':coins' => $coins, ':id' => $joueurId]);
        } elseif ($cle === 'dash_badges') {
            // Synchronise aussi la table joueurs_badges
            $list = json_decode($valeur, true);
            if (is_array($list)) {
                self::syncBadgesTable($pdo, $joueurId, $list);
            }
        }
    }

    private static function syncBadgesTable(PDO $pdo, int $joueurId, array $badgeIds): void
    {
        $driver = Database::getDriver();
        $sql = $driver === 'mysql'
            ? 'INSERT IGNORE INTO joueurs_badges (joueur_id, badge_id) VALUES (:jid, :bid)'
            : 'INSERT OR IGNORE INTO joueurs_badges (joueur_id, badge_id) VALUES (:jid, :bid)';
        $stmt = $pdo->prepare($sql);
        foreach ($badgeIds as $bid) {
            $clean = trim((string)$bid);
            if ($clean !== '') {
                $stmt->execute([':jid' => $joueurId, ':bid' => $clean]);
            }
        }
    }

    public static function getOptions(PDO $pdo): never
    {
        $user = JwtAuth::requireUser($pdo, false);
        $stmt = $pdo->prepare('SELECT cle, valeur FROM parametres WHERE joueur_id = :jid');
        $stmt->execute([':jid' => (int)$user['id']]);
        $rows = $stmt->fetchAll();

        // S'assure que dash_xp et dash_coins reflètent au minimum les colonnes de la table joueurs
        $map = [];
        foreach ($rows as $r) {
            $map[$r['cle']] = (string)$r['valeur'];
        }
        if (!isset($map['dash_xp']) || (int)$map['dash_xp'] < (int)$user['xp']) {
            $map['dash_xp'] = (string)((int)$user['xp']);
        }
        if (!isset($map['dash_coins'])) {
            $map['dash_coins'] = (string)((int)$user['coins']);
        }

        $result = [];
        foreach ($map as $k => $v) {
            $result[] = ['cle' => $k, 'valeur' => $v];
        }
        ApiResponse::json($result);
    }

    public static function getOptionByKey(PDO $pdo, string $cle): never
    {
        $user = JwtAuth::requireUser($pdo, false);
        $stmt = $pdo->prepare('SELECT cle, valeur FROM parametres WHERE joueur_id = :jid AND cle = :cle LIMIT 1');
        $stmt->execute([':jid' => (int)$user['id'], ':cle' => $cle]);
        $row = $stmt->fetch();
        if (!$row) {
            if ($cle === 'dash_xp') {
                ApiResponse::json(['cle' => 'dash_xp', 'valeur' => (string)$user['xp']]);
            }
            if ($cle === 'dash_coins') {
                ApiResponse::json(['cle' => 'dash_coins', 'valeur' => (string)$user['coins']]);
            }
            ApiResponse::json(['cle' => $cle, 'valeur' => null]);
        }
        ApiResponse::json(['cle' => (string)$row['cle'], 'valeur' => (string)$row['valeur']]);
    }

    public static function saveOption(PDO $pdo, array $body): never
    {
        $user = JwtAuth::requireUser($pdo, false);
        $cle = trim((string)($body['cle'] ?? ''));
        $valeur = isset($body['valeur']) ? (is_scalar($body['valeur']) ? (string)$body['valeur'] : (string)json_encode($body['valeur'])) : '';

        if ($cle === '') {
            ApiResponse::error("Clé d'option manquante.", 400);
        }

        self::upsertOptionInternal($pdo, (int)$user['id'], $cle, $valeur);
        ApiResponse::json(['ok' => true, 'cle' => $cle, 'valeur' => $valeur]);
    }

    public static function getProgression(PDO $pdo, string $matiere, string $niveau): never
    {
        $user = JwtAuth::requireUser($pdo, false);
        $mat = Database::normalizeSubjectId($matiere);
        $niv = strtolower(trim($niveau ?: '6eme'));

        $stmt = $pdo->prepare('SELECT niveau_num, etoiles, debloque FROM progression
                               WHERE joueur_id = :jid AND (matiere = :mat OR matiere = :rawmat) AND niveau = :niv
                               ORDER BY niveau_num ASC');
        $stmt->execute([
            ':jid'    => (int)$user['id'],
            ':mat'    => $mat,
            ':rawmat' => strtolower(trim($matiere)),
            ':niv'    => $niv,
        ]);
        $rows = $stmt->fetchAll();

        $levels = [];
        foreach ($rows as $r) {
            $num = (int)$r['niveau_num'];
            $levels[$num] = [
                'unlocked' => (bool)$r['debloque'],
                'stars'    => (int)$r['etoiles'],
            ];
        }

        if (empty($levels)) {
            $levels[1] = ['unlocked' => true, 'stars' => 0];
        }

        ApiResponse::json(['levels' => $levels]);
    }

    public static function saveProgression(PDO $pdo, array $body): never
    {
        $user = JwtAuth::requireUser($pdo, false);
        $mat = Database::normalizeSubjectId((string)($body['matiere'] ?? ''));
        $niv = strtolower(trim((string)($body['niveau'] ?? '6eme')));
        $data = $body['data'] ?? [];
        $levels = is_array($data['levels'] ?? null) ? $data['levels'] : [];

        if ($mat === '' || empty($levels)) {
            ApiResponse::error('Données de progression invalides.', 400);
        }

        $driver = Database::getDriver();
        if ($driver === 'mysql') {
            $sql = 'INSERT INTO progression (joueur_id, matiere, niveau, niveau_num, etoiles, debloque, termine_le)
                    VALUES (:jid, :mat, :niv, :num, :stars, :unl, :term)
                    ON DUPLICATE KEY UPDATE
                        etoiles = GREATEST(etoiles, VALUES(etoiles)),
                        debloque = (debloque OR VALUES(debloque)),
                        termine_le = COALESCE(termine_le, VALUES(termine_le)),
                        modifie_le = CURRENT_TIMESTAMP';
        } else {
            $sql = 'INSERT INTO progression (joueur_id, matiere, niveau, niveau_num, etoiles, debloque, termine_le)
                    VALUES (:jid, :mat, :niv, :num, :stars, :unl, :term)
                    ON CONFLICT(joueur_id, matiere, niveau, niveau_num) DO UPDATE SET
                        etoiles = MAX(progression.etoiles, excluded.etoiles),
                        debloque = MAX(progression.debloque, excluded.debloque),
                        termine_le = COALESCE(progression.termine_le, excluded.termine_le),
                        modifie_le = CURRENT_TIMESTAMP';
        }

        $pdo->beginTransaction();
        try {
            $stmt = $pdo->prepare($sql);
            foreach ($levels as $numKey => $info) {
                $num = (int)$numKey;
                if ($num < 1 || $num > 100 || !is_array($info)) {
                    continue;
                }
                $stars = max(0, min(3, (int)($info['stars'] ?? 0)));
                $unlocked = !empty($info['unlocked']) ? 1 : 0;
                // N'insère en SQL que les niveaux débloqués ou étoilés pour garder la table compacte
                if ($unlocked === 0 && $stars === 0 && $num > 1) {
                    continue;
                }
                $stmt->execute([
                    ':jid'   => (int)$user['id'],
                    ':mat'   => $mat,
                    ':niv'   => $niv,
                    ':num'   => $num,
                    ':stars' => $stars,
                    ':unl'   => $unlocked,
                    ':term'  => $stars > 0 ? date('Y-m-d H:i:s') : null,
                ]);
            }
            $pdo->commit();
        } catch (Throwable $e) {
            if ($pdo->inTransaction()) {
                $pdo->rollBack();
            }
            ApiResponse::error('Erreur lors de la sauvegarde de la progression : ' . $e->getMessage(), 500);
        }

        ApiResponse::json(['ok' => true]);
    }

    public static function getDailyQuests(PDO $pdo): never
    {
        $user = JwtAuth::requireUser($pdo, false);
        $today = date('Y-m-d');
        $stmt = $pdo->prepare('SELECT quetes_json, bonus_reclame, date_quete FROM quetes_journalieres
                               WHERE joueur_id = :jid ORDER BY date_quete DESC LIMIT 1');
        $stmt->execute([':jid' => (int)$user['id']]);
        $row = $stmt->fetch();

        if (!$row) {
            ApiResponse::json(['ok' => true, 'quests' => null, 'date' => $today]);
        }

        $decoded = json_decode((string)$row['quetes_json'], true);
        ApiResponse::json([
            'ok'     => true,
            'quests' => is_array($decoded) ? $decoded : null,
            'date'   => (string)$row['date_quete'],
        ]);
    }

    public static function saveDailyQuests(PDO $pdo, array $body): never
    {
        $user = JwtAuth::requireUser($pdo, false);
        $questsObj = $body['quests'] ?? $body;
        $date = isset($questsObj['date']) && preg_match('/^\d{4}-\d{2}-\d{2}$/', (string)$questsObj['date'])
            ? (string)$questsObj['date']
            : date('Y-m-d');
        $bonusClaimed = !empty($questsObj['bonusClaimed']) ? 1 : 0;
        $json = (string)json_encode($questsObj, JSON_UNESCAPED_UNICODE);

        $driver = Database::getDriver();
        if ($driver === 'mysql') {
            $sql = 'INSERT INTO quetes_journalieres (joueur_id, date_quete, quetes_json, bonus_reclame)
                    VALUES (:jid, :dt, :qjson, :bonus)
                    ON DUPLICATE KEY UPDATE quetes_json = VALUES(quetes_json), bonus_reclame = VALUES(bonus_reclame)';
        } else {
            $sql = 'INSERT INTO quetes_journalieres (joueur_id, date_quete, quetes_json, bonus_reclame)
                    VALUES (:jid, :dt, :qjson, :bonus)
                    ON CONFLICT(joueur_id, date_quete) DO UPDATE SET quetes_json = excluded.quetes_json, bonus_reclame = excluded.bonus_reclame';
        }
        $stmt = $pdo->prepare($sql);
        $stmt->execute([
            ':jid'   => (int)$user['id'],
            ':dt'    => $date,
            ':qjson' => $json,
            ':bonus' => $bonusClaimed,
        ]);

        ApiResponse::json(['ok' => true]);
    }

    public static function getInventory(PDO $pdo): never
    {
        $user = JwtAuth::requireUser($pdo, false);
        $stmt = $pdo->prepare('SELECT item_id, categorie, quantite, equipe FROM inventaire WHERE joueur_id = :jid');
        $stmt->execute([':jid' => (int)$user['id']]);
        $items = $stmt->fetchAll();

        $boosters = [];
        foreach ($items as $it) {
            if ($it['categorie'] === 'booster' && (int)$it['quantite'] > 0) {
                $boosters[$it['item_id']] = (int)$it['quantite'];
            }
        }

        ApiResponse::json([
            'ok'       => true,
            'items'    => $items,
            'boosters' => $boosters,
        ]);
    }

    public static function updateBooster(PDO $pdo, array $body): never
    {
        $user = JwtAuth::requireUser($pdo, false);
        $itemId = trim((string)($body['item_id'] ?? ''));
        $delta = (int)($body['delta'] ?? 0);
        $exact = isset($body['quantite']) ? max(0, (int)$body['quantite']) : null;

        if ($itemId === '') {
            ApiResponse::error('Identifiant de booster manquant.', 400);
        }

        $stmt = $pdo->prepare('SELECT quantite FROM inventaire WHERE joueur_id = :jid AND item_id = :iid LIMIT 1');
        $stmt->execute([':jid' => (int)$user['id'], ':iid' => $itemId]);
        $current = $stmt->fetchColumn();
        $currentQty = $current !== false ? (int)$current : 0;
        $newQty = $exact !== null ? $exact : max(0, $currentQty + $delta);

        $driver = Database::getDriver();
        if ($driver === 'mysql') {
            $up = $pdo->prepare("INSERT INTO inventaire (joueur_id, item_id, categorie, quantite, equipe)
                                 VALUES (:jid, :iid, 'booster', :qty, 0)
                                 ON DUPLICATE KEY UPDATE quantite = VALUES(quantite)");
        } else {
            $up = $pdo->prepare("INSERT INTO inventaire (joueur_id, item_id, categorie, quantite, equipe)
                                 VALUES (:jid, :iid, 'booster', :qty, 0)
                                 ON CONFLICT(joueur_id, item_id) DO UPDATE SET quantite = excluded.quantite");
        }
        $up->execute([':jid' => (int)$user['id'], ':iid' => $itemId, ':qty' => $newQty]);

        ApiResponse::json(['ok' => true, 'item_id' => $itemId, 'quantite' => $newQty]);
    }

    public static function saveStreak(PDO $pdo, array $body): never
    {
        $user = JwtAuth::requireUser($pdo, false);
        $streak = max(0, (int)($body['count'] ?? $body['streak'] ?? 0));
        $maxStreak = max($streak, (int)($body['best'] ?? $body['max_streak'] ?? $user['max_streak'] ?? 0));
        $combo = max(0, (int)($body['combo'] ?? 0));
        $maxCombo = max($combo, (int)($body['maxCombo'] ?? $user['max_combo'] ?? 0));

        $stmt = $pdo->prepare('UPDATE joueurs SET streak = :s, max_streak = :ms, combo = :c, max_combo = :mc WHERE id = :id');
        $stmt->execute([
            ':s'  => $streak,
            ':ms' => $maxStreak,
            ':c'  => $combo,
            ':mc' => $maxCombo,
            ':id' => (int)$user['id'],
        ]);

        ApiResponse::json([
            'ok'         => true,
            'streak'     => $streak,
            'max_streak' => $maxStreak,
            'combo'      => $combo,
            'max_combo'  => $maxCombo,
        ]);
    }

    public static function getBadges(PDO $pdo): never
    {
        $user = JwtAuth::requireUser($pdo, false);
        $stmt = $pdo->prepare('SELECT badge_id, obtenu_le FROM joueurs_badges WHERE joueur_id = :jid ORDER BY obtenu_le ASC');
        $stmt->execute([':jid' => (int)$user['id']]);
        $rows = $stmt->fetchAll();
        $ids = array_map(fn($r) => (string)$r['badge_id'], $rows);
        ApiResponse::json(['ok' => true, 'badges' => $ids]);
    }

    public static function saveBadges(PDO $pdo, array $body): never
    {
        $user = JwtAuth::requireUser($pdo, false);
        $action = (string)($body['action'] ?? 'unlock');
        $badgeId = trim((string)($body['badgeId'] ?? ''));

        if ($action === 'reset') {
            $pdo->prepare('DELETE FROM joueurs_badges WHERE joueur_id = :jid')->execute([':jid' => (int)$user['id']]);
            self::upsertOptionInternal($pdo, (int)$user['id'], 'dash_badges', '[]');
            ApiResponse::json(['ok' => true, 'badges' => []]);
        }

        if ($action === 'set' && isset($body['badges']) && is_array($body['badges'])) {
            $pdo->prepare('DELETE FROM joueurs_badges WHERE joueur_id = :jid')->execute([':jid' => (int)$user['id']]);
            self::syncBadgesTable($pdo, (int)$user['id'], $body['badges']);
            ApiResponse::json(['ok' => true, 'badges' => array_values($body['badges'])]);
        }

        if ($badgeId !== '') {
            if ($action === 'lock') {
                $pdo->prepare('DELETE FROM joueurs_badges WHERE joueur_id = :jid AND badge_id = :bid')
                    ->execute([':jid' => (int)$user['id'], ':bid' => $badgeId]);
            } else {
                self::syncBadgesTable($pdo, (int)$user['id'], [$badgeId]);
            }
        }

        $stmt = $pdo->prepare('SELECT badge_id FROM joueurs_badges WHERE joueur_id = :jid');
        $stmt->execute([':jid' => (int)$user['id']]);
        $list = array_map(fn($r) => (string)$r['badge_id'], $stmt->fetchAll());

        ApiResponse::json(['ok' => true, 'badges' => $list]);
    }

    /**
     * Synchronisation complète d'un profil invité (localStorage) vers le compte SQL.
     */
    public static function syncPlayer(PDO $pdo, array $body): never
    {
        $user = JwtAuth::requireUser($pdo, false);
        $jid = (int)$user['id'];

        if (!empty($body['options']) && is_array($body['options'])) {
            foreach ($body['options'] as $k => $v) {
                $valStr = is_scalar($v) ? (string)$v : (string)json_encode($v);
                self::upsertOptionInternal($pdo, $jid, (string)$k, $valStr);
            }
        }

        if (!empty($body['boosters']) && is_array($body['boosters'])) {
            $driver = Database::getDriver();
            $sql = $driver === 'mysql'
                ? "INSERT INTO inventaire (joueur_id, item_id, categorie, quantite, equipe) VALUES (:jid, :iid, 'booster', :qty, 0)
                   ON DUPLICATE KEY UPDATE quantite = GREATEST(quantite, VALUES(quantite))"
                : "INSERT INTO inventaire (joueur_id, item_id, categorie, quantite, equipe) VALUES (:jid, :iid, 'booster', :qty, 0)
                   ON CONFLICT(joueur_id, item_id) DO UPDATE SET quantite = MAX(inventaire.quantite, excluded.quantite)";
            $stmt = $pdo->prepare($sql);
            foreach ($body['boosters'] as $iid => $qty) {
                $stmt->execute([':jid' => $jid, ':iid' => (string)$iid, ':qty' => max(0, (int)$qty)]);
            }
        }

        if (!empty($body['badges']) && is_array($body['badges'])) {
            self::syncBadgesTable($pdo, $jid, $body['badges']);
        }

        // Retourne l'état SQL consolidé du joueur
        $optStmt = $pdo->prepare('SELECT cle, valeur FROM parametres WHERE joueur_id = :jid');
        $optStmt->execute([':jid' => $jid]);
        $opts = [];
        foreach ($optStmt->fetchAll() as $r) {
            $opts[$r['cle']] = $r['valeur'];
        }

        $invStmt = $pdo->prepare("SELECT item_id, quantite FROM inventaire WHERE joueur_id = :jid AND categorie = 'booster'");
        $invStmt->execute([':jid' => $jid]);
        $boosters = [];
        foreach ($invStmt->fetchAll() as $r) {
            $boosters[$r['item_id']] = (int)$r['quantite'];
        }

        $bdgStmt = $pdo->prepare('SELECT badge_id FROM joueurs_badges WHERE joueur_id = :jid');
        $bdgStmt->execute([':jid' => $jid]);
        $badges = array_map(fn($r) => (string)$r['badge_id'], $bdgStmt->fetchAll());

        ApiResponse::json([
            'ok'       => true,
            'options'  => $opts,
            'boosters' => $boosters,
            'badges'   => $badges,
            'xp'       => (int)$user['xp'],
            'coins'    => (int)$user['coins'],
            'streak'   => (int)$user['streak'],
        ]);
    }

    /**
     * Grimoire des Erreurs (SRS Leitner)
     */
    public static function getGrimoire(PDO $pdo): never
    {
        $user = JwtAuth::requireUser($pdo, false);
        $stmt = $pdo->prepare('SELECT id, matiere, niveau, question_hash, lecon_json, boite_leitner, nb_erreurs, prochaine_revision, maitrise
                               FROM grimoire_erreurs WHERE joueur_id = :jid AND maitrise = 0
                               ORDER BY prochaine_revision ASC, boite_leitner ASC LIMIT 50');
        $stmt->execute([':jid' => (int)$user['id']]);
        $rows = $stmt->fetchAll();

        $items = [];
        foreach ($rows as $r) {
            $items[] = [
                'id'            => (int)$r['id'],
                'matiere'       => (string)$r['matiere'],
                'niveau'        => (string)$r['niveau'],
                'hash'          => (string)$r['question_hash'],
                'lesson'        => json_decode((string)$r['lecon_json'], true),
                'box'           => (int)$r['boite_leitner'],
                'errors'        => (int)$r['nb_erreurs'],
                'nextReview'    => (string)$r['prochaine_revision'],
                'due'           => ((string)$r['prochaine_revision'] <= date('Y-m-d')),
            ];
        }

        ApiResponse::json(['ok' => true, 'items' => $items]);
    }

    public static function addGrimoireError(PDO $pdo, array $body): never
    {
        $user = JwtAuth::requireUser($pdo, false);
        $matiere = Database::normalizeSubjectId((string)($body['matiere'] ?? 'maths'));
        $niveau = strtolower(trim((string)($body['niveau'] ?? '6eme')));
        $lesson = $body['lesson'] ?? null;
        if (!is_array($lesson) || empty($lesson['q'])) {
            ApiResponse::error('Leçon invalide pour le Grimoire.', 400);
        }

        $qHash = substr(hash('sha256', $matiere . '|' . $niveau . '|' . trim((string)$lesson['q'])), 0, 32);
        $lJson = (string)json_encode($lesson, JSON_UNESCAPED_UNICODE);
        $today = date('Y-m-d');

        $driver = Database::getDriver();
        if ($driver === 'mysql') {
            $sql = 'INSERT INTO grimoire_erreurs (joueur_id, matiere, niveau, question_hash, lecon_json, boite_leitner, nb_erreurs, prochaine_revision, maitrise)
                    VALUES (:jid, :mat, :niv, :qh, :lj, 1, 1, :rev, 0)
                    ON DUPLICATE KEY UPDATE boite_leitner = 1, nb_erreurs = nb_erreurs + 1, prochaine_revision = VALUES(prochaine_revision), maitrise = 0';
        } else {
            $sql = 'INSERT INTO grimoire_erreurs (joueur_id, matiere, niveau, question_hash, lecon_json, boite_leitner, nb_erreurs, prochaine_revision, maitrise)
                    VALUES (:jid, :mat, :niv, :qh, :lj, 1, 1, :rev, 0)
                    ON CONFLICT(joueur_id, question_hash) DO UPDATE SET boite_leitner = 1, nb_erreurs = grimoire_erreurs.nb_erreurs + 1, prochaine_revision = excluded.prochaine_revision, maitrise = 0';
        }
        $stmt = $pdo->prepare($sql);
        $stmt->execute([
            ':jid' => (int)$user['id'],
            ':mat' => $matiere,
            ':niv' => $niveau,
            ':qh'  => $qHash,
            ':lj'  => $lJson,
            ':rev' => $today,
        ]);

        ApiResponse::json(['ok' => true, 'hash' => $qHash]);
    }

    public static function reviewGrimoire(PDO $pdo, array $body): never
    {
        $user = JwtAuth::requireUser($pdo, false);
        $hash = trim((string)($body['hash'] ?? ''));
        $correct = !empty($body['correct']);

        $stmt = $pdo->prepare('SELECT * FROM grimoire_erreurs WHERE joueur_id = :jid AND question_hash = :qh LIMIT 1');
        $stmt->execute([':jid' => (int)$user['id'], ':qh' => $hash]);
        $row = $stmt->fetch();
        if (!$row) {
            ApiResponse::error('Entrée du grimoire introuvable.', 404);
        }

        $box = (int)$row['boite_leitner'];
        $maitrise = 0;
        if ($correct) {
            $box++;
            if ($box > 3) {
                $maitrise = 1;
                $nextDays = 30;
            } elseif ($box === 2) {
                $nextDays = 3;
            } else {
                $nextDays = 7;
            }
        } else {
            $box = 1;
            $nextDays = 1;
        }

        $nextDate = date('Y-m-d', strtotime("+{$nextDays} days"));
        $up = $pdo->prepare('UPDATE grimoire_erreurs SET boite_leitner = :b, prochaine_revision = :rev, maitrise = :m WHERE id = :id');
        $up->execute([':b' => $box, ':rev' => $nextDate, ':m' => $maitrise, ':id' => (int)$row['id']]);

        ApiResponse::json(['ok' => true, 'box' => $box, 'mastered' => (bool)$maitrise, 'nextReview' => $nextDate]);
    }

    /**
     * Devoirs sur mesure (consultation par code & soumission de copie)
     */
    public static function getDevoirByCode(PDO $pdo, string $code): never
    {
        $clean = strtoupper(trim($code));
        $stmt = $pdo->prepare('SELECT * FROM devoirs WHERE UPPER(code_devoir) = :code AND actif = 1 LIMIT 1');
        $stmt->execute([':code' => $clean]);
        $row = $stmt->fetch();
        if (!$row) {
            ApiResponse::error('Aucun devoir actif trouvé pour ce code.', 404);
        }
        ApiResponse::json([
            'ok'        => true,
            'code'      => (string)$row['code_devoir'],
            'titre'     => (string)$row['titre'],
            'matiere'   => (string)$row['matiere'],
            'niveau'    => (string)$row['niveau_scolaire'],
            'questions' => json_decode((string)$row['questions_json'], true) ?: [],
            'deadline'  => $row['date_limite'],
        ]);
    }

    public static function submitDevoirResult(PDO $pdo, array $body): never
    {
        $user = JwtAuth::optionalUser($pdo);
        $code = strtoupper(trim((string)($body['code'] ?? '')));
        $nomEleve = trim((string)($body['nom_eleve'] ?? ($user['username'] ?? 'Élève')));
        $score = max(0, (int)($body['score'] ?? 0));
        $total = max(1, (int)($body['total'] ?? 10));
        $tempsSec = max(0, (int)($body['temps_sec'] ?? 0));

        $stmt = $pdo->prepare('SELECT id FROM devoirs WHERE UPPER(code_devoir) = :code LIMIT 1');
        $stmt->execute([':code' => $code]);
        $devoirId = $stmt->fetchColumn();
        if (!$devoirId) {
            ApiResponse::error('Devoir introuvable.', 404);
        }

        $note20 = round(($score / $total) * 20, 2);
        $certificat = strtoupper(substr(hash('sha256', $code . '|' . $nomEleve . '|' . $score . '/' . $total . '|eduquest_cert'), 0, 12));

        $ins = $pdo->prepare('INSERT INTO devoirs_resultats (devoir_id, joueur_id, nom_eleve, score, total, note_sur_20, temps_sec, certificat)
                              VALUES (:did, :jid, :nom, :sc, :tot, :n20, :tsec, :cert)');
        $ins->execute([
            ':did'  => (int)$devoirId,
            ':jid'  => $user ? (int)$user['id'] : null,
            ':nom'  => $nomEleve,
            ':sc'   => $score,
            ':tot'  => $total,
            ':n20'  => $note20,
            ':tsec' => $tempsSec,
            ':cert' => $certificat,
        ]);

        ApiResponse::json([
            'ok'          => true,
            'note_sur_20' => $note20,
            'certificat'  => $certificat,
        ]);
    }
}

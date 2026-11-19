<?php

declare(strict_types=1);

/**
 * =============================================================================
 * API/CONTROLLERS/ADMINCONTROLLER.PHP — EDUQUEST v1.26.0
 * Back-Office CMS SQL : Configuration, Matières, Leçons, Membres, Devoirs & Stats
 * =============================================================================
 */

class AdminController
{
    private static function upsertKeyVal(PDO $pdo, string $table, string $cle, string $valeur): void
    {
        $driver = Database::getDriver();
        if ($driver === 'mysql') {
            $sql = "INSERT INTO {$table} (cle, valeur) VALUES (:cle, :val)
                    ON DUPLICATE KEY UPDATE valeur = VALUES(valeur), modifie_le = CURRENT_TIMESTAMP";
        } else {
            $sql = "INSERT INTO {$table} (cle, valeur) VALUES (:cle, :val)
                    ON CONFLICT(cle) DO UPDATE SET valeur = excluded.valeur, modifie_le = CURRENT_TIMESTAMP";
        }
        $stmt = $pdo->prepare($sql);
        $stmt->execute([':cle' => $cle, ':val' => $valeur]);
    }

    /**
     * Endpoint public : renvoie la configuration générale, les matières et les leçons manuelles.
     */
    public static function getPublicConfig(PDO $pdo): never
    {
        $siteRows = $pdo->query('SELECT cle, valeur FROM configuration_site')->fetchAll();
        $siteConfig = [];
        foreach ($siteRows as $r) {
            $val = $r['valeur'];
            if ($val === 'true') {
                $val = true;
            } elseif ($val === 'false') {
                $val = false;
            } elseif (is_numeric($val)) {
                $val = str_contains((string)$val, '.') ? (float)$val : (int)$val;
            }
            $siteConfig[$r['cle']] = $val;
        }

        $subRows = $pdo->query('SELECT * FROM matieres_config ORDER BY est_custom ASC, id ASC')->fetchAll();
        $subjects = [];
        foreach ($subRows as $s) {
            $id = Database::normalizeSubjectId((string)$s['id']);
            $subjects[] = [
                'id'             => $id,
                'name'           => (string)$s['nom'],
                'icon'           => (string)$s['icone'],
                'band'           => (string)$s['bande'],
                'allowedNiveaux' => json_decode((string)$s['classes_json'], true) ?: [],
                'active'         => (bool)$s['active'],
                'isCustom'       => (bool)$s['est_custom'],
                'description'    => (string)($s['description'] ?? ''),
            ];
        }

        $lesRows = $pdo->query('SELECT matiere_id, contenu_json FROM lecons_manuelles ORDER BY matiere_id ASC, ordre ASC')->fetchAll();
        $lessonsBySubject = [];
        foreach ($lesRows as $l) {
            $mid = Database::normalizeSubjectId((string)$l['matiere_id']);
            $decoded = json_decode((string)$l['contenu_json'], true);
            if (is_array($decoded)) {
                $lessonsBySubject[$mid][] = $decoded;
            }
        }

        ApiResponse::json([
            'ok'         => true,
            'driver'     => Database::getDriver(),
            'siteConfig' => $siteConfig,
            'subjects'   => $subjects,
            'lessons'    => $lessonsBySubject,
        ]);
    }

    public static function getSiteConfig(PDO $pdo): never
    {
        JwtAuth::requireUser($pdo, true);
        $rows = $pdo->query('SELECT cle, valeur FROM configuration_site')->fetchAll();
        $cfg = [];
        foreach ($rows as $r) {
            $cfg[$r['cle']] = $r['valeur'];
        }
        ApiResponse::json(['ok' => true, 'siteConfig' => $cfg]);
    }

    public static function saveSiteConfig(PDO $pdo, array $body): never
    {
        JwtAuth::requireUser($pdo, true);
        $cfg = $body['siteConfig'] ?? $body;
        if (!is_array($cfg)) {
            ApiResponse::error('Format siteConfig invalide.', 400);
        }
        foreach ($cfg as $k => $v) {
            if (!is_string($k) || $k === 'ok') {
                continue;
            }
            $strVal = is_bool($v) ? ($v ? 'true' : 'false') : (is_scalar($v) ? (string)$v : (string)json_encode($v));
            self::upsertKeyVal($pdo, 'configuration_site', $k, $strVal);
        }
        ApiResponse::json(['ok' => true]);
    }

    public static function getAiConfig(PDO $pdo): never
    {
        JwtAuth::requireUser($pdo, true);
        $rows = $pdo->query('SELECT cle, valeur FROM configuration_ia')->fetchAll();
        $cfg = [];
        foreach ($rows as $r) {
            if ($r['cle'] === 'apiKey') {
                $cfg['hasApiKey'] = trim((string)$r['valeur']) !== '';
                $cfg['apiKey'] = ''; // Ne jamais exposer la clé brute en GET
            } else {
                $cfg[$r['cle']] = $r['valeur'];
            }
        }
        ApiResponse::json(['ok' => true, 'aiConfig' => $cfg]);
    }

    public static function saveAiConfig(PDO $pdo, array $body): never
    {
        JwtAuth::requireUser($pdo, true);
        $cfg = $body['aiConfig'] ?? $body;
        if (!is_array($cfg)) {
            ApiResponse::error('Format aiConfig invalide.', 400);
        }
        foreach ($cfg as $k => $v) {
            if (!is_string($k) || $k === 'ok') {
                continue;
            }
            // Si apiKey est envoyé vide, ne pas écraser une clé existante sauf si clearApiKey est true
            if ($k === 'apiKey' && trim((string)$v) === '' && empty($cfg['clearApiKey'])) {
                continue;
            }
            $strVal = is_bool($v) ? ($v ? 'true' : 'false') : (is_scalar($v) ? (string)$v : (string)json_encode($v));
            self::upsertKeyVal($pdo, 'configuration_ia', $k, $strVal);
        }
        ApiResponse::json(['ok' => true]);
    }

    public static function saveSubjects(PDO $pdo, array $body): never
    {
        JwtAuth::requireUser($pdo, true);
        $id = Database::normalizeSubjectId((string)($body['id'] ?? ''));
        $nom = trim((string)($body['name'] ?? $body['nom'] ?? ''));
        $icone = trim((string)($body['icon'] ?? $body['icone'] ?? '📚'));
        $bande = trim((string)($body['band'] ?? $body['bande'] ?? 'tous'));
        $classes = $body['allowedNiveaux'] ?? $body['classes'] ?? ['6eme', '5eme', '4eme', '3eme', '2nde', '1ere', 'terminale'];
        $active = isset($body['active']) ? (!empty($body['active']) ? 1 : 0) : 1;
        $isCustom = !empty($body['isCustom']) || !empty($body['est_custom']) ? 1 : 0;
        $desc = (string)($body['description'] ?? '');

        if ($id === '' || $nom === '') {
            ApiResponse::error('Identifiant et nom de matière requis.', 400);
        }

        $classesJson = (string)json_encode(array_values((array)$classes), JSON_UNESCAPED_UNICODE);
        $driver = Database::getDriver();
        if ($driver === 'mysql') {
            $sql = 'INSERT INTO matieres_config (id, nom, icone, bande, classes_json, active, est_custom, description)
                    VALUES (:id, :nom, :ico, :bnd, :cls, :act, :cst, :dsc)
                    ON DUPLICATE KEY UPDATE
                        nom = VALUES(nom), icone = VALUES(icone), bande = VALUES(bande),
                        classes_json = VALUES(classes_json), active = VALUES(active), description = VALUES(description)';
        } else {
            $sql = 'INSERT INTO matieres_config (id, nom, icone, bande, classes_json, active, est_custom, description)
                    VALUES (:id, :nom, :ico, :bnd, :cls, :act, :cst, :dsc)
                    ON CONFLICT(id) DO UPDATE SET
                        nom = excluded.nom, icone = excluded.icone, bande = excluded.bande,
                        classes_json = excluded.classes_json, active = excluded.active, description = excluded.description';
        }
        $stmt = $pdo->prepare($sql);
        $stmt->execute([
            ':id'  => $id,
            ':nom' => $nom,
            ':ico' => $icone,
            ':bnd' => $bande,
            ':cls' => $classesJson,
            ':act' => $active,
            ':cst' => $isCustom,
            ':dsc' => $desc,
        ]);

        ApiResponse::json(['ok' => true, 'id' => $id]);
    }

    public static function saveLessons(PDO $pdo, string $matiere, array $body): never
    {
        JwtAuth::requireUser($pdo, true);
        $mid = Database::normalizeSubjectId($matiere);
        $lessons = $body['lessons'] ?? $body;
        if (!is_array($lessons)) {
            ApiResponse::error('Liste de leçons invalide.', 400);
        }

        // Vérifie que la matière existe dans matieres_config
        $chk = $pdo->prepare('SELECT id FROM matieres_config WHERE id = :id LIMIT 1');
        $chk->execute([':id' => $mid]);
        if (!$chk->fetch()) {
            $pdo->prepare("INSERT INTO matieres_config (id, nom, icone, bande, classes_json, active, est_custom)
                           VALUES (:id, :nom, '📚', 'tous', '[\"6eme\",\"5eme\",\"4eme\",\"3eme\",\"2nde\",\"1ere\",\"terminale\"]', 1, 1)")
                ->execute([':id' => $mid, ':nom' => ucfirst($mid)]);
        }

        $pdo->beginTransaction();
        try {
            $pdo->prepare('DELETE FROM lecons_manuelles WHERE matiere_id = :mid')->execute([':mid' => $mid]);
            $ins = $pdo->prepare('INSERT INTO lecons_manuelles (matiere_id, niveau_scolaire, ordre, type, titre, contenu_json)
                                  VALUES (:mid, :niv, :ord, :typ, :tit, :cjson)');
            $ordre = 1;
            foreach ($lessons as $l) {
                if (!is_array($l)) {
                    continue;
                }
                $ins->execute([
                    ':mid'   => $mid,
                    ':niv'   => (string)($l['grade'] ?? 'tous'),
                    ':ord'   => $ordre++,
                    ':typ'   => (string)($l['type'] ?? 'qcm'),
                    ':tit'   => mb_substr((string)($l['title'] ?? $l['q'] ?? ('Leçon ' . $ordre)), 0, 250),
                    ':cjson' => (string)json_encode($l, JSON_UNESCAPED_UNICODE),
                ]);
            }
            $pdo->commit();
        } catch (Throwable $e) {
            if ($pdo->inTransaction()) {
                $pdo->rollBack();
            }
            ApiResponse::error('Erreur sauvegarde leçons : ' . $e->getMessage(), 500);
        }

        ApiResponse::json(['ok' => true, 'count' => count($lessons)]);
    }

    /**
     * Gestion des membres en SQL (utilisée par js/db.js et admin.html)
     */
    public static function listMembers(PDO $pdo): never
    {
        JwtAuth::requireUser($pdo, true);
        $sql = 'SELECT j.id, j.email, j.username, j.role, j.xp, j.coins, j.streak, j.max_streak, j.cree_le AS created, j.derniere_cnx,
                       COALESCE((SELECT SUM(p.etoiles) FROM progression p WHERE p.joueur_id = j.id), 0) AS stars
                FROM joueurs j
                ORDER BY j.role ASC, j.xp DESC, j.id ASC';
        $rows = $pdo->query($sql)->fetchAll();
        ApiResponse::json(['ok' => true, 'data' => $rows]);
    }

    public static function createMember(PDO $pdo, array $body): never
    {
        JwtAuth::requireUser($pdo, true);
        $email = strtolower(trim((string)($body['email'] ?? '')));
        $username = trim((string)($body['username'] ?? ''));
        $password = (string)($body['password'] ?? '');
        $role = ($body['role'] ?? 'eleve') === 'admin' ? 'admin' : 'eleve';

        if (!filter_var($email, FILTER_VALIDATE_EMAIL)) {
            ApiResponse::error('Adresse e-mail invalide.', 400);
        }
        if ($username === '') {
            ApiResponse::error('Le pseudo ne peut pas être vide.', 400);
        }
        if (strlen($password) < 6) {
            ApiResponse::error('Mot de passe trop court (6 caractères minimum).', 400);
        }

        $chk = $pdo->prepare('SELECT id FROM joueurs WHERE LOWER(email) = :email LIMIT 1');
        $chk->execute([':email' => $email]);
        if ($chk->fetch()) {
            ApiResponse::error('Cet e-mail est déjà utilisé.', 409);
        }

        $hash = password_hash($password, PASSWORD_BCRYPT);
        $stmt = $pdo->prepare('INSERT INTO joueurs (email, username, password_hash, role, xp, coins) VALUES (:e, :u, :h, :r, 0, 30)');
        $stmt->execute([':e' => $email, ':u' => $username, ':h' => $hash, ':r' => $role]);

        ApiResponse::json([
            'ok'   => true,
            'data' => [
                'id'       => (int)$pdo->lastInsertId(),
                'email'    => $email,
                'username' => $username,
                'role'     => $role,
            ],
        ], 201);
    }

    public static function updateMember(PDO $pdo, array $body): never
    {
        JwtAuth::requireUser($pdo, true);
        $email = strtolower(trim((string)($body['email'] ?? '')));
        $patch = $body['patch'] ?? $body;

        $stmt = $pdo->prepare('SELECT * FROM joueurs WHERE LOWER(email) = :email LIMIT 1');
        $stmt->execute([':email' => $email]);
        $target = $stmt->fetch();
        if (!$target) {
            ApiResponse::error('Compte introuvable.', 404);
        }

        $newUsername = isset($patch['username']) ? trim((string)$patch['username']) : (string)$target['username'];
        if ($newUsername === '') {
            ApiResponse::error('Le pseudo ne peut pas être vide.', 400);
        }

        $newRole = isset($patch['role']) ? ($patch['role'] === 'admin' ? 'admin' : 'eleve') : (string)$target['role'];
        if ($target['role'] === 'admin' && $newRole !== 'admin') {
            $adminCount = (int)$pdo->query("SELECT COUNT(*) FROM joueurs WHERE role = 'admin'")->fetchColumn();
            if ($adminCount <= 1) {
                ApiResponse::error('Impossible de rétrograder le dernier administrateur.', 400);
            }
        }

        $newPw = isset($patch['password']) ? (string)$patch['password'] : '';
        if ($newPw !== '') {
            if (strlen($newPw) < 6) {
                ApiResponse::error('Mot de passe trop court (6 caractères minimum).', 400);
            }
            $hash = password_hash($newPw, PASSWORD_BCRYPT);
            $up = $pdo->prepare('UPDATE joueurs SET username = :u, role = :r, password_hash = :h WHERE id = :id');
            $up->execute([':u' => $newUsername, ':r' => $newRole, ':h' => $hash, ':id' => (int)$target['id']]);
        } else {
            $up = $pdo->prepare('UPDATE joueurs SET username = :u, role = :r WHERE id = :id');
            $up->execute([':u' => $newUsername, ':r' => $newRole, ':id' => (int)$target['id']]);
        }

        ApiResponse::json([
            'ok'   => true,
            'data' => [
                'email'    => (string)$target['email'],
                'username' => $newUsername,
                'role'     => $newRole,
            ],
        ]);
    }

    public static function deleteMember(PDO $pdo, array $body): never
    {
        JwtAuth::requireUser($pdo, true);
        $email = strtolower(trim((string)($body['email'] ?? ($_GET['email'] ?? ''))));
        $stmt = $pdo->prepare('SELECT * FROM joueurs WHERE LOWER(email) = :email LIMIT 1');
        $stmt->execute([':email' => $email]);
        $target = $stmt->fetch();
        if (!$target) {
            ApiResponse::error('Compte introuvable.', 404);
        }

        if ($target['role'] === 'admin') {
            $adminCount = (int)$pdo->query("SELECT COUNT(*) FROM joueurs WHERE role = 'admin'")->fetchColumn();
            if ($adminCount <= 1) {
                ApiResponse::error('Impossible de supprimer le dernier administrateur.', 400);
            }
        }

        $pdo->prepare('DELETE FROM joueurs WHERE id = :id')->execute([':id' => (int)$target['id']]);
        ApiResponse::json(['ok' => true]);
    }

    /**
     * Gestion des Devoirs enseignants en SQL
     */
    public static function listDevoirs(PDO $pdo): never
    {
        JwtAuth::requireUser($pdo, true);
        $rows = $pdo->query('SELECT d.*,
                                    (SELECT COUNT(*) FROM devoirs_resultats r WHERE r.devoir_id = d.id) AS nb_copies,
                                    (SELECT ROUND(AVG(r.note_sur_20), 2) FROM devoirs_resultats r WHERE r.devoir_id = d.id) AS moyenne_20
                             FROM devoirs d ORDER BY d.cree_le DESC')->fetchAll();
        ApiResponse::json(['ok' => true, 'devoirs' => $rows]);
    }

    public static function createDevoir(PDO $pdo, array $body): never
    {
        $admin = JwtAuth::requireUser($pdo, true);
        $titre = trim((string)($body['titre'] ?? 'Devoir EDUQUEST'));
        $matiere = Database::normalizeSubjectId((string)($body['matiere'] ?? 'maths'));
        $niveau = strtolower(trim((string)($body['niveau'] ?? '6eme')));
        $questions = $body['questions'] ?? [];
        $code = strtoupper(trim((string)($body['code'] ?? '')));
        if ($code === '') {
            $code = strtoupper(substr($matiere, 0, 4)) . '-' . strtoupper(substr($niveau, 0, 2)) . '-' . strtoupper(substr(bin2hex(random_bytes(2)), 0, 4));
        }

        $stmt = $pdo->prepare('INSERT INTO devoirs (code_devoir, titre, matiere, niveau_scolaire, questions_json, createur_id, date_limite, actif)
                               VALUES (:code, :tit, :mat, :niv, :qjson, :cid, :dl, 1)');
        $stmt->execute([
            ':code'  => $code,
            ':tit'   => $titre,
            ':mat'   => $matiere,
            ':niv'   => $niveau,
            ':qjson' => (string)json_encode($questions, JSON_UNESCAPED_UNICODE),
            ':cid'   => (int)$admin['id'],
            ':dl'    => $body['date_limite'] ?? null,
        ]);

        ApiResponse::json(['ok' => true, 'code' => $code, 'id' => (int)$pdo->lastInsertId()], 201);
    }

    /**
     * Statistiques analytiques SQL pour le tableau de bord Enseignant (Idée 6)
     */
    public static function getStats(PDO $pdo): never
    {
        JwtAuth::requireUser($pdo, true);
        $totalStudents = (int)$pdo->query("SELECT COUNT(*) FROM joueurs WHERE role = 'eleve'")->fetchColumn();
        $totalAdmins = (int)$pdo->query("SELECT COUNT(*) FROM joueurs WHERE role = 'admin'")->fetchColumn();
        $totalStars = (int)$pdo->query('SELECT COALESCE(SUM(etoiles), 0) FROM progression')->fetchColumn();
        $totalCompleted = (int)$pdo->query('SELECT COUNT(*) FROM progression WHERE etoiles > 0')->fetchColumn();
        $bySubject = $pdo->query('SELECT * FROM v_statistiques_matieres ORDER BY somme_etoiles DESC')->fetchAll();

        ApiResponse::json([
            'ok'             => true,
            'driver'         => Database::getDriver(),
            'totalStudents'  => $totalStudents,
            'totalAdmins'    => $totalAdmins,
            'totalStars'     => $totalStars,
            'totalCompleted' => $totalCompleted,
            'bySubject'      => $bySubject,
        ]);
    }
}

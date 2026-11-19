<?php

declare(strict_types=1);

/**
 * =============================================================================
 * API/CONTROLLERS/AUTHCONTROLLER.PHP — EDUQUEST v1.26.0
 * Authentification, Inscription, Déconnexion, Profil et OAuth Google
 * =============================================================================
 */

class AuthController
{
    public static function login(PDO $pdo, array $body): never
    {
        $email = strtolower(trim((string)($body['email'] ?? '')));
        $password = (string)($body['password'] ?? '');

        if ($email === '' || $password === '') {
            ApiResponse::error('Email et mot de passe requis.', 400);
        }

        $stmt = $pdo->prepare('SELECT * FROM joueurs WHERE LOWER(email) = :email LIMIT 1');
        $stmt->execute([':email' => $email]);
        $user = $stmt->fetch();

        if (!$user) {
            ApiResponse::error('Email ou mot de passe incorrect.', 401);
        }

        $hash = (string)$user['password_hash'];
        $valid = false;

        // 1. Vérification standard bcrypt / Argon2
        if (str_starts_with($hash, '$2y$') || str_starts_with($hash, '$2a$') || str_starts_with($hash, '$argon2')) {
            if ($hash === '$2y$10$examplehashplaceholder1234567890') {
                // Migration transparente si l'ancien schema.sql de démo a été importé
                $valid = ($password === 'eleve123' || $password === 'admin123' || $password === 'password');
            } else {
                $valid = password_verify($password, $hash);
            }
        } elseif (str_starts_with($hash, 'sh_')) {
            // 2. Migration transparente d'un hash SHA-256 issu de localStorage
            $sha = 'sh_' . hash('sha256', $password);
            $salted = 'sh_' . hash('sha256', $email . ':' . $password);
            $valid = hash_equals($hash, $sha) || hash_equals($hash, $salted);
        }

        if (!$valid) {
            ApiResponse::error('Email ou mot de passe incorrect.', 401);
        }

        // Re-hash en bcrypt si c'était un ancien hash
        if ($hash === '$2y$10$examplehashplaceholder1234567890' || str_starts_with($hash, 'sh_') || password_needs_rehash($hash, PASSWORD_BCRYPT)) {
            $newHash = password_hash($password, PASSWORD_BCRYPT);
            $upHash = $pdo->prepare('UPDATE joueurs SET password_hash = :h WHERE id = :id');
            $upHash->execute([':h' => $newHash, ':id' => $user['id']]);
        }

        $token = JwtAuth::createToken($user);
        $expires = date('Y-m-d H:i:s', time() + 604800);

        $upd = $pdo->prepare('UPDATE joueurs SET token = :token, token_expire_le = :exp, derniere_cnx = CURRENT_TIMESTAMP WHERE id = :id');
        $upd->execute([
            ':token' => $token,
            ':exp'   => $expires,
            ':id'    => (int)$user['id'],
        ]);

        ApiResponse::json([
            'ok'         => true,
            'token'      => $token,
            'id'         => (int)$user['id'],
            'username'   => (string)$user['username'],
            'email'      => (string)$user['email'],
            'role'       => (string)($user['role'] ?? 'eleve'),
            'xp'         => (int)($user['xp'] ?? 0),
            'coins'      => (int)($user['coins'] ?? 30),
            'streak'     => (int)($user['streak'] ?? 0),
            'max_streak' => (int)($user['max_streak'] ?? 0),
        ]);
    }

    public static function register(PDO $pdo, array $body): never
    {
        // Vérifier si les inscriptions sont ouvertes dans configuration_site
        $cfgStmt = $pdo->prepare("SELECT valeur FROM configuration_site WHERE cle = 'allowRegistration' LIMIT 1");
        $cfgStmt->execute();
        $allowReg = $cfgStmt->fetchColumn();
        if ($allowReg !== false && strtolower((string)$allowReg) === 'false') {
            ApiResponse::error("Les inscriptions sont actuellement fermées par l'administrateur.", 403);
        }

        $email = strtolower(trim((string)($body['email'] ?? '')));
        $username = trim((string)($body['username'] ?? ''));
        $password = (string)($body['password'] ?? '');

        if (!filter_var($email, FILTER_VALIDATE_EMAIL)) {
            ApiResponse::error('Adresse e-mail invalide.', 400);
        }
        if ($username === '' || mb_strlen($username) > 60) {
            ApiResponse::error('Le pseudo doit contenir entre 1 et 60 caractères.', 400);
        }
        if (strlen($password) < 6) {
            ApiResponse::error('Le mot de passe doit contenir au moins 6 caractères.', 400);
        }

        $chk = $pdo->prepare('SELECT id FROM joueurs WHERE LOWER(email) = :email LIMIT 1');
        $chk->execute([':email' => $email]);
        if ($chk->fetch()) {
            ApiResponse::error('Cet email est déjà utilisé.', 409);
        }

        $hash = password_hash($password, PASSWORD_BCRYPT);
        $ins = $pdo->prepare("INSERT INTO joueurs (email, username, password_hash, role, xp, coins, streak, max_streak)
                              VALUES (:email, :username, :hash, 'eleve', 0, 30, 0, 0)");
        $ins->execute([
            ':email'    => $email,
            ':username' => $username,
            ':hash'     => $hash,
        ]);

        $userId = (int)$pdo->lastInsertId();
        $user = [
            'id'       => $userId,
            'email'    => $email,
            'username' => $username,
            'role'     => 'eleve',
        ];
        $token = JwtAuth::createToken($user);
        $expires = date('Y-m-d H:i:s', time() + 604800);

        $pdo->prepare('UPDATE joueurs SET token = :token, token_expire_le = :exp WHERE id = :id')
            ->execute([':token' => $token, ':exp' => $expires, ':id' => $userId]);

        // Options et inventaire par défaut
        $defaultOpts = [
            ['niveau_actuel', '6eme'],
            ['dash_xp', '0'],
            ['dash_coins', '30'],
            ['sonsActifs', 'true'],
            ['musiqueActive', 'true'],
            ['effetsActifs', 'true'],
        ];
        $optStmt = $pdo->prepare('INSERT INTO parametres (joueur_id, cle, valeur) VALUES (:jid, :cle, :val)');
        foreach ($defaultOpts as [$k, $v]) {
            try {
                $optStmt->execute([':jid' => $userId, ':cle' => $k, ':val' => $v]);
            } catch (Throwable) {
            }
        }

        try {
            $invStmt = $pdo->prepare("INSERT INTO inventaire (joueur_id, item_id, categorie, quantite, equipe) VALUES (:jid, 'robot', 'avatar', 1, 1)");
            $invStmt->execute([':jid' => $userId]);
        } catch (Throwable) {
        }

        ApiResponse::json([
            'ok'       => true,
            'token'    => $token,
            'id'       => $userId,
            'username' => $username,
            'email'    => $email,
            'role'     => 'eleve',
            'xp'       => 0,
            'coins'    => 30,
        ], 201);
    }

    public static function logout(PDO $pdo): never
    {
        $user = JwtAuth::optionalUser($pdo);
        if ($user) {
            $stmt = $pdo->prepare('UPDATE joueurs SET token = NULL, token_expire_le = NULL WHERE id = :id');
            $stmt->execute([':id' => (int)$user['id']]);
        }
        ApiResponse::json(['ok' => true]);
    }

    public static function me(PDO $pdo): never
    {
        $user = JwtAuth::requireUser($pdo, false);
        ApiResponse::json([
            'ok'         => true,
            'id'         => (int)$user['id'],
            'username'   => (string)$user['username'],
            'email'      => (string)$user['email'],
            'role'       => (string)($user['role'] ?? 'eleve'),
            'xp'         => (int)($user['xp'] ?? 0),
            'coins'      => (int)($user['coins'] ?? 30),
            'streak'     => (int)($user['streak'] ?? 0),
            'max_streak' => (int)($user['max_streak'] ?? 0),
            'combo'      => (int)($user['combo'] ?? 0),
            'max_combo'  => (int)($user['max_combo'] ?? 0),
        ]);
    }

    public static function updateProfile(PDO $pdo, array $body): never
    {
        $user = JwtAuth::requireUser($pdo, false);
        $newUsername = isset($body['username']) ? trim((string)$body['username']) : (string)$user['username'];
        $newPassword = isset($body['password']) ? (string)$body['password'] : '';

        if ($newUsername === '') {
            ApiResponse::error('Le pseudo ne peut pas être vide.', 400);
        }
        if ($newPassword !== '' && strlen($newPassword) < 6) {
            ApiResponse::error('Mot de passe trop court (6 caractères minimum).', 400);
        }

        if ($newPassword !== '') {
            $hash = password_hash($newPassword, PASSWORD_BCRYPT);
            $stmt = $pdo->prepare('UPDATE joueurs SET username = :u, password_hash = :h WHERE id = :id');
            $stmt->execute([':u' => $newUsername, ':h' => $hash, ':id' => (int)$user['id']]);
        } else {
            $stmt = $pdo->prepare('UPDATE joueurs SET username = :u WHERE id = :id');
            $stmt->execute([':u' => $newUsername, ':id' => (int)$user['id']]);
        }

        ApiResponse::json([
            'ok'       => true,
            'username' => $newUsername,
            'email'    => (string)$user['email'],
            'role'     => (string)($user['role'] ?? 'eleve'),
        ]);
    }
}

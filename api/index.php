<?php

declare(strict_types=1);

/**
 * =============================================================================
 * API/INDEX.PHP — EDUQUEST v1.26.0
 * Point d'entrée principal et Routeur REST (MySQL / MariaDB / SQLite via PDO)
 * =============================================================================
 */

require_once __DIR__ . '/helpers/response.php';
require_once __DIR__ . '/config/database.php';
require_once __DIR__ . '/helpers/jwt.php';
require_once __DIR__ . '/controllers/AuthController.php';
require_once __DIR__ . '/controllers/GameController.php';
require_once __DIR__ . '/controllers/LeaderboardController.php';
require_once __DIR__ . '/controllers/AdminController.php';
require_once __DIR__ . '/controllers/AiController.php';

ApiResponse::sendCorsHeaders();

try {
    $pdo = Database::getConnection();
} catch (Throwable $e) {
    ApiResponse::error('Erreur de connexion à la base de données SQL : ' . $e->getMessage(), 500);
}

$method = strtoupper($_SERVER['REQUEST_METHOD'] ?? 'GET');

// Résolution de la route : supporte ?route=/xxx ET la réécriture d'URL /api/xxx
$route = (string)($_GET['route'] ?? '');
if ($route === '') {
    $uriPath = (string)parse_url($_SERVER['REQUEST_URI'] ?? '/', PHP_URL_PATH);
    $scriptDir = rtrim(str_replace('\\', '/', dirname($_SERVER['SCRIPT_NAME'] ?? '/api/index.php')), '/');
    if ($scriptDir !== '' && str_starts_with($uriPath, $scriptDir)) {
        $route = substr($uriPath, strlen($scriptDir));
    } else {
        $pos = strpos($uriPath, '/api/');
        $route = $pos !== false ? substr($uriPath, $pos + 4) : $uriPath;
    }
}
$route = '/' . ltrim(preg_replace('#^/index\.php#', '', $route) ?? '', '/');
$route = rtrim($route, '/') ?: '/';

$body = in_array($method, ['POST', 'PUT', 'PATCH', 'DELETE'], true) ? ApiResponse::getBody() : [];

try {
    // 1. Santé du serveur SQL & Statut
    if ($route === '/' || $route === '/health' || $route === '/status') {
        $studentCount = (int)$pdo->query("SELECT COUNT(*) FROM joueurs WHERE role = 'eleve'")->fetchColumn();
        $subjectCount = (int)$pdo->query('SELECT COUNT(*) FROM matieres_config')->fetchColumn();
        ApiResponse::json([
            'ok'       => true,
            'service'  => 'EDUQUEST PHP/SQL REST API',
            'version'  => '1.26.0',
            'driver'   => Database::getDriver(),
            'students' => $studentCount,
            'subjects' => $subjectCount,
            'tables'   => 15,
        ]);
    }

    // 2. Authentification & Profil
    if ($route === '/auth/login' && $method === 'POST') {
        AuthController::login($pdo, $body);
    }
    if ($route === '/auth/register' && $method === 'POST') {
        AuthController::register($pdo, $body);
    }
    if ($route === '/auth/logout' && $method === 'POST') {
        AuthController::logout($pdo);
    }
    if ($route === '/auth/me' && $method === 'GET') {
        AuthController::me($pdo);
    }
    if ($route === '/auth/profile' && ($method === 'PUT' || $method === 'POST')) {
        AuthController::updateProfile($pdo, $body);
    }

    // 3. Options du joueur
    if ($route === '/options' && $method === 'GET') {
        GameController::getOptions($pdo);
    }
    if ($route === '/options' && $method === 'POST') {
        GameController::saveOption($pdo, $body);
    }
    if (preg_match('#^/options/([^/]+)$#', $route, $m) && $method === 'GET') {
        GameController::getOptionByKey($pdo, urldecode($m[1]));
    }

    // 4. Progression par matière et niveau
    if (preg_match('#^/progression/([^/]+)/([^/]+)$#', $route, $m) && $method === 'GET') {
        GameController::getProgression($pdo, urldecode($m[1]), urldecode($m[2]));
    }
    if ($route === '/progression' && $method === 'POST') {
        GameController::saveProgression($pdo, $body);
    }

    // 5. Quêtes journalières, Inventaire, Badges, Streak & Sync
    if ($route === '/quests/daily' && $method === 'GET') {
        GameController::getDailyQuests($pdo);
    }
    if ($route === '/quests/daily' && $method === 'POST') {
        GameController::saveDailyQuests($pdo, $body);
    }
    if ($route === '/inventory' && $method === 'GET') {
        GameController::getInventory($pdo);
    }
    if ($route === '/inventory/booster' && $method === 'POST') {
        GameController::updateBooster($pdo, $body);
    }
    if ($route === '/badges' && $method === 'GET') {
        GameController::getBadges($pdo);
    }
    if ($route === '/badges' && $method === 'POST') {
        GameController::saveBadges($pdo, $body);
    }
    if ($route === '/player/streak' && $method === 'POST') {
        GameController::saveStreak($pdo, $body);
    }
    if ($route === '/player/sync' && $method === 'POST') {
        GameController::syncPlayer($pdo, $body);
    }

    // 6. Grimoire des Erreurs (SRS Leitner) & Devoirs
    if ($route === '/grimoire' && $method === 'GET') {
        GameController::getGrimoire($pdo);
    }
    if ($route === '/grimoire' && $method === 'POST') {
        GameController::addGrimoireError($pdo, $body);
    }
    if ($route === '/grimoire/review' && $method === 'POST') {
        GameController::reviewGrimoire($pdo, $body);
    }
    if (preg_match('#^/devoirs/([^/]+)$#', $route, $m) && $method === 'GET') {
        GameController::getDevoirByCode($pdo, urldecode($m[1]));
    }
    if ($route === '/devoirs/submit' && $method === 'POST') {
        GameController::submitDevoirResult($pdo, $body);
    }

    // 7. Classement Général SQL
    if ($route === '/leaderboard' && $method === 'GET') {
        LeaderboardController::getLeaderboard($pdo, $_GET);
    }

    // 8. Configuration Publique & Administration CMS SQL
    if ($route === '/config/public' && $method === 'GET') {
        AdminController::getPublicConfig($pdo);
    }
    if ($route === '/admin/config/site' && $method === 'GET') {
        AdminController::getSiteConfig($pdo);
    }
    if ($route === '/admin/config/site' && $method === 'POST') {
        AdminController::saveSiteConfig($pdo, $body);
    }
    if ($route === '/admin/config/ai' && $method === 'GET') {
        AdminController::getAiConfig($pdo);
    }
    if ($route === '/admin/config/ai' && $method === 'POST') {
        AdminController::saveAiConfig($pdo, $body);
    }
    if ($route === '/admin/subjects' && $method === 'POST') {
        AdminController::saveSubjects($pdo, $body);
    }
    if (preg_match('#^/admin/lessons/([^/]+)$#', $route, $m) && $method === 'POST') {
        AdminController::saveLessons($pdo, urldecode($m[1]), $body);
    }
    if ($route === '/admin/members' && $method === 'GET') {
        AdminController::listMembers($pdo);
    }
    if ($route === '/admin/members' && $method === 'POST') {
        AdminController::createMember($pdo, $body);
    }
    if ($route === '/admin/members' && ($method === 'PUT' || $method === 'PATCH')) {
        AdminController::updateMember($pdo, $body);
    }
    if ($route === '/admin/members' && $method === 'DELETE') {
        AdminController::deleteMember($pdo, $body);
    }
    if ($route === '/admin/devoirs' && $method === 'GET') {
        AdminController::listDevoirs($pdo);
    }
    if ($route === '/admin/devoirs' && $method === 'POST') {
        AdminController::createDevoir($pdo, $body);
    }
    if ($route === '/admin/stats' && $method === 'GET') {
        AdminController::getStats($pdo);
    }

    // 9. Proxy IA Sécurisé
    if ($route === '/ai/generate' && $method === 'POST') {
        AiController::generate($pdo, $body);
    }

    ApiResponse::error('Route API introuvable : ' . $method . ' ' . $route, 404);
} catch (Throwable $e) {
    ApiResponse::error('Erreur interne du serveur PHP : ' . $e->getMessage(), 500);
}

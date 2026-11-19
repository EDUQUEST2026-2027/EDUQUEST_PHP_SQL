<?php

declare(strict_types=1);

/**
 * =============================================================================
 * API/CONTROLLERS/LEADERBOARDCONTROLLER.PHP — EDUQUEST v1.26.0
 * Classement général en temps réel depuis la vue SQL v_classement_general
 * =============================================================================
 */

class LeaderboardController
{
    public static function getLeaderboard(PDO $pdo, array $query): never
    {
        $limit = max(5, min(100, (int)($query['limit'] ?? 50)));
        $sortBy = strtolower(trim((string)($query['sort'] ?? 'xp')));

        $orderSql = match ($sortBy) {
            'stars', 'etoiles' => 'v.total_etoiles DESC, v.xp DESC',
            'streak', 'serie'  => 'v.max_streak DESC, v.streak DESC, v.xp DESC',
            default            => 'v.xp DESC, v.total_etoiles DESC',
        };

        $sql = "SELECT
                    v.joueur_id,
                    v.username,
                    v.xp,
                    v.coins,
                    v.streak,
                    v.max_streak,
                    v.total_etoiles,
                    v.total_parfaits,
                    v.niveaux_reussis,
                    (SELECT valeur FROM parametres p WHERE p.joueur_id = v.joueur_id AND p.cle = 'niveau_actuel' LIMIT 1) AS classe,
                    (SELECT valeur FROM parametres p WHERE p.joueur_id = v.joueur_id AND p.cle = 'dash_avatar' LIMIT 1) AS avatar_opt,
                    (SELECT valeur FROM parametres p WHERE p.joueur_id = v.joueur_id AND p.cle = 'dash_title' LIMIT 1) AS title_opt
                FROM v_classement_general v
                ORDER BY {$orderSql}
                LIMIT {$limit}";

        $stmt = $pdo->query($sql);
        $rows = $stmt ? $stmt->fetchAll() : [];

        $rank = 1;
        $players = [];
        foreach ($rows as $r) {
            $players[] = [
                'rank'          => $rank++,
                'id'            => (int)$r['joueur_id'],
                'name'          => (string)$r['username'],
                'username'      => (string)$r['username'],
                'xp'            => (int)$r['xp'],
                'coins'         => (int)$r['coins'],
                'streak'        => (int)$r['streak'],
                'maxStreak'     => (int)$r['max_streak'],
                'stars'         => (int)$r['total_etoiles'],
                'perfects'      => (int)$r['total_parfaits'],
                'completed'     => (int)$r['niveaux_reussis'],
                'grade'         => (string)($r['classe'] ?: '6eme'),
                'avatar'        => (string)($r['avatar_opt'] ?: 'robot'),
                'title'         => (string)($r['title_opt'] ?: ''),
            ];
        }

        ApiResponse::json([
            'ok'      => true,
            'driver'  => Database::getDriver(),
            'players' => $players,
        ]);
    }
}

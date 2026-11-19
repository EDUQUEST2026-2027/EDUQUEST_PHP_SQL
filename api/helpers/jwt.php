<?php

declare(strict_types=1);

/**
 * =============================================================================
 * API/HELPERS/JWT.PHP — EDUQUEST v1.26.0
 * Gestion des jetons JWT (HMAC-SHA256) et Middleware d'authentification SQL
 * =============================================================================
 */

class JwtAuth
{
    private static function getSecret(): string
    {
        $envSecret = getenv('EDUQUEST_JWT_SECRET');
        if (is_string($envSecret) && strlen($envSecret) >= 16) {
            return $envSecret;
        }
        return 'eduquest_jwt_secret_key_v1_26_0_stfelixlasalle_secure';
    }

    private static function base64UrlEncode(string $data): string
    {
        return rtrim(strtr(base64_encode($data), '+/', '-_'), '=');
    }

    private static function base64UrlDecode(string $data): string
    {
        $remainder = strlen($data) % 4;
        if ($remainder) {
            $data .= str_repeat('=', 4 - $remainder);
        }
        return (string)base64_decode(strtr($data, '-_', '+/'));
    }

    public static function createToken(array $user, int $ttlSeconds = 604800): string
    {
        $header = self::base64UrlEncode((string)json_encode(['alg' => 'HS256', 'typ' => 'JWT']));
        $now = time();
        $payload = self::base64UrlEncode((string)json_encode([
            'sub'      => (int)$user['id'],
            'email'    => (string)$user['email'],
            'username' => (string)$user['username'],
            'role'     => (string)($user['role'] ?? 'eleve'),
            'iat'      => $now,
            'exp'      => $now + $ttlSeconds,
        ]));
        $signature = self::base64UrlEncode(hash_hmac('sha256', $header . '.' . $payload, self::getSecret(), true));
        return $header . '.' . $payload . '.' . $signature;
    }

    public static function verifyToken(string $token): ?array
    {
        $parts = explode('.', $token);
        if (count($parts) !== 3) {
            return null;
        }
        [$header, $payload, $sig] = $parts;
        $expectedSig = self::base64UrlEncode(hash_hmac('sha256', $header . '.' . $payload, self::getSecret(), true));
        if (!hash_equals($expectedSig, $sig)) {
            return null;
        }
        $data = json_decode(self::base64UrlDecode($payload), true);
        if (!is_array($data)) {
            return null;
        }
        if (isset($data['exp']) && (int)$data['exp'] < time()) {
            return null;
        }
        return $data;
    }

    public static function getBearerToken(): ?string
    {
        $authHeader = $_SERVER['HTTP_AUTHORIZATION']
            ?? $_SERVER['REDIRECT_HTTP_AUTHORIZATION']
            ?? '';

        if ($authHeader === '' && function_exists('apache_request_headers')) {
            $headers = apache_request_headers();
            foreach ($headers as $k => $v) {
                if (strtolower((string)$k) === 'authorization') {
                    $authHeader = (string)$v;
                    break;
                }
            }
        }

        if (preg_match('/Bearer\s+(.+)$/i', trim($authHeader), $matches)) {
            return trim($matches[1]);
        }
        return null;
    }

    /**
     * Authentifie le joueur courant à partir du header Bearer et retourne sa ligne SQL complète.
     */
    public static function requireUser(PDO $pdo, bool $requireAdmin = false): array
    {
        $token = self::getBearerToken();
        if (!$token) {
            ApiResponse::error('Authentification requise (jeton manquant).', 401);
        }

        $claims = self::verifyToken($token);
        if ($claims && isset($claims['sub'])) {
            $stmt = $pdo->prepare('SELECT * FROM joueurs WHERE id = :id LIMIT 1');
            $stmt->execute([':id' => (int)$claims['sub']]);
            $user = $stmt->fetch();
        } else {
            // Repli par correspondance directe sur joueurs.token
            $stmt = $pdo->prepare('SELECT * FROM joueurs WHERE token = :token LIMIT 1');
            $stmt->execute([':token' => $token]);
            $user = $stmt->fetch();
        }

        if (!$user) {
            ApiResponse::error('Session expirée ou invalide. Veuillez vous reconnecter.', 401);
        }

        if ($requireAdmin && ($user['role'] ?? 'eleve') !== 'admin') {
            ApiResponse::error('Accès refusé : privilèges administrateur requis.', 403);
        }

        return $user;
    }

    /**
     * Retourne le joueur connecté ou null si la requête est anonyme.
     */
    public static function optionalUser(PDO $pdo): ?array
    {
        $token = self::getBearerToken();
        if (!$token) {
            return null;
        }
        $claims = self::verifyToken($token);
        if ($claims && isset($claims['sub'])) {
            $stmt = $pdo->prepare('SELECT * FROM joueurs WHERE id = :id LIMIT 1');
            $stmt->execute([':id' => (int)$claims['sub']]);
            $u = $stmt->fetch();
            return $u ?: null;
        }
        return null;
    }
}

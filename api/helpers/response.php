<?php

declare(strict_types=1);

/**
 * =============================================================================
 * API/HELPERS/RESPONSE.PHP — EDUQUEST v1.26.0
 * Utilitaires HTTP, CORS, lecture JSON et formatage de réponses REST
 * =============================================================================
 */

class ApiResponse
{
    public static function sendCorsHeaders(): void
    {
        header('Access-Control-Allow-Origin: *');
        header('Access-Control-Allow-Methods: GET, POST, PUT, DELETE, OPTIONS');
        header('Access-Control-Allow-Headers: Content-Type, Authorization, X-Requested-With');
        header('Content-Type: application/json; charset=utf-8');

        if (($_SERVER['REQUEST_METHOD'] ?? 'GET') === 'OPTIONS') {
            http_response_code(204);
            exit;
        }
    }

    public static function json(array $payload, int $statusCode = 200): never
    {
        http_response_code($statusCode);
        echo json_encode($payload, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
        exit;
    }

    public static function error(string $message, int $statusCode = 400, array $extra = []): never
    {
        self::json(array_merge([
            'ok'      => false,
            'message' => $message,
            'error'   => $message,
        ], $extra), $statusCode);
    }

    public static function getBody(): array
    {
        $raw = file_get_contents('php://input');
        if ($raw === false || trim($raw) === '') {
            return $_POST ?: [];
        }
        $decoded = json_decode($raw, true);
        return is_array($decoded) ? $decoded : [];
    }
}

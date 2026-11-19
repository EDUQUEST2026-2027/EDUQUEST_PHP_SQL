<?php

declare(strict_types=1);

/**
 * =============================================================================
 * API/CONTROLLERS/AICONTROLLER.PHP — EDUQUEST v1.26.0
 * Proxy serveur sécurisé pour les appels IA (OpenAI, Gemini, Claude, Mistral, Make)
 * La clé API reste stockée dans la table SQL configuration_ia et n'est jamais exposée.
 * =============================================================================
 */

class AiController
{
    private static function loadAiSettings(PDO $pdo): array
    {
        $rows = $pdo->query('SELECT cle, valeur FROM configuration_ia')->fetchAll();
        $cfg = [];
        foreach ($rows as $r) {
            $cfg[$r['cle']] = (string)$r['valeur'];
        }
        return $cfg;
    }

    public static function generate(PDO $pdo, array $body): never
    {
        JwtAuth::requireUser($pdo, true);
        $cfg = self::loadAiSettings($pdo);
        $webhookUrl = trim((string)($body['webhookUrl'] ?? $cfg['generateWebhookUrl'] ?? ''));
        $timeoutSec = max(3, min(30, (int)(($cfg['fetchTimeoutMs'] ?? 8000) / 1000)));

        if ($webhookUrl !== '' && filter_var($webhookUrl, FILTER_VALIDATE_URL)) {
            $ch = curl_init($webhookUrl);
            curl_setopt_array($ch, [
                CURLOPT_POST           => true,
                CURLOPT_RETURNTRANSFER => true,
                CURLOPT_HTTPHEADER     => ['Content-Type: application/json'],
                CURLOPT_POSTFIELDS     => json_encode($body),
                CURLOPT_TIMEOUT        => $timeoutSec,
            ]);
            $resp = curl_exec($ch);
            $code = (int)curl_getinfo($ch, CURLINFO_HTTP_CODE);
            curl_close($ch);

            if ($resp !== false && $code >= 200 && $code < 300) {
                $decoded = json_decode((string)$resp, true);
                if (is_array($decoded)) {
                    ApiResponse::json(['ok' => true, 'source' => 'webhook', 'data' => $decoded]);
                }
            }
        }

        ApiResponse::json([
            'ok'       => false,
            'fallback' => true,
            'message'  => 'Aucun webhook/fournisseur distant actif côté serveur ; utilisation du générateur local.',
        ]);
    }
}

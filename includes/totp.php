<?php
/**
 * INCLUDES/TOTP.PHP — EDUQUEST v3.3.0 — Double authentification des administrateurs (TOTP, RFC 6238)
 *
 * Option par administrateur, en plus du mot de passe et du PIN : code à 6 chiffres renouvelé
 * toutes les 30 s par une application d'authentification (Google Authenticator, Aegis, FreeOTP…).
 * Aucune dépendance : HMAC-SHA1 natif de PHP.
 *
 * Stockage : `configuration_globale.admin_totp` (JSON) = { "<id joueur>": { secret, enabledAt, lastCounter } }.
 * Cette clé n'est jamais envoyée au navigateur ni incluse dans les instantanés de configuration.
 * Un code déjà utilisé est refusé (anti-rejeu via `lastCounter`).
 *
 * Effet : un administrateur qui a activé la double authentification n'ouvre plus le panneau
 * par la connexion seule ni par le PIN seul ; il passe par `unlock_admin` avec mot de passe,
 * PIN éventuel et code TOTP.
 *
 * @package EduQuest\Includes
 */

declare(strict_types=1);

const EQ_TOTP_PERIOD = 30;
const EQ_TOTP_DIGITS = 6;
const EQ_TOTP_WINDOW = 1; // tolère ±30 s de décalage d'horloge

/** Encode en base32 (RFC 4648, sans remplissage), format attendu par les applications TOTP. */
function eq_base32_encode(string $bin): string
{
    $alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
    $bits = '';
    foreach (str_split($bin) as $c) {
        $bits .= str_pad(decbin(ord($c)), 8, '0', STR_PAD_LEFT);
    }
    $out = '';
    foreach (str_split($bits, 5) as $chunk) {
        $out .= $alphabet[bindec(str_pad($chunk, 5, '0'))];
    }
    return $out;
}

/** Décode du base32 (insensible à la casse, espaces ignorés) ; '' si invalide. */
function eq_base32_decode(string $b32): string
{
    $alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
    $b32 = strtoupper((string)preg_replace('/[\s=]+/', '', $b32));
    $bits = '';
    foreach (str_split($b32) as $c) {
        $pos = strpos($alphabet, $c);
        if ($pos === false) {
            return '';
        }
        $bits .= str_pad(decbin($pos), 5, '0', STR_PAD_LEFT);
    }
    $out = '';
    foreach (str_split($bits, 8) as $byte) {
        if (strlen($byte) === 8) {
            $out .= chr(bindec($byte));
        }
    }
    return $out;
}

/** Nouveau secret aléatoire (160 bits, base32). */
function eq_totp_new_secret(): string
{
    return eq_base32_encode(random_bytes(20));
}

/** Code TOTP pour un compteur de période donné. */
function eq_totp_code(string $secretB32, int $counter): string
{
    $key = eq_base32_decode($secretB32);
    $msg = pack('N*', 0) . pack('N*', $counter);
    $h = hash_hmac('sha1', $msg, $key, true);
    $o = ord($h[19]) & 0x0f;
    $num = ((ord($h[$o]) & 0x7f) << 24) | (ord($h[$o + 1]) << 16) | (ord($h[$o + 2]) << 8) | ord($h[$o + 3]);
    return str_pad((string)($num % (10 ** EQ_TOTP_DIGITS)), EQ_TOTP_DIGITS, '0', STR_PAD_LEFT);
}

/**
 * Vérifie un code et renvoie le compteur accepté (pour l'anti-rejeu), ou null.
 *
 * @param string   $secretB32   Secret base32
 * @param string   $code        Code saisi (espaces tolérés)
 * @param int|null $lastCounter Dernier compteur déjà utilisé (refusé s'il est rejoué)
 * @param int|null $now         Horodatage (tests)
 */
function eq_totp_verify(string $secretB32, string $code, ?int $lastCounter = null, ?int $now = null): ?int
{
    $code = (string)preg_replace('/\s+/', '', $code);
    if (!preg_match('/^\d{' . EQ_TOTP_DIGITS . '}$/', $code) || $secretB32 === '') {
        return null;
    }
    $t = intdiv($now ?? time(), EQ_TOTP_PERIOD);
    for ($d = -EQ_TOTP_WINDOW; $d <= EQ_TOTP_WINDOW; $d++) {
        $c = $t + $d;
        if ($lastCounter !== null && $c <= $lastCounter) {
            continue;
        }
        if (hash_equals(eq_totp_code($secretB32, $c), $code)) {
            return $c;
        }
    }
    return null;
}

/** Table JSON complète des secrets TOTP des administrateurs. */
function eq_totp_all(): array
{
    $all = eq_get_global_json('admin_totp');
    return is_array($all) ? $all : [];
}

/** Configuration TOTP d'un administrateur, ou null s'il ne l'a pas activée. */
function eq_totp_get(int $uid): ?array
{
    $all = eq_totp_all();
    $row = $all[(string)$uid] ?? null;
    return (is_array($row) && !empty($row['secret'])) ? $row : null;
}

/** Vrai si l'administrateur a activé la double authentification. */
function eq_totp_enabled(int $uid): bool
{
    return eq_totp_get($uid) !== null;
}

/** Enregistre (ou retire avec null) la configuration TOTP d'un administrateur. */
function eq_totp_save(int $uid, ?array $cfg): void
{
    $all = eq_totp_all();
    if ($cfg === null) {
        unset($all[(string)$uid]);
    } else {
        $all[(string)$uid] = $cfg;
    }
    eq_set_global('admin_totp', json_encode($all, JSON_UNESCAPED_SLASHES));
}

/**
 * Vérifie le code d'un administrateur qui a activé la double authentification et
 * mémorise le compteur utilisé (un même code ne sert qu'une fois).
 */
function eq_totp_check_user(int $uid, string $code): bool
{
    $cfg = eq_totp_get($uid);
    if ($cfg === null) {
        return false;
    }
    $counter = eq_totp_verify((string)$cfg['secret'], $code, isset($cfg['lastCounter']) ? (int)$cfg['lastCounter'] : null);
    if ($counter === null) {
        return false;
    }
    $cfg['lastCounter'] = $counter;
    eq_totp_save($uid, $cfg);
    return true;
}

/** Adresse otpauth:// à afficher en QR code dans l'application d'authentification. */
function eq_totp_uri(string $secretB32, string $account): string
{
    $issuer = 'EduQuest';
    return 'otpauth://totp/' . rawurlencode($issuer . ':' . $account)
        . '?secret=' . $secretB32 . '&issuer=' . rawurlencode($issuer)
        . '&algorithm=SHA1&digits=' . EQ_TOTP_DIGITS . '&period=' . EQ_TOTP_PERIOD;
}

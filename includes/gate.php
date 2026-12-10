<?php
/* =============================================================================
   GATE.PHP — EDUQUEST v2.1.6 — Portail d'accès privé (Mode tests)
   -----------------------------------------------------------------------------
   Bloque l'accès au site aux personnes externes tant que l'administrateur
   maintient le portail actif depuis admin.php :
     - Configuration stockée côté serveur dans `configuration_globale` (`site_gate`)
       avec miroir lisible `siteGateEnabled` dans `configuration_site`.
     - Le hash bcrypt du code d'accès testeur ne quitte JAMAIS le serveur.
     - Les administrateurs connectés et la console `admin.php` restent toujours
       autorisés (impossible de se verrouiller soi-même).
     - Les testeurs disposant du code d'accès déverrouillent leur session PHP
       (conservation entre connexions/déconnexions élèves pour tester tout le
       parcours) et peuvent être révoqués en un clic via `version`.
     - Répond en HTTP 503 Service Unavailable + X-Robots-Tag: noindex, nofollow
       + Cache-Control: no-store (empêche l'indexation et le cache PWA).
   ============================================================================= */

declare(strict_types=1);

const EQ_GATE_KEY = 'site_gate';
const EQ_GATE_DEFAULT_TITLE = 'Accès restreint — Phase de tests';
const EQ_GATE_DEFAULT_MESSAGE = 'EDUQUEST est actuellement en cours de tests internes. L\'accès au site est temporairement réservé à l\'équipe.';
const EQ_GATE_RL_WINDOW = 900;       // 15 minutes
const EQ_GATE_RL_MAX_PER_IP = 10;    // 10 essais max par IP / 15 min
const EQ_GATE_RL_MAX_GLOBAL = 100;   // 100 essais max toutes IP confondues / 15 min (anti rotation d'IP)
const EQ_GATE_CODE_MIN_LEN = 8;     // codes testeurs d'au moins 8 caractères (anti force brute)
const EQ_GATE_CODE_MAX_LEN = 128;

/** Configuration par défaut du portail d'accès privé. */
function eq_gate_default_config(): array
{
    return [
        'enabled'   => false,
        'mode'      => 'code_or_admin', // 'code_or_admin' | 'admin_only'
        'codeHash'  => '',
        'title'     => EQ_GATE_DEFAULT_TITLE,
        'message'   => EQ_GATE_DEFAULT_MESSAGE,
        'version'   => 1,
        'updatedAt' => null,
        'updatedBy' => '',
    ];
}

/** Normalise une configuration de portail lue depuis MySQL ou construite pour sauvegarde. */
function eq_gate_normalize_config(?array $raw): array
{
    $def = eq_gate_default_config();
    if (!is_array($raw)) {
        return $def;
    }
    $mode = ($raw['mode'] ?? '') === 'admin_only' ? 'admin_only' : 'code_or_admin';
    $title = trim((string)($raw['title'] ?? ''));
    if ($title === '') {
        $title = EQ_GATE_DEFAULT_TITLE;
    } else {
        $title = eq_str_sub($title, 0, 120);
    }
    $message = trim((string)($raw['message'] ?? ''));
    if ($message === '') {
        $message = EQ_GATE_DEFAULT_MESSAGE;
    } else {
        $message = eq_str_sub($message, 0, 600);
    }
    $version = max(1, (int)($raw['version'] ?? 1));
    $codeHash = is_string($raw['codeHash'] ?? null) ? trim($raw['codeHash']) : '';
    $updatedAt = is_string($raw['updatedAt'] ?? null) && $raw['updatedAt'] !== '' ? $raw['updatedAt'] : null;
    $updatedBy = is_string($raw['updatedBy'] ?? null) ? eq_str_sub(trim($raw['updatedBy']), 0, 191) : '';

    return [
        'enabled'   => !empty($raw['enabled']),
        'mode'      => $mode,
        'codeHash'  => $codeHash,
        'title'     => $title,
        'message'   => $message,
        'version'   => $version,
        'updatedAt' => $updatedAt,
        'updatedBy' => $updatedBy,
    ];
}

/** Lit la configuration du portail depuis MySQL (désactivée par défaut si la base n'est pas prête). */
function eq_gate_config(): array
{
    if (!eq_db_ready()) {
        return eq_gate_default_config();
    }
    $raw = eq_get_global_json(EQ_GATE_KEY);
    return eq_gate_normalize_config(is_array($raw) ? $raw : null);
}

/** Projection sûre envoyée au navigateur (sans jamais exposer codeHash). */
function eq_gate_public_config(bool $isAdmin = false): array
{
    $cfg = eq_gate_config();
    $out = [
        'enabled' => $cfg['enabled'],
        'mode'    => $cfg['mode'],
        'hasCode' => $cfg['codeHash'] !== '',
        'title'   => $cfg['title'],
        'message' => $cfg['message'],
    ];
    if ($isAdmin) {
        $out['version'] = $cfg['version'];
        $out['updatedAt'] = $cfg['updatedAt'];
        $out['updatedBy'] = $cfg['updatedBy'];
    }
    return $out;
}

/** Enregistre la configuration du portail en base + miroir dans configuration_site. */
function eq_gate_save_config(array $cfg): array
{
    $clean = eq_gate_normalize_config($cfg);
    eq_set_global(
        EQ_GATE_KEY,
        (string)json_encode($clean, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES | JSON_INVALID_UTF8_SUBSTITUTE)
    );
    try {
        eq_upsert(
            'configuration_site',
            [
                'cle'        => 'siteGateEnabled',
                'valeur'     => $clean['enabled'] ? 'true' : 'false',
                'modifie_le' => eq_now(),
            ],
            ['cle'],
            ['valeur', 'modifie_le']
        );
    } catch (Throwable $e) {
        // Table miroir facultative
    }
    return $clean;
}

/** Vrai si le portail d'accès privé est actuellement activé côté serveur. */
function eq_gate_is_enabled(): bool
{
    return eq_db_ready() && !empty(eq_gate_config()['enabled']);
}

/** Vrai si la session courante a été déverrouillée par un code testeur encore valide. */
function eq_gate_is_tester_unlocked(?array $cfg = null): bool
{
    $cfg = $cfg ?? eq_gate_config();
    if ($cfg['mode'] === 'admin_only' || $cfg['codeHash'] === '') {
        return false;
    }
    if (empty($_SESSION['eq_gate_unlocked'])) {
        return false;
    }
    return (int)($_SESSION['eq_gate_version'] ?? 0) === (int)$cfg['version'];
}

/** Vrai si la requête courante est autorisée à traverser le portail d'accès privé. */
function eq_gate_is_allowed(?array $user = null): bool
{
    if (PHP_SAPI === 'cli') {
        return true;
    }
    $cfg = eq_gate_config();
    if (!$cfg['enabled']) {
        return true;
    }
    $user = $user ?? eq_current_user();
    if ($user && ($user['role'] ?? '') === 'admin' && ($user['statut'] ?? 'actif') !== 'suspendu') {
        return true;
    }
    return eq_gate_is_tester_unlocked($cfg);
}

/** Vérifie un code d'accès testeur saisi sur le portail (temps constant via bcrypt). */
function eq_gate_verify_code(string $code, ?array $cfg = null): bool
{
    $cfg = $cfg ?? eq_gate_config();
    $code = trim($code);
    if ($code === '' || strlen($code) > EQ_GATE_CODE_MAX_LEN || $cfg['codeHash'] === '') {
        eq_dummy_password_verify($code);
        return false;
    }
    return password_verify($code, $cfg['codeHash']);
}

/** Retourne le chemin relatif normalisé du script PHP exécuté (ex. 'index.php', 'api/auth.php'). */
function eq_gate_current_script_rel(): string
{
    $root = realpath(dirname(__DIR__));
    $scriptFile = (string)($_SERVER['SCRIPT_FILENAME'] ?? '');
    if ($root !== false && $scriptFile !== '') {
        $realScript = realpath($scriptFile);
        if ($realScript !== false) {
            $rootNorm = str_replace('\\', '/', rtrim($root, '\\/')) . '/';
            $scriptNorm = str_replace('\\', '/', $realScript);
            if (stripos($scriptNorm, $rootNorm) === 0) {
                return strtolower(substr($scriptNorm, strlen($rootNorm)));
            }
        }
    }
    $name = str_replace('\\', '/', (string)($_SERVER['SCRIPT_NAME'] ?? ''));
    return strtolower(ltrim($name, '/'));
}

/**
 * Applique le portail d'accès privé sur toutes les pages publiques et routes API non exemptées.
 * Les scripts `admin.php`, `api/gate.php`, `api/auth.php` et `api/members.php` gèrent leur propre
 * accès afin qu'un administrateur puisse toujours se connecter et désactiver le portail.
 */
function eq_gate_enforce(): void
{
    if (PHP_SAPI === 'cli' || !eq_gate_is_enabled()) {
        return;
    }

    $script = eq_gate_current_script_rel();
    $exempt = [
        'admin.php',
        'api/gate.php',
        'api/auth.php',
        'api/members.php',
        'api/session.php',
    ];
    if (in_array($script, $exempt, true)) {
        return;
    }

    if (eq_gate_is_allowed()) {
        return;
    }

    if (str_starts_with($script, 'api/')) {
        if (!headers_sent()) {
            header('Retry-After: 3600');
        }
        eq_fail('Accès restreint : le site est actuellement en phase de tests privés.', 503, ['gateLocked' => true]);
    }

    eq_gate_render_portal();
}

/** Affiche la page portail HTML5 (HTTP 503) et interrompt l'exécution de la page demandée. */
function eq_gate_render_portal(): void
{
    $cfg = eq_gate_config();
    $canUseCode = $cfg['mode'] !== 'admin_only' && $cfg['codeHash'] !== '';
    $csrf = (string)($_SESSION['csrf'] ?? '');

    http_response_code(503);
    eq_send_security_headers(false);
    if (!headers_sent()) {
        header('Content-Type: text/html; charset=utf-8');
        header('Retry-After: 3600');
        header('X-Robots-Tag: noindex, nofollow');
    }

    $title = eq_e($cfg['title']);
    $message = nl2br(eq_e($cfg['message']));
    $csrfAttr = eq_e($csrf);
    $ver = eq_e(EQ_VERSION);
?>
<!DOCTYPE html>
<html lang="fr">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>EDUQUEST — <?= $title ?></title>
    <meta name="robots" content="noindex, nofollow">
    <meta name="theme-color" content="#0d1330">
    <link rel="icon" type="image/svg+xml" href="Image/logo.svg">
    <link rel="preconnect" href="https://fonts.googleapis.com">
    <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
    <link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Cinzel:wght@700;900&family=Rajdhani:wght@400;600;700&display=swap">
    <style>
        *, *::before, *::after { box-sizing: border-box; margin: 0; padding: 0; }
        body {
            min-height: 100vh;
            display: flex;
            align-items: center;
            justify-content: center;
            padding: 24px 16px;
            font-family: 'Rajdhani', system-ui, -apple-system, sans-serif;
            color: #f3f6ff;
            background-color: #090e23;
            background-image:
                radial-gradient(ellipse at 50% 0%, rgba(200, 168, 75, 0.18) 0%, transparent 55%),
                radial-gradient(ellipse at 85% 85%, rgba(76, 201, 240, 0.14) 0%, transparent 50%),
                radial-gradient(ellipse at 15% 75%, rgba(114, 9, 183, 0.16) 0%, transparent 50%);
        }
        .gate-card {
            width: 100%;
            max-width: 480px;
            background: rgba(13, 19, 48, 0.88);
            border: 1px solid rgba(200, 168, 75, 0.38);
            border-radius: 18px;
            padding: 34px 28px 28px;
            box-shadow: 0 24px 60px rgba(0, 0, 0, 0.55), 0 0 36px rgba(200, 168, 75, 0.08);
            backdrop-filter: blur(12px);
            text-align: center;
        }
        .gate-brand {
            display: inline-flex;
            align-items: center;
            gap: 10px;
            margin-bottom: 16px;
        }
        .gate-brand img { width: 38px; height: 38px; }
        .gate-brand span {
            font-family: 'Cinzel', serif;
            font-size: 22px;
            font-weight: 900;
            letter-spacing: 2px;
            color: #e9d18b;
        }
        .gate-pill {
            display: inline-flex;
            align-items: center;
            gap: 6px;
            padding: 5px 14px;
            border-radius: 999px;
            background: rgba(245, 158, 11, 0.14);
            border: 1px solid rgba(245, 158, 11, 0.45);
            color: #fcd34d;
            font-size: 13px;
            font-weight: 700;
            letter-spacing: 1px;
            text-transform: uppercase;
            margin-bottom: 16px;
        }
        h1 {
            font-family: 'Cinzel', serif;
            font-size: 22px;
            line-height: 1.3;
            color: #ffffff;
            margin-bottom: 12px;
            overflow-wrap: break-word;
        }
        .gate-msg {
            font-size: 16px;
            line-height: 1.55;
            color: #c5d1eb;
            margin-bottom: 24px;
            overflow-wrap: break-word;
        }
        .gate-form {
            display: flex;
            flex-direction: column;
            gap: 12px;
            text-align: left;
            margin-bottom: 18px;
        }
        .gate-label {
            font-size: 14px;
            font-weight: 700;
            color: #e9d18b;
            letter-spacing: 0.4px;
        }
        .gate-input-wrap {
            position: relative;
            display: flex;
            align-items: center;
        }
        .gate-input {
            width: 100%;
            padding: 12px 46px 12px 14px;
            border-radius: 10px;
            border: 1px solid rgba(200, 168, 75, 0.35);
            background: rgba(6, 10, 26, 0.8);
            color: #ffffff;
            font-family: inherit;
            font-size: 16px;
            font-weight: 600;
            outline: none;
            transition: border-color 0.2s, box-shadow 0.2s;
        }
        .gate-input:focus {
            border-color: #4cc9f0;
            box-shadow: 0 0 0 3px rgba(76, 201, 240, 0.2);
        }
        .gate-eye {
            position: absolute;
            right: 8px;
            background: transparent;
            border: none;
            color: #9fb0d4;
            cursor: pointer;
            padding: 6px 8px;
            font-size: 16px;
            border-radius: 6px;
        }
        .gate-eye:hover { color: #ffffff; background: rgba(255, 255, 255, 0.08); }
        .gate-btn {
            width: 100%;
            padding: 12px 18px;
            border: none;
            border-radius: 10px;
            cursor: pointer;
            font-family: 'Cinzel', serif;
            font-size: 15px;
            font-weight: 700;
            letter-spacing: 0.8px;
            color: #0b0f24;
            background: linear-gradient(135deg, #e9d18b 0%, #c8a84b 100%);
            box-shadow: 0 6px 18px rgba(200, 168, 75, 0.28);
            transition: transform 0.15s, filter 0.15s, opacity 0.15s;
        }
        .gate-btn:hover:not(:disabled) { filter: brightness(1.07); transform: translateY(-1px); }
        .gate-btn:disabled { opacity: 0.6; cursor: not-allowed; }
        .gate-error {
            min-height: 20px;
            font-size: 14px;
            font-weight: 600;
            color: #fca5a5;
            text-align: center;
        }
        .gate-note {
            background: rgba(76, 201, 240, 0.08);
            border: 1px solid rgba(76, 201, 240, 0.26);
            border-radius: 10px;
            padding: 12px 14px;
            font-size: 14.5px;
            color: #bae6fd;
            margin-bottom: 18px;
        }
        .gate-footer {
            border-top: 1px solid rgba(255, 255, 255, 0.08);
            padding-top: 16px;
            margin-top: 6px;
            display: flex;
            align-items: center;
            justify-content: space-between;
            gap: 10px;
            flex-wrap: wrap;
            font-size: 13.5px;
            color: #8b9bc0;
        }
        .gate-admin-link {
            color: #4cc9f0;
            text-decoration: none;
            font-weight: 700;
            padding: 6px 12px;
            border-radius: 8px;
            border: 1px solid rgba(76, 201, 240, 0.3);
            background: rgba(76, 201, 240, 0.08);
            transition: background 0.15s, border-color 0.15s;
        }
        .gate-admin-link:hover {
            background: rgba(76, 201, 240, 0.18);
            border-color: rgba(76, 201, 240, 0.55);
        }
    </style>
</head>
<body>
    <main class="gate-card" role="main">
        <div class="gate-brand">
            <img src="Image/logo.svg?v=<?= $ver ?>" alt="Logo EDUQUEST">
            <span>EDUQUEST</span>
        </div>
        <div>
            <span class="gate-pill">🔒 Phase de tests privés</span>
        </div>
        <h1><?= $title ?></h1>
        <p class="gate-msg"><?= $message ?></p>

        <?php if ($canUseCode): ?>
        <form class="gate-form" id="eqGateForm" autocomplete="off">
            <label class="gate-label" for="eqGateCode">🔑 Code d'accès testeur</label>
            <div class="gate-input-wrap">
                <input
                    class="gate-input"
                    id="eqGateCode"
                    name="code"
                    type="password"
                    placeholder="Saisissez le code d'accès…"
                    maxlength="128"
                    required
                    autofocus
                >
                <button type="button" class="gate-eye" id="eqGateToggleVis" aria-label="Afficher ou masquer le code" title="Afficher / masquer">👁️</button>
            </div>
            <div class="gate-error" id="eqGateErr" role="alert" aria-live="polite"></div>
            <button type="submit" class="gate-btn" id="eqGateSubmit">Déverrouiller l'accès</button>
        </form>
        <?php else: ?>
        <div class="gate-note">
            Seuls les <strong>administrateurs connectés</strong> sont actuellement autorisés à accéder au site.
        </div>
        <?php endif; ?>

        <div class="gate-footer">
            <span>Accès équipe / administration</span>
            <a class="gate-admin-link" href="admin.php">🛡️ Panneau administrateur</a>
        </div>
    </main>

    <?php if ($canUseCode): ?>
    <script>
    (function () {
        'use strict';
        const CSRF = <?= json_encode($csrf, JSON_HEX_TAG | JSON_HEX_AMP | JSON_HEX_APOS | JSON_HEX_QUOT) ?>;
        const form = document.getElementById('eqGateForm');
        const input = document.getElementById('eqGateCode');
        const err = document.getElementById('eqGateErr');
        const btn = document.getElementById('eqGateSubmit');
        const eye = document.getElementById('eqGateToggleVis');

        if (eye && input) {
            eye.addEventListener('click', function () {
                const show = input.type === 'password';
                input.type = show ? 'text' : 'password';
                eye.textContent = show ? '🙈' : '👁️';
            });
        }

        if (form) {
            form.addEventListener('submit', async function (e) {
                e.preventDefault();
                if (!input) return;
                const code = input.value.trim();
                if (!code) {
                    if (err) err.textContent = 'Veuillez saisir le code d\'accès.';
                    return;
                }
                if (err) err.textContent = '';
                if (btn) {
                    btn.disabled = true;
                    btn.textContent = 'Vérification…';
                }
                try {
                    const res = await fetch('api/gate.php', {
                        method: 'POST',
                        credentials: 'same-origin',
                        headers: {
                            'Content-Type': 'application/json',
                            'X-CSRF-Token': CSRF
                        },
                        body: JSON.stringify({ action: 'unlock', code: code, csrf: CSRF })
                    });
                    const data = await res.json().catch(() => null);
                    if (res.ok && data && data.ok) {
                        if (btn) btn.textContent = 'Accès autorisé ✔';
                        window.location.reload();
                        return;
                    }
                    if (err) {
                        err.textContent = (data && data.error) ? data.error : 'Code d\'accès incorrect.';
                    }
                    input.select();
                } catch (_) {
                    if (err) err.textContent = 'Impossible de joindre le serveur. Réessayez.';
                } finally {
                    if (btn && btn.textContent !== 'Accès autorisé ✔') {
                        btn.disabled = false;
                        btn.textContent = 'Déverrouiller l\'accès';
                    }
                }
            });
        }
    })();
    </script>
    <?php endif; ?>
</body>
</html>
<?php
    exit;
}

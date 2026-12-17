/* =============================================================================
   JS/PAGES/GATE-PAGE.JS — EDUQUEST — Formulaire du portail d'accès privé
   Sorti du bloc <script> inline de includes/gate.php (lot 8, V-14 : préparation
   d'une CSP sans 'unsafe-inline'). Le jeton CSRF est lu dans l'attribut
   data-csrf du formulaire. Comportement inchangé.
   ============================================================================= */
(function () {
    'use strict';
    const form = document.getElementById('eqGateForm');
    // Jeton CSRF transmis par un attribut data- (lot 8, V-14 : aucun script inline)
    const CSRF = form ? String(form.getAttribute('data-csrf') || '') : '';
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

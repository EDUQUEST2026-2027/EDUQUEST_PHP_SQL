/* =============================================================================
   JS/FEATURES/FORGOT-PASSWORD.JS — EDUQUEST v3.4.0
   Bouton « Mot de passe oublié » de la fenêtre de connexion (index.php).
   Envoie l'e-mail saisi à api/auth.php (`forgot_password`) : la demande apparaît
   dans le panneau admin (Système & SQL → Demandes de mot de passe oublié), où un
   administrateur génère un mot de passe temporaire à changer à la connexion.
   Aucun e-mail n'est envoyé ; la réponse est la même que le compte existe ou non.
   ============================================================================= */

(function () {
    'use strict';

    function show(msg, ok) {
        const el = document.getElementById('forgotPasswordMsg');
        if (!el) return;
        el.hidden = false;
        el.textContent = msg;
        el.style.color = ok ? '' : '#ff8a80';
    }

    async function send() {
        const email = ((document.getElementById('loginEmail') || {}).value || '').trim();
        if (!email) {
            show('Saisis d\'abord l\'adresse e-mail de ton compte.', false);
            return;
        }
        try {
            let data;
            if (window.EduSync && typeof window.EduSync.postApi === 'function') {
                data = await window.EduSync.postApi('auth.php', { action: 'forgot_password', email });
            } else {
                show('Le serveur n\'est pas joignable : demande à ton enseignant.', false);
                return;
            }
            show((data && data.message) || 'Demande transmise.', true);
        } catch (err) {
            show((err && err.message) || 'Demande impossible pour le moment.', false);
        }
    }

    document.addEventListener('DOMContentLoaded', () => {
        const btn = document.getElementById('forgotPasswordBtn');
        if (btn) btn.addEventListener('click', send);
    });
})();

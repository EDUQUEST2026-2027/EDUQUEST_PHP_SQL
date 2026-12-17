/* =============================================================================
   FORCE-PASSWORD.JS — EDUQUEST v3.3.0
   Fenêtre bloquante « Choisis ton nouveau mot de passe ».

   RÔLE :
   - Chargé par eq_head_bridge() UNIQUEMENT quand le compte connecté porte
     `doit_changer_mdp = 1` (mot de passe temporaire donné par un enseignant
     ou un administrateur).
   - Le serveur refuse déjà toutes les routes API hors compte (HTTP 403,
     `mustChangePassword`) : cette fenêtre explique la situation et permet de
     changer le mot de passe (api/auth.php, action `profile`) ou de se déconnecter.

   DÉPENDANCES : window.EduSync (server-sync.js), window.DB (facultatif, déconnexion)
   ============================================================================= */
(function () {
    'use strict';

    const SERVER = window.EDUQUEST_SERVER || {};
    if (!SERVER.user || !SERVER.user.mustChangePassword) return;

    const STYLE = ''
        + '#eqForcePw{position:fixed;inset:0;z-index:2147483646;display:flex;align-items:center;justify-content:center;'
        + 'background:rgba(5,8,22,.92);padding:16px;font-family:Rajdhani,system-ui,sans-serif;}'
        + '#eqForcePw .eqfp-box{width:100%;max-width:420px;background:#0d1330;border:1px solid #c9a227;border-radius:14px;'
        + 'padding:22px;color:#f2f2f7;box-shadow:0 10px 40px rgba(0,0,0,.5);}'
        + '#eqForcePw h2{margin:0 0 8px;font-size:1.35rem;color:#f5d76e;}'
        + '#eqForcePw p{margin:0 0 14px;line-height:1.4;font-size:1rem;}'
        + '#eqForcePw label{display:block;margin:10px 0 4px;font-weight:600;}'
        + '#eqForcePw input{width:100%;box-sizing:border-box;padding:10px;border-radius:8px;border:1px solid #3a4270;'
        + 'background:#151c40;color:#fff;font-size:1rem;}'
        + '#eqForcePw .eqfp-err{min-height:1.3em;color:#ff7b7b;margin:10px 0 0;font-weight:600;}'
        + '#eqForcePw .eqfp-actions{display:flex;gap:10px;margin-top:14px;flex-wrap:wrap;}'
        + '#eqForcePw button{flex:1;font-family:inherit;padding:11px;border-radius:8px;border:0;font-weight:700;font-size:1rem;cursor:pointer;}'
        + '#eqForcePw .eqfp-ok{background:#c9a227;color:#0d1330;}'
        + '#eqForcePw .eqfp-out{background:transparent;color:#c7c9d9;border:1px solid #3a4270;}'
        + '#eqForcePw button[disabled]{opacity:.6;cursor:wait;}';

    function el(tag, attrs, text) {
        const n = document.createElement(tag);
        Object.keys(attrs || {}).forEach(function (k) { n.setAttribute(k, attrs[k]); });
        if (text) n.textContent = text;
        return n;
    }

    function build() {
        if (document.getElementById('eqForcePw')) return;
        const style = el('style');
        style.textContent = STYLE;
        document.head.appendChild(style);

        const overlay = el('div', { id: 'eqForcePw', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'eqfpTitle' });
        const box = el('form', { class: 'eqfp-box', novalidate: 'novalidate' });
        box.appendChild(el('h2', { id: 'eqfpTitle' }, '🔑 Nouveau mot de passe obligatoire'));
        box.appendChild(el('p', {}, 'Tu t\'es connecté avec un mot de passe temporaire. Pour protéger ton compte, choisis maintenant ton propre mot de passe.'));

        box.appendChild(el('label', { for: 'eqfpCurrent' }, 'Mot de passe temporaire'));
        const cur = el('input', { id: 'eqfpCurrent', type: 'password', autocomplete: 'current-password', required: 'required' });
        box.appendChild(cur);
        box.appendChild(el('label', { for: 'eqfpNew' }, 'Nouveau mot de passe'));
        const pw1 = el('input', { id: 'eqfpNew', type: 'password', autocomplete: 'new-password', required: 'required' });
        box.appendChild(pw1);
        box.appendChild(el('label', { for: 'eqfpConfirm' }, 'Confirme le nouveau mot de passe'));
        const pw2 = el('input', { id: 'eqfpConfirm', type: 'password', autocomplete: 'new-password', required: 'required' });
        box.appendChild(pw2);

        const err = el('div', { class: 'eqfp-err', 'aria-live': 'polite' });
        box.appendChild(err);

        const actions = el('div', { class: 'eqfp-actions' });
        const ok = el('button', { type: 'submit', class: 'eqfp-ok' }, 'Enregistrer');
        const out = el('button', { type: 'button', class: 'eqfp-out' }, 'Se déconnecter');
        actions.appendChild(ok);
        actions.appendChild(out);
        box.appendChild(actions);
        overlay.appendChild(box);
        document.body.appendChild(overlay);
        cur.focus();

        box.addEventListener('submit', async function (e) {
            e.preventDefault();
            err.textContent = '';
            if (!cur.value || !pw1.value) {
                err.textContent = 'Remplis tous les champs.';
                return;
            }
            if (pw1.value !== pw2.value) {
                err.textContent = 'Les deux nouveaux mots de passe ne correspondent pas.';
                return;
            }
            if (pw1.value === cur.value) {
                err.textContent = 'Le nouveau mot de passe doit être différent du mot de passe temporaire.';
                return;
            }
            if (!window.EduSync || typeof window.EduSync.postApi !== 'function') {
                err.textContent = 'Serveur indisponible : réessaie dans un instant.';
                return;
            }
            ok.disabled = true;
            try {
                await window.EduSync.postApi('auth.php', {
                    action: 'profile',
                    patch: { password: pw1.value, currentPassword: cur.value },
                });
                window.location.reload();
            } catch (ex) {
                err.textContent = (ex && ex.message) || 'Changement impossible.';
                ok.disabled = false;
            }
        });

        out.addEventListener('click', async function () {
            out.disabled = true;
            try {
                if (window.DB && typeof window.DB.logout === 'function') {
                    await window.DB.logout();
                } else if (window.EduSync && typeof window.EduSync.postApi === 'function') {
                    await window.EduSync.postApi('auth.php', { action: 'logout' });
                }
            } catch (_) { /* recharge quand même */ }
            window.location.href = 'index.php';
        });
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', build);
    } else {
        build();
    }
})();

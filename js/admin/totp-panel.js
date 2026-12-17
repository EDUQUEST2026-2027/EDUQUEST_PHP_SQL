/* =============================================================================
   JS/ADMIN/TOTP-PANEL.JS — EDUQUEST v3.3.0
   Carte « Double authentification (TOTP) » de l'onglet Système & SQL :
   - activer la double authentification de SON compte : QR code (js/prof/qr-svg.js,
     100 % local) ou clé à saisir dans l'application, puis confirmation par un premier code ;
   - la désactiver avec un code valide ;
   - voir quels administrateurs l'ont activée et la réinitialiser pour un admin qui a
     perdu son téléphone (mot de passe de l'admin courant redemandé, journal d'audit).
   Données : api/auth.php (totp_status, totp_setup, totp_enable, totp_disable).
   ============================================================================= */

(function () {
    'use strict';

    const state = { busy: false, loaded: false, status: null, setup: null };

    function api() {
        return window.EduAdminApi;
    }

    function rerender() {
        const host = document.getElementById('admTotpRoot');
        if (host) host.outerHTML = renderCard();
        bind();
    }

    async function call(payload, okMsg) {
        state.busy = true;
        rerender();
        try {
            const res = await api().post('auth.php', payload);
            if (okMsg) api().toast(okMsg, 'ok');
            return res;
        } catch (err) {
            api().toast((err && err.message) || 'Action impossible.', 'err');
            return null;
        } finally {
            state.busy = false;
            rerender();
        }
    }

    async function refresh() {
        state.loaded = true;
        const res = await call({ action: 'totp_status' });
        if (res) {
            state.status = res;
            rerender();
        }
    }

    function fieldValue(id) {
        const el = document.getElementById(id);
        const v = el ? String(el.value || '').replace(/\s+/g, '') : '';
        if (el) el.value = '';
        return v;
    }

    function renderCard() {
        const esc = api().esc;
        const st = state.status;
        const qr = state.setup && window.EduQrSvg ? window.EduQrSvg.toSvg(state.setup.uri, 2) : '';
        const statusBadge = st
            ? (st.enabled
                ? '<span style="color:#6bca82; font-weight:700;">Actif</span>'
                : '<span style="color:var(--muted); font-weight:700;">Désactivé</span>')
            : '<span style="color:var(--muted);">Chargement…</span>';
        return `
        <div class="adm-card" id="admTotpRoot" style="margin-top:16px; border-color: rgba(56,189,248,0.35);">
            <div class="adm-toolbar">
                <h3 style="margin:0;">📱 Double authentification des administrateurs (TOTP) — ${statusBadge}</h3>
                <button type="button" class="adm-btn adm-btn-ghost adm-right" data-totp-act="status" ${state.busy ? 'disabled' : ''}>↻ Actualiser</button>
            </div>
            <p class="adm-hint">
                Option par compte, en plus du mot de passe et du PIN : un code à 6 chiffres donné par une application
                (Google Authenticator, Aegis, FreeOTP…). Une fois activée, le panneau ne s'ouvre plus qu'avec ce code.
            </p>
            ${st ? `
                <div class="adm-note ${st.enabled ? 'ok' : ''}">Votre compte : ${st.enabled ? '<b>TOTP activé</b>' + (st.enabledAt ? ' depuis le ' + esc(new Date(st.enabledAt).toLocaleDateString('fr-FR')) : '') : '<b>TOTP désactivé</b>'}.</div>
                ${st.enabled ? `
                    <div class="adm-toolbar" style="margin-top:10px; gap:8px; flex-wrap:wrap;">
                        <input class="adm-input" type="text" id="admTotpOff" inputmode="numeric" maxlength="7" autocomplete="one-time-code" placeholder="Code à 6 chiffres actuel" style="flex:1 1 160px; max-width:240px;">
                        <button type="button" class="adm-btn adm-btn-danger" data-totp-act="disable" ${state.busy ? 'disabled' : ''}>🔓 Désactiver le TOTP</button>
                    </div>` : `
                    <div class="adm-toolbar" style="margin-top:10px; gap:8px; flex-wrap:wrap;">
                        ${state.setup
                            ? `<button type="button" class="adm-btn adm-btn-ghost" data-totp-act="cancel" ${state.busy ? 'disabled' : ''}>Annuler la configuration</button>`
                            : `<button type="button" class="adm-btn adm-btn-ok" data-totp-act="setup" ${state.busy ? 'disabled' : ''}>📱 Activer le TOTP sur mon compte</button>`}
                    </div>`}
                ${state.setup ? `
                    <div style="display:flex; gap:16px; flex-wrap:wrap; align-items:center; margin-top:12px;">
                        ${qr ? `<div style="width:180px; height:180px; max-width:100%; flex:0 0 auto; background:#fff; padding:6px; border-radius:8px; box-sizing:border-box;">${qr}</div>` : ''}
                        <div style="flex:1 1 220px; min-width:0;">
                            <p class="adm-hint">1. Scannez le QR code, ou saisissez la clé : <code style="word-break:break-all;">${esc(state.setup.secret.replace(/(.{4})/g, '$1 ').trim())}</code></p>
                            <p class="adm-hint">2. Entrez le code affiché par l'application pour confirmer :</p>
                            <div class="adm-toolbar" style="gap:8px; flex-wrap:wrap;">
                                <input class="adm-input" type="text" id="admTotpCode" inputmode="numeric" maxlength="7" autocomplete="one-time-code" placeholder="6 chiffres" style="flex:1 1 140px; max-width:200px;">
                                <button type="button" class="adm-btn adm-btn-ok" data-totp-act="enable" ${state.busy ? 'disabled' : ''}>✔ Confirmer l'activation</button>
                            </div>
                        </div>
                    </div>` : ''}
                <details style="margin-top:12px;">
                    <summary>Administrateurs (${esc((st.admins || []).length)})</summary>
                    <ul style="padding-left:18px; margin:8px 0;">${(st.admins || []).map(a => `<li style="display:flex; flex-wrap:wrap; align-items:center; gap:8px; margin-bottom:6px;"><span>${esc(a.username)} — ${a.totp ? '📱 activée' : 'non activée'}</span>
                        ${a.totp ? `<button type="button" class="adm-btn adm-btn-ghost" data-totp-reset="${esc(a.email)}" ${state.busy ? 'disabled' : ''}>Réinitialiser</button>` : ''}</li>`).join('')}</ul>
                    <input class="adm-input" type="password" id="admTotpPw" autocomplete="current-password" placeholder="Votre mot de passe (pour réinitialiser un autre admin)" style="width:100%; max-width:380px; margin-top:8px;">
                </details>` : `
                <div class="adm-toolbar" style="margin-top:10px;">
                    <button type="button" class="adm-btn adm-btn-ok" data-totp-act="status" ${state.busy ? 'disabled' : ''}>${state.busy ? 'Chargement…' : '📱 Charger l\'état du TOTP'}</button>
                </div>`}
        </div>`;
    }

    function bind() {
        const root = document.getElementById('admTotpRoot');
        if (!root || root.dataset.bound === '1') return;
        root.dataset.bound = '1';
        if (!state.loaded && !state.busy && window.EduAdminApi) {
            refresh();
        }
        root.addEventListener('click', async (e) => {
            const btn = e.target.closest('button');
            if (!btn || btn.disabled) return;
            const act = btn.getAttribute('data-totp-act');
            if (act === 'status') {
                await refresh();
            } else if (act === 'cancel') {
                state.setup = null;
                rerender();
            } else if (act === 'setup') {
                const res = await call({ action: 'totp_setup' });
                if (res) {
                    state.setup = { secret: res.secret, uri: res.uri };
                    rerender();
                }
            } else if (act === 'enable') {
                const res = await call({ action: 'totp_enable', code: fieldValue('admTotpCode') }, 'Double authentification activée ✔');
                if (res) {
                    state.setup = null;
                    await refresh();
                }
            } else if (act === 'disable') {
                const res = await call({ action: 'totp_disable', code: fieldValue('admTotpOff') }, 'Double authentification désactivée');
                if (res) await refresh();
            }
            const target = btn.getAttribute('data-totp-reset');
            if (target) {
                const pw = (document.getElementById('admTotpPw') || {}).value || '';
                if (!pw) {
                    api().toast('Saisissez votre mot de passe sous la liste pour confirmer.', 'warn');
                    return;
                }
                if (!confirm(`Réinitialiser la double authentification de ${target} ? Il pourra se connecter sans code puis la réactiver.`)) return;
                const res = await call({ action: 'totp_disable', email: target, confirmPassword: pw }, 'Double authentification réinitialisée');
                if (res) await refresh();
            }
        });
    }

    window.EduAdminTotp = { renderCard, bind };
})();

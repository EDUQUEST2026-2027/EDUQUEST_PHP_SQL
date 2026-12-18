/* =============================================================================
   JS/ADMIN/TOTP-PANEL.JS — EDUQUEST v3.4.0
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
        const rawUri = state.setup ? String(state.setup.uri || '') : '';
        const compactUri = rawUri.replace(/&algorithm=SHA1(&digits=6)?(&period=30)?/i, '');
        const minUri = (state.setup && state.setup.secret)
            ? `otpauth://totp/EduQuest?secret=${encodeURIComponent(state.setup.secret)}&issuer=EduQuest`
            : '';
        const qr = (state.setup && window.EduQrSvg)
            ? (window.EduQrSvg.toSvg(rawUri, 2) || window.EduQrSvg.toSvg(compactUri, 2) || window.EduQrSvg.toSvg(minUri, 2))
            : '';
        const statusBadge = st
            ? (st.enabled
                ? '<span class="adm-pill-status is-on">● Actif</span>'
                : '<span class="adm-pill-status">○ Désactivé</span>')
            : '<span class="adm-pill-status">Chargement…</span>';
        const enabledDate = (st && st.enabledAt)
            ? ' depuis le ' + esc(new Date(st.enabledAt).toLocaleDateString('fr-FR'))
            : '';
        return `
        <div class="adm-card" id="admTotpRoot" style="margin-top:16px; border-color: rgba(56,189,248,0.42);">
            <div class="adm-toolbar" style="gap:10px; flex-wrap:wrap;">
                <h2 style="margin:0; display:flex; align-items:center; gap:10px; flex-wrap:wrap;">
                    <span>📱 Double authentification (2FA · TOTP)</span>
                    ${statusBadge}
                </h2>
                <button type="button" class="adm-btn adm-btn-ghost adm-right" data-totp-act="status" ${state.busy ? 'disabled' : ''}>↻ Actualiser</button>
            </div>
            <p class="adm-hint" style="margin-top:6px;">
                Protégez votre compte admin avec un <b>code temporaire à 6 chiffres</b> (Google Authenticator, Microsoft Authenticator, Aegis, FreeOTP…).
            </p>
            ${st ? `
                <div class="adm-totp-callout ${st.enabled ? 'is-on' : ''}">
                    <div style="min-width:0;">
                        <div style="font-weight:700; color:${st.enabled ? '#6bca82' : 'var(--ink)'};">
                            ${st.enabled ? '✓ Double authentification active sur votre compte' + enabledDate : 'Double authentification non activée sur votre compte'}
                        </div>
                        <div class="adm-hint" style="margin:2px 0 0;">
                            ${st.enabled
                                ? 'Un code à 6 chiffres est demandé à chaque ouverture du panneau.'
                                : 'Cliquez sur le bouton pour générer votre QR Code de liaison.'}
                        </div>
                    </div>
                    ${st.enabled ? `
                        <div style="display:flex; gap:8px; flex-wrap:wrap; align-items:center;">
                            <input class="adm-input" type="text" id="admTotpOff" inputmode="numeric" maxlength="7" autocomplete="one-time-code" placeholder="Code à 6 chiffres" style="width:165px;">
                            <button type="button" class="adm-btn adm-btn-danger" data-totp-act="disable" ${state.busy ? 'disabled' : ''}>🔓 Désactiver la 2FA</button>
                        </div>` : `
                        <div>
                            ${state.setup
                                ? `<button type="button" class="adm-btn adm-btn-ghost" data-totp-act="cancel" ${state.busy ? 'disabled' : ''}>Annuler</button>`
                                : `<button type="button" class="adm-btn adm-btn-ok" data-totp-act="setup" ${state.busy ? 'disabled' : ''}>📱 Activer la 2FA (QR Code)</button>`}
                        </div>`}
                </div>
                ${state.setup ? `
                    <div class="adm-totp-setup">
                        ${qr ? `<div class="adm-totp-qr">${qr}</div>` : ''}
                        <div class="adm-totp-steps">
                            <div class="adm-totp-step">
                                <span class="adm-totp-step-num">1</span>
                                <div>
                                    <div style="font-weight:700;">Scannez le QR code dans votre application</div>
                                    <div class="adm-hint" style="margin:2px 0 0;">Ou saisissez manuellement cette clé secrète :</div>
                                    <code class="adm-totp-key">${esc(state.setup.secret.replace(/(.{4})/g, '$1 ').trim())}</code>
                                </div>
                            </div>
                            <div class="adm-totp-step">
                                <span class="adm-totp-step-num">2</span>
                                <div style="flex:1; min-width:0;">
                                    <div style="font-weight:700;">Confirmez avec le code à 6 chiffres affiché</div>
                                    <div class="adm-toolbar" style="gap:8px; flex-wrap:wrap; margin-top:6px;">
                                        <input class="adm-input" type="text" id="admTotpCode" inputmode="numeric" maxlength="7" autocomplete="one-time-code" placeholder="000 000" style="width:140px; text-align:center; letter-spacing:2px; font-weight:700;">
                                        <button type="button" class="adm-btn adm-btn-ok" data-totp-act="enable" ${state.busy ? 'disabled' : ''}>✔ Confirmer et activer</button>
                                    </div>
                                </div>
                            </div>
                        </div>
                    </div>` : ''}
                <details class="adm-sec-details">
                    <summary>
                        <span>👥 Statut 2FA des administrateurs (${esc((st.admins || []).length)})</span>
                        <span class="adm-hint" style="margin:0;">Réinitialisation en cas de perte</span>
                    </summary>
                    <ul style="padding-left:18px; margin:10px 0 8px;">${(st.admins || []).map(a => `<li style="display:flex; flex-wrap:wrap; align-items:center; gap:8px; margin-bottom:6px;"><span><b>${esc(a.username)}</b></span> <span class="adm-pill-status ${a.totp ? 'is-on' : ''}">${a.totp ? '2FA active' : 'Inactive'}</span>
                        ${a.totp ? `<button type="button" class="adm-btn adm-btn-ghost" style="padding:3px 10px; font-size:0.8rem;" data-totp-reset="${esc(a.email)}" ${state.busy ? 'disabled' : ''}>Réinitialiser</button>` : ''}</li>`).join('')}</ul>
                    <input class="adm-input" type="password" id="admTotpPw" autocomplete="current-password" placeholder="Votre mot de passe (requis pour réinitialiser un autre admin)" style="width:100%; max-width:420px; margin-top:4px;">
                </details>` : `
                <div class="adm-toolbar" style="margin-top:10px;">
                    <button type="button" class="adm-btn adm-btn-ok" data-totp-act="status" ${state.busy ? 'disabled' : ''}>${state.busy ? 'Chargement…' : '📱 Charger l\'état de la 2FA'}</button>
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

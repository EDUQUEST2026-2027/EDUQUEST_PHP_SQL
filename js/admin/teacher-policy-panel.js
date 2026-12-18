/* =============================================================================
   JS/ADMIN/TEACHER-POLICY-PANEL.JS — EDUQUEST v3.4.0
   Carte « Espace Enseignant : droits & limites » de l'onglet Réglages (Admin).
   - Active / désactive chaque fonction de prof.php (classes, ajout d'élèves,
     comptes, annonces, missions, bonus, déblocages, export CSV, questions)
   - Règle les plafonds (classes par enseignant, bonus, récompenses de mission,
     vérifications d'e-mail par jour), toujours bornés côté serveur
   - Source unique : api/catalog.php (get_teacher_policy / save_teacher_policy),
     stockage dans configuration_site ; aucun réglage dans le code.
   ============================================================================= */

(function () {
    'use strict';

    const state = { loaded: false, loading: false, saving: false, error: '', settings: [] };

    function getApi() { return window.EduAdminApi; }

    function rootEl() { return document.getElementById('admTeacherPolicyRoot'); }

    function render() {
        const root = rootEl();
        if (!root) return;
        const api = getApi();
        if (!api || !api.isSqlMode()) {
            root.innerHTML = '<div class="adm-note warn">Ces réglages nécessitent le mode <b>🟢 SQL Prioritaire</b> (ils sont appliqués par le serveur).</div>';
            return;
        }
        if (state.loading && !state.loaded) {
            root.innerHTML = '<p class="adm-hint">Chargement des réglages…</p>';
            return;
        }
        const bools = state.settings.filter(s => s.type === 'bool');
        const ints = state.settings.filter(s => s.type === 'int');
        const esc = api.esc;
        root.innerHTML = `
            ${state.error ? `<div class="adm-note warn">⚠️ ${esc(state.error)}</div>` : ''}
            <div class="adm-field">
                <label>Fonctions autorisées aux enseignants</label>
                <div style="display:flex; flex-wrap:wrap; gap:8px;">
                    ${bools.map(s => `<label class="adm-feature-toggle"><input type="checkbox" data-tp-key="${esc(s.key)}" ${s.value ? 'checked' : ''}> ${esc(capitalize(s.label))}</label>`).join('')}
                </div>
            </div>
            <div class="adm-grid-3" style="margin-top:10px;">
                ${ints.map(s => `
                    <div class="adm-field">
                        <label>${esc(capitalize(s.label))}</label>
                        <input class="adm-input" type="number" data-tp-key="${esc(s.key)}" min="${Number(s.min)}" max="${Number(s.max)}" value="${Number(s.value)}">
                        <span class="adm-hint">Entre ${Number(s.min)} et ${Number(s.max)} (défaut ${Number(s.default)}).</span>
                    </div>`).join('')}
            </div>
            <div class="adm-toolbar" style="margin-top:12px;">
                <button type="button" class="adm-btn adm-btn-ok" data-tp-act="save" ${state.saving ? 'disabled' : ''}>💾 Enregistrer les droits enseignants</button>
                <button type="button" class="adm-btn adm-btn-ghost" data-tp-act="defaults" ${state.saving ? 'disabled' : ''}>Rétablir les valeurs par défaut</button>
            </div>`;
        root.querySelectorAll('[data-tp-act]').forEach(btn => {
            btn.addEventListener('click', () => {
                const act = btn.getAttribute('data-tp-act');
                if (act === 'save') save(collect());
                if (act === 'defaults') {
                    if (!confirm('Rétablir tous les droits et limites des enseignants par défaut (tout autorisé) ?')) return;
                    const values = {};
                    state.settings.forEach(s => { values[s.key] = s.default; });
                    save(values);
                }
            });
        });
    }

    function capitalize(s) {
        const str = String(s || '');
        return str.charAt(0).toUpperCase() + str.slice(1);
    }

    function collect() {
        const values = {};
        const root = rootEl();
        if (!root) return values;
        root.querySelectorAll('[data-tp-key]').forEach(el => {
            const key = el.getAttribute('data-tp-key');
            if (el.type === 'checkbox') {
                values[key] = el.checked;
            } else {
                const spec = state.settings.find(s => s.key === key) || {};
                let n = parseInt(el.value, 10);
                if (isNaN(n)) n = spec.default;
                values[key] = Math.max(spec.min, Math.min(spec.max, n));
            }
        });
        return values;
    }

    async function load() {
        const api = getApi();
        if (!api || !api.isSqlMode() || state.loading) { render(); return; }
        state.loading = true;
        state.error = '';
        render();
        try {
            const res = await api.post('catalog.php', { action: 'get_teacher_policy' });
            state.settings = Array.isArray(res.settings) ? res.settings : [];
            state.loaded = true;
        } catch (err) {
            state.error = (err && err.message) || 'Chargement impossible.';
        } finally {
            state.loading = false;
            render();
        }
    }

    async function save(values) {
        const api = getApi();
        state.saving = true;
        state.error = '';
        render();
        try {
            const res = await api.post('catalog.php', { action: 'save_teacher_policy', policy: values });
            state.settings = Array.isArray(res.settings) ? res.settings : state.settings;
            api.toast('Droits de l\'Espace Enseignant enregistrés ✔', 'ok');
        } catch (err) {
            state.error = (err && err.message) || 'Enregistrement impossible.';
            api.toast(state.error, 'err');
        } finally {
            state.saving = false;
            render();
        }
    }

    /** Carte insérée dans l'onglet Réglages ; le contenu se charge depuis le serveur. */
    function renderShell() {
        setTimeout(() => { if (state.loaded) render(); else load(); }, 0);
        return `
            <div class="adm-card">
                <div class="adm-toolbar">
                    <h2 style="margin:0;">🎓 Espace Enseignant : droits &amp; limites</h2>
                    <a class="adm-btn adm-btn-ghost adm-right" href="prof.php">Ouvrir l'Espace Enseignant</a>
                </div>
                <p class="adm-hint">Choisissez ce que les comptes <b>enseignant</b> peuvent faire dans <b>prof.php</b>. Le serveur applique ces réglages (une fonction désactivée est refusée et son bouton disparaît). Les plafonds ne peuvent que <b>réduire</b> les limites d'origine ; les administrateurs ne sont jamais limités.</p>
                <div id="admTeacherPolicyRoot"><p class="adm-hint">Chargement des réglages…</p></div>
            </div>`;
    }

    window.EduAdminTeacherPolicy = { renderShell, load, render };
})();

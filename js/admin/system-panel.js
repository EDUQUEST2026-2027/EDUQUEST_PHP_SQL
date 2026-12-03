/* =============================================================================
   JS/ADMIN/SYSTEM-PANEL.JS — EDUQUEST v3.0.0
   Helper API admin factorisé (EduAdminApi) + onglet « Système & SQL » :
   - État SQL prioritaire vs Mode Secours JS en temps réel
   - Santé MySQL (latence, version, 18 tables attendues, tables manquantes)
   - Compteurs de protection push-safe (modifie_par_admin / supprime)
   - Migration SQL idempotente en 1 clic (outils/migrate.php)
   - Test de connexion IA / n8n en direct (api/ai.php)
   ============================================================================= */

(function () {
    'use strict';

    /* ============================== HELPER FACTORISÉ ============================== */

    /**
     * Échappe les caractères HTML sensibles pour prévenir toute injection XSS.
     * @param {*} value
     * @returns {string}
     */
    function esc(value) {
        return String(value == null ? '' : value)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    /**
     * Formate une date ISO / SQL en format lisible français.
     * @param {string|number|null|undefined} iso
     * @returns {string}
     */
    function fmtDate(iso) {
        if (!iso) return '—';
        try {
            const raw = typeof iso === 'string' && /^\d{4}-\d{2}-\d{2} /.test(iso)
                ? iso.replace(' ', 'T')
                : iso;
            const d = new Date(raw);
            if (Number.isNaN(d.getTime())) return String(iso);
            return d.toLocaleString('fr-FR', {
                day: '2-digit', month: '2-digit', year: 'numeric',
                hour: '2-digit', minute: '2-digit', second: '2-digit',
            });
        } catch {
            return String(iso);
        }
    }

    /**
     * Affiche une notification toast dans le bandeau admin existant (`#admToast`).
     * @param {string} msg
     * @param {'ok'|'err'|''} [kind]
     */
    function toast(msg, kind) {
        const el = document.getElementById('admToast');
        if (!el) return;
        el.textContent = String(msg || '');
        el.className = 'adm-toast show' + (kind ? ' ' + kind : '');
        clearTimeout(toast._t);
        toast._t = setTimeout(() => { el.className = 'adm-toast'; }, 3400);
    }

    /**
     * Indique si le serveur est actuellement en mode SQL prioritaire.
     * @returns {boolean}
     */
    function isSqlMode() {
        if (window.EduSync && typeof window.EduSync.dbMode === 'string') {
            return window.EduSync.dbMode === 'sql';
        }
        if (window.EDUQUEST_SERVER && typeof window.EDUQUEST_SERVER.dbMode === 'string') {
            return window.EDUQUEST_SERVER.dbMode === 'sql';
        }
        return false;
    }

    /**
     * Appelle une route API PHP en POST JSON avec jeton CSRF automatique.
     * Délègue prioritairement à `window.EduSync.postApi`.
     *
     * @param {string} file - Nom du script API (ex: 'catalog.php', 'questions.php')
     * @param {Object} payload - Charge utile JSON
     * @returns {Promise<Object>} Réponse JSON décodée
     */
    async function post(file, payload) {
        if (window.EduSync && typeof window.EduSync.postApi === 'function') {
            return window.EduSync.postApi(file, payload || {});
        }
        const apiBase = (window.EduSync && window.EduSync.apiBase)
            || (window.EDUQUEST_SERVER && window.EDUQUEST_SERVER.apiBase)
            || 'api/';
        const csrf = (window.EduSync && window.EduSync.csrf)
            || (window.EDUQUEST_SERVER && window.EDUQUEST_SERVER.csrf)
            || '';
        const res = await fetch(apiBase + String(file).replace(/^\/+/, ''), {
            method: 'POST',
            credentials: 'same-origin',
            headers: {
                'Content-Type': 'application/json',
                'X-CSRF-Token': String(csrf),
            },
            body: JSON.stringify(Object.assign({}, payload || {}, { csrf })),
        });
        const data = await res.json().catch(() => null);
        if (data && typeof data.csrf === 'string' && data.csrf) {
            if (window.EduSync && typeof window.EduSync.setCsrf === 'function') window.EduSync.setCsrf(data.csrf);
            if (window.EDUQUEST_SERVER) window.EDUQUEST_SERVER.csrf = data.csrf;
        }
        if (!res.ok || !data || data.ok === false) {
            const err = new Error((data && data.error) ? data.error : ('Erreur serveur (HTTP ' + res.status + ')'));
            err.status = res.status;
            err.data = data;
            throw err;
        }
        return data;
    }

    /**
     * Déclenche le téléchargement navigateur d'un contenu texte (CSV, JSON).
     * @param {string} filename
     * @param {string} content
     * @param {string} [mime]
     */
    function downloadText(filename, content, mime) {
        const blob = new Blob([String(content || '')], { type: mime || 'text/plain;charset=utf-8' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = filename || 'export.txt';
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
    }

    window.EduAdminApi = window.EduAdminApi || {
        esc,
        fmtDate,
        toast,
        isSqlMode,
        post,
        downloadText,
    };

    /* ============================== ONGLET SYSTÈME & SQL ============================== */

    const state = {
        loaded: false,
        loading: false,
        busyAction: '',
        status: null,
        error: '',
        migrationReport: null,
        aiTestResult: null,
    };

    const PUSH_SAFE_LABELS = {
        niveaux_config: 'Niveaux scolaires',
        filieres_config: 'Filières',
        matieres_config: 'Matières',
        configuration_site: 'Configuration site',
        configuration_ia: 'Configuration IA / n8n',
    };

    function render() {
        const root = document.getElementById('admSystemRoot');
        if (!root) return;

        const api = window.EduAdminApi;
        const st = state.status;
        const db = (st && st.db) ? st.db : null;
        const sqlOk = st ? (st.dbMode === 'sql') : api.isSqlMode();

        const badgeHtml = sqlOk
            ? '<span class="adm-badge adm-badge-ok" style="background:rgba(46,204,113,0.18); color:#7ef0a8; border:1px solid rgba(46,204,113,0.45);">🟢 SQL Prioritaire actif</span>'
            : '<span class="adm-badge adm-badge-warn" style="background:rgba(243,156,18,0.2); color:#ffd17c; border:1px solid rgba(243,156,18,0.45);">🟠 Mode Secours JS (BDD indisponible)</span>';

        const missing = (db && Array.isArray(db.missingTables)) ? db.missingTables : [];
        const tables = (db && db.tables && typeof db.tables === 'object') ? db.tables : {};
        const tableNames = Object.keys(tables);
        const pushSafe = (st && st.pushSafe && typeof st.pushSafe === 'object') ? st.pushSafe : {};
        const seed = (st && st.seedState && typeof st.seedState === 'object') ? st.seedState : null;

        let migHtml = '';
        if (state.migrationReport) {
            const r = state.migrationReport;
            const created = Array.isArray(r.created) ? r.created : [];
            const altered = Array.isArray(r.altered) ? r.altered : [];
            const seeded = Array.isArray(r.seeded) ? r.seeded : [];
            const warnings = Array.isArray(r.warnings) ? r.warnings : [];
            const errs = Array.isArray(r.errors) ? r.errors : [];
            migHtml = `
                <div class="adm-note ${(errs.length || warnings.length) ? 'warn' : 'ok'}" style="margin-top:12px;">
                    <b>Rapport de migration SQL (push-safe) :</b>
                    ${created.length} table(s) créée(s), ${altered.length} colonne(s)/index ajouté(s), ${seeded.length} table(s) initialisée(s), ${warnings.length} avertissement(s), ${errs.length} erreur(s).
                    ${created.length ? `<div class="adm-hint">Créées : <code>${api.esc(created.join(', '))}</code></div>` : ''}
                    ${altered.length ? `<div class="adm-hint">Mises à jour : <code>${api.esc(altered.join(', '))}</code></div>` : ''}
                    ${seeded.length ? `<div class="adm-hint">Amorçages : <code>${api.esc(seeded.join(', '))}</code></div>` : ''}
                    ${warnings.length ? `<div class="adm-hint" style="margin-top:6px; color:#ffd17c;"><b>Avertissements :</b><br>${warnings.map(w => api.esc(w)).join('<br>')}</div>` : ''}
                    ${errs.length ? `<div class="adm-error" style="margin-top:6px;">${errs.map(e => api.esc(e)).join('<br>')}</div>` : ''}
                </div>`;
        }

        let aiHtml = '';
        if (state.aiTestResult) {
            const t = state.aiTestResult;
            if (t.ok) {
                aiHtml = `
                    <div class="adm-note ok" style="margin-top:12px;">
                        <b>✓ Connexion n8n / IA opérationnelle</b> (${api.esc(t.providerName || t.providerId || 'n8n')} · ${api.esc(t.latencyMs)} ms)
                        ${t.lesson && t.lesson.q ? `<div class="adm-hint" style="margin-top:4px;">Question test générée : <i>${api.esc(t.lesson.q)}</i></div>` : ''}
                    </div>`;
            } else {
                aiHtml = `
                    <div class="adm-note warn" style="margin-top:12px;">
                        <b>⚠️ Test n8n / IA en échec :</b> ${api.esc(t.error || 'Aucune réponse valide du webhook n8n.')}
                    </div>`;
            }
        }

        root.innerHTML = `
            <div class="adm-card">
                <div class="adm-toolbar">
                    <h2 style="margin:0;">⚡ Système, Base SQL &amp; Protection Push-Safe</h2>
                    ${badgeHtml}
                </div>
                <p class="adm-hint">
                    En production AlwaysData, toutes les données (comptes, niveaux, filières, matières, questions, réglages site &amp; n8n, logs) sont servies depuis <b>MySQL en priorité #1</b>. Les fichiers JS ne servent qu'en <b>mode secours</b> si la base SQL est inaccessible.
                </p>

                ${state.error ? `<div class="adm-note warn" style="margin-top:10px;">⚠️ ${api.esc(state.error)}</div>` : ''}

                <div class="adm-stats" style="margin-top:12px;">
                    <div class="adm-stat"><b>${st ? api.esc(st.version || '3.0.0') : '…'}</b><span>Version</span></div>
                    <div class="adm-stat"><b>${db && db.latencyMs != null ? (db.latencyMs + ' ms') : '—'}</b><span>Latence SQL</span></div>
                    <div class="adm-stat"><b>${db && db.serverVersion ? api.esc(String(db.serverVersion).split('-')[0]) : '—'}</b><span>MySQL / MariaDB</span></div>
                    <div class="adm-stat"><b>${tableNames.length - missing.length}/${tableNames.length || 18}</b><span>Tables SQL</span></div>
                    <div class="adm-stat"><b>${st && st.aiConfigured ? 'Actif' : 'Local'}</b><span>Connecteur n8n/IA</span></div>
                </div>

                <div class="adm-toolbar" style="margin-top:14px; flex-wrap:wrap; gap:8px;">
                    <button type="button" class="adm-btn" data-sys-act="refresh" ${state.loading ? 'disabled' : ''}>
                        🔄 ${state.loading ? 'Chargement…' : 'Actualiser le diagnostic'}
                    </button>
                    <button type="button" class="adm-btn adm-btn-ok" data-sys-act="migrate" ${state.busyAction ? 'disabled' : ''}>
                        🛠️ ${state.busyAction === 'migrate' ? 'Migration en cours…' : 'Migrer / réparer le schéma SQL (push-safe)'}
                    </button>
                    <button type="button" class="adm-btn adm-btn-ghost" data-sys-act="test_ai" ${state.busyAction ? 'disabled' : ''}>
                        🧪 ${state.busyAction === 'test_ai' ? 'Test n8n…' : 'Tester la connexion n8n / IA'}
                    </button>
                    <button type="button" class="adm-btn adm-btn-ghost" data-sys-act="refresh_bank" ${state.busyAction ? 'disabled' : ''}>
                        📚 Rafraîchir le cache questions SQL
                    </button>
                </div>

                ${missing.length ? `
                    <div class="adm-note warn" style="margin-top:12px;">
                        ⚠️ <b>Tables manquantes détectées :</b> <code>${api.esc(missing.join(', '))}</code>.
                        Cliquez sur <b>« Migrer / réparer le schéma SQL »</b> pour les créer sans écraser vos réglages existants.
                    </div>` : ''}

                ${migHtml}
                ${aiHtml}
            </div>

            <div class="adm-card">
                <h2>🛡️ Persistance Push-Safe (modifications admin préservées au déploiement)</h2>
                <p class="adm-hint">
                    Toute ligne modifiée ou masquée depuis ce panneau est marquée <code>modifie_par_admin = 1</code> ou <code>supprime = 1</code> en base SQL. Un futur <code>git push</code> ou une migration <code>outils/migrate.php</code> n'écrase jamais vos modifications.
                </p>
                <div class="adm-table-wrap">
                    <table class="adm-table">
                        <thead>
                            <tr>
                                <th>Table SQL</th>
                                <th>Domaine</th>
                                <th>Modifiés par admin</th>
                                <th>Masqués (soft-delete)</th>
                            </tr>
                        </thead>
                        <tbody>
                            ${Object.keys(PUSH_SAFE_LABELS).map(tbl => {
                                const info = pushSafe[tbl] || { adminEdited: 0, softDeleted: 0 };
                                return `
                                    <tr>
                                        <td><code>${api.esc(tbl)}</code></td>
                                        <td>${api.esc(PUSH_SAFE_LABELS[tbl])}</td>
                                        <td><b>${api.esc(info.adminEdited)}</b></td>
                                        <td>${api.esc(info.softDeleted)}</td>
                                    </tr>`;
                            }).join('')}
                        </tbody>
                    </table>
                </div>
                ${seed ? `<p class="adm-hint" style="margin-top:8px;">Dernier amorçage SQL : version <code>${api.esc(seed.schemaVersion || seed.version || '—')}</code> (${api.esc(api.fmtDate(seed.lastMigratedAt || seed.seededAt || seed.updatedAt || ''))}).</p>` : ''}
            </div>

            <div class="adm-card">
                <h2>🗄️ Inventaire des 18 tables MySQL</h2>
                ${tableNames.length === 0
                    ? '<div class="adm-note">Aucune donnée SQL chargée. Cliquez sur « Actualiser le diagnostic ».</div>'
                    : `<div class="adm-table-wrap">
                        <table class="adm-table">
                            <thead>
                                <tr>
                                    <th>Table</th>
                                    <th>État</th>
                                    <th>Lignes</th>
                                </tr>
                            </thead>
                            <tbody>
                                ${tableNames.map(name => {
                                    const cnt = tables[name];
                                    const present = cnt !== null && cnt !== undefined;
                                    return `
                                        <tr>
                                            <td><code>${api.esc(name)}</code></td>
                                            <td>${present ? '<span style="color:#7ef0a8;">✓ Présente</span>' : '<span style="color:#ff8a8a;">✗ Manquante</span>'}</td>
                                            <td><b>${present ? api.esc(cnt) : '—'}</b></td>
                                        </tr>`;
                                }).join('')}
                            </tbody>
                        </table>
                    </div>`}
            </div>
        `;

        root.querySelectorAll('[data-sys-act]').forEach(btn => {
            btn.addEventListener('click', () => handleAction(btn.getAttribute('data-sys-act')));
        });
    }

    async function loadStatus() {
        state.loading = true;
        state.error = '';
        render();
        try {
            const data = await window.EduAdminApi.post('catalog.php', { action: 'status' });
            state.status = data;
            state.loaded = true;
        } catch (err) {
            state.error = (err && err.message) ? err.message : 'Impossible de contacter api/catalog.php.';
        } finally {
            state.loading = false;
            render();
        }
    }

    async function handleAction(act) {
        const api = window.EduAdminApi;
        if (act === 'refresh') {
            await loadStatus();
            return;
        }
        if (act === 'migrate') {
            if (!confirm('Lancer la migration SQL idempotente (création des tables/colonnes manquantes sans écraser les modifications admin) ?')) {
                return;
            }
            state.busyAction = 'migrate';
            state.migrationReport = null;
            render();
            try {
                const res = await api.post('catalog.php', { action: 'run_migrations' });
                state.migrationReport = res.report || { ok: res.ok, created: [], altered: [], seeded: [], errors: [] };
                if (state.status) {
                    if (res.db) state.status.db = res.db;
                    if (res.pushSafe) state.status.pushSafe = res.pushSafe;
                    if (res.db && res.db.mode) state.status.dbMode = res.db.mode;
                }
                api.toast('Migration SQL push-safe terminée ✔', 'ok');
            } catch (err) {
                api.toast((err && err.message) || 'Erreur lors de la migration SQL.', 'err');
            } finally {
                state.busyAction = '';
                render();
            }
            return;
        }
        if (act === 'test_ai') {
            state.busyAction = 'test_ai';
            state.aiTestResult = null;
            render();
            try {
                const res = await api.post('ai.php', { action: 'test' });
                state.aiTestResult = res;
                if (res && res.ok) {
                    api.toast('Connexion n8n / IA validée ✔', 'ok');
                } else {
                    api.toast((res && res.error) ? res.error : 'Test n8n / IA en échec', 'err');
                }
            } catch (err) {
                state.aiTestResult = { ok: false, error: (err && err.message) ? err.message : 'Échec du test IA.' };
                api.toast('Test n8n / IA en échec', 'err');
            } finally {
                state.busyAction = '';
                render();
            }
            return;
        }
        if (act === 'refresh_bank') {
            if (typeof window.EduQuestRefreshBank === 'function') {
                state.busyAction = 'refresh_bank';
                render();
                try {
                    const count = await window.EduQuestRefreshBank(null, null, null, true);
                    const total = typeof count === 'number' ? count : (Array.isArray(count) ? count.length : 0);
                    api.toast(`Cache questions SQL actualisé (${total} question(s)) ✔`, 'ok');
                } catch (err) {
                    api.toast((err && err.message) || 'Impossible d\'actualiser la banque SQL.', 'err');
                } finally {
                    state.busyAction = '';
                    render();
                }
            } else {
                api.toast('Rechargez la page du jeu (F5) pour synchroniser la banque SQL.', 'ok');
            }
        }
    }

    window.EduAdminSystemPanel = {
        renderShell() {
            return '<div id="admSystemRoot"><div class="adm-card"><div class="adm-note">Chargement du diagnostic SQL…</div></div></div>';
        },
        mount(forceRefresh) {
            render();
            if (!state.loaded || forceRefresh) {
                loadStatus();
            }
        },
    };
})();

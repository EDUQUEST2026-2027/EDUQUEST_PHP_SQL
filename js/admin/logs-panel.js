/* =============================================================================
   JS/ADMIN/LOGS-PANEL.JS — EDUQUEST v3.3.0
   Onglet « Logs & Brute-Force » du panneau d'administration :
   - Alertes actives de brute-force (IPs suspectes + e-mails ciblés)
   - KPIs 24h (tentatives, succès, échecs, rate-limits HTTP 429)
   - Journaux filtrables & paginés : `logs_connexion` et `logs_audit`
   - Déblocage anti-brute-force en 1 clic, export CSV sécurisé & purge rétention
   - Lazy-loading : aucun appel réseau tant que l'onglet n'est pas ouvert
   ============================================================================= */

(function () {
    'use strict';

    const AUTH_EVENTS = [
        { id: '', label: 'Tous événements' },
        { id: 'login_eleve', label: 'Connexion élève' },
        { id: 'login_admin', label: 'Connexion admin' },
        { id: 'register', label: 'Inscription' },
        { id: 'pin_admin', label: 'PIN administrateur' },
        { id: 'gate_unlock', label: 'Portail privé' },
        { id: 'rate_limit', label: 'Blocage 429 (Brute-force)' },
        { id: 'logout', label: 'Déconnexion' },
    ];

    const state = {
        loaded: false,
        loading: false,
        busy: '',
        error: '',
        view: 'auth', // 'auth' | 'audit'
        limit: 50,
        offset: 0,
        items: [],
        total: 0,
        bruteforce: null,
        authFilters: { evenement: '', succes: '', ip: '', email: '', q: '', sinceHours: '168' },
        auditFilters: { acteur: '', action: '', q: '' },
    };

    function getApi() {
        return window.EduAdminApi;
    }

    function renderBruteForceAlerts() {
        const api = getApi();
        const bf = state.bruteforce;
        if (!bf || !bf.hasActiveAlert) {
            return `
                <div class="adm-note ok" style="margin-top:10px;">
                    ✓ Aucune activité brute-force active détectée sur la fenêtre des ${api.esc(bf ? bf.windowMinutes : 15)} dernières minutes.
                </div>`;
        }
        const ips = Array.isArray(bf.suspectIps) ? bf.suspectIps : [];
        const emails = Array.isArray(bf.suspectEmails) ? bf.suspectEmails : [];

        return `
            <div class="adm-card" style="border-color:rgba(255,95,95,0.55); background:rgba(255,60,60,0.08); margin-top:12px;">
                <h3 style="margin:0 0 8px; color:#ff9e9e;">🚨 Alerte brute-force active (fenêtre ${api.esc(bf.windowMinutes)} min · seuil ${api.esc(bf.alertThreshold)} échecs)</h3>
                ${ips.length ? `
                    <div class="adm-hint" style="margin-bottom:6px;"><b>Adresses IP suspectes :</b></div>
                    <div style="display:flex; flex-direction:column; gap:6px; margin-bottom:10px;">
                        ${ips.map(row => `
                            <div style="display:flex; align-items:center; gap:10px; flex-wrap:wrap; justify-content:space-between; padding:6px 10px; background:rgba(0,0,0,0.22); border-radius:6px;">
                                <span><code>${api.esc(row.ip)}</code> — <b>${api.esc(row.failures)}</b> échec(s), ${api.esc(row.emailsTargeted)} compte(s) ciblé(s), dernier essai : ${api.esc(api.fmtDate(row.lastAttempt))}</span>
                                <button type="button" class="adm-btn adm-btn-ghost" style="padding:4px 10px; font-size:0.8rem;" data-unblock-ip="${api.esc(row.ip)}" data-unblock-key="${api.esc(row.counterKeys || '')}">🔓 Débloquer IP</button>
                            </div>`).join('')}
                    </div>` : ''}
                ${emails.length ? `
                    <div class="adm-hint" style="margin-bottom:6px;"><b>Comptes e-mail ciblés :</b></div>
                    <div style="display:flex; flex-direction:column; gap:6px;">
                        ${emails.map(row => `
                            <div style="display:flex; align-items:center; gap:10px; flex-wrap:wrap; justify-content:space-between; padding:6px 10px; background:rgba(0,0,0,0.22); border-radius:6px;">
                                <span><code>${api.esc(row.email)}</code> — <b>${api.esc(row.failures)}</b> échec(s) depuis ${api.esc(row.ipsCount)} IP(s), dernier essai : ${api.esc(api.fmtDate(row.lastAttempt))}</span>
                                <button type="button" class="adm-btn adm-btn-ghost" style="padding:4px 10px; font-size:0.8rem;" data-unblock-email="${api.esc(row.email)}">🔓 Débloquer compte</button>
                            </div>`).join('')}
                    </div>` : ''}
            </div>`;
    }

    function render() {
        const root = document.getElementById('admLogsRoot');
        if (!root) return;
        const api = getApi();

        if (!api.isSqlMode()) {
            root.innerHTML = `
                <div class="adm-card">
                    <h2>🛡️ Journaux de sécurité &amp; Anti-Brute-Force</h2>
                    <div class="adm-note warn">
                        🟠 <b>Mode Secours JS actif :</b> les journaux SQL (<code>logs_connexion</code> et <code>logs_audit</code>) nécessitent la connexion au serveur PHP / MySQL.
                    </div>
                </div>`;
            return;
        }

        const kpi = (state.bruteforce && state.bruteforce.stats24h)
            ? state.bruteforce.stats24h
            : { total: 0, successes: 0, failures: 0, rateLimits: 0, uniqueFailIps: 0 };

        const page = Math.floor(state.offset / state.limit) + 1;
        const totalPages = Math.max(1, Math.ceil(state.total / state.limit));

        const filterForm = state.view === 'auth'
            ? `
                <div class="adm-grid-3" style="margin-top:10px;">
                    <select class="adm-select" id="admLogEvent">
                        ${AUTH_EVENTS.map(e => `<option value="${api.esc(e.id)}"${state.authFilters.evenement === e.id ? ' selected' : ''}>${api.esc(e.label)}</option>`).join('')}
                    </select>
                    <select class="adm-select" id="admLogSucces">
                        <option value=""${state.authFilters.succes === '' ? ' selected' : ''}>Succès &amp; Échecs</option>
                        <option value="0"${state.authFilters.succes === '0' ? ' selected' : ''}>Échecs uniquement</option>
                        <option value="1"${state.authFilters.succes === '1' ? ' selected' : ''}>Succès uniquement</option>
                    </select>
                    <select class="adm-select" id="admLogSince">
                        <option value="24"${state.authFilters.sinceHours === '24' ? ' selected' : ''}>Dernières 24 heures</option>
                        <option value="168"${state.authFilters.sinceHours === '168' ? ' selected' : ''}>7 derniers jours</option>
                        <option value="720"${state.authFilters.sinceHours === '720' ? ' selected' : ''}>30 derniers jours</option>
                        <option value=""${state.authFilters.sinceHours === '' ? ' selected' : ''}>Tout l'historique</option>
                    </select>
                </div>
                <div class="adm-grid-3" style="margin-top:8px;">
                    <input type="search" class="adm-input" id="admLogIp" name="edu_log_ip_filter" value="${api.esc(state.authFilters.ip)}" placeholder="Filtrer par IP…" autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false" data-lpignore="true" data-1p-ignore="true" data-bwignore="true" data-protonpass-ignore="true" data-form-type="other" readonly onfocus="this.removeAttribute('readonly')" onpointerdown="this.removeAttribute('readonly')">
                    <input type="search" class="adm-input" id="admLogEmail" name="edu_log_account_filter" value="${api.esc(state.authFilters.email)}" placeholder="Filtrer par e-mail…" autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false" data-lpignore="true" data-1p-ignore="true" data-bwignore="true" data-protonpass-ignore="true" data-form-type="other" readonly onfocus="this.removeAttribute('readonly')" onpointerdown="this.removeAttribute('readonly')">
                    <div style="display:flex; gap:6px;">
                        <input type="search" class="adm-input" id="admLogQ" name="edu_log_q_filter" value="${api.esc(state.authFilters.q)}" placeholder="Recherche libre (raison, UA…)" autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false" data-lpignore="true" data-1p-ignore="true" data-bwignore="true" data-protonpass-ignore="true" data-form-type="other" readonly onfocus="this.removeAttribute('readonly')" onpointerdown="this.removeAttribute('readonly')">
                        <button type="button" class="adm-btn" data-log-act="apply_filters">🔎</button>
                    </div>
                </div>`
            : `
                <div class="adm-grid-3" style="margin-top:10px;">
                    <input type="search" class="adm-input" id="admAudActeur" name="edu_aud_actor_filter" value="${api.esc(state.auditFilters.acteur)}" placeholder="Filtrer par admin (e-mail)…" autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false" data-lpignore="true" data-1p-ignore="true" data-bwignore="true" data-protonpass-ignore="true" data-form-type="other" readonly onfocus="this.removeAttribute('readonly')" onpointerdown="this.removeAttribute('readonly')">
                    <input type="search" class="adm-input" id="admAudAction" name="edu_aud_action_filter" value="${api.esc(state.auditFilters.action)}" placeholder="Code action (ex: question_create)…" autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false" data-lpignore="true" data-1p-ignore="true" data-bwignore="true" data-protonpass-ignore="true" data-form-type="other" readonly onfocus="this.removeAttribute('readonly')" onpointerdown="this.removeAttribute('readonly')">
                    <div style="display:flex; gap:6px;">
                        <input type="search" class="adm-input" id="admAudQ" name="edu_aud_q_filter" value="${api.esc(state.auditFilters.q)}" placeholder="Recherche détail / cible…" autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false" data-lpignore="true" data-1p-ignore="true" data-bwignore="true" data-protonpass-ignore="true" data-form-type="other" readonly onfocus="this.removeAttribute('readonly')" onpointerdown="this.removeAttribute('readonly')">
                        <button type="button" class="adm-btn" data-log-act="apply_filters">🔎</button>
                    </div>
                </div>`;

        const tableHtml = state.loading
            ? '<div class="adm-note">Chargement des journaux…</div>'
            : state.items.length === 0
                ? '<div class="adm-note">Aucune entrée de journal ne correspond à ces filtres.</div>'
                : state.view === 'auth'
                    ? `<table class="adm-table">
                        <thead>
                            <tr>
                                <th>Date</th>
                                <th>Événement</th>
                                <th>Statut</th>
                                <th>E-mail / Rôle</th>
                                <th>IP</th>
                                <th>Détail / Compteur</th>
                                <th>Action</th>
                            </tr>
                        </thead>
                        <tbody>
                            ${state.items.map(r => `
                                <tr>
                                    <td style="white-space:nowrap;">${api.esc(api.fmtDate(r.cree_le))}</td>
                                    <td><code>${api.esc(r.evenement)}</code></td>
                                    <td>${r.succes
                                        ? '<span style="color:#7ef0a8; font-weight:700;">✓ OK</span>'
                                        : '<span style="color:#ff8a8a; font-weight:700;">✗ ÉCHEC</span>'}</td>
                                    <td>
                                        <code>${api.esc(r.email_tente || '—')}</code>
                                        ${r.role_cible ? `<br><small>${api.esc(r.role_cible)}</small>` : ''}
                                    </td>
                                    <td><code>${api.esc(r.ip || '—')}</code></td>
                                    <td>
                                        ${api.esc(r.raison || '—')}
                                        ${r.compteur_fenetre ? ` <small>(#${api.esc(r.compteur_fenetre)})</small>` : ''}
                                    </td>
                                    <td>
                                        ${!r.succes && (r.ip || r.email_tente)
                                            ? `<button type="button" class="adm-btn adm-btn-ghost" style="padding:3px 8px; font-size:0.78rem;" data-unblock-ip="${api.esc(r.ip || '')}" data-unblock-key="${api.esc(r.cle_compteur || '')}" data-unblock-email="${api.esc(r.email_tente || '')}">🔓 Débloquer</button>`
                                            : '—'}
                                    </td>
                                </tr>`).join('')}
                        </tbody>
                    </table>`
                    : `<table class="adm-table">
                        <thead>
                            <tr>
                                <th>Date</th>
                                <th>Administrateur</th>
                                <th>Action</th>
                                <th>Cible</th>
                                <th>Détail</th>
                                <th>IP</th>
                            </tr>
                        </thead>
                        <tbody>
                            ${state.items.map(r => `
                                <tr>
                                    <td style="white-space:nowrap;">${api.esc(api.fmtDate(r.cree_le))}</td>
                                    <td><code>${api.esc(r.acteur || '—')}</code></td>
                                    <td><code>${api.esc(r.action || '—')}</code></td>
                                    <td><code>${api.esc(r.cible || '—')}</code></td>
                                    <td>${api.esc(r.detail || '—')}</td>
                                    <td><code>${api.esc(r.ip || '—')}</code></td>
                                </tr>`).join('')}
                        </tbody>
                    </table>`;

        root.innerHTML = `
            <div class="adm-stats">
                <div class="adm-stat"><b>${api.esc(kpi.total)}</b><span>Connexions (24h)</span></div>
                <div class="adm-stat"><b>${api.esc(kpi.successes)}</b><span>Succès (24h)</span></div>
                <div class="adm-stat"><b>${api.esc(kpi.failures)}</b><span>Échecs (24h)</span></div>
                <div class="adm-stat"><b>${api.esc(kpi.rateLimits)}</b><span>Blocages 429</span></div>
                <div class="adm-stat"><b>${api.esc(kpi.uniqueFailIps)}</b><span>IPs en échec</span></div>
            </div>

            ${state.error ? `<div class="adm-note warn" style="margin-top:10px;">⚠️ ${api.esc(state.error)}</div>` : ''}
            ${renderBruteForceAlerts()}

            <div class="adm-card" style="margin-top:12px;">
                <div class="adm-toolbar" style="flex-wrap:wrap; gap:8px;">
                    <div style="display:flex; gap:6px; flex-wrap:wrap;">
                        <button type="button" class="adm-btn ${state.view === 'auth' ? '' : 'adm-btn-ghost'}" data-log-view="auth">🔐 Connexions &amp; Brute-Force</button>
                        <button type="button" class="adm-btn ${state.view === 'audit' ? '' : 'adm-btn-ghost'}" data-log-view="audit">🛡️ Journal d'audit admin</button>
                    </div>
                    <div style="display:flex; gap:6px; flex-wrap:wrap; margin-left:auto;">
                        <button type="button" class="adm-btn adm-btn-ghost" data-log-act="refresh" ${state.loading ? 'disabled' : ''}>🔄 Actualiser</button>
                        <button type="button" class="adm-btn adm-btn-ghost" data-log-act="export_csv" ${state.busy ? 'disabled' : ''}>⬇️ Export CSV</button>
                        <button type="button" class="adm-btn adm-btn-danger" data-log-act="purge" ${state.busy ? 'disabled' : ''}>🧹 Purger &gt; 90 j</button>
                        <button type="button" class="adm-btn adm-btn-danger" data-log-act="retention" ${state.busy ? 'disabled' : ''} title="Applique les durées de conservation réglées dans Réglages du site (journaux, comptes élèves inactifs, messages enseignants)">🗓️ Lancer la purge de conservation…</button>
                    </div>
                </div>

                ${filterForm}

                <div class="adm-table-wrap" style="margin-top:12px;">
                    ${tableHtml}
                </div>

                <div class="adm-toolbar" style="margin-top:10px;">
                    <span class="adm-hint">Page ${page} / ${totalPages} (${api.esc(state.total)} entrée(s))</span>
                    <div style="display:flex; gap:6px; margin-left:auto;">
                        <button type="button" class="adm-btn adm-btn-ghost" data-log-act="prev_page" ${state.offset <= 0 ? 'disabled' : ''}>← Précédent</button>
                        <button type="button" class="adm-btn adm-btn-ghost" data-log-act="next_page" ${(state.offset + state.limit) >= state.total ? 'disabled' : ''}>Suivant →</button>
                    </div>
                </div>
            </div>
        `;

        bindEvents(root);
    }

    function bindEvents(root) {
        root.querySelectorAll('[data-log-view]').forEach(btn => {
            btn.addEventListener('click', () => {
                const next = btn.getAttribute('data-log-view');
                if (next && next !== state.view) {
                    state.view = next;
                    state.offset = 0;
                    loadLogs();
                }
            });
        });
        root.querySelectorAll('[data-log-act]').forEach(btn => {
            btn.addEventListener('click', () => handleAction(btn.getAttribute('data-log-act')));
        });
        root.querySelectorAll('[data-unblock-ip], [data-unblock-email]').forEach(btn => {
            btn.addEventListener('click', () => unblockTarget(
                btn.getAttribute('data-unblock-ip') || '',
                btn.getAttribute('data-unblock-email') || '',
                btn.getAttribute('data-unblock-key') || ''
            ));
        });
        const qInput = document.getElementById(state.view === 'auth' ? 'admLogQ' : 'admAudQ');
        if (qInput) {
            qInput.addEventListener('keydown', ev => {
                if (ev.key === 'Enter') handleAction('apply_filters');
            });
        }
    }

    function activeFilters() {
        const src = state.view === 'auth' ? state.authFilters : state.auditFilters;
        const out = {};
        Object.keys(src).forEach(k => {
            if (src[k] !== '') out[k] = src[k];
        });
        return out;
    }

    async function loadLogs() {
        const api = getApi();
        if (!api.isSqlMode()) {
            render();
            return;
        }
        state.loading = true;
        state.error = '';
        render();
        try {
            const action = state.view === 'auth' ? 'list_auth' : 'list_audit';
            const data = await api.post('logs.php', {
                action,
                filters: activeFilters(),
                limit: state.limit,
                offset: state.offset,
            });
            state.items = Array.isArray(data.items) ? data.items : [];
            state.total = Number(data.total || 0);
            if (data.bruteforce) state.bruteforce = data.bruteforce;
            state.loaded = true;
        } catch (err) {
            state.error = (err && err.message) ? err.message : 'Erreur lors du chargement des journaux.';
        } finally {
            state.loading = false;
            render();
        }
    }

    async function unblockTarget(ip, email, counterKey) {
        const api = getApi();
        const label = [ip ? `IP ${ip}` : '', email ? `compte ${email}` : ''].filter(Boolean).join(' / ');
        if (!label || !confirm(`Lever immédiatement les compteurs anti-brute-force pour ${label} ?`)) return;
        try {
            const res = await api.post('logs.php', {
                action: 'unblock',
                ip: ip || undefined,
                email: email || undefined,
                counterKey: counterKey || undefined,
            });
            api.toast(`Déblocage effectué (${res.cleared || 0} compteur(s) levé(s)) ✔`, 'ok');
            await loadLogs();
        } catch (err) {
            api.toast((err && err.message) || 'Impossible de débloquer cette cible.', 'err');
        }
    }

    async function handleAction(act) {
        const api = getApi();
        if (act === 'refresh') {
            await loadLogs();
            return;
        }
        if (act === 'apply_filters') {
            if (state.view === 'auth') {
                state.authFilters.evenement = (document.getElementById('admLogEvent') || {}).value || '';
                state.authFilters.succes = (document.getElementById('admLogSucces') || {}).value || '';
                state.authFilters.sinceHours = (document.getElementById('admLogSince') || {}).value || '';
                state.authFilters.ip = ((document.getElementById('admLogIp') || {}).value || '').trim();
                state.authFilters.email = ((document.getElementById('admLogEmail') || {}).value || '').trim();
                state.authFilters.q = ((document.getElementById('admLogQ') || {}).value || '').trim();
            } else {
                state.auditFilters.acteur = ((document.getElementById('admAudActeur') || {}).value || '').trim();
                state.auditFilters.action = ((document.getElementById('admAudAction') || {}).value || '').trim();
                state.auditFilters.q = ((document.getElementById('admAudQ') || {}).value || '').trim();
            }
            state.offset = 0;
            await loadLogs();
            return;
        }
        if (act === 'prev_page') {
            state.offset = Math.max(0, state.offset - state.limit);
            await loadLogs();
            return;
        }
        if (act === 'next_page') {
            if (state.offset + state.limit < state.total) {
                state.offset += state.limit;
                await loadLogs();
            }
            return;
        }
        if (act === 'export_csv') {
            state.busy = 'export';
            render();
            try {
                const res = await api.post('logs.php', {
                    action: 'export_csv',
                    kind: state.view,
                    filters: activeFilters(),
                    limit: 1500,
                });
                api.downloadText(res.filename || 'eduquest-logs.csv', res.csv || '', 'text/csv;charset=utf-8');
                api.toast(`Export CSV généré (${res.count || 0} ligne(s)) ✔`, 'ok');
            } catch (err) {
                api.toast((err && err.message) || 'Export CSV impossible.', 'err');
            } finally {
                state.busy = '';
                render();
            }
            return;
        }
        if (act === 'retention') {
            state.busy = 'retention';
            render();
            try {
                const pv = (await api.post('logs.php', { action: 'retention_preview' })).preview || {};
                const lines = [
                    `Journaux de connexion > ${pv.logRetentionDays} j : ${pv.logsConnexion || 0} ligne(s)`,
                    `Journal d'audit > ${pv.logRetentionDays} j : ${pv.logsAudit || 0} ligne(s)`,
                    pv.inactiveStudentPurgeMonths > 0
                        ? `Comptes élèves inactifs depuis ${pv.inactiveStudentPurgeMonths} mois : ${pv.inactiveStudents || 0} compte(s) (suppression définitive)`
                        : 'Comptes élèves inactifs : purge désactivée',
                    pv.teacherMessageRetentionDays > 0
                        ? `Messages enseignants > ${pv.teacherMessageRetentionDays} j : ${pv.teacherMessages || 0} message(s)`
                        : 'Messages enseignants : conservation illimitée',
                ];
                if (!confirm('Aperçu de la purge (les durées se règlent dans Réglages du site) :\n\n' + lines.join('\n') + '\n\nLancer la purge maintenant ? Cette action est définitive.')) return;
                const res = await api.post('logs.php', { action: 'retention_run' });
                const d = res.deleted || {};
                api.toast(`Purge terminée : ${d.logsConnexion || 0} connexion(s), ${d.logsAudit || 0} audit(s), ${d.inactiveStudents || 0} compte(s) élève(s), ${d.teacherMessages || 0} message(s) ✔`, 'ok');
                await loadLogs();
            } catch (err) {
                api.toast((err && err.message) || 'Purge impossible.', 'err');
            } finally {
                state.busy = '';
                render();
            }
            return;
        }
        if (act === 'purge') {
            const rawDays = prompt('Supprimer les journaux plus anciens que combien de jours ? (minimum 7)', '90');
            if (rawDays === null) return;
            const days = Math.max(7, Math.min(3650, parseInt(rawDays, 10) || 90));
            if (!confirm(`Confirmer la purge définitive des journaux de plus de ${days} jours ?`)) return;
            state.busy = 'purge';
            render();
            try {
                const res = await api.post('logs.php', { action: 'purge', days });
                const d = res.deleted || {};
                api.toast(`Purge > ${days} j : ${d.auth || 0} connexion(s) et ${d.audit || 0} audit(s) supprimé(s) ✔`, 'ok');
                await loadLogs();
            } catch (err) {
                api.toast((err && err.message) || 'Purge impossible.', 'err');
            } finally {
                state.busy = '';
                render();
            }
        }
    }

    window.EduAdminLogsPanel = {
        renderShell() {
            return '<div id="admLogsRoot"><div class="adm-card"><div class="adm-note">Chargement des journaux de sécurité…</div></div></div>'
                + (window.EduAdminCspPanel ? window.EduAdminCspPanel.renderShell() : ''); // rapports CSP (lot 8, V-14)
        },
        mount(forceRefresh) {
            render();
            if (window.EduAdminCspPanel) window.EduAdminCspPanel.mount();
            if (!state.loaded || forceRefresh) {
                loadLogs();
            }
        },
    };
})();

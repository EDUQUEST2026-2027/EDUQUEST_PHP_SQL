/* =============================================================================
   JS/ADMIN/ANALYTICS-PANEL.JS — EDUQUEST v3.4.0
   Onglet « Suivi pédagogique & Statistiques » (Admin & Enseignants) :
   - Exploite les vues & agrégats SQL (progression, classement, questions_historique)
   - Filtrable par classe réelle, niveau scolaire, filière et fenêtre d'activité
   - Export CSV sécurisé (UTF-8 BOM, anti-injection de formules)
   ============================================================================= */

(function () {
    'use strict';

    const state = {
        loaded: false,
        loading: false,
        error: '',
        data: null,
        filters: { niveau: '', filiere: '', classeId: '', days: '30' },
    };

    function getApi() { return window.EduAdminApi; }

    function render() {
        const root = document.getElementById('admAnalyticsRoot');
        if (!root) return;
        const api = getApi();

        if (!api.isSqlMode()) {
            root.innerHTML = `<div class="adm-card">
                <h2 style="margin-top:0;">📊 Suivi pédagogique &amp; Statistiques</h2>
                <div class="adm-note warn">Le suivi pédagogique agrégé nécessite le mode <b>🟢 SQL Prioritaire</b> (MySQL actif).</div>
            </div>`;
            return;
        }

        const d = state.data || {};
        const k = d.kpis || {};
        const bySub = Array.isArray(d.bySubject) ? d.bySubject : [];
        const struggling = Array.isArray(d.strugglingStudents) ? d.strugglingStudents : [];
        const inactive = Array.isArray(d.inactiveStudents) ? d.inactiveStudents : [];
        const hardQ = Array.isArray(d.hardQuestions) ? d.hardQuestions : [];
        const classes = Array.isArray(d.classes) ? d.classes : [];
        const levels = (typeof AdminStore !== 'undefined' && AdminStore.getLevels) ? AdminStore.getLevels() : [];
        const filieres = (typeof AdminStore !== 'undefined' && AdminStore.getFilieres) ? AdminStore.getFilieres() : [];
        const f = state.filters;

        root.innerHTML = `
            <div class="adm-card">
                <div class="adm-toolbar">
                    <h2 style="margin:0;">📊 Suivi pédagogique &amp; Statistiques</h2>
                    <div style="display:flex; gap:8px; margin-left:auto; flex-wrap:wrap;">
                        <button type="button" class="adm-btn adm-btn-ghost" data-an-act="export_csv" ${state.loading ? 'disabled' : ''}>⬇ Export CSV résultats</button>
                        <button type="button" class="adm-btn" data-an-act="refresh" ${state.loading ? 'disabled' : ''}>↻ Actualiser</button>
                    </div>
                </div>
                ${state.error ? `<div class="adm-note warn" style="margin-top:10px;">⚠️ ${api.esc(state.error)}</div>` : ''}

                <div class="adm-grid-3" style="margin-top:12px;">
                    <select class="adm-select" id="admAnClasse">
                        <option value="">Toutes les classes réelles</option>
                        ${classes.map(c => `<option value="${api.esc(c.id)}"${String(f.classeId) === String(c.id) ? ' selected' : ''}>🏫 ${api.esc(c.nom)} (${api.esc(c.code_invitation)})</option>`).join('')}
                    </select>
                    <select class="adm-select" id="admAnNiveau">
                        <option value="">Tous niveaux</option>
                        ${levels.map(l => `<option value="${api.esc(l.id)}"${f.niveau === l.id ? ' selected' : ''}>${api.esc(l.label || l.id)}</option>`).join('')}
                    </select>
                    <select class="adm-select" id="admAnFiliere">
                        <option value="">Toutes filières</option>
                        ${filieres.map(fi => `<option value="${api.esc(fi.id)}"${f.filiere === fi.id ? ' selected' : ''}>${api.esc(fi.shortLabel || fi.label || fi.id)}</option>`).join('')}
                    </select>
                </div>

                <div class="adm-stats" style="margin-top:14px;">
                    <div class="adm-stat"><b>${api.esc(k.totalStudents ?? '—')}</b><span>Élèves suivis</span></div>
                    <div class="adm-stat"><b>${api.esc(k.activeStudents ?? '—')}</b><span>Actifs (${api.esc(f.days)}j)</span></div>
                    <div class="adm-stat"><b>${api.esc(k.avgXp ?? '—')}</b><span>XP moyen</span></div>
                    <div class="adm-stat"><b>${api.esc(k.totalCompleted ?? '—')}</b><span>Niveaux réussis</span></div>
                    <div class="adm-stat"><b>${k.avgStars != null ? (k.avgStars + ' / 3 ★') : '—'}</b><span>Moyenne étoiles</span></div>
                </div>
            </div>

            <div class="adm-grid-2" style="margin-top:16px;">
                <div class="adm-card">
                    <h3 style="margin-top:0;">📚 Maîtrise par matière</h3>
                    ${bySub.length === 0
                        ? '<div class="adm-note">Aucune donnée de progression pour ces filtres.</div>'
                        : `<div class="adm-table-wrap"><table class="adm-table">
                            <thead><tr><th>Matière</th><th>Élèves</th><th>Validés</th><th>Moy. ★</th></tr></thead>
                            <tbody>
                                ${bySub.map(s => `<tr>
                                    <td><b>${api.esc(s.matiere)}</b></td>
                                    <td>${api.esc(s.eleves)}</td>
                                    <td>${api.esc(s.niveaux_valides)}</td>
                                    <td><b>${api.esc(s.moyenne_etoiles || '—')} ★</b></td>
                                </tr>`).join('')}
                            </tbody>
                        </table></div>`}
                </div>

                <div class="adm-card">
                    <h3 style="margin-top:0;">⚠️ Élèves à accompagner / inactifs</h3>
                    <p class="adm-hint">Élèves sans progression ou avec moyenne &lt; 1,8★ (${struggling.length}) · Inactifs depuis ${api.esc(f.days)}j (${inactive.length})</p>
                    ${struggling.length === 0 && inactive.length === 0
                        ? '<div class="adm-note ok">Tous les élèves filtrés progressent régulièrement !</div>'
                        : `<div class="adm-table-wrap"><table class="adm-table">
                            <thead><tr><th>Élève</th><th>Classe</th><th>Niv. validés</th><th>Moy. ★ / XP</th></tr></thead>
                            <tbody>
                                ${struggling.slice(0, 12).map(u => `<tr>
                                    <td><b>${api.esc(u.username)}</b>${u.email ? `<br><small>${api.esc(u.email)}</small>` : ''}</td>
                                    <td>${api.esc(u.niveau)}</td>
                                    <td>${api.esc(u.done)}</td>
                                    <td>${u.done > 0 ? (api.esc(u.avgStars) + ' ★') : '0 niv.'} · ${api.esc(u.xp)} XP</td>
                                </tr>`).join('')}
                            </tbody>
                        </table></div>`}
                </div>
            </div>

            <div class="adm-card" style="margin-top:16px;">
                <h3 style="margin-top:0;">🔥 Questions SQL les plus ratées</h3>
                ${hardQ.length === 0
                    ? '<div class="adm-note">Pas encore assez de tentatives enregistrées dans <code>questions_historique</code> (minimum 2 réponses par question).</div>'
                    : `<div class="adm-table-wrap"><table class="adm-table">
                        <thead><tr><th>#</th><th>Matière / Niv.</th><th>Énoncé</th><th>Tentatives</th><th>Réussite</th></tr></thead>
                        <tbody>
                            ${hardQ.map(q => `<tr>
                                <td>${api.esc(q.id)}</td>
                                <td><b>${api.esc(q.matiere)}</b><br><small>${api.esc(q.level)}</small></td>
                                <td style="max-width:340px;">${api.esc(String(q.enonce || '').slice(0, 140))}</td>
                                <td>${api.esc(q.tentatives)}</td>
                                <td><b style="color:${Number(q.taux_reussite) < 50 ? '#ff8a8a' : '#ffd17c'};">${api.esc(q.taux_reussite)}%</b></td>
                            </tr>`).join('')}
                        </tbody>
                    </table></div>`}
            </div>
        `;

        ['admAnClasse', 'admAnNiveau', 'admAnFiliere'].forEach(id => {
            const el = document.getElementById(id);
            if (el) el.addEventListener('change', () => { readFilters(); loadSummary(); });
        });
        root.querySelectorAll('[data-an-act]').forEach(btn => {
            btn.addEventListener('click', () => handleAction(btn.getAttribute('data-an-act')));
        });
    }

    function readFilters() {
        state.filters.classeId = (document.getElementById('admAnClasse') || {}).value || '';
        state.filters.niveau = (document.getElementById('admAnNiveau') || {}).value || '';
        state.filters.filiere = (document.getElementById('admAnFiliere') || {}).value || '';
    }

    async function loadSummary() {
        const api = getApi();
        if (!api.isSqlMode()) { render(); return; }
        state.loading = true;
        state.error = '';
        render();
        try {
            state.data = await api.post('analytics.php', {
                action: 'summary',
                niveau: state.filters.niveau,
                filiere: state.filters.filiere,
                classeId: state.filters.classeId ? parseInt(state.filters.classeId, 10) : 0,
                days: parseInt(state.filters.days, 10) || 30,
            });
            state.loaded = true;
        } catch (err) {
            state.error = (err && err.message) || 'Impossible de charger les statistiques.';
        } finally {
            state.loading = false;
            render();
        }
    }

    async function handleAction(act) {
        const api = getApi();
        if (act === 'refresh') { readFilters(); await loadSummary(); return; }
        if (act === 'export_csv') {
            readFilters();
            try {
                const res = await api.post('analytics.php', {
                    action: 'export_csv',
                    niveau: state.filters.niveau,
                    filiere: state.filters.filiere,
                    classeId: state.filters.classeId ? parseInt(state.filters.classeId, 10) : 0,
                });
                api.downloadText(res.filename || 'eduquest-suivi.csv', res.csv || '', 'text/csv;charset=utf-8');
                api.toast(`Export CSV téléchargé (${res.count || 0} élèves) ✔`, 'ok');
            } catch (err) {
                api.toast((err && err.message) || 'Export CSV impossible.', 'err');
            }
        }
    }

    window.EduAdminAnalyticsPanel = {
        renderShell() {
            return '<div id="admAnalyticsRoot"><div class="adm-card"><div class="adm-note">Chargement des statistiques pédagogiques…</div></div></div>';
        },
        mount(forceRefresh) {
            render();
            if (!state.loaded || forceRefresh) loadSummary();
        },
    };
})();

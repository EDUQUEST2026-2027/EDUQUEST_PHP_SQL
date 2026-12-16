/* =============================================================================
   JS/PROF/CLASS-DETAIL-VIEW.JS — EDUQUEST v3.2.0
   Tableau de bord détaillé d'une classe :
   - KPIs, ajout manuel d'élève par e-mail, passage d'année en 1 clic, export CSV
   - Onglet 1 : Liste des élèves, alertes & accès direct à la Fiche Élève
   - Onglet 2 : Matrice visuelle Élèves × Matières (code couleur de maîtrise)
   - Onglet 3 : Questions SQL les plus ratées par la classe
   ============================================================================= */
(function () {
    'use strict';

    const api = window.EduProfApi;
    const state = {
        classeId: 0,
        loading: false,
        error: '',
        data: null,
        subTab: 'students', // 'students' | 'matrix' | 'hard_questions'
        search: '',
        statusFilter: 'all', // 'all' | 'struggling' | 'attention'
    };

    async function load(classeId) {
        state.classeId = Number(classeId) || 0;
        if (!state.classeId) return;
        state.loading = true;
        state.error = '';
        if (window.PROF) window.PROF.rerender();
        try {
            state.data = await api.post('teacher.php', {
                action: 'class_dashboard',
                classeId: state.classeId,
            });
        } catch (err) {
            state.error = (err && err.message) || 'Impossible de charger cette classe.';
            state.data = null;
        } finally {
            state.loading = false;
            if (window.PROF) window.PROF.rerender();
        }
    }

    function renderStudentsTab(d, cls) {
        const members = Array.isArray(d.members) ? d.members : [];
        const q = state.search.trim().toLowerCase();
        const filtered = members.filter(function (m) {
            if (state.statusFilter === 'struggling' && m.status !== 'struggling') return false;
            if (state.statusFilter === 'attention' && m.status === 'ok') return false;
            if (!q) return true;
            return (m.username + ' ' + m.email + ' ' + (m.niveau || '')).toLowerCase().includes(q);
        });

        return '<div class="prf-toolbar">'
            + '<div style="display:flex; gap:6px; flex-wrap:wrap;">'
            + '<button type="button" class="prf-subtab' + (state.statusFilter === 'all' ? ' is-active' : '') + '" data-cd-filt="all">Tous (' + members.length + ')</button>'
            + '<button type="button" class="prf-subtab' + (state.statusFilter === 'attention' ? ' is-active' : '') + '" data-cd-filt="attention">À suivre / aider</button>'
            + '<button type="button" class="prf-subtab' + (state.statusFilter === 'struggling' ? ' is-active' : '') + '" data-cd-filt="struggling">En difficulté</button>'
            + '</div>'
            + '<div class="prf-right" style="min-width:230px;">'
            + '<input ' + api.searchAttrs('prfCdSearch', '🔍 Rechercher un élève…', state.search) + '>'
            + '</div></div>'

            + (members.length === 0
                ? '<div class="prf-note">Aucun élève inscrit pour le moment. Partagez le code <b>' + api.esc(cls.code_invitation) + '</b> ou ajoutez un élève ci-dessous.</div>'
                : (filtered.length === 0
                    ? '<div class="prf-note">Aucun élève ne correspond à ce filtre.</div>'
                    : '<div class="prf-table-wrap"><table class="prf-table">'
                      + '<thead><tr><th>Élève</th><th>Niveau / Filière</th><th>Progression</th><th>Moy. ★</th><th>XP / Série</th><th>Dernière cnx</th><th>Suivi</th><th>Actions</th></tr></thead><tbody>'
                      + filtered.map(function (m) {
                          const mid = Number(m.id);
                          return '<tr class="prf-row-click" data-cd-student="' + mid + '">'
                              + '<td><b>' + api.esc(m.username) + '</b><br><small class="prf-hint">' + api.esc(m.email) + '</small></td>'
                              + '<td>' + api.esc(api.levelLabel(m.niveau)) + (m.filiere ? '<br><small class="prf-hint">' + api.esc(api.filiereLabel(m.filiere)) + '</small>' : '') + '</td>'
                              + '<td><b>' + api.esc(m.completedLevels) + '</b> niv.<br><small class="prf-hint">' + api.esc(m.perfectLevels) + ' parfait(s) 3★</small></td>'
                              + '<td><b>' + (m.completedLevels > 0 ? (api.esc(m.avgStars) + ' ★') : '—') + '</b></td>'
                              + '<td>' + api.esc(m.xp) + ' XP' + (m.streak > 0 ? '<br><small class="prf-hint">🔥 ' + api.esc(m.streak) + ' j</small>' : '') + '</td>'
                              + '<td><small>' + api.esc(api.fmtDate(m.lastLogin)) + '</small></td>'
                              + '<td>' + api.statusBadgeHtml(m.status, m.reasons) + '</td>'
                              + '<td style="white-space:nowrap;">'
                              + '<button type="button" class="prf-btn prf-btn-cyan prf-btn-sm" data-cd-open-stu="' + mid + '" title="Ouvrir la fiche élève">📊 Fiche</button> '
                              + '<button type="button" class="prf-btn prf-btn-sm" data-cd-help-stu="' + mid + '" title="Aider cet élève">🤝</button> '
                              + '<button type="button" class="prf-btn prf-btn-danger prf-btn-sm" data-cd-rm-stu="' + mid + '" title="Retirer de la classe">✕</button>'
                              + '</td></tr>';
                      }).join('')
                      + '</tbody></table></div>'))

            + '<form id="prfAddStudentForm" class="prf-toolbar" style="margin-top:14px; padding-top:12px; border-top:1px solid var(--border);">'
            + '<strong style="font-size:0.92rem;">➕ Ajouter un élève existant :</strong>'
            + '<input class="prf-input" type="email" id="prfAddStuEmail" placeholder="email.eleve@exemple.fr" style="max-width:260px;" required>'
            + '<label class="prf-hint" style="display:inline-flex; align-items:center; gap:5px; cursor:pointer;">'
            + '<input type="checkbox" id="prfAddStuAlign" checked> Aligner son niveau/filière sur la classe</label>'
            + '<button type="submit" class="prf-btn prf-btn-ok prf-btn-sm">+ Ajouter à la classe</button>'
            + '</form>';
    }

    function renderMatrixTab(d) {
        const members = Array.isArray(d.members) ? d.members : [];
        const subjects = Array.isArray(d.subjects) ? d.subjects : [];
        const matrix = (d.matrix && typeof d.matrix === 'object') ? d.matrix : {};

        if (!members.length) {
            return '<div class="prf-note">Ajoutez d\'abord des élèves à la classe pour visualiser la matrice de maîtrise.</div>';
        }
        if (!subjects.length) {
            return '<div class="prf-note">Aucun niveau n\'a encore été complété par les élèves de cette classe.</div>';
        }

        return '<p class="prf-hint" style="margin-bottom:10px;">Chaque case indique le <b>nombre de niveaux validés</b> et la <b>moyenne d\'étoiles</b> : <span class="prf-pill ok">≥ 2,4 ★ Maîtrisé</span> <span class="prf-pill attention">1,8 – 2,3 ★ En cours</span> <span class="prf-pill struggling">&lt; 1,8 ★ À consolider</span>. Cliquez sur une ligne pour ouvrir la fiche élève.</p>'
            + '<div class="prf-table-wrap"><table class="prf-table">'
            + '<thead><tr><th>Élève</th>'
            + subjects.map(function (s) {
                return '<th style="text-align:center;">' + (s.isMain ? '⭐ ' : '') + api.esc(api.subjectLabel(s.matiere))
                    + '<br><small style="font-weight:400; text-transform:none; color:var(--muted);">' + api.esc(s.avgStars || '—') + ' ★</small></th>';
            }).join('')
            + '</tr></thead><tbody>'
            + members.map(function (m) {
                const row = matrix[m.id] || {};
                return '<tr class="prf-row-click" data-cd-student="' + Number(m.id) + '">'
                    + '<td><b>' + api.esc(m.username) + '</b></td>'
                    + subjects.map(function (s) {
                        const cell = row[s.matiere];
                        if (!cell || !cell.completed) {
                            return '<td style="text-align:center;"><span class="prf-mcell is-empty">—</span></td>';
                        }
                        const avg = Number(cell.avgStars || 0);
                        const tone = avg >= 2.4 ? 'is-high' : (avg >= 1.8 ? 'is-mid' : 'is-low');
                        return '<td style="text-align:center;"><span class="prf-mcell ' + tone + '">'
                            + '<b>' + api.esc(cell.completed) + ' niv.</b>'
                            + '<span>' + api.esc(avg) + ' ★</span>'
                            + '</span></td>';
                    }).join('')
                    + '</tr>';
            }).join('')
            + '</tbody></table></div>';
    }

    function renderHardQuestionsTab(d) {
        const list = Array.isArray(d.hardQuestions) ? d.hardQuestions : [];
        if (!list.length) {
            return '<div class="prf-note">Pas encore assez de réponses enregistrées pour identifier des questions bloquantes (minimum 2 tentatives sur une même question de la banque SQL).</div>';
        }
        return '<p class="prf-hint" style="margin-bottom:10px;">Questions de la banque SQL ayant le plus faible taux de réussite parmi les élèves de cette classe — idéal pour cibler un rappel en début de cours.</p>'
            + '<div class="prf-table-wrap"><table class="prf-table">'
            + '<thead><tr><th>Matière / Chapitre</th><th>Énoncé</th><th>Tentatives</th><th>Taux réussite</th></tr></thead><tbody>'
            + list.map(function (q) {
                const rate = Number(q.taux_reussite || 0);
                const pillTone = rate < 45 ? 'struggling' : (rate < 70 ? 'attention' : 'ok');
                return '<tr>'
                    + '<td><b>' + api.esc(api.subjectLabel(q.matiere)) + '</b><br><small class="prf-hint">' + api.esc(api.levelLabel(q.level)) + (q.chapitre ? ' · ' + api.esc(q.chapitre) : '') + '</small></td>'
                    + '<td style="max-width:440px;">' + api.esc(q.enonce) + '</td>'
                    + '<td>' + api.esc(q.tentatives) + '</td>'
                    + '<td><span class="prf-pill ' + pillTone + '">' + api.esc(rate) + ' %</span></td>'
                    + '</tr>';
            }).join('')
            + '</tbody></table></div>';
    }

    function render() {
        if (state.loading && !state.data) {
            return '<div class="prf-card"><div class="prf-note">Chargement du suivi de la classe…</div></div>';
        }
        if (state.error) {
            return '<div class="prf-card">'
                + '<button type="button" class="prf-btn prf-btn-ghost prf-btn-sm" onclick="PROF.go(\'classes\')">← Retour aux classes</button>'
                + '<div class="prf-note warn" style="margin-top:12px;">⚠️ ' + api.esc(state.error) + '</div></div>';
        }
        if (!state.data || !state.data.classe) {
            return '<div class="prf-card"><div class="prf-note">Sélectionnez une classe.</div></div>';
        }

        const d = state.data;
        const cls = d.classe;
        const k = d.kpis || {};
        const levels = api.getLevels();

        let subBody = '';
        if (state.subTab === 'matrix') subBody = renderMatrixTab(d);
        else if (state.subTab === 'hard_questions') subBody = renderHardQuestionsTab(d);
        else subBody = renderStudentsTab(d, cls);

        return '<div class="prf-card">'
            + '<div class="prf-toolbar">'
            + '<button type="button" class="prf-btn prf-btn-ghost prf-btn-sm" onclick="PROF.go(\'classes\')">← Mes classes</button>'
            + '<div><h2 style="margin:0;">🏫 ' + api.esc(cls.nom) + '</h2>'
            + '<div class="prf-hint">' + api.esc(api.levelLabel(cls.niveau_defaut))
            + (cls.filiere_defaut ? ' · ' + api.esc(api.filiereLabel(cls.filiere_defaut)) : '')
            + (cls.matiere_principale ? ' · <b>' + api.esc(api.subjectLabel(cls.matiere_principale)) + '</b>' : '')
            + (cls.annee_scolaire ? ' · ' + api.esc(cls.annee_scolaire) : '')
            + '</div></div>'
            + '<div class="prf-right" style="display:flex; gap:8px; flex-wrap:wrap; align-items:center;">'
            + '<span class="prf-code-box">' + api.esc(cls.code_invitation) + '</span>'
            + (!cls.archivee ? '<button type="button" class="prf-btn prf-btn-cyan prf-btn-sm" id="prfCdProjectBtn">📽 Projeter code &amp; QR</button>' : '')
            + '<button type="button" class="prf-btn prf-btn-ghost prf-btn-sm" id="prfCdCsvBtn">⬇ Export CSV</button>'
            + '<button type="button" class="prf-btn prf-btn-ghost prf-btn-sm" id="prfCdRefreshBtn">↻</button>'
            + '</div></div>'

            + '<div class="prf-kpis" style="margin-top:10px;">'
            + '<div class="prf-kpi"><b>' + api.esc(k.totalStudents ?? 0) + '</b><span>Élèves inscrits</span></div>'
            + '<div class="prf-kpi is-ok"><b>' + api.esc(k.active7d ?? 0) + '</b><span>Actifs (7 jours)</span></div>'
            + '<div class="prf-kpi"><b>' + api.esc(k.avgXp ?? 0) + '</b><span>XP moyen</span></div>'
            + '<div class="prf-kpi"><b>' + api.esc(k.totalCompleted ?? 0) + '</b><span>Niveaux réussis</span></div>'
            + '<div class="prf-kpi"><b>' + (k.avgStars ? (api.esc(k.avgStars) + ' ★') : '—') + '</b><span>Moyenne ★</span></div>'
            + '<div class="prf-kpi ' + ((k.strugglingCount || 0) > 0 ? 'is-alert' : '') + '"><b>' + api.esc(k.strugglingCount ?? 0) + '</b><span>En difficulté</span></div>'
            + '</div>'

            + '<div class="prf-toolbar" style="margin-top:14px; padding-top:12px; border-top:1px solid var(--border);">'
            + '<span class="prf-hint">🎓 Fin d\'année scolaire :</span>'
            + '<select class="prf-select" id="prfCdPromoteTo" style="width:auto; min-width:190px;">'
            + levels.map(function (l) {
                return '<option value="' + api.esc(l.id) + '"' + (cls.niveau_defaut === l.id ? ' selected' : '') + '>Promouvoir vers : ' + api.esc(l.label || l.id) + '</option>';
            }).join('')
            + '</select>'
            + '<button type="button" class="prf-btn prf-btn-ghost prf-btn-sm" id="prfCdPromoteBtn">Promouvoir toute la classe</button>'
            + '</div>'
            + '</div>'

            + '<div class="prf-card">'
            + '<div class="prf-subtabs">'
            + '<button type="button" class="prf-subtab' + (state.subTab === 'students' ? ' is-active' : '') + '" data-cd-tab="students">👥 Élèves &amp; Alertes (' + (d.members ? d.members.length : 0) + ')</button>'
            + '<button type="button" class="prf-subtab' + (state.subTab === 'matrix' ? ' is-active' : '') + '" data-cd-tab="matrix">🧩 Matrice Élèves × Matières</button>'
            + '<button type="button" class="prf-subtab' + (state.subTab === 'hard_questions' ? ' is-active' : '') + '" data-cd-tab="hard_questions">🔥 Questions ratées (' + (d.hardQuestions ? d.hardQuestions.length : 0) + ')</button>'
            + '</div>'
            + subBody
            + '</div>';
    }

    function bind() {
        const root = document.getElementById('prfContent');
        if (!root || !state.data) return;

        const projBtn = document.getElementById('prfCdProjectBtn');
        if (projBtn && window.EduProfClassesView) {
            projBtn.addEventListener('click', function () {
                window.EduProfClassesView.showProjectionModal(state.data.classe);
            });
        }

        const refBtn = document.getElementById('prfCdRefreshBtn');
        if (refBtn) refBtn.addEventListener('click', function () { load(state.classeId); });

        const csvBtn = document.getElementById('prfCdCsvBtn');
        if (csvBtn) {
            csvBtn.addEventListener('click', async function () {
                try {
                    const res = await api.post('teacher.php', { action: 'export_class_csv', classeId: state.classeId });
                    api.downloadText(res.filename, res.csv, 'text/csv;charset=utf-8');
                    api.toast('Export CSV téléchargé (' + (res.count || 0) + ' élèves) ✔', 'ok');
                } catch (err) {
                    api.toast((err && err.message) || 'Export CSV impossible.', 'err');
                }
            });
        }

        const promBtn = document.getElementById('prfCdPromoteBtn');
        if (promBtn) {
            promBtn.addEventListener('click', async function () {
                const toNiveau = (document.getElementById('prfCdPromoteTo') || {}).value || '';
                if (!toNiveau) return;
                if (!confirm('Passer tous les élèves de cette classe au niveau « ' + api.levelLabel(toNiveau) + ' » ?')) return;
                try {
                    const res = await api.post('members.php', { action: 'promote_batch', classeId: state.classeId, toNiveau: toNiveau });
                    api.toast((res.promoted || 0) + ' élève(s) promu(s) vers ' + api.levelLabel(toNiveau) + ' ✔', 'ok');
                    await load(state.classeId);
                } catch (err) {
                    api.toast((err && err.message) || 'Promotion impossible.', 'err');
                }
            });
        }

        root.querySelectorAll('[data-cd-tab]').forEach(function (b) {
            b.addEventListener('click', function () {
                state.subTab = b.getAttribute('data-cd-tab');
                window.PROF.rerender();
            });
        });

        root.querySelectorAll('[data-cd-filt]').forEach(function (b) {
            b.addEventListener('click', function () {
                state.statusFilter = b.getAttribute('data-cd-filt');
                window.PROF.rerender();
            });
        });

        const searchEl = document.getElementById('prfCdSearch');
        if (searchEl) {
            searchEl.addEventListener('input', function () {
                state.search = searchEl.value;
                window.PROF.rerender();
                const again = document.getElementById('prfCdSearch');
                if (again) {
                    again.focus();
                    again.setSelectionRange(again.value.length, again.value.length);
                }
            });
        }

        root.querySelectorAll('[data-cd-student]').forEach(function (row) {
            row.addEventListener('click', function () {
                window.PROF.openStudent(Number(row.getAttribute('data-cd-student')), 'progress', state.classeId);
            });
        });

        root.querySelectorAll('[data-cd-open-stu]').forEach(function (b) {
            b.addEventListener('click', function (e) {
                e.stopPropagation();
                window.PROF.openStudent(Number(b.getAttribute('data-cd-open-stu')), 'progress', state.classeId);
            });
        });

        root.querySelectorAll('[data-cd-help-stu]').forEach(function (b) {
            b.addEventListener('click', function (e) {
                e.stopPropagation();
                window.PROF.openStudent(Number(b.getAttribute('data-cd-help-stu')), 'help', state.classeId);
            });
        });

        root.querySelectorAll('[data-cd-rm-stu]').forEach(function (b) {
            b.addEventListener('click', async function (e) {
                e.stopPropagation();
                const jid = Number(b.getAttribute('data-cd-rm-stu'));
                if (!confirm('Retirer cet élève de la classe ? (Son compte et sa progression sont conservés.)')) return;
                try {
                    await api.post('classes.php', { action: 'remove_member', classeId: state.classeId, joueurId: jid });
                    api.toast('Élève retiré de la classe ✔', 'ok');
                    await load(state.classeId);
                    await window.PROF.reloadOverview();
                } catch (err) {
                    api.toast((err && err.message) || 'Retrait impossible.', 'err');
                }
            });
        });

        const addForm = document.getElementById('prfAddStudentForm');
        if (addForm) {
            addForm.addEventListener('submit', async function (e) {
                e.preventDefault();
                const email = String((document.getElementById('prfAddStuEmail') || {}).value || '').trim();
                const alignLevel = Boolean((document.getElementById('prfAddStuAlign') || {}).checked);
                if (!email) return;
                try {
                    const res = await api.post('classes.php', {
                        action: 'add_member',
                        classeId: state.classeId,
                        email: email,
                        alignLevel: alignLevel,
                    });
                    api.toast('Élève ajouté : ' + ((res.member && res.member.username) || email) + ' ✔', 'ok');
                    await load(state.classeId);
                    await window.PROF.reloadOverview();
                } catch (err) {
                    api.toast((err && err.message) || 'Ajout impossible.', 'err');
                }
            });
        }
    }

    window.EduProfClassDetailView = {
        load: load,
        render: render,
        bind: bind,
        reloadCurrent: function () {
            if (state.classeId) return load(state.classeId);
        },
    };
})();

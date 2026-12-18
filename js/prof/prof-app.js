/* =============================================================================
   JS/PROF/PROF-APP.JS — EDUQUEST v3.4.0
   Coquille principale de l'Espace Enseignant (prof.php) :
   - Authentification dédiée enseignant / déverrouillage superviseur admin
   - Navigation latérale : Vue d'ensemble, Mes classes, Élèves à aider,
     Missions & Devoirs, Annonces & Messages, Questions & Cours
   - Raccourci « Console Admin » (admin.php) affiché aux seuls administrateurs
   - Ouverture directe via `prof.php?classe=<id>` ou `prof.php?tab=<onglet>`
   ============================================================================= */
(function () {
    'use strict';

    const api = window.EduProfApi;
    const state = {
        tab: 'overview',      // 'overview' | 'classes' | 'class_detail' | 'alerts'
        selectedClassId: 0,
        overview: null,
        loading: false,
        error: '',
        navOpen: false,
        alertSearch: '',
    };

    function currentUser() {
        if (window.EduSync && window.EduSync.user) return window.EduSync.user;
        if (typeof DB !== 'undefined' && DB.getCurrentUser) return DB.getCurrentUser();
        return null;
    }

    function isStaffAuthorized(u) {
        if (!u) return false;
        if (u.role === 'enseignant') return true;
        if (u.role === 'admin') {
            return Boolean(!window.EduSync || window.EduSync.adminPanelUnlocked);
        }
        return false;
    }

    function updateModePill() {
        const pill = document.getElementById('prfModePill');
        if (!pill) return;
        if (api.isSqlMode()) {
            pill.textContent = '🟢 SQL Actif';
            pill.className = 'prf-mode-pill';
        } else {
            pill.textContent = '🟠 Mode secours (SQL requis)';
            pill.className = 'prf-mode-pill is-warn';
        }
    }

    function renderLoginGate(user) {
        const root = document.getElementById('prfApp');
        if (!root) return;
        const burger = document.getElementById('prfBurgerBtn');
        if (burger) burger.hidden = true;

        const isLockedAdmin = Boolean(user && user.role === 'admin' && window.EduSync && !window.EduSync.adminPanelUnlocked);
        const isStudent = Boolean(user && user.role === 'eleve');

        root.innerHTML = '<div class="prf-gate"><div class="prf-card prf-card-gold">'
            + '<h2 style="font-family:\'Cinzel\',serif; color:var(--gold-soft); margin-bottom:6px;">🎓 Espace Enseignant</h2>'
            + '<p class="prf-hint" style="margin-bottom:14px;">'
            + (isLockedAdmin
                ? 'Votre session administrateur est active : confirmez votre mot de passe (et PIN si activé) pour ouvrir la vue superviseur.'
                : 'Connectez-vous avec votre compte enseignant pour gérer vos classes et accompagner vos élèves.')
            + '</p>'
            + (isStudent
                ? '<div class="prf-note warn" style="margin-bottom:12px;">Vous êtes connecté avec le compte élève <b>' + api.esc(user.username) + '</b>. Connectez-vous avec un compte <b>enseignant</b>.</div>'
                : '')
            + (!api.isSqlMode()
                ? '<div class="prf-note warn" style="margin-bottom:12px;">La gestion des classes et le suivi des élèves nécessitent une base MySQL active.</div>'
                : '')
            + '<form id="prfLoginForm" style="display:flex; flex-direction:column; gap:11px;">'
            + (!isLockedAdmin
                ? '<div class="prf-field"><label for="prfLoginEmail">Adresse e-mail enseignant</label>'
                  + '<input class="prf-input" type="email" id="prfLoginEmail" autocomplete="username" required placeholder="professeur@etablissement.fr"></div>'
                : '')
            + '<div class="prf-field"><label for="prfLoginPw">Mot de passe</label>'
            + '<input class="prf-input" type="password" id="prfLoginPw" autocomplete="current-password" required placeholder="••••••••"></div>'
            + (isLockedAdmin
                ? '<div class="prf-field"><label for="prfLoginPin">Code PIN admin (si activé)</label>'
                  + '<input class="prf-input" type="password" id="prfLoginPin" autocomplete="one-time-code" placeholder="Optionnel"></div>'
                : '')
            + '<div class="prf-error" id="prfLoginErr" role="alert"></div>'
            + '<div style="display:flex; gap:8px; flex-wrap:wrap;">'
            + '<button type="submit" class="prf-btn" id="prfLoginBtn">' + (isLockedAdmin ? '🔓 Déverrouiller' : 'Se connecter') + '</button>'
            + (user ? '<button type="button" class="prf-btn prf-btn-ghost" id="prfLogoutGateBtn">Changer de compte</button>' : '')
            + '</div>'
            + '</form></div></div>';

        const logoutBtn = document.getElementById('prfLogoutGateBtn');
        if (logoutBtn) {
            logoutBtn.addEventListener('click', async function () {
                if (typeof DB !== 'undefined' && DB.logout) await DB.logout();
                window.location.reload();
            });
        }

        const form = document.getElementById('prfLoginForm');
        if (form) {
            form.addEventListener('submit', async function (e) {
                e.preventDefault();
                const errEl = document.getElementById('prfLoginErr');
                const btn = document.getElementById('prfLoginBtn');
                if (errEl) errEl.textContent = '';
                if (btn) btn.disabled = true;
                try {
                    const pw = (document.getElementById('prfLoginPw') || {}).value || '';
                    if (isLockedAdmin && typeof DB !== 'undefined' && DB.unlockAdminPanel) {
                        const pin = (document.getElementById('prfLoginPin') || {}).value || '';
                        const res = await DB.unlockAdminPanel(pw, pin);
                        if (!res || !res.ok) {
                            if (errEl) errEl.textContent = (res && res.error) || 'Déverrouillage refusé.';
                            return;
                        }
                    } else {
                        const email = String((document.getElementById('prfLoginEmail') || {}).value || '').trim();
                        const res = await DB.login(email, pw);
                        if (!res || !res.ok) {
                            if (errEl) errEl.textContent = (res && res.error) || 'Identifiants incorrects.';
                            return;
                        }
                        const logged = currentUser();
                        if (!logged || (logged.role !== 'enseignant' && logged.role !== 'admin')) {
                            if (errEl) errEl.textContent = 'Ce compte n\'a pas le rôle enseignant. Demandez à l\'administrateur d\'attribuer le rôle « Enseignant ».';
                            return;
                        }
                        if (logged.role === 'admin' && typeof DB.unlockAdminPanel === 'function') {
                            await DB.unlockAdminPanel(pw, '');
                        }
                    }
                    await loadOverview();
                } catch (err) {
                    if (errEl) errEl.textContent = (err && err.message) || 'Connexion impossible.';
                } finally {
                    if (btn) btn.disabled = false;
                }
            });
        }
    }

    function renderOverviewBody() {
        const d = state.overview || {};
        const k = d.kpis || {};
        const classes = Array.isArray(d.classes) ? d.classes.filter(function (c) { return !c.archivee; }) : [];
        const alerts = Array.isArray(d.alerts) ? d.alerts : [];
        const user = currentUser() || {};

        return '<div class="prf-hero">'
            + '<div>'
            + '<h2>Bonjour ' + api.esc(user.username || 'Professeur') + ' 👋</h2>'
            + '<p>Suivez l\'avancement de vos classes, repérez les élèves qui décrochent et aidez-les en un clic.</p>'
            + '</div>'
            + '<div style="display:flex; gap:8px; flex-wrap:wrap;">'
            + '<button type="button" class="prf-btn prf-btn-cyan" data-on-click="PROF.go(\'classes\', { openCreate: true })">+ Nouvelle classe</button>'
            + '<button type="button" class="prf-btn" data-on-click="PROF.go(\'assignments\', { openCreate: true })">🎯 + Mission</button>'
            + '<button type="button" class="prf-btn prf-btn-ghost" data-on-click="PROF.go(\'messages\', { openCompose: true })">💬 + Annonce</button>'
            + '<button type="button" class="prf-btn prf-btn-ghost" data-on-click="PROF.refresh()">↻ Actualiser</button>'
            + '</div></div>'

            + (state.error ? '<div class="prf-note warn">⚠️ ' + api.esc(state.error) + '</div>' : '')
            + policyNoteHtml()

            + '<div class="prf-kpis">'
            + '<div class="prf-kpi"><b>' + api.esc(k.activeClasses ?? 0) + '</b><span>Classes actives</span></div>'
            + '<div class="prf-kpi"><b>' + api.esc(k.totalStudents ?? 0) + '</b><span>Élèves suivis</span></div>'
            + '<div class="prf-kpi is-ok"><b>' + api.esc(k.activeStudents7d ?? 0) + '</b><span>Actifs (7 jours)</span></div>'
            + '<div class="prf-kpi"><b>' + api.esc(k.totalCompleted ?? 0) + '</b><span>Niveaux réussis</span></div>'
            + '<div class="prf-kpi"><b>' + (k.avgStars ? (api.esc(k.avgStars) + ' ★') : '—') + '</b><span>Moyenne étoiles</span></div>'
            + '<div class="prf-kpi ' + ((k.alertsCount || 0) > 0 ? 'is-alert' : '') + '"><b>' + api.esc(k.alertsCount ?? 0) + '</b><span>Élèves à suivre</span></div>'
            + '</div>'

            + '<div class="prf-grid-2">'
            + '<div class="prf-card">'
            + '<div class="prf-toolbar"><h3 style="margin:0;">🏫 Mes classes actives</h3>'
            + '<button type="button" class="prf-btn prf-btn-ghost prf-btn-sm prf-right" data-on-click="PROF.go(\'classes\')">Gérer toutes →</button></div>'
            + (classes.length === 0
                ? '<div class="prf-note">Vous n\'avez pas encore créé de classe. Cliquez sur <b>+ Nouvelle classe</b> pour générer votre premier code d\'invitation.</div>'
                : '<div style="display:flex; flex-direction:column; gap:9px;">'
                  + classes.slice(0, 6).map(function (c) {
                      return '<div class="prf-class-card" style="padding:12px 14px;">'
                          + '<div class="prf-class-head">'
                          + '<div><div class="prf-class-title">' + api.esc(c.nom) + '</div>'
                          + '<div class="prf-hint">' + api.esc(api.levelLabel(c.niveau_defaut))
                          + (c.filiere_defaut ? ' · ' + api.esc(api.filiereLabel(c.filiere_defaut)) : '')
                          + (c.matiere_principale ? ' · ' + api.esc(api.subjectLabel(c.matiere_principale)) : '')
                          + '</div></div>'
                          + '<span class="prf-code-box">' + api.esc(c.code_invitation) + '</span>'
                          + '</div>'
                          + '<div style="display:flex; align-items:center; justify-content:space-between; gap:8px;">'
                          + '<span class="prf-hint">👥 <b>' + api.esc(c.nb_eleves || 0) + '</b> élève(s)</span>'
                          + '<div style="display:flex; gap:6px;">'
                          + '<button type="button" class="prf-btn prf-btn-ghost prf-btn-sm" data-on-click="PROF.projectClass(' + Number(c.id) + ')">📽 Projeter</button>'
                          + '<button type="button" class="prf-btn prf-btn-cyan prf-btn-sm" data-on-click="PROF.openClass(' + Number(c.id) + ')">Suivi classe →</button>'
                          + '</div></div></div>';
                  }).join('')
                  + '</div>')
            + '</div>'

            + '<div class="prf-card">'
            + '<div class="prf-toolbar"><h3 style="margin:0;">⚠️ Élèves prioritaires à accompagner</h3>'
            + (alerts.length > 6 ? '<button type="button" class="prf-btn prf-btn-ghost prf-btn-sm prf-right" data-on-click="PROF.go(\'alerts\')">Tout voir (' + alerts.length + ') →</button>' : '')
            + '</div>'
            + (alerts.length === 0
                ? '<div class="prf-note ok">🎉 Aucun élève en difficulté ou inactif dans vos classes actives !</div>'
                : '<div class="prf-table-wrap"><table class="prf-table">'
                  + '<thead><tr><th>Élève</th><th>Classe(s)</th><th>Diagnostic</th><th>Action</th></tr></thead><tbody>'
                  + alerts.slice(0, 8).map(function (a) {
                      const clsNames = (a.classes || []).map(function (c) { return c.nom; }).join(', ') || '—';
                      return '<tr class="prf-row-click" data-on-click="PROF.openStudent(' + Number(a.id) + ')">'
                          + '<td><b>' + api.esc(a.username) + '</b><br><small class="prf-hint">' + api.esc(api.levelLabel(a.niveau)) + '</small></td>'
                          + '<td><small>' + api.esc(clsNames) + '</small></td>'
                          + '<td>' + api.statusBadgeHtml(a.status, a.reasons) + '<br><small class="prf-hint">' + api.esc((a.reasons || []).join(' · ')) + '</small></td>'
                          + '<td><button type="button" class="prf-btn prf-btn-sm" data-on-click="event.stopPropagation(); PROF.openStudent(' + Number(a.id) + ', \'help\')">🤝 Aider</button></td>'
                          + '</tr>';
                  }).join('')
                  + '</tbody></table></div>')
            + '</div></div>';
    }

    function renderAlertsBody() {
        const d = state.overview || {};
        const all = Array.isArray(d.alerts) ? d.alerts : [];
        const q = state.alertSearch.trim().toLowerCase();
        const list = !q ? all : all.filter(function (a) {
            const cls = (a.classes || []).map(function (c) { return c.nom; }).join(' ');
            return (a.username + ' ' + a.email + ' ' + cls + ' ' + (a.reasons || []).join(' ')).toLowerCase().includes(q);
        });

        return '<div class="prf-card">'
            + '<div class="prf-toolbar">'
            + '<h2 style="margin:0;">⚠️ Élèves à accompagner (' + list.length + ')</h2>'
            + '<div class="prf-right" style="min-width:240px;">'
            + '<input ' + api.searchAttrs('prfAlertSearch', '🔍 Filtrer par élève ou classe…', state.alertSearch) + '>'
            + '</div></div>'
            + '<p class="prf-hint" style="margin-bottom:12px;">Élèves de vos classes actives ayant une moyenne &lt; 1,8★, aucun niveau validé ou inactifs depuis plus de 7 jours. Cliquez sur un élève pour ouvrir sa fiche et lui donner un coup de pouce.</p>'
            + (list.length === 0
                ? '<div class="prf-note ok">Aucun élève ne correspond à ce filtre.</div>'
                : '<div class="prf-table-wrap"><table class="prf-table">'
                  + '<thead><tr><th>Élève</th><th>Classe(s)</th><th>Niveaux / Moy. ★</th><th>Dernière cnx</th><th>Motif</th><th>Action</th></tr></thead><tbody>'
                  + list.map(function (a) {
                      const clsNames = (a.classes || []).map(function (c) { return c.nom; }).join(', ') || '—';
                      return '<tr class="prf-row-click" data-on-click="PROF.openStudent(' + Number(a.id) + ')">'
                          + '<td><b>' + api.esc(a.username) + '</b><br><small class="prf-hint">' + api.esc(a.email) + '</small></td>'
                          + '<td>' + api.esc(clsNames) + '</td>'
                          + '<td><b>' + api.esc(a.done) + '</b> niv. · ' + (a.done > 0 ? (api.esc(a.avgStars) + ' ★') : '—') + '</td>'
                          + '<td><small>' + api.esc(api.fmtDate(a.lastLogin)) + '</small></td>'
                          + '<td>' + api.statusBadgeHtml(a.status, a.reasons) + ' <small class="prf-hint">' + api.esc((a.reasons || []).join(', ')) + '</small></td>'
                          + '<td><button type="button" class="prf-btn prf-btn-sm" data-on-click="event.stopPropagation(); PROF.openStudent(' + Number(a.id) + ', \'help\')">🤝 Aider</button></td>'
                          + '</tr>';
                  }).join('')
                  + '</tbody></table></div>')
            + '</div>';
    }

    function render() {
        updateModePill();
        const user = currentUser();
        if (!isStaffAuthorized(user)) {
            renderLoginGate(user);
            return;
        }
        const root = document.getElementById('prfApp');
        if (!root) return;
        const burger = document.getElementById('prfBurgerBtn');
        if (burger) burger.hidden = false;

        const k = (state.overview && state.overview.kpis) || {};
        const alertsCount = Number(k.alertsCount || 0);
        const isAdmin = user.role === 'admin';

        let contentHtml = '';
        if (state.tab === 'classes' && window.EduProfClassesView) {
            contentHtml = window.EduProfClassesView.render(state.overview);
        } else if (state.tab === 'class_detail' && window.EduProfClassDetailView) {
            contentHtml = window.EduProfClassDetailView.render();
        } else if (state.tab === 'assignments' && window.EduProfAssignmentsView) {
            contentHtml = window.EduProfAssignmentsView.render();
        } else if (state.tab === 'messages' && window.EduProfMessagesView) {
            contentHtml = window.EduProfMessagesView.render();
        } else if (state.tab === 'questions' && window.EduProfQuestionsView) {
            contentHtml = window.EduProfQuestionsView.render();
        } else if (state.tab === 'alerts') {
            contentHtml = renderAlertsBody();
        } else {
            contentHtml = renderOverviewBody();
        }

        const activeAsgn = Number(k.activeAssignments || 0);
        const sentMsgs = Number(k.sentMessages || 0);
        const openReports = Number(k.openReports || 0);

        root.innerHTML = '<div class="prf-layout">'
            + '<aside class="prf-sidebar' + (state.navOpen ? ' is-open' : '') + '" id="prfSidebar">'
            + '<div class="prf-user-box">'
            + '<strong>' + api.esc(user.username || user.email) + '</strong>'
            + '<span>' + (isAdmin ? '🛡️ Admin (Vue Prof)' : '🎓 Enseignant') + '</span>'
            + '</div>'
            + '<nav class="prf-nav" aria-label="Navigation enseignant">'
            + '<button type="button" class="prf-nav-btn' + (state.tab === 'overview' ? ' is-active' : '') + '" data-on-click="PROF.go(\'overview\')"><span>🏠 Vue d\'ensemble</span></button>'
            + '<button type="button" class="prf-nav-btn' + ((state.tab === 'classes' || state.tab === 'class_detail') ? ' is-active' : '') + '" data-on-click="PROF.go(\'classes\')"><span>🏫 Mes classes</span><small class="prf-hint">' + api.esc(k.activeClasses ?? 0) + '</small></button>'
            + '<button type="button" class="prf-nav-btn' + (state.tab === 'alerts' ? ' is-active' : '') + '" data-on-click="PROF.go(\'alerts\')"><span>⚠️ Élèves à aider</span>' + (alertsCount > 0 ? '<span class="prf-nav-badge">' + alertsCount + '</span>' : '') + '</button>'
            + '<button type="button" class="prf-nav-btn' + (state.tab === 'assignments' ? ' is-active' : '') + '" data-on-click="PROF.go(\'assignments\')"><span>🎯 Missions &amp; Devoirs</span>' + (activeAsgn > 0 ? '<small class="prf-hint">' + activeAsgn + '</small>' : '') + '</button>'
            + '<button type="button" class="prf-nav-btn' + (state.tab === 'messages' ? ' is-active' : '') + '" data-on-click="PROF.go(\'messages\')"><span>💬 Annonces &amp; Messages</span>' + (sentMsgs > 0 ? '<small class="prf-hint">' + sentMsgs + '</small>' : '') + '</button>'
            + '<div class="prf-nav-sep"></div>'
            + '<button type="button" class="prf-nav-btn' + (state.tab === 'questions' ? ' is-active' : '') + '" data-on-click="PROF.go(\'questions\')"><span>📝 Questions &amp; Cours</span>' + (openReports > 0 ? '<span class="prf-nav-badge" title="Signalements ouverts">' + openReports + '</span>' : '') + '</button>'
            + (isAdmin ? '<a class="prf-nav-btn" href="admin.php" title="Console d\'administration complète"><span>🛡️ Console Admin</span><span>↗</span></a>' : '')
            + '<button type="button" class="prf-nav-btn" id="prfLogoutBtn"><span>🚪 Déconnexion</span></button>'
            + '</nav></aside>'
            + '<section class="prf-content" id="prfContent">' + contentHtml + '</section>'
            + '</div>';

        const logoutBtn = document.getElementById('prfLogoutBtn');
        if (logoutBtn) {
            logoutBtn.addEventListener('click', async function () {
                if (typeof DB !== 'undefined' && DB.logout) await DB.logout();
                window.location.reload();
            });
        }
        const alertInput = document.getElementById('prfAlertSearch');
        if (alertInput) {
            alertInput.addEventListener('input', function () {
                state.alertSearch = alertInput.value;
                render();
                const again = document.getElementById('prfAlertSearch');
                if (again) {
                    again.focus();
                    again.setSelectionRange(again.value.length, again.value.length);
                }
            });
        }
        if (state.tab === 'classes' && window.EduProfClassesView && window.EduProfClassesView.bind) {
            window.EduProfClassesView.bind();
        } else if (state.tab === 'class_detail' && window.EduProfClassDetailView && window.EduProfClassDetailView.bind) {
            window.EduProfClassDetailView.bind();
        } else if (state.tab === 'assignments' && window.EduProfAssignmentsView && window.EduProfAssignmentsView.bind) {
            window.EduProfAssignmentsView.bind();
        } else if (state.tab === 'messages' && window.EduProfMessagesView && window.EduProfMessagesView.bind) {
            window.EduProfMessagesView.bind();
        } else if (state.tab === 'questions' && window.EduProfQuestionsView && window.EduProfQuestionsView.bind) {
            window.EduProfQuestionsView.bind();
        }
    }

    /* ---------- Droits & limites pilotés depuis l'admin (Réglages → Espace Enseignant) ----------
       Le serveur refuse déjà toute action désactivée (HTTP 403) ; ici on masque simplement les
       boutons et formulaires correspondants pour ne pas proposer une action impossible. */
    const POLICY_SELECTORS = {
        canCreateClasses: ['[data-cls-form="new"]', '[data-cls-dup]', 'button[onclick*="openCreate"][onclick*="classes"]'],
        canAddStudentsByEmail: ['#prfAddStudentForm', '#prfToggleBatchBtn', '#prfBatchAddForm'],
        canCreateStudentAccounts: ['#prfToggleCreateStuBtn', '#prfCreateStudentForm'],
        canResetStudentPasswords: ['#prfResetPwBtn'],
        canSendMessages: ['#prfMsgNewBtn', '#prfCdQuickMsgBtn', 'button[onclick*="openCompose"]'],
        canCreateMissions: ['#prfAsgnNewBtn', '#prfCdNewAsgnBtn', '#prfCdQuickMissionBtn', '#prfQuickAssignBtn', 'button[onclick*="openCreate"][onclick*="assignments"]'],
        canGiveBonus: ['#prfHelpBonusForm', '[data-bulk-act="encourage_bonus"]'],
        canUnlockLevels: ['#prfHelpUnlockForm', '[data-bulk-act="unlock_level"]'],
        canExportCsv: ['#prfCdCsvBtn'],
        canManageQuestions: ['#prfQNewBtn', '[data-q-edit]', '[data-q-del]', '[data-q-toggle]'],
    };

    const POLICY_LABELS = {
        canCreateClasses: 'création de classes',
        canAddStudentsByEmail: 'ajout d\'élèves par e-mail',
        canCreateStudentAccounts: 'création de comptes élèves',
        canResetStudentPasswords: 'réinitialisation des mots de passe',
        canSendMessages: 'annonces aux classes',
        canCreateMissions: 'création de missions',
        canGiveBonus: 'bonus d\'encouragement',
        canUnlockLevels: 'déblocage de niveaux',
        canExportCsv: 'export CSV',
        canManageQuestions: 'écriture dans la banque de questions',
    };

    function policyNoteHtml() {
        const off = disabledFlags();
        if (!off.length) return '';
        return '<div class="prf-note" style="margin-bottom:12px;">🔒 Désactivé par l\'administrateur : '
            + off.map(function (k) { return api.esc(POLICY_LABELS[k] || k); }).join(', ') + '.</div>';
    }

    function getPolicy() {
        return (state.overview && state.overview.policy) || null;
    }

    function can(flag) {
        const p = getPolicy();
        return !p || p[flag] !== false;
    }

    function disabledFlags() {
        const p = getPolicy();
        if (!p) return [];
        return Object.keys(POLICY_SELECTORS).filter(function (k) { return p[k] === false; });
    }

    function applyPolicy() {
        let style = document.getElementById('prfPolicyStyle');
        if (!style) {
            style = document.createElement('style');
            style.id = 'prfPolicyStyle';
            document.head.appendChild(style);
        }
        const selectors = [];
        disabledFlags().forEach(function (k) { selectors.push.apply(selectors, POLICY_SELECTORS[k]); });
        style.textContent = selectors.length ? selectors.join(',\n') + ' { display: none !important; }' : '';
    }

    async function loadOverview() {
        if (!api.isSqlMode() || !isStaffAuthorized(currentUser())) {
            render();
            return;
        }
        state.loading = true;
        state.error = '';
        try {
            state.overview = await api.post('teacher.php', { action: 'overview' });
            applyPolicy();
        } catch (err) {
            state.error = (err && err.message) || 'Impossible de charger vos données enseignant.';
        } finally {
            state.loading = false;
            render();
        }
    }

    const PROF = {
        go: function (tab, opts) {
            state.tab = tab;
            state.navOpen = false;
            if (tab === 'classes' && opts && opts.openCreate && window.EduProfClassesView) {
                window.EduProfClassesView.openForm(null);
            }
            if (tab === 'assignments' && opts && opts.openCreate && window.EduProfAssignmentsView) {
                window.EduProfAssignmentsView.openCreateForm(opts);
                return;
            }
            if (tab === 'messages' && opts && opts.openCompose && window.EduProfMessagesView) {
                window.EduProfMessagesView.openCompose(opts);
                return;
            }
            render();
        },
        refresh: async function () {
            await loadOverview();
            if (state.tab === 'class_detail' && state.selectedClassId && window.EduProfClassDetailView) {
                await window.EduProfClassDetailView.load(state.selectedClassId);
            } else if (state.tab === 'assignments' && window.EduProfAssignmentsView) {
                await window.EduProfAssignmentsView.load();
            } else if (state.tab === 'messages' && window.EduProfMessagesView) {
                await window.EduProfMessagesView.load();
            } else if (state.tab === 'questions' && window.EduProfQuestionsView) {
                await window.EduProfQuestionsView.load();
            }
        },
        openClass: async function (classeId) {
            state.selectedClassId = Number(classeId) || 0;
            state.tab = 'class_detail';
            state.navOpen = false;
            render();
            if (window.EduProfClassDetailView) {
                await window.EduProfClassDetailView.load(state.selectedClassId);
            }
        },
        projectClass: function (classeId) {
            const list = (state.overview && Array.isArray(state.overview.classes)) ? state.overview.classes : [];
            const cls = list.find(function (c) { return Number(c.id) === Number(classeId); });
            if (cls && window.EduProfClassesView) {
                window.EduProfClassesView.showProjectionModal(cls);
            }
        },
        openStudent: function (joueurId, initialTab, classeId) {
            if (window.EduProfStudentDrawer) {
                window.EduProfStudentDrawer.open(Number(joueurId), initialTab || 'progress', classeId || state.selectedClassId || null);
            }
        },
        rerender: render,
        reloadOverview: loadOverview,
        /** Réglages de l'Espace Enseignant fixés par l'admin (null tant que la vue d'ensemble n'est pas chargée). */
        policy: getPolicy,
        /** true si la fonction n'a pas été désactivée par l'administrateur. */
        can: can,
        disabledFlags: disabledFlags,
        getClasses: function () {
            return (state.overview && Array.isArray(state.overview.classes)) ? state.overview.classes : [];
        },
    };

    window.PROF = PROF;

    document.addEventListener('DOMContentLoaded', function () {
        const burger = document.getElementById('prfBurgerBtn');
        if (burger) {
            burger.addEventListener('click', function () {
                state.navOpen = !state.navOpen;
                const sb = document.getElementById('prfSidebar');
                if (sb) sb.classList.toggle('is-open', state.navOpen);
            });
        }
        render();
        if (isStaffAuthorized(currentUser())) {
            loadOverview().then(function () {
                try {
                    const params = new URLSearchParams(window.location.search || '');
                    const clsId = Number(params.get('classe') || 0);
                    const tabParam = String(params.get('tab') || '').trim();
                    if (clsId > 0) {
                        PROF.openClass(clsId);
                    } else if (['overview', 'classes', 'alerts', 'assignments', 'messages', 'questions'].includes(tabParam)) {
                        PROF.go(tabParam);
                    }
                } catch (_e) { /* ignore */ }
            });
        }
    });
})();

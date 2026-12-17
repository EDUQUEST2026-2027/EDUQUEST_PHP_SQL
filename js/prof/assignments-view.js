/* =============================================================================
   JS/PROF/ASSIGNMENTS-VIEW.JS — EDUQUEST v3.3.0
   Vue « Missions & Devoirs » de l'Espace Enseignant (prof.php) :
   - Création / édition rapide d'un devoir pour une classe entière ou un élève ciblé
   - Barre de complétion en direct, détection des retardataires et suivi élève par élève
   ============================================================================= */
(function () {
    'use strict';

    const api = window.EduProfApi;
    const OBJ_LABELS = {
        levels_count: 'Valider N niveaux',
        reach_level: 'Atteindre le niveau N',
        stars_count: 'Cumuler N étoiles ★',
        quiz_perfect: 'Obtenir 3★ sur N niveaux',
    };

    const state = {
        loaded: false,
        loading: false,
        error: '',
        filterClasseId: 0,
        includeInactive: false,
        assignments: [],
        formOpen: false,
        editing: null,
        formClasseId: 0,
        formJoueurId: 0,
        formMatiere: '',
        classMembersCache: {},
        detailModal: null, // { loading, assignment, students }
    };

    function objectiveSummary(type, target) {
        const t = Number(target) || 1;
        if (type === 'reach_level') return 'Atteindre le niveau ' + t;
        if (type === 'stars_count') return 'Cumuler ' + t + ' étoile' + (t > 1 ? 's' : '') + ' ★';
        if (type === 'quiz_perfect') return 'Réussir ' + t + ' niveau' + (t > 1 ? 'x' : '') + ' à 3★';
        return 'Valider ' + t + ' niveau' + (t > 1 ? 'x' : '');
    }

    async function ensureClassMembers(classeId) {
        const cid = Number(classeId) || 0;
        if (cid <= 0) return [];
        if (Array.isArray(state.classMembersCache[cid])) {
            return state.classMembersCache[cid];
        }
        try {
            const res = await api.post('teacher.php', { action: 'class_dashboard', classeId: cid });
            const list = Array.isArray(res.members) ? res.members : [];
            state.classMembersCache[cid] = list;
            return list;
        } catch (_e) {
            return [];
        }
    }

    async function load() {
        state.loading = true;
        state.error = '';
        if (window.PROF) window.PROF.rerender();
        try {
            const res = await api.post('assignments.php', {
                action: 'list',
                classeId: state.filterClasseId || 0,
                includeInactive: state.includeInactive ? 1 : 0,
            });
            state.assignments = Array.isArray(res.assignments) ? res.assignments : [];
            state.loaded = true;
        } catch (err) {
            state.error = (err && err.message) || 'Impossible de charger les missions.';
        } finally {
            state.loading = false;
            if (window.PROF) window.PROF.rerender();
        }
    }

    async function openCreateForm(prefill) {
        const classes = (window.PROF ? window.PROF.getClasses() : []).filter(function (c) { return !c.archivee; });
        const cid = (prefill && Number(prefill.classeId)) || state.filterClasseId || (classes[0] ? Number(classes[0].id) : 0);
        state.editing = null;
        state.formOpen = true;
        state.formClasseId = cid;
        state.formJoueurId = (prefill && Number(prefill.joueurId)) || 0;
        state.formMatiere = '';
        if (cid > 0) {
            await ensureClassMembers(cid);
        }
        if (window.PROF) window.PROF.rerender();
    }

    async function openEditForm(asgn) {
        if (!asgn) return;
        state.editing = asgn;
        state.formOpen = true;
        state.formClasseId = Number(asgn.classeId) || 0;
        state.formJoueurId = Number(asgn.joueurId) || 0;
        state.formMatiere = asgn.matiere || '';
        if (state.formClasseId > 0) {
            await ensureClassMembers(state.formClasseId);
        }
        if (window.PROF) window.PROF.rerender();
    }

    async function openProgressModal(devoirId) {
        state.detailModal = { loading: true, assignment: null, students: [], error: '' };
        renderDetailModal();
        try {
            const res = await api.post('assignments.php', { action: 'progress', devoirId: Number(devoirId) });
            state.detailModal = {
                loading: false,
                assignment: res.assignment || null,
                students: Array.isArray(res.students) ? res.students : [],
                error: '',
            };
        } catch (err) {
            state.detailModal = {
                loading: false,
                assignment: null,
                students: [],
                error: (err && err.message) || 'Impossible de charger le suivi détaillé.',
            };
        }
        renderDetailModal();
    }

    function closeDetailModal() {
        state.detailModal = null;
        const host = document.getElementById('prfModalHost');
        if (host) host.innerHTML = '';
    }

    function renderDetailModal() {
        const host = document.getElementById('prfModalHost');
        if (!host) return;
        if (!state.detailModal) {
            host.innerHTML = '';
            return;
        }
        const m = state.detailModal;
        let body = '';
        if (m.loading) {
            body = '<div class="prf-note">Calcul de l\'avancement des élèves en direct…</div>';
        } else if (m.error) {
            body = '<div class="prf-note warn">⚠️ ' + api.esc(m.error) + '</div>';
        } else if (m.assignment) {
            const a = m.assignment;
            const list = m.students || [];
            body = '<div class="prf-hint" style="margin-bottom:12px;">'
                + '🏫 <b>' + api.esc(a.classeNom) + '</b> · 📚 <b>' + api.esc(a.matiereNom) + '</b> (' + api.esc(api.levelLabel(a.niveau)) + ') · '
                + '🎯 <b>' + api.esc(objectiveSummary(a.objectifType, a.objectifCible)) + '</b>'
                + (a.dateEcheance ? ' · ⏰ Échéance : <b>' + api.esc(api.fmtDate(a.dateEcheance)) + '</b>' : '')
                + '</div>'
                + (list.length === 0
                    ? '<div class="prf-note">Aucun élève inscrit sur ce périmètre.</div>'
                    : '<div class="prf-table-wrap"><table class="prf-table">'
                      + '<thead><tr><th>Élève</th><th>Avancement</th><th>Statut</th><th>Action</th></tr></thead><tbody>'
                      + list.map(function (s) {
                          let badge = '<span class="prf-pill attention">À faire</span>';
                          if (s.statut === 'termine') {
                              badge = '<span class="prf-pill ok">✓ Terminé' + (s.claimed ? ' · 🎁' : '') + '</span>';
                          } else if (s.isLate) {
                              badge = '<span class="prf-pill struggling">⏰ En retard</span>';
                          } else if (s.statut === 'en_cours') {
                              badge = '<span class="prf-pill attention">En cours</span>';
                          }
                          return '<tr>'
                              + '<td><b>' + api.esc(s.username) + '</b><br><small class="prf-hint">Dernière cnx : ' + api.esc(api.fmtDate(s.lastLogin)) + '</small></td>'
                              + '<td style="min-width:140px;"><div style="display:flex; justify-content:space-between; font-size:0.84rem; margin-bottom:3px;">'
                              + '<b>' + api.esc(s.current) + ' / ' + api.esc(s.target) + '</b><span>' + api.esc(s.pct) + '%</span></div>'
                              + '<div class="prf-prog-track"><div class="prf-prog-fill" style="width:' + Number(s.pct || 0) + '%"></div></div></td>'
                              + '<td>' + badge + '</td>'
                              + '<td><button type="button" class="prf-btn prf-btn-ghost prf-btn-sm" data-asgn-student="' + Number(s.id) + '" data-asgn-cid="' + Number(a.classeId) + '">🤝 Fiche / Conseil</button></td>'
                              + '</tr>';
                      }).join('')
                      + '</tbody></table></div>');
        }

        host.innerHTML = '<div class="prf-modal-center" id="prfAsgnDetailBackdrop">'
            + '<div class="prf-modal-card" style="width:min(760px, 100%);">'
            + '<div class="prf-toolbar" style="margin-bottom:8px;">'
            + '<h3 style="margin:0; font-family:\'Cinzel\',serif; color:var(--gold-soft);">📊 Suivi de mission'
            + (m.assignment ? ' — ' + api.esc(m.assignment.titre) : '') + '</h3>'
            + '<button type="button" class="prf-btn prf-btn-ghost prf-btn-sm prf-right" id="prfAsgnDetailClose">✕ Fermer</button>'
            + '</div>'
            + body
            + '</div></div>';

        const bd = document.getElementById('prfAsgnDetailBackdrop');
        if (bd) bd.addEventListener('click', function (e) { if (e.target === bd) closeDetailModal(); });
        const cl = document.getElementById('prfAsgnDetailClose');
        if (cl) cl.addEventListener('click', closeDetailModal);
        host.querySelectorAll('[data-asgn-student]').forEach(function (btn) {
            btn.addEventListener('click', function () {
                const sid = Number(btn.getAttribute('data-asgn-student'));
                const cid = Number(btn.getAttribute('data-asgn-cid'));
                closeDetailModal();
                if (window.PROF) window.PROF.openStudent(sid, 'help', cid);
            });
        });
    }

    function renderForm(classes) {
        if (!state.formOpen) return '';
        const ed = state.editing;
        const cid = state.formClasseId || (ed ? Number(ed.classeId) : (classes[0] ? Number(classes[0].id) : 0));
        const selectedCls = classes.find(function (c) { return Number(c.id) === cid; }) || null;
        const members = state.classMembersCache[cid] || [];
        const subjects = api.getSubjects();
        const curMat = state.formMatiere || (ed ? ed.matiere : ((selectedCls && selectedCls.matiere_principale) || (subjects[0] && subjects[0].id) || 'maths'));
        const levels = api.getAllowedLevelsForSubject ? api.getAllowedLevelsForSubject(curMat) : api.getLevels();
        const rawNiv = ed ? ed.niveau : ((selectedCls && selectedCls.niveau_defaut) || '');
        const curNiv = levels.some(function (l) { return l.id === rawNiv; }) ? rawNiv : ((levels[0] && levels[0].id) || '6eme');
        const curType = ed ? ed.objectifType : 'levels_count';
        const curTarget = ed ? ed.objectifCible : 3;
        const curDue = (ed && ed.dateEcheance) ? String(ed.dateEcheance).slice(0, 10) : '';
        const curXp = ed ? ed.recompenseXp : 50;
        const curCoins = ed ? ed.recompenseCoins : 25;

        return '<div class="prf-card prf-card-gold" style="margin-bottom:14px;">'
            + '<div class="prf-toolbar">'
            + '<h3 style="margin:0; color:var(--gold-soft);">' + (ed ? '✏️ Modifier la mission' : '🎯 Nouvelle mission / devoir') + '</h3>'
            + '<button type="button" class="prf-btn prf-btn-ghost prf-btn-sm prf-right" id="prfAsgnCancelBtn">✕ Fermer</button>'
            + '</div>'
            + '<form id="prfAsgnForm" style="display:flex; flex-direction:column; gap:12px;">'
            + '<div class="prf-grid-3">'
            + '<div class="prf-field"><label for="prfAsgnClasse">Classe cible *</label>'
            + '<select class="prf-select" id="prfAsgnClasse" required>'
            + classes.map(function (c) {
                return '<option value="' + Number(c.id) + '"' + (Number(c.id) === cid ? ' selected' : '') + '>' + api.esc(c.nom) + ' (' + api.esc(api.levelLabel(c.niveau_defaut)) + ')</option>';
            }).join('')
            + '</select></div>'
            + '<div class="prf-field"><label for="prfAsgnJoueur">Destinataire</label>'
            + '<select class="prf-select" id="prfAsgnJoueur">'
            + '<option value="0">🏫 Toute la classe (' + members.length + ' élève' + (members.length > 1 ? 's' : '') + ')</option>'
            + members.map(function (m) {
                return '<option value="' + Number(m.id) + '"' + (Number(m.id) === Number(state.formJoueurId) ? ' selected' : '') + '>👤 ' + api.esc(m.username) + ' (devoir individualisé)</option>';
            }).join('')
            + '</select></div>'
            + '<div class="prf-field"><label for="prfAsgnDue">Échéance (optionnel)</label>'
            + '<input class="prf-input" type="date" id="prfAsgnDue" value="' + api.esc(curDue) + '"></div>'
            + '</div>'

            + '<div class="prf-grid-3">'
            + '<div class="prf-field" style="grid-column: span 2;"><label for="prfAsgnTitre">Titre de la mission *</label>'
            + '<input class="prf-input" id="prfAsgnTitre" maxlength="140" required placeholder="Ex. Entraînement Fractions — Chapitre 3" value="' + api.esc(ed ? ed.titre : '') + '"></div>'
            + '<div class="prf-field"><label for="prfAsgnMat">Matière *</label>'
            + '<select class="prf-select" id="prfAsgnMat">'
            + subjects.map(function (s) {
                return '<option value="' + api.esc(s.id) + '"' + (s.id === curMat ? ' selected' : '') + '>' + api.esc(s.name) + '</option>';
            }).join('')
            + '</select></div>'
            + '</div>'

            + '<div class="prf-grid-4">'
            + '<div class="prf-field"><label for="prfAsgnNiv">Niveau du parcours</label>'
            + '<select class="prf-select" id="prfAsgnNiv">'
            + levels.map(function (l) {
                return '<option value="' + api.esc(l.id) + '"' + (l.id === curNiv ? ' selected' : '') + '>' + api.esc(l.label || l.id) + '</option>';
            }).join('')
            + '</select></div>'
            + '<div class="prf-field"><label for="prfAsgnType">Type d\'objectif</label>'
            + '<select class="prf-select" id="prfAsgnType">'
            + Object.keys(OBJ_LABELS).map(function (k) {
                return '<option value="' + k + '"' + (k === curType ? ' selected' : '') + '>' + api.esc(OBJ_LABELS[k]) + '</option>';
            }).join('')
            + '</select></div>'
            + '<div class="prf-field"><label for="prfAsgnCible">Valeur cible (N)</label>'
            + '<input class="prf-input" type="number" id="prfAsgnCible" min="1" max="300" required value="' + api.esc(curTarget) + '"></div>'
            + '<div class="prf-field"><label>Récompense élève (XP / Pièces)</label>'
            + '<div style="display:flex; gap:6px;">'
            + '<input class="prf-input" type="number" id="prfAsgnXp" min="0" max="500" value="' + api.esc(curXp) + '" title="Bonus XP (0–500)">'
            + '<input class="prf-input" type="number" id="prfAsgnCoins" min="0" max="250" value="' + api.esc(curCoins) + '" title="Bonus Pièces (0–250)">'
            + '</div></div>'
            + '</div>'

            + '<div class="prf-field"><label for="prfAsgnConsigne">Consigne ou conseil pédagogique (affiché sur le tableau de bord élève)</label>'
            + '<textarea class="prf-textarea" id="prfAsgnConsigne" maxlength="1500" placeholder="Ex. Pensez à relire l\'explication après chaque erreur avant de retenter le niveau pour viser les 3 étoiles.">' + api.esc(ed ? ed.consigne : '') + '</textarea></div>'

            + '<div style="display:flex; gap:8px; flex-wrap:wrap;">'
            + '<button type="submit" class="prf-btn prf-btn-ok">' + (ed ? '💾 Enregistrer les modifications' : '🚀 Publier la mission') + '</button>'
            + '<button type="button" class="prf-btn prf-btn-ghost" id="prfAsgnCancelBtn2">Annuler</button>'
            + '</div></form></div>';
    }

    function render() {
        if (!state.loaded && !state.loading && !state.error) {
            setTimeout(load, 0);
        }
        const allClasses = window.PROF ? window.PROF.getClasses() : [];
        const activeClasses = allClasses.filter(function (c) { return !c.archivee; });

        return '<div class="prf-toolbar">'
            + '<div><h2 style="margin:0; font-family:\'Cinzel\',serif; color:var(--gold-soft);">🎯 Missions &amp; Devoirs ciblés</h2>'
            + '<p class="prf-hint" style="margin:2px 0 0;">Assignez un objectif concret à une classe ou à un élève précis : il apparaît directement sur son tableau de bord avec suivi automatique.</p></div>'
            + '<div class="prf-right" style="display:flex; gap:8px; flex-wrap:wrap;">'
            + '<select class="prf-select" id="prfAsgnFilterCls" style="width:auto; min-width:190px;">'
            + '<option value="0">Toutes mes classes</option>'
            + allClasses.map(function (c) {
                return '<option value="' + Number(c.id) + '"' + (Number(c.id) === state.filterClasseId ? ' selected' : '') + '>' + api.esc(c.nom) + '</option>';
            }).join('')
            + '</select>'
            + '<button type="button" class="prf-btn prf-btn-ghost prf-btn-sm" id="prfAsgnToggleInactive">'
            + (state.includeInactive ? '👁 Masquer archivées' : '📦 Voir archivées') + '</button>'
            + (activeClasses.length > 0
                ? '<button type="button" class="prf-btn prf-btn-cyan" id="prfAsgnNewBtn">+ Nouvelle mission</button>'
                : '')
            + '</div></div>'

            + (activeClasses.length === 0
                ? '<div class="prf-note warn">Créez d\'abord une classe active dans l\'onglet <b>Mes classes</b> avant d\'assigner des missions.</div>'
                : renderForm(activeClasses))

            + (state.error ? '<div class="prf-note warn">⚠️ ' + api.esc(state.error) + '</div>' : '')
            + (state.loading && !state.assignments.length
                ? '<div class="prf-note">Chargement des missions…</div>'
                : (state.assignments.length === 0
                    ? '<div class="prf-card"><div class="prf-note">Aucune mission active sur ce filtre. Cliquez sur <b>+ Nouvelle mission</b> pour lancer un objectif à vos élèves.</div></div>'
                    : '<div class="prf-class-grid">'
                      + state.assignments.map(function (a) {
                          const st = a.stats || {};
                          const pct = Number(st.completionPct || 0);
                          return '<article class="prf-class-card' + (!a.actif ? ' is-archived' : '') + '">'
                              + '<div class="prf-class-head">'
                              + '<div><div class="prf-class-title">' + api.esc(a.titre) + '</div>'
                              + '<div class="prf-hint">🏫 <b>' + api.esc(a.classeNom) + '</b> · '
                              + (a.joueurId ? ('👤 <b>' + api.esc(a.eleveNom || ('Élève #' + a.joueurId)) + '</b>') : 'Classe entière')
                              + '</div></div>'
                              + '<span class="prf-pill ' + (st.lateCount > 0 ? 'struggling' : (pct >= 80 ? 'ok' : 'attention')) + '">'
                              + api.esc(st.completedCount || 0) + ' / ' + api.esc(st.totalTargets || 0) + ' terminé' + ((st.completedCount || 0) > 1 ? 's' : '')
                              + '</span></div>'
                              + '<div class="prf-hint">📚 <b>' + api.esc(a.matiereNom) + '</b> (' + api.esc(api.levelLabel(a.niveau)) + ') · 🎯 <b>' + api.esc(objectiveSummary(a.objectifType, a.objectifCible)) + '</b></div>'
                              + (a.consigne ? '<div class="prf-hint" style="color:var(--ink); opacity:0.9;">« ' + api.esc(a.consigne) + ' »</div>' : '')
                              + '<div><div style="display:flex; justify-content:space-between; font-size:0.82rem; margin-bottom:4px;">'
                              + '<span class="prf-hint">Complétion : <b>' + pct + '%</b>' + (st.lateCount > 0 ? (' · <span style="color:var(--coral);">⏰ ' + st.lateCount + ' en retard</span>') : '') + '</span>'
                              + '<span class="prf-hint">🎁 +' + api.esc(a.recompenseXp) + ' XP · +' + api.esc(a.recompenseCoins) + ' 🪙</span>'
                              + '</div><div class="prf-prog-track"><div class="prf-prog-fill" style="width:' + pct + '%"></div></div></div>'
                              + '<div class="prf-hint" style="font-size:0.8rem;">'
                              + (a.dateEcheance ? ('⏰ Échéance : <b>' + api.esc(api.fmtDate(a.dateEcheance)) + '</b>') : 'Sans date limite')
                              + (!a.actif ? ' · <b>[Archivée]</b>' : '')
                              + '</div>'
                              + '<div style="display:flex; gap:6px; flex-wrap:wrap; margin-top:auto; padding-top:4px;">'
                              + '<button type="button" class="prf-btn prf-btn-cyan prf-btn-sm" data-asgn-prog="' + Number(a.id) + '">📊 Suivi élèves</button>'
                              + '<button type="button" class="prf-btn prf-btn-ghost prf-btn-sm" data-asgn-edit="' + Number(a.id) + '">✏️ Modifier</button>'
                              + '<button type="button" class="prf-btn prf-btn-ghost prf-btn-sm" data-asgn-toggle="' + Number(a.id) + '">' + (a.actif ? '📦 Archiver' : '♻️ Réactiver') + '</button>'
                              + '<button type="button" class="prf-btn prf-btn-danger prf-btn-sm" data-asgn-del="' + Number(a.id) + '">🗑</button>'
                              + '</div></article>';
                      }).join('')
                      + '</div>'));
    }

    function bind() {
        const filterSel = document.getElementById('prfAsgnFilterCls');
        if (filterSel) {
            filterSel.addEventListener('change', function () {
                state.filterClasseId = Number(filterSel.value) || 0;
                load();
            });
        }
        const togBtn = document.getElementById('prfAsgnToggleInactive');
        if (togBtn) {
            togBtn.addEventListener('click', function () {
                state.includeInactive = !state.includeInactive;
                load();
            });
        }
        const newBtn = document.getElementById('prfAsgnNewBtn');
        if (newBtn) {
            newBtn.addEventListener('click', function () {
                openCreateForm(null);
            });
        }
        ['prfAsgnCancelBtn', 'prfAsgnCancelBtn2'].forEach(function (id) {
            const b = document.getElementById(id);
            if (b) {
                b.addEventListener('click', function () {
                    state.formOpen = false;
                    state.editing = null;
                    if (window.PROF) window.PROF.rerender();
                });
            }
        });

        const clsSel = document.getElementById('prfAsgnClasse');
        if (clsSel) {
            clsSel.addEventListener('change', async function () {
                state.formClasseId = Number(clsSel.value) || 0;
                state.formJoueurId = 0;
                await ensureClassMembers(state.formClasseId);
                if (window.PROF) window.PROF.rerender();
            });
        }

        const matSel = document.getElementById('prfAsgnMat');
        if (matSel) {
            matSel.addEventListener('change', function () {
                state.formMatiere = matSel.value || '';
                if (window.PROF) window.PROF.rerender();
            });
        }

        const form = document.getElementById('prfAsgnForm');
        if (form) {
            form.addEventListener('submit', async function (e) {
                e.preventDefault();
                const payload = {
                    action: state.editing ? 'update' : 'create',
                    devoirId: state.editing ? state.editing.id : undefined,
                    classeId: Number((document.getElementById('prfAsgnClasse') || {}).value) || 0,
                    joueurId: Number((document.getElementById('prfAsgnJoueur') || {}).value) || 0,
                    titre: String((document.getElementById('prfAsgnTitre') || {}).value || '').trim(),
                    consigne: String((document.getElementById('prfAsgnConsigne') || {}).value || '').trim(),
                    matiere: (document.getElementById('prfAsgnMat') || {}).value || '',
                    niveau: (document.getElementById('prfAsgnNiv') || {}).value || '',
                    objectifType: (document.getElementById('prfAsgnType') || {}).value || 'levels_count',
                    objectifCible: Number((document.getElementById('prfAsgnCible') || {}).value) || 3,
                    dateEcheance: (document.getElementById('prfAsgnDue') || {}).value || '',
                    recompenseXp: Number((document.getElementById('prfAsgnXp') || {}).value) || 0,
                    recompenseCoins: Number((document.getElementById('prfAsgnCoins') || {}).value) || 0,
                    actif: state.editing ? (state.editing.actif ? 1 : 0) : 1,
                };
                try {
                    await api.post('assignments.php', payload);
                    api.toast(state.editing ? 'Mission mise à jour ✔' : 'Mission publiée aux élèves ✔', 'ok');
                    state.formOpen = false;
                    state.editing = null;
                    await load();
                    if (window.PROF) await window.PROF.reloadOverview();
                } catch (err) {
                    api.toast((err && err.message) || 'Enregistrement impossible.', 'err');
                }
            });
        }

        const root = document.getElementById('prfContent');
        if (!root) return;

        root.querySelectorAll('[data-asgn-prog]').forEach(function (b) {
            b.addEventListener('click', function () {
                openProgressModal(Number(b.getAttribute('data-asgn-prog')));
            });
        });
        root.querySelectorAll('[data-asgn-edit]').forEach(function (b) {
            b.addEventListener('click', function () {
                const id = Number(b.getAttribute('data-asgn-edit'));
                const found = state.assignments.find(function (a) { return Number(a.id) === id; });
                if (found) openEditForm(found);
            });
        });
        root.querySelectorAll('[data-asgn-toggle]').forEach(function (b) {
            b.addEventListener('click', async function () {
                const id = Number(b.getAttribute('data-asgn-toggle'));
                const found = state.assignments.find(function (a) { return Number(a.id) === id; });
                if (!found) return;
                try {
                    await api.post('assignments.php', {
                        action: 'update',
                        devoirId: found.id,
                        classeId: found.classeId,
                        joueurId: found.joueurId || 0,
                        titre: found.titre,
                        consigne: found.consigne,
                        matiere: found.matiere,
                        niveau: found.niveau,
                        objectifType: found.objectifType,
                        objectifCible: found.objectifCible,
                        dateEcheance: found.dateEcheance || '',
                        recompenseXp: found.recompenseXp,
                        recompenseCoins: found.recompenseCoins,
                        actif: found.actif ? 0 : 1,
                    });
                    api.toast(found.actif ? 'Mission archivée ✔' : 'Mission réactivée ✔', 'ok');
                    await load();
                    if (window.PROF) await window.PROF.reloadOverview();
                } catch (err) {
                    api.toast((err && err.message) || 'Action impossible.', 'err');
                }
            });
        });
        root.querySelectorAll('[data-asgn-del]').forEach(function (b) {
            b.addEventListener('click', async function () {
                const id = Number(b.getAttribute('data-asgn-del'));
                if (!confirm('Supprimer définitivement cette mission et son historique de suivi ?')) return;
                try {
                    await api.post('assignments.php', { action: 'delete', devoirId: id });
                    api.toast('Mission supprimée ✔', 'ok');
                    await load();
                    if (window.PROF) await window.PROF.reloadOverview();
                } catch (err) {
                    api.toast((err && err.message) || 'Suppression impossible.', 'err');
                }
            });
        });
    }

    window.EduProfAssignmentsView = {
        render: render,
        bind: bind,
        load: load,
        openCreateForm: openCreateForm,
    };
})();

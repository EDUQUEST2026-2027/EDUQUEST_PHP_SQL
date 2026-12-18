/* =============================================================================
   JS/ADMIN/CLASSES-PANEL.JS — EDUQUEST v3.4.0
   Cockpit « Classes, Profs, Missions & Annonces » (Admin superviseur & Enseignants) :
   - Sous-onglet 1 : Toutes les classes (création/édition complète, réaffectation
     d'enseignant responsable, archivage, duplication, régénération de code,
     lien direct vers l'Interface Prof `prof.php?classe=ID`, gestion membres
     simple & par lot, transfert entre classes, export CSV et passage d'année)
   - Sous-onglet 2 : Supervision globale des Missions & Devoirs (`api/assignments.php`)
   - Sous-onglet 3 : Modération globale des Annonces & Messages (`api/teacher-messages.php`)
   - Sous-onglet 4 (admin) : Élèves & classes, déplacements manuels (`js/admin/students-classes-panel.js`)
   - Admin : attribution d'une classe en un clic (colonne Responsable, « Aucun » possible) et
     carte « Répartition des enseignants » (charge par enseignant, transfert de toutes ses classes)
   ============================================================================= */

(function () {
    'use strict';

    const state = {
        subTab: 'classes', // 'classes' | 'assignments' | 'messages' | 'students'
        teachersOpen: false,
        loaded: false,
        loading: false,
        error: '',
        items: [],
        teachers: [],
        showArchived: false,
        filterProfId: 0,
        search: '',
        editing: null, // null = création, objet = édition
        formOpen: false,
        selectedId: 0,
        members: [],
        invitations: [], // V-04 : invitations par e-mail en attente (pseudo + statut uniquement)
        batchOpen: false,
        batchResult: null,
        // Missions
        asgnLoaded: false,
        asgnLoading: false,
        asgnClasseId: 0,
        asgnIncludeInactive: false,
        assignments: [],
        // Messages
        msgLoaded: false,
        msgLoading: false,
        msgClasseId: 0,
        messages: [],
    };

    function getApi() { return window.EduAdminApi; }

    function isAdminUser() {
        const u = (window.EduSync && window.EduSync.user)
            || (typeof DB !== 'undefined' && DB.getCurrentUser && DB.getCurrentUser())
            || null;
        return Boolean(u && u.role === 'admin');
    }

    function getLevels() {
        return (typeof AdminStore !== 'undefined' && AdminStore.getLevels) ? AdminStore.getLevels() : [];
    }
    function getFilieres() {
        return (typeof AdminStore !== 'undefined' && AdminStore.getFilieres) ? AdminStore.getFilieres() : [];
    }
    function getSubjects() {
        return (typeof AdminStore !== 'undefined' && AdminStore.applyOverrides && AdminStore.getDefaultSubjects)
            ? AdminStore.applyOverrides(AdminStore.getDefaultSubjects())
            : [];
    }
    function buildJoinUrl(code) {
        const base = window.location.origin + window.location.pathname.replace(/[^/]*$/, '');
        return base + 'dashboard.php?join=' + encodeURIComponent(String(code || '').trim());
    }

    function renderClassForm(api) {
        if (!state.formOpen) return '';
        const ed = state.editing;
        const levels = getLevels();
        const filieres = getFilieres();
        const subjects = getSubjects();
        const admin = isAdminUser();
        const defaultYear = (function () {
            const now = new Date();
            const y = now.getMonth() >= 7 ? now.getFullYear() : (now.getFullYear() - 1);
            return y + '-' + (y + 1);
        })();

        return `
            <div class="adm-card" style="margin-top:14px; border-color:rgba(214,180,92,0.5);">
                <div class="adm-toolbar">
                    <h3 style="margin:0;">${ed ? ('✏️ Modifier « ' + api.esc(ed.nom) + ' »') : '➕ Créer une nouvelle classe'}</h3>
                    <button type="button" class="adm-btn adm-btn-ghost adm-right" data-cls-act="close_form">✕ Fermer</button>
                </div>
                <div class="adm-grid-3" style="margin-top:10px;">
                    <input class="adm-input" id="admClsNom" maxlength="100" placeholder="Nom de la classe * (ex. 2nde B, BTS CIEL 1)" value="${api.esc(ed ? ed.nom : '')}">
                    <select class="adm-select" id="admClsNiv">
                        <option value="">Niveau par défaut (optionnel)</option>
                        ${levels.map(l => `<option value="${api.esc(l.id)}"${ed && ed.niveau_defaut === l.id ? ' selected' : ''}>${api.esc(l.label || l.id)}</option>`).join('')}
                    </select>
                    <select class="adm-select" id="admClsFil">
                        <option value="">Filière par défaut (optionnelle)</option>
                        ${filieres.map(f => `<option value="${api.esc(f.id)}"${ed && ed.filiere_defaut === f.id ? ' selected' : ''}>${api.esc(f.shortLabel || f.label || f.id)}</option>`).join('')}
                    </select>
                </div>
                <div class="adm-grid-3" style="margin-top:10px;">
                    <select class="adm-select" id="admClsMat">
                        <option value="">Matière principale (toutes)</option>
                        ${subjects.map(s => `<option value="${api.esc(s.id)}"${ed && ed.matiere_principale === s.id ? ' selected' : ''}>${api.esc(s.name || s.id)}</option>`).join('')}
                    </select>
                    <input class="adm-input" id="admClsAnnee" maxlength="20" placeholder="Année scolaire (ex. 2026-2027)" value="${api.esc(ed ? (ed.annee_scolaire || '') : defaultYear)}">
                    <input class="adm-input" id="admClsDesc" maxlength="255" placeholder="Note / Groupe / Salle (optionnel)" value="${api.esc(ed ? (ed.description || '') : '')}">
                </div>
                ${admin && state.teachers.length > 0 ? `
                    <div style="margin-top:10px; display:flex; align-items:center; gap:10px; flex-wrap:wrap;">
                        <label for="admClsProf" class="adm-hint" style="font-weight:700;">🎓 Enseignant responsable :</label>
                        <select class="adm-select" id="admClsProf" style="max-width:340px;">
                            ${state.teachers.map(t => `<option value="${Number(t.id)}"${ed && Number(ed.prof_id) === Number(t.id) ? ' selected' : ''}>${api.esc(t.username)} (${api.esc(t.email)} · ${t.role === 'admin' ? 'Admin' : 'Prof'})</option>`).join('')}
                        </select>
                    </div>
                ` : ''}
                <div style="margin-top:12px; display:flex; gap:8px; flex-wrap:wrap;">
                    <button type="button" class="adm-btn adm-btn-ok" data-cls-act="save_form">${ed ? '💾 Enregistrer' : '✨ Créer la classe'}</button>
                    <button type="button" class="adm-btn adm-btn-ghost" data-cls-act="close_form">Annuler</button>
                </div>
            </div>
        `;
    }

    /** Colonne « Responsable » : sélecteur direct pour l'admin, simple texte pour un enseignant. */
    function renderTeacherCell(api, c, admin) {
        if (!admin || state.teachers.length === 0) {
            return `${api.esc(c.prof_nom || '—')}${c.prof_email ? `<br><small class="adm-hint">${api.esc(c.prof_email)}</small>` : ''}`;
        }
        const pid = Number(c.prof_id) || 0;
        return `<select class="adm-select" data-cls-setprof="${Number(c.id)}" style="min-width:160px; width:auto;${pid ? '' : ' border-color:rgba(255,183,77,0.7);'}" title="Attribuer la classe à un enseignant">
            <option value="0"${pid ? '' : ' selected'}>⚠️ Aucun responsable</option>
            ${state.teachers.map(t => `<option value="${Number(t.id)}"${pid === Number(t.id) ? ' selected' : ''}>${api.esc(t.username)}${t.role === 'admin' ? ' (Admin)' : ''}</option>`).join('')}
        </select>`;
    }

    /** Carte admin : charge de chaque enseignant + transfert de toutes ses classes (départ, remplacement). */
    function renderTeachersCard(api) {
        if (state.teachers.length === 0) return '';
        const active = state.items.filter(c => !Number(c.archivee));
        const orphan = active.filter(c => !Number(c.prof_id));
        const stats = state.teachers.map(t => {
            const mine = active.filter(c => Number(c.prof_id) === Number(t.id));
            return { t, nb: mine.length, eleves: mine.reduce((sum, c) => sum + (Number(c.nb_eleves) || 0), 0) };
        });
        const opts = sel => state.teachers.map(t => `<option value="${Number(t.id)}"${sel === Number(t.id) ? ' selected' : ''}>${api.esc(t.username)}${t.role === 'admin' ? ' (Admin)' : ''}</option>`).join('');
        return `
            <div class="adm-card" style="margin-top:14px;">
                <div class="adm-toolbar">
                    <h3 style="margin:0;">🎓 Répartition des enseignants</h3>
                    ${orphan.length ? `<span class="adm-note warn" style="margin:0; padding:4px 10px;">⚠️ ${orphan.length} classe(s) active(s) sans responsable</span>` : ''}
                    <button type="button" class="adm-btn adm-btn-ghost adm-right" data-cls-act="toggle_teachers">${state.teachersOpen ? '▲ Masquer' : '▼ Afficher'}</button>
                </div>
                ${state.teachersOpen ? `
                    <div class="adm-table-wrap" style="margin-top:10px;"><table class="adm-table">
                        <thead><tr><th>Enseignant</th><th>Classes actives</th><th>Élèves suivis</th><th></th></tr></thead>
                        <tbody>
                            ${stats.map(x => `<tr>
                                <td><b>${api.esc(x.t.username)}</b> <small class="adm-hint">${api.esc(x.t.email)}${x.t.role === 'admin' ? ' · Admin' : ''}</small></td>
                                <td>${x.nb}</td>
                                <td>${x.eleves}</td>
                                <td>${x.nb ? `<button type="button" class="adm-btn adm-btn-ghost" data-cls-filterprof="${Number(x.t.id)}">Voir ses classes</button>` : ''}</td>
                            </tr>`).join('')}
                        </tbody>
                    </table></div>
                    <div class="adm-toolbar" style="margin-top:10px; padding-top:10px; border-top:1px solid rgba(145,173,255,0.16);">
                        <strong style="font-size:0.9rem;">🔁 Transférer toutes les classes actives de</strong>
                        <select class="adm-select" id="admReassignFrom" style="width:auto; min-width:160px;"><option value="0">— enseignant —</option>${opts(0)}</select>
                        <strong style="font-size:0.9rem;">vers</strong>
                        <select class="adm-select" id="admReassignTo" style="width:auto; min-width:160px;"><option value="0">— enseignant —</option>${opts(0)}</select>
                        <label class="adm-hint" style="display:inline-flex; align-items:center; gap:5px; cursor:pointer;">
                            <input type="checkbox" id="admReassignArch"> y compris archivées
                        </label>
                        <button type="button" class="adm-btn adm-btn-ok adm-right" data-cls-act="reassign_all">Transférer</button>
                    </div>
                ` : ''}
            </div>
        `;
    }

    function renderClassesTab(api) {
        const levels = getLevels();
        const admin = isAdminUser();
        const activeCount = state.items.filter(c => !Number(c.archivee)).length;
        const archivedCount = state.items.filter(c => Boolean(Number(c.archivee))).length;
        const q = state.search.trim().toLowerCase();

        const filtered = state.items.filter(c => {
            if (Boolean(Number(c.archivee)) !== state.showArchived) return false;
            if (state.filterProfId > 0 && Number(c.prof_id) !== state.filterProfId) return false;
            if (!q) return true;
            return [c.nom, c.code_invitation, c.niveau_defaut, c.filiere_defaut, c.prof_nom, c.prof_email, c.annee_scolaire].join(' ').toLowerCase().includes(q);
        });

        const selected = state.items.find(c => Number(c.id) === Number(state.selectedId)) || null;
        const otherActiveClasses = selected
            ? state.items.filter(c => Number(c.id) !== Number(selected.id) && !Number(c.archivee))
            : [];

        return `
            ${renderClassForm(api)}
            ${admin ? renderTeachersCard(api) : ''}

            <div class="adm-card" style="margin-top:14px;">
                <div class="adm-toolbar">
                    <div style="display:flex; gap:6px; flex-wrap:wrap;">
                        <button type="button" class="adm-btn ${!state.showArchived ? '' : 'adm-btn-ghost'}" data-cls-archfilter="0">Actives (${activeCount})</button>
                        <button type="button" class="adm-btn ${state.showArchived ? '' : 'adm-btn-ghost'}" data-cls-archfilter="1">Archivées (${archivedCount})</button>
                    </div>
                    ${admin && state.teachers.length > 0 ? `
                        <select class="adm-select" id="admClsFilterProf" style="width:auto; min-width:190px;">
                            <option value="0">Tous les professeurs</option>
                            ${state.teachers.map(t => `<option value="${Number(t.id)}"${state.filterProfId === Number(t.id) ? ' selected' : ''}>${api.esc(t.username)} (${t.role === 'admin' ? 'Admin' : 'Prof'})</option>`).join('')}
                        </select>
                    ` : ''}
                    <input type="search" class="adm-input" id="admClsSearch" style="max-width:220px;" placeholder="🔍 Rechercher…" value="${api.esc(state.search)}" autocomplete="off" data-lpignore="true">
                    <button type="button" class="adm-btn adm-btn-ok adm-right" data-cls-act="open_create">+ Nouvelle classe</button>
                </div>

                ${filtered.length === 0
                    ? '<div class="adm-note" style="margin-top:10px;">Aucune classe sur ce filtre.</div>'
                    : `<div class="adm-table-wrap" style="margin-top:10px;"><table class="adm-table">
                        <thead><tr><th>Classe</th><th>Responsable</th><th>Code</th><th>Niveau / Filière</th><th>Élèves</th><th>Actions</th></tr></thead>
                        <tbody>
                            ${filtered.map(c => {
                                const cid = Number(c.id);
                                const isArch = Boolean(Number(c.archivee));
                                return `<tr${isArch ? ' style="opacity:0.7;"' : ''}>
                                    <td><b>${api.esc(c.nom)}</b>${c.annee_scolaire ? ` <small class="adm-hint">(${api.esc(c.annee_scolaire)})</small>` : ''}${c.description ? `<br><small class="adm-hint">${api.esc(c.description)}</small>` : ''}</td>
                                    <td>${renderTeacherCell(api, c, admin)}</td>
                                    <td><code style="font-size:0.95rem; color:#ffd166;">${api.esc(c.code_invitation)}</code></td>
                                    <td>${api.esc(c.niveau_defaut || '—')}${c.filiere_defaut ? ' · ' + api.esc(c.filiere_defaut) : ''}${c.matiere_principale ? `<br><small class="adm-hint">${api.esc(c.matiere_principale)}</small>` : ''}</td>
                                    <td><b>${api.esc(c.nb_eleves || 0)}</b></td>
                                    <td><div class="adm-cls-actions-cell">
                                        <a class="adm-ico-btn" href="prof.php?classe=${cid}" title="Ouvrir dans l'Interface Prof (suivi complet, matrice, fiche élève)">🎓</a>
                                        <button type="button" class="adm-ico-btn" data-cls-open="${cid}" title="Gérer les élèves">👥</button>
                                        <button type="button" class="adm-ico-btn" data-cls-edit="${cid}" title="Modifier / Réaffecter prof">✏️</button>
                                        <button type="button" class="adm-ico-btn" data-cls-dup="${cid}" title="Dupliquer la classe">📑</button>
                                        <button type="button" class="adm-ico-btn" data-cls-link="${api.esc(c.code_invitation)}" title="Copier le lien d'invitation">🔗</button>
                                        ${!isArch ? `<button type="button" class="adm-ico-btn" data-cls-regen="${cid}" title="Régénérer le code">🔑</button>` : ''}
                                        <button type="button" class="adm-ico-btn" data-cls-arch="${cid}" data-arch-val="${isArch ? '0' : '1'}" title="${isArch ? 'Réactiver' : 'Archiver'}">${isArch ? '♻️' : '📦'}</button>
                                        <button type="button" class="adm-ico-btn danger" data-cls-del="${cid}" title="Supprimer">🗑</button>
                                    </div></td>
                                </tr>`;
                            }).join('')}
                        </tbody>
                    </table></div>`}
            </div>

            ${selected ? `
                <div class="adm-card" style="margin-top:16px;">
                    <div class="adm-toolbar">
                        <h3 style="margin:0;">👥 Élèves de « ${api.esc(selected.nom)} » (${state.members.length})</h3>
                        <div style="display:flex; gap:8px; margin-left:auto; flex-wrap:wrap; align-items:center;">
                            <a class="adm-btn adm-btn-ghost" href="prof.php?classe=${Number(selected.id)}">🎓 Suivi complet (Prof)</a>
                            <button type="button" class="adm-btn adm-btn-ghost" data-cls-act="export_csv">⬇ CSV</button>
                            <select class="adm-select" id="admClsPromoteTo" style="min-width:160px; width:auto;">
                                ${levels.map(l => `<option value="${api.esc(l.id)}"${selected.niveau_defaut === l.id ? ' selected' : ''}>Promouvoir vers : ${api.esc(l.label || l.id)}</option>`).join('')}
                            </select>
                            <button type="button" class="adm-btn adm-btn-ok" data-cls-act="promote">🎓 Promouvoir</button>
                        </div>
                    </div>

                    ${state.members.length === 0
                        ? `<div class="adm-note" style="margin-top:10px;">Aucun élève inscrit pour le moment (code <code>${api.esc(selected.code_invitation)}</code>).</div>`
                        : `<div class="adm-table-wrap" style="margin-top:10px;"><table class="adm-table">
                            <thead><tr><th>Élève</th><th>Classe / Filière</th><th>XP</th><th>Dernière cnx</th><th>Actions</th></tr></thead>
                            <tbody>
                                ${state.members.map(m => `<tr>
                                    <td><b>${api.esc(m.username)}</b><br><small>${api.esc(m.email)}</small></td>
                                    <td>${api.esc(m.niveau || '—')}${m.filiere ? ' · ' + api.esc(m.filiere) : ''}</td>
                                    <td>${api.esc(m.xp || 0)} XP</td>
                                    <td><small>${api.esc(api.fmtDate(m.derniere_cnx))}</small></td>
                                    <td style="white-space:nowrap;">
                                        ${otherActiveClasses.length > 0 ? `<button type="button" class="adm-ico-btn" data-cls-move="${api.esc(m.id)}" title="Transférer vers une autre classe">↪</button>` : ''}
                                        <button type="button" class="adm-ico-btn danger" data-cls-rm="${api.esc(m.id)}" title="Retirer de la classe">✕</button>
                                    </td>
                                </tr>`).join('')}
                            </tbody>
                        </table></div>`}

                    ${state.invitations.length > 0 ? `<div class="adm-note" style="margin-top:10px;">
                        <b>✉️ Invitations envoyées, en attente d'acceptation (${state.invitations.length}) :</b>
                        ${state.invitations.map(inv => `<span style="display:inline-flex; align-items:center; gap:4px; margin:2px 8px 2px 0;">${api.esc(inv.username)} <small>(invitation envoyée)</small> <button type="button" class="adm-ico-btn danger" data-cls-inv-cancel="${api.esc(inv.id)}" title="Annuler l'invitation">✕</button></span>`).join('')}
                        <br><small>Aucune donnée de l'élève n'est visible avant son acceptation.</small>
                    </div>` : ''}

                    <div class="adm-toolbar" style="margin-top:12px; padding-top:12px; border-top:1px solid rgba(145,173,255,0.16);">
                        <strong style="font-size:0.9rem;">➕ Ajouter un élève :</strong>
                        <input class="adm-input" type="email" id="admClsAddEmail" placeholder="email.eleve@exemple.fr" style="max-width:240px;">
                        <label class="adm-hint" style="display:inline-flex; align-items:center; gap:5px; cursor:pointer;">
                            <input type="checkbox" id="admClsAddAlign"> Aligner niveau/filière
                        </label>
                        <button type="button" class="adm-btn adm-btn-ok" data-cls-act="add_member">+ Ajouter</button>
                        <button type="button" class="adm-btn adm-btn-ghost adm-right" data-cls-act="toggle_batch">${state.batchOpen ? '✕ Fermer import lot' : '📥 Import par lot'}</button>
                    </div>

                    ${state.batchOpen ? `
                        <div style="margin-top:10px; padding:12px; border-radius:10px; background:rgba(8,13,32,0.55); border:1px solid rgba(145,173,255,0.16);">
                            <p class="adm-hint" style="margin-bottom:8px;">Collez jusqu'à 60 adresses e-mail (une par ligne ou séparées par virgules / points-virgules).</p>
                            <textarea class="adm-textarea" id="admClsBatchEmails" rows="3" placeholder="eleve1@ecole.fr&#10;eleve2@ecole.fr"></textarea>
                            <div class="adm-toolbar" style="margin-top:8px; margin-bottom:0;">
                                <label class="adm-hint" style="display:inline-flex; align-items:center; gap:5px; cursor:pointer;">
                                    <input type="checkbox" id="admClsBatchAlign"> Aligner leur niveau/filière
                                </label>
                                <button type="button" class="adm-btn adm-btn-ok adm-right" data-cls-act="add_batch">📥 Importer</button>
                            </div>
                            ${state.batchResult ? `<div class="adm-note ${state.batchResult.notFound.length ? 'warn' : ''}" style="margin-top:8px;">
                                <b>Bilan :</b> ${api.esc(state.batchResult.addedCount)} ajouté(s), ${state.batchResult.invitedCount ? api.esc(state.batchResult.invitedCount) + ' invitation(s) envoyée(s), ' : ''}${api.esc(state.batchResult.already.length)} déjà inscrit(s)${state.batchResult.notFound.length ? (', ' + api.esc(state.batchResult.notFound.length) + ' introuvable(s)') : ''}.
                            </div>` : ''}
                        </div>
                    ` : ''}
                </div>
            ` : ''}
        `;
    }

    function renderAssignmentsTab(api) {
        if (!state.asgnLoaded && !state.asgnLoading) {
            setTimeout(loadAssignments, 0);
        }
        return `
            <div class="adm-card" style="margin-top:14px;">
                <div class="adm-toolbar">
                    <h3 style="margin:0;">🎯 Missions &amp; Devoirs (${state.assignments.length})</h3>
                    <select class="adm-select" id="admAsgnFilterCls" style="width:auto; min-width:180px;">
                        <option value="0">Toutes les classes</option>
                        ${state.items.map(c => `<option value="${Number(c.id)}"${state.asgnClasseId === Number(c.id) ? ' selected' : ''}>${api.esc(c.nom)}</option>`).join('')}
                    </select>
                    <button type="button" class="adm-btn adm-btn-ghost" data-cls-act="toggle_asgn_inactive">${state.asgnIncludeInactive ? '👁 Masquer archivées' : '📦 Voir archivées'}</button>
                    <a class="adm-btn adm-right" href="prof.php?tab=assignments">🎓 + Créer / Suivre dans Interface Prof</a>
                </div>
                ${state.asgnLoading && !state.assignments.length
                    ? '<div class="adm-note" style="margin-top:10px;">Chargement des missions…</div>'
                    : (state.assignments.length === 0
                        ? '<div class="adm-note" style="margin-top:10px;">Aucune mission trouvée sur ce filtre.</div>'
                        : `<div class="adm-table-wrap" style="margin-top:10px;"><table class="adm-table">
                            <thead><tr><th>Mission</th><th>Classe / Prof</th><th>Matière &amp; Cible</th><th>Complétion</th><th>Échéance</th><th>Actions</th></tr></thead>
                            <tbody>
                                ${state.assignments.map(a => {
                                    const st = a.stats || {};
                                    return `<tr${!a.actif ? ' style="opacity:0.65;"' : ''}>
                                        <td><b>${api.esc(a.titre)}</b>${a.joueurId ? `<br><small class="adm-hint">👤 ${api.esc(a.eleveNom || ('#' + a.joueurId))}</small>` : ''}</td>
                                        <td><b>${api.esc(a.classeNom)}</b><br><small class="adm-hint">${api.esc(a.profNom || '—')}</small></td>
                                        <td>${api.esc(a.matiereNom)} (${api.esc(a.niveau || '—')})<br><small class="adm-hint">+${api.esc(a.recompenseXp)} XP · +${api.esc(a.recompenseCoins)} 🪙</small></td>
                                        <td><b>${api.esc(st.completedCount || 0)} / ${api.esc(st.totalTargets || 0)}</b> (${api.esc(st.completionPct || 0)}%)</td>
                                        <td><small>${a.dateEcheance ? api.esc(api.fmtDate(a.dateEcheance)) : '—'}</small></td>
                                        <td style="white-space:nowrap;">
                                            <button type="button" class="adm-ico-btn" data-asgn-toggle="${Number(a.id)}" title="${a.actif ? 'Archiver' : 'Réactiver'}">${a.actif ? '📦' : '♻️'}</button>
                                            <button type="button" class="adm-ico-btn danger" data-asgn-del="${Number(a.id)}" title="Supprimer">🗑</button>
                                        </td>
                                    </tr>`;
                                }).join('')}
                            </tbody>
                        </table></div>`)}
            </div>
        `;
    }

    function renderMessagesTab(api) {
        if (!state.msgLoaded && !state.msgLoading) {
            setTimeout(loadMessages, 0);
        }
        return `
            <div class="adm-card" style="margin-top:14px;">
                <div class="adm-toolbar">
                    <h3 style="margin:0;">💬 Annonces &amp; Messages professeurs (${state.messages.length})</h3>
                    <select class="adm-select" id="admMsgFilterCls" style="width:auto; min-width:180px;">
                        <option value="0">Toutes les classes</option>
                        ${state.items.map(c => `<option value="${Number(c.id)}"${state.msgClasseId === Number(c.id) ? ' selected' : ''}>${api.esc(c.nom)}</option>`).join('')}
                    </select>
                    <a class="adm-btn adm-right" href="prof.php?tab=messages">🎓 + Publier dans Interface Prof</a>
                </div>
                ${state.msgLoading && !state.messages.length
                    ? '<div class="adm-note" style="margin-top:10px;">Chargement des messages…</div>'
                    : (state.messages.length === 0
                        ? '<div class="adm-note" style="margin-top:10px;">Aucun message publié sur ce filtre.</div>'
                        : `<div class="adm-table-wrap" style="margin-top:10px;"><table class="adm-table">
                            <thead><tr><th>Message</th><th>Classe / Prof</th><th>Portée</th><th>Lecture</th><th>Actions</th></tr></thead>
                            <tbody>
                                ${state.messages.map(m => `<tr>
                                    <td style="max-width:380px;">${m.epingle ? '📌 ' : ''}<b>${api.esc(m.titre)}</b><br><small class="adm-hint">${api.esc(String(m.contenu || '').slice(0, 140))}${String(m.contenu || '').length > 140 ? '…' : ''}</small></td>
                                    <td><b>${api.esc(m.classeNom)}</b><br><small class="adm-hint">${api.esc(m.profNom || '—')} · ${api.esc(api.fmtDate(m.createdAt))}</small></td>
                                    <td>${m.joueurId ? ('👤 ' + api.esc(m.eleveNom || ('#' + m.joueurId))) : '🏫 Toute la classe'}</td>
                                    <td>${api.esc(m.readCount || 0)} / ${api.esc(m.targetCount || 0)}</td>
                                    <td style="white-space:nowrap;">
                                        <button type="button" class="adm-ico-btn" data-msg-pin="${Number(m.id)}" title="${m.epingle ? 'Désépingler' : 'Épingler'}">📌</button>
                                        <button type="button" class="adm-ico-btn danger" data-msg-del="${Number(m.id)}" title="Supprimer">🗑</button>
                                    </td>
                                </tr>`).join('')}
                            </tbody>
                        </table></div>`)}
            </div>
        `;
    }

    function render() {
        const root = document.getElementById('admClassesRoot');
        if (!root) return;
        const api = getApi();
        if (!api.isSqlMode()) {
            root.innerHTML = `<div class="adm-card">
                <h2 style="margin-top:0;">🏫 Classes, Profs &amp; Missions</h2>
                <div class="adm-note warn">La gestion des classes avec codes d'invitation nécessite le mode <b>🟢 SQL Prioritaire</b>.</div>
            </div>`;
            return;
        }

        const studentsMod = window.EduAdminStudentsClasses;
        const canStudents = isAdminUser() && Boolean(studentsMod);
        if (state.subTab === 'students' && !canStudents) state.subTab = 'classes';
        const bodyHtml = state.subTab === 'assignments'
            ? renderAssignmentsTab(api)
            : (state.subTab === 'messages'
                ? renderMessagesTab(api)
                : (state.subTab === 'students'
                    ? studentsMod.render({ api, classes: state.items, levels: getLevels(), rerender: render, reloadClasses: loadList })
                    : renderClassesTab(api)));

        root.innerHTML = `
            <div class="adm-card">
                <div class="adm-toolbar">
                    <div>
                        <h2 style="margin:0;">🏫 Administration des Classes &amp; Espace Prof</h2>
                        <p class="adm-hint" style="margin:3px 0 0;">Pilotez toutes les classes, réaffectez les professeurs, supervisez les missions/annonces ou basculez vers l'Interface Prof complète.</p>
                    </div>
                    <div class="adm-right" style="display:flex; gap:8px; flex-wrap:wrap;">
                        <a class="adm-btn" href="prof.php">🎓 Ouvrir l'Interface Prof</a>
                        <button type="button" class="adm-btn adm-btn-ghost" data-cls-act="refresh" ${state.loading ? 'disabled' : ''}>↻ Actualiser</button>
                    </div>
                </div>
                ${state.error ? `<div class="adm-note warn" style="margin-top:8px;">⚠️ ${api.esc(state.error)}</div>` : ''}
                <div style="display:flex; gap:8px; flex-wrap:wrap; margin-top:12px;">
                    <button type="button" class="adm-btn ${state.subTab === 'classes' ? '' : 'adm-btn-ghost'}" data-cls-subtab="classes">🏫 Classes &amp; Groupes (${state.items.length})</button>
                    <button type="button" class="adm-btn ${state.subTab === 'assignments' ? '' : 'adm-btn-ghost'}" data-cls-subtab="assignments">🎯 Missions &amp; Devoirs</button>
                    <button type="button" class="adm-btn ${state.subTab === 'messages' ? '' : 'adm-btn-ghost'}" data-cls-subtab="messages">💬 Annonces &amp; Messages</button>
                    ${canStudents ? `<button type="button" class="adm-btn ${state.subTab === 'students' ? '' : 'adm-btn-ghost'}" data-cls-subtab="students">👥 Élèves &amp; classes</button>` : ''}
                </div>
            </div>
            ${bodyHtml}
        `;

        bindEvents(root);
        if (state.subTab === 'students' && studentsMod) studentsMod.bind(root);
    }

    function bindEvents(root) {
        const api = getApi();
        root.querySelectorAll('[data-cls-subtab]').forEach(b => b.addEventListener('click', () => {
            state.subTab = b.getAttribute('data-cls-subtab');
            render();
        }));
        root.querySelectorAll('[data-cls-act]').forEach(b => b.addEventListener('click', () => handleAction(b.getAttribute('data-cls-act'))));
        root.querySelectorAll('[data-cls-archfilter]').forEach(b => b.addEventListener('click', () => {
            state.showArchived = b.getAttribute('data-cls-archfilter') === '1';
            render();
        }));

        const profFilt = document.getElementById('admClsFilterProf');
        if (profFilt) profFilt.addEventListener('change', () => { state.filterProfId = Number(profFilt.value) || 0; render(); });
        const searchEl = document.getElementById('admClsSearch');
        if (searchEl) {
            searchEl.addEventListener('input', () => {
                state.search = searchEl.value;
                render();
                const again = document.getElementById('admClsSearch');
                if (again) { again.focus(); again.setSelectionRange(again.value.length, again.value.length); }
            });
        }

        root.querySelectorAll('[data-cls-setprof]').forEach(sel => sel.addEventListener('change', () => setTeacher(parseInt(sel.getAttribute('data-cls-setprof'), 10), Number(sel.value) || 0)));
        root.querySelectorAll('[data-cls-filterprof]').forEach(b => b.addEventListener('click', () => {
            state.filterProfId = Number(b.getAttribute('data-cls-filterprof')) || 0;
            state.showArchived = false;
            render();
        }));
        root.querySelectorAll('[data-cls-open]').forEach(b => b.addEventListener('click', () => openMembers(parseInt(b.getAttribute('data-cls-open'), 10))));
        root.querySelectorAll('[data-cls-edit]').forEach(b => b.addEventListener('click', () => {
            const id = parseInt(b.getAttribute('data-cls-edit'), 10);
            const found = state.items.find(c => Number(c.id) === id);
            if (found) { state.editing = found; state.formOpen = true; render(); }
        }));
        root.querySelectorAll('[data-cls-dup]').forEach(b => b.addEventListener('click', () => duplicateClass(parseInt(b.getAttribute('data-cls-dup'), 10))));
        root.querySelectorAll('[data-cls-link]').forEach(b => b.addEventListener('click', () => copyJoinLink(b.getAttribute('data-cls-link'))));
        root.querySelectorAll('[data-cls-regen]').forEach(b => b.addEventListener('click', () => regenCode(parseInt(b.getAttribute('data-cls-regen'), 10))));
        root.querySelectorAll('[data-cls-arch]').forEach(b => b.addEventListener('click', () => archiveClass(parseInt(b.getAttribute('data-cls-arch'), 10), b.getAttribute('data-arch-val') === '1')));
        root.querySelectorAll('[data-cls-del]').forEach(b => b.addEventListener('click', () => deleteClass(parseInt(b.getAttribute('data-cls-del'), 10))));
        root.querySelectorAll('[data-cls-rm]').forEach(b => b.addEventListener('click', () => removeMember(parseInt(b.getAttribute('data-cls-rm'), 10))));
        root.querySelectorAll('[data-cls-inv-cancel]').forEach(b => b.addEventListener('click', () => cancelInvitation(parseInt(b.getAttribute('data-cls-inv-cancel'), 10))));
        root.querySelectorAll('[data-cls-move]').forEach(b => b.addEventListener('click', () => transferSingleMember(parseInt(b.getAttribute('data-cls-move'), 10))));

        const asgnCls = document.getElementById('admAsgnFilterCls');
        if (asgnCls) asgnCls.addEventListener('change', () => { state.asgnClasseId = Number(asgnCls.value) || 0; loadAssignments(); });
        root.querySelectorAll('[data-asgn-toggle]').forEach(b => b.addEventListener('click', () => toggleAssignment(parseInt(b.getAttribute('data-asgn-toggle'), 10))));
        root.querySelectorAll('[data-asgn-del]').forEach(b => b.addEventListener('click', () => deleteAssignment(parseInt(b.getAttribute('data-asgn-del'), 10))));

        const msgCls = document.getElementById('admMsgFilterCls');
        if (msgCls) msgCls.addEventListener('change', () => { state.msgClasseId = Number(msgCls.value) || 0; loadMessages(); });
        root.querySelectorAll('[data-msg-pin]').forEach(b => b.addEventListener('click', () => pinMessage(parseInt(b.getAttribute('data-msg-pin'), 10))));
        root.querySelectorAll('[data-msg-del]').forEach(b => b.addEventListener('click', () => deleteMessage(parseInt(b.getAttribute('data-msg-del'), 10))));
    }

    async function loadList() {
        const api = getApi();
        if (!api.isSqlMode()) { render(); return; }
        state.loading = true;
        state.error = '';
        render();
        try {
            const results = await Promise.all([
                api.post('classes.php', { action: 'list', includeArchived: 1 }),
                api.post('classes.php', { action: 'teachers' }).catch(() => ({ items: [] })),
            ]);
            state.items = Array.isArray(results[0].items) ? results[0].items : [];
            state.teachers = Array.isArray(results[1].items) ? results[1].items : [];
            state.loaded = true;
        } catch (err) {
            state.error = (err && err.message) || 'Impossible de charger les classes.';
        } finally {
            state.loading = false;
            render();
        }
    }

    async function loadAssignments() {
        const api = getApi();
        state.asgnLoading = true;
        render();
        try {
            const res = await api.post('assignments.php', {
                action: 'list',
                classeId: state.asgnClasseId || 0,
                includeInactive: state.asgnIncludeInactive ? 1 : 0,
            });
            state.assignments = Array.isArray(res.assignments) ? res.assignments : [];
            state.asgnLoaded = true;
        } catch (err) {
            api.toast((err && err.message) || 'Impossible de charger les missions.', 'err');
        } finally {
            state.asgnLoading = false;
            render();
        }
    }

    async function loadMessages() {
        const api = getApi();
        state.msgLoading = true;
        render();
        try {
            const res = await api.post('teacher-messages.php', {
                action: 'list',
                classeId: state.msgClasseId || 0,
            });
            state.messages = Array.isArray(res.messages) ? res.messages : [];
            state.msgLoaded = true;
        } catch (err) {
            api.toast((err && err.message) || 'Impossible de charger les messages.', 'err');
        } finally {
            state.msgLoading = false;
            render();
        }
    }

    async function openMembers(id) {
        const api = getApi();
        state.selectedId = id;
        state.batchResult = null;
        try {
            const res = await api.post('classes.php', { action: 'members', classeId: id });
            state.members = Array.isArray(res.members) ? res.members : [];
            state.invitations = Array.isArray(res.invitations) ? res.invitations : [];
        } catch (err) {
            api.toast((err && err.message) || 'Impossible de charger les élèves.', 'err');
            state.members = [];
            state.invitations = [];
        }
        render();
    }

    async function setTeacher(id, profId) {
        const api = getApi();
        const cls = state.items.find(c => Number(c.id) === id);
        const t = state.teachers.find(x => Number(x.id) === profId);
        if (!profId && !confirm('Laisser « ' + (cls ? cls.nom : '') + ' » sans enseignant responsable ? Seuls les administrateurs pourront la gérer.')) {
            render();
            return;
        }
        try {
            await api.post('classes.php', { action: 'set_teacher', id, profId });
            api.toast('« ' + (cls ? cls.nom : 'Classe') + ' » → ' + (t ? t.username : 'aucun responsable') + ' ✔', 'ok');
            await loadList();
        } catch (err) {
            api.toast((err && err.message) || 'Attribution impossible.', 'err');
            render();
        }
    }

    async function reassignAll() {
        const api = getApi();
        const from = Number((document.getElementById('admReassignFrom') || {}).value) || 0;
        const to = Number((document.getElementById('admReassignTo') || {}).value) || 0;
        const includeArchived = Boolean((document.getElementById('admReassignArch') || {}).checked);
        if (!from || !to || from === to) { api.toast('Choisissez deux enseignants différents.', 'err'); return; }
        const name = id => ((state.teachers.find(t => Number(t.id) === id) || {}).username || '#' + id);
        if (!confirm(`Transférer toutes les classes${includeArchived ? '' : ' actives'} de ${name(from)} vers ${name(to)} ?`)) return;
        try {
            const res = await api.post('classes.php', { action: 'reassign_all', fromProfId: from, toProfId: to, includeArchived });
            api.toast(`${res.updated || 0} classe(s) transférée(s) à ${name(to)} ✔`, 'ok');
            await loadList();
        } catch (err) {
            api.toast((err && err.message) || 'Transfert impossible.', 'err');
        }
    }

    async function copyJoinLink(code) {
        const api = getApi();
        const url = buildJoinUrl(code);
        try {
            if (navigator.clipboard && navigator.clipboard.writeText) {
                await navigator.clipboard.writeText(url);
                api.toast('Lien d\'invitation copié ✔', 'ok');
            } else {
                prompt('Lien d\'invitation :', url);
            }
        } catch (_e) {
            prompt('Lien d\'invitation :', url);
        }
    }

    async function duplicateClass(id) {
        const api = getApi();
        const src = state.items.find(c => Number(c.id) === id);
        if (!src) return;
        const nom = prompt('Nom de la nouvelle classe (copie de « ' + src.nom + ' ») :', src.nom + ' (Groupe 2)');
        if (!nom || !nom.trim()) return;
        const copyMembers = confirm('Copier aussi les élèves déjà inscrits dans cette nouvelle classe ?');
        try {
            const res = await api.post('classes.php', { action: 'duplicate', id, nom: nom.trim(), copyMembers });
            api.toast('Classe dupliquée — Code : ' + res.code + ' ✔', 'ok');
            await loadList();
        } catch (err) {
            api.toast((err && err.message) || 'Duplication impossible.', 'err');
        }
    }

    async function archiveClass(id, archivee) {
        const api = getApi();
        if (!confirm(archivee ? 'Archiver cette classe ? Les nouvelles inscriptions seront fermées.' : 'Réactiver cette classe ?')) return;
        try {
            await api.post('classes.php', { action: 'archive', id, archivee });
            api.toast(archivee ? 'Classe archivée ✔' : 'Classe réactivée ✔', 'ok');
            await loadList();
        } catch (err) {
            api.toast((err && err.message) || 'Opération impossible.', 'err');
        }
    }

    async function regenCode(id) {
        const api = getApi();
        if (!confirm('Régénérer le code d\'invitation ? L\'ancien code ne fonctionnera plus pour de nouveaux élèves.')) return;
        try {
            const res = await api.post('classes.php', { action: 'regen_code', id });
            api.toast('Nouveau code : ' + res.code, 'ok');
            await loadList();
        } catch (err) {
            api.toast((err && err.message) || 'Erreur régénération code.', 'err');
        }
    }

    async function deleteClass(id) {
        const api = getApi();
        if (!confirm('Supprimer cette classe ? (Les comptes élèves et leur progression sont conservés.)')) return;
        try {
            await api.post('classes.php', { action: 'delete', id });
            if (state.selectedId === id) { state.selectedId = 0; state.members = []; state.invitations = []; }
            api.toast('Classe supprimée ✔', 'ok');
            await loadList();
        } catch (err) {
            api.toast((err && err.message) || 'Suppression impossible.', 'err');
        }
    }

    async function removeMember(joueurId) {
        const api = getApi();
        if (!state.selectedId) return;
        try {
            await api.post('classes.php', { action: 'remove_member', classeId: state.selectedId, joueurId });
            api.toast('Élève retiré de la classe ✔', 'ok');
            await openMembers(state.selectedId);
            await loadList();
        } catch (err) {
            api.toast((err && err.message) || 'Action impossible.', 'err');
        }
    }

    async function cancelInvitation(invitationId) {
        const api = getApi();
        if (!state.selectedId || !invitationId) return;
        try {
            await api.post('classes.php', { action: 'cancel_invitation', classeId: state.selectedId, invitationId });
            api.toast('Invitation annulée ✔', 'ok');
            await openMembers(state.selectedId);
        } catch (err) {
            api.toast((err && err.message) || 'Action impossible.', 'err');
        }
    }

    async function transferSingleMember(joueurId) {
        const api = getApi();
        if (!state.selectedId) return;
        const others = state.items.filter(c => Number(c.id) !== Number(state.selectedId) && !Number(c.archivee));
        if (!others.length) return;
        const choices = others.map((c, idx) => (idx + 1) + '. ' + c.nom).join('\n');
        const pick = prompt('Déplacer cet élève vers quelle classe ? Entrez le numéro :\n' + choices, '1');
        const idx = parseInt(String(pick || ''), 10) - 1;
        if (isNaN(idx) || idx < 0 || idx >= others.length) return;
        try {
            await api.post('classes.php', {
                action: 'transfer_member',
                fromClasseId: state.selectedId,
                toClasseId: Number(others[idx].id),
                joueurIds: [joueurId],
                mode: 'move',
            });
            api.toast('Élève déplacé vers « ' + others[idx].nom + ' » ✔', 'ok');
            await openMembers(state.selectedId);
            await loadList();
        } catch (err) {
            api.toast((err && err.message) || 'Transfert impossible.', 'err');
        }
    }

    async function toggleAssignment(id) {
        const api = getApi();
        const found = state.assignments.find(a => Number(a.id) === id);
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
            await loadAssignments();
        } catch (err) {
            api.toast((err && err.message) || 'Action impossible.', 'err');
        }
    }

    async function deleteAssignment(id) {
        const api = getApi();
        if (!confirm('Supprimer définitivement cette mission ?')) return;
        try {
            await api.post('assignments.php', { action: 'delete', devoirId: id });
            api.toast('Mission supprimée ✔', 'ok');
            await loadAssignments();
        } catch (err) {
            api.toast((err && err.message) || 'Suppression impossible.', 'err');
        }
    }

    async function pinMessage(id) {
        const api = getApi();
        try {
            await api.post('teacher-messages.php', { action: 'toggle_pin', messageId: id });
            await loadMessages();
        } catch (err) {
            api.toast((err && err.message) || 'Action impossible.', 'err');
        }
    }

    async function deleteMessage(id) {
        const api = getApi();
        if (!confirm('Supprimer ce message pour tous ses destinataires ?')) return;
        try {
            await api.post('teacher-messages.php', { action: 'delete', messageId: id });
            api.toast('Message supprimé ✔', 'ok');
            await loadMessages();
        } catch (err) {
            api.toast((err && err.message) || 'Suppression impossible.', 'err');
        }
    }

    async function handleAction(act) {
        const api = getApi();
        if (act === 'refresh') {
            await loadList();
            if (state.subTab === 'assignments') await loadAssignments();
            if (state.subTab === 'messages') await loadMessages();
            if (state.subTab === 'students' && window.EduAdminStudentsClasses) { window.EduAdminStudentsClasses.reload(); render(); }
            return;
        }
        if (act === 'toggle_teachers') {
            state.teachersOpen = !state.teachersOpen;
            render();
            return;
        }
        if (act === 'reassign_all') {
            await reassignAll();
            return;
        }
        if (act === 'open_create') {
            state.editing = null;
            state.formOpen = true;
            render();
            return;
        }
        if (act === 'close_form') {
            state.editing = null;
            state.formOpen = false;
            render();
            return;
        }
        if (act === 'save_form') {
            const nom = String((document.getElementById('admClsNom') || {}).value || '').trim();
            if (!nom) { api.toast('Donnez un nom à la classe.', 'err'); return; }
            const payload = {
                action: state.editing ? 'update' : 'create',
                nom,
                niveauDefaut: (document.getElementById('admClsNiv') || {}).value || '',
                filiereDefaut: (document.getElementById('admClsFil') || {}).value || '',
                matierePrincipale: (document.getElementById('admClsMat') || {}).value || '',
                anneeScolaire: String((document.getElementById('admClsAnnee') || {}).value || '').trim(),
                description: String((document.getElementById('admClsDesc') || {}).value || '').trim(),
            };
            const profEl = document.getElementById('admClsProf');
            if (profEl && Number(profEl.value) > 0) {
                payload.profId = Number(profEl.value);
            }
            if (state.editing) payload.id = Number(state.editing.id);
            try {
                const res = await api.post('classes.php', payload);
                const wasCreate = !state.editing;
                state.editing = null;
                state.formOpen = false;
                api.toast(wasCreate ? `Classe créée — Code : ${res.code} ✔` : 'Classe mise à jour ✔', 'ok');
                await loadList();
            } catch (err) {
                api.toast((err && err.message) || 'Enregistrement impossible.', 'err');
            }
            return;
        }
        if (act === 'export_csv' && state.selectedId) {
            try {
                const res = await api.post('teacher.php', { action: 'export_class_csv', classeId: state.selectedId });
                const blob = new Blob([res.csv], { type: 'text/csv;charset=utf-8' });
                const url = URL.createObjectURL(blob);
                const a = document.createElement('a');
                a.href = url;
                a.download = res.filename || 'classe.csv';
                document.body.appendChild(a);
                a.click();
                document.body.removeChild(a);
                setTimeout(() => URL.revokeObjectURL(url), 1000);
                api.toast(`Export CSV téléchargé (${res.count || 0} élèves) ✔`, 'ok');
            } catch (err) {
                api.toast((err && err.message) || 'Export CSV impossible.', 'err');
            }
            return;
        }
        if (act === 'add_member' && state.selectedId) {
            const email = String((document.getElementById('admClsAddEmail') || {}).value || '').trim();
            const alignLevel = Boolean((document.getElementById('admClsAddAlign') || {}).checked);
            if (!email) { api.toast('Saisissez un e-mail élève.', 'err'); return; }
            try {
                const res = await api.post('classes.php', { action: 'add_member', classeId: state.selectedId, email, alignLevel });
                if (res.invited) {
                    api.toast('Invitation envoyée à ' + ((res.invitation && res.invitation.username) || email) + ' : l\'élève doit l\'accepter depuis son tableau de bord ✉️', 'ok');
                } else {
                    api.toast((res.already ? 'Déjà inscrit : ' : 'Élève ajouté : ') + ((res.member && res.member.username) || email) + ' ✔', 'ok');
                }
                await openMembers(state.selectedId);
                await loadList();
            } catch (err) {
                api.toast((err && err.message) || 'Ajout impossible.', 'err');
            }
            return;
        }
        if (act === 'toggle_batch') {
            state.batchOpen = !state.batchOpen;
            render();
            return;
        }
        if (act === 'add_batch' && state.selectedId) {
            const emails = String((document.getElementById('admClsBatchEmails') || {}).value || '').trim();
            const alignLevel = Boolean((document.getElementById('admClsBatchAlign') || {}).checked);
            if (!emails) { api.toast('Collez au moins un e-mail.', 'err'); return; }
            try {
                const res = await api.post('classes.php', { action: 'add_members_batch', classeId: state.selectedId, emails, alignLevel });
                state.batchResult = {
                    addedCount: Number(res.addedCount || 0),
                    invitedCount: Number(res.invitedCount || 0),
                    already: Array.isArray(res.already) ? res.already : [],
                    notFound: Array.isArray(res.notFound) ? res.notFound : [],
                };
                api.toast(Number(res.invitedCount || 0) > 0
                    ? `${res.invitedCount} invitation(s) envoyée(s), ${res.addedCount || 0} élève(s) ajouté(s) ✔`
                    : `${res.addedCount || 0} élève(s) ajouté(s) ✔`, 'ok');
                await openMembers(state.selectedId);
                await loadList();
            } catch (err) {
                api.toast((err && err.message) || 'Import par lot impossible.', 'err');
            }
            return;
        }
        if (act === 'toggle_asgn_inactive') {
            state.asgnIncludeInactive = !state.asgnIncludeInactive;
            await loadAssignments();
            return;
        }
        if (act === 'promote' && state.selectedId) {
            const toNiveau = (document.getElementById('admClsPromoteTo') || {}).value || '';
            if (!toNiveau) return;
            if (!confirm(`Passer tous les élèves de cette classe au niveau « ${toNiveau} » ?`)) return;
            try {
                const res = await api.post('members.php', { action: 'promote_batch', classeId: state.selectedId, toNiveau });
                api.toast(`${res.promoted || 0} élève(s) promu(s) vers ${toNiveau} ✔`, 'ok');
                await openMembers(state.selectedId);
                await loadList();
            } catch (err) {
                api.toast((err && err.message) || 'Promotion impossible.', 'err');
            }
        }
    }

    window.EduAdminClassesPanel = {
        renderShell() {
            return '<div id="admClassesRoot"><div class="adm-card"><div class="adm-note">Chargement des classes…</div></div></div>';
        },
        mount(forceRefresh) {
            render();
            if (!state.loaded || forceRefresh) loadList();
        },
    };
})();

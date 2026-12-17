/* =============================================================================
   JS/ADMIN/STUDENTS-CLASSES-PANEL.JS — EDUQUEST v3.3.0
   Sous-onglet « 👥 Élèves & classes » du cockpit Classes (administrateur uniquement) :
   - recherche d'élèves (nom, e-mail, niveau), filtre « sans classe » ou « dans la classe X » ;
   - sélection multiple puis ajout / déplacement / retrait manuel (`api/classes.php`,
     action `admin_students_apply`), avec option d'alignement du niveau/filière ;
   - CONSENTEMENT : chaque inscription affiche son origine. « ✉ » = ajoutée par un adulte
     (e-mail, admin), non consentie par l'élève ; un déplacement conserve cette origine,
     un ajout par l'admin crée une inscription non consentie.
   Le module est rendu et câblé par `js/admin/classes-panel.js` (render / bind).
   ============================================================================= */

(function () {
    'use strict';

    const PAGE = 100;

    const st = {
        loaded: false,
        loading: false,
        q: '',
        niveau: '',
        filter: 'all', // 'all' | 'none' | 'class'
        classeId: 0,
        offset: 0,
        items: [],
        total: 0,
        selected: new Set(),
        op: 'move',
        toClasseId: 0,
        fromClasseId: 0,
        alignLevel: false,
    };

    let ctx = null; // { api, classes, levels, rerender, reloadClasses }

    function rerender() { if (ctx && ctx.rerender) ctx.rerender(); }

    async function load() {
        if (!ctx) return;
        const api = ctx.api;
        st.loading = true;
        rerender();
        try {
            const res = await api.post('classes.php', {
                action: 'admin_students',
                q: st.q,
                niveau: st.niveau,
                filter: st.filter,
                classeId: st.classeId,
                limit: PAGE,
                offset: st.offset,
            });
            st.items = Array.isArray(res.items) ? res.items : [];
            st.total = Number(res.total || 0);
            st.loaded = true;
            // Une sélection ne survit qu'aux élèves encore affichés
            const visible = new Set(st.items.map(s => Number(s.id)));
            st.selected.forEach(id => { if (!visible.has(id)) st.selected.delete(id); });
        } catch (err) {
            api.toast((err && err.message) || 'Impossible de charger les élèves.', 'err');
        } finally {
            st.loading = false;
            rerender();
        }
    }

    function classChip(api, c) {
        return c.parProf
            ? `<span class="adm-badge adm-badge-custom" style="text-transform:none;" title="Ajouté par un adulte (e-mail / admin) : inscription non consentie par l'élève">✉ ${api.esc(c.nom)}</span>`
            : `<span class="adm-badge adm-badge-system" style="text-transform:none;" title="Rejoint avec le code d'invitation (consentie)">${api.esc(c.nom)}</span>`;
    }

    function render(context) {
        ctx = context;
        const api = ctx.api;
        if (!st.loaded && !st.loading) setTimeout(load, 0);
        const classes = (ctx.classes || []).filter(c => !Number(c.archivee));
        const levels = ctx.levels || [];
        const allChecked = st.items.length > 0 && st.items.every(s => st.selected.has(Number(s.id)));
        const nbSel = st.selected.size;
        const pageEnd = Math.min(st.offset + st.items.length, st.total);

        return `
            <div class="adm-card" style="margin-top:14px;">
                <div class="adm-toolbar">
                    <h3 style="margin:0;">👥 Élèves &amp; classes (${api.esc(st.total)})</h3>
                    <input type="search" class="adm-input" id="admStuQ" style="max-width:220px;" placeholder="🔍 Nom ou e-mail…" value="${api.esc(st.q)}" autocomplete="off" data-lpignore="true">
                    <select class="adm-select" id="admStuFilter" style="width:auto; min-width:200px;">
                        <option value="all"${st.filter === 'all' ? ' selected' : ''}>Tous les élèves</option>
                        <option value="none"${st.filter === 'none' ? ' selected' : ''}>Sans aucune classe</option>
                        ${classes.map(c => `<option value="class:${Number(c.id)}"${st.filter === 'class' && st.classeId === Number(c.id) ? ' selected' : ''}>Dans « ${api.esc(c.nom)} »</option>`).join('')}
                    </select>
                    <select class="adm-select" id="admStuNiv" style="width:auto; min-width:150px;">
                        <option value="">Tous niveaux</option>
                        ${levels.map(l => `<option value="${api.esc(l.id)}"${st.niveau === l.id ? ' selected' : ''}>${api.esc(l.label || l.id)}</option>`).join('')}
                    </select>
                    <button type="button" class="adm-btn adm-btn-ghost" data-stu-act="search">Rechercher</button>
                </div>
                <p class="adm-hint" style="margin:6px 0 0;">✉ = inscription faite par un adulte (e-mail ou admin), non consentie par l'élève : son enseignant ne peut pas réinitialiser son mot de passe. Un déplacement garde l'origine de l'inscription ; un ajout par l'admin est non consenti.</p>

                <div class="adm-toolbar" style="margin-top:12px; padding:10px; border-radius:10px; background:rgba(8,13,32,0.55); border:1px solid rgba(145,173,255,0.16);">
                    <strong style="font-size:0.9rem;">${nbSel} sélectionné(s) :</strong>
                    <select class="adm-select" id="admStuOp" style="width:auto;">
                        <option value="move"${st.op === 'move' ? ' selected' : ''}>Déplacer vers…</option>
                        <option value="add"${st.op === 'add' ? ' selected' : ''}>Ajouter aussi à…</option>
                        <option value="remove"${st.op === 'remove' ? ' selected' : ''}>Retirer de…</option>
                    </select>
                    ${st.op !== 'remove' ? `
                        <select class="adm-select" id="admStuTo" style="width:auto; min-width:180px;">
                            <option value="0">— classe d'arrivée —</option>
                            ${classes.map(c => `<option value="${Number(c.id)}"${st.toClasseId === Number(c.id) ? ' selected' : ''}>${api.esc(c.nom)}${c.prof_nom ? ' (' + api.esc(c.prof_nom) + ')' : ''}</option>`).join('')}
                        </select>` : ''}
                    ${st.op !== 'add' ? `
                        <select class="adm-select" id="admStuFrom" style="width:auto; min-width:180px;">
                            <option value="0">${st.op === 'move' ? 'en quittant toutes ses classes' : 'toutes ses classes'}</option>
                            ${classes.map(c => `<option value="${Number(c.id)}"${st.fromClasseId === Number(c.id) ? ' selected' : ''}>${st.op === 'move' ? 'en quittant' : 'seulement'} « ${api.esc(c.nom)} »</option>`).join('')}
                        </select>` : ''}
                    ${st.op !== 'remove' ? `
                        <label class="adm-hint" style="display:inline-flex; align-items:center; gap:5px; cursor:pointer;">
                            <input type="checkbox" id="admStuAlign"${st.alignLevel ? ' checked' : ''}> Aligner niveau/filière
                        </label>` : ''}
                    <button type="button" class="adm-btn ${st.op === 'remove' ? 'adm-btn-danger' : 'adm-btn-ok'} adm-right" data-stu-act="apply"${nbSel ? '' : ' disabled'}>Appliquer</button>
                </div>

                ${st.loading && !st.items.length
                    ? '<div class="adm-note" style="margin-top:10px;">Chargement des élèves…</div>'
                    : (st.items.length === 0
                        ? '<div class="adm-note" style="margin-top:10px;">Aucun élève sur ce filtre.</div>'
                        : `<div class="adm-table-wrap" style="margin-top:10px;"><table class="adm-table">
                            <thead><tr>
                                <th style="width:32px;"><input type="checkbox" id="admStuAll"${allChecked ? ' checked' : ''} title="Tout sélectionner sur la page"></th>
                                <th>Élève</th><th>Niveau / Filière</th><th>Classes</th><th>Dernière cnx</th>
                            </tr></thead>
                            <tbody>
                                ${st.items.map(s => {
                                    const sid = Number(s.id);
                                    const cls = Array.isArray(s.classes) ? s.classes : [];
                                    return `<tr>
                                        <td><input type="checkbox" data-stu-sel="${sid}"${st.selected.has(sid) ? ' checked' : ''}></td>
                                        <td><b>${api.esc(s.username)}</b><br><small>${api.esc(s.email)}</small></td>
                                        <td>${api.esc(s.niveau || '—')}${s.filiere ? ' · ' + api.esc(s.filiere) : ''}</td>
                                        <td>${cls.length ? cls.map(c => classChip(api, c)).join(' ') : '<span class="adm-hint">— aucune —</span>'}</td>
                                        <td><small>${api.esc(api.fmtDate(s.derniere_cnx))}</small></td>
                                    </tr>`;
                                }).join('')}
                            </tbody>
                        </table></div>
                        <div class="adm-toolbar" style="margin-top:8px;">
                            <span class="adm-hint">${api.esc(st.offset + 1)}–${api.esc(pageEnd)} sur ${api.esc(st.total)}</span>
                            <button type="button" class="adm-btn adm-btn-ghost adm-right" data-stu-act="prev"${st.offset > 0 ? '' : ' disabled'}>← Précédents</button>
                            <button type="button" class="adm-btn adm-btn-ghost" data-stu-act="next"${pageEnd < st.total ? '' : ' disabled'}>Suivants →</button>
                        </div>`)}
            </div>
        `;
    }

    function readControls() {
        const g = id => document.getElementById(id);
        if (g('admStuQ')) st.q = String(g('admStuQ').value || '').trim();
        if (g('admStuNiv')) st.niveau = g('admStuNiv').value || '';
        if (g('admStuFilter')) {
            const v = String(g('admStuFilter').value || 'all');
            if (v.startsWith('class:')) {
                st.filter = 'class';
                st.classeId = Number(v.slice(6)) || 0;
            } else {
                st.filter = v === 'none' ? 'none' : 'all';
                st.classeId = 0;
            }
        }
        if (g('admStuTo')) st.toClasseId = Number(g('admStuTo').value) || 0;
        if (g('admStuFrom')) st.fromClasseId = Number(g('admStuFrom').value) || 0;
        if (g('admStuAlign')) st.alignLevel = Boolean(g('admStuAlign').checked);
    }

    async function apply() {
        const api = ctx.api;
        readControls();
        const ids = Array.from(st.selected);
        if (!ids.length) return;
        if (st.op !== 'remove' && !st.toClasseId) { api.toast('Choisissez la classe d\'arrivée.', 'err'); return; }
        const names = {};
        (ctx.classes || []).forEach(c => { names[Number(c.id)] = c.nom; });
        const msg = st.op === 'add'
            ? `Ajouter ${ids.length} élève(s) à « ${names[st.toClasseId]} » ?`
            : (st.op === 'move'
                ? `Déplacer ${ids.length} élève(s) vers « ${names[st.toClasseId]} » ${st.fromClasseId ? 'en quittant « ' + names[st.fromClasseId] + ' »' : 'en quittant toutes leurs autres classes'} ?`
                : `Retirer ${ids.length} élève(s) ${st.fromClasseId ? 'de « ' + names[st.fromClasseId] + ' »' : 'de toutes leurs classes'} ? (Comptes et progression conservés.)`);
        if (!confirm(msg)) return;
        try {
            const res = await api.post('classes.php', {
                action: 'admin_students_apply',
                op: st.op,
                joueurIds: ids,
                toClasseId: st.op === 'remove' ? 0 : st.toClasseId,
                fromClasseId: st.op === 'add' ? 0 : st.fromClasseId,
                alignLevel: st.op !== 'remove' && st.alignLevel,
            });
            api.toast(`${res.processed || 0} élève(s) traité(s) ✔`, 'ok');
            st.selected.clear();
            await load();
            if (ctx.reloadClasses) await ctx.reloadClasses();
        } catch (err) {
            api.toast((err && err.message) || 'Opération impossible.', 'err');
        }
    }

    function bind(root) {
        if (!ctx) return;
        const qEl = document.getElementById('admStuQ');
        if (qEl) qEl.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); readControls(); st.offset = 0; load(); } });
        ['admStuFilter', 'admStuNiv'].forEach(id => {
            const el = document.getElementById(id);
            if (el) el.addEventListener('change', () => { readControls(); st.offset = 0; load(); });
        });
        const opEl = document.getElementById('admStuOp');
        if (opEl) opEl.addEventListener('change', () => { readControls(); st.op = opEl.value; rerender(); });
        ['admStuTo', 'admStuFrom', 'admStuAlign'].forEach(id => {
            const el = document.getElementById(id);
            if (el) el.addEventListener('change', readControls);
        });
        const all = document.getElementById('admStuAll');
        if (all) all.addEventListener('change', () => {
            readControls();
            st.items.forEach(s => { if (all.checked) st.selected.add(Number(s.id)); else st.selected.delete(Number(s.id)); });
            rerender();
        });
        root.querySelectorAll('[data-stu-sel]').forEach(cb => cb.addEventListener('change', () => {
            readControls();
            const id = Number(cb.getAttribute('data-stu-sel'));
            if (cb.checked) st.selected.add(id); else st.selected.delete(id);
            rerender();
        }));
        root.querySelectorAll('[data-stu-act]').forEach(b => b.addEventListener('click', () => {
            const act = b.getAttribute('data-stu-act');
            if (act === 'search') { readControls(); st.offset = 0; load(); }
            else if (act === 'prev') { st.offset = Math.max(0, st.offset - PAGE); load(); }
            else if (act === 'next') { st.offset += PAGE; load(); }
            else if (act === 'apply') apply();
        }));
    }

    window.EduAdminStudentsClasses = {
        render,
        bind,
        reload() { st.loaded = false; },
    };
})();

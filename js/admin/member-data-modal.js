/* =============================================================================
   JS/ADMIN/MEMBER-DATA-MODAL.JS — EDUQUEST v3.4.0
   Module dédié d'édition de la progression, du suivi, des succès, des boosters,
   de la boutique et des classes d'un compte (strictement hors données personnelles).
   ============================================================================= */
(function () {
    'use strict';

    const esc = (s) => (typeof AdminStore !== 'undefined' && typeof AdminStore.esc === 'function')
        ? AdminStore.esc(s)
        : String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

    const fmtDate = (iso) => {
        if (!iso) return '—';
        const d = new Date(iso);
        return isNaN(d) ? '—' : d.toLocaleDateString('fr-FR');
    };

    const BOOSTER_LIST = [
        { id: 'boost-xp', label: '🧪 Potion Double XP' },
        { id: 'boost-shield', label: '🛡️ Bouclier d\'Étoile' },
        { id: 'boost-coins', label: '🪙 Élixir de Fortune (Pièces ×2)' },
        { id: 'boost-time', label: '⏳ Sablier Temporel' },
        { id: 'boost-combo', label: '🔥 Flamme Éternelle (Garde-Série)' },
    ];

    function render(m) {
        if (!m) return '';
        if (m.loading) {
            return `<div class="adm-modal-backdrop" data-on-click="event.target === this && ADM.closeMemberGameData()">
                <div class="adm-modal-card adm-mdata-modal">
                    <div class="adm-modal-header">
                        <h3 class="adm-modal-title" style="margin:0;">📊 Progression &amp; Données du compte</h3>
                        <button type="button" class="adm-ico-btn" data-on-click="ADM.closeMemberGameData()">✕</button>
                    </div>
                    <div class="adm-note">Chargement des données de jeu et de suivi…</div>
                </div>
            </div>`;
        }
        const gd = m.data;
        const acc = gd.account || {};
        const tab = m.subTab || 'general';
        const levels = AdminStore.getLevels();
        const filieres = AdminStore.getFilieres();
        const curNiv = gd.niveau || acc.niveau || '6eme';
        const filApp = AdminStore.isFiliereApplicable(curNiv);
        const availFil = (filApp && AdminStore.getFilieresForNiveau) ? AdminStore.getFilieresForNiveau(curNiv) : filieres;
        const curFil = (filApp && AdminStore.resolveFiliereForNiveau) ? AdminStore.resolveFiliereForNiveau(gd.filiere || acc.filiere || 'generale', curNiv) : (gd.filiere || 'generale');
        const allSubs = (AdminStore.applyOverrides && AdminStore.getDefaultSubjects)
            ? AdminStore.applyOverrides(AdminStore.getDefaultSubjects())
            : [];
        const allBadges = AdminStore.getBadges ? AdminStore.getBadges() : [];
        const allShop = AdminStore.getShopItems ? AdminStore.getShopItems() : [];
        const inspectNiv = gd.inspectNiveau || curNiv;
        const progMap = gd.subjectProgress || {};
        const adaptiveMap = gd.adaptiveBuckets || {};
        const badgesSet = new Set(Array.isArray(gd.badges) ? gd.badges : []);
        const skinsSet = new Set(Array.isArray(gd.ownedSkins) ? gd.ownedSkins : []);
        const boosters = gd.boosters || {};
        const eq = gd.equipped || {};
        const sd = gd.streakData || { count: 0, best: 0, combo: 0, maxCombo: 0 };
        const classIdsSet = new Set(Array.isArray(gd.classIds) ? gd.classIds.map(Number) : []);
        const allClasses = (gd.classes && Array.isArray(gd.classes.all)) ? gd.classes.all : [];

        const qSub = String(m.subSearch || '').trim().toLowerCase();
        const filteredSubs = allSubs.filter(s => !qSub || (s.name + ' ' + s.id).toLowerCase().includes(qSub));
        const qBadge = String(m.badgeSearch || '').trim().toLowerCase();
        const filteredBadges = allBadges.filter(b => !qBadge || (b.name + ' ' + b.id + ' ' + (b.desc || '')).toLowerCase().includes(qBadge));
        const qShop = String(m.shopSearch || '').trim().toLowerCase();
        const shopArticles = allShop.filter(i => i.category !== 'booster' && (!qShop || (i.name + ' ' + i.id + ' ' + i.category).toLowerCase().includes(qShop)));

        let bodyHtml = '';
        if (tab === 'general') {
            bodyHtml = `
                <div class="adm-grid-2">
                    <div class="adm-field">
                        <label for="admMdNiveau">Classe scolaire</label>
                        <select class="adm-select" id="admMdNiveau" data-on-change="ADM.mdSetField('niveau', this.value, true)">
                            ${levels.map(l => `<option value="${esc(l.id)}"${curNiv === l.id ? ' selected' : ''}>${esc(l.label)}</option>`).join('')}
                        </select>
                    </div>
                    <div class="adm-field">
                        <label for="admMdFiliere">Filière / Voie</label>
                        ${filApp ? `<select class="adm-select" id="admMdFiliere" data-on-change="ADM.mdSetField('filiere', this.value)">
                            ${availFil.map(f => `<option value="${esc(f.id)}"${curFil === f.id ? ' selected' : ''}>${esc(f.label)}</option>`).join('')}
                        </select>` : '<div class="adm-note" style="margin:0;">Collège — tronc commun</div>'}
                    </div>
                </div>
                <div class="adm-grid-3" style="margin-top:10px;">
                    <div class="adm-field">
                        <label for="admMdXp">⚡ XP cumulés</label>
                        <input class="adm-input" type="number" id="admMdXp" min="0" max="5000000" value="${Number(gd.xp) || 0}" data-on-input="ADM.mdSetField('xp', Number(this.value) || 0)">
                    </div>
                    <div class="adm-field">
                        <label for="admMdCoins">🪙 Pièces d'or</label>
                        <input class="adm-input" type="number" id="admMdCoins" min="0" max="5000000" value="${Number(gd.coins) || 0}" data-on-input="ADM.mdSetField('coins', Number(this.value) || 0)">
                    </div>
                    <div class="adm-field">
                        <label for="admMdScore">🏅 Score total</label>
                        <input class="adm-input" type="number" id="admMdScore" min="0" max="99999999" value="${Number(gd.totalScore) || 0}" data-on-input="ADM.mdSetField('totalScore', Number(this.value) || 0)">
                    </div>
                </div>
                <div class="adm-grid-2" style="margin-top:10px;">
                    <div class="adm-card" style="margin:0; padding:12px;">
                        <h4 style="margin:0 0 8px; color:var(--gold-soft);">🔥 Série (Streak) &amp; Combo</h4>
                        <div class="adm-grid-2">
                            <div class="adm-field"><label>Série actuelle</label><input class="adm-input" type="number" min="0" max="99999" value="${sd.count || 0}" data-on-input="ADM.mdSetStreak('count', Number(this.value) || 0)"></div>
                            <div class="adm-field"><label>Meilleure série</label><input class="adm-input" type="number" min="0" max="99999" value="${sd.best || 0}" data-on-input="ADM.mdSetStreak('best', Number(this.value) || 0)"></div>
                            <div class="adm-field"><label>Combo actuel</label><input class="adm-input" type="number" min="0" max="99999" value="${sd.combo || 0}" data-on-input="ADM.mdSetStreak('combo', Number(this.value) || 0)"></div>
                            <div class="adm-field"><label>Combo max</label><input class="adm-input" type="number" min="0" max="99999" value="${sd.maxCombo || 0}" data-on-input="ADM.mdSetStreak('maxCombo', Number(this.value) || 0)"></div>
                        </div>
                    </div>
                    <div class="adm-card" style="margin:0; padding:12px;">
                        <h4 style="margin:0 0 8px; color:var(--cyan);">🏫 Classes / Groupes</h4>
                        ${allClasses.length ? `<div class="adm-mdata-check-grid" style="max-height:140px; grid-template-columns:1fr;">
                            ${allClasses.map(c => `<label class="adm-mdata-check-item">
                                <input type="checkbox" ${classIdsSet.has(Number(c.id)) ? 'checked' : ''} data-on-change="ADM.mdToggleClass(${Number(c.id)}, this.checked)">
                                <span><b>${esc(c.nom)}</b> <small style="color:var(--muted);">(${esc(c.code_invitation)})</small></span>
                            </label>`).join('')}
                        </div>` : '<p class="adm-hint">Aucune classe active créée (onglet Classes &amp; Profs).</p>'}
                    </div>
                </div>
                <div class="adm-card" style="margin-top:12px; padding:12px; border-color:rgba(245,158,11,0.35);">
                    <h4 style="margin:0 0 8px; color:#fcd34d;">🧰 Actions rapides de suivi</h4>
                    <div class="adm-toolbar" style="margin:0; gap:8px;">
                        <label class="adm-feature-toggle"><input type="checkbox" ${gd.clearAttempts ? 'checked' : ''} data-on-change="ADM.mdSetField('clearAttempts', this.checked)"> 🛡️ Effacer les pénalités d'échecs 3★ (${gd.attemptsCount || 0} verrou(s))</label>
                        <label class="adm-feature-toggle"><input type="checkbox" ${gd.clearAdaptive ? 'checked' : ''} data-on-change="ADM.mdSetField('clearAdaptive', this.checked)"> 🧠 Réinitialiser l'historique adaptatif</label>
                    </div>
                </div>`;
        } else if (tab === 'progress') {
            bodyHtml = `
                <div class="adm-toolbar" style="margin-bottom:10px; gap:8px;">
                    <label style="font-size:0.85rem; color:var(--muted);">Classe inspectée :</label>
                    <select class="adm-select" style="width:auto;" data-on-change="ADM.mdSwitchInspectNiveau(this.value)">
                        ${levels.map(l => `<option value="${esc(l.id)}"${inspectNiv === l.id ? ' selected' : ''}>${esc(l.label)}</option>`).join('')}
                    </select>
                    <input type="search" class="adm-input" id="admMdSubSearch" name="edu_md_sub_filter" style="max-width:220px;" value="${esc(m.subSearch || '')}" placeholder="🔍 Filtrer une matière…" autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false" data-lpignore="true" data-1p-ignore="true" data-bwignore="true" data-protonpass-ignore="true" data-form-type="other" data-on-input="ADM.mdSearch('subSearch', this.value, 'admMdSubSearch')">
                    <button type="button" class="adm-btn adm-btn-ghost adm-btn-sm" data-on-click="ADM.mdBulkProgress(0, 3)">Tout à 0</button>
                    <button type="button" class="adm-btn adm-btn-ghost adm-btn-sm" data-on-click="ADM.mdBulkProgress(100, 3)">Tout à 100 (3★)</button>
                </div>
                <div class="adm-table-wrap" style="max-height:360px; overflow-y:auto;">
                    <table class="adm-table">
                        <thead><tr><th>Matière</th><th style="width:130px;">Niveaux finis (0–100)</th><th>Raccourcis</th><th style="width:110px;">Étoiles</th><th style="width:160px;">Palier adaptatif</th></tr></thead>
                        <tbody>
                            ${filteredSubs.map(s => {
                                const p = progMap[s.id] || { completed: 0, defaultStars: 3 };
                                const bKey = s.id + '::' + inspectNiv;
                                const tier = (adaptiveMap[bKey] && adaptiveMap[bKey].tier) ? adaptiveMap[bKey].tier : 'standard';
                                return `<tr>
                                    <td><b>${esc(s.name)}</b> <small style="color:var(--muted);">${esc(s.id)}</small></td>
                                    <td><input class="adm-input" type="number" min="0" max="100" value="${Number(p.completed) || 0}" style="padding:5px 8px;" data-on-change="ADM.mdSetSubProgress('${esc(s.id)}', Number(this.value), null)"></td>
                                    <td><div class="adm-mdata-quick-btns">
                                        ${[0, 10, 25, 50, 100].map(v => `<button type="button" data-on-click="ADM.mdSetSubProgress('${esc(s.id)}', ${v}, null, true)">${v}</button>`).join('')}
                                    </div></td>
                                    <td><select class="adm-select" style="padding:5px 6px;" data-on-change="ADM.mdSetSubProgress('${esc(s.id)}', null, Number(this.value))">
                                        <option value="3"${(p.defaultStars || 3) === 3 ? ' selected' : ''}>★★★ (3★)</option>
                                        <option value="2"${p.defaultStars === 2 ? ' selected' : ''}>★★ (2★)</option>
                                        <option value="1"${p.defaultStars === 1 ? ' selected' : ''}>★ (1★)</option>
                                    </select></td>
                                    <td><select class="adm-select" style="padding:5px 6px;" data-on-change="ADM.mdSetAdaptiveTier('${esc(bKey)}', this.value)">
                                        <option value="remediation"${tier === 'remediation' ? ' selected' : ''}>🌱 Consolidation</option>
                                        <option value="standard"${tier === 'standard' ? ' selected' : ''}>⚡ Standard</option>
                                        <option value="approfondissement"${tier === 'approfondissement' ? ' selected' : ''}>🚀 Défi +</option>
                                    </select></td>
                                </tr>`;
                            }).join('')}
                        </tbody>
                    </table>
                </div>`;
        } else if (tab === 'badges') {
            bodyHtml = `
                <div class="adm-toolbar" style="margin-bottom:10px;">
                    <span class="adm-badge adm-badge-ok">🏆 ${badgesSet.size} / ${allBadges.length} débloqués</span>
                    <input type="search" class="adm-input" id="admMdBadgeSearch" name="edu_md_badge_filter" style="max-width:240px;" value="${esc(m.badgeSearch || '')}" placeholder="🔍 Chercher un succès…" autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false" data-lpignore="true" data-1p-ignore="true" data-bwignore="true" data-protonpass-ignore="true" data-form-type="other" data-on-input="ADM.mdSearch('badgeSearch', this.value, 'admMdBadgeSearch')">
                    <button type="button" class="adm-btn adm-btn-ghost adm-btn-sm" data-on-click="ADM.mdAllBadges(true)">Tout débloquer</button>
                    <button type="button" class="adm-btn adm-btn-ghost adm-btn-sm" data-on-click="ADM.mdAllBadges(false)">Tout verrouiller</button>
                </div>
                <div class="adm-mdata-check-grid">
                    ${filteredBadges.map(b => `<label class="adm-mdata-check-item" title="${esc(b.desc || '')}">
                        <input type="checkbox" ${badgesSet.has(b.id) ? 'checked' : ''} data-on-change="ADM.mdToggleBadge('${esc(b.id)}', this.checked)">
                        <span>${esc(b.icon || '🏆')} <b>${esc(b.name)}</b></span>
                    </label>`).join('')}
                </div>`;
        } else if (tab === 'inventory') {
            const auras = allShop.filter(i => i.category === 'aura');
            const avatars = allShop.filter(i => i.category === 'avatar');
            const titles = allShop.filter(i => i.category === 'title');
            const themes = allShop.filter(i => i.category === 'theme');
            bodyHtml = `
                <div class="adm-card" style="margin:0 0 12px; padding:12px;">
                    <h4 style="margin:0 0 8px; color:var(--cyan);">🧪 Stock de Boosters / Potions (0–99)</h4>
                    <div class="adm-grid-3">
                        ${BOOSTER_LIST.map(b => `<div class="adm-field">
                            <label>${b.label}</label>
                            <input class="adm-input" type="number" min="0" max="99" value="${Number(boosters[b.id]) || 0}" data-on-input="ADM.mdSetBooster('${b.id}', Number(this.value) || 0)">
                        </div>`).join('')}
                    </div>
                </div>
                <div class="adm-card" style="margin:0 0 12px; padding:12px;">
                    <h4 style="margin:0 0 8px; color:var(--gold-soft);">✨ Équipement actif</h4>
                    <div class="adm-grid-2">
                        <div class="adm-field"><label>Aura équipée</label><select class="adm-select" data-on-change="ADM.mdSetEquipped('aura', this.value)">
                            ${auras.map(a => `<option value="${esc(a.id)}"${eq.aura === a.id ? ' selected' : ''}>${esc(a.name)}</option>`).join('')}
                        </select></div>
                        <div class="adm-field"><label>Avatar équipé</label><select class="adm-select" data-on-change="ADM.mdSetEquipped('avatar', this.value)">
                            ${avatars.map(a => `<option value="${esc(a.id)}"${eq.avatar === a.id ? ' selected' : ''}>${esc(a.name)}</option>`).join('')}
                        </select></div>
                        <div class="adm-field"><label>Titre équipé</label><select class="adm-select" data-on-change="ADM.mdSetEquipped('title', this.value)">
                            <option value=""${!eq.title ? ' selected' : ''}>— Aucun titre —</option>
                            ${titles.map(t => `<option value="${esc(t.id)}"${eq.title === t.id ? ' selected' : ''}>${esc(t.name)}</option>`).join('')}
                        </select></div>
                        <div class="adm-field"><label>Thème équipé</label><select class="adm-select" data-on-change="ADM.mdSetEquipped('theme', this.value)">
                            ${themes.map(t => `<option value="${esc(t.id)}"${eq.theme === t.id ? ' selected' : ''}>${esc(t.name)}</option>`).join('')}
                        </select></div>
                    </div>
                </div>
                <div class="adm-toolbar" style="margin-bottom:8px;">
                    <span class="adm-badge adm-badge-ok">🛍️ ${skinsSet.size} article(s) possédé(s)</span>
                    <input type="search" class="adm-input" id="admMdShopSearch" name="edu_md_shop_filter" style="max-width:220px;" value="${esc(m.shopSearch || '')}" placeholder="🔍 Chercher un article…" autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false" data-lpignore="true" data-1p-ignore="true" data-bwignore="true" data-protonpass-ignore="true" data-form-type="other" data-on-input="ADM.mdSearch('shopSearch', this.value, 'admMdShopSearch')">
                    <button type="button" class="adm-btn adm-btn-ghost adm-btn-sm" data-on-click="ADM.mdAllSkins(true)">Tout offrir</button>
                    <button type="button" class="adm-btn adm-btn-ghost adm-btn-sm" data-on-click="ADM.mdAllSkins(false)">Offerts de base seul.</button>
                </div>
                <div class="adm-mdata-check-grid" style="max-height:200px;">
                    ${shopArticles.map(item => `<label class="adm-mdata-check-item">
                        <input type="checkbox" ${skinsSet.has(item.id) ? 'checked' : ''} data-on-change="ADM.mdToggleSkin('${esc(item.id)}', this.checked)">
                        <span><b>${esc(item.name)}</b> <small style="color:var(--muted);">(${esc(item.category)})</small></span>
                    </label>`).join('')}
                </div>`;
        } else if (tab === 'tracking') {
            const dq = gd.dailyQuests;
            const adKeys = Object.keys(adaptiveMap);
            bodyHtml = `
                <div class="adm-card" style="margin:0 0 12px; padding:12px;">
                    <div class="adm-toolbar" style="margin-bottom:8px;">
                        <h4 style="margin:0; color:var(--gold-soft);">📋 Quêtes du jour ${dq ? '(' + esc(dq.date) + ')' : ''}</h4>
                        <div style="display:flex; gap:6px; flex-wrap:wrap;">
                            <button type="button" class="adm-btn adm-btn-ghost adm-btn-sm" data-on-click="ADM.mdSetQuestsAction('complete_all')">✅ Marquer toutes accomplies</button>
                            <button type="button" class="adm-btn adm-btn-ghost adm-btn-sm" data-on-click="ADM.mdSetQuestsAction('reset_today')">🔄 Réinitialiser les quêtes</button>
                        </div>
                    </div>
                    ${gd.questsAction ? `<div class="adm-note" style="margin-bottom:8px;">Action en attente : <b>${gd.questsAction === 'complete_all' ? 'Compléter toutes les quêtes du jour' : 'Réinitialiser les quêtes du jour'}</b> (cliquez sur Enregistrer).</div>` : ''}
                    ${dq && Array.isArray(dq.quests) && dq.quests.length ? `<div class="adm-table-wrap"><table class="adm-table">
                        <thead><tr><th>Mission</th><th>Progression</th><th>Statut</th></tr></thead>
                        <tbody>${dq.quests.map(q => `<tr>
                            <td>${esc(q.icon || '🎯')} <b>${esc(q.title || q.type)}</b></td>
                            <td>${Number(q.progress) || 0} / ${Number(q.target) || 1}</td>
                            <td>${q.claimed ? '<span class="adm-badge adm-badge-ok">Réclamée</span>' : ((Number(q.progress) || 0) >= (Number(q.target) || 1) ? '<span class="adm-badge adm-badge-type">Prête</span>' : '<span class="adm-hint">En cours</span>')}</td>
                        </tr>`).join('')}</tbody>
                    </table></div>
                    <p class="adm-hint" style="margin-top:6px;">Coffre bonus : <b>${dq.bonusClaimed ? 'Ouvert ✔' : 'Non ouvert'}</b></p>` : '<p class="adm-hint">Aucune quête enregistrée aujourd\'hui pour ce compte.</p>'}
                </div>
                <div class="adm-card" style="margin:0; padding:12px;">
                    <h4 style="margin:0 0 8px; color:var(--cyan);">🧠 Suivi adaptatif par matière &amp; classe (${adKeys.length})</h4>
                    ${adKeys.length ? `<div class="adm-table-wrap" style="max-height:220px; overflow-y:auto;"><table class="adm-table">
                        <thead><tr><th>Matière :: Classe</th><th>Palier</th><th>Questions vues</th><th>Série</th></tr></thead>
                        <tbody>${adKeys.map(k => {
                            const b = adaptiveMap[k] || {};
                            return `<tr>
                                <td><code>${esc(k)}</code></td>
                                <td><select class="adm-select" style="padding:4px 6px;" data-on-change="ADM.mdSetAdaptiveTier('${esc(k)}', this.value)">
                                    <option value="remediation"${b.tier === 'remediation' ? ' selected' : ''}>🌱 Consolidation</option>
                                    <option value="standard"${(b.tier || 'standard') === 'standard' ? ' selected' : ''}>⚡ Standard</option>
                                    <option value="approfondissement"${b.tier === 'approfondissement' ? ' selected' : ''}>🚀 Défi +</option>
                                </select></td>
                                <td>${Number(b.seenCount) || 0}</td>
                                <td>${Number(b.streak) || 0}</td>
                            </tr>`;
                        }).join('')}</tbody>
                    </table></div>` : '<p class="adm-hint">Aucun historique adaptatif enregistré pour ce compte.</p>'}
                </div>`;
        }

        return `<div class="adm-modal-backdrop" data-on-click="event.target === this && ADM.closeMemberGameData()">
            <div class="adm-modal-card adm-mdata-modal">
                <div class="adm-modal-header">
                    <div>
                        <h3 class="adm-modal-title" style="margin:0;">📊 Progression &amp; Données — ${esc(acc.username || m.email)}</h3>
                        <div class="adm-hint" style="margin-top:2px;">Compte #${Number(acc.id) || '?'} · Rôle : <b>${esc(acc.role || 'eleve')}</b> · Dernière connexion : ${fmtDate(acc.lastLogin)}</div>
                    </div>
                    <button type="button" class="adm-ico-btn" data-on-click="ADM.closeMemberGameData()">✕</button>
                </div>
                <div class="adm-note" style="margin-bottom:8px; padding:8px 12px; font-size:0.84rem;">
                    🔒 <b>Données personnelles protégées</b> : seuls la progression, le suivi pédagogique, l'inventaire et les succès sont modifiables ici (aucun accès à l'e-mail, au pseudo ni au mot de passe).
                </div>
                <div class="adm-mdata-tabs" role="tablist">
                    <button type="button" class="adm-mdata-tab${tab === 'general' ? ' active' : ''}" data-on-click="ADM.mdTab('general')">⚡ Général &amp; Suivi</button>
                    <button type="button" class="adm-mdata-tab${tab === 'progress' ? ' active' : ''}" data-on-click="ADM.mdTab('progress')">🗺️ Progression matières</button>
                    <button type="button" class="adm-mdata-tab${tab === 'badges' ? ' active' : ''}" data-on-click="ADM.mdTab('badges')">🏆 Succès (${badgesSet.size})</button>
                    <button type="button" class="adm-mdata-tab${tab === 'inventory' ? ' active' : ''}" data-on-click="ADM.mdTab('inventory')">🧪 Boosters &amp; Boutique</button>
                    <button type="button" class="adm-mdata-tab${tab === 'tracking' ? ' active' : ''}" data-on-click="ADM.mdTab('tracking')">📋 Quêtes &amp; Adaptatif</button>
                </div>
                <div class="adm-mdata-body">${bodyHtml}</div>
                <div class="adm-mdata-footer">
                    <button type="button" class="adm-btn adm-btn-ghost" data-on-click="ADM.closeMemberGameData()">Fermer</button>
                    <button type="button" class="adm-btn adm-btn-ok" ${m.saving ? 'disabled' : ''} data-on-click="ADM.saveMemberGameData()">${m.saving ? 'Enregistrement…' : '💾 Enregistrer la progression & le suivi'}</button>
                </div>
            </div>
        </div>`;
    }

    async function load(email, inspectNiveau, prevTab) {
        const api = window.EduAdminApi;
        if (!api || !api.isSqlMode()) {
            throw new Error('L\'édition complète de la progression nécessite le mode serveur SQL.');
        }
        const payload = { action: 'get_game_data', email };
        if (inspectNiveau) payload.inspectNiveau = inspectNiveau;
        const res = await api.post('members.php', payload);
        const gd = res.gameData || {};
        const acc = gd.account || {};
        const rawProg = gd.progressBySubject || {};
        const subjectProgress = {};
        Object.keys(rawProg).forEach(k => {
            subjectProgress[k] = {
                completed: Number(rawProg[k].completed) || 0,
                defaultStars: Number(rawProg[k].avgStars) || 3,
            };
        });
        return {
            email,
            loading: false,
            saving: false,
            subTab: prevTab || 'general',
            subSearch: '',
            badgeSearch: '',
            shopSearch: '',
            dirtySubjects: {},
            dirtyAdaptive: {},
            data: {
                account: acc,
                niveau: acc.niveau || '6eme',
                filiere: acc.filiere || 'generale',
                xp: Number(acc.xp) || 0,
                coins: Number(acc.coins) || 0,
                totalScore: Number(acc.totalScore) || 0,
                inspectNiveau: gd.inspectNiveau || acc.niveau || '6eme',
                streakData: Object.assign({ count: 0, best: 0, combo: 0, maxCombo: 0 }, gd.streakData || {}),
                subjectProgress,
                badges: Array.isArray(gd.badges) ? gd.badges.slice() : [],
                boosters: Object.assign({ 'boost-xp': 0, 'boost-shield': 0, 'boost-coins': 0, 'boost-time': 0, 'boost-combo': 0 }, gd.boosters || {}),
                ownedSkins: Array.isArray(gd.ownedSkins) ? gd.ownedSkins.slice() : [],
                equipped: Object.assign({ aura: 'aurore', avatar: 'robot', title: '', theme: 'default' }, gd.equipped || {}),
                adaptiveBuckets: Object.assign({}, gd.adaptiveBuckets || {}),
                attemptsCount: Number(gd.attemptsCount) || 0,
                dailyQuests: gd.dailyQuests || null,
                classes: gd.classes || { all: [], memberOf: [] },
                classIds: (gd.classes && Array.isArray(gd.classes.memberOf)) ? gd.classes.memberOf.slice() : [],
                clearAttempts: false,
                clearAdaptive: false,
                questsAction: '',
            },
        };
    }

    async function save(m) {
        const api = window.EduAdminApi;
        if (!m || !m.data || !api) throw new Error('Données invalides.');
        const d = m.data;
        const subjectProgressPayload = {};
        Object.keys(m.dirtySubjects || {}).forEach(subId => {
            if (d.subjectProgress[subId]) subjectProgressPayload[subId] = d.subjectProgress[subId];
        });
        await api.post('members.php', {
            action: 'save_game_data',
            email: m.email,
            data: {
                niveau: d.niveau,
                filiere: d.filiere,
                xp: d.xp,
                coins: d.coins,
                totalScore: d.totalScore,
                streakData: d.streakData,
                inspectNiveau: d.inspectNiveau,
                subjectProgress: subjectProgressPayload,
                badges: d.badges,
                boosters: d.boosters,
                ownedSkins: d.ownedSkins,
                equipped: d.equipped,
                adaptiveTiers: m.dirtyAdaptive || {},
                clearAdaptive: Boolean(d.clearAdaptive),
                clearAttempts: Boolean(d.clearAttempts),
                questsAction: d.questsAction || '',
                classIds: d.classIds,
            },
        });
    }

    window.EduAdminMemberDataModal = { render, load, save };
})();

<?php
/* =============================================================================
   COMMON-PASSWORDS.PHP — EDUQUEST — Mots de passe trop courants (audit V-21)
   -----------------------------------------------------------------------------
   Petite liste intégrée (aucun téléchargement) des mots de passe les plus
   fréquents, en minuscules. Refusée pour tout NOUVEAU mot de passe
   (inscription, changement, réinitialisation fixée par un admin, création de
   compte). Les comptes existants continuent de se connecter normalement.
   Comparaison insensible à la casse (voir eq_password_is_common()).
   ============================================================================= */

declare(strict_types=1);

return [
    // Suites de chiffres et de lettres
    '123456', '1234567', '12345678', '123456789', '1234567890', '0123456789',
    '987654321', '0987654321', '111111', '11111111', '000000', '00000000',
    '121212', '123123', '123123123', '112233', '654321', '666666', '777777',
    '888888', '999999', '123321', '147258369', '159753', '1q2w3e4r', '1q2w3e4r5t',
    'abc123', 'abcd1234', 'abcdef', 'abcdefgh', 'a1b2c3d4', 'qwerty', 'qwerty123',
    'qwertyuiop', 'azerty', 'azerty12', 'azerty123', 'azertyuiop', 'aaaaaa',
    'aaaaaaaa', 'qazwsx', 'zaq12wsx', 'asdfgh', 'asdfghjk', '1qaz2wsx',
    // Mots de passe « mot de passe »
    'password', 'password1', 'password123', 'passw0rd', 'p@ssw0rd', 'p@ssword',
    'motdepasse', 'motdepasse1', 'motdepasse123', 'mot2passe', 'mdp123', 'mdp12345',
    'secret', 'secret123', 'changeme', 'welcome', 'welcome1', 'bienvenue',
    'bienvenue1', 'letmein', 'iloveyou', 'jetaime', 'jetaime1', 'trustno1',
    'admin', 'admin123', 'admin1234', 'administrateur', 'root1234', 'test1234',
    'azerty1234', 'qwerty1234', 'login123', 'user1234',
    // Prénoms, mots et clubs fréquents
    'soleil', 'soleil123', 'doudou', 'loulou', 'chouchou', 'nicolas', 'camille',
    'marseille', 'marseille13', 'psg123', 'football', 'football1', 'dragon',
    'monkey', 'shadow', 'sunshine', 'princess', 'starwars', 'pokemon', 'minecraft',
    'fortnite', 'superman', 'batman', 'master', 'chocolat', 'bonjour', 'bonjour1',
    'coucou', 'coucou123', 'france', 'france123', 'eduquest', 'eduquest1',
    'eduquest123', 'ecole123', 'college1', 'lycee123', 'eleve123', 'prof1234',
];

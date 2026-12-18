/* =====================================================================
   CardioTest — portage JavaScript
   Questionnaire et résultat : « CardioTest_Algorithmes_Reference_V5 » et
     « Calculs CardioTest - V5 (MAJ 10_03_2026).xlsx »
   Déroulé du test : algorithme de D. Mercier (AlgoCalculCadencesHauteurs.py,
     « Calculateur Évaluation Simple.xlsx ») : la cadence de chacun des 7 paliers
     est prévue d'après la CCR estimée, et la HAUTEUR du step est recalculée à
     chaque palier pour que cette cadence corresponde à la puissance demandée.
   Questionnaire -> CCR estimée -> (hauteur + cadence) de chaque palier
   -> CCR évaluée -> catégorie du résultat.
   Ce qui est mesuré :
   - la cadence réelle d'un palier est la moyenne des mesures entre 5 et 45 s ;
     la puissance réellement fournie s'en déduit (à la hauteur du step), et c'est
     elle qui sert au palier suivant et au résultat ;
   - une cadence réelle trop basse (ECART_ARRET sous la cadence demandée) arrête
     le test : la personne ne tient plus le rythme.
   Limites du DigiStep (le step ne peut pas faire autrement) :
   - hauteur limitée à 35 cm pour l'instant (algorithmes non validés au-dessus) ;
   - si aucune hauteur entre 13 et 35 cm ne donne la cadence prévue, on prend la
     hauteur la plus proche et on recalcule la cadence à cette hauteur : la
     puissance demandée (donc le résultat) reste juste ;
   - l'ESP32 limite la cadence des LED à CADENCE_MAX : un palier au-delà n'est
     pas lancé et le test s'arrête sur le palier précédent.
   ===================================================================== */
const CARDIOTEST = (() => {
  const FACTEUR = 3.278576551;          // METs -> W/kg propre au step
  const H_MIN_STEP = 13, H_MAX_STEP = 35; // course utilisée (cm) — le step monte à 38 cm, mais les algorithmes ne sont pas sûrs au-dessus de 35
  const TOL_PCT = 0.02, TOL_MIN = 1;    // cadence acceptable : ± 2 %, au moins ± 1 mpm
  const MESURE_DEBUT = 5;               // la cadence réelle se mesure de 5 à 45 s
  const ECART_ARRET = 0.10;             // arrêt si la cadence réelle est plus de 10 % sous la cadence demandée
  const CADENCE_MAX = 200;              // limite de l'ESP32 (commande C)
  const PAS_CM = 0.2;                   // précision du réglage de hauteur
  const NB_PALIERS = 7;
  const METS_MIN = 2, METS_MAX = 16;    // domaine des polynômes de cadence de D. Mercier

  // Cadence (mpm) prévue pour chacun des 7 paliers = polynôme de degré 6 en CCR estimée (D. Mercier)
  const COEFFS_CADENCE = [
    [-25.85453,   29.89487,     -6.125172, 0.8673464, -0.07134124, 0.002988333,   -4.840388e-05],
    [-0.8981204,  6.099924,     3.068479,  -0.5457604, 0.03633188, -0.00101915,   9.861396e-06],
    [-1.957854,   9.760508,     2.8433,    -0.465082,  0.02470339, -0.0003647146, -2.617139e-06],
    [13.78237,    -0.007741274, 7.115367,  -1.145141,  0.07702641, -0.002240383,  2.190576e-05],
    [61.73991,    -47.60998,    25.23156,  -3.989629,  0.2877864,  -0.00948778,   0.0001139852],
    [128.7486,    -110.6745,    48.12406,  -7.967379,  0.6364433,  -0.02423441,   0.0003525337],
    [179.4138,    -157.1624,    64.93201,  -10.89681,  0.894377,   -0.03518969,   0.0005303735]
  ];

  // ---------------------------------------------------------------- questionnaire
  // Chaque item : modalités de la plus basse à la plus haute, avec leurs points
  const ITEMS = {
    sexe:       { lib: "Sexe", choix: [["Femme", 5], ["Homme", 10]] },
    travail:    { lib: "Effort au travail", choix: [["Sédentaire", 1], ["Peu intense", 4], ["Moyennement intense", 7], ["Intense", 10]] },
    activite:   { lib: "Type d'activité physique", choix: [["Aucune", 1], ["Légère", 4], ["Modérée", 7], ["Intense", 10]] },
    frequence:  { lib: "Fréquence d'activité", choix: [["1 à 2 fois par semaine", 1], ["2 à 3 fois", 4], ["4 à 5 fois", 7], ["5 fois et plus", 10]] },
    cigarettes: { lib: "Cigarettes par jour", choix: [["16 et plus", 1], ["3 à 15", 4], ["1 à 2", 7], ["Ne fume pas", 10]] },
    surpoids:   { lib: "Surplus de poids", choix: [["Plus de 20 kg", 1], ["10 à 20 kg", 4], ["5 à 10 kg", 7], ["0 à 5 kg", 10]] },
    experience: { lib: "Expérience sportive", choix: [["Aucune", 5], ["Un peu entraîné", 20], ["Régionale", 35], ["Nationale et plus", 50]] }
  };
  // Question conditionnelle : jogging si METs.1 >= 12, escaliers sinon (valeur = METs.2)
  const SEUIL_JOGGING = 12;
  const JOGGING = [["Je ne cours pas", 0], ["Je ne sais pas", 12.5], ["8 à 10 km/h", 12.5], ["10 à 12 km/h", 15], ["12 km/h et plus", 17.5]];
  const ESCALIERS = [["Très essoufflant", 4.5], ["Essoufflant", 7], ["Normal", 9.5], ["Facile", 12]];

  const poly = (c, x) => c.reduce((s, ci, i) => s + ci * Math.pow(x, i), 0);
  const ratioAge = age => poly([0.686218609, 0.0305721119, -0.00098024936, 1.16490281e-05, -5.08969451e-08], age);
  const indiceCorpulence = (poids, tailleCm) => poids / Math.pow(tailleCm / 100, 2.5);
  const ratioCorpulence = I => poly([-0.528008754113617, 0.331078457062336, -0.02752063410371, 0.001136286976362,
                                     -2.546713021e-05, 2.95174663e-07, -1.387675e-09], I);

  // r = { sexe, age, poids, taille, travail, activite, frequence, cigarettes, surpoids, experience }
  // (les items valent l'indice de la modalité choisie, 0 = la plus basse)
  // Renvoie METs.1 et la question conditionnelle à poser.
  function etape1(r) {
    let points = 0;
    for (const k of Object.keys(ITEMS)) {
      if (k === "frequence" && r.activite === 0) continue;   // « aucune activité » : question sautée, 0 point
      points += ITEMS[k].choix[r[k]][1];
    }
    const mets0 = points / 5;
    const rAge = ratioAge(r.age), I = indiceCorpulence(r.poids, r.taille), rImc = ratioCorpulence(I);
    const mets1 = mets0 * rAge * rImc;
    return { points, mets0, rAge, I, rImc, mets1, question: mets1 >= SEUIL_JOGGING ? "jogging" : "escaliers" };
  }

  // reponse = indice dans JOGGING ou ESCALIERS selon la question posée
  function ccrEstimee(r, reponse) {
    const e = etape1(r);
    const liste = e.question === "jogging" ? JOGGING : ESCALIERS;
    const mets2 = liste[reponse][1];
    const ccr = (e.question === "jogging" && mets2 === 0) ? e.mets1 : (e.mets1 + mets2) / 2;
    return { ...e, mets2, ccr };
  }

  // ---------------------------------------------------------------- hauteur et cadence
  const cadencesPrevues = ccr => COEFFS_CADENCE.map(c => poly(c, Math.max(METS_MIN, Math.min(METS_MAX, ccr))));
  // Cadence (mpm) obtenue avec une puissance P (W/kg) sur un step de h cm
  function cadence(P, h) {
    const a = poly([-39.2194892, 6.33514835, -0.494132686, 0.0241792239, -7.33581462e-04, 1.24148793e-05, -8.87014177e-08], h);
    const b = poly([202.127323, -16.2420207, 0.875934541, -0.0341306474, 8.9102288e-04, -1.35926142e-05, 9.01615735e-08], h);
    return a * P * P + b * P;
  }
  // Inverse : puissance (W/kg) correspondant à une cadence réelle sur un step de h cm (la cadence croît avec P)
  function puissancePour(cad, h) {
    if (!(cad > 0)) return 0;
    let lo = 0, hi = 8;
    for (let i = 0; i < 60; i++) { const m = (lo + hi) / 2; if (cadence(m, h) < cad) lo = m; else hi = m; }
    return (lo + hi) / 2;
  }
  const tolerance = cadenceCible => Math.max(TOL_PCT * cadenceCible, TOL_MIN);
  const metsDe = P => P * FACTEUR + 1;
  // METs si le palier était l'effort maximal (palier entier, « Très difficile », 0 s de plus : ratio 1)
  const metsSiMax = P => P * 0.87 * FACTEUR + 1;
  // Puissance retenue d'un palier : la puissance réelle si la cadence a été mesurée, sinon la puissance demandée
  const puissanceRetenue = p => (p.puissanceReelle != null ? p.puissanceReelle : p.puissance);

  // Enregistre la cadence réelle d'un palier (moyenne des mesures de 5 à 45 s) et en déduit la puissance réelle
  function mesurer(p, mesures) {
    const m = mesures.filter(v => v > 0 || v === 0);
    if (!m.length) { p.cadenceReelle = null; p.puissanceReelle = null; return p; }
    p.cadenceReelle = m.reduce((a, b) => a + b, 0) / m.length;
    p.puissanceReelle = puissancePour(p.cadenceReelle, p.hauteurCm);
    p.ecartReel = (p.cadenceReelle - p.cadence) / p.cadence;
    p.tropLent = p.ecartReel < -ECART_ARRET;
    return p;
  }
  // Hauteur (cm, au pas de 0,2) qui donne la cadence voulue à la puissance P, dans la course du step.
  // La cadence renvoyée est celle obtenue à cette hauteur : elle garde la puissance exacte.
  function hauteurPour(P, cadenceVoulue) {
    let meilleur = H_MIN_STEP, ecart = Infinity;
    for (let k = 0; H_MIN_STEP + k * PAS_CM <= H_MAX_STEP + 1e-9; k++) {
      const h = +(H_MIN_STEP + k * PAS_CM).toFixed(1), e = Math.abs(cadence(P, h) - cadenceVoulue);
      if (e < ecart) { ecart = e; meilleur = h; }
    }
    const c = cadence(P, meilleur);
    return { cm: meilleur, cadence: c, horsPlage: Math.abs(c - cadenceVoulue) > 2 };
  }

  // Difficultés : ratio de progression vers le palier suivant, ratio final (extrapolation vers le maximum)
  const NIVEAUX = [
    { id: 0, lib: "Très facile",      coul: "#1b6e3c", progression: 1.40, final: 1.369 },
    { id: 1, lib: "Facile",           coul: "#2fa65a", progression: 1.35, final: 1.298 },
    { id: 2, lib: "Assez facile",     coul: "#8cc63f", progression: 1.30, final: 1.233 },
    { id: 3, lib: "Moyen",            coul: "#e0b400", progression: 1.25, final: 1.176 },
    { id: 4, lib: "Un peu difficile", coul: "#f08a1c", progression: 1.20, final: 1.126 },
    { id: 5, lib: "Difficile",        coul: "#d9481f", progression: 1.15, final: 1.083 },
    { id: 6, lib: "Très difficile",   coul: "#9e1a1a", progression: null, final: null }
  ];
  const TRES_DIFFICILE = 6;
  // « Très difficile » : selon les secondes supplémentaires que la personne pense pouvoir tenir
  const FINAL_TRES_DIFFICILE = { 10: 1.048, 5: 1.020, 0: 1.000 };

  const virgule = x => x.toFixed(1).replace(".", ",");
  function doitArreter(ccr, difficulte, n, dernier) {
    if (dernier && dernier.tropLent) return `cadence réelle ${virgule(dernier.cadenceReelle)} mpm, plus de ${Math.round(ECART_ARRET * 100)} % sous la cadence demandée (${virgule(dernier.cadence)} mpm)`;
    if (n >= NB_PALIERS) return `les ${NB_PALIERS} paliers sont effectués`;
    if (ccr < 5 && difficulte >= 4) return "CCR estimée < 5 METs et difficulté « Un peu difficile » ou plus";
    if (ccr >= 5 && ccr < 10 && difficulte >= 5) return "CCR estimée entre 5 et 10 METs et difficulté « Difficile » ou plus";
    if (difficulte >= TRES_DIFFICILE) return "difficulté « Très difficile »";
    return null;
  }

  function palier(plan, n, P) {
    const prevue = plan.cadencesPrevues[n - 1], h = hauteurPour(P, prevue);
    return { n, puissance: P, metsPalier: P * FACTEUR + 1, cadencePrevue: prevue, cadence: h.cadence,
             hauteurCm: h.cm, horsPlage: h.horsPlage, tropRapide: h.cadence > CADENCE_MAX };
  }

  // Plan du test : cadences prévues des 7 paliers, palier 1 = 50 % de la capacité estimée
  function demarrer(ccr) {
    const plan = { ccr, cadencesPrevues: cadencesPrevues(ccr), horsDomaine: ccr < METS_MIN || ccr > METS_MAX, paliers: [] };
    plan.paliers.push(palier(plan, 1, (ccr - 1) / FACTEUR * 0.5));
    return plan;
  }

  // Après la réponse au palier courant : palier suivant, ou null si le test s'arrête (plan.arret dit pourquoi)
  function suivant(plan, difficulte) {
    const dernier = plan.paliers[plan.paliers.length - 1];
    dernier.difficulte = difficulte;
    const arret = doitArreter(plan.ccr, difficulte, dernier.n, dernier);
    if (arret) { plan.arret = arret; return null; }
    // le palier suivant part de la puissance réellement fournie (cadence mesurée de 5 à 45 s)
    const p = palier(plan, dernier.n + 1, puissanceRetenue(dernier) * NIVEAUX[difficulte].progression);
    if (p.tropRapide) {
      plan.arret = `le palier ${p.n} demanderait ${Math.round(p.cadence)} mpm, au-delà de la cadence maximale du step (${CADENCE_MAX} mpm)`;
      return null;
    }
    plan.paliers.push(p);
    return p;
  }

  // ---------------------------------------------------------------- CCR évaluée
  // paliersFaits : paliers effectués dans l'ordre ; duree : secondes tenues dans le dernier (sur 45) ;
  // difficulte : ressenti au moment de l'arrêt ; secondesEnPlus : 0, 5 ou 10 si « Très difficile »
  function resultat(paliersFaits, duree, difficulte, secondesEnPlus) {
    if (!paliersFaits.length) return null;
    const dern = paliersFaits[paliersFaits.length - 1];
    const prec = paliersFaits.length >= 2 ? paliersFaits[paliersFaits.length - 2] : null;
    const d = Math.max(0, Math.min(45, duree));
    let w;
    const wD = puissanceRetenue(dern), wP = prec ? puissanceRetenue(prec) : 0;   // puissances réelles
    if (!prec) w = wD;                                   // palier 1 : pas de palier précédent
    else if (d < 12) w = wP;
    else w = wP + (wD - wP) * (d - 12) / 33;
    const ratio = difficulte === TRES_DIFFICILE ? FINAL_TRES_DIFFICILE[secondesEnPlus || 0] : NIVEAUX[difficulte].final;
    const wReel = w * 0.87 * ratio;
    const ccr = wReel * FACTEUR + 1;
    return { w, duree: d, ratio, wReel, ccr, vo2max: ccr * 3.5, palier1Seul: !prec };
  }

  // ---------------------------------------------------------------- lecture du résultat
  function seuils(age, sexe) {          // sexe : 0 = femme, 1 = homme
    const f = sexe === 0;
    const cso = f ? 16.52511403 - 0.041115275 * age - 0.0004250316 * age * age
                  : 18.60931605 - 0.047889452 * age - 0.000496859 * age * age;
    const severe = f ? 6.4332023612 - 0.048089172517 * age + 0.00004810890955 * age * age
                     : 7.7829549464 - 0.045338650145 * age - 0.000057475003612 * age * age;
    const moderee = f ? 9.3074822368 - 0.039622438189 * age - 0.00012842044974 * age * age
                      : 10.811418979 - 0.039797209069 * age - 0.00023201531745 * age * age;
    return { cso, minimum: cso * 0.8, severe, moderee };
  }
  function categorie(ccr, age, sexe) {
    const s = seuils(age, sexe), x = ccr, c = s.cso;
    let cat;
    if (x < s.severe) cat = ["Amélioration requise", "Limitation sévère"];
    else if (x < s.moderee) cat = ["Amélioration requise", "Limitation modérée"];
    else if (x < c * 0.7) cat = ["Amélioration requise", "Limitation minime"];
    else if (x < c * 0.8) cat = ["Amélioration souhaitée", ""];
    else if (x < c * 0.9) cat = ["CCR suffisante", "Aucune limitation"];
    else if (x < c) cat = ["Bonne CCR", "Actif"];
    else if (x < c * 1.2) cat = ["Capital Santé Optimal", "Sportif"];
    else cat = ["Capital Santé Optimal", "Athlète"];
    // jauge : zone de couleur et position (0 à 1) dans la zone
    const pct = x / c;
    const zones = [[0.70, "rouge", 0.20, 0.50], [0.80, "orange", 0.70, 0.10], [0.90, "jaune", 0.80, 0.10],
                   [1.00, "verte", 0.90, 0.10], [Infinity, "bleue", 1.00, 0.20]];
    const iz = zones.findIndex(z => pct < z[0]);
    const z = zones[iz];
    const position = Math.max(0, Math.min(1, (pct - z[2]) / z[3]));
    return { categorie: cat[0], sousCategorie: cat[1], ...s, pctCso: pct, zone: z[1], indexZone: iz, position };
  }

  return { TOL_PCT, TOL_MIN, MESURE_DEBUT, ECART_ARRET, puissancePour, tolerance, metsDe, metsSiMax, puissanceRetenue, mesurer,
           FACTEUR, H_MIN_STEP, H_MAX_STEP, CADENCE_MAX, NB_PALIERS, METS_MIN, METS_MAX, ITEMS, JOGGING, ESCALIERS, NIVEAUX, TRES_DIFFICILE,
           etape1, ccrEstimee, cadencesPrevues, cadence, hauteurPour, demarrer, suivant, doitArreter, resultat, seuils, categorie };
})();
if (typeof module !== "undefined") module.exports = CARDIOTEST;

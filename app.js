/* =========================================================
   NaturaLift — app.js
   Calculateur nutritionnel + suivi quotidien + historique long
   terme + bilans hebdo/mensuels + base d'aliments réutilisables
   + scanner de code-barres (Open Food Facts).
   Vanilla JS, aucune dépendance de build. Compatible anciens
   navigateurs Android (pas d'optional chaining ni de nullish
   coalescing).
   ========================================================= */

(function () {
  "use strict";

  var STORAGE_PROFILE = "nl_profile_v1";
  var STORAGE_HISTORY = "nl_history_v1";   // { "YYYY-MM-DD": dayRecord }
  var STORAGE_FOODS = "nl_foods_v1";       // [ { id, name, kcal, protein, fat, carbs } ] pour 100g
  var STORAGE_WEIGHTS = "nl_weights_v1";   // [ { date, weight } ]
  var STORAGE_MEASUREMENTS = "nl_measurements_v1"; // [ { date, waist?, chest?, hips?, arm?, thigh? } ]
  var STORAGE_FAVORITES = "nl_favorites_v1";       // [ { id, name, items: [...] } ]
  var STORAGE_USAGE = "nl_food_usage_v1";          // { foodId: count }
  var STORAGE_LAST_BACKUP = "nl_last_backup_v1"; // date du dernier export
  var STORAGE_LOG_LEGACY = "nl_log_v1";    // ancienne version (migration)
  var MAX_HISTORY_DAYS = 400;              // ~13 mois, borne la taille du localStorage
  var MAX_SUGGESTIONS = 8;
  // API v2 + liste de champs : réponse quelques Ko au lieu de ~100 Ko.
  var OFF_API_BASE = "https://world.openfoodfacts.org/api/v2/product/";
  var OFF_FIELDS = "product_name,product_name_fr,generic_name,generic_name_fr,brands,nutriments,serving_quantity,quantity,product_quantity,product_quantity_unit,image_front_url";

  /* ---------------------------------------------------------
     Constantes métier
     --------------------------------------------------------- */

  var OBJECTIVE_CONFIG = {
    seche: {
      label: "Sèche",
      kcalAdjust: { H: -0.20, F: -0.17 },
      proteinPerKg: { H: 2.4, F: 2.3 },
      fatPerKg: { H: 0.9, F: 1.0 }
    },
    prise: {
      label: "Prise de masse",
      kcalAdjust: { H: 0.12, F: 0.10 },
      proteinPerKg: { H: 1.9, F: 1.8 },
      fatPerKg: { H: 1.0, F: 1.1 }
    },
    maintien: {
      label: "Maintien",
      kcalAdjust: { H: 0, F: 0 },
      proteinPerKg: { H: 1.9, F: 1.8 },
      fatPerKg: { H: 1.0, F: 1.1 }
    },
    recomp: {
      label: "Recomposition corporelle",
      kcalAdjust: { H: -0.05, F: -0.03 },
      proteinPerKg: { H: 2.2, F: 2.1 },
      fatPerKg: { H: 1.0, F: 1.1 }
    }
  };

  // Niveau d'activité = métier (hors sport) + séances de sport.
  // Facteurs du métier inspirés des niveaux d'activité physique (PAL) de la FAO/OMS ;
  // une séance de musculation d'environ 1 h ≈ 250-300 kcal, soit ≈ +0,025 par séance hebdomadaire.
  var JOB_FACTORS = { none: 1.25, assis: 1.35, debout: 1.5, actif: 1.6, physique: 1.8 };
  var JOB_LABELS = {
    none: "Sans emploi / études",
    assis: "Travail assis",
    debout: "Travail debout",
    actif: "Travail debout en marchant",
    physique: "Travail physique"
  };
  var SESSION_FACTOR = 0.025;
  var ACTIVITY_MIN = 1.2;
  var ACTIVITY_MAX = 2.2;

  function activityFromJob(job, sessions) {
    var base = JOB_FACTORS.hasOwnProperty(job) ? JOB_FACTORS[job] : JOB_FACTORS.debout;
    var n = Math.max(0, Math.min(7, sessions || 0));
    var value = base + n * SESSION_FACTOR;
    return Math.round(Math.max(ACTIVITY_MIN, Math.min(ACTIVITY_MAX, value)) * 1000) / 1000;
  }

  // Ancien profil (sélecteur unique) : on devine le métier le plus proche.
  function guessJobFromActivity(activity) {
    if (activity >= 1.85) return { job: "physique", sessions: 3 };
    if (activity >= 1.7) return { job: "actif", sessions: 4 };
    if (activity >= 1.5) return { job: "debout", sessions: 3 };
    if (activity >= 1.35) return { job: "assis", sessions: 2 };
    return { job: "assis", sessions: 0 };
  }

  var FAT_FLOOR_PER_KG = { H: 0.8, F: 0.95 };
  var KCAL_PER_G = { protein: 4, fat: 9, carbs: 4 };

  var MACRO_META = {
    protein: { label: "Protéines", unit: "g", color: "var(--lime)" },
    fat: { label: "Lipides", unit: "g", color: "var(--amber)" },
    carbs: { label: "Glucides", unit: "g", color: "var(--cyan)" }
  };

  // Base d'aliments de départ (valeurs usuelles pour 100g, pratiquants naturels).
  var DEFAULT_FOODS = [
    { id: "d-poulet", name: "Blanc de poulet (cru)", kcal: 110, protein: 23.4, fat: 1.5, carbs: 0 },
    { id: "d-riz", name: "Riz basmati (cru)", kcal: 350, protein: 7.5, fat: 0.6, carbs: 78 },
    { id: "d-oeuf", name: "Œuf entier", kcal: 155, protein: 13, fat: 11, carbs: 1.1 },
    { id: "d-avoine", name: "Flocons d'avoine", kcal: 375, protein: 13, fat: 7, carbs: 60 },
    { id: "d-fromageblanc", name: "Fromage blanc 0%", kcal: 45, protein: 8, fat: 0.2, carbs: 4 },
    { id: "d-huileolive", name: "Huile d'olive", kcal: 900, protein: 0, fat: 100, carbs: 0 },
    { id: "d-pates", name: "Pâtes (crues)", kcal: 350, protein: 12, fat: 1.5, carbs: 70 },
    { id: "d-patatedouce", name: "Patate douce (crue)", kcal: 86, protein: 1.6, fat: 0.1, carbs: 20 },
    { id: "d-banane", name: "Banane", kcal: 89, protein: 1.1, fat: 0.3, carbs: 23 },
    { id: "d-amandes", name: "Amandes", kcal: 579, protein: 21, fat: 50, carbs: 22 },
    { id: "d-saumon", name: "Saumon", kcal: 208, protein: 20, fat: 13, carbs: 0 },
    { id: "d-boeufhache", name: "Bœuf haché 5% MG", kcal: 137, protein: 21, fat: 5, carbs: 0 },
    { id: "d-lait", name: "Lait demi-écrémé", kcal: 46, protein: 3.3, fat: 1.6, carbs: 4.8 },
    { id: "d-yaourtgrec", name: "Yaourt grec nature", kcal: 97, protein: 9, fat: 5, carbs: 4 },
    { id: "d-thon", name: "Thon au naturel (boîte)", kcal: 116, protein: 26, fat: 1, carbs: 0 },
    { id: "d-paincomplet", name: "Pain complet", kcal: 247, protein: 9, fat: 3.5, carbs: 41 },
    { id: "d-brocoli", name: "Brocoli", kcal: 34, protein: 2.8, fat: 0.4, carbs: 7 },
    { id: "d-beurrecacahuete", name: "Beurre de cacahuète", kcal: 588, protein: 25, fat: 50, carbs: 20 },
    { id: "d-lentilles", name: "Lentilles cuites", kcal: 116, protein: 9, fat: 0.4, carbs: 20 },
    { id: "d-whey", name: "Whey protéine (poudre)", kcal: 380, protein: 75, fat: 6, carbs: 8 }
  ];

  // Fibres pour 100 g des aliments de départ (Ciqual, ANSES).
  var DEFAULT_FIBER = {
    "d-poulet": 0, "d-riz": 1.1, "d-oeuf": 0, "d-avoine": 10, "d-fromageblanc": 0, "d-huileolive": 0, "d-pates": 2.9,
    "d-patatedouce": 3, "d-banane": 2.7, "d-amandes": 12.5, "d-saumon": 0, "d-boeufhache": 0, "d-lait": 0, "d-yaourtgrec": 0,
    "d-thon": 0, "d-paincomplet": 7.3, "d-brocoli": 2.6, "d-beurrecacahuete": 5, "d-lentilles": 8.5, "d-whey": 0
  };
  var FIBER_TARGET = 30; // g par jour, repère ANSES pour un adulte

  // Portions usuelles des aliments de départ (« 2 œufs » plutôt que 100 g).
  var DEFAULT_PORTIONS = {
    "d-oeuf": { label: "œuf", grams: 50 },
    "d-banane": { label: "banane", grams: 120 },
    "d-paincomplet": { label: "tranche", grams: 35 },
    "d-yaourtgrec": { label: "pot", grams: 150 },
    "d-whey": { label: "dose", grams: 30 },
    "d-huileolive": { label: "c. à soupe", grams: 10 },
    "d-beurrecacahuete": { label: "c. à soupe", grams: 15 },
    "d-amandes": { label: "poignée", grams: 30 },
    "d-fromageblanc": { label: "pot", grams: 100 },
    "d-thon": { label: "boîte égouttée", grams: 112 }
  };
  var STORAGE_PORTIONS_SEEDED = "nl_portions_seeded_v1";

  // Vignette d'un aliment, d'après son nom : [mots, dessin].
  var FOOD_ICONS = [
    [/pizza/, "🍕"], [/burger|sandwich/, "🍔"], [/kebab|tacos|wrap|tortilla/, "🌯"], [/lasagne|\bpates\b|spaghetti|macaroni|coquillette|penne/, "🍝"], [/soupe|potage/, "🍲"],
    [/chocolat|nutella|cacao/, "🍫"], [/\bmiel\b/, "🍯"], [/confiture|gelee/, "🍓"], [/glace|sorbet/, "🍨"], [/gateau|biscuit|cookie|brownie/, "🍪"], [/bonbon/, "🍬"],
    [/\bcafe\b/, "☕"], [/\bthe\b|tisane/, "🍵"], [/whey|proteine|caseine|shaker/, "🥤"], [/\bjus\b|soda|cola|sirop/, "🧃"], [/\bvin\b/, "🍷"], [/biere/, "🍺"],
    [/cacahuete|arachide|amande|cajou|pistache/, "🥜"], [/\bnoix\b|noisette/, "🌰"], [/\bhuile\b|olive/, "🫒"], [/beurre/, "🧈"],
    [/poulet|dinde|volaille|canard/, "🍗"], [/jambon|bacon|lardon|porc/, "🥓"], [/boeuf|steak|veau|agneau|viande/, "🥩"], [/\bthon\b|sardine|maquereau/, "🐟"],
    [/saumon|cabillaud|colin|merlu|truite|poisson/, "🐟"], [/crevette/, "🦐"], [/tofu|seitan|tempeh/, "🍢"], [/\boeufs?\b/, "🥚"],
    [/fromage blanc|skyr|yaourt|petit suisse|faisselle|\blait\b/, "🥛"], [/fromage|emmental|comte|mozzarella|camembert|gruyere|feta|chevre/, "🧀"],
    [/avoine|muesli|granola|cereales|porridge/, "🥣"], [/\bpain\b|biscotte|brioche/, "🍞"], [/\briz\b/, "🍚"], [/semoule|couscous|quinoa|boulgour|\bble\b/, "🌾"], [/lentille|pois chiche|haricots? (rouge|blanc|noir)/, "🫘"],
    [/patates? douces?/, "🍠"], [/pommes? de terre|frites?/, "🥔"], [/kiwi/, "🥝"], [/clementine|mandarine|orange/, "🍊"], [/citron/, "🍋"], [/pomme/, "🍎"], [/poire/, "🍐"], [/banane/, "🍌"],
    [/fraise|framboise/, "🍓"], [/raisin/, "🍇"], [/peche|nectarine|abricot/, "🍑"], [/ananas/, "🍍"], [/mangue/, "🥭"], [/melon/, "🍈"], [/pasteque/, "🍉"], [/cerise/, "🍒"], [/myrtille/, "🫐"],
    [/avocat/, "🥑"], [/tomate/, "🍅"], [/carotte/, "🥕"], [/courgette|concombre/, "🥒"], [/poivron/, "🫑"], [/aubergine/, "🍆"], [/brocoli|chou/, "🥦"], [/champignon/, "🍄"], [/\bmais\b/, "🌽"],
    [/oignon|echalote/, "🧅"], [/salade|epinard|haricots? verts?|petits pois|legume/, "🥬"], [/sauce|ketchup|mayonnaise|moutarde/, "🥫"]
  ];

  function foodIcon(name) {
    var n = normalizeText(name), all = RESTO.concat(RESTO_EXTRAS);
    if (/\(estime\)$/.test(n)) for (var j = 0; j < all.length; j++) if (all[j][1] + " (estimé)" === name) return all[j][0];
    for (var i = 0; i < FOOD_ICONS.length; i++) if (FOOD_ICONS[i][0].test(n)) return FOOD_ICONS[i][1];
    return "🍽️";
  }

  function foodIconHtml(name) { return '<span class="food-ico" aria-hidden="true">' + foodIcon(name) + '</span>'; }

  // Aliments qui se comptent à la pièce : [début du nom, nom de la pièce, grammes
  // mangés, maximum par repas, demi-pièce possible]. Poids moyens, sans peau ni noyau.
  var PIECES = [
    [/^kiwis?\b/, "kiwi", 75, 1], [/^(clementine|mandarine)s?\b/, "clémentine", 70, 2], [/^pommes?\b(?! de terre)/, "pomme", 150, 1],
    [/^poires?\b/, "poire", 150, 1], [/^oranges?\b/, "orange", 150, 1], [/^bananes?\b/, "banane", 120, 1], [/^peches?\b/, "pêche", 130, 1],
    [/^(nectarine|brugnon)s?\b/, "nectarine", 130, 1], [/^abricots?\b/, "abricot", 45, 3], [/^prunes?\b/, "prune", 35, 4], [/^figues?\b/, "figue", 50, 3],
    [/^pamplemousses?\b/, "pamplemousse", 200, 1, true], [/^mangues?\b/, "mangue", 200, 1, true], [/^avocats?\b/, "avocat", 140, 1, true],
    [/^tomates?\b(?!.*cerise)/, "tomate", 120, 2], [/^carottes?\b/, "carotte", 100, 2], [/^courgettes?\b/, "courgette", 200, 1],
    [/^poivrons?\b/, "poivron", 150, 1], [/^concombres?\b/, "concombre", 300, 1, true], [/^aubergines?\b/, "aubergine", 250, 1, true],
    [/^pommes? de terre\b/, "pomme de terre", 150, 3], [/^patates? douces?\b/, "patate douce", 250, 1, true],
    [/^oeufs?\b/, "œuf", 50, 3], [/^(steaks? haches?|boeuf hache|viande hachee)\b/, "steak haché", 125, 2]
  ];

  function pieceRule(name) {
    var n = normalizeText(name), i;
    if (/\bjus\b|compote|\bseche(e|s|es)?\b|\bsecs?\b|confit|sirop|puree|chips|nectar|tarte|gateau|yaourt|glace|confiture|cuit|vapeur|surgele|frit|appertis|conserve|poudre|\bblancs? d|\bjaunes?\b.*oeuf|^oeufs?.*(blanc|jaune|brouille)|omelette|soupe|sauce|dauphine|noisette|duchesse|rapee|farci/.test(n)) return null;
    for (i = 0; i < PIECES.length; i++) if (PIECES[i][0].test(n)) return { label: PIECES[i][1], grams: PIECES[i][2], max: PIECES[i][3], half: !!PIECES[i][4] };
    return null;
  }

  // Portion d'un aliment : la sienne, sinon la pièce habituelle (« kiwi », « pomme »…).
  function portionOf(food) {
    var r = food.portion ? null : pieceRule(food.name);
    return food.portion || (r ? { label: r.label, grams: r.grams } : null);
  }

  // « 1 kiwi », « 3 œufs », « ½ avocat », « 2 boîtes égouttées », « 1 ½ c. à soupe ».
  function pieceText(n, label) {
    var whole = Math.floor(n + 0.02), half = Math.abs(n - whole - 0.5) < 0.02;
    if (!half && Math.abs(n - Math.round(n)) > 0.02) return fmtNum(round1(n)) + " × " + label;
    var num = half ? (whole ? whole + " ½" : "½") : String(Math.round(n));
    if (n < 2) return num + " " + label;
    var stop = false;
    return num + " " + label.split(" ").map(function (w) {
      if (/^(de|du|des|à|a|au|en|avec|d'.*)$/i.test(w)) stop = true;
      if (stop || !/^[a-zà-ÿœæ-]{3,}$/i.test(w) || /[sxz]$/i.test(w)) return w;
      return w + (/(eau|eu)$/i.test(w) ? "x" : "s");
    }).join(" ");
  }

  /* ---------------------------------------------------------
     Utilitaires génériques
     --------------------------------------------------------- */

  function $(id) { return document.getElementById(id); }

  function round(n) { return Math.round(n); }
  function round1(n) { return Math.round(n * 10) / 10; }

  function pad2(n) { return n < 10 ? "0" + n : "" + n; }

  function dateKeyFromDate(d) {
    return d.getFullYear() + "-" + pad2(d.getMonth() + 1) + "-" + pad2(d.getDate());
  }

  function todayKey() { return dateKeyFromDate(new Date()); }

  function parseDateKey(key) {
    var parts = key.split("-");
    return new Date(parseInt(parts[0], 10), parseInt(parts[1], 10) - 1, parseInt(parts[2], 10));
  }

  function addDays(d, n) {
    var copy = new Date(d.getFullYear(), d.getMonth(), d.getDate());
    copy.setDate(copy.getDate() + n);
    return copy;
  }

  function formatDateLong(key) {
    var d = parseDateKey(key);
    var label = d.toLocaleDateString("fr-FR", { weekday: "long", day: "numeric", month: "long" });
    return label.charAt(0).toUpperCase() + label.slice(1);
  }

  function formatDateShort(key) {
    var d = parseDateKey(key);
    return d.toLocaleDateString("fr-FR", { day: "numeric", month: "short" });
  }

  function readJSON(key) {
    var raw = null;
    try { raw = localStorage.getItem(key); } catch (e) { return null; }
    if (!raw) return null;
    try { return JSON.parse(raw); } catch (e2) { return null; }
  }

  // Toutes les écritures passent par ici : si le stockage est plein
  // (souvent à cause des photos), on prévient au lieu de perdre la
  // donnée en silence. Retourne true si l'écriture a réussi.
  var lastStorageAlert = 0;
  function writeJSON(key, value) {
    try {
      localStorage.setItem(key, JSON.stringify(value));
      return true;
    } catch (e) {
      var now = Date.now();
      if (now - lastStorageAlert > 3000) {
        lastStorageAlert = now;
        uiAlert("Stockage de l'appareil plein : la dernière modification n'a PAS été enregistrée.\n\nExporte une sauvegarde (Aliments › Sauvegarde), puis supprime des photos de repas ou d'anciennes journées.");
      }
      return false;
    }
  }

  // Recherche tolérante : ignore majuscules, accents et ligatures,
  // pour que "oeuf" trouve "Œuf" et "pates" trouve "Pâtes".
  function normalizeText(str) {
    var s = String(str || "").toLowerCase().replace(/œ/g, "oe").replace(/æ/g, "ae");
    if (s.normalize) s = s.normalize("NFD").replace(/[̀-ͯ]/g, "");
    return s.replace(/\s+/g, " ").trim();
  }

  // Vrai si chaque mot de la recherche apparaît dans le nom, dans
  // n'importe quel ordre : "poulet blanc" trouve "Blanc de poulet".
  function matchesQuery(name, query) {
    var n = normalizeText(name);
    var words = normalizeText(query).split(" ");
    for (var i = 0; i < words.length; i++) {
      if (words[i] && n.indexOf(words[i]) === -1) return false;
    }
    return true;
  }

  // Échappe aussi les guillemets : indispensable quand le texte va dans
  // un attribut (aria-label="…"), sinon un nom de produit contenant "
  // (Open Food Facts est une base communautaire) casserait la page.
  function escapeHtml(str) {
    return String(str === undefined || str === null ? "" : str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  // Une photo de repas n'est acceptée que si c'est une vraie image
  // encodée (data:image/…;base64). Tout le reste est ignoré.
  var SAFE_PHOTO_RE = /^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+\/=]+$/;
  function safePhoto(src) {
    return (typeof src === "string" && src.length < 400000 && SAFE_PHOTO_RE.test(src)) ? src : null;
  }

  function genId(prefix) {
    return prefix + "-" + Date.now() + "-" + Math.floor(Math.random() * 1000);
  }

  // Lit un nombre saisi au clavier français : "78,4" comme "78.4".
  // Renvoie NaN si le champ est vide ou invalide.
  function parseNum(value) {
    var s = String(value === undefined || value === null ? "" : value).replace(/\s/g, "").replace(",", ".");
    if (s === "" || !/^-?\d*\.?\d+$|^-?\d+\.$/.test(s)) return NaN;
    return parseFloat(s);
  }

  // Affiche un nombre à la française (virgule décimale).
  function fmtNum(n) { return String(n).replace(".", ","); }

  /* ---------------------------------------------------------
     Interface : dialogue (remplace alert / confirm / prompt,
     qui sont laids et cassent l'effet "appli" une fois installée)
     et toast avec bouton Annuler.
     --------------------------------------------------------- */

  var dialogState = { onOk: null, onCancel: null };

  function openDialog(opts) {
    dialogState.onOk = opts.onOk || null;
    dialogState.onCancel = opts.onCancel || null;
    $("uiDialogMsg").textContent = opts.message;
    var input = $("uiDialogInput");
    input.hidden = !opts.input;
    input.value = opts.input && opts.input.value ? opts.input.value : "";
    input.placeholder = opts.input && opts.input.placeholder ? opts.input.placeholder : "";
    var ok = $("uiDialogOk");
    ok.textContent = opts.okLabel || "OK";
    ok.className = opts.danger ? "btn-primary btn-danger" : "btn-primary";
    $("uiDialogCancel").hidden = opts.cancelLabel === null;
    $("uiDialogCancel").textContent = opts.cancelLabel || "Annuler";
    $("uiDialogBox").classList.toggle("single-action", opts.cancelLabel === null);
    $("uiDialog").hidden = false;
    window.setTimeout(function () { (opts.input ? input : ok).focus(); }, 30);
  }

  function closeDialog() { $("uiDialog").hidden = true; }

  function setupDialog() {
    $("uiDialogBox").addEventListener("submit", function (e) {
      e.preventDefault();
      var cb = dialogState.onOk;
      var value = $("uiDialogInput").value;
      closeDialog();
      if (cb) cb(value);
    });
    $("uiDialogCancel").addEventListener("click", function () {
      var cb = dialogState.onCancel;
      closeDialog();
      if (cb) cb();
    });
    $("uiDialog").addEventListener("click", function (e) {
      if (e.target === $("uiDialog")) $("uiDialogCancel").click();
    });
  }

  function uiAlert(message, onOk) {
    openDialog({ message: message, okLabel: "OK", cancelLabel: null, onOk: onOk });
  }

  function uiConfirm(message, okLabel, onOk, danger) {
    openDialog({ message: message, okLabel: okLabel, onOk: onOk, danger: danger });
  }

  function uiPrompt(message, placeholder, onOk) {
    openDialog({
      message: message,
      okLabel: "Enregistrer",
      input: { placeholder: placeholder },
      onOk: function (value) { if (value && value.trim()) onOk(value.trim()); }
    });
  }

  var toastState = { timer: null, undo: null };

  function hideToast() {
    $("uiToast").hidden = true;
    toastState.undo = null;
    if (toastState.timer) { window.clearTimeout(toastState.timer); toastState.timer = null; }
  }

  function showToast(message, undoFn) {
    hideToast();
    $("uiToastMsg").textContent = message;
    $("uiToastUndo").hidden = !undoFn;
    toastState.undo = undoFn || null;
    $("uiToast").hidden = false;
    toastState.timer = window.setTimeout(hideToast, undoFn ? 6000 : 2500);
  }

  function setupToast() {
    $("uiToastUndo").addEventListener("click", function () {
      var fn = toastState.undo;
      hideToast();
      if (fn) fn();
    });
  }

  // Exécute une action destructrice SANS demander confirmation, mais
  // garde une copie des clés de stockage concernées pour pouvoir tout
  // remettre en un tap ("Annuler" dans le toast). Plus rapide qu'une
  // confirmation, et plus sûr : une erreur se rattrape.
  function withUndo(keys, message, action, refresh) {
    var snapshot = {};
    for (var i = 0; i < keys.length; i++) {
      try { snapshot[keys[i]] = localStorage.getItem(keys[i]); } catch (e) { snapshot[keys[i]] = null; }
    }
    action();
    refresh();
    showToast(message, function () {
      for (var j = 0; j < keys.length; j++) {
        try {
          if (snapshot[keys[j]] === null) localStorage.removeItem(keys[j]);
          else localStorage.setItem(keys[j], snapshot[keys[j]]);
        } catch (e) { /* noop */ }
      }
      refresh();
    });
  }

  /* ---------------------------------------------------------
     Calcul du métabolisme et des macros (Mifflin-St Jeor)
     --------------------------------------------------------- */

  // Rythme selon l'objectif et la masse grasse : plus on est sec, plus la
  // sèche doit être lente pour garder son muscle ; avec plus de réserves,
  // elle peut aller un peu plus vite. Prise de masse plus douce si la
  // masse grasse est déjà haute.
  function phasePace(objective, sex, bf) {
    var pace = { adjust: OBJECTIVE_CONFIG[objective].kcalAdjust[sex], weeklyPct: OBJECTIVE_WEEKLY_TARGET_PCT[objective] };
    if (bf === null) return pace;
    var pct = bf * 100 - (sex === "F" ? 8 : 0); // repères femme ≈ homme + 8 points
    if (objective === "seche") {
      var step = pct < 10 ? [-0.12, -0.35] : pct < 15 ? [-0.16, -0.5] : pct < 25 ? [-0.20, -0.6] : [-0.24, -0.7];
      pace.adjust = sex === "F" ? step[0] * 0.85 : step[0];
      pace.weeklyPct = step[1];
    } else if (objective === "prise" && pct >= 20) {
      pace.adjust = pace.adjust / 2;
      pace.weeklyPct = 0.15;
    }
    return pace;
  }

  function computeTargets(profile) {
    var sex = profile.sex;
    var age = profile.age;
    var weight = profile.weight;
    var height = profile.height;
    var activity = profile.activity;
    var objective = profile.objective;

    // Masse grasse connue : le métabolisme dépend surtout de la masse
    // maigre (Katch-McArdle). Sinon, Mifflin-St Jeor.
    var bf = profileBodyFat(profile);
    var lean = bf === null ? null : weight * (1 - bf);
    var bmr;
    if (lean !== null) bmr = 370 + 21.6 * lean;
    else if (sex === "H") bmr = 10 * weight + 6.25 * height - 5 * age + 5;
    else bmr = 10 * weight + 6.25 * height - 5 * age - 161;

    // Dépense : la formule par défaut, ou la dépense réelle mesurée à
    // partir du journal et des pesées si l'utilisateur l'a adoptée.
    var tdeeFormula = bmr * activity;
    var tdee = profile.tdeeOverride ? profile.tdeeOverride : tdeeFormula;
    var config = OBJECTIVE_CONFIG[objective];
    var pace = phasePace(objective, sex, profile.age < 18 ? null : bf); // pas de sèche accélérée avant 18 ans
    var targetKcal = tdee * (1 + pace.adjust);
    // Jamais sous le métabolisme de base en sèche.
    if (objective === "seche") targetKcal = Math.max(targetKcal, Math.min(bmr, tdee));

    // Les repères en g/kg valent pour quelqu'un d'assez sec (15 % homme,
    // 25 % femme) : avec la masse grasse, on les applique à la masse maigre.
    var proteinG = config.proteinPerKg[sex] * weight;
    if (lean !== null) proteinG = config.proteinPerKg[sex] * lean / (sex === "H" ? 0.85 : 0.75);
    var fatFromRatio = config.fatPerKg[sex] * weight;
    var fatFloor = FAT_FLOOR_PER_KG[sex] * weight;
    var fatG = Math.max(fatFromRatio, fatFloor);

    var kcalUsedByProteinAndFat = proteinG * KCAL_PER_G.protein + fatG * KCAL_PER_G.fat;
    var carbsKcal = targetKcal - kcalUsedByProteinAndFat;
    var carbsG = carbsKcal > 0 ? carbsKcal / KCAL_PER_G.carbs : 0;

    return {
      bmr: round(bmr),
      tdee: round(tdee),
      tdeeFormula: round(tdeeFormula),
      tdeeSource: profile.tdeeOverride ? "real" : "formula",
      tdeeLean: lean !== null,
      kcalAdjustPct: tdee > 0 ? round((targetKcal / tdee - 1) * 100) : 0,
      weeklyPct: pace.weeklyPct,
      kcal: round(targetKcal),
      protein: round(proteinG),
      fat: round(fatG),
      carbs: round(carbsG),
      objectiveLabel: config.label
    };
  }

  /* ---------------------------------------------------------
     Base d'aliments — stockage et CRUD
     --------------------------------------------------------- */

  function loadFoods() {
    var foods = readJSON(STORAGE_FOODS);
    if (!foods) {
      foods = DEFAULT_FOODS.map(function (f) {
        var copy = { id: f.id, name: f.name, kcal: f.kcal, protein: f.protein, fat: f.fat, carbs: f.carbs };
        if (DEFAULT_PORTIONS[f.id]) copy.portion = DEFAULT_PORTIONS[f.id];
        if (DEFAULT_FIBER[f.id] !== undefined) copy.fiber = DEFAULT_FIBER[f.id];
        return copy;
      });
      writeJSON(STORAGE_FOODS, foods);
      writeJSON(STORAGE_PORTIONS_SEEDED, true);
    }
    return foods;
  }

  // Une seule fois : ajoute les portions par défaut aux aliments de
  // départ d'une base déjà existante (sans toucher à ce que tu as modifié).
  function seedDefaultPortions() {
    if (readJSON(STORAGE_PORTIONS_SEEDED)) return;
    var foods = loadFoods();
    for (var i = 0; i < foods.length; i++) {
      if (DEFAULT_PORTIONS[foods[i].id] && foods[i].portion === undefined) foods[i].portion = DEFAULT_PORTIONS[foods[i].id];
    }
    saveFoods(foods);
    writeJSON(STORAGE_PORTIONS_SEEDED, true);
  }

  // Une seule fois, pour une base créée avant le 12/12/2026 :
  // - « Blanc de poulet (cru) » avait les valeurs du poulet CUIT ; on ne
  //   corrige que s'il n'a pas été modifié à la main ;
  // - les fibres sont ajoutées aux aliments reconnus.
  // Le journal déjà enregistré n'est pas touché.
  var STORAGE_FOODS_FIXED = "nl_foods_fix_v2";
  function upgradeFoods() {
    if (readJSON(STORAGE_FOODS_FIXED)) return;
    var foods = loadFoods();
    var byName = {};
    (getCiqual() || []).forEach(function (c) { if (c.fiber !== null) byName[c.norm] = c.fiber; });
    foods.forEach(function (f) {
      if (f.id === "d-poulet" && f.kcal === 165 && f.protein === 31) { f.kcal = 110; f.protein = 23.4; f.fat = 1.5; }
      if (f.fiber !== undefined) return;
      var known = byName[normalizeText(f.name)];
      if (DEFAULT_FIBER[f.id] !== undefined) f.fiber = DEFAULT_FIBER[f.id];
      else if (known !== undefined) f.fiber = round1(known);
    });
    if (writeJSON(STORAGE_FOODS, foods)) writeJSON(STORAGE_FOODS_FIXED, true);
  }

  function saveFoods(foods) {
    writeJSON(STORAGE_FOODS, foods);
  }

  function findFoodByName(foods, name) {
    var wanted = normalizeText(name);
    if (!wanted) return null;
    for (var i = 0; i < foods.length; i++) {
      if (normalizeText(foods[i].name) === wanted) return foods[i];
    }
    return null;
  }

  function findFoodById(foods, id) {
    for (var i = 0; i < foods.length; i++) {
      if (foods[i].id === id) return foods[i];
    }
    return null;
  }

  function findFoodByBarcode(foods, barcode) {
    if (!barcode) return null;
    for (var i = 0; i < foods.length; i++) {
      if (foods[i].barcode && foods[i].barcode === barcode) return foods[i];
    }
    return null;
  }

  function searchFoods(query, limit) {
    var q = normalizeText(query);
    if (!q) return [];
    var usage = loadUsage();
    var foods = loadFoods().slice();
    foods.sort(function (a, b) {
      // les noms qui commencent par la recherche d'abord, puis les plus utilisés
      var pa = normalizeText(a.name).indexOf(q) === 0 ? 1 : 0;
      var pb = normalizeText(b.name).indexOf(q) === 0 ? 1 : 0;
      if (pb !== pa) return pb - pa;
      var ua = usage[a.id] || 0, ub = usage[b.id] || 0;
      if (ub !== ua) return ub - ua;
      return a.name.localeCompare(b.name, "fr");
    });
    var matches = [];
    for (var i = 0; i < foods.length && matches.length < limit; i++) {
      if (matchesQuery(foods[i].name, q)) matches.push(foods[i]);
    }
    return matches;
  }

  /* ---------------------------------------------------------
     Bases d'aliments prêtes à l'emploi
     - Ciqual (ANSES) : ~3 460 aliments génériques français, valeurs de
       laboratoire, embarqués dans ciqual.js (marche hors ligne).
     - Open Food Facts : produits de marque, recherche par nom en ligne.
     Un aliment choisi dans l'une de ces bases est copié dans « ta base »,
     puis se comporte comme les autres (portions, favoris, liste de courses).
     --------------------------------------------------------- */

  // Mots courants qui n'ont pas le même nom dans Ciqual.
  var CIQUAL_SYNONYMS = [
    [/\bblanc de poulet\b|\bfilet de poulet\b|\bescalope de poulet\b/, "poulet filet"],
    [/\bblanc de dinde\b|\bfilet de dinde\b/, "dinde escalope"],
    [/\bescalope de (dinde|porc|veau)\b/, "$1 escalope"],
    [/\bsteak hache\b/, "steak hache"],
    [/\bpates\b/, "pates"],
    [/\boeufs\b/, "oeuf"],
    [/\bpdt\b|\bpatates?\b(?! douce)/, "pomme de terre"],
    [/\bflocons d'avoine\b/, "avoine flocon"]
  ];

  // Groupes Ciqual moins utiles pour un journal de musculation.
  var CIQUAL_DEMOTE = { "1101": 30, "1102": 30, "1103": 30, "1104": 30, "0101": 6, "0103": 4, "0104": 6, "0105": 6, "0106": 6 };

  // Produits courants en salle absents de Ciqual : valeurs moyennes des
  // étiquettes du commerce, pour 100 g. [nom, kcal, prot, gluc, lip, portion]
  var USUAL_FOODS = [
    ["Skyr nature", 63, 11, 4, 0.2, { label: "pot", grams: 150 }],
    ["Skyr aux fruits", 80, 8.5, 10.5, 0.2, { label: "pot", grams: 150 }],
    ["Yaourt grec 0 % (type Fage)", 54, 10.3, 3, 0, { label: "pot", grams: 170 }],
    ["Whey isolat (poudre)", 370, 88, 2, 1, { label: "dose", grams: 30 }],
    ["Caséine (poudre)", 360, 80, 5, 1.5, { label: "dose", grams: 30 }],
    ["Protéine végétale de pois (poudre)", 380, 80, 3, 6, { label: "dose", grams: 30 }],
    ["Barre protéinée (moyenne)", 360, 30, 35, 12, { label: "barre", grams: 60 }],
    ["Crème de riz", 370, 7, 82, 1, null]
  ];

  var ciqualIndex = null;
  function getCiqual() {
    if (ciqualIndex) return ciqualIndex;
    var src = window.CIQUAL;
    if (!src || !src.foods) return null;
    ciqualIndex = src.foods.map(function (f) {
      return { code: f[0], name: f[1], group: f[2], kcal: f[3], protein: f[4], carbs: f[5], fat: f[6], fiber: typeof f[7] === "number" ? f[7] : null, norm: normalizeText(f[1]) };
    });
    USUAL_FOODS.forEach(function (u, i) {
      ciqualIndex.push({ code: "u" + i, name: u[0], group: "usuel", kcal: u[1], protein: u[2], carbs: u[3], fat: u[4], portion: u[5], fiber: null, norm: normalizeText(u[0]) });
    });
    return ciqualIndex;
  }

  function ciqualQueryWords(query) {
    var q = normalizeText(query);
    for (var i = 0; i < CIQUAL_SYNONYMS.length; i++) q = q.replace(CIQUAL_SYNONYMS[i][0], CIQUAL_SYNONYMS[i][1]);
    // "de", "la", "du"… n'aident pas à trouver (ex : "escalope de dinde").
    return q.split(" ").filter(function (w) { return (w.length > 1 || /^\d$/.test(w)) && ["de", "du", "des", "la", "le", "les", "au", "aux", "et", "en"].indexOf(w) < 0; });
  }

  function searchCiqual(query, limit, excludeNames) {
    var db = getCiqual();
    if (!db) return [];
    var words = ciqualQueryWords(query);
    if (!words.length) return [];
    var out = [];
    for (var i = 0; i < db.length; i++) {
      var f = db[i];
      var ok = true;
      for (var w = 0; w < words.length; w++) {
        var word = words[w];
        // Un nombre doit correspondre en entier : "5" trouve "5% MG", pas "15% MG".
        if (/^\d+$/.test(word) ? !new RegExp("(^|[^0-9,])" + word + "([^0-9,]|$)").test(f.norm) : f.norm.indexOf(word) === -1) { ok = false; break; }
      }
      if (!ok || (excludeNames && excludeNames[f.norm])) continue;
      // Plus le nom est court et commence par la recherche, plus c'est un aliment « de base ».
      var score = f.name.length / 12;
      if (f.norm.indexOf(words[0]) === 0) score -= 4;
      if (/\bcru(e|s|es)?\b/.test(f.norm)) score -= 1.5;
      if (/aliment moyen/.test(f.norm)) score += 1;
      if (/preemballe|appertise|surgele|fait maison/.test(f.norm)) score += 1.5;
      score += CIQUAL_DEMOTE[f.group] || 0;
      out.push({ f: f, score: score });
    }
    out.sort(function (a, b) { return a.score - b.score; });
    return out.slice(0, limit).map(function (o) {
      var f = o.f;
      return { id: "ciq-" + f.code, name: f.name, kcal: round(f.kcal), protein: round1(f.protein), fat: round1(f.fat), carbs: round1(f.carbs),
        fiber: f.fiber === null ? undefined : round1(f.fiber),
        portion: f.portion || null, source: f.group === "usuel" ? "usuel" : "ciqual" };
    });
  }

  // Fibres Open Food Facts : souvent absentes des étiquettes → inconnues, pas zéro.
  function offFiber(n) {
    var v = parseNum(n["fiber_100g"]);
    return isNaN(v) || v < 0 || v > 100 ? undefined : round1(v);
  }

  // Recherche par nom sur Open Food Facts (produits de marque).
  function searchOpenFoodFacts(query, onDone) {
    var url = "https://world.openfoodfacts.org/cgi/search.pl?search_simple=1&action=process&json=1&page_size=12" +
      "&tagtype_0=countries&tag_contains_0=contains&tag_0=france&sort_by=unique_scans_n" +
      "&fields=" + OFF_FIELDS + ",code&search_terms=" + encodeURIComponent(query);
    fetch(url)
      .then(function (r) { if (!r.ok) throw new Error("http-" + r.status); return r.json(); })
      .then(function (data) {
        var out = [];
        (data.products || []).forEach(function (p) {
          var n = p.nutriments || {};
          var kcal = n["energy-kcal_100g"];
          if ((kcal === undefined || kcal === null) && n["energy_100g"] !== undefined) kcal = n["energy_100g"] / 4.184;
          var prot = n["proteins_100g"];
          if (kcal === undefined || kcal === null || prot === undefined || prot === null) return; // valeurs incomplètes : ignoré
          var name = p.product_name_fr || p.product_name || p.generic_name_fr || p.generic_name;
          if (!name) return;
          var brand = p.brands ? String(p.brands).split(",")[0].trim() : "";
          if (brand && name.toLowerCase().indexOf(brand.toLowerCase()) === -1) name += " (" + brand + ")";
          var q = parseNum(p.serving_quantity);
          out.push({
            id: "off-" + (p.code || out.length), name: String(name).slice(0, 80), barcode: p.code || null,
            kcal: round(kcal), protein: round1(prot), fat: round1(n["fat_100g"] || 0), carbs: round1(n["carbohydrates_100g"] || 0), fiber: offFiber(n),
            portion: (!isNaN(q) && q > 0 && q < 2000) ? { label: "portion", grams: round1(q) } : null,
            source: "off"
          });
        });
        onDone(out, false);
      })
      .catch(function () { onDone([], true); });
  }

  // Copie un aliment Ciqual / Open Food Facts dans ta base (une seule fois).
  function adoptFood(food) {
    if (!food.source) return food;
    var existing = findFoodByName(loadFoods(), food.name);
    if (existing) return existing;
    var portion = food.portion || null;
    // Œufs Ciqual : on compte à l'unité (≈ 55 g sans coquille).
    if (!portion && /^(oeuf|œuf)\b/i.test(food.name)) portion = { label: "œuf", grams: 55 };
    if (!portion) portion = portionOf(food);
    createFood({ name: food.name, kcal: food.kcal, protein: food.protein, fat: food.fat, carbs: food.carbs, fiber: food.fiber, barcode: food.barcode || null, portion: portion });
    return findFoodByName(loadFoods(), food.name);
  }

  function createFood(data) {
    var foods = loadFoods();
    var food = {
      id: genId("food"),
      name: data.name,
      kcal: data.kcal,
      protein: data.protein,
      fat: data.fat,
      carbs: data.carbs,
      barcode: data.barcode || null
    };
    if (data.portion) food.portion = data.portion;
    if (data.fiber !== undefined && data.fiber !== null) food.fiber = data.fiber;
    foods.push(food);
    saveFoods(foods);
    return foods;
  }

  function updateFoodRecord(id, data) {
    var foods = loadFoods();
    var food = findFoodById(foods, id);
    if (!food) return foods;
    food.name = data.name;
    food.kcal = data.kcal;
    food.protein = data.protein;
    food.fat = data.fat;
    food.carbs = data.carbs;
    if (data.fiber === null) delete food.fiber;
    else if (data.fiber !== undefined) food.fiber = data.fiber;
    if (data.barcode !== undefined) food.barcode = data.barcode;
    if (data.portion !== undefined) {
      if (data.portion) food.portion = data.portion;
      else delete food.portion;
    }
    saveFoods(foods);
    return foods;
  }

  function deleteFoodRecord(id) {
    var foods = loadFoods();
    var filtered = [];
    for (var i = 0; i < foods.length; i++) {
      if (foods[i].id !== id) filtered.push(foods[i]);
    }
    saveFoods(filtered);
    return filtered;
  }

  /* ---------------------------------------------------------
     Poids — stockage, statistiques, graphique, suggestion
     d'ajustement calorique basée sur la tendance réelle.
     --------------------------------------------------------- */

  // Cible indicative de variation hebdomadaire (% du poids corporel),
  // repères usuels pour un pratiquant naturel.
  var OBJECTIVE_WEEKLY_TARGET_PCT = {
    seche: -0.5,
    prise: 0.3,
    maintien: 0,
    recomp: 0
  };
  var KCAL_PER_KG = 7700; // approximation usuelle 1 kg de tissu ≈ 7700 kcal

  function loadWeights() {
    var w = readJSON(STORAGE_WEIGHTS);
    var arr = w || [];
    arr.sort(function (a, b) { return a.date < b.date ? -1 : (a.date > b.date ? 1 : 0); });
    return arr;
  }

  function saveWeights(arr) { writeJSON(STORAGE_WEIGHTS, arr); }

  function upsertWeight(date, weight) {
    var arr = loadWeights();
    var found = false;
    for (var i = 0; i < arr.length; i++) {
      if (arr[i].date === date) { arr[i].weight = weight; found = true; break; }
    }
    if (!found) arr.push({ date: date, weight: weight });
    saveWeights(arr);
  }

  function deleteWeight(date) {
    var arr = loadWeights().filter(function (w) { return w.date !== date; });
    saveWeights(arr);
  }

  function computeWeightStats(sorted) {
    if (sorted.length === 0) return null;
    var latest = sorted[sorted.length - 1];
    var today = parseDateKey(todayKey());

    // Moyenne des pesées entre il y a `from` et `to` jours : une pesée
    // seule bouge de 1 kg avec l'eau, la comparer à une autre ne dit rien.
    function avg(from, to, min) {
      var a = addDays(today, -from).getTime(), b = addDays(today, -to).getTime();
      var v = sorted.filter(function (w) { var t = parseDateKey(w.date).getTime(); return t <= a && t >= b; });
      if (v.length < min) return null;
      return v.reduce(function (s, w) { return s + w.weight; }, 0) / v.length;
    }
    var now = avg(0, 6, 2), prev = avg(7, 13, 2), month = avg(27, 35, 2);

    return {
      current: latest.weight,
      currentDate: latest.date,
      average7: now === null ? null : round1(now),
      change7: now !== null && prev !== null ? round1(now - prev) : null,
      change30: now !== null && month !== null ? round1(now - month) : null
    };
  }

  function renderWeightStats(stats) {
    function cell(label, value) {
      var display = value === null ? "—" : (value > 0 ? "+" : "") + fmtNum(value) + " kg";
      var cls = "ws-value";
      if (value !== null) cls += value < -0.05 ? " ws-down" : (value > 0.05 ? " ws-up" : " ws-flat");
      return '<div class="weight-stat-cell"><span class="ws-label">' + label + '</span><span class="' + cls + '">' + display + '</span></div>';
    }
    var html =
      '<div class="weight-stat-cell"><span class="ws-label">' + (stats.average7 === null ? 'Actuel' : 'Moy. 7 j') + '</span><span class="ws-value">' + fmtNum(stats.average7 === null ? stats.current : stats.average7) + ' kg</span></div>' +
      cell("1 semaine", stats.change7) +
      cell("1 mois", stats.change30);
    $("weightStatsGrid").innerHTML = html;
  }

  function buildWeightChartSvg(entries) {
    if (entries.length < 2) {
      return '<p class="weight-chart-empty">Ajoute au moins deux pesées pour voir apparaître un graphique.</p>';
    }

    var W = 320, H = 165, padL = 34, padR = 12, padT = 10, padB = 24;
    var chartW = W - padL - padR;
    var chartH = H - padT - padB;

    var dates = entries.map(function (e) { return parseDateKey(e.date).getTime(); });
    var minDate = Math.min.apply(null, dates);
    var maxDate = Math.max.apply(null, dates);
    var spanDate = (maxDate - minDate) || 1;

    var weights = entries.map(function (e) { return e.weight; });
    var minW = Math.min.apply(null, weights);
    var maxW = Math.max.apply(null, weights);
    if (minW === maxW) { minW -= 1; maxW += 1; }
    var pad = (maxW - minW) * 0.18;
    minW -= pad; maxW += pad;
    var spanW = maxW - minW;

    function xAt(date) { return padL + ((date - minDate) / spanDate) * chartW; }
    function yAt(w) { return padT + chartH - ((w - minW) / spanW) * chartH; }

    var trendPts = [];
    for (var i = 0; i < entries.length; i++) {
      var start = Math.max(0, i - 6);
      var slice = entries.slice(start, i + 1);
      var avg = slice.reduce(function (s, e) { return s + e.weight; }, 0) / slice.length;
      trendPts.push({ x: xAt(parseDateKey(entries[i].date).getTime()), y: yAt(avg) });
    }
    var rawPts = entries.map(function (e) {
      return { x: xAt(parseDateKey(e.date).getTime()), y: yAt(e.weight) };
    });

    function toPolyline(pts) {
      var out = [];
      for (var i = 0; i < pts.length; i++) out.push(pts[i].x.toFixed(1) + "," + pts[i].y.toFixed(1));
      return out.join(" ");
    }

    var gridLines = "";
    var steps = 3;
    for (var g = 0; g <= steps; g++) {
      var wVal = minW + (spanW * g / steps);
      var y = yAt(wVal);
      gridLines +=
        '<line x1="' + padL + '" y1="' + y.toFixed(1) + '" x2="' + (W - padR) + '" y2="' + y.toFixed(1) + '" stroke="rgba(255,255,255,0.07)" stroke-width="1"/>' +
        '<text x="2" y="' + (y + 3).toFixed(1) + '" font-size="8" fill="#8a93a3" font-family="ui-monospace,monospace">' + wVal.toFixed(1) + '</text>';
    }

    // Dates sous le graphique : première, milieu, dernière pesée.
    var xLabels = "";
    var labelIdx = [0, Math.floor((entries.length - 1) / 2), entries.length - 1];
    var usedIdx = {};
    for (var li = 0; li < labelIdx.length; li++) {
      var idx = labelIdx[li];
      if (usedIdx[idx]) continue;
      usedIdx[idx] = true;
      var anchor = li === 0 ? "start" : (li === labelIdx.length - 1 ? "end" : "middle");
      xLabels += '<text x="' + rawPts[idx].x.toFixed(1) + '" y="' + (H - 6) + '" font-size="8" fill="#8a93a3" text-anchor="' + anchor + '" font-family="ui-monospace,monospace">' + formatDateShort(entries[idx].date) + '</text>';
    }

    var dots = "";
    for (var d = 0; d < rawPts.length; d++) {
      dots += '<circle cx="' + rawPts[d].x.toFixed(1) + '" cy="' + rawPts[d].y.toFixed(1) + '" r="2.2" fill="#8a93a3" />';
    }

    return (
      '<svg viewBox="0 0 ' + W + ' ' + H + '" preserveAspectRatio="xMidYMid meet" role="img" aria-label="Courbe de poids">' +
        gridLines + xLabels +
        '<polyline points="' + toPolyline(rawPts) + '" fill="none" stroke="#8a93a3" stroke-width="1" opacity="0.5" />' +
        dots +
        '<polyline points="' + toPolyline(trendPts) + '" fill="none" stroke="#c6ff3d" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" />' +
      '</svg>'
    );
  }

  // Tendance lissée sur ~14 jours (moyenne des premières vs dernières
  // pesées de la fenêtre) : moins bruitée qu'un simple point à point,
  // qui peut être trompé par la rétention d'eau d'un seul jour.
  function computeWeightTrendPerWeek(sorted) {
    var today = new Date();
    var cutoff = addDays(today, -14).getTime();
    var recent = sorted.filter(function (e) { return parseDateKey(e.date).getTime() >= cutoff; });
    if (recent.length < 4) return null;

    var first = recent[0];
    var last = recent[recent.length - 1];
    var daysSpan = (parseDateKey(last.date).getTime() - parseDateKey(first.date).getTime()) / 86400000;
    if (daysSpan < 6) return null;

    var n = recent.length;
    var headCount = Math.min(3, Math.ceil(n / 2));
    var tailCount = Math.min(3, Math.floor(n / 2));
    var head = recent.slice(0, headCount);
    var tail = recent.slice(n - tailCount);
    var avgHead = head.reduce(function (s, e) { return s + e.weight; }, 0) / head.length;
    var avgTail = tail.reduce(function (s, e) { return s + e.weight; }, 0) / tail.length;

    return { perWeek: (avgTail - avgHead) / (daysSpan / 7), currentWeight: avgTail };
  }

  function buildWeightSuggestion(trend, objective, currentWeight, weeklyPct) {
    if (!trend || !objective || !OBJECTIVE_WEEKLY_TARGET_PCT.hasOwnProperty(objective)) return null;

    var targetPct = weeklyPct;
    var targetKgPerWeek = (targetPct / 100) * currentWeight;
    var actual = trend.perWeek;

    if (objective === "maintien" || objective === "recomp") {
      var tolerance = 0.0015 * currentWeight;
      if (Math.abs(actual) <= tolerance) return null;
      var word = actual > 0 ? "pris" : "perdu";
      var kcalDelta = round(Math.abs(actual) * KCAL_PER_KG / 7);
      return "Ton poids a " + word + " en moyenne " + Math.abs(round1(actual)) + " kg/semaine ces 14 derniers jours, alors que l'objectif est le maintien. Essaie d'ajuster tes calories d'environ " + kcalDelta + " kcal/jour dans l'autre sens, puis recalcule tes cibles.";
    }

    var isRightDirection = (objective === "seche" && actual < 0) || (objective === "prise" && actual > 0);
    var magnitudeRatio = targetKgPerWeek !== 0 ? actual / targetKgPerWeek : 0;

    if (isRightDirection && magnitudeRatio >= 0.5 && magnitudeRatio <= 1.8) {
      return null; // trajectoire cohérente avec l'objectif, rien à signaler
    }

    var kcalGap = round(Math.abs(targetKgPerWeek - actual) * KCAL_PER_KG / 7);
    var trendLabel = (actual >= 0 ? "+" : "") + round1(actual) + " kg/semaine";

    if (!isRightDirection || magnitudeRatio < 0.5) {
      var action = objective === "seche" ? "réduire" : "augmenter";
      return "Ta tendance de poids (" + trendLabel + ") n'avance pas assez vite vers ton objectif ces 14 derniers jours. Envisage de " + action + " tes calories d'environ " + kcalGap + " kcal/jour et recalcule tes cibles.";
    }

    var actionFast = objective === "seche" ? "remonter" : "réduire";
    return "Ta tendance de poids (" + trendLabel + ") est plus rapide que ce qui est recommandé pour un naturel — risque de perte musculaire ou de prise de gras superflue. Envisage de " + actionFast + " tes calories d'environ " + kcalGap + " kcal/jour.";
  }

  // Moyenne des pesées des 7 derniers jours : plus fiable qu'une pesée
  // isolée pour décider de recalculer les cibles.
  function recentAverageWeight(sorted) {
    var cutoff = addDays(new Date(), -7).getTime();
    var recent = sorted.filter(function (e) { return parseDateKey(e.date).getTime() >= cutoff; });
    if (recent.length === 0) return null;
    var sum = recent.reduce(function (acc, e) { return acc + e.weight; }, 0);
    return round1(sum / recent.length);
  }

  var PROFILE_WEIGHT_SYNC_THRESHOLD = 1; // kg d'écart avant de proposer la mise à jour

  function refreshProfileWeightSync(weights, profile) {
    var card = $("profileWeightSync");
    var avg = recentAverageWeight(weights);
    if (!profile || avg === null || Math.abs(avg - profile.weight) < PROFILE_WEIGHT_SYNC_THRESHOLD) {
      card.hidden = true;
      return;
    }
    card.setAttribute("data-weight", avg);
    $("profileWeightSyncText").textContent =
      "Tes cibles sont calculées pour " + String(profile.weight).replace(".", ",") + " kg, " +
      "mais ta moyenne des 7 derniers jours est de " + String(avg).replace(".", ",") + " kg. " +
      "Protéines, lipides et calories dépendent de ton poids : mets-les à jour pour rester juste.";
    card.hidden = false;
  }

  function handleProfileWeightSync() {
    var profile = readJSON(STORAGE_PROFILE);
    var avg = parseFloat($("profileWeightSync").getAttribute("data-weight"));
    if (!profile || !avg) return;
    profile.weight = avg;
    applyProfile(profile);
    refreshWeightPanel();
    showToast("Cibles mises à jour pour " + fmtNum(avg) + " kg");
  }

  function renderWeightList(weights) {
    var sorted = weights.slice().sort(function (a, b) { return a.date < b.date ? 1 : -1; });
    var recent = sorted.slice(0, 30);
    var today = todayKey();

    var html = "";
    for (var i = 0; i < recent.length; i++) {
      var w = recent[i];
      var label = w.date === today ? "Aujourd'hui" : formatDateShort(w.date);
      html +=
        '<li class="weight-row">' +
          '<span class="wr-date">' + label + '</span>' +
          '<span class="wr-value">' + fmtNum(w.weight) + ' kg</span>' +
          '<button type="button" class="wr-del" data-date="' + escapeHtml(w.date) + '" aria-label="Supprimer">×</button>' +
        '</li>';
    }
    $("weightList").innerHTML = html;

    var delButtons = $("weightList").querySelectorAll(".wr-del");
    for (var j = 0; j < delButtons.length; j++) {
      delButtons[j].addEventListener("click", function (ev) {
        var date = ev.currentTarget.getAttribute("data-date");
        withUndo([STORAGE_WEIGHTS], "Pesée supprimée", function () { deleteWeight(date); }, refreshWeightPanel);
      });
    }
  }

  function refreshWeightPanel() {
    refreshNativeSummary();
    var weights = loadWeights();
    var dateInput = $("weightDate");
    dateInput.max = todayKey();
    if (!dateInput.value || dateInput.value > todayKey()) dateInput.value = todayKey();
    syncWeightFormToDate();
    $("weightError").hidden = true;

    refreshMeasurements();
    renderBodyCard();
    renderPhotos();
    $("weightHistCard").hidden = weights.length === 0;

    if (weights.length === 0) {
      $("weightEmpty").hidden = false;
      $("weightContent").hidden = true;
      return;
    }
    $("weightEmpty").hidden = true;
    $("weightContent").hidden = false;

    var stats = computeWeightStats(weights);
    renderWeightStats(stats);

    var cutoff = addDays(new Date(), -30).getTime();
    var windowEntries = weights.filter(function (w) { return parseDateKey(w.date).getTime() >= cutoff; });
    $("weightChart").innerHTML = buildWeightChartSvg(windowEntries);

    var profile = readJSON(STORAGE_PROFILE);
    refreshProfileWeightSync(weights, profile);
    var suggestionEl = $("weightSuggestion");
    // Le bilan de la semaine (accueil) remplace ce conseil dès qu'il a assez de données.
    var msg = profile && estimateRealTdee().status !== "ok" ? buildWeightSuggestion(computeWeightTrendPerWeek(weights), profile.objective, stats.current, computeTargets(profile).weeklyPct) : null;
    if (msg) {
      $("weightSuggestionText").textContent = msg;
      suggestionEl.hidden = false;
    } else {
      suggestionEl.hidden = true;
    }

    renderWeightList(weights);
  }

  // Pré-remplit le poids si une pesée existe déjà à la date choisie
  // (on peut ainsi corriger ou rattraper un oubli de la veille).
  function syncWeightFormToDate() {
    var date = $("weightDate").value || todayKey();
    var existing = null;
    var weights = loadWeights();
    for (var i = 0; i < weights.length; i++) {
      if (weights[i].date === date) { existing = weights[i]; break; }
    }
    $("weightInput").value = existing ? fmtNum(existing.weight) : "";
    $("weightSubmitBtn").textContent = existing ? "Mettre à jour" : "Enregistrer";
  }

  function handleWeightSubmit(e) {
    e.preventDefault();
    var val = parseNum($("weightInput").value);
    var date = $("weightDate").value || todayKey();
    var err = $("weightError");
    if (isNaN(val) || val < 30 || val > 300) {
      err.textContent = "Poids invalide : entre un nombre entre 30 et 300 kg (ex : 78,4).";
      err.hidden = false;
      return;
    }
    if (date > todayKey()) {
      err.textContent = "Impossible d'enregistrer une pesée dans le futur.";
      err.hidden = false;
      return;
    }
    err.hidden = true;
    upsertWeight(date, round1(val));
    $("weightInput").blur();
    refreshWeightPanel();
    showToast("Pesée enregistrée : " + fmtNum(round1(val)) + " kg");
  }

  /* ---------------------------------------------------------
     Mensurations — facultatives, complètent le poids pour
     suivre une recomposition corporelle.
     --------------------------------------------------------- */

  var MEASUREMENT_META = {
    waist: "Taille",
    chest: "Poitrine",
    hips: "Hanches",
    arm: "Bras",
    thigh: "Cuisse",
    neck: "Cou"
  };
  var MEASUREMENT_FIELDS = ["waist", "chest", "hips", "arm", "thigh", "neck"];

  function loadMeasurements() {
    var m = readJSON(STORAGE_MEASUREMENTS);
    var arr = m || [];
    arr.sort(function (a, b) { return a.date < b.date ? -1 : (a.date > b.date ? 1 : 0); });
    return arr;
  }

  function saveMeasurements(arr) { writeJSON(STORAGE_MEASUREMENTS, arr); }

  function upsertMeasurement(date, data) {
    var arr = loadMeasurements();
    var found = null;
    for (var i = 0; i < arr.length; i++) {
      if (arr[i].date === date) { found = arr[i]; break; }
    }
    if (!found) { found = { date: date }; arr.push(found); }
    for (var j = 0; j < MEASUREMENT_FIELDS.length; j++) {
      var key = MEASUREMENT_FIELDS[j];
      var val = data[key];
      if (val !== null && val !== undefined && !isNaN(val)) found[key] = val;
    }
    saveMeasurements(arr);
  }

  function refreshMeasurements() {
    var arr = loadMeasurements();
    $("measurementsEmpty").hidden = arr.length > 0;

    // pré-remplit avec la dernière valeur connue de chaque champ (utile
    // car on ne mesure pas forcément tout le monde à chaque fois).
    var latestByField = {};
    for (var i = 0; i < arr.length; i++) {
      for (var f = 0; f < MEASUREMENT_FIELDS.length; f++) {
        var key = MEASUREMENT_FIELDS[f];
        if (arr[i][key] !== undefined) latestByField[key] = arr[i][key];
      }
    }
    $("measWaist").value = latestByField.waist !== undefined ? fmtNum(latestByField.waist) : "";
    $("measChest").value = latestByField.chest !== undefined ? fmtNum(latestByField.chest) : "";
    $("measHips").value = latestByField.hips !== undefined ? fmtNum(latestByField.hips) : "";
    $("measArm").value = latestByField.arm !== undefined ? fmtNum(latestByField.arm) : "";
    $("measThigh").value = latestByField.thigh !== undefined ? fmtNum(latestByField.thigh) : "";
    $("measNeck").value = latestByField.neck !== undefined ? fmtNum(latestByField.neck) : "";

    var cutoff = addDays(new Date(), -30).getTime();
    var trendHtml = "";
    for (var t = 0; t < MEASUREMENT_FIELDS.length; t++) {
      var mkey = MEASUREMENT_FIELDS[t];
      var withField = arr.filter(function (e) { return e[mkey] !== undefined; });
      if (withField.length < 2) continue;
      var latest = withField[withField.length - 1];
      var older = withField[0];
      for (var k = 0; k < withField.length; k++) {
        if (parseDateKey(withField[k].date).getTime() <= cutoff) older = withField[k];
      }
      if (older.date === latest.date) continue;
      var delta = round1(latest[mkey] - older[mkey]);
      trendHtml += '<span class="mt-chip">' + MEASUREMENT_META[mkey] + ' : ' + (delta > 0 ? "+" : "") + fmtNum(delta) + ' cm /30j</span>';
    }
    $("measurementsTrends").innerHTML = trendHtml;

    var sorted = arr.slice().sort(function (a, b) { return a.date < b.date ? 1 : -1; }).slice(0, 20);
    var today = todayKey();
    var html = "";
    for (var s = 0; s < sorted.length; s++) {
      var e = sorted[s];
      var parts = [];
      for (var p = 0; p < MEASUREMENT_FIELDS.length; p++) {
        var pkey = MEASUREMENT_FIELDS[p];
        if (e[pkey] !== undefined) parts.push(MEASUREMENT_META[pkey] + " " + fmtNum(e[pkey]));
      }
      if (parts.length === 0) continue;
      var label = e.date === today ? "Aujourd'hui" : formatDateShort(e.date);
      html += '<li class="weight-row measurement-row"><span class="wr-date">' + label + '</span><span class="wr-value">' + parts.join(" · ") + '</span>' +
        '<button type="button" class="wr-del" data-date="' + escapeHtml(e.date) + '" aria-label="Supprimer ces mensurations">×</button></li>';
    }
    $("measurementsList").innerHTML = html;

    var delButtons = $("measurementsList").querySelectorAll(".wr-del");
    for (var d = 0; d < delButtons.length; d++) {
      delButtons[d].addEventListener("click", function (ev) {
        var date = ev.currentTarget.getAttribute("data-date");
        withUndo([STORAGE_MEASUREMENTS], "Mensurations supprimées", function () {
          saveMeasurements(loadMeasurements().filter(function (m) { return m.date !== date; }));
        }, refreshMeasurements);
      });
    }
  }

  function handleMeasurementsSubmit(e) {
    e.preventDefault();
    var data = {
      waist: parseNum($("measWaist").value),
      chest: parseNum($("measChest").value),
      hips: parseNum($("measHips").value),
      arm: parseNum($("measArm").value),
      thigh: parseNum($("measThigh").value),
      neck: parseNum($("measNeck").value)
    };
    var hasAny = false;
    for (var k = 0; k < MEASUREMENT_FIELDS.length; k++) {
      if (!isNaN(data[MEASUREMENT_FIELDS[k]])) hasAny = true;
    }
    if (!hasAny) return;
    upsertMeasurement(todayKey(), data);
    refreshMeasurements();
    showToast("Mensurations enregistrées");
  }

  /* ---------------------------------------------------------
     Hydratation — compteur quotidien simple, rattaché au
     dayRecord du jour (repère : ~35 ml/kg de poids corporel).
     --------------------------------------------------------- */

  function addWater(dateKey, deltaMl) {
    var history = loadHistory();
    var record = history[dateKey];
    if (!record) return null;
    record.waterMl = Math.max(0, (record.waterMl || 0) + deltaMl);
    saveHistory(history);
    return record;
  }

  function refreshHydrationUI(record, profile) {
    var target = (profile && profile.weight) ? Math.round(profile.weight * 35) : 2000;
    var current = record.waterMl || 0;
    var pct = Math.min(100, (current / target) * 100);
    $("hydrationBarFill").style.width = pct + "%";
    $("hydrationValue").textContent = current + " / " + target + " ml";
  }

  /* ---------------------------------------------------------
     Repas favoris — regroupe plusieurs entrées du journal sous
     un nom réutilisable en un tap (ex : "Petit-déj type").
     --------------------------------------------------------- */

  function loadFavorites() { return readJSON(STORAGE_FAVORITES) || []; }
  function saveFavorites(arr) { writeJSON(STORAGE_FAVORITES, arr); }

  function createFavoriteFromEntries(name, entries) {
    var favs = loadFavorites();
    var items = [];
    for (var i = 0; i < entries.length; i++) {
      var e = entries[i];
      items.push(copyEntryFields(e));
    }
    favs.push({ id: genId("fav"), name: name, items: items });
    saveFavorites(favs);
    return favs;
  }

  function deleteFavorite(id) {
    var favs = loadFavorites().filter(function (f) { return f.id !== id; });
    saveFavorites(favs);
    return favs;
  }

  function favoriteTotalKcal(fav) {
    var total = 0;
    for (var i = 0; i < fav.items.length; i++) total += fav.items[i].kcal;
    return total;
  }

  function renderFavoritesQuickAdd() {
    var favs = loadFavorites();
    var card = $("favoritesCard");
    if (favs.length === 0) { card.hidden = true; return; }
    card.hidden = false;

    var html = "";
    for (var i = 0; i < favs.length; i++) {
      var f = favs[i];
      html +=
        '<li><button type="button" class="favorite-row" data-id="' + escapeHtml(f.id) + '">' +
          '<span class="fav-icon">☆</span>' +
          '<span class="fav-name">' + escapeHtml(f.name) +
            '<span class="fav-sub">' + f.items.length + ' aliment' + (f.items.length > 1 ? "s" : "") + '</span>' +
          '</span>' +
          '<span class="fav-kcal">' + round(favoriteTotalKcal(f)) + ' kcal</span>' +
        '</button></li>';
    }
    $("favoritesList").innerHTML = html;

    var rows = $("favoritesList").querySelectorAll(".favorite-row");
    for (var j = 0; j < rows.length; j++) {
      rows[j].addEventListener("click", function (ev) {
        var id = ev.currentTarget.getAttribute("data-id");
        var fav = null;
        var all = loadFavorites();
        for (var k = 0; k < all.length; k++) { if (all[k].id === id) { fav = all[k]; break; } }
        if (!fav) return;

        var record = ensureDayRecord(currentDayKey());
        if (!record) return;
        withUndo([STORAGE_HISTORY], "« " + fav.name + " » ajouté", function () {
          for (var m = 0; m < fav.items.length; m++) {
            var copy = copyEntryFields(fav.items[m]);
            copy.meal = addState.meal;
            addFoodToDay(record.date, copy);
          }
        }, function () { refreshTracker(); refreshAddSheet(); });
      });
    }
  }

  function refreshFavoritesManage() {
    var favs = loadFavorites();
    $("favoritesManageEmpty").hidden = favs.length > 0;

    var html = "";
    for (var i = 0; i < favs.length; i++) {
      var f = favs[i];
      html +=
        '<li class="food-db-row">' +
          '<div class="fdb-info">' +
            '<span class="fdb-name">' + escapeHtml(f.name) + '</span>' +
            '<span class="fdb-macros">' + f.items.length + ' aliment' + (f.items.length > 1 ? "s" : "") + ' · ' + round(favoriteTotalKcal(f)) + ' kcal</span>' +
          '</div>' +
          '<div class="fdb-actions">' +
            '<button type="button" class="icon-btn icon-danger" data-fav-delete="' + escapeHtml(f.id) + '" aria-label="Supprimer">×</button>' +
          '</div>' +
        '</li>';
    }
    $("favoritesManageList").innerHTML = html;

    var delBtns = $("favoritesManageList").querySelectorAll("[data-fav-delete]");
    for (var j = 0; j < delBtns.length; j++) {
      delBtns[j].addEventListener("click", function (ev) {
        var id = ev.currentTarget.getAttribute("data-fav-delete");
        withUndo([STORAGE_FAVORITES], "Repas favori supprimé", function () { deleteFavorite(id); }, function () {
          refreshFavoritesManage();
          renderFavoritesQuickAdd();
        });
      });
    }
  }

  function handleSaveAsFavorite() {
    var record = getDayRecord(currentDayKey());
    if (!record || record.entries.length === 0) return;
    uiPrompt("Nom de ce repas favori :", "Ex : Petit-déj type", function (name) {
      createFavoriteFromEntries(name, record.entries);
      renderFavoritesQuickAdd();
      showToast("Repas favori « " + name + " » enregistré");
    });
  }

  /* ---------------------------------------------------------
     Aliments fréquents — comptage d'usage pour faire remonter
     ce que tu manges souvent, dans la recherche et une rangée
     de raccourcis rapides.
     --------------------------------------------------------- */

  function loadUsage() { return readJSON(STORAGE_USAGE) || {}; }
  function saveUsage(u) { writeJSON(STORAGE_USAGE, u); }

  function bumpUsage(foodId) {
    if (!foodId) return;
    var u = loadUsage();
    u[foodId] = (u[foodId] || 0) + 1;
    saveUsage(u);
  }

  function topFrequentFoods(limit) {
    var usage = loadUsage();
    var foods = loadFoods();
    var scored = [];
    for (var i = 0; i < foods.length; i++) {
      var count = usage[foods[i].id] || 0;
      if (count > 0) scored.push({ food: foods[i], count: count });
    }
    scored.sort(function (a, b) { return b.count - a.count; });
    var out = [];
    for (var j = 0; j < scored.length && j < limit; j++) out.push(scored[j].food);
    return out;
  }

  function renderFrequentChips(cfg) {
    if (!cfg.frequentListEl) return;
    var top = topFrequentFoods(6);
    if (top.length === 0) { cfg.frequentContainer.hidden = true; return; }
    cfg.frequentContainer.hidden = false;

    var html = "";
    for (var i = 0; i < top.length; i++) {
      html += '<button type="button" class="frequent-chip" data-id="' + escapeHtml(top[i].id) + '">' + escapeHtml(top[i].name) + '</button>';
    }
    cfg.frequentListEl.innerHTML = html;

    var chips = cfg.frequentListEl.querySelectorAll(".frequent-chip");
    for (var j = 0; j < chips.length; j++) {
      chips[j].addEventListener("click", function (ev) {
        var food = findFoodById(loadFoods(), ev.currentTarget.getAttribute("data-id"));
        if (!food) return;
        cfg.searchInput.value = food.name;
        cfg.searchInput.dispatchEvent(new Event("input"));
        cfg.gramsInput.focus();
        cfg.gramsInput.select();
      });
    }
  }

  /* ---------------------------------------------------------
     Photo de repas — redimensionnée et compressée côté client
     avant stockage (le localStorage a une capacité limitée).
     --------------------------------------------------------- */

  function readAndCompressImage(file, maxDim, quality, callback) {
    var reader = new FileReader();
    reader.onload = function () {
      var img = new Image();
      img.onload = function () {
        var scale = Math.min(1, maxDim / Math.max(img.width, img.height));
        var cw = Math.max(1, Math.round(img.width * scale));
        var ch = Math.max(1, Math.round(img.height * scale));
        var canvas = document.createElement("canvas");
        canvas.width = cw; canvas.height = ch;
        var ctx = canvas.getContext("2d");
        ctx.drawImage(img, 0, 0, cw, ch);
        var dataUrl = null;
        try { dataUrl = canvas.toDataURL("image/jpeg", quality); } catch (e) { dataUrl = null; }
        callback(dataUrl);
      };
      img.onerror = function () { callback(null); };
      img.src = reader.result;
    };
    reader.onerror = function () { callback(null); };
    reader.readAsDataURL(file);
  }

  function setupPhotoCapture(cfg) {
    // cfg = { btn, input, previewEl, imgEl, removeBtn }
    var pendingDataUrl = null;

    cfg.btn.addEventListener("click", function () { cfg.input.click(); });

    cfg.input.addEventListener("change", function (e) {
      var file = e.target.files && e.target.files[0];
      e.target.value = "";
      if (!file) return;
      readAndCompressImage(file, 200, 0.55, function (dataUrl) {
        if (!dataUrl) return;
        pendingDataUrl = dataUrl;
        cfg.imgEl.src = dataUrl;
        cfg.previewEl.hidden = false;
      });
    });

    cfg.removeBtn.addEventListener("click", function () {
      pendingDataUrl = null;
      cfg.previewEl.hidden = true;
      cfg.imgEl.src = "";
    });

    return {
      getPhoto: function () { return pendingDataUrl; },
      clear: function () { pendingDataUrl = null; cfg.previewEl.hidden = true; cfg.imgEl.src = ""; }
    };
  }

  /* ---------------------------------------------------------
     Sauvegarde — export / import de toutes les données locales
     --------------------------------------------------------- */

  /* ---------------------------------------------------------
     Sommeil : heure de coucher = réveil − sommeil voulu − endormissement.
     Dans l'appli Android, le réveil est lu dans l'Horloge du téléphone
     et une vraie notification prévient avant l'heure du coucher.
     Dans le navigateur, on saisit l'heure de réveil à la main.
     --------------------------------------------------------- */

  var STORAGE_SLEEP = "nl_sleep_v1";
  var SLEEP_DEFAULTS = { sleepMin: 450, latencyMin: 15, advanceMin: 30, wake: "07:00" };

  function nativeApp() {
    try {
      return !!(window.NaturaLiftNative && window.NaturaLiftNative.isApp());
    } catch (e) {
      return false;
    }
  }

  function loadSleepSettings() {
    var s = readJSON(STORAGE_SLEEP) || {};
    var out = {
      sleepMin: typeof s.sleepMin === "number" ? s.sleepMin : SLEEP_DEFAULTS.sleepMin,
      latencyMin: typeof s.latencyMin === "number" ? s.latencyMin : SLEEP_DEFAULTS.latencyMin,
      advanceMin: typeof s.advanceMin === "number" ? s.advanceMin : SLEEP_DEFAULTS.advanceMin,
      wake: /^\d\d:\d\d$/.test(s.wake || "") ? s.wake : SLEEP_DEFAULTS.wake,
      enabled: false,
      notificationsAllowed: false
    };
    if (nativeApp()) {
      try {
        var n = JSON.parse(window.NaturaLiftNative.getSleepSettings());
        out.sleepMin = n.sleepMin;
        out.latencyMin = n.latencyMin;
        out.advanceMin = n.advanceMin;
        out.enabled = !!n.enabled;
        out.notificationsAllowed = !!n.notificationsAllowed;
      } catch (e) { /* on garde les valeurs locales */ }
    }
    return out;
  }

  function saveSleepSettings(s) {
    writeJSON(STORAGE_SLEEP, { sleepMin: s.sleepMin, latencyMin: s.latencyMin, advanceMin: s.advanceMin, wake: s.wake });
    if (nativeApp()) {
      window.NaturaLiftNative.setSleepSettings(JSON.stringify({
        enabled: s.enabled, sleepMin: s.sleepMin, latencyMin: s.latencyMin, advanceMin: s.advanceMin
      }));
    }
  }

  function hhmm(d) { return pad2(d.getHours()) + ":" + pad2(d.getMinutes()); }

  function durationLabel(min) {
    var h = Math.floor(min / 60);
    var m = min % 60;
    return h + " h" + (m ? " " + pad2(m) : "");
  }

  function dayWord(d) {
    var today = new Date();
    today.setHours(0, 0, 0, 0);
    var that = new Date(d.getTime());
    that.setHours(0, 0, 0, 0);
    var diff = Math.round((that.getTime() - today.getTime()) / 86400000);
    if (diff === 0) return "aujourd'hui";
    if (diff === 1) return "demain";
    return that.toLocaleDateString("fr-FR", { weekday: "long" });
  }

  // Prochain réveil : celui du téléphone (appli) ou l'heure saisie (navigateur),
  // placée au prochain passage de cette heure.
  function nextWakeDate(s) {
    if (nativeApp()) {
      var ms = window.NaturaLiftNative.getNextAlarm();
      return ms > 0 ? new Date(ms) : null;
    }
    var parts = s.wake.split(":");
    var d = new Date();
    d.setHours(parseInt(parts[0], 10), parseInt(parts[1], 10), 0, 0);
    if (d.getTime() <= Date.now()) d.setDate(d.getDate() + 1);
    return d;
  }

  function renderSleep() {
    if (!$("sleepCard")) return;
    var app = nativeApp();
    var s = loadSleepSettings();

    $("sleepDuration").value = String(s.sleepMin);
    $("sleepLatency").value = String(s.latencyMin);
    $("sleepAdvance").value = String(s.advanceMin);
    $("sleepWakeInput").value = s.wake;
    $("sleepWakeField").hidden = app;
    $("sleepAdvanceField").hidden = !app;
    $("sleepAppActions").hidden = !app;

    var night = $("sleepNight");
    var todayRec = getDayRecord(todayKey());
    var history = loadHistory();
    var sum = 0, n = 0;
    for (var i = 0; i < 7; i++) {
      var hk = dateKeyFromDate(addDays(new Date(), -i));
      if (history[hk] && history[hk].sleepMin) { sum += history[hk].sleepMin; n++; }
    }
    if (todayRec && todayRec.sleepMin) {
      var short = todayRec.sleepMin < s.sleepMin - 30;
      night.textContent = "Cette nuit : " + durationLabel(todayRec.sleepMin) + " (Samsung Health)" +
        (n >= 3 ? " · moyenne 7 jours : " + durationLabel(round(sum / n)) : "") +
        (short ? ". En dessous de ton objectif : ce soir, vise l'heure de coucher ci-dessus." : ".");
      night.className = short ? "sleep-note sleep-note-warn" : "sleep-note";
      night.hidden = false;
    } else {
      night.hidden = true;
    }

    var note = $("sleepNote");
    note.className = "sleep-note";
    var status = $("sleepStatus");
    var wake = nextWakeDate(s);

    if (!wake) {
      $("sleepWake").textContent = "—";
      $("sleepBedtime").textContent = "—";
      note.textContent = "Aucun réveil programmé dans l'Horloge du téléphone. Règle ton réveil, puis reviens ici.";
    } else {
      var bed = new Date(wake.getTime() - (s.sleepMin + s.latencyMin) * 60000);
      $("sleepWake").textContent = hhmm(wake);
      $("sleepBedtime").textContent = hhmm(bed);
      var text = "Réveil " + dayWord(wake) + " à " + hhmm(wake) +
        (app ? " (lu dans ton Horloge)" : "") + ". Pour dormir " + durationLabel(s.sleepMin) +
        " avec " + s.latencyMin + " min pour t'endormir, sois au lit à " + hhmm(bed) + ".";
      if (bed.getTime() <= Date.now()) {
        text += " C'est déjà l'heure : file au lit !";
        note.className = "sleep-note sleep-note-warn";
      } else if (app && s.enabled && s.notificationsAllowed) {
        var remind = new Date(bed.getTime() - s.advanceMin * 60000);
        text += " Notification vers " + hhmm(remind) + ".";
      }
      note.textContent = text;
    }

    if (!app) {
      status.textContent = "Calcul manuel";
      status.className = "chip chip-muted";
      if (wake) note.textContent += " Dans l'appli Android, ton réveil est lu tout seul et tu reçois une notification.";
      return;
    }

    var toggle = $("sleepToggle");
    if (s.enabled && !s.notificationsAllowed) {
      status.textContent = "Notifications bloquées";
      status.className = "chip";
      toggle.textContent = "Autoriser les notifications";
    } else if (s.enabled) {
      status.textContent = "Rappel activé";
      status.className = "chip";
      toggle.textContent = "Désactiver le rappel";
    } else {
      status.textContent = "Rappel désactivé";
      status.className = "chip chip-muted";
      toggle.textContent = "Activer le rappel";
      if (wake) note.textContent += " Le rappel est désactivé : tu ne recevras pas de notification.";
    }
  }

  function readSleepForm() {
    var s = loadSleepSettings();
    s.sleepMin = parseInt($("sleepDuration").value, 10);
    s.latencyMin = parseInt($("sleepLatency").value, 10);
    s.advanceMin = parseInt($("sleepAdvance").value, 10);
    if (/^\d\d:\d\d$/.test($("sleepWakeInput").value)) s.wake = $("sleepWakeInput").value;
    return s;
  }

  function setupSleep() {
    if (!$("sleepCard")) return;
    var ids = ["sleepDuration", "sleepLatency", "sleepAdvance", "sleepWakeInput"];
    ids.forEach(function (id) {
      $(id).addEventListener("change", function () {
        saveSleepSettings(readSleepForm());
        renderSleep();
      });
    });

    $("sleepToggle").addEventListener("click", function () {
      var s = readSleepForm();
      if (s.enabled && !s.notificationsAllowed) {
        window.NaturaLiftNative.requestNotifications();
        return;
      }
      s.enabled = !s.enabled;
      saveSleepSettings(s);
      if (s.enabled && !s.notificationsAllowed) window.NaturaLiftNative.requestNotifications();
      showToast(s.enabled ? "Rappel de coucher activé" : "Rappel de coucher désactivé");
      renderSleep();
    });

    $("sleepTest").addEventListener("click", function () {
      if (!window.NaturaLiftNative.testNotification()) {
        window.NaturaLiftNative.requestNotifications();
      }
    });

    // L'appli Android prévient quand elle revient au premier plan
    // ou quand une permission change.
    window.addEventListener("naturalift-native", renderSleep);
    document.addEventListener("visibilitychange", function () {
      if (!document.hidden) renderSleep();
    });
    renderSleep();
  }

  /* ---------------------------------------------------------
     Fonctions de l'appli Android (sans effet dans le navigateur) :
     résumé pour le widget et les rappels, rappels, Samsung Health
     (via Health Connect) et mises à jour.
     --------------------------------------------------------- */

  function nativeCall(fn) {
    if (!nativeApp()) return null;
    try { return fn(window.NaturaLiftNative); } catch (e) { return null; }
  }

  // Le widget et les rappels lisent ce résumé (calories et protéines restantes…).
  function pushNativeSummary(view, totals, targets) {
    if (!nativeApp()) return;
    var weights = loadWeights();
    var weighed = weights.length > 0 && weights[weights.length - 1].date === view.date;
    nativeCall(function (n) {
      n.setDaySummary(JSON.stringify({
        date: view.date,
        kcalTarget: round(targets.kcal),
        protTarget: round(targets.protein),
        kcalEaten: round(totals.kcal),
        protEaten: round(totals.protein),
        creatine: !!view.creatine,
        weighed: weighed
      }));
    });
  }

  // Le résumé dépend aussi des pesées : on le renvoie après chaque changement.
  function refreshNativeSummary() {
    var profile = readJSON(STORAGE_PROFILE);
    if (!profile || !nativeApp()) return;
    var rec = ensureDayRecord(todayKey());
    if (rec) pushNativeSummary(rec, sumEntries(rec.entries), effectiveTargetsFor(rec));
  }

  /* ----- Rappels ----- */

  function renderRemindersBlock() {
    var block = $("remindersBlock");
    if (!nativeApp()) { block.hidden = true; return; }
    var list = nativeCall(function (n) { return JSON.parse(n.getReminders()); }) || [];
    block.hidden = list.length === 0;
    var html = "";
    for (var i = 0; i < list.length; i++) {
      var r = list[i];
      html +=
        '<div class="reminder-row">' +
          '<label class="checkbox-row reminder-check">' +
            '<input type="checkbox" data-rem-on="' + escapeHtml(r.id) + '"' + (r.enabled ? ' checked' : '') + '>' +
            '<span>' + escapeHtml(r.label) + '</span>' +
          '</label>' +
          '<input type="time" class="reminder-time" data-rem-time="' + escapeHtml(r.id) + '" value="' + pad2(r.hour) + ':' + pad2(r.minute) + '">' +
        '</div>';
    }
    $("remindersList").innerHTML = html;

    function save() {
      var rows = $("remindersList").querySelectorAll("[data-rem-on]");
      var out = [];
      for (var j = 0; j < rows.length; j++) {
        var id = rows[j].getAttribute("data-rem-on");
        var timeEl = $("remindersList").querySelector('[data-rem-time="' + id + '"]');
        var parts = (timeEl.value || "08:00").split(":");
        out.push({ id: id, enabled: rows[j].checked, hour: parseInt(parts[0], 10) || 0, minute: parseInt(parts[1], 10) || 0 });
      }
      nativeCall(function (n) { n.setReminders(JSON.stringify(out)); });
      var anyOn = out.some(function (r) { return r.enabled; });
      var allowed = nativeCall(function (n) { return JSON.parse(n.getSleepSettings()).notificationsAllowed; });
      if (anyOn && !allowed) nativeCall(function (n) { n.requestNotifications(); });
      showToast("Rappels enregistrés");
    }
    var inputs = $("remindersList").querySelectorAll("input");
    for (var k = 0; k < inputs.length; k++) inputs[k].addEventListener("change", save);
  }

  /* ----- Samsung Health (Health Connect) ----- */

  var HEALTH_SYNC_MIN_INTERVAL = 10 * 60 * 1000;
  var healthState = { lastSync: 0, last: null };
  var KCAL_PER_STEP_PER_KG = 0.0004; // ≈ 0,03 kcal par pas pour 80 kg (marche)

  function healthStatus() {
    return nativeCall(function (n) { return n.healthStatus(); }) || "unavailable";
  }

  function renderHealthBlock(profile) {
    var block = $("healthBlock");
    if (!nativeApp()) { block.hidden = true; return; }
    block.hidden = false;
    var status = healthStatus();
    var text = $("healthText");
    var btn = $("healthBtn");
    $("stepsAdjust").checked = profile.stepsAdjust !== false;
    $("stepsAdjustRow").hidden = status !== "ok";
    btn.hidden = status === "ok" || status === "unavailable";

    if (status === "unavailable") {
      text.textContent = "Health Connect n'est pas disponible sur ce téléphone.";
    } else if (status === "update_required") {
      text.textContent = "Health Connect doit être installé ou mis à jour depuis le Play Store.";
      btn.textContent = "Installer Health Connect";
    } else if (status === "no_permission") {
      text.textContent = "Lis ton sommeil, tes pas et tes séances depuis Samsung Health et ton bracelet. Dans Samsung Health, active d'abord : Réglages → Health Connect → autoriser la lecture.";
      btn.textContent = "Connecter Samsung Health";
    } else {
      var d = healthState.last;
      var parts = ["Connecté."];
      if (d && d.sleepMin) parts.push("Cette nuit : " + durationLabel(d.sleepMin) + ".");
      if (d && d.steps && d.steps[todayKey()] !== undefined) parts.push("Aujourd'hui : " + d.steps[todayKey()].toLocaleString("fr-FR") + " pas.");
      if (d && !d.sleepMin && !(d.steps && d.steps[todayKey()])) parts.push("Aucune donnée pour l'instant : vérifie que Samsung Health partage bien avec Health Connect.");
      text.textContent = parts.join(" ");
    }
  }

  function syncHealth(force) {
    if (!nativeApp() || healthStatus() !== "ok") return;
    var now = Date.now();
    if (!force && now - healthState.lastSync < HEALTH_SYNC_MIN_INTERVAL) return;
    healthState.lastSync = now;
    nativeCall(function (n) { n.syncHealth(); });
  }

  function offerHealthSettings(intro) {
    uiConfirm(intro + " Tu peux autoriser NaturaLift à la main : dans Health Connect, ouvre NaturaLift et active Sommeil, Pas et Exercice. Ouvrir Health Connect ?", "Ouvrir", function () {
      var ok = nativeCall(function (n) { return n.openHealthSettings(); });
      if (!ok) uiAlert("Impossible d'ouvrir Health Connect. Va dans Paramètres du téléphone → Health Connect → Autorisations des applis → NaturaLift.");
    });
  }

  window.NaturaLiftHealthError = function (reason) {
    healthState.requested = false;
    offerHealthSettings("La fenêtre d'autorisation n'a pas pu s'ouvrir (" + String(reason).slice(0, 60) + ").");
  };

  // Moyenne des pas des 14 jours précédents (référence « journée habituelle »).
  function stepsBaseline(steps, today) {
    var sum = 0, n = 0;
    for (var i = 1; i <= 14; i++) {
      var k = dateKeyFromDate(addDays(parseDateKey(today), -i));
      if (steps[k] > 500) { sum += steps[k]; n++; }
    }
    return n >= 5 ? sum / n : null;
  }

  // Appelée par l'appli Android quand les données Health Connect arrivent.
  window.NaturaLiftHealth = function (json) {
    var data;
    try { data = typeof json === "string" ? JSON.parse(json) : json; } catch (e) { return; }
    if (!data || !data.ok) return;
    healthState.last = data;
    var profile = readJSON(STORAGE_PROFILE);
    if (!profile) return;
    var today = todayKey();
    if (!ensureDayRecord(today)) return;

    var history = loadHistory();
    var steps = data.steps || {};
    for (var k in steps) {
      if (steps.hasOwnProperty(k) && history[k] && DATE_RE.test(k)) history[k].steps = round(steps[k]);
    }
    var rec = history[today];
    if (data.sleepMin) rec.sleepMin = round(data.sleepMin);

    var base = stepsBaseline(steps, today);
    if (profile.stepsAdjust !== false && base && steps[today] > base) {
      var bonus = (steps[today] - base) * KCAL_PER_STEP_PER_KG * profile.weight;
      rec.stepsBonus = Math.min(600, Math.round(bonus / 10) * 10);
      if (rec.stepsBonus < 50) delete rec.stepsBonus;
    } else {
      delete rec.stepsBonus;
    }

    // Une séance enregistrée aujourd'hui → journée « Entraînement », sauf choix manuel.
    if (data.exerciseToday && !rec.dayTypeManual && rec.dayType !== "training") {
      rec.dayType = "training";
      rec.dayTypeAuto = true;
    }
    saveHistory(history);
    if (activeTab === "track") refreshTracker();
    renderSleep();
    if (!$("settingsOverlay").hidden) renderHealthBlock(profile);
  };

  /* ----- Mises à jour de l'appli Android ----- */

  var UPDATE_CHECK_KEY = "nl_update_check_v1";
  var RELEASES_API = "https://api.github.com/repos/Getsugo/Naturalift/releases/latest";

  function checkForUpdate() {
    if (!nativeApp() || !window.fetch) return;
    var current = nativeCall(function (n) { return n.getVersionCode(); });
    if (!current) return;
    var last = readJSON(UPDATE_CHECK_KEY);
    var now = Date.now();
    if (last && last.at && now - last.at < 6 * 3600 * 1000) {
      showUpdateBanner(last, current);
      return;
    }
    fetch(RELEASES_API, { headers: { "Accept": "application/vnd.github+json" } })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (rel) {
        if (!rel || !rel.tag_name) return;
        var version = parseInt(String(rel.tag_name).replace(/\D/g, ""), 10);
        var asset = (rel.assets || []).filter(function (a) { return /\.apk$/i.test(a.name); })[0];
        var info = { at: now, version: version || 0, url: asset ? asset.browser_download_url : null };
        writeJSON(UPDATE_CHECK_KEY, info);
        showUpdateBanner(info, current);
      })
      .catch(function () { /* hors ligne : on réessaiera plus tard */ });
  }

  function showUpdateBanner(info, current) {
    var show = !!(info && info.url && info.version > current &&
      /^https:\/\/github\.com\/Getsugo\/Naturalift\/releases\/download\//.test(info.url));
    $("updateBanner").hidden = !show;
    if (!show) return;
    $("updateText").textContent = "Nouvelle version de NaturaLift disponible (v" + info.version + "). Télécharge-la, puis ouvre le fichier pour l'installer : tes données sont gardées.";
    $("updateBtn").onclick = function () {
      nativeCall(function (n) { n.openUrl(info.url); });
    };
  }

  // Les photos de suivi sont lues d'abord (base à part), puis tout part
  // dans un seul fichier.
  function exportAllData() {
    allPhotos(writeExport);
  }

  function writeExport(photos) {
    var payload = {
      app: "NaturaLift",
      version: 1,
      exportedAt: new Date().toISOString(),
      profile: readJSON(STORAGE_PROFILE),
      history: readJSON(STORAGE_HISTORY),
      foods: readJSON(STORAGE_FOODS),
      weights: readJSON(STORAGE_WEIGHTS),
      measurements: readJSON(STORAGE_MEASUREMENTS),
      favorites: readJSON(STORAGE_FAVORITES),
      usage: readJSON(STORAGE_USAGE),
      shopSwaps: readJSON(STORAGE_SHOP_SWAPS),
      store: readJSON(STORAGE_STORE),
      bodyfat: readJSON(STORAGE_BODYFAT),
      bodyPhotos: photos
    };
    var json = JSON.stringify(payload, null, 2);
    var fileName = "naturalift-sauvegarde-" + todayKey() + ".json";
    // Appli Android : le téléchargement d'un « blob » n'existe pas dans la WebView,
    // on passe par la fonction native qui écrit dans Téléchargements.
    if (nativeApp()) {
      if (window.NaturaLiftNative.saveFile(fileName, "application/json", json)) {
        writeJSON(STORAGE_LAST_BACKUP, todayKey());
        refreshBackupInfo();
        uiAlert("Sauvegarde enregistrée dans Téléchargements : " + fileName);
      } else {
        uiAlert("La sauvegarde n'a pas pu être enregistrée.");
      }
      return;
    }
    var blob = new Blob([json], { type: "application/json" });
    var url = URL.createObjectURL(blob);
    var a = document.createElement("a");
    a.href = url;
    a.download = fileName;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    window.setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
    writeJSON(STORAGE_LAST_BACKUP, todayKey());
    refreshBackupInfo();
  }

  // Rappelle depuis quand aucune sauvegarde n'a été faite : le seul
  // vrai risque de perte de données de l'appli.
  function refreshBackupInfo() {
    var el = $("lastBackupInfo");
    var last = readJSON(STORAGE_LAST_BACKUP);
    var hasData = Object.keys(loadHistory()).length > 0;
    if (!last) {
      el.textContent = hasData ? "⚠ Aucune sauvegarde faite pour l'instant." : "";
      el.className = "backup-info" + (hasData ? " backup-warn" : "");
      return;
    }
    var days = Math.round((parseDateKey(todayKey()).getTime() - parseDateKey(last).getTime()) / 86400000);
    var when = days <= 0 ? "aujourd'hui" : (days === 1 ? "hier" : "il y a " + days + " jours");
    el.textContent = (days > 14 ? "⚠ " : "") + "Dernière sauvegarde : " + when + ".";
    el.className = "backup-info" + (days > 14 ? " backup-warn" : "");
  }

  function showBackupStatus(msg, isError) {
    var el = $("backupStatus");
    el.hidden = false;
    el.textContent = msg;
    el.style.borderLeftColor = isError ? "var(--red)" : "var(--lime)";
  }

  /* ---------------------------------------------------------
     Import — chaque donnée est vérifiée et reconstruite champ par
     champ : un fichier abîmé ou trafiqué ne peut ni casser l'appli
     ni injecter du code dans la page. Ce qui est invalide est ignoré.
     --------------------------------------------------------- */

  var ID_RE = /^[A-Za-z0-9_-]{1,80}$/;
  var DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
  var BARCODE_RE = /^\d{6,14}$/;

  function cleanNum(v, min, max) {
    var n = typeof v === "number" ? v : parseNum(v);
    if (isNaN(n) || !isFinite(n) || n < min || n > max) return null;
    return n;
  }

  function cleanStr(v, maxLen) {
    if (typeof v !== "string") return null;
    var t = v.replace(/[\u0000-\u001f]/g, " ").trim();
    return t ? t.slice(0, maxLen) : null;
  }

  function cleanMacros(src, max) {
    if (!src || typeof src !== "object") return null;
    var out = {};
    var keys = ["kcal", "protein", "fat", "carbs"];
    for (var i = 0; i < keys.length; i++) {
      var n = cleanNum(src[keys[i]], 0, max);
      out[keys[i]] = n === null ? 0 : n;
    }
    var fiber = cleanNum(src.fiber, 0, max);
    if (fiber !== null) out.fiber = fiber;
    return out;
  }

  function cleanPortion(src) {
    if (!src || typeof src !== "object") return null;
    var label = cleanStr(src.label, 30);
    var grams = cleanNum(src.grams, 0.1, 5000);
    return (label && grams) ? { label: label, grams: grams } : null;
  }

  function cleanEntry(src) {
    if (!src || typeof src !== "object") return null;
    var name = cleanStr(src.name, 120);
    if (!name) return null;
    var m = cleanMacros(src, 100000);
    var e = { id: ID_RE.test(src.id) ? src.id : genId("entry"), name: name, kcal: m.kcal, protein: m.protein, fat: m.fat, carbs: m.carbs };
    if (m.fiber !== undefined) e.fiber = m.fiber;
    if (mealById(src.meal)) e.meal = src.meal;
    var grams = cleanNum(src.grams, 0.1, 100000);
    if (grams) e.grams = grams;
    var cooked = cleanNum(src.cookedGrams, 0.1, 100000);
    if (cooked) e.cookedGrams = cooked;
    if (src.resto === true) e.resto = true;
    var per100 = cleanMacros(src.per100, 10000);
    if (per100) e.per100 = per100;
    if (ID_RE.test(src.foodId)) e.foodId = src.foodId;
    if (BARCODE_RE.test(src.barcode)) e.barcode = src.barcode;
    var photo = safePhoto(src.photo);
    if (photo) e.photo = photo;
    var pLabel = cleanStr(src.portionLabel, 30);
    var pQty = cleanNum(src.portionQty, 0.01, 1000);
    var pGrams = cleanNum(src.portionGrams, 0.1, 5000);
    if (pLabel && pQty && pGrams) { e.portionLabel = pLabel; e.portionQty = pQty; e.portionGrams = pGrams; }
    return e;
  }

  function cleanFood(src) {
    if (!src || typeof src !== "object") return null;
    var name = cleanStr(src.name, 120);
    if (!name) return null;
    var m = cleanMacros(src, 10000);
    var f = { id: ID_RE.test(src.id) ? src.id : genId("food"), name: name, kcal: m.kcal, protein: m.protein, fat: m.fat, carbs: m.carbs, barcode: BARCODE_RE.test(src.barcode) ? src.barcode : null };
    var portion = cleanPortion(src.portion);
    if (portion) f.portion = portion;
    if (m.fiber !== undefined) f.fiber = m.fiber;
    return f;
  }

  function cleanList(arr, fn) {
    var out = [];
    if (!(arr instanceof Array)) return out;
    for (var i = 0; i < arr.length; i++) {
      var c = fn(arr[i]);
      if (c) out.push(c);
    }
    return out;
  }

  function sanitizeImport(data) {
    var out = { app: "NaturaLift" };

    var p = data.profile;
    if (p && typeof p === "object" && (p.sex === "H" || p.sex === "F") && OBJECTIVE_CONFIG.hasOwnProperty(p.objective)) {
      var activity = cleanNum(p.activity, ACTIVITY_MIN, ACTIVITY_MAX);
      var profile = {
        sex: p.sex,
        age: cleanNum(p.age, 14, 90),
        weight: cleanNum(p.weight, 30, 250),
        height: cleanNum(p.height, 120, 230),
        activity: activity === null ? 1.55 : activity,
        objective: p.objective
      };
      if (JOB_FACTORS.hasOwnProperty(p.job)) {
        var sess = cleanNum(p.sessions, 0, 7);
        profile.job = p.job;
        profile.sessions = sess === null ? 3 : round(sess);
        profile.activity = activityFromJob(profile.job, profile.sessions);
      }
      var tdee = cleanNum(p.tdeeOverride, 1200, 5500);
      if (tdee) profile.tdeeOverride = round(tdee);
      if (p.ramp && typeof p.ramp === "object" && DATE_RE.test(p.ramp.startDate || "")) {
        var rStart = cleanNum(p.ramp.startKcal, 800, 5000);
        var rStep = cleanNum(p.ramp.stepKcal, 100, 600);
        if (rStart && rStep) profile.ramp = { enabled: !!p.ramp.enabled, startKcal: round(rStart), stepKcal: round(rStep), startDate: p.ramp.startDate };
      }
      if (typeof p.stepsAdjust === "boolean") profile.stepsAdjust = p.stepsAdjust;
      var pbf = cleanNum(p.bodyFat, 3, 60), goalBf = cleanNum(p.goalBf, 3, 50);
      if (pbf !== null) profile.bodyFat = pbf;
      if (goalBf !== null) profile.goalBf = goalBf;
      if (p.useBf === false) profile.useBf = false;
      if (DATE_RE.test(p.lastReview || "")) profile.lastReview = p.lastReview;
      if (profile.age !== null && profile.weight !== null && profile.height !== null) {
        // Les cibles sont recalculées, jamais reprises du fichier.
        profile.targets = computeTargets(profile);
        out.profile = profile;
      }
    }

    if (data.history && typeof data.history === "object") {
      var history = {};
      var fallbackTargets = out.profile ? out.profile.targets : { kcal: 2000, protein: 150, fat: 70, carbs: 200 };
      for (var key in data.history) {
        if (!data.history.hasOwnProperty(key) || !DATE_RE.test(key)) continue;
        var r = data.history[key];
        if (!r || typeof r !== "object") continue;
        var rec = { date: key, entries: cleanList(r.entries, cleanEntry), targets: cleanMacros(r.targets, 100000) || fallbackTargets };
        if (r.dayType === "training" || r.dayType === "rest") rec.dayType = r.dayType;
        var water = cleanNum(r.waterMl, 0, 20000);
        if (water) rec.waterMl = water;
        if (r.creatine === true) rec.creatine = true;
        var steps = cleanNum(r.steps, 0, 200000);
        if (steps !== null) rec.steps = round(steps);
        var sleepMin = cleanNum(r.sleepMin, 0, 1440);
        if (sleepMin !== null) rec.sleepMin = round(sleepMin);
        var bonus = cleanNum(r.stepsBonus, 0, 1000);
        if (bonus) rec.stepsBonus = round(bonus);
        if (r.dayTypeAuto === true) rec.dayTypeAuto = true;
        history[key] = rec;
      }
      out.history = history;
    }

    if (data.foods instanceof Array) out.foods = cleanList(data.foods, cleanFood);

    if (data.weights instanceof Array) {
      out.weights = cleanList(data.weights, function (w) {
        if (!w || !DATE_RE.test(w.date)) return null;
        var kg = cleanNum(w.weight, 20, 400);
        return kg === null ? null : { date: w.date, weight: round1(kg) };
      });
    }

    if (data.measurements instanceof Array) {
      out.measurements = cleanList(data.measurements, function (m) {
        if (!m || !DATE_RE.test(m.date)) return null;
        var row = { date: m.date }, any = false;
        for (var i = 0; i < MEASUREMENT_FIELDS.length; i++) {
          var v = cleanNum(m[MEASUREMENT_FIELDS[i]], 1, 500);
          if (v !== null) { row[MEASUREMENT_FIELDS[i]] = v; any = true; }
        }
        return any ? row : null;
      });
    }

    if (data.bodyfat instanceof Array) {
      out.bodyfat = cleanList(data.bodyfat, function (m) {
        if (!m || !DATE_RE.test(m.date) || !BODY_METHODS.hasOwnProperty(m.method)) return null;
        var bf = cleanNum(m.bf, 3, 60);
        return bf === null ? null : { id: m.id && ID_RE.test(m.id) ? m.id : genId("bf"), date: m.date, method: m.method, bf: round1(bf) };
      });
    }
    if (data.bodyPhotos instanceof Array) out.bodyPhotos = cleanList(data.bodyPhotos, cleanBodyPhoto);

    if (data.favorites instanceof Array) {
      out.favorites = cleanList(data.favorites, function (f) {
        if (!f) return null;
        var name = cleanStr(f.name, 60);
        var items = cleanList(f.items, cleanEntry);
        return (name && items.length) ? { id: ID_RE.test(f.id) ? f.id : genId("fav"), name: name, items: items } : null;
      });
    }

    if (data.shopSwaps && typeof data.shopSwaps === "object") {
      out.shopSwaps = cleanSwaps(data.shopSwaps);
    }
    if (data.store && typeof data.store === "object") out.store = cleanStore(data.store);

    if (data.usage && typeof data.usage === "object") {
      var usage = {};
      for (var u in data.usage) {
        if (data.usage.hasOwnProperty(u) && ID_RE.test(u)) {
          var c = cleanNum(data.usage[u], 0, 1000000);
          if (c) usage[u] = Math.round(c);
        }
      }
      out.usage = usage;
    }

    return out;
  }

  function importAllData(file) {
    if (file.size > 60 * 1024 * 1024) {
      showBackupStatus("Fichier trop gros pour être une sauvegarde NaturaLift.", true);
      return;
    }
    var reader = new FileReader();
    reader.onload = function () {
      var data;
      try {
        data = JSON.parse(reader.result);
      } catch (e) {
        showBackupStatus("Fichier invalide : ce n'est pas une sauvegarde NaturaLift lisible.", true);
        return;
      }
      if (!data || data.app !== "NaturaLift") {
        showBackupStatus("Fichier invalide : ce n'est pas une sauvegarde NaturaLift.", true);
        return;
      }
      data = sanitizeImport(data);
      if (!data.profile && !data.history) {
        showBackupStatus("Fichier invalide : aucune donnée exploitable dans cette sauvegarde.", true);
        return;
      }
      uiConfirm("Importer cette sauvegarde va remplacer toutes tes données actuelles sur cet appareil (profil, historique, aliments, poids). Continuer ?", "Importer", function () {
        applyImport(data);
      }, true);
    };
    reader.onerror = function () {
      showBackupStatus("Impossible de lire ce fichier.", true);
    };
    reader.readAsText(file);
  }

  function applyImport(data) {
    if (data.profile) writeJSON(STORAGE_PROFILE, data.profile);
    if (data.history) writeJSON(STORAGE_HISTORY, data.history);
    if (data.foods) writeJSON(STORAGE_FOODS, data.foods);
    if (data.weights) writeJSON(STORAGE_WEIGHTS, data.weights);
    if (data.measurements) writeJSON(STORAGE_MEASUREMENTS, data.measurements);
    if (data.favorites) writeJSON(STORAGE_FAVORITES, data.favorites);
    if (data.usage) writeJSON(STORAGE_USAGE, data.usage);
    if (data.shopSwaps) writeJSON(STORAGE_SHOP_SWAPS, data.shopSwaps);
    if (data.store) writeJSON(STORAGE_STORE, data.store);
    if (data.bodyfat) writeJSON(STORAGE_BODYFAT, data.bodyfat);
    try { localStorage.removeItem(STORAGE_FOODS_FIXED); } catch (e) { /* noop */ } // une vieille sauvegarde est remise à jour aussi

    var photos = data.bodyPhotos || [];
    photoDb("readwrite", function (st) { photos.forEach(function (p) { st.put(p); }); return null; }, function () {
      showBackupStatus("Import réussi. Rechargement de l'application…", false);
      window.setTimeout(function () { window.location.reload(); }, 800);
    });
  }

  /* ---------------------------------------------------------
     Open Food Facts — recherche par code-barres (API v2)
     --------------------------------------------------------- */

  function lookupOpenFoodFacts(barcode, onDone) {
    var url = OFF_API_BASE + encodeURIComponent(barcode) + ".json?fields=" + OFF_FIELDS;

    fetch(url)
      .then(function (response) {
        // 404 = produit inconnu (pas une erreur réseau)
        if (response.status === 404) return { status: 0 };
        if (!response.ok) throw new Error("http-" + response.status);
        return response.json();
      })
      .then(function (data) {
        if (!data || data.status !== 1 || !data.product) {
          onDone({ found: false, barcode: barcode });
          return;
        }

        var p = data.product;
        var nutr = p.nutriments || {};

        var name = p.product_name_fr || p.product_name || p.generic_name_fr || p.generic_name || ("Produit " + barcode);
        name = String(name).replace(/\\'/g, "'");
        // La marque aide à distinguer deux produits au nom identique.
        var brand = p.brands ? String(p.brands).split(",")[0].trim() : "";
        if (brand && name.toLowerCase().indexOf(brand.toLowerCase()) === -1) name += " (" + brand + ")";

        var kcal = nutr["energy-kcal_100g"];
        if (kcal === undefined || kcal === null) {
          var kj = nutr["energy_100g"];
          kcal = (kj !== undefined && kj !== null) ? (kj / 4.184) : 0;
        }

        var pack = offPack(p);
        onDone({
          found: true,
          barcode: barcode,
          packQ: pack.packQ,
          packG: pack.packG,
          photo: p.image_front_url,
          name: name,
          kcal: round(kcal || 0),
          protein: round1(nutr["proteins_100g"] || 0),
          fat: round1(nutr["fat_100g"] || 0),
          carbs: round1(nutr["carbohydrates_100g"] || 0),
          fiber: offFiber(nutr),
          // Portion indiquée par le fabricant (ex : 30 g de céréales).
          portion: (function () {
            var q = parseNum(p.serving_quantity);
            return (!isNaN(q) && q > 0 && q < 2000) ? { label: "portion", grams: round1(q) } : null;
          })()
        });
      })
      .catch(function () {
        onDone({ found: false, barcode: barcode, networkError: true });
      });
  }

  /* ---------------------------------------------------------
     Scanner caméra — overlay partagé.
     Une seule caméra (haute définition), deux lecteurs possibles :
     1) Détecteur natif du navigateur (BarcodeDetector, présent sur
        Chrome Android) : rapide, et fonctionne hors-ligne.
     2) Sinon, bibliothèque html5-qrcode (ZXing), chargée seulement
        à ce moment-là. On lui donne nos propres images : sa caméra
        intégrée réduit l'image à ~260 px et lit mal les chiffres.
     Un code n'est accepté que si sa clé de contrôle est juste ET s'il
     est lu plusieurs fois à l'identique.
     --------------------------------------------------------- */

  // Hébergée dans le dépôt : aucun site externe, et disponible hors-ligne
  // une fois chargée une première fois.
  var SCANNER_LIB_URL = "./html5-qrcode.min.js";
  // Codes des produits alimentaires seulement. Pas de code_128 (lots,
  // poids, cartons) ni d'upc_e (fausses lectures fréquentes).
  var NATIVE_FORMATS = ["ean_13", "ean_8", "upc_a"];
  var SCAN_HINT = "Cadre le code-barres dans la zone, bien à plat. S'il est flou, recule un peu le téléphone.";

  var scannerState = { active: false, onResult: null, stream: null, timer: null, helpTimer: null, votes: {} };

  function showScannerError(msg) {
    $("scannerHint").hidden = true;
    $("scannerError").hidden = false;
    $("scannerError").textContent = msg;
  }

  function cameraErrorMessage(err) {
    var str = (err && err.name ? err.name + " " : "") + ((err && err.toString) ? err.toString() : String(err));
    if (str.indexOf("NotAllowedError") !== -1 || str.indexOf("Permission") !== -1) {
      return "Accès à la caméra refusé. Autorise la caméra pour ce site dans les paramètres de ton navigateur, puis réessaie.";
    }
    if (str.indexOf("NotFoundError") !== -1) return "Aucune caméra détectée sur cet appareil.";
    if (str.indexOf("NotReadableError") !== -1) return "La caméra est déjà utilisée par une autre application.";
    return "Impossible d'accéder à la caméra.";
  }

  // Clé de contrôle EAN-13 / EAN-8 / UPC-A : le dernier chiffre se
  // calcule à partir des autres, ce qui écarte les mauvaises lectures.
  function isValidProductCode(code) {
    if (!/^(\d{8}|\d{12}|\d{13})$/.test(code)) return false;
    var sum = 0;
    for (var i = code.length - 2, w = 3; i >= 0; i--, w = 4 - w) sum += Number(code.charAt(i)) * w;
    return (10 - (sum % 10)) % 10 === Number(code.charAt(code.length - 1));
  }

  function stopScannerCamera() {
    scannerState.active = false;
    if (scannerState.timer) { window.clearTimeout(scannerState.timer); scannerState.timer = null; }
    if (scannerState.helpTimer) { window.clearTimeout(scannerState.helpTimer); scannerState.helpTimer = null; }
    if (scannerState.stream) {
      var tracks = scannerState.stream.getTracks();
      for (var i = 0; i < tracks.length; i++) tracks[i].stop();
      scannerState.stream = null;
    }
  }

  function closeScanner() {
    stopScannerCamera();
    $("scannerOverlay").hidden = true;
    $("scannerReader").innerHTML = "";
    popBack(closeScanner);
  }

  function scannerFound(code) {
    if (!scannerState.active) return;
    if (navigator.vibrate) { try { navigator.vibrate(60); } catch (e) { /* noop */ } }
    var cb = scannerState.onResult;
    closeScanner();
    if (cb) cb(code);
  }

  // Renvoie true quand le code est confirmé (2 lectures identiques,
  // 3 pour les codes courts, plus faciles à confondre).
  function voteForCode(raw) {
    var code = String(raw || "").trim();
    if (!isValidProductCode(code)) return false;
    var key = "c" + code;
    scannerState.votes[key] = (scannerState.votes[key] || 0) + 1;
    if (scannerState.votes[key] < (code.length === 8 ? 3 : 2)) return false;
    scannerFound(code);
    return true;
  }

  // Copie dans le canvas la partie de l'image située dans le cadre (un
  // peu élargie), à la définition réelle de la caméra, tournée de
  // `angle` degrés.
  function grabScanZone(video, frame, canvas, angle) {
    var v = video.getBoundingClientRect(), f = frame.getBoundingClientRect();
    if (!v.width || !video.videoWidth) return false;
    var scale = Math.max(v.width / video.videoWidth, v.height / video.videoHeight); // object-fit: cover
    var offX = (video.videoWidth - v.width / scale) / 2, offY = (video.videoHeight - v.height / scale) / 2;
    var pad = v.width * 0.08;
    var x0 = Math.max(0, f.left - v.left - pad), x1 = Math.min(v.width, f.right - v.left + pad);
    var y0 = Math.max(0, f.top - v.top - pad), y1 = Math.min(v.height, f.bottom - v.top + pad);
    var sw = (x1 - x0) / scale, sh = (y1 - y0) / scale;
    var k = Math.min(1, 1280 / Math.max(sw, sh));
    var dw = Math.round(sw * k), dh = Math.round(sh * k);
    canvas.width = angle === 90 ? dh : dw;
    canvas.height = angle === 90 ? dw : dh;
    var ctx = canvas.getContext("2d", { willReadFrequently: true });
    ctx.translate(canvas.width / 2, canvas.height / 2);
    ctx.rotate(angle * Math.PI / 180);
    ctx.drawImage(video, offX + x0 / scale, offY + y0 / scale, sw, sh, -dw / 2, -dh / 2, dw, dh);
    return true;
  }

  // decode(canvas) → Promise d'une liste de codes lus (vide si rien).
  // angles : rotations essayées à tour de rôle (ZXing ne lit que les
  // codes bien droits ; le détecteur natif se débrouille seul).
  function startScannerCamera(decode, angles) {
    navigator.mediaDevices.getUserMedia({
      video: { facingMode: { ideal: "environment" }, width: { ideal: 1920 }, height: { ideal: 1080 } },
      audio: false
    })
      .then(function (stream) {
        var track = stream.getVideoTracks()[0];
        if (!scannerState.active) { track.stop(); return; }
        scannerState.stream = stream;

        // Mise au point automatique en continu, si l'appareil le permet.
        try {
          var caps = track.getCapabilities ? track.getCapabilities() : {};
          if (caps.focusMode && caps.focusMode.indexOf("continuous") !== -1) {
            track.applyConstraints({ advanced: [{ focusMode: "continuous" }] }).catch(function () { /* noop */ });
          }
        } catch (e) { /* noop */ }

        var video = document.createElement("video");
        video.setAttribute("playsinline", "");
        video.muted = true;
        video.style.height = "min(100vw, 55vh)";
        video.style.objectFit = "cover";
        video.srcObject = stream;
        var frame = document.createElement("div");
        frame.className = "scanner-frame";
        var reader = $("scannerReader");
        reader.innerHTML = "";
        reader.appendChild(video);
        reader.appendChild(frame);
        var playing = video.play();
        if (playing && playing.catch) playing.catch(function () { /* noop */ });

        var canvas = document.createElement("canvas");
        var count = 0;

        function next(delay) {
          if (scannerState.active && scannerState.stream === stream) scannerState.timer = window.setTimeout(tick, delay);
        }
        function tick() {
          if (!scannerState.active || scannerState.stream !== stream) return;
          if (video.readyState < 2 || !grabScanZone(video, frame, canvas, angles[count++ % angles.length])) { next(150); return; }
          decode(canvas).then(function (codes) {
            if (!scannerState.active || scannerState.stream !== stream) return;
            for (var i = 0; i < codes.length; i++) if (voteForCode(codes[i])) return;
            next(40);
          }).catch(function () { next(40); }); // rien de lisible sur cette image : normal
        }
        tick();

        scannerState.helpTimer = window.setTimeout(function () {
          $("scannerHint").textContent = "Toujours rien ? Aplatis l'emballage, évite les reflets et éloigne le téléphone à 15-20 cm.";
        }, 10000);
      })
      .catch(function (err) { if (scannerState.active) showScannerError(cameraErrorMessage(err)); });
  }

  function startNativeScanner(formats) {
    var detector;
    try { detector = new window.BarcodeDetector({ formats: formats }); } catch (e) { startLibScanner(); return; }
    startScannerCamera(function (canvas) {
      return detector.detect(canvas).then(function (found) {
        return found.map(function (c) { return c.rawValue; });
      });
    }, [0]);
  }

  function loadScannerLib(onReady, onError) {
    if (typeof Html5Qrcode !== "undefined") { onReady(); return; }
    var existing = document.getElementById("scannerLibScript");
    if (existing) existing.parentNode.removeChild(existing);
    var script = document.createElement("script");
    script.id = "scannerLibScript";
    script.src = SCANNER_LIB_URL;
    script.onload = onReady;
    script.onerror = onError;
    document.head.appendChild(script);
  }

  function startLibScanner() {
    $("scannerHint").textContent = "Chargement du scanner…";
    loadScannerLib(function () {
      if (!scannerState.active) return;
      $("scannerHint").textContent = SCAN_HINT;
      var reader;
      try {
        // Les formats se donnent ici, au constructeur : passés à start(),
        // ils sont ignorés et tous les types de codes sont acceptés.
        reader = new Html5Qrcode("scannerReader", {
          verbose: false,
          useBarCodeDetectorIfSupported: false,
          formatsToSupport: [
            Html5QrcodeSupportedFormats.EAN_13,
            Html5QrcodeSupportedFormats.EAN_8,
            Html5QrcodeSupportedFormats.UPC_A
          ]
        }).qrcode;
      } catch (e) { reader = null; }
      if (!reader || !reader.decodeAsync) {
        showScannerError("Scanner indisponible : la bibliothèque de lecture n'a pas pu être chargée.");
        return;
      }
      startScannerCamera(function (canvas) {
        return reader.decodeAsync(canvas).then(function (r) { return r && r.text ? [r.text] : []; });
      }, [0, 8, -8, 90, 0, 16, -16]);
    }, function () {
      showScannerError("Scanner indisponible : le module de lecture n'a pas pu être chargé. Vérifie ta connexion internet, ou passe en saisie « Manuel ».");
    });
  }

  function openScanner(onBarcodeFound) {
    scannerState.onResult = onBarcodeFound;
    scannerState.active = true;
    scannerState.votes = {};
    $("scannerOverlay").hidden = false;
    pushBack(closeScanner);
    $("scannerHint").hidden = false;
    $("scannerHint").textContent = SCAN_HINT;
    $("scannerError").hidden = true;
    $("scannerReader").innerHTML = "";

    if (!window.isSecureContext) {
      showScannerError("Le scanner nécessite une connexion sécurisée (HTTPS). Impossible d'accéder à la caméra ici.");
      return;
    }
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      showScannerError("Caméra non disponible sur cet appareil ou ce navigateur.");
      return;
    }

    if ("BarcodeDetector" in window && window.BarcodeDetector.getSupportedFormats) {
      window.BarcodeDetector.getSupportedFormats().then(function (supported) {
        var formats = NATIVE_FORMATS.filter(function (f) { return supported.indexOf(f) !== -1; });
        if (formats.length > 0) startNativeScanner(formats);
        else startLibScanner();
      }).catch(startLibScanner);
    } else {
      startLibScanner();
    }
  }

  /* ---------------------------------------------------------
     Historique — couche de stockage
     Structure : un objet indexé par date, chaque entrée porte
     ses propres cibles (photo de l'objectif du jour) afin que
     les bilans restent exacts même si l'objectif change plus tard.
     --------------------------------------------------------- */

  function loadHistory() {
    var h = readJSON(STORAGE_HISTORY);
    return h || {};
  }

  function pruneHistory(history) {
    var keys = Object.keys(history);
    if (keys.length <= MAX_HISTORY_DAYS) return history;
    keys.sort();
    var toRemove = keys.length - MAX_HISTORY_DAYS;
    for (var i = 0; i < toRemove; i++) {
      delete history[keys[i]];
    }
    return history;
  }

  function saveHistory(history) {
    return writeJSON(STORAGE_HISTORY, pruneHistory(history));
  }

  function getDayRecord(dateKey) {
    var history = loadHistory();
    return history[dateKey] || null;
  }

  function upsertDayRecord(record) {
    var history = loadHistory();
    history[record.date] = record;
    saveHistory(history);
    return record;
  }

  /* ---------------------------------------------------------
     Montée progressive : quand on mange beaucoup moins que la cible,
     on y arrive par paliers (ex. +300 kcal par semaine) plutôt que
     d'un coup. Les protéines restent la priorité : elles gardent
     leur cible, les lipides gardent leur minimum, et ce sont les
     glucides qui suivent le palier.
     --------------------------------------------------------- */

  var RAMP_STEPS = [200, 300, 400];

  function daysBetween(fromKey, toKey) {
    return Math.round((parseDateKey(toKey).getTime() - parseDateKey(fromKey).getTime()) / 86400000);
  }

  // Palier du jour, ou null si la montée est finie ou désactivée.
  function rampInfo(profile, dateKey) {
    var r = profile && profile.ramp;
    if (!r || !r.enabled || !profile.targets || !DATE_RE.test(r.startDate || "")) return null;
    var days = Math.max(0, daysBetween(r.startDate, dateKey));
    var week = Math.floor(days / 7);
    var kcal = r.startKcal + r.stepKcal * week;
    var final = profile.targets.kcal;
    if (kcal >= final) return null;
    var weeksLeft = Math.ceil((final - kcal) / r.stepKcal);
    return { kcal: round(kcal), week: week + 1, weeksLeft: weeksLeft, final: final };
  }

  // Cibles d'une journée : celles du profil, ramenées au palier si besoin.
  function targetsForDay(profile, dateKey) {
    var t = profile.targets;
    var info = rampInfo(profile, dateKey);
    if (!info) return t;
    var fatFloor = round(FAT_FLOOR_PER_KG[profile.sex] * profile.weight);
    var fat = Math.min(t.fat, fatFloor);
    var carbs = Math.max(0, round((info.kcal - t.protein * KCAL_PER_G.protein - fat * KCAL_PER_G.fat) / KCAL_PER_G.carbs));
    var kcal = round(t.protein * KCAL_PER_G.protein + fat * KCAL_PER_G.fat + carbs * KCAL_PER_G.carbs);
    return { kcal: kcal, protein: t.protein, fat: fat, carbs: carbs, ramp: info.week };
  }

  // Moyenne des calories des derniers jours notés (pour proposer un palier de départ).
  function recentAverageIntake(nDays) {
    var history = loadHistory();
    var today = todayKey();
    var sum = 0, n = 0;
    for (var i = 1; i <= nDays; i++) {
      var key = dateKeyFromDate(addDays(parseDateKey(today), -i));
      var r = history[key];
      if (r && r.entries.length) { sum += sumEntries(r.entries).kcal; n++; }
    }
    return n >= 3 ? round(sum / n) : null;
  }

  // Crée la journée si besoin, avec les cibles actuelles du profil.
  function ensureDayRecord(dateKey) {
    var profile = readJSON(STORAGE_PROFILE);
    if (!profile) return null;

    var history = loadHistory();
    var record = history[dateKey];
    if (!record) {
      record = { date: dateKey, entries: [], targets: targetsForDay(profile, dateKey) };
      history[dateKey] = record;
      if (!saveHistory(history)) return null;
    }
    return record;
  }

  function addFoodToDay(dateKey, entry) {
    var history = loadHistory();
    var record = history[dateKey];
    if (!record) return null;
    entry.id = genId("entry");
    record.entries.push(entry);
    if (!saveHistory(history)) return null; // stockage plein : rien n'est enregistré
    return record;
  }

  function removeFoodFromDay(dateKey, entryId) {
    var history = loadHistory();
    var record = history[dateKey];
    if (!record) return null;
    record.entries = record.entries.filter(function (e) { return e.id !== entryId; });
    saveHistory(history);
    return record;
  }

  // Valeurs d'une quantité donnée à partir des valeurs pour 100 g.
  function macrosFor(per100, grams) {
    var f = grams / 100;
    var m = {
      kcal: round(per100.kcal * f),
      protein: round1(per100.protein * f),
      fat: round1(per100.fat * f),
      carbs: round1(per100.carbs * f)
    };
    if (typeof per100.fiber === "number") m.fiber = round1(per100.fiber * f);
    return m;
  }

  // Valeurs pour 100 g gardées avec une entrée du journal.
  function per100Of(food) {
    var p = { kcal: food.kcal, protein: food.protein, fat: food.fat, carbs: food.carbs };
    if (typeof food.fiber === "number") p.fiber = food.fiber;
    return p;
  }

  // Fibres d'une journée. Les aliments sans valeur connue sont comptés à
  // part : le total affiché est alors un minimum.
  function dayFiber(entries) {
    var byId = {};
    loadFoods().forEach(function (f) { byId[f.id] = f; });
    var out = { grams: 0, unknown: 0 };
    entries.forEach(function (e) {
      var food = e.foodId ? byId[e.foodId] : null;
      if (typeof e.fiber === "number") out.grams += e.fiber;
      else if (food && typeof food.fiber === "number" && e.grams) out.grams += food.fiber * e.grams / 100;
      else out.unknown++;
    });
    out.grams = round(out.grams);
    return out;
  }

  /* ----- Cru / cuit -----
     Les valeurs d'un aliment « cru » valent pour le poids cru. Si on pèse
     l'assiette une fois cuite, on revient au poids cru : le riz et les
     pâtes prennent de l'eau, la viande et le poisson en perdent.
     Rapports poids cuit / poids cru tirés des paires cru-cuit de Ciqual. */
  var COOK_YIELDS = [
    [/\briz\b/, 2.4], [/\bpates\b|spaghetti|macaroni|penne/, 2.3], [/lentille|pois chiche|haricot/, 2.5],
    [/quinoa/, 2.4], [/semoule|couscous/, 2.1], [/boulgour/, 2.6],
    [/poulet|dinde|volaille|canard/, 0.78], [/boeuf|steak|veau|porc|agneau/, 0.8],
    [/saumon|cabillaud|colin|merlu|truite|poisson/, 0.87]
  ];
  var RAW_IDS = { "d-boeufhache": true, "d-saumon": true };
  function cookYield(food) {
    if (!food) return null;
    var n = normalizeText(food.name);
    if (/\bcuite?s?\b|grille|roti|appertis|fume|seche et sale/.test(n)) return null;
    var legume = /lentille|pois chiche|haricot/.test(n);
    if (!RAW_IDS[food.id] && !/\bcru(e|s|es)?\b/.test(n) && !(legume && /\bsec(he)?s?\b/.test(n))) return null;
    if (legume && /vert/.test(n) && !/lentille/.test(n)) return null; // haricots verts : légume frais
    for (var i = 0; i < COOK_YIELDS.length; i++) if (COOK_YIELDS[i][0].test(n)) return COOK_YIELDS[i][1];
    return null;
  }

  function macrosLine(m) {
    return round(m.kcal) + " kcal · P " + fmtNum(round1(m.protein)) + " · L " + fmtNum(round1(m.fat)) + " · G " + fmtNum(round1(m.carbs));
  }

  // "2 × œuf (100 g)" ou "150 g"
  function entryQtyText(e) {
    if (e.portionQty && e.portionLabel && e.grams) {
      return pieceText(e.portionQty, e.portionLabel) + " (" + fmtNum(round1(e.grams)) + " g)";
    }
    if (e.cookedGrams) return fmtNum(round1(e.cookedGrams)) + " g cuit (" + fmtNum(round(e.grams)) + " g cru)";
    return e.grams ? fmtNum(round1(e.grams)) + " g" : "";
  }

  // Copie d'une entrée pour la rajouter ailleurs (favori, copie de la
  // veille…). La photo n'est pas reprise : elle pèse lourd.
  function copyEntryFields(src) {
    var out = { name: src.name, kcal: src.kcal, protein: src.protein, fat: src.fat, carbs: src.carbs };
    var extra = ["grams", "per100", "foodId", "barcode", "portionLabel", "portionQty", "portionGrams", "fiber", "cookedGrams", "meal", "resto"];
    for (var i = 0; i < extra.length; i++) {
      if (src[extra[i]] !== undefined && src[extra[i]] !== null) out[extra[i]] = src[extra[i]];
    }
    return out;
  }

  function sumEntries(entries) {
    var totals = { kcal: 0, protein: 0, fat: 0, carbs: 0 };
    for (var i = 0; i < entries.length; i++) {
      var e = entries[i];
      totals.kcal += e.kcal;
      totals.protein += e.protein;
      totals.fat += e.fat;
      totals.carbs += e.carbs;
    }
    return totals;
  }

  function migrateLegacyLog() {
    var legacy = readJSON(STORAGE_LOG_LEGACY);
    if (!legacy || !legacy.date || !legacy.entries) {
      try { localStorage.removeItem(STORAGE_LOG_LEGACY); } catch (e) { /* noop */ }
      return;
    }
    var history = loadHistory();
    if (!history[legacy.date]) {
      var profile = readJSON(STORAGE_PROFILE);
      var targets = profile ? profile.targets : { kcal: 0, protein: 0, fat: 0, carbs: 0 };
      history[legacy.date] = { date: legacy.date, entries: legacy.entries, targets: targets };
      saveHistory(history);
    }
    try { localStorage.removeItem(STORAGE_LOG_LEGACY); } catch (e2) { /* noop */ }
  }

  /* ---------------------------------------------------------
     Type de journée (repos / entraînement) — ajuste légèrement
     les glucides (et donc les calories) sans toucher protéines
     ni lipides. record.targets reste toujours la photo brute du
     profil ; l'ajustement est calculé à la volée à l'affichage.
     --------------------------------------------------------- */

  function setDayType(dateKey, type) {
    if (!ensureDayRecord(dateKey)) return null;
    var history = loadHistory();
    var record = history[dateKey];
    record.dayType = (type === "neutral") ? null : type;
    // Choix fait à la main : Samsung Health ne le remplace plus.
    record.dayTypeManual = true;
    delete record.dayTypeAuto;
    saveHistory(history);
    return record;
  }

  function effectiveTargetsFor(record) {
    var base = record && record.targets;
    if (!base) return base;
    var type = record.dayType;
    // Pas en plus que d'habitude (Samsung Health) : énergie ajoutée en glucides.
    var bonusCarbs = record.stepsBonus ? record.stepsBonus / KCAL_PER_G.carbs : 0;
    if (type !== "training" && type !== "rest" && !bonusCarbs) return base;

    var carbFactor = type === "training" ? 1.15 : (type === "rest" ? 0.85 : 1);
    var carbsAdjusted = Math.max(0, base.carbs * carbFactor + bonusCarbs);
    var kcalDelta = (carbsAdjusted - base.carbs) * KCAL_PER_G.carbs;

    return {
      kcal: round(base.kcal + kcalDelta),
      protein: base.protein,
      fat: base.fat,
      carbs: round(carbsAdjusted)
    };
  }

  /* ---------------------------------------------------------
     Statut d'une journée (couleur dans l'historique)
     --------------------------------------------------------- */

  function dayStatus(record) {
    if (!record || record.entries.length === 0) return "none";
    if (record.date === todayKey()) return "progress"; // pas finie : pas de jugement
    var totals = sumEntries(record.entries);
    var t = effectiveTargetsFor(record);
    if (!t || t.kcal <= 0) return "none";

    var kcalPct = (totals.kcal / t.kcal) * 100;
    var proteinPct = t.protein > 0 ? (totals.protein / t.protein) * 100 : 100;

    var kcalOk = kcalPct >= 90 && kcalPct <= 110;
    var proteinOk = proteinPct >= 90;

    if (kcalOk && proteinOk) return "green";
    if (kcalOk || proteinOk) return "amber";
    return "red";
  }

  /* ---------------------------------------------------------
     Jauges circulaires
     Chaque macro garde TOUJOURS sa couleur (calories blanc,
     protéines lime, lipides ambre, glucides cyan) ; le statut
     est écrit en clair sous la jauge, et l'anneau passe au rouge
     seulement en cas de dépassement net.
     --------------------------------------------------------- */

  var GAUGE_DEFS = [
    { key: "kcal", label: "Calories", unit: "kcal", color: "var(--text)", okFrom: 90, overAbove: 110 },
    { key: "protein", label: "Protéines", unit: "g", color: "var(--lime)", okFrom: 90, overAbove: null },
    { key: "fat", label: "Lipides", unit: "g", color: "var(--amber)", okFrom: 85, overAbove: 125 },
    { key: "carbs", label: "Glucides", unit: "g", color: "var(--cyan)", okFrom: 85, overAbove: 120 }
  ];

  function gaugesHtml(totals, targets, isAverage) {
    var html = "";
    for (var i = 0; i < GAUGE_DEFS.length; i++) {
      var d = GAUGE_DEFS[i];
      var value = totals[d.key] || 0;
      var target = targets[d.key] || 0;
      var pct = target > 0 ? (value / target) * 100 : 0;
      var isOver = d.overAbove !== null && pct > d.overAbove;
      var color = isOver ? "var(--red)" : d.color;

      var status, statusCls;
      if (isAverage) {
        status = round(pct) + "\u00a0% de la cible";
        statusCls = isOver ? "gs-over" : (pct >= d.okFrom ? "gs-ok" : "gs-left");
      } else if (isOver) {
        status = "+" + round(value - target) + " " + d.unit + " au-dessus";
        statusCls = "gs-over";
      } else if (pct >= d.okFrom) {
        status = "✓ Atteint";
        statusCls = "gs-ok";
      } else {
        status = "Reste " + round(target - value) + " " + d.unit;
        statusCls = "gs-left";
      }

      html +=
        '<div class="gauge' + (isAverage ? ' gauge-sm' : '') + '">' +
          '<div class="gauge-ring" style="--pct:' + Math.min(pct, 100).toFixed(0) + ';--ring-color:' + color + '">' +
            '<div class="gauge-ring-inner"></div>' +
            '<div class="gauge-text">' +
              '<span class="gauge-value">' + round(value) + '</span>' +
              '<span class="gauge-target">/ ' + round(target) + ' ' + d.unit + '</span>' +
            '</div>' +
          '</div>' +
          '<span class="gauge-label" style="color:' + d.color + '">' + d.label + '</span>' +
          '<span class="gauge-status ' + statusCls + '">' + status + '</span>' +
        '</div>';
    }
    return html;
  }

  /* ---------------------------------------------------------
     Dépense réelle (TDEE adaptatif)
     Si tu manges en moyenne X kcal/jour et que ton poids baisse de
     Y kg/jour, ta dépense réelle ≈ X + Y × 7700. C'est beaucoup plus
     fiable que la formule (qui peut se tromper de 10 à 20 %), à
     condition de noter tout ce que tu manges.
     --------------------------------------------------------- */

  var TDEE_WINDOW_DAYS = 28;
  var TDEE_MIN_LOGGED_DAYS = 10;
  var TDEE_MIN_WEIGH_INS = 5;
  var TDEE_MIN_WEIGHT_SPAN_DAYS = 14;

  function estimateRealTdee() {
    var history = loadHistory();
    var today = new Date();

    // Apports : jours renseignés de la fenêtre (hors aujourd'hui, pas
    // terminé). Un jour à moins de 50 % de sa cible est sans doute un
    // oubli de saisie : on l'écarte pour ne pas fausser la moyenne.
    var kcalSum = 0, logged = 0;
    for (var i = 1; i <= TDEE_WINDOW_DAYS; i++) {
      var r = history[dateKeyFromDate(addDays(today, -i))];
      if (!r || r.entries.length === 0) continue;
      var tot = sumEntries(r.entries).kcal;
      var tg = effectiveTargetsFor(r);
      if (tg && tg.kcal > 0 && tot < tg.kcal * 0.5) continue;
      kcalSum += tot;
      logged++;
    }

    // Poids : pente d'une régression linéaire sur les pesées de la
    // fenêtre (bien moins sensible à l'eau qu'un écart début/fin).
    var startTime = addDays(today, -TDEE_WINDOW_DAYS).getTime();
    var pts = [];
    var weights = loadWeights();
    for (var w = 0; w < weights.length; w++) {
      var t = parseDateKey(weights[w].date).getTime();
      if (t >= startTime) pts.push({ x: t / 86400000, y: weights[w].weight });
    }
    var span = pts.length > 1 ? pts[pts.length - 1].x - pts[0].x : 0;

    var base = { loggedDays: logged, weighIns: pts.length };
    if (logged < TDEE_MIN_LOGGED_DAYS || pts.length < TDEE_MIN_WEIGH_INS || span < TDEE_MIN_WEIGHT_SPAN_DAYS) {
      base.status = "need";
      return base;
    }

    var mx = 0, my = 0;
    for (var a = 0; a < pts.length; a++) { mx += pts[a].x; my += pts[a].y; }
    mx /= pts.length; my /= pts.length;
    var num = 0, den = 0;
    for (var b = 0; b < pts.length; b++) {
      num += (pts[b].x - mx) * (pts[b].y - my);
      den += (pts[b].x - mx) * (pts[b].x - mx);
    }
    var slopePerDay = den > 0 ? num / den : 0;

    var avgIntake = kcalSum / logged;
    var tdee = avgIntake - slopePerDay * KCAL_PER_KG;

    base.avgIntake = round(avgIntake);
    base.weeklyChange = round1(slopePerDay * 7);
    base.tdee = Math.round(tdee / 10) * 10;
    base.status = (tdee < 1200 || tdee > 5500) ? "weird" : "ok";
    return base;
  }

  function renderTdeeCard(profile) {
    var card = $("tdeeCard");
    if (!profile) { card.hidden = true; return; }
    card.hidden = false;

    var est = estimateRealTdee();
    var useBtn = $("tdeeUseBtn");
    var resetBtn = $("tdeeResetBtn");
    var formula = computeTargets(profile).tdeeFormula;
    var using = !!profile.tdeeOverride;
    var text;

    if (est.status === "need") {
      text = "Pour calculer ta vraie dépense, il faut au moins " + TDEE_MIN_LOGGED_DAYS + " jours de journal complet et " +
        TDEE_MIN_WEIGH_INS + " pesées sur 2 semaines (dans les 4 dernières). Pour l'instant : " +
        est.loggedDays + " jour" + (est.loggedDays > 1 ? "s" : "") + " et " + est.weighIns + " pesée" + (est.weighIns > 1 ? "s" : "") + ".";
      useBtn.hidden = true;
    } else if (est.status === "weird") {
      text = "Le calcul donne une valeur incohérente : ton journal est sans doute incomplet sur certains jours. Continue à tout noter, il se corrigera.";
      useBtn.hidden = true;
    } else {
      text = "Sur tes 4 dernières semaines (" + est.loggedDays + " jours renseignés), tu as mangé en moyenne " +
        est.avgIntake.toLocaleString("fr-FR") + " kcal/jour et ton poids a varié de " +
        (est.weeklyChange > 0 ? "+" : "") + fmtNum(est.weeklyChange) + " kg/semaine. " +
        "Ta dépense réelle est donc d'environ " + est.tdee.toLocaleString("fr-FR") + " kcal/jour" +
        (formula ? " (la formule estimait " + formula.toLocaleString("fr-FR") + ")" : "") + ". " +
        "Fiable seulement si tu notes vraiment tout ce que tu manges.";
      useBtn.hidden = using && Math.abs(profile.tdeeOverride - est.tdee) < 50;
      useBtn.textContent = using ? "Mettre à jour avec " + est.tdee.toLocaleString("fr-FR") + " kcal" : "Utiliser ma dépense réelle";
      useBtn.setAttribute("data-tdee", est.tdee);
    }

    if (using) {
      text += " Tes cibles utilisent actuellement ta dépense réelle (" + profile.tdeeOverride.toLocaleString("fr-FR") + " kcal).";
    }
    $("tdeeText").textContent = text;
    resetBtn.hidden = !using;
  }

  function handleTdeeUse() {
    var profile = readJSON(STORAGE_PROFILE);
    var val = parseInt($("tdeeUseBtn").getAttribute("data-tdee"), 10);
    if (!profile || !val) return;
    profile.tdeeOverride = val;
    var targets = applyProfile(profile);
    renderResults(targets, profile);
    showToast("Cibles recalculées avec ta dépense réelle");
  }

  function handleTdeeReset() {
    var profile = readJSON(STORAGE_PROFILE);
    if (!profile) return;
    delete profile.tdeeOverride;
    var targets = applyProfile(profile);
    renderResults(targets, profile);
    showToast("Retour à la formule");
  }

  /* ---------------------------------------------------------
     Profil & objectif (overlay ⚙)
     --------------------------------------------------------- */

  // Calcule et enregistre les cibles d'un profil. La journée en cours
  // prend les nouvelles cibles (elle n'est pas terminée) ; les journées
  // passées gardent les leurs, pour que l'historique reste exact.
  function applyProfile(profile) {
    var targets = computeTargets(profile);
    profile.targets = targets;
    writeJSON(STORAGE_PROFILE, profile);

    var todayRecord = getDayRecord(todayKey());
    if (todayRecord) {
      todayRecord.targets = targetsForDay(profile, todayKey());
      upsertDayRecord(todayRecord);
    }
    return targets;
  }

  function renderResults(targets, profile) {
    $("kcalDaily").textContent = targets.kcal.toLocaleString("fr-FR");
    $("objectiveLabel").textContent = targets.objectiveLabel;

    // Détails recalculés à l'affichage : les profils enregistrés par
    // une ancienne version de l'appli ne les contiennent pas.
    var meta = computeTargets(profile);
    var adj = meta.kcalAdjustPct;
    var adjLabel = adj === 0 ? "sans ajustement" : (adj > 0 ? "+" : "−") + Math.abs(adj) + "\u00a0%";
    $("kcalSource").textContent = (meta.tdeeSource === "real" ? "Ta dépense réelle mesurée (" : (meta.tdeeLean ? "Ta dépense estimée avec ta masse maigre (" : "Ta dépense estimée par formule (")) +
      meta.tdee.toLocaleString("fr-FR") + " kcal), " + adjLabel + ".";

    var macroKeys = ["protein", "fat", "carbs"];
    var html = "";
    for (var i = 0; i < macroKeys.length; i++) {
      var key = macroKeys[i];
      var meta = MACRO_META[key];
      var grams = targets[key];
      var kcal = grams * KCAL_PER_G[key];
      html +=
        '<div class="macro-row">' +
          '<span class="macro-dot" style="background:' + meta.color + '"></span>' +
          '<span class="macro-name">' + meta.label +
            '<span class="macro-sub">' + kcal + ' kcal</span>' +
          '</span>' +
          '<span class="macro-value">' + grams + ' ' + meta.unit + '</span>' +
        '</div>';
    }
    $("macroList").innerHTML = html;

    var periods = [
      { label: "Jour", mult: 1 },
      { label: "Semaine", mult: 7 },
      { label: "Mois", mult: 30 }
    ];
    var periodHtml = "";
    for (var p = 0; p < periods.length; p++) {
      periodHtml +=
        '<div class="period-cell">' +
          '<span class="p-label">' + periods[p].label + '</span>' +
          '<span class="p-value">' + (targets.kcal * periods[p].mult).toLocaleString("fr-FR") + '</span>' +
          '<span class="p-unit">kcal</span>' +
        '</div>';
    }
    $("periodTable").innerHTML = periodHtml;

    $("femaleNote").hidden = profile.sex !== "F";
    $("results").hidden = false;
    renderTdeeCard(profile);
    renderRampBlock(profile);
    renderHealthBlock(profile);
    renderRemindersBlock();
  }

  function rampMinStart(profile) {
    return Math.max(1500, Math.round((profile.targets.kcal - 1000) / 50) * 50);
  }

  function renderRampBlock(profile) {
    var r = profile.ramp || {};
    $("rampEnabled").checked = !!r.enabled;
    $("rampFields").hidden = !r.enabled;
    var suggested = recentAverageIntake(7);
    $("rampStart").value = r.startKcal || (suggested ? Math.max(suggested, rampMinStart(profile)) : "");
    $("rampStep").value = String(r.stepKcal || 300);

    var status = $("rampStatus");
    if (!r.enabled) {
      status.textContent = suggested && suggested < profile.targets.kcal - 400
        ? "Tu as mangé en moyenne " + suggested.toLocaleString("fr-FR") + " kcal ces derniers jours : la montée progressive est conseillée."
        : "";
      return;
    }
    var info = rampInfo(profile, todayKey());
    if (!info) {
      status.textContent = "Montée terminée : tu es à ta cible de " + profile.targets.kcal.toLocaleString("fr-FR") + " kcal.";
      return;
    }
    status.textContent = "Semaine " + info.week + " : " + info.kcal.toLocaleString("fr-FR") + " kcal par jour. Cible de " +
      info.final.toLocaleString("fr-FR") + " kcal atteinte dans " + info.weeksLeft + " semaine" + (info.weeksLeft > 1 ? "s" : "") + ".";
  }

  function saveRampFromForm() {
    var profile = readJSON(STORAGE_PROFILE);
    if (!profile) return;
    var enabled = $("rampEnabled").checked;
    var start = parseInt($("rampStart").value, 10);
    var step = parseInt($("rampStep").value, 10);
    if (RAMP_STEPS.indexOf(step) < 0) step = 300;
    if (enabled && (isNaN(start) || start < 800 || start > 5000)) {
      start = recentAverageIntake(7) || rampMinStart(profile);
    }
    // Un écart de plus de 1000 kcal avec ta dépense n'est pas un bon point de
    // départ : on commence au plus à 1000 kcal sous la cible.
    if (enabled && !isNaN(start)) start = Math.max(start, rampMinStart(profile));
    var prev = profile.ramp || {};
    // Changer le point de départ relance la montée à partir d'aujourd'hui.
    var restart = !prev.enabled || prev.startKcal !== start || prev.stepKcal !== step;
    profile.ramp = {
      enabled: enabled,
      startKcal: isNaN(start) ? (prev.startKcal || 1500) : start,
      stepKcal: step,
      startDate: restart || !prev.startDate ? todayKey() : prev.startDate
    };
    applyProfile(profile);
    renderResults(profile.targets, profile);
  }

  function fillProfileForm(profile) {
    var sexInput = document.getElementById(profile.sex === "F" ? "sexF" : "sexH");
    if (sexInput) sexInput.checked = true;
    $("age").value = profile.age;
    $("weight").value = fmtNum(profile.weight);
    $("height").value = profile.height;
    var guess = guessJobFromActivity(profile.activity);
    $("job").value = JOB_FACTORS.hasOwnProperty(profile.job) ? profile.job : guess.job;
    $("sessions").value = String(typeof profile.sessions === "number" ? profile.sessions : guess.sessions);
    $("objective").value = profile.objective;
    updateActivityHint();
  }

  function updateActivityHint() {
    var hint = $("activityHint");
    if (!hint) return;
    var job = $("job").value;
    var sessions = parseInt($("sessions").value, 10) || 0;
    var factor = activityFromJob(job, sessions);
    hint.textContent = JOB_LABELS[job] + " + " + sessions + " séance" + (sessions > 1 ? "s" : "") +
      " → coefficient d'activité " + fmtNum(factor);
  }

  function openSettings() {
    var profile = readJSON(STORAGE_PROFILE);
    $("welcomeNote").hidden = !!profile;
    $("calcError").hidden = true;
    if (profile) {
      fillProfileForm(profile);
      renderResults(profile.targets, profile);
      $("calcSubmit").textContent = "Recalculer mes objectifs";
    } else {
      $("results").hidden = true;
      $("calcSubmit").textContent = "Calculer mes objectifs";
    }
    $("settingsOverlay").hidden = false;
    $("settingsOverlay").scrollTop = 0;
    document.body.classList.add("no-scroll");
    pushBack(closeSettings);
  }

  function closeSettings() {
    $("settingsOverlay").hidden = true;
    document.body.classList.remove("no-scroll");
    popBack(closeSettings);
    refreshActiveTab();
  }

  function handleCalcSubmit(e) {
    e.preventDefault();

    var sex = document.querySelector('input[name="sex"]:checked').value;
    var age = parseNum($("age").value);
    var weight = parseNum($("weight").value);
    var height = parseNum($("height").value);
    var err = $("calcError");

    var problem = null;
    if (isNaN(age) || age < 14 || age > 90) problem = "Âge invalide (entre 14 et 90 ans).";
    else if (isNaN(weight) || weight < 30 || weight > 250) problem = "Poids invalide (entre 30 et 250 kg, ex : 78,4).";
    else if (isNaN(height) || height < 120 || height > 230) problem = "Taille invalide (entre 120 et 230 cm).";
    if (problem) {
      err.textContent = problem;
      err.hidden = false;
      return;
    }
    err.hidden = true;

    var previous = readJSON(STORAGE_PROFILE);
    var profile = {
      sex: sex,
      age: age,
      weight: round1(weight),
      height: height,
      job: $("job").value,
      sessions: parseInt($("sessions").value, 10) || 0,
      objective: $("objective").value
    };
    profile.activity = activityFromJob(profile.job, profile.sessions);
    // La dépense réelle mesurée reste valable si on change d'objectif.
    if (previous && previous.tdeeOverride) profile.tdeeOverride = previous.tdeeOverride;
    if (previous && previous.ramp) profile.ramp = previous.ramp;
    if (previous && previous.stepsAdjust !== undefined) profile.stepsAdjust = previous.stepsAdjust;
    ["bodyFat", "useBf", "lastReview"].forEach(function (k) {
      if (previous && previous[k] !== undefined && previous.sex === sex) profile[k] = previous[k];
    });
    if (previous && previous.objective === profile.objective && previous.goalBf) profile.goalBf = previous.goalBf;

    var targets = applyProfile(profile);
    $("welcomeNote").hidden = true;
    $("calcSubmit").textContent = "Recalculer mes objectifs";
    renderResults(targets, profile);
    $("results").scrollIntoView({ behavior: "smooth", block: "start" });
  }

  /* ---------------------------------------------------------
     Ajout d'aliment — trois sous-modes partagent le même
     sélecteur : base de données (recherche + autocomplétion),
     scanner (caméra + Open Food Facts) et saisie manuelle.
     --------------------------------------------------------- */

  function setupFoodEntryUI(cfg) {
    var activeIndex = -1;
    var currentMatches = [];
    var lastMatchId = null;

    function added(entry) {
      var qty = entryQtyText(entry);
      showToast("Ajouté : " + entry.name + (qty ? " — " + qty : ""));
      cfg.onAdded();
    }

    /* ---------- Unité : grammes ou portion ---------- */

    function usingPortion(match) {
      return !!(match && match.portion && cfg.unitPortion.checked);
    }

    function usingCooked(match) {
      return !!(match && !usingPortion(match) && cookYield(match) && cfg.cookDone.checked);
    }

    // Quantité saisie convertie en grammes (NaN si invalide).
    function gramsFromInput(match) {
      var qty = parseNum(cfg.gramsInput.value);
      if (isNaN(qty) || qty <= 0) return NaN;
      if (usingPortion(match)) return qty * match.portion.grams;
      return usingCooked(match) ? qty / cookYield(match) : qty;
    }

    function updateUnitUI(match) {
      var portionMode = usingPortion(match);
      cfg.gramsLabel.textContent = portionMode ? "Nombre de portions (" + match.portion.label + ")" : (usingCooked(match) ? "Quantité cuite (g)" : "Quantité (g)");
      cfg.cookRow.hidden = portionMode || !cookYield(match);
      updateTotal(match);
    }

    function updateTotal(match) {
      if (!match) { cfg.totalPreview.hidden = true; return; }
      var grams = gramsFromInput(match);
      if (isNaN(grams)) { cfg.totalPreview.hidden = true; return; }
      cfg.totalPreview.textContent = (usingCooked(match) ? "" : "= ") + (usingPortion(match) ? fmtNum(round1(grams)) + " g · " : (usingCooked(match) ? "≈ " + round(grams) + " g cru · " : "")) + macrosLine(macrosFor(match, grams));
      cfg.totalPreview.hidden = false;
    }

    function onUnitChange() {
      var match = currentExactMatch();
      if (!match) return;
      cfg.gramsInput.value = usingPortion(match) ? "1" : "100";
      updateUnitUI(match);
    }

    cfg.unitPortion.addEventListener("change", onUnitChange);
    cfg.unitGrams.addEventListener("change", onUnitChange);
    cfg.cookRaw.addEventListener("change", function () { updateUnitUI(currentExactMatch()); });
    cfg.cookDone.addEventListener("change", function () { updateUnitUI(currentExactMatch()); });
    cfg.gramsInput.addEventListener("input", function () { updateTotal(currentExactMatch()); });

    /* ---------- Mode "Ma base" (recherche + autocomplétion) ---------- */

    function currentExactMatch() {
      return findFoodByName(loadFoods(), cfg.searchInput.value);
    }

    function updatePreview() {
      var match = currentExactMatch();
      if (!match) {
        cfg.previewEl.hidden = true;
        cfg.noMatchEl.hidden = cfg.searchInput.value.trim() === "" || !cfg.suggestionsEl.hidden;
        cfg.dbSubmitBtn.disabled = true;
        cfg.unitRow.hidden = true;
        cfg.cookRow.hidden = true;
        cfg.totalPreview.hidden = true;
        cfg.gramsLabel.textContent = "Quantité (g)";
        if (lastMatchId !== null) { cfg.unitGrams.checked = true; cfg.gramsInput.value = "100"; }
        lastMatchId = null;
        return;
      }
      // Nouvel aliment choisi : par défaut en portion s'il en a une.
      if (match.id !== lastMatchId) {
        lastMatchId = match.id;
        cfg.cookRaw.checked = true;
        if (match.portion) {
          cfg.unitPortionLabel.textContent = match.portion.label + " (" + fmtNum(match.portion.grams) + " g)";
          cfg.unitPortion.checked = true;
          cfg.gramsInput.value = "1";
        } else {
          cfg.unitGrams.checked = true;
          cfg.gramsInput.value = "100";
        }
      }
      cfg.unitRow.hidden = !match.portion;
      updateUnitUI(match);
      cfg.noMatchEl.hidden = true;
      cfg.previewEl.hidden = false;
      cfg.previewEl.innerHTML =
        '<span class="fp-name">' + escapeHtml(match.name) +
          '<span class="fp-macros">P ' + fmtNum(match.protein) + 'g · L ' + fmtNum(match.fat) + 'g · G ' + fmtNum(match.carbs) + 'g /100g</span>' +
        '</span>' +
        '<span class="fp-kcal">' + match.kcal + ' kcal/100g</span>';
      cfg.dbSubmitBtn.disabled = false;
    }

    function hideSuggestions() {
      cfg.suggestionsEl.hidden = true;
      cfg.suggestionsEl.innerHTML = "";
      activeIndex = -1;
      currentMatches = [];
    }

    function highlightActive() {
      var items = cfg.suggestionsEl.querySelectorAll(".autocomplete-item");
      for (var i = 0; i < items.length; i++) {
        items[i].classList.toggle("active", i === activeIndex);
      }
      if (items[activeIndex]) items[activeIndex].scrollIntoView({ block: "nearest" });
    }

    function selectMatch(food) {
      if (!food || food.action === "info") return;
      if (food.action === "off") { runOffSearch(food.query); return; }
      // Aliment Ciqual ou Open Food Facts : copié dans ta base au premier choix.
      if (food.source) {
        var adopted = adoptFood(food);
        if (adopted) food = adopted;
        if (cfg.onFoodsChanged) cfg.onFoodsChanged();
      }
      cfg.searchInput.value = food.name;
      hideSuggestions();
      updatePreview();
      cfg.gramsInput.focus();
      cfg.gramsInput.select();
    }

    var SOURCE_BADGE = { ciqual: "Ciqual", usuel: "Usuel", off: "Open Food Facts" };

    function showList(items) {
      currentMatches = items;
      if (!items.length) { hideSuggestions(); return; }
      activeIndex = -1;
      var html = "";
      for (var i = 0; i < items.length; i++) {
        var f = items[i];
        if (f.action === "off") {
          html += '<div class="autocomplete-item ai-action" data-index="' + i + '">🔎 ' + escapeHtml(f.label) + '</div>';
          continue;
        }
        if (f.action === "info") {
          html += '<div class="autocomplete-item ai-info">' + escapeHtml(f.label) + '</div>';
          continue;
        }
        var badge = f.source ? '<span class="ai-badge ai-badge-' + f.source + '">' + SOURCE_BADGE[f.source] + '</span>' : '';
        html +=
          '<div class="autocomplete-item" data-index="' + i + '">' +
            escapeHtml(f.name) + badge +
            '<span class="ai-macros">' + f.kcal + ' kcal · P' + fmtNum(f.protein) + ' L' + fmtNum(f.fat) + ' G' + fmtNum(f.carbs) + ' /100g</span>' +
          '</div>';
      }
      cfg.suggestionsEl.innerHTML = html;
      cfg.suggestionsEl.hidden = false;

      var els = cfg.suggestionsEl.querySelectorAll(".autocomplete-item[data-index]");
      for (var j = 0; j < els.length; j++) {
        els[j].addEventListener("mousedown", function (ev) {
          ev.preventDefault();
          var idx = parseInt(ev.currentTarget.getAttribute("data-index"), 10);
          selectMatch(currentMatches[idx]);
        });
      }
    }

    function runOffSearch(query) {
      showList([{ action: "info", label: "Recherche de « " + query + " » sur Open Food Facts…" }]);
      searchOpenFoodFacts(query, function (results, failed) {
        if (cfg.searchInput.value.trim() !== query) return; // l'utilisateur a changé sa recherche
        if (failed) {
          // Hors ligne, ou serveur saturé (Open Food Facts limite les recherches par minute).
          showList([{ action: "info", label: navigator.onLine === false ?
            "Pas de connexion internet : les aliments Ciqual restent disponibles." :
            "Open Food Facts est saturé : réessaie dans une minute, ou scanne le code-barres." }]);
          return;
        }
        if (!results.length) { showList([{ action: "info", label: "Aucun produit trouvé. Essaie le scan du code-barres ou la saisie « Manuel »." }]); return; }
        showList(results);
      });
    }

    function renderSuggestions() {
      var query = cfg.searchInput.value.trim();
      if (!query) { hideSuggestions(); return; }

      // 1) ta base, 2) Ciqual (aliments génériques), 3) Open Food Facts (marques) à la demande.
      var mine = searchFoods(query, MAX_SUGGESTIONS);
      var have = {};
      loadFoods().forEach(function (f) { have[normalizeText(f.name)] = true; });
      var ciq = normalizeText(query).length >= 2 ? searchCiqual(query, Math.max(4, 10 - mine.length), have) : [];
      var items = mine.concat(ciq);
      if (normalizeText(query).length >= 3) {
        items.push({ action: "off", query: query, label: "Chercher « " + query + " » parmi les produits de marque" });
      }
      showList(items);
    }

    cfg.searchInput.addEventListener("input", function () {
      renderSuggestions();
      updatePreview();
    });
    cfg.searchInput.addEventListener("focus", function () {
      if (cfg.searchInput.value.trim() !== "" && !currentExactMatch()) renderSuggestions();
    });
    cfg.searchInput.addEventListener("blur", function () {
      window.setTimeout(function () { hideSuggestions(); updatePreview(); }, 150);
    });
    cfg.searchInput.addEventListener("keydown", function (ev) {
      if (cfg.suggestionsEl.hidden) return;
      if (ev.key === "ArrowDown") {
        ev.preventDefault();
        activeIndex = Math.min(activeIndex + 1, currentMatches.length - 1);
        highlightActive();
      } else if (ev.key === "ArrowUp") {
        ev.preventDefault();
        activeIndex = Math.max(activeIndex - 1, 0);
        highlightActive();
      } else if (ev.key === "Enter") {
        ev.preventDefault();
        selectMatch(currentMatches[activeIndex >= 0 ? activeIndex : 0]);
      } else if (ev.key === "Escape") {
        hideSuggestions();
      }
    });

    cfg.dbForm.addEventListener("submit", function (e) {
      e.preventDefault();
      var match = currentExactMatch();
      if (!match) return;
      var grams = gramsFromInput(match);
      if (isNaN(grams)) { cfg.gramsInput.focus(); return; }

      var m = macrosFor(match, grams);
      var entry = {
        name: match.name,
        kcal: m.kcal,
        protein: m.protein,
        fat: m.fat,
        carbs: m.carbs,
        grams: round1(grams),
        // Valeurs pour 100 g gardées : permettent de modifier la
        // quantité plus tard sans dépendre de la base d'aliments.
        per100: per100Of(match),
        foodId: match.id
      };
      if (usingPortion(match)) {
        entry.portionLabel = match.portion.label;
        entry.portionQty = round1(parseNum(cfg.gramsInput.value));
        entry.portionGrams = match.portion.grams;
      }
      if (usingCooked(match)) entry.cookedGrams = round1(parseNum(cfg.gramsInput.value));
      if (m.fiber !== undefined) entry.fiber = m.fiber;

      var dateKey = cfg.getDateKey();
      if (!dateKey) return;
      if (!cfg.save(dateKey, entry)) return;
      bumpUsage(match.id);
      renderFrequentChips(cfg);

      cfg.dbForm.reset();
      cfg.gramsInput.value = "100";
      cfg.unitGrams.checked = true;
      cfg.unitRow.hidden = true;
      cfg.cookRow.hidden = true;
      cfg.totalPreview.hidden = true;
      cfg.gramsLabel.textContent = "Quantité (g)";
      lastMatchId = null;
      cfg.previewEl.hidden = true;
      cfg.noMatchEl.hidden = true;
      cfg.dbSubmitBtn.disabled = true;
      hideSuggestions();
      cfg.gramsInput.blur();
      added(entry);
    });

    /* ---------- Mode "Manuel" ---------- */

    cfg.manualForm.addEventListener("submit", function (e) {
      e.preventDefault();
      var kcal = parseNum(cfg.manualFields.kcal.value);
      var entry = {
        name: cfg.manualFields.name.value.trim(),
        kcal: isNaN(kcal) ? 0 : round(kcal),
        protein: round1(parseNum(cfg.manualFields.protein.value) || 0),
        fat: round1(parseNum(cfg.manualFields.fat.value) || 0),
        carbs: round1(parseNum(cfg.manualFields.carbs.value) || 0)
      };
      if (!entry.name) { cfg.manualFields.name.focus(); return; }
      if (isNaN(kcal)) { cfg.manualFields.kcal.focus(); return; }

      var dateKey = cfg.getDateKey();
      if (!dateKey) return;

      var photo = cfg.photoCtrl.getPhoto();
      if (photo) entry.photo = photo;

      // Échec = stockage plein (souvent la photo) : writeJSON a déjà
      // prévenu, on garde le formulaire rempli pour réessayer sans photo.
      if (!cfg.save(dateKey, entry)) return;

      cfg.manualForm.reset();
      cfg.photoCtrl.clear();
      added(entry);
    });

    /* ---------- Mode "Scanner" ---------- */

    var scan = cfg.scan;
    var scanPortion = null;

    scan.portionBtn.addEventListener("click", function () {
      if (scanPortion) scan.gramsInput.value = fmtNum(scanPortion.grams);
    });

    function resetScanPanel() {
      scan.statusEl.hidden = true;
      scan.notFoundEl.hidden = true;
      scan.form.hidden = true;
    }

    function populateScanForm(data, barcode, sourceLabel, allowSaveToggle) {
      scan.nameInput.value = data.name;
      scan.kcalInput.value = fmtNum(data.kcal);
      scan.proteinInput.value = fmtNum(data.protein);
      scan.fatInput.value = fmtNum(data.fat);
      scan.carbsInput.value = fmtNum(data.carbs);
      scan.fiberInput.value = typeof data.fiber === "number" ? fmtNum(data.fiber) : "";
      // Portion du fabricant ou de ta base : proposée en un tap, et
      // utilisée comme quantité par défaut (c'est souvent ce qu'on mange).
      scanPortion = data.portion || null;
      scan.gramsInput.value = scanPortion ? fmtNum(scanPortion.grams) : "100";
      scan.portionBtn.hidden = !scanPortion;
      if (scanPortion) scan.portionBtn.textContent = "1 " + scanPortion.label + " = " + fmtNum(scanPortion.grams) + " g";
      scan.form.setAttribute("data-barcode", barcode);
      scan.barcodeLabelEl.textContent = barcode;
      scan.sourceChipEl.textContent = sourceLabel;

      if (allowSaveToggle) {
        scan.saveToDbCheckbox.checked = true;
        scan.saveToDbCheckbox.parentElement.hidden = false;
      } else {
        // Déjà dans la base locale : pas besoin de reproposer la case.
        scan.saveToDbCheckbox.checked = false;
        scan.saveToDbCheckbox.parentElement.hidden = true;
      }

      var looksEmpty = data.kcal === 0 && data.protein === 0 && data.fat === 0 && data.carbs === 0;
      scan.incompleteEl.hidden = !looksEmpty || !allowSaveToggle;

      scan.form.hidden = false;

      // Produit connu : le seul champ à remplir est la quantité, on y
      // place le curseur (sinon le clavier cache les macros à vérifier).
      // Produit nouveau sans nom : on commence par le nom.
      var focusEl = data.name ? scan.gramsInput : scan.nameInput;
      focusEl.focus();
      focusEl.select();
    }

    function handleBarcode(barcode) {
      resetScanPanel();

      // 1) Ta propre base d'abord — instantané, même hors-ligne.
      var localMatch = findFoodByBarcode(loadFoods(), barcode);
      if (localMatch) {
        populateScanForm(localMatch, barcode, "⚡ Ta base", false);
        return;
      }

      // 2) Sinon on interroge Open Food Facts.
      scan.statusEl.hidden = false;
      scan.statusEl.textContent = "Recherche du produit (code " + barcode + ")…";

      lookupOpenFoodFacts(barcode, function (result) {
        scan.statusEl.hidden = true;

        if (!result.found) {
          scan.notFoundEl.hidden = false;
          scan.notFoundEl.setAttribute("data-barcode", result.barcode);
          scan.notFoundMsgEl.textContent = result.networkError ?
            "Impossible de contacter Open Food Facts — vérifie ta connexion internet." :
            "Produit introuvable dans Open Food Facts (code : " + result.barcode + "). Ajoute-le une fois à ta base : il sera reconnu instantanément la prochaine fois, même hors-ligne.";
          return;
        }

        populateScanForm(result, result.barcode, "Open Food Facts", true);
      });
    }

    scan.openBtn.addEventListener("click", function () {
      resetScanPanel();
      openScanner(handleBarcode);
    });

    scan.useManualBtn.addEventListener("click", function () {
      resetScanPanel();
      cfg.modeManual.checked = true;
      showMode("manual");
    });

    scan.createFromNotFoundBtn.addEventListener("click", function () {
      var barcode = scan.notFoundEl.getAttribute("data-barcode") || "";
      scan.notFoundEl.hidden = true;
      populateScanForm({ name: "", kcal: 0, protein: 0, fat: 0, carbs: 0 }, barcode, "Nouveau produit", true);
      scan.kcalInput.value = "";
      scan.proteinInput.value = "";
      scan.fatInput.value = "";
      scan.carbsInput.value = "";
      scan.incompleteEl.hidden = true;
    });

    scan.form.addEventListener("submit", function (e) {
      e.preventDefault();
      var grams = parseNum(scan.gramsInput.value);
      if (isNaN(grams) || grams <= 0) { scan.gramsInput.focus(); return; }
      var name = scan.nameInput.value.trim();
      if (!name) { scan.nameInput.focus(); return; }
      var per100 = {
        kcal: parseNum(scan.kcalInput.value) || 0,
        protein: parseNum(scan.proteinInput.value) || 0,
        fat: parseNum(scan.fatInput.value) || 0,
        carbs: parseNum(scan.carbsInput.value) || 0
      };
      var fiberVal = parseNum(scan.fiberInput.value);
      if (!isNaN(fiberVal) && fiberVal >= 0) per100.fiber = fiberVal;
      var barcodeVal = scan.form.getAttribute("data-barcode") || null;

      var m = macrosFor(per100, grams);
      var entry = {
        name: name,
        kcal: m.kcal,
        protein: m.protein,
        fat: m.fat,
        carbs: m.carbs,
        grams: round1(grams),
        per100: per100,
        barcode: barcodeVal
      };
      if (m.fiber !== undefined) entry.fiber = m.fiber;

      var dateKey = cfg.getDateKey();
      if (!dateKey) return;
      if (!cfg.save(dateKey, entry)) return;

      if (scan.saveToDbCheckbox.checked) {
        var foods = loadFoods();
        var existing = findFoodByName(foods, name);
        if (!existing) {
          createFood({ name: name, kcal: per100.kcal, protein: per100.protein, fat: per100.fat, carbs: per100.carbs, fiber: per100.fiber, barcode: barcodeVal, portion: scanPortion });
        } else if (barcodeVal && !existing.barcode) {
          // Aliment déjà présent par nom mais pas encore lié à ce code-barres.
          updateFoodRecord(existing.id, { name: existing.name, kcal: existing.kcal, protein: existing.protein, fat: existing.fat, carbs: existing.carbs, barcode: barcodeVal });
        }
      }

      resetScanPanel();
      scan.gramsInput.blur();
      added(entry);
    });

    /* ---------- Bascule entre les 3 modes ---------- */

    function showMode(mode) {
      cfg.dbForm.hidden = mode !== "db";
      cfg.scanPanel.hidden = mode !== "scan";
      cfg.manualForm.hidden = mode !== "manual";
      $("restoPanel").hidden = mode !== "resto";
      if (mode === "resto") openResto();
      if (cfg.frequentContainer) cfg.frequentContainer.classList.toggle("is-off", mode !== "db");
      if (mode !== "db") hideSuggestions();
      if (mode !== "scan") resetScanPanel();
    }

    cfg.modeDb.addEventListener("change", function () { showMode("db"); });
    // « Scanner » ouvre la caméra tout de suite : un geste de moins.
    cfg.modeScan.addEventListener("change", function () { showMode("scan"); openScanner(handleBarcode); });
    cfg.modeManual.addEventListener("change", function () { showMode("manual"); });
    $("addModeResto").addEventListener("change", function () { showMode("resto"); });

    renderFrequentChips(cfg);
  }

  /* ---------------------------------------------------------
     Suivi — affiche UNE journée : aujourd'hui par défaut, ou
     n'importe quel jour passé (flèches ‹ › ou depuis
     l'historique). Remplace l'ancien écran "détail d'une journée"
     qui dupliquait tout le formulaire.
     --------------------------------------------------------- */

  // dateKey null = "aujourd'hui" : suit automatiquement le passage
  // à minuit si l'appli reste ouverte.
  var trackState = { dateKey: null };

  function currentDayKey() { return trackState.dateKey || todayKey(); }

  function setTrackDay(key) {
    trackState.dateKey = (!key || key >= todayKey()) ? null : key;
    refreshTracker();
  }

  function dayLabel(key) {
    var today = todayKey();
    if (key === today) return "Aujourd'hui";
    if (key === dateKeyFromDate(addDays(parseDateKey(today), -1))) return "Hier";
    return formatDateLong(key);
  }


  /* ---------------------------------------------------------
     Modifier une entrée du journal (quantité ou valeurs)
     --------------------------------------------------------- */

  var entryEdit = { dateKey: null, id: null, per100: null, portion: null };

  function findEntry(dateKey, id) {
    var r = getDayRecord(dateKey);
    if (!r) return null;
    for (var i = 0; i < r.entries.length; i++) if (r.entries[i].id === id) return r.entries[i];
    return null;
  }

  function entryPortionMode() {
    return !!(entryEdit.portion && $("entryUnitPortion").checked);
  }

  function entryGramsFromInput() {
    var qty = parseNum($("entryQty").value);
    if (isNaN(qty) || qty <= 0) return NaN;
    return entryPortionMode() ? qty * entryEdit.portion.grams : qty;
  }

  function updateEntryPreview() {
    $("entryQtyLabel").textContent = entryPortionMode() ? "Nombre de portions (" + entryEdit.portion.label + ")" : "Quantité (g)";
    var grams = entryGramsFromInput();
    $("entryPreview").textContent = isNaN(grams) ? "" :
      "= " + (entryPortionMode() ? fmtNum(round1(grams)) + " g · " : "") + macrosLine(macrosFor(entryEdit.per100, grams));
  }

  function openEntryEditor(dateKey, id) {
    var e = findEntry(dateKey, id);
    if (!e) return;
    entryEdit.dateKey = dateKey;
    entryEdit.id = id;
    // Valeurs pour 100 g : enregistrées avec l'entrée, ou retrouvées à
    // partir de la quantité pour les entrées d'avant cette version.
    entryEdit.per100 = e.per100 || (e.grams > 0 ? {
      kcal: e.kcal * 100 / e.grams, protein: e.protein * 100 / e.grams,
      fat: e.fat * 100 / e.grams, carbs: e.carbs * 100 / e.grams
    } : null);
    var food = e.foodId ? findFoodById(loadFoods(), e.foodId) : null;
    entryEdit.portion = e.portionGrams ? { label: e.portionLabel, grams: e.portionGrams } : (food && food.portion ? food.portion : null);

    $("entryName").value = e.name;
    $("entryMeal").innerHTML = (e.meal ? "" : '<option value="">Non classé</option>') +
      MEALS.map(function (m) { return '<option value="' + m.id + '">' + m.label + '</option>'; }).join("");
    $("entryMeal").value = e.meal || "";
    $("entryError").hidden = true;
    $("entryQtyBlock").hidden = !entryEdit.per100;
    $("entryMacroBlock").hidden = !!entryEdit.per100;

    if (entryEdit.per100) {
      $("entryUnitRow").hidden = !entryEdit.portion;
      if (entryEdit.portion) $("entryUnitPortionLabel").textContent = entryEdit.portion.label + " (" + fmtNum(entryEdit.portion.grams) + " g)";
      if (entryEdit.portion && e.portionQty) {
        $("entryUnitPortion").checked = true;
        $("entryQty").value = fmtNum(round1(e.portionQty));
      } else {
        $("entryUnitGrams").checked = true;
        $("entryQty").value = fmtNum(round1(e.grams));
      }
      updateEntryPreview();
    } else {
      $("entryKcal").value = fmtNum(round(e.kcal));
      $("entryProtein").value = fmtNum(round1(e.protein));
      $("entryFat").value = fmtNum(round1(e.fat));
      $("entryCarbs").value = fmtNum(round1(e.carbs));
    }

    $("entrySheet").hidden = false;
    document.body.classList.add("no-scroll");
    pushBack(closeEntryEditor);
  }

  function closeEntryEditor() {
    $("entrySheet").hidden = true;
    document.body.classList.remove("no-scroll");
    popBack(closeEntryEditor);
  }

  function onEntryUnitChange() {
    // Garde la même quantité réelle en changeant d'unité.
    var wasPortion = !entryPortionMode();
    var qty = parseNum($("entryQty").value);
    if (!isNaN(qty) && entryEdit.portion) {
      $("entryQty").value = fmtNum(round1(wasPortion ? qty * entryEdit.portion.grams : qty / entryEdit.portion.grams));
    }
    updateEntryPreview();
  }

  function handleEntrySave(ev) {
    ev.preventDefault();
    var err = $("entryError");
    var name = $("entryName").value.trim();
    if (!name) { err.textContent = "Le nom ne peut pas être vide."; err.hidden = false; return; }

    var key = entryEdit.dateKey, id = entryEdit.id;
    var mealValue = $("entryMeal").value;
    var updated;
    if (entryEdit.per100) {
      var grams = entryGramsFromInput();
      if (isNaN(grams)) { err.textContent = "Quantité invalide (ex : 150 ou 1,5)."; err.hidden = false; return; }
      var m = macrosFor(entryEdit.per100, grams);
      updated = { name: name, kcal: m.kcal, protein: m.protein, fat: m.fat, carbs: m.carbs, grams: round1(grams), per100: entryEdit.per100 };
      if (m.fiber !== undefined) updated.fiber = m.fiber;
      if (entryPortionMode()) {
        updated.portionLabel = entryEdit.portion.label;
        updated.portionQty = round1(parseNum($("entryQty").value));
        updated.portionGrams = entryEdit.portion.grams;
      }
    } else {
      var kcal = parseNum($("entryKcal").value);
      if (isNaN(kcal) || kcal < 0) { err.textContent = "Calories invalides."; err.hidden = false; return; }
      updated = {
        name: name, kcal: round(kcal),
        protein: round1(parseNum($("entryProtein").value) || 0),
        fat: round1(parseNum($("entryFat").value) || 0),
        carbs: round1(parseNum($("entryCarbs").value) || 0)
      };
    }

    closeEntryEditor();
    withUndo([STORAGE_HISTORY], "Aliment modifié", function () {
      var history = loadHistory();
      var r = history[key];
      if (!r) return;
      for (var i = 0; i < r.entries.length; i++) {
        var old = r.entries[i];
        if (old.id !== id) continue;
        // On garde l'identité de l'entrée (photo, lien vers la base…).
        updated.id = old.id;
        if (old.photo) updated.photo = old.photo;
        if (old.resto) updated.resto = true;
        if (old.foodId) updated.foodId = old.foodId;
        if (old.barcode) updated.barcode = old.barcode;
        if (mealValue) updated.meal = mealValue;
        if (updated.fiber === undefined && old.fiber !== undefined && !old.per100) updated.fiber = old.fiber;
        if (old.cookedGrams && updated.grams === old.grams) updated.cookedGrams = old.cookedGrams;
        r.entries[i] = updated;
      }
      saveHistory(history);
    }, refreshTracker);
  }

  function handleEntryDelete() {
    var key = entryEdit.dateKey, id = entryEdit.id;
    closeEntryEditor();
    withUndo([STORAGE_HISTORY], "Aliment supprimé", function () { removeFoodFromDay(key, id); }, refreshTracker);
  }

  // Jour précédent qui a un journal (pour "Copier la veille").
  function previousDayWithEntries(key) {
    var history = loadHistory();
    var prevKey = dateKeyFromDate(addDays(parseDateKey(key), -1));
    var r = history[prevKey];
    return (r && r.entries.length > 0) ? r : null;
  }

  function refreshTracker() {
    var profile = readJSON(STORAGE_PROFILE);
    if (!profile) {
      $("noProfile").hidden = false;
      $("fabAdd").hidden = true;
      $("trackerContent").hidden = true;
      return;
    }
    $("noProfile").hidden = true;
    $("fabAdd").hidden = activeTab !== "track";
    $("trackerContent").hidden = false;

    var key = currentDayKey();
    var isToday = key === todayKey();
    // Aujourd'hui : la journée est créée tout de suite. Jour passé :
    // seulement au premier ajout (pas de journées vides parasites).
    var record = isToday ? ensureDayRecord(key) : getDayRecord(key);
    var view = record || { date: key, entries: [], targets: profile.targets };
    var totals = sumEntries(view.entries);

    $("trackDate").textContent = dayLabel(key);
    $("dayToday").hidden = isToday;
    $("dayNext").disabled = isToday;

    var dayTargets = effectiveTargetsFor(view);
    $("gaugesGrid").innerHTML = todayGaugesHtml(totals, dayTargets, dayFiber(view.entries));
    $("dayTypeHint").textContent = view.dayType === "training" ? "Entraînement : +15 % de glucides." : (view.dayType === "rest" ? "Repos : −15 % de glucides." : "");
    renderSummary(view, totals, dayTargets, isToday);
    renderCreatine(view);
    if (isToday) pushNativeSummary(view, totals, dayTargets);
    renderMeals(key, view.entries);
    renderReview(profile, isToday);

    var hasEntries = view.entries.length > 0;
    $("resetDay").hidden = !hasEntries;
    $("saveAsFavorite").hidden = !hasEntries || !isToday;

    var prev = hasEntries ? null : previousDayWithEntries(key);
    var copyBtn = $("copyPrevDay");
    copyBtn.hidden = !prev;
    if (prev) {
      copyBtn.textContent = "↺ Copier le journal " + (isToday ? "d'hier" : "de la veille") + " (" + prev.entries.length + " aliment" + (prev.entries.length > 1 ? "s" : "") + ")";
    }

    var dtVal = view.dayType || "neutral";
    var dtId = dtVal === "rest" ? "dayTypeRest" : (dtVal === "training" ? "dayTypeTraining" : "dayTypeNeutral");
    $(dtId).checked = true;

    refreshHydrationUI(view, profile);
    renderFavoritesQuickAdd();
  }

  /* ---------------------------------------------------------
     Résumé du jour + « Il te manque… »
     Une phrase claire en haut, puis des aliments de TA base (les plus
     utilisés d'abord) avec la quantité qui comble le manque.
     --------------------------------------------------------- */

  var suggestState = { items: [] };

  function niceGrams(g, food) {
    if (food.portion && food.portion.grams > 0) {
      var qty = Math.max(1, Math.round(g / food.portion.grams));
      return { grams: round1(qty * food.portion.grams), portionQty: qty };
    }
    var step = g >= 100 ? 25 : 10;
    return { grams: Math.max(step, Math.round(g / step) * step), portionQty: null };
  }

  function qtyLabel(food, q) {
    if (q.portionQty) return pieceText(q.portionQty, food.portion.label);
    return fmtNum(q.grams) + " g";
  }

  // Quantité raisonnable pour UN ajout (pas 7 œufs ou 300 g de riz d'un coup).
  function mealCap(f) {
    if (isSupplement(f.name)) return 40;
    if (/(^|[^a-z])(oeuf|œuf)/i.test(f.name)) return 180;
    if (f.fat >= 50) return 30;
    if (f.kcal >= 300) return 150;
    return f.kcal < 80 ? 300 : 250;
  }

  // Aliments pour combler les protéines (puis les calories) qui manquent.
  function buildSuggestions(left) {
    var foods = loadFoods();
    var usage = loadUsage();
    var recent = {};
    averageDailyFoods().items.forEach(function (it) { recent[it.id] = true; });
    var swaps = loadSwaps();
    foods = foods.filter(function (f) { return !swaps.hasOwnProperty(f.id) && (!isSupplement(f.name) || usage[f.id] || recent[f.id]); });
    var out = [];

    function rank(list, scoreFn) {
      return list.slice().sort(function (a, b) { return scoreFn(b) - scoreFn(a); });
    }

    if (left.protein >= 15) {
      // Aliments « protéinés » : au moins 30 % des calories viennent des protéines.
      var lean = foods.filter(function (f) {
        return f.kcal > 0 && f.protein >= 8 && (f.protein * KCAL_PER_G.protein) / f.kcal >= 0.3;
      });
      lean = rank(lean, function (f) { return (recent[f.id] ? 20 : 0) + (usage[f.id] || 0) * 3 + f.protein / 10; });
      var goal = Math.min(left.protein, 45);
      for (var i = 0; i < lean.length && out.length < 3; i++) {
        var f = lean[i];
        var g = Math.min(goal / f.protein * 100, mealCap(f));
        if (left.kcal > 0) g = Math.min(g, left.kcal / f.kcal * 100);
        if (g < 30) continue;
        var q = niceGrams(g, f);
        out.push({ food: f, q: q, m: macrosFor(f, q.grams), why: "protéines" });
      }
    } else if (left.kcal >= 250) {
      // Protéines atteintes : on complète avec ce que tu manges d'habitude.
      var energy = foods.filter(function (f) { return f.kcal >= 80 && (usage[f.id] || 0) > 0; });
      if (energy.length < 2) energy = foods.filter(function (f) { return f.kcal >= 80; });
      energy = rank(energy, function (f) { return (recent[f.id] ? 20 : 0) + (usage[f.id] || 0) * 3 + (f.carbs > f.fat ? 1 : 0); });
      for (var j = 0; j < energy.length && out.length < 3; j++) {
        var e = energy[j];
        var ge = Math.min(left.kcal / e.kcal * 100, mealCap(e));
        if (ge < 20) continue;
        var qe = niceGrams(ge, e);
        out.push({ food: e, q: qe, m: macrosFor(e, qe.grams), why: "calories" });
      }
    }
    return out;
  }

  function renderSummary(view, totals, targets, isToday) {
    var left = {
      kcal: round(targets.kcal - totals.kcal),
      protein: round(targets.protein - totals.protein)
    };
    var head = $("summaryHeadline");
    var detail = $("summaryDetail");
    var list = $("suggestList");
    suggestState.items = [];
    list.innerHTML = "";
    $("suggestWrap").hidden = true;

    var profile = readJSON(STORAGE_PROFILE);
    var info = profile ? rampInfo(profile, view.date) : null;
    var notes = [];
    if (info) notes.push("Palier semaine " + info.week + " de ta montée progressive (cible finale " + info.final.toLocaleString("fr-FR") + " kcal).");
    if (view.stepsBonus) notes.push("+" + view.stepsBonus + " kcal : tu as marché plus que d'habitude (" + (view.steps || 0).toLocaleString("fr-FR") + " pas).");

    if (!isToday) {
      var pct = targets.kcal > 0 ? round(totals.kcal / targets.kcal * 100) : 0;
      head.textContent = round(totals.kcal).toLocaleString("fr-FR") + " kcal et " + round(totals.protein) + " g de protéines ce jour-là.";
      notes.unshift(pct + " % de la cible de calories.");
      detail.textContent = notes.join(" ");
      return;
    }

    if (left.protein <= 5 && Math.abs(left.kcal) <= targets.kcal * 0.1) {
      head.textContent = "Objectifs du jour atteints, bravo !";
    } else if (left.kcal < 0) {
      head.textContent = "Tu es " + (-left.kcal) + " kcal au-dessus de ta cible" +
        (left.protein > 5 ? ", mais il manque encore " + left.protein + " g de protéines." : ".");
    } else {
      head.textContent = "Il te reste " + left.kcal.toLocaleString("fr-FR") + " kcal" +
        (left.protein > 5 ? " et " + left.protein + " g de protéines." : ". Protéines : c'est bon ✓");
    }

    var sugg = buildSuggestions(left);
    $("suggestWrap").hidden = !sugg.length;
    if (sugg.length) $("suggestTitle").textContent = sugg[0].why === "protéines" ? "Idées pour tes protéines" : "Idées pour tes calories";
    detail.textContent = notes.join(" ");
    suggestState.items = sugg;

    var html = "";
    for (var i = 0; i < sugg.length; i++) {
      var s = sugg[i];
      html +=
        '<li class="suggest-item">' +
          '<span class="suggest-name">' + escapeHtml(s.food.name) +
            '<span class="suggest-macros">' + escapeHtml(qtyLabel(s.food, s.q)) + ' · ' + round(s.m.protein) + ' g prot. · ' + round(s.m.kcal) + ' kcal</span>' +
          '</span>' +
          '<button type="button" class="chip-btn" data-sugg="' + i + '" aria-label="Ajouter ' + escapeHtml(s.food.name) + '">+ Ajouter</button>' +
        '</li>';
    }
    list.innerHTML = html;
    var btns = list.querySelectorAll("[data-sugg]");
    for (var k = 0; k < btns.length; k++) {
      btns[k].addEventListener("click", function (ev) {
        addSuggestion(suggestState.items[parseInt(ev.currentTarget.getAttribute("data-sugg"), 10)]);
      });
    }
  }

  function addSuggestion(s) {
    if (!s) return;
    var key = currentDayKey();
    if (!ensureDayRecord(key)) return;
    var f = s.food;
    var entry = {
      name: f.name, kcal: s.m.kcal, protein: s.m.protein, fat: s.m.fat, carbs: s.m.carbs,
      grams: s.q.grams,
      per100: per100Of(f),
      foodId: f.id,
      meal: defaultMeal()
    };
    if (s.m.fiber !== undefined) entry.fiber = s.m.fiber;
    if (s.q.portionQty) {
      entry.portionLabel = f.portion.label;
      entry.portionQty = s.q.portionQty;
      entry.portionGrams = f.portion.grams;
    }
    var before = readJSON(STORAGE_HISTORY);
    if (!addFoodToDay(key, entry)) return;
    bumpUsage(f.id);
    refreshTracker();
    showToast("Ajouté : " + f.name + " — " + qtyLabel(f, s.q), function () {
      writeJSON(STORAGE_HISTORY, before);
      refreshTracker();
    });
  }

  /* ---------------------------------------------------------
     Créatine : une case par jour (3 à 5 g, n'importe quand).
     --------------------------------------------------------- */

  function renderCreatine(view) {
    var history = loadHistory();
    var count = 0;
    for (var i = 0; i < 7; i++) {
      var k = dateKeyFromDate(addDays(parseDateKey(view.date), -i));
      var r = k === view.date ? view : history[k];
      if (r && r.creatine) count++;
    }
    var btn = $("creatineBtn");
    btn.textContent = view.creatine ? "Prise ✓" : "Je l'ai prise";
    btn.className = view.creatine ? "btn-ghost creatine-btn creatine-done" : "btn-primary creatine-btn";
    $("creatineWeek").textContent = count + " / 7 jours · 3 à 5 g par jour";
  }

  function toggleCreatine() {
    var key = currentDayKey();
    if (!ensureDayRecord(key)) return;
    var history = loadHistory();
    var rec = history[key];
    rec.creatine = !rec.creatine;
    if (!rec.creatine) delete rec.creatine;
    saveHistory(history);
    refreshTracker();
  }

  function handleResetDay() {
    var key = currentDayKey();
    withUndo([STORAGE_HISTORY], "Journal vidé", function () {
      var history = loadHistory();
      if (history[key]) {
        history[key].entries = [];
        saveHistory(history);
      }
    }, refreshTracker);
  }

  function handleCopyPrevDay() {
    var key = currentDayKey();
    var prev = previousDayWithEntries(key);
    if (!prev) return;
    withUndo([STORAGE_HISTORY], prev.entries.length + " aliment" + (prev.entries.length > 1 ? "s copiés" : " copié"), function () {
      if (!ensureDayRecord(key)) return;
      for (var i = 0; i < prev.entries.length; i++) {
        var src = prev.entries[i];
        // Photos non copiées : elles pèsent lourd dans le stockage.
        addFoodToDay(key, copyEntryFields(src));
      }
    }, refreshTracker);
  }

  /* ---------------------------------------------------------
     Historique + Bilans
     --------------------------------------------------------- */

  var historyState = {
    mode: "list",
    calendarCursor: new Date()
  };

  function daysWithEntries(history) {
    return Object.keys(history).filter(function (k) { return history[k].entries.length > 0; });
  }

  function refreshHistory() {
    var history = loadHistory();
    var hasData = daysWithEntries(history).length > 0;
    var mode = historyState.mode;

    $("historyEmpty").hidden = hasData;
    $("historyListView").hidden = !hasData || mode !== "list";
    $("historyCalendarView").hidden = mode !== "calendar";
    $("statsContent").hidden = !hasData || mode !== "stats";

    if (mode === "list" && hasData) renderHistoryList(history);
    if (mode === "calendar") renderHistoryCalendar(history);
    if (mode === "stats" && hasData) refreshStats();
  }

  function openDayInTracker(key) {
    setTrackDay(key);
    switchTab("track");
  }

  function renderHistoryList(history) {
    var keys = daysWithEntries(history);
    keys.sort();
    keys.reverse();

    var html = "";
    for (var i = 0; i < keys.length; i++) {
      var record = history[keys[i]];
      var totals = sumEntries(record.entries);
      var status = dayStatus(record);
      var target = effectiveTargetsFor(record);

      html +=
        '<li>' +
          '<button type="button" class="history-row" data-date="' + escapeHtml(record.date) + '">' +
            '<span class="status-dot st-' + status + '"></span>' +
            '<span class="h-date">' + dayLabel(record.date) +
              '<span class="h-sub">' + record.entries.length + ' aliment' + (record.entries.length > 1 ? 's' : '') +
                ' · P ' + round(totals.protein) + ' g' + (status === "progress" ? ' · en cours' : '') +
              '</span>' +
            '</span>' +
            '<span class="h-kcal"><b>' + round(totals.kcal).toLocaleString("fr-FR") + '</b> / ' + round(target.kcal).toLocaleString("fr-FR") + ' kcal</span>' +
          '</button>' +
        '</li>';
    }
    $("historyList").innerHTML = html;

    var rows = $("historyList").querySelectorAll(".history-row");
    for (var j = 0; j < rows.length; j++) {
      rows[j].addEventListener("click", function (ev) {
        openDayInTracker(ev.currentTarget.getAttribute("data-date"));
      });
    }
  }

  function renderHistoryCalendar(history) {
    var cursor = historyState.calendarCursor;
    var year = cursor.getFullYear();
    var month = cursor.getMonth();

    var monthLabel = cursor.toLocaleDateString("fr-FR", { month: "long", year: "numeric" });
    $("calLabel").textContent = monthLabel.charAt(0).toUpperCase() + monthLabel.slice(1);

    var firstWeekday = (new Date(year, month, 1).getDay() + 6) % 7;
    var daysInMonth = new Date(year, month + 1, 0).getDate();
    var today = todayKey();

    var html = "";
    for (var i = 0; i < firstWeekday; i++) {
      html += '<div class="cal-cell cal-empty"></div>';
    }

    for (var day = 1; day <= daysInMonth; day++) {
      var key = dateKeyFromDate(new Date(year, month, day));
      var record = history[key];
      var hasData = !!(record && record.entries.length > 0);
      var status = hasData ? dayStatus(record) : "none";
      var isFuture = key > today;
      var classes = "cal-cell st-" + status + (hasData ? " has-data" : "") + (key === today ? " is-today" : "");
      // Un jour passé sans données reste cliquable : on peut le remplir après coup.
      html += '<button type="button" class="' + classes + '" data-date="' + key + '"' + (isFuture ? " disabled" : "") + '>' + day + '</button>';
    }
    $("calendarGrid").innerHTML = html;

    $("calNext").disabled = year > new Date().getFullYear() || (year === new Date().getFullYear() && month >= new Date().getMonth());

    var cells = $("calendarGrid").querySelectorAll("button.cal-cell:not([disabled])");
    for (var c = 0; c < cells.length; c++) {
      cells[c].addEventListener("click", function (ev) {
        openDayInTracker(ev.currentTarget.getAttribute("data-date"));
      });
    }
  }

  function computePeriodStats(nDays) {
    var history = loadHistory();
    var today = new Date();
    var recordsWithData = [];
    var successCount = 0;

    // Aujourd'hui n'est pas fini : il ferait baisser les moyennes.
    for (var i = 1; i <= nDays; i++) {
      var record = history[dateKeyFromDate(addDays(today, -i))];
      if (record && record.entries.length > 0) {
        recordsWithData.push(record);
        if (dayStatus(record) === "green") successCount++;
      }
    }

    var daysLogged = recordsWithData.length;
    var stats = {
      daysLogged: daysLogged,
      totalDays: nDays,
      successCount: successCount,
      regularityPct: nDays > 0 ? round((successCount / nDays) * 100) : 0
    };
    if (daysLogged === 0) return stats;

    var sumConsumed = { kcal: 0, protein: 0, fat: 0, carbs: 0 };
    var sumTarget = { kcal: 0, protein: 0, fat: 0, carbs: 0 };
    var macroKeys = ["kcal", "protein", "fat", "carbs"];

    for (var j = 0; j < recordsWithData.length; j++) {
      var t = sumEntries(recordsWithData[j].entries);
      var tg = effectiveTargetsFor(recordsWithData[j]);
      for (var m = 0; m < macroKeys.length; m++) {
        sumConsumed[macroKeys[m]] += t[macroKeys[m]];
        sumTarget[macroKeys[m]] += tg[macroKeys[m]];
      }
    }

    stats.avgConsumed = {};
    stats.avgTarget = {};
    for (var k = 0; k < macroKeys.length; k++) {
      stats.avgConsumed[macroKeys[k]] = sumConsumed[macroKeys[k]] / daysLogged;
      stats.avgTarget[macroKeys[k]] = sumTarget[macroKeys[k]] / daysLogged;
    }
    stats.totalConsumed = sumConsumed;
    stats.totalTarget = sumTarget;
    return stats;
  }

  function regularityChipClass(pct) {
    if (pct >= 80) return "chip";
    if (pct >= 50) return "chip chip-amber";
    return "chip chip-red";
  }

  function renderStatsBlock(prefix, stats) {
    $(prefix + "DaysLogged").textContent = stats.daysLogged + " / " + stats.totalDays + " jours renseignés";

    var chip = $(prefix + "Regularity");
    chip.className = regularityChipClass(stats.regularityPct);
    chip.textContent = stats.successCount + " j. dans la cible";

    if (stats.daysLogged === 0) {
      $(prefix + "Gauges").innerHTML = "";
      $(prefix + "Totals").innerHTML = '<p class="note">Aucune donnée sur cette période pour le moment.</p>';
      return;
    }

    $(prefix + "Gauges").innerHTML = gaugesHtml(stats.avgConsumed, stats.avgTarget, true);

    // La cible totale ne compte que les jours renseignés : comparer ce
    // qui a été mangé sur 4 jours à une cible de 7 jours fausserait tout.
    var balance = round(stats.totalConsumed.kcal - stats.totalTarget.kcal);
    var cells = [
      { label: "Moy. kcal / jour", value: round(stats.avgConsumed.kcal).toLocaleString("fr-FR") + " kcal" },
      { label: "Moy. protéines / jour", value: round(stats.avgConsumed.protein) + " g" },
      { label: "Écart cumulé à la cible", value: (balance > 0 ? "+" : "") + balance.toLocaleString("fr-FR") + " kcal" },
      { label: "Régularité", value: stats.regularityPct + "\u00a0% des jours" }
    ];
    var html = "";
    for (var i = 0; i < cells.length; i++) {
      html +=
        '<div class="stat-total-cell">' +
          '<span class="st-label">' + cells[i].label + '</span>' +
          '<span class="st-value">' + cells[i].value + '</span>' +
        '</div>';
    }
    $(prefix + "Totals").innerHTML = html;
  }

  function refreshStats() {
    renderStatsBlock("week", computePeriodStats(7));
    renderStatsBlock("month", computePeriodStats(30));
  }

  /* ---------------------------------------------------------
     Aliments — gestion de la base (onglet "Aliments")
     --------------------------------------------------------- */

  var foodsEditState = { editingId: null };

  function refreshFoodsPanel() {
    var filterText = $("foodsFilter").value.trim();
    var usage = loadUsage();
    var foods = loadFoods().slice();
    foods.sort(function (a, b) {
      var ua = usage[a.id] || 0, ub = usage[b.id] || 0;
      if (ub !== ua) return ub - ua;
      return a.name.localeCompare(b.name, "fr");
    });

    if (filterText) {
      foods = foods.filter(function (f) { return matchesQuery(f.name, filterText); });
    }

    $("foodsDbEmpty").hidden = foods.length > 0;

    var html = "";
    for (var i = 0; i < foods.length; i++) {
      var f = foods[i];
      var barcodeTag = (f.portion ? ' · 1 ' + escapeHtml(f.portion.label) + ' = ' + fmtNum(f.portion.grams) + ' g' : '') + (f.barcode ? ' · 📷' : '');
      html +=
        '<li class="food-db-row">' + foodIconHtml(f.name) +
          '<div class="fdb-info">' +
            '<span class="fdb-name">' + escapeHtml(f.name) + '</span>' +
            '<span class="fdb-macros">' + f.kcal + ' kcal · P' + fmtNum(f.protein) + ' L' + fmtNum(f.fat) + ' G' + fmtNum(f.carbs) + ' /100g' + barcodeTag + '</span>' +
          '</div>' +
          '<div class="fdb-actions">' +
            '<button type="button" class="icon-btn" data-edit="' + escapeHtml(f.id) + '" aria-label="Modifier ' + escapeHtml(f.name) + '">✎</button>' +
            '<button type="button" class="icon-btn icon-danger" data-delete="' + escapeHtml(f.id) + '" aria-label="Supprimer ' + escapeHtml(f.name) + '">×</button>' +
          '</div>' +
        '</li>';
    }
    $("foodsDbList").innerHTML = html;

    var editBtns = $("foodsDbList").querySelectorAll("[data-edit]");
    for (var j = 0; j < editBtns.length; j++) {
      editBtns[j].addEventListener("click", function (ev) {
        openFoodEditForm(ev.currentTarget.getAttribute("data-edit"));
      });
    }
    var delBtns = $("foodsDbList").querySelectorAll("[data-delete]");
    for (var k = 0; k < delBtns.length; k++) {
      delBtns[k].addEventListener("click", function (ev) {
        var id = ev.currentTarget.getAttribute("data-delete");
        // Les entrées déjà enregistrées dans le journal ne sont pas touchées.
        withUndo([STORAGE_FOODS, STORAGE_USAGE], "Aliment retiré de ta base", function () { deleteFoodRecord(id); }, refreshFoodsPanel);
      });
    }
  }

  function openFoodEditForm(id) {
    var form = $("foodEditForm");
    if (id) {
      var food = findFoodById(loadFoods(), id);
      if (!food) return;
      foodsEditState.editingId = id;
      $("foodEditTitle").textContent = "Modifier l'aliment";
      $("editFoodName").value = food.name;
      $("editFoodKcal").value = fmtNum(food.kcal);
      $("editFoodProtein").value = fmtNum(food.protein);
      $("editFoodFat").value = fmtNum(food.fat);
      $("editFoodCarbs").value = fmtNum(food.carbs);
      $("editFoodFiber").value = typeof food.fiber === "number" ? fmtNum(food.fiber) : "";
      $("editFoodPortionLabel").value = food.portion ? food.portion.label : "";
      $("editFoodPortionGrams").value = food.portion ? fmtNum(food.portion.grams) : "";
    } else {
      foodsEditState.editingId = null;
      $("foodEditTitle").textContent = "Nouvel aliment";
      form.reset();
    }
    $("foodEditError").hidden = true;
    form.hidden = false;
    form.scrollIntoView({ behavior: "smooth", block: "start" });
  }

  function closeFoodEditForm() {
    foodsEditState.editingId = null;
    $("foodEditForm").hidden = true;
    $("foodEditForm").reset();
  }

  function handleFoodEditSubmit(e) {
    e.preventDefault();
    var data = {
      name: $("editFoodName").value.trim(),
      kcal: round(parseNum($("editFoodKcal").value) || 0),
      protein: round1(parseNum($("editFoodProtein").value) || 0),
      fat: round1(parseNum($("editFoodFat").value) || 0),
      carbs: round1(parseNum($("editFoodCarbs").value) || 0)
    };
    if (!data.name) return;
    var fiber = parseNum($("editFoodFiber").value);
    data.fiber = isNaN(fiber) || fiber < 0 || fiber > 100 ? null : round1(fiber);

    // Portion facultative : les deux champs, ou aucun.
    var pLabel = $("editFoodPortionLabel").value.trim();
    var pGramsRaw = $("editFoodPortionGrams").value.trim();
    var pGrams = parseNum(pGramsRaw);
    var err = $("foodEditError");
    if ((pLabel && !pGramsRaw) || (!pLabel && pGramsRaw)) {
      err.textContent = "Pour une portion, remplis son nom ET son poids (ou laisse les deux vides).";
      err.hidden = false;
      return;
    }
    if (pLabel && (isNaN(pGrams) || pGrams <= 0 || pGrams > 5000)) {
      err.textContent = "Poids de portion invalide (ex : 50).";
      err.hidden = false;
      return;
    }
    err.hidden = true;
    data.portion = pLabel ? { label: pLabel.slice(0, 30), grams: round1(pGrams) } : null;

    var wasEditing = !!foodsEditState.editingId;
    if (wasEditing) updateFoodRecord(foodsEditState.editingId, data);
    else createFood(data);

    closeFoodEditForm();
    refreshFoodsPanel();
    showToast(wasEditing ? "Aliment modifié" : "« " + data.name + " » ajouté à ta base");
  }

  /* ---------------------------------------------------------
     Liste de courses (3 jours, 1 semaine, 2 semaines ou 1 mois)
     Partie de ce que tu manges vraiment (journal des 14 derniers
     jours) : quantité moyenne par jour de chaque aliment, puis mise
     à l'échelle de tes cibles des prochains jours (montée progressive
     comprise). Les aliments protéinés sont ajustés pour atteindre tes
     protéines, les autres pour compléter les calories. Pas de recettes,
     pas de repas imposés : seulement tes aliments.
     --------------------------------------------------------- */

  var STORAGE_SHOP_CHECKED = "nl_shop_checked_v1";
  var STORAGE_SHOP_CUSTOM = "nl_shop_custom_v1";
  var SHOP_WINDOW_DAYS = 14;
  var SHOP_MIN_DAYS = 3;
  var STORAGE_SHOP_DAYS = "nl_shop_days_v1"; // durée choisie
  var SHOP_PERIODS = { 3: "3 jours", 7: "1 semaine", 14: "2 semaines", 30: "1 mois" };
  var shopState = { days: 7, list: null };

  // Produits frais : sur plus d'une semaine, on ne les achète pas d'un coup.
  function freshHint(it, cat, daily, days) {
    var n = normalizeText(it.name);
    if (days <= 7 || /surgele|appertis|boite|conserve|\bsec(he)?s?\b|poudre|lyophilis|compote|jus/.test(n)) return "";
    var perWeek = daily * 7;
    var week = perWeek >= 1000 ? fmtNum(Math.round(perWeek / 100) / 10) + " kg" : Math.max(50, Math.round(perWeek / 50) * 50) + " g";
    var r = pieceRule(it.name), c = r && it.portion ? Math.max(1, Math.round(perWeek / it.portion.grams)) : 0;
    if (c && r.label !== "pomme de terre") week = pieceText(c, r.label);
    if (cat === "Fruits & légumes" && c && isFruit(it.name)) return "Frais : " + week + " par semaine";
    if (/poulet|dinde|volaille|canard|boeuf|steak|veau|porc|agneau|saumon|cabillaud|colin|merlu|truite|poisson|viande/.test(n)) return "Frais : à congeler, ou " + week + " par semaine";
    if (cat === "Fruits & légumes") return "Frais : " + week + " par semaine, ou surgelé";
    if (/\bpain\b/.test(n)) return "À congeler, ou " + week + " par semaine";
    if (/fromage blanc|yaourt|skyr|petit suisse|faisselle/.test(n)) return "Regarde la date : environ " + week + " par semaine";
    return "";
  }

  // Liste de départ quand le journal est encore trop court (grammes par jour).
  var SHOP_STARTER = [
    { id: "d-boeufhache", g: 200 }, { id: "d-poulet", g: 150 }, { id: "d-fromageblanc", g: 400 },
    { id: "d-oeuf", g: 100 }, { id: "d-riz", g: 200 }, { id: "d-avoine", g: 60 },
    { id: "d-banane", g: 120 }, { id: "d-huileolive", g: 20 }, { id: "d-brocoli", g: 250 }
  ];

  // Poudres et compléments : proposés seulement si tu en utilises déjà.
  function isSupplement(name) {
    return /whey|prot[ée]ine en poudre|poudre|isolat|cas[ée]ine/i.test(name);
  }

  // Quantité maximale raisonnable par jour pour un seul aliment.
  function dailyCap(p, name) {
    if (isSupplement(name)) return 60;
    if (p.fat >= 50) return 40;
    if (isProteinFood(p)) return p.kcal < 80 ? 500 : 300;
    if (p.kcal >= 300 && p.carbs >= 50) return 250; // riz, pâtes, avoine pesés crus
    return 450;
  }

  function isProteinFood(p) {
    return p.kcal > 0 && p.protein >= 8 && (p.protein * KCAL_PER_G.protein) / p.kcal >= 0.3;
  }

  function shopCategory(p, name) {
    if (isProteinFood(p)) return "Protéines";
    if (p.fat >= 50) return "Matières grasses";
    if (p.carbs >= 40) return "Féculents & céréales";
    if (p.kcal < 120 || /l[ée]gume|fruit|pomme|banane|salade|tomate|carotte|courgette|brocoli|haricot vert|épinard/i.test(name)) return "Fruits & légumes";
    return "Autres";
  }

  var SHOP_ORDER = ["Protéines", "Féculents & céréales", "Fruits & légumes", "Matières grasses", "Autres"];

  function weekStartKey() {
    var d = new Date();
    var day = (d.getDay() + 6) % 7; // lundi = 0
    return dateKeyFromDate(addDays(d, -day));
  }

  // Quantités moyennes par jour, depuis le journal.
  function averageDailyFoods() {
    var history = loadHistory();
    var foods = loadFoods();
    var today = todayKey();
    var agg = {};
    var nDays = 0;
    // Aujourd'hui n'est pas fini : on part d'hier.
    for (var i = 1; i <= SHOP_WINDOW_DAYS; i++) {
      var key = dateKeyFromDate(addDays(parseDateKey(today), -i));
      var r = history[key];
      // Un repas au resto compte dans le journal, mais ne se met pas dans les courses.
      if (!r || !r.entries.some(function (x) { return !x.resto; })) continue;
      nDays++;
      for (var j = 0; j < r.entries.length; j++) {
        var e = r.entries[j];
        if (e.resto || !e.grams || e.grams <= 0) continue;
        var per100 = e.per100 || { kcal: e.kcal / e.grams * 100, protein: e.protein / e.grams * 100, fat: e.fat / e.grams * 100, carbs: e.carbs / e.grams * 100 };
        var id = e.foodId || ("n:" + normalizeText(e.name));
        if (!agg[id]) {
          var food = e.foodId ? findFoodById(foods, e.foodId) : null;
          agg[id] = { id: id, name: food ? food.name : e.name, per100: per100, grams: 0, count: 0, meals: {}, portion: food && food.portion ? food.portion : null };
          if (food && typeof food.fiber === "number") agg[id].per100 = { kcal: per100.kcal, protein: per100.protein, fat: per100.fat, carbs: per100.carbs, fiber: food.fiber };
        }
        agg[id].grams += e.grams;
        agg[id].count++;
        if (e.meal) agg[id].meals[e.meal] = (agg[id].meals[e.meal] || 0) + 1;
      }
    }
    var items = [];
    for (var k in agg) {
      if (!agg.hasOwnProperty(k)) continue;
      agg[k].daily = agg[k].grams / Math.max(1, nDays);
      agg[k].typical = agg[k].grams / agg[k].count;
      var meals = agg[k].meals, usual = Object.keys(meals).sort(function (a, b) { return meals[b] - meals[a]; })[0];
      if (usual && meals[usual] >= 2 && mealById(usual)) agg[k].meal = usual;
      if (agg[k].daily >= 5) items.push(agg[k]);
    }
    return { items: items, days: nDays };
  }

  /* ----- Aliments remplacés -----
     { id: { name, to: aliment choisi | null } }. Un aliment remplacé ou
     enlevé n'est plus proposé (courses et idées du jour), jusqu'à ce
     qu'on le remette. Le journal n'est pas touché. */
  var STORAGE_SHOP_SWAPS = "nl_shop_swaps_v1";
  function loadSwaps() { return readJSON(STORAGE_SHOP_SWAPS) || {}; }

  // Remplaçants possibles : [id, nom affiché]. Valeurs : base de départ ou Ciqual.
  var SWAP_CATALOG = {
    "Protéines": [["d-poulet"], ["ciq-36304", "Escalope de dinde (crue)"], ["d-boeufhache"], ["ciq-6206", "Rumsteck (cru)"], ["ciq-28204", "Filet mignon de porc (cru)"], ["ciq-28900", "Jambon blanc"],
      ["d-thon"], ["d-saumon"], ["ciq-26043", "Cabillaud (cru)"], ["ciq-10007", "Crevettes cuites"], ["ciq-26040", "Sardines à l'huile d'olive (boîte)"],
      ["d-oeuf"], ["d-fromageblanc"], ["ciq-u0", "Skyr nature"], ["d-yaourtgrec"], ["ciq-20904", "Tofu nature"], ["ciq-25598", "Seitan"], ["ciq-20585", "Lentilles vertes (sèches)"]],
    "Féculents & céréales": [["d-pates"], ["d-riz"], ["d-avoine"], ["ciq-9340", "Quinoa (cru)"], ["ciq-9610", "Semoule (crue)"], ["ciq-9690", "Boulgour (cru)"], ["ciq-4008", "Pommes de terre (crues)"],
      ["d-patatedouce"], ["d-paincomplet"], ["ciq-20585", "Lentilles vertes (sèches)"], ["ciq-20516", "Pois chiches (secs)"], ["ciq-32004", "Muesli"], ["ciq-7813", "Tortillas de maïs"]],
    "Légumes": [["ciq-20061", "Haricots verts (crus)"], ["d-brocoli"], ["ciq-20020", "Courgettes (crues)"], ["ciq-20009", "Carottes (crues)"], ["ciq-20041", "Poivrons (crus)"], ["ciq-20059", "Épinards (crus)"],
      ["ciq-20016", "Chou-fleur (cru)"], ["ciq-20056", "Champignons (crus)"], ["ciq-20019", "Concombre"], ["ciq-25604", "Salade verte"], ["ciq-20084", "Petits pois (surgelés)"]],
    "Fruits": [["d-banane"], ["ciq-13039", "Pommes"], ["ciq-13034", "Oranges"], ["ciq-13024", "Clémentines"], ["ciq-13021", "Kiwis"], ["ciq-13037", "Poires"], ["ciq-13014", "Fraises"], ["ciq-13045", "Raisin noir"]],
    "Matières grasses": [["d-huileolive"], ["ciq-17130", "Huile de colza"], ["d-amandes"], ["ciq-15005", "Noix"], ["ciq-15004", "Noisettes"], ["d-beurrecacahuete"], ["ciq-13004", "Avocat"]]
  };

  function catalogFood(entry) {
    var id = entry[0];
    var own = findFoodById(loadFoods(), id);
    if (own) return own;
    var i;
    if (id.indexOf("ciq-") === 0) {
      var code = id.slice(4), db = getCiqual() || [];
      for (i = 0; i < db.length; i++) {
        if (db[i].code === code) return { id: id, name: entry[1] || db[i].name, kcal: round(db[i].kcal), protein: round1(db[i].protein), fat: round1(db[i].fat), carbs: round1(db[i].carbs), fiber: db[i].fiber === null ? undefined : round1(db[i].fiber), portion: db[i].portion || portionOf({ name: entry[1] || db[i].name }) };
      }
      return null;
    }
    for (i = 0; i < DEFAULT_FOODS.length; i++) if (DEFAULT_FOODS[i].id === id) {
      var def = JSON.parse(JSON.stringify(DEFAULT_FOODS[i]));
      if (DEFAULT_PORTIONS[id]) def.portion = DEFAULT_PORTIONS[id];
      if (DEFAULT_FIBER[id] !== undefined) def.fiber = DEFAULT_FIBER[id];
      return def;
    }
    return null;
  }

  function catalogFoods(list) {
    return SWAP_CATALOG[list].map(catalogFood).filter(function (x) { return x; });
  }

  // Suit les remplacements jusqu'à l'aliment final, ou null s'il est enlevé.
  function resolveSwap(food, swaps) {
    for (var n = 0; n < 20 && food && swaps.hasOwnProperty(food.id); n++) food = swaps[food.id].to;
    return food || null;
  }

  function per100Macros(x) { return { kcal: x.kcal, protein: x.protein, fat: x.fat, carbs: x.carbs }; }

  // Quantité équivalente : mêmes protéines pour un aliment protéiné, même
  // poids pour un légume ou un fruit, mêmes calories pour le reste.
  function swapGrams(from, to, grams) {
    var g = grams;
    if (isProteinFood(from) && to.protein > 0) g = grams * from.protein / to.protein;
    else if (from.kcal >= 100 && to.kcal > 0) g = grams * from.kcal / to.kcal;
    return Math.min(g, dailyCap(to, to.name));
  }

  function applySwaps(items, swaps) {
    var out = [], byId = {};
    items.forEach(function (it) {
      var to = resolveSwap(it, swaps);
      if (!to) return;
      var row = it;
      if (to !== it) {
        var per = per100Macros(to);
        row = { id: to.id, name: to.name, per100: per, daily: swapGrams(it.per100, { name: to.name, kcal: per.kcal, protein: per.protein, fat: per.fat, carbs: per.carbs }, it.daily), portion: to.portion || null };
      }
      if (byId[row.id]) { byId[row.id].daily += row.daily; return; }
      byId[row.id] = row;
      out.push(row);
    });
    return out;
  }

  function starterItems() {
    var foods = loadFoods();
    var out = [];
    for (var i = 0; i < SHOP_STARTER.length; i++) {
      var f = findFoodById(foods, SHOP_STARTER[i].id);
      if (!f) continue;
      out.push({ id: f.id, name: f.name, per100: { kcal: f.kcal, protein: f.protein, fat: f.fat, carbs: f.carbs }, daily: SHOP_STARTER[i].g, portion: f.portion || null });
    }
    return out;
  }

  function plannedTargets(profile, days) {
    var kcal = 0, prot = 0;
    for (var i = 0; i < days; i++) {
      var t = targetsForDay(profile, dateKeyFromDate(addDays(new Date(), i)));
      kcal += t.kcal; prot += t.protein;
    }
    return { kcal: kcal / days, protein: prot / days };
  }

  // Aliments et quantités par jour qui servent à composer les repas.
  function planRows(days) {
    var profile = readJSON(STORAGE_PROFILE);
    if (!profile) return null;
    var avg = averageDailyFoods();
    var fromJournal = avg.days >= SHOP_MIN_DAYS && avg.items.length > 0;
    var swaps = loadSwaps();
    var items = applySwaps(fromJournal ? avg.items : starterItems(), swaps);
    var target = plannedTargets(profile, days);

    function sumOf(list, key, scale) {
      var s = 0;
      for (var i = 0; i < list.length; i++) s += list[i].per100[key] * list[i].daily / 100 * (scale || 1);
      return s;
    }

    var protItems = items.filter(function (it) { return isProteinFood(it.per100); });
    var otherItems = items.filter(function (it) { return !isProteinFood(it.per100); });
    var protFromOthers = sumOf(otherItems, "protein");
    var protFromP = sumOf(protItems, "protein");
    var sP = protFromP > 0 ? Math.max(0.8, Math.min(3, (target.protein - protFromOthers) / protFromP)) : 1;

    // Chaque aliment protéiné garde une quantité raisonnable (pas 600 g de viande par jour).
    protItems.forEach(function (it) {
      it.scaled = Math.min(it.daily * sP, Math.max(it.daily, dailyCap(it.per100, it.name)));
    });
    function protOf(list) {
      var s = 0;
      list.forEach(function (it) { s += it.per100.protein * (it.scaled !== undefined ? it.scaled : it.daily) / 100; });
      return s;
    }

    // Il manque encore des protéines : on ajoute d'autres aliments protéinés
    // de ta base, différents de ceux que tu prends déjà, pour varier.
    var extras = [];
    var protGap = target.protein - protFromOthers - protOf(protItems);
    if (protGap > 15) {
      var have = {};
      items.forEach(function (it) { have[it.id] = true; });
      var usage = loadUsage();
      // Ta base d'abord, puis le catalogue ; ni les aliments enlevés, ni les doublons.
      var lean = loadFoods().concat(catalogFoods("Protéines")).map(function (f) { return resolveSwap(f, swaps); }).filter(function (f) {
        if (!f || have[f.id] || !isProteinFood(f) || (isSupplement(f.name) && !usage[f.id])) return false;
        return (have[f.id] = true);
      });
      lean.sort(function (a, b) { return ((usage[b.id] || 0) * 3 + b.protein / 10) - ((usage[a.id] || 0) * 3 + a.protein / 10); });
      for (var x = 0; x < lean.length && protGap > 15 && extras.length < 3; x++) {
        var f = lean[x];
        var per = { kcal: f.kcal, protein: f.protein, fat: f.fat, carbs: f.carbs };
        var g = Math.min(dailyCap(per, f.name), protGap / f.protein * 100);
        if (g < 30) continue;
        extras.push({ id: f.id, name: f.name, per100: per, daily: g, portion: f.portion || null, added: true });
        protGap -= f.protein * g / 100;
      }
    }

    var kcalFixed = 0;
    protItems.forEach(function (it) { kcalFixed += it.per100.kcal * it.scaled / 100; });
    kcalFixed += sumOf(extras, "kcal");
    // Fruits et légumes (peu caloriques) gardent leur quantité : ce sont les
    // féculents et matières grasses qui s'ajustent aux calories.
    function isLight(it) { return it.per100.kcal < 100; }
    otherItems.forEach(function (it) { if (isLight(it)) kcalFixed += it.per100.kcal * it.daily / 100; });
    var kcalOthers = sumOf(otherItems.filter(function (it) { return !isLight(it); }), "kcal");
    var sK = kcalOthers > 0 ? Math.max(0.7, Math.min(3, (target.kcal - kcalFixed) / kcalOthers)) : 1;

    var all = [];
    protItems.forEach(function (it) { all.push({ it: it, daily: it.scaled }); });
    otherItems.forEach(function (it) {
      all.push({ it: it, daily: isLight(it) ? it.daily : Math.min(it.daily * sK, Math.max(it.daily, dailyCap(it.per100, it.name))) });
    });
    extras.forEach(function (it) { all.push({ it: it, daily: it.daily }); });

    // Il manque encore des calories : d'autres féculents de ta base, plutôt
    // qu'une quantité énorme d'un seul.
    var kcalGap = target.kcal;
    all.forEach(function (row) { kcalGap -= row.it.per100.kcal * row.daily / 100; });
    var starches = [["d-pates", 150], ["d-avoine", 100], ["d-patatedouce", 300], ["d-riz", 150], ["ciq-9340", 120, "Quinoa (cru)"], ["ciq-9690", 120, "Boulgour (cru)"], ["ciq-9610", 120, "Semoule (crue)"]], addedStarch = 0;
    for (var q = 0; q < starches.length && kcalGap > 150 && addedStarch < 4; q++) {
      var st = resolveSwap(catalogFood([starches[q][0], starches[q][2]]), swaps);
      if (!st || !(st.kcal > 0) || all.some(function (r) { return r.it.id === st.id; })) continue;
      var sg = Math.min(starches[q][1], kcalGap / st.kcal * 100);
      all.push({ it: { id: st.id, name: st.name, per100: { kcal: st.kcal, protein: st.protein, fat: st.fat, carbs: st.carbs }, portion: st.portion || null, added: true }, daily: sg });
      kcalGap -= st.kcal * sg / 100;
      addedStarch++;
    }

    return {
      rows: all,
      fromJournal: fromJournal,
      journalDays: avg.days,
      target: { kcal: round(target.kcal), protein: round(target.protein) }
    };
  }

  /* ---------------------------------------------------------
     Repas proposés
     Les repas sont construits à partir des aliments de la liste, puis la
     liste de courses est la somme des repas : on achète exactement ce
     qu'on mange. Le plan est gardé toute sa durée (il ne change pas
     pendant qu'on fait les courses).
     --------------------------------------------------------- */

  var STORAGE_SHOP_PLAN = "nl_shop_plan_v1"; // { start, days, vary, seed, target, foods: {id: aliment}, list: [ { b: [[id, g]], l, s, d } ], done }
  var STORAGE_SHOP_VARY = "nl_shop_vary_v1"; // false = seulement les aliments du journal
  var PLAN_VARIETY = { 3: 2, 7: 3, 14: 4, 30: 5 };

  // Aliments ajoutés pour varier, dans l'ordre.
  var PLAN_ALTS = {
    main: [["d-poulet"], ["ciq-36304", "Escalope de dinde (crue)"], ["d-boeufhache"], ["ciq-26043", "Cabillaud (cru)"], ["d-saumon"], ["d-thon"], ["ciq-10007", "Crevettes cuites"], ["ciq-20904", "Tofu nature"]],
    starch: [["d-pates"], ["d-riz"], ["ciq-4008", "Pommes de terre (crues)"], ["ciq-9610", "Semoule (crue)"], ["ciq-9340", "Quinoa (cru)"], ["ciq-9690", "Boulgour (cru)"], ["d-patatedouce"]],
    veg: [["ciq-20061", "Haricots verts (crus)"], ["d-brocoli"], ["ciq-20020", "Courgettes (crues)"], ["ciq-20009", "Carottes (crues)"], ["ciq-20041", "Poivrons (crus)"], ["ciq-20059", "Épinards (crus)"], ["ciq-20016", "Chou-fleur (cru)"], ["ciq-20084", "Petits pois (surgelés)"]],
    fruit: [["d-banane"], ["ciq-13039", "Pommes"], ["ciq-13024", "Clémentines"], ["ciq-13021", "Kiwis"], ["ciq-13034", "Oranges"], ["ciq-13037", "Poires"]],
    breakfast: [["d-avoine"], ["d-paincomplet"], ["ciq-32004", "Muesli"]],
    dairy: [["d-fromageblanc"], ["ciq-u0", "Skyr nature"], ["d-yaourtgrec"]],
    egg: [["d-fromageblanc"], ["ciq-u0", "Skyr nature"], ["d-yaourtgrec"]],
    oil: [["d-huileolive"], ["ciq-17130", "Huile de colza"]],
    nuts: [["d-amandes"], ["ciq-15005", "Noix"], ["ciq-15004", "Noisettes"]]
  };

  var PLAN_MEATLESS = [["ciq-20904", "Tofu nature"], ["ciq-25598", "Seitan"], ["ciq-20912", "Tofu fumé"]];

  // Rôle d'un aliment dans la journée.
  function foodRole(name, p) {
    var n = normalizeText(name);
    if (/chocolat|confiture|\bmiel\b|nutella|tartiner|\bsucre\b|sirop|sauce|ketchup|mayonnaise|moutarde|soda|cola|\bcafe\b|\bthe\b|\bjus\b|biere|\bvin\b|barre|gateau|biscuit|glace|bonbon|chips|pizza|burger|lasagne|sandwich|quiche|kebab|tacos|soupe/.test(n)) return "other";
    if (/cacahuete|arachide/.test(n) && /beurre|puree|pate/.test(n)) return "nuts";
    if (isSupplement(name)) return "powder";
    if (/\bhuile\b/.test(n) && p.fat >= 80) return "oil";
    if (/\boeufs?\b/.test(n)) return "egg";
    if (/fromage blanc|skyr|yaourt|petit suisse|faisselle|cottage/.test(n)) return "dairy";
    if (/fromage|emmental|comte|camembert|mozzarella|gruyere|parmesan|chevre|feta|raclette/.test(n)) return "other";
    if (/amande|\bnoix\b|noisette|cacahuete|pistache|cajou|\bgraines?\b/.test(n)) return "nuts";
    if (/avoine|muesli|granola|cereales|\bpain\b|biscotte|brioche|creme de riz|porridge/.test(n)) return "breakfast";
    if (/lentille|pois chiche|haricots? (rouge|blanc|noir)|\briz\b|\bpates\b|spaghetti|macaroni|semoule|couscous|quinoa|boulgour|pommes? de terre|patates? douces?|\bble\b|tortilla|gnocchi/.test(n)) return "starch";
    if (isProteinFood(p) && p.protein >= 11) return "main";
    if (isFruit(name)) return "fruit";
    if (p.kcal < 90 && p.protein < 8 && !/lait|boisson/.test(n)) return "veg";
    return "other";
  }

  function planKcal(foods, meal) {
    var t = { kcal: 0, protein: 0 };
    meal.forEach(function (x) { t.kcal += foods[x[0]].kcal * x[1] / 100; t.protein += foods[x[0]].protein * x[1] / 100; });
    return t;
  }

  function dayTotals(plan, day) {
    var t = { kcal: 0, protein: 0 };
    MEALS.forEach(function (m) { var x = planKcal(plan.foods, day[m.id]); t.kcal += x.kcal; t.protein += x.protein; });
    return t;
  }

  // Quantité facile à servir : pièces entières (1 kiwi, 2 œufs, 1 pot), sinon 5 ou 10 g.
  function roundServing(food, g) {
    var u = food.portion && food.portion.grams, r = pieceRule(food.name), n;
    if (u > 0 && r) {
      n = r.half ? Math.round(g / u * 2) / 2 : Math.round(g / u);
      return round1(Math.max(r.half ? 0.5 : 1, Math.min(n, food.role === "main" ? Math.max(r.max, 4 * 50 / u) : r.max)) * u);
    }
    if (u >= 25 && g / u >= 0.6) return round1(Math.round(g / u) * u);
    var step = food.role === "oil" || food.role === "nuts" || food.role === "powder" ? 5 : 10;
    return Math.max(step, Math.round(g / step) * step);
  }

  // Le plus qu'on mange d'un aliment en un repas. Avec seulement les aliments
  // du journal, les féculents montent plus haut : rien d'autre ne peut compléter.
  function servingMax(food, plan) {
    var only = plan && plan.vary === false;
    switch (food.role) {
      case "main": return 240;
      case "starch": return food.kcal >= 250 ? (only ? 200 : 150) : only ? 500 : /^pommes? de terre/.test(normalizeText(food.name)) ? 450 : 300;
      case "breakfast": return only ? 130 : 105;
      case "dairy": return only ? 300 : 200;
      case "veg": return 250;
      case "fruit": return 150;
      case "nuts": return 40;
      case "oil": return 20;
      case "powder": return 60;
    }
    return 500;
  }

  // Ajuste une journée à ses cibles : la viande ou le poisson pour les
  // protéines, puis les féculents et le petit-déjeuner pour les calories.
  function balanceDay(plan, day) {
    function scale(roles, factor) {
      MEALS.forEach(function (m) {
        day[m.id].forEach(function (x) {
          var f = plan.foods[x[0]];
          // Un steak ou une boîte de thon reste entier : c'est l'autre repas qui compense.
          if (factor > 1 && f.role === "main" && f.portion && f.portion.grams >= 100) return;
          if (roles.indexOf(f.role) >= 0) x[1] = roundServing(f, Math.min(servingMax(f, plan), x[1] * factor));
        });
      });
    }
    function sumRole(roles, key) {
      var s = 0;
      MEALS.forEach(function (m) { day[m.id].forEach(function (x) { if (roles.indexOf(plan.foods[x[0]].role) >= 0) s += plan.foods[x[0]][key] * x[1] / 100; }); });
      return s;
    }
    for (var i = 0; i < 3; i++) {
      var t = dayTotals(plan, day), mp = sumRole(["main"], "protein");
      var most = plan.target.protein * (plan.budget === "low" ? 1.02 : 1.1), want = t.protein > most ? most : Math.max(t.protein, plan.target.protein);
      if (mp > 0 && Math.abs(want - t.protein) > 3) scale(["main"], Math.max(0.65, Math.min(1.4, (mp + want - t.protein) / mp)));
      var gap = plan.target.kcal - dayTotals(plan, day).kcal, flex = sumRole(["starch", "breakfast"], "kcal");
      if (flex > 0 && Math.abs(gap) > 40) scale(["starch", "breakfast"], Math.max(0.4, Math.min(1.6, (flex + gap) / flex)));
    }
  }

  // Répartit `slots` places entre les aliments d'un même rôle, selon leur
  // poids dans la liste, en alternant au maximum.
  function rotateFoods(rows, slots, weightOf, offset) {
    var total = 0, counts, used = 0, seq = [], cur;
    rows.forEach(function (r) { total += weightOf(r); });
    if (!rows.length || !(total > 0)) return seq;
    counts = rows.map(function (r, i) { var x = weightOf(r) / total * slots, n = Math.floor(x); used += n; return { i: i, n: n, rest: x - n }; });
    counts.slice().sort(function (a, b) { return b.rest - a.rest; }).slice(0, slots - used).forEach(function (c) { c.n++; });
    cur = counts.map(function () { return 0; });
    for (var s = 0; s < slots; s++) {
      var best = 0;
      for (var j = 0; j < counts.length; j++) { cur[j] += counts[j].n; if (cur[j] > cur[best]) best = j; }
      cur[best] -= slots;
      seq.push(rows[best]);
    }
    return offset ? seq.slice(offset % slots).concat(seq.slice(0, offset % slots)) : seq;
  }

  function buildPlan(days, vary, seed, store) {
    store = store || loadStore();
    var budget = store.budget;
    var base = planRows(days, vary);
    if (!base) return null;
    var swaps = loadSwaps(), foods = {}, byRole = {}, list = [], d;
    for (d = 0; d < days; d++) list.push({ b: [], l: [], s: [], d: [] });

    function addRow(food, daily, added, extra) {
      var role = foodRole(food.name, food);
      if (foods[food.id]) { byRole[foods[food.id].role].forEach(function (r) { if (r.id === food.id) r.daily += daily; }); return; }
      foods[food.id] = { name: food.name, kcal: food.kcal, protein: food.protein, fat: food.fat, carbs: food.carbs, role: role };
      if (typeof food.fiber === "number") foods[food.id].fiber = food.fiber;
      if (portionOf(food)) foods[food.id].portion = portionOf(food);
      if (added) foods[food.id].added = true;
      (byRole[role] = byRole[role] || []).push({ id: food.id, daily: daily, typical: extra && extra.typical, meal: extra && extra.meal });
    }
    base.rows.forEach(function (r) {
      var p = r.it.per100;
      addRow({ id: r.it.id, name: r.it.name, kcal: p.kcal, protein: p.protein, fat: p.fat, carbs: p.carbs, fiber: p.fiber, portion: r.it.portion },
        // Pizza, chocolat, sauces… : jamais augmentés pour faire monter les calories.
        foodRole(r.it.name, p) === "other" ? Math.min(r.daily, r.it.daily) : r.daily, r.it.added, r.it);
    });
    // Jamais de viande ni de poisson dans le journal : on n'en propose pas.
    var meatless = base.fromJournal && !Object.keys(foods).some(function (id) { return /poulet|dinde|volaille|canard|boeuf|steak|veau|porc|agneau|jambon|viande|saumon|thon|cabillaud|colin|merlu|truite|poisson|sardine|maquereau|crevette/.test(normalizeText(foods[id].name)); });
    function rowsOf(role) { return byRole[role] || []; }
    function val(key) { return function (r) { return foods[r.id][key] * r.daily / 100; }; }
    function grams(r) { return r.daily; }
    function sum(rows, fn) { return rows.reduce(function (s, r) { return s + fn(r); }, 0); }
    function alternatives(role) {
      var a = role === "main" && meatless ? PLAN_MEATLESS : PLAN_ALTS[role], k = seed % a.length, out = [];
      a.slice(k).concat(a.slice(0, k)).forEach(function (e) {
        var f = resolveSwap(catalogFood(e), swaps);
        if (f && !foods[f.id] && foodRole(f.name, f) === role && !out.some(function (o) { return o.id === f.id; })) out.push(f);
      });
      return out;
    }

    // Sans viande ni poisson, les œufs deviennent le plat principal.
    if (!rowsOf("main").length && rowsOf("egg").length) {
      byRole.main = byRole.egg;
      byRole.egg = [];
      byRole.main.forEach(function (r) { foods[r.id].role = "main"; });
    }
    if (!rowsOf("veg").length) { var v0 = alternatives("veg")[0]; if (v0) addRow(v0, 300, true); }
    if (vary) {
      var vg = sum(rowsOf("veg"), grams);
      if (vg > 0 && vg < 300) rowsOf("veg").forEach(function (r) { r.daily *= 300 / vg; });
      if (!rowsOf("fruit").length) { var f0 = alternatives("fruit")[0]; if (f0) addRow(f0, 150, true); }
      if (!rowsOf("breakfast").length) {
        var b0 = alternatives("breakfast")[0], sk = sum(rowsOf("starch"), val("kcal"));
        if (b0 && sk > 0) {
          var bk = Math.min(230, sk * 0.25);
          addRow(b0, bk / b0.kcal * 100, true);
          rowsOf("starch").forEach(function (r) { r.daily *= 1 - bk / sk; });
        }
      }
      // Plusieurs viandes, féculents, légumes et fruits, à protéines ou calories égales.
      [["main", "protein"], ["starch", "kcal"], ["veg", null], ["fruit", null]].forEach(function (x) {
        var rows = rowsOf(x[0]), want = PLAN_VARIETY[days] + (x[0] === "veg" ? 1 : 0), have = rows.length;
        if (!have || have >= want) return;
        var total = sum(rows, x[1] ? val(x[1]) : grams), alts = alternatives(x[0]).slice(0, want - have);
        var n = have + alts.length;
        rows.forEach(function (r) { r.daily *= have / n; });
        alts.forEach(function (f) { addRow(f, x[1] ? total / n / f[x[1]] * 100 : total / n, true); });
      });
    }

    // Budget bas ou élevé : choisit les aliments d'un rôle d'après leur prix, à
    // protéines, calories ou poids égaux. Sans variété, seulement ceux du journal.
    function byBudget(role, key, want) {
      var rows = rowsOf(role), low = budget === "low", total = sum(rows, key ? val(key) : grams);
      if (!rows.length || !(total > 0)) return;
      function cost(id, food) { return foodCost(store, id, food.name) / (key ? food[key] : 1); }
      var cands = rows.map(function (r) { return { r: r, c: cost(r.id, foods[r.id]) }; }), alts = [];
      if (vary) alts = alternatives(role).filter(function (f) { return (role !== "main" || meatless || !/tofu/i.test(f.name)) && !(low && /crevette|yaourt grec/i.test(f.name)); }).map(function (f) { return { f: f, c: cost(f.id, f) }; }).filter(function (x) { return x.c > 0; });
      alts.sort(function (a, b) { return low ? a.c - b.c : b.c - a.c; });
      // Budget bas : ni crevettes (vendues entières) ni yaourt grec (souvent « à la grecque », pauvre en protéines).
      // Prix inconnu : on garde l'aliment, faute de pouvoir comparer.
      if (low && vary) cands = cands.concat(alts).sort(function (a, b) { return a.c - b.c; }).slice(0, want);
      else cands = cands.concat(alts.slice(0, Math.max(0, want - cands.length)));
      var known = cands.filter(function (x) { return x.c > 0; }).map(function (x) { return x.c; }), min = Math.min.apply(0, known.concat(Infinity));
      function weight(x) { return x.c > 0 ? Math.pow(min / x.c, low ? 1.5 : -0.3) : 1; }
      var all = cands.reduce(function (t, x) { return t + weight(x); }, 0);
      if (budget === "high" && !alts.length) return;
      rows.forEach(function (r) { if (!cands.some(function (x) { return x.r === r; })) delete foods[r.id]; });
      byRole[role] = [];
      cands.forEach(function (x) {
        var part = total * weight(x) / all;
        if (x.r) { x.r.daily = key ? part / foods[x.r.id][key] * 100 : part; byRole[role].push(x.r); }
        else addRow(x.f, key ? part / x.f[key] * 100 : part, true);
      });
    }
    if (budget !== "mid") {
      var v = PLAN_VARIETY[days] + (budget === "high" ? 1 : 0);
      byBudget("main", "protein", v);
      byBudget("starch", "kcal", v);
      byBudget("veg", null, v + 1);
      byBudget("fruit", null, v);
      ["breakfast", "dairy", "oil"].forEach(function (role) { byBudget(role, role === "oil" ? null : role === "dairy" ? "protein" : "kcal", budget === "low" ? 1 : 2); });
      // Les lentilles coûtent peu et remplacent une partie de la viande.
      var lentils = budget === "low" && vary && days >= 7 && resolveSwap(catalogFood(["ciq-20585", "Lentilles vertes (sèches)"]), swaps);
      if (lentils && !foods[lentils.id] && foodRole(lentils.name, lentils) === "starch" && rowsOf("starch").length) {
        var sk2 = sum(rowsOf("starch"), val("kcal"));
        rowsOf("starch").forEach(function (r) { r.daily *= 0.8; });
        addRow(lentils, sk2 * 0.2 / lentils.kcal * 100, true);
      }
    }

    function put(day, meal, r, g) {
      var f = foods[r.id];
      // Un steak ou une boîte de thon par repas, sauf si ton journal montre que tu en manges plus.
      if (vary && f.role === "main" && f.portion && f.portion.grams >= 100) g = Math.min(g, Math.max(r.typical || 0, f.portion.grams));
      if (g > 0) day[meal].push([r.id, roundServing(foods[r.id], Math.min(g, Math.max(r.typical || 0, servingMax(foods[r.id], { vary: vary }))))]);
    }
    function habit(r, def) { return r.meal || def; }

    // Repas principaux : même dose de protéines, de féculents et de légumes
    // à chaque fois ; les associations changent d'un jour à l'autre.
    function mains(role, key, crossed) {
      var rows = rowsOf(role), fn = key ? val(key) : grams;
      var per = sum(rows, fn) / 2;
      rotateFoods(rows, days * 2, fn, seed).forEach(function (r, i) {
        var lunch = crossed ? i % 2 === 1 : i % 2 === 0;
        put(list[Math.floor(i / 2)], lunch ? "l" : "d", r, key ? per / foods[r.id][key] * 100 : per);
      });
    }
    mains("main", "protein", false);
    mains("starch", "kcal", true);
    mains("veg", null, false);
    var oils = rowsOf("oil"), oil = sum(oils, grams);
    rotateFoods(oils, days, grams, 0).forEach(function (r, i) {
      put(list[i], "l", r, oil < 8 ? oil : oil / 2);
      if (oil >= 8) put(list[i], "d", r, oil / 2);
    });

    // Petit-déjeuner et collation.
    var bf = rowsOf("breakfast"), bk2 = sum(bf, val("kcal"));
    rotateFoods(bf, days, val("kcal"), seed).forEach(function (r, i) {
      var g = bk2 / foods[r.id].kcal * 100;
      put(list[i], "b", r, bk2 > 550 ? g / 2 : g);
      if (bk2 > 550) put(list[i], "s", r, g / 2);
    });
    var da = rowsOf("dairy"), dg = sum(da, grams), dp = sum(da, val("protein")), twice = dg >= 350;
    rotateFoods(da, days * (twice ? 2 : 1), val("protein"), seed).forEach(function (r, i) {
      var day = list[twice ? Math.floor(i / 2) : i];
      put(day, twice ? (i % 2 ? "s" : "b") : habit(r, bf.length ? "s" : "b"), r, (twice ? dp / 2 : dp) / foods[r.id].protein * 100);
    });
    function spread(rows, typical, def, i0) {
      rows.forEach(function (r, k) {
        var total = r.daily * days, one = typical || r.typical || 100;
        var n = Math.max(1, Math.min(days, Math.round(total / one)));
        if (total < one * 0.4) return; // trop peu pour faire une portion
        for (var i = 0; i < n; i++) put(list[(Math.floor(i * days / n) + k + i0) % days], habit(r, typeof def === "function" ? def(r) : def), r, total / n);
      });
    }
    spread(rowsOf("egg"), sum(rowsOf("egg"), grams) >= 75 ? Math.min(100, sum(rowsOf("egg"), grams)) : 100, "b", 0);
    var fr = rowsOf("fruit"), fg = sum(fr, grams), fTwice = fg >= 260;
    rotateFoods(fr, days * (fTwice ? 2 : 1), grams, seed).forEach(function (r, i) {
      put(list[fTwice ? Math.floor(i / 2) : i], fTwice ? (i % 2 ? "s" : "b") : "s", r, fTwice ? fg / 2 : fg);
    });
    spread(rowsOf("powder"), 30, "s", 0);
    spread(rowsOf("nuts"), 20, function (r) { return /beurre|puree/.test(normalizeText(foods[r.id].name)) ? "b" : "s"; }, 0);
    spread(rowsOf("other"), 0, function (r) {
      var n = normalizeText(foods[r.id].name);
      if (/confiture|miel|tartiner|cafe|\bthe\b|jus|brioche|lait/.test(n)) return "b";
      return /sauce|ketchup|mayonnaise|moutarde|pizza|burger|lasagne|sandwich|quiche|kebab|tacos|fromage|soupe|emmental|comte/.test(n) ? "d" : "s";
    }, 1);

    var plan = { v: 2, start: todayKey(), days: days, vary: vary, seed: seed, budget: budget, fromJournal: base.fromJournal, journalDays: base.journalDays, target: base.target, foods: foods, list: list, done: {} };
    // Un plat complet (pizza, lasagnes…) remplace la viande et le féculent de ce repas.
    list.forEach(function (day) {
      ["l", "d"].forEach(function (m) {
        var dish = day[m].some(function (x) { return /pizza|burger|lasagne|sandwich|quiche|kebab|tacos/.test(normalizeText(foods[x[0]].name)) && foods[x[0]].kcal * x[1] / 100 >= 300; });
        if (dish) day[m] = day[m].filter(function (x) { return ["main", "starch", "oil"].indexOf(foods[x[0]].role) < 0; });
      });
      balanceDay(plan, day);
    });
    // Il manque encore des calories et il n'y a pas de céréales au petit-déjeuner : on en ajoute.
    var lack = base.target.kcal - list.reduce(function (t, day) { return t + dayTotals(plan, day).kcal; }, 0) / days;
    var top = lack > 100 && !rowsOf("breakfast").length ? alternatives("breakfast")[0] : null;
    if (top) {
      addRow(top, Math.min(110, lack / top.kcal * 100), true);
      list.forEach(function (day) { put(day, "b", rowsOf("breakfast")[0], rowsOf("breakfast")[0].daily); balanceDay(plan, day); });
    }
    // Des assiettes normales ne suffisent pas toujours : on complète avec du pain,
    // un fruit ou des amandes plutôt qu'avec une montagne de riz.
    if (vary) list.forEach(function (day) {
      [["d-paincomplet", "b", 2], ["d-banane", "s", 1], ["d-paincomplet", "s", 2], ["d-amandes", "s", 1], ["d-paincomplet", "d", 2], ["d-paincomplet", "l", 2]].forEach(function (x) {
        if (budget === "low" && x[0] === "d-amandes") return;
        var gap = plan.target.kcal - dayTotals(plan, day).kcal, f = gap > 90 && resolveSwap(catalogFood([x[0]]), swaps), p = f && portionOf(f);
        if (!p || day[x[1]].some(function (y) { return y[0] === f.id; })) return;
        var n = Math.min(x[2], Math.round(gap / (f.kcal * p.grams / 100)));
        if (n < 1) return;
        if (!foods[f.id]) {
          foods[f.id] = { name: f.name, kcal: f.kcal, protein: f.protein, fat: f.fat, carbs: f.carbs, role: foodRole(f.name, f), portion: p, added: true };
          if (typeof f.fiber === "number") foods[f.id].fiber = f.fiber;
        }
        day[x[1]].push([f.id, round1(n * p.grams)]);
      });
      balanceDay(plan, day);
    });
    prunePlan(plan);
    return plan;
  }

  // Plan d'avant les pièces entières, déjà commencé : mêmes repas, quantités arrondies.
  function wholePieces(plan) {
    Object.keys(plan.foods).forEach(function (id) { var p = portionOf(plan.foods[id]); if (p) plan.foods[id].portion = p; });
    plan.list.forEach(function (day, i) {
      if (daysBetween(plan.start, todayKey()) > i) return;
      MEALS.forEach(function (m) {
        if (plan.done && plan.done[dateKeyFromDate(addDays(parseDateKey(plan.start), i)) + m.id]) return;
        day[m.id].forEach(function (x) { var f = plan.foods[x[0]]; if (pieceRule(f.name)) x[1] = roundServing(f, x[1]); });
      });
    });
    plan.v = 2;
    writeJSON(STORAGE_SHOP_PLAN, plan);
  }

  // Retire du plan les aliments qui ne servent dans aucun repas.
  function prunePlan(plan) {
    var used = {};
    plan.list.forEach(function (day) { MEALS.forEach(function (m) { day[m.id].forEach(function (x) { used[x[0]] = true; }); }); });
    Object.keys(plan.foods).forEach(function (id) { if (!used[id]) delete plan.foods[id]; });
  }

  function shopStarted() {
    var map = loadShopChecked(), plan = readJSON(STORAGE_SHOP_PLAN);
    return Object.keys(map).some(function (k) { return map[k]; }) || !!(plan && plan.done && Object.keys(plan.done).length);
  }

  // Plan en cours, ou un nouveau s'il est fini, ou si les cibles ont
  // changé alors que rien n'est encore acheté.
  function currentPlan() {
    var profile = readJSON(STORAGE_PROFILE);
    if (!profile) return null;
    var vary = readJSON(STORAGE_SHOP_VARY) !== false;
    var p = readJSON(STORAGE_SHOP_PLAN);
    var keep = p && p.list && p.days === shopState.days && p.vary === vary && (p.budget || "mid") === loadStore().budget && DATE_RE.test(p.start);
    if (keep) {
      var age = daysBetween(p.start, todayKey());
      keep = age >= 0 && age < p.days;
    }
    if (keep && p.v !== 2) { if (shopStarted()) wholePieces(p); else keep = false; }
    if (keep && !shopStarted()) {
      var t = plannedTargets(profile, p.days);
      if (Math.abs(t.kcal - p.target.kcal) >= 50 || Math.abs(t.protein - p.target.protein) >= 8) keep = false;
      else if (!p.fromJournal && averageDailyFoods().days >= SHOP_MIN_DAYS) keep = false;
    }
    if (keep) return p;
    return newPlan(p && p.seed || 0);
  }

  function newPlan(seed) {
    var plan = buildPlan(shopState.days, readJSON(STORAGE_SHOP_VARY) !== false, seed);
    if (plan) { writeJSON(STORAGE_SHOP_PLAN, plan); saveShopChecked({}); }
    return plan;
  }

  // « ≈ 2 œufs par jour », « ≈ 525 g en tout », « ≈ 150 g par jour »
  function perDayText(f, total, days) {
    var u = f.portion && pieceRule(f.name) ? f.portion.grams : 0, n = u ? Math.round(total / u / days) : 0;
    if (u && f.portion.label === "pomme de terre") return "≈ " + pieceText(Math.round(total / u), f.portion.label) + " en tout";
    if (u && total / u / days >= 0.95) return "≈ " + pieceText(n, f.portion.label) + " par jour";
    if (u) return "≈ " + (total >= 1000 ? fmtNum(Math.round(total / 100) / 10) + " kg" : round(total) + " g") + " en tout";
    return "≈ " + round(total / days) + " g par jour";
  }

  // La liste de courses : la somme des repas.
  function listFromPlan(plan, store) {
    var grams = {}, tot = { kcal: 0, protein: 0 }, groups = {}, days = plan.days;
    store = store || loadStore();
    plan.list.forEach(function (day) {
      MEALS.forEach(function (m) { day[m.id].forEach(function (x) { grams[x[0]] = (grams[x[0]] || 0) + x[1]; }); });
      var t = dayTotals(plan, day);
      tot.kcal += t.kcal; tot.protein += t.protein;
    });
    Object.keys(grams).forEach(function (id) {
      var f = plan.foods[id], total = grams[id], qty;
      var n = f.portion && f.portion.grams > 0 ? Math.max(1, Math.ceil(total / f.portion.grams - 0.05)) : 0;
      if (n && n <= 24 * Math.max(1, days / 7)) qty = f.portion.label === "pomme de terre" ? fmtNum(Math.ceil(total / 100) / 10) + " kg" : pieceText(n, f.portion.label);
      else if (total >= 1000) qty = fmtNum(Math.ceil(total / 100) / 10) + " kg";
      else qty = Math.max(50, Math.ceil(total / 50) * 50) + " g";
      var cat = f.role === "veg" || f.role === "fruit" ? "Fruits & légumes" : (f.role === "starch" || f.role === "breakfast" ? "Féculents & céréales" : shopCategory(f, f.name));
      (groups[cat] = groups[cat] || []).push(priceRow(store, storeRow(store, { key: id, name: f.name, qty: qty, perDay: perDayText(f, total, days), added: !!f.added, fresh: freshHint(f, cat, total / days, days) }, total), total, f.portion));
    });
    for (var c in groups) if (groups.hasOwnProperty(c)) groups[c].sort(function (a, b) { return a.name.localeCompare(b.name, "fr"); });
    return { fromJournal: plan.fromJournal, journalDays: plan.journalDays, target: plan.target,
      planned: { kcal: round(tot.kcal / days), protein: round(tot.protein / days) }, groups: groups };
  }

  // Remplace un aliment dans tout le plan en cours. Sans choix, on prend
  // un aliment du même rôle que l'utilisateur n'a pas écarté.
  function replaceInPlan(plan, key, to, swaps) {
    var from = plan.foods[key];
    if (!from) return null;
    if (!to) {
      var pool = (PLAN_ALTS[from.role] || []).map(catalogFood).filter(function (f) { return f && f.id !== key && !swaps.hasOwnProperty(f.id); });
      to = pool.filter(function (f) { return !plan.foods[f.id]; })[0] || pool[0] || null;
    }
    if (to && !plan.foods[to.id]) {
      plan.foods[to.id] = { name: to.name, kcal: to.kcal, protein: to.protein, fat: to.fat, carbs: to.carbs, role: foodRole(to.name, to), added: true };
      if (typeof to.fiber === "number") plan.foods[to.id].fiber = to.fiber;
      if (portionOf(to)) plan.foods[to.id].portion = portionOf(to);
    }
    plan.list.forEach(function (day, i) {
      if (daysBetween(plan.start, todayKey()) > i) return; // jours passés : on n'y touche pas
      var hit = false;
      MEALS.forEach(function (m) {
        day[m.id] = day[m.id].filter(function (x) {
          if (x[0] !== key) return true;
          hit = true;
          if (!to) return false;
          var t = plan.foods[to.id];
          x[0] = to.id;
          x[1] = roundServing(t, Math.min(servingMax(t, plan), swapGrams(from, t, x[1])));
          return true;
        });
        // Même aliment deux fois dans un repas : on additionne.
        var seen = {};
        day[m.id] = day[m.id].filter(function (x) {
          if (seen[x[0]]) { seen[x[0]][1] += x[1]; return false; }
          seen[x[0]] = x;
          return true;
        });
      });
      if (hit) balanceDay(plan, day);
    });
    prunePlan(plan);
    return to;
  }

  /* ----- Affichage des repas ----- */

  // [quantité, précision] : ["1 kiwi", "≈ 75 g"], ["150 g", "≈ 390 g cuit"]
  function servingParts(f, id, g) {
    var y = cookYield({ id: id, name: f.name }), sub = y ? "≈ " + Math.round(g * y / 10) * 10 + " g cuit" : "";
    if (f.portion && f.portion.grams >= 5) {
      var n = g / f.portion.grams, r = pieceRule(f.name), half = (r && r.half) || /^c\. /.test(f.portion.label);
      if (n >= 0.5 && Math.abs(n * (half ? 2 : 1) - Math.round(n * (half ? 2 : 1))) < 0.04) return [pieceText(n, f.portion.label), /^c\. /.test(f.portion.label) ? "" : "≈ " + fmtNum(round(g)) + " g"];
    }
    return [fmtNum(round(g)) + " g", sub];
  }

  // Pour le partage : « 1 kiwi », « Thon au naturel : 1 boîte », « Riz : 150 g (≈ 390 g cuit) ».
  function servingText(f, id, g) {
    var p = servingParts(f, id, g), r = pieceRule(f.name);
    if (r && f.portion && r.label === f.portion.label) return p[0];
    return shortFoodName(f.name) + " " + p[0] + (p[1] ? " (" + p[1] + ")" : "");
  }

  function shortFoodName(name) { return name.replace(/\s*\([^)]*\)/g, "").split(",")[0].trim(); }

  function renderMealPlan(plan) {
    var age = daysBetween(plan.start, todayKey());
    var open = {}, was = $("planDays").querySelectorAll("details[open]");
    for (var w = 0; w < was.length; w++) open[was[w].getAttribute("data-day")] = true;
    var first = !$("planDays").children.length;
    $("planDays").innerHTML = plan.list.map(function (day, i) {
      var date = addDays(parseDateKey(plan.start), i), key = dateKeyFromDate(date), t = dayTotals(plan, day);
      var label = i === age ? "Aujourd'hui" : (i === age + 1 ? "Demain" : date.toLocaleDateString("fr-FR", { weekday: "long", day: "numeric", month: "long" }));
      return '<details class="plan-day' + (i < age ? ' plan-past' : '') + '" data-day="' + key + '"' + (open[key] || (first && i === age) ? ' open' : '') + '>' +
        '<summary><span class="plan-day-name">' + label + '<small>' + round(t.kcal).toLocaleString("fr-FR") + ' kcal · ' + round(t.protein) + ' g de protéines</small></span></summary>' +
        MEALS.map(function (m) {
          var items = day[m.id];
          if (!items.length) return "";
          var mt = planKcal(plan.foods, items), doneKey = key + m.id;
          return '<div class="plan-meal"><div class="plan-meal-head"><span class="meal-name">' + m.label + '<span class="meal-sub">' + round(mt.kcal) + ' kcal · ' + round(mt.protein) + ' g prot.</span></span>' +
            (i === age ? '<button type="button" class="chip-btn" data-eat="' + m.id + '"' + (plan.done && plan.done[doneKey] ? ' disabled>Ajouté ✓' : '>Je l\'ai mangé') + '</button>' : '') + '</div>' +
            '<ul>' + items.map(function (x) {
              var f = plan.foods[x[0]], q = servingParts(f, x[0], x[1]);
              return '<li><button type="button" class="plan-food" data-food="' + escapeHtml(x[0]) + '" aria-label="Changer ' + escapeHtml(f.name) + '">' + foodIconHtml(f.name) + '<span>' + escapeHtml(f.name) + '</span><b>' + escapeHtml(q[0]) + (q[1] ? '<small>' + escapeHtml(q[1]) + '</small>' : '') + '</b></button></li>';
            }).join("") + '</ul></div>';
        }).join("") + '</details>';
    }).join("");
  }

  // Ajoute un repas du plan au journal d'aujourd'hui.
  function eatPlanMeal(mealId) {
    var plan = currentPlan(), key = todayKey(), day = plan && plan.list[daysBetween(plan.start, key)];
    if (!day || !day[mealId].length) return;
    withUndo([STORAGE_HISTORY, STORAGE_FOODS, STORAGE_SHOP_PLAN], mealById(mealId).label + " ajouté au journal", function () {
      if (!ensureDayRecord(key)) return;
      day[mealId].forEach(function (x) {
        var f = plan.foods[x[0]], own = findFoodById(loadFoods(), x[0]);
        if (!own && x[0].indexOf("n:") !== 0) own = adoptFood({ name: f.name, kcal: f.kcal, protein: f.protein, fat: f.fat, carbs: f.carbs, fiber: f.fiber, portion: f.portion, source: "ciqual" });
        var m = macrosFor(f, x[1]);
        var e = { name: f.name, kcal: m.kcal, protein: m.protein, fat: m.fat, carbs: m.carbs, grams: x[1], per100: per100Of(f), meal: mealId };
        if (own) e.foodId = own.id;
        if (m.fiber !== undefined) e.fiber = m.fiber;
        var n = f.portion ? x[1] / f.portion.grams : 0;
        if (n >= 0.5 && Math.abs(n * 2 - Math.round(n * 2)) < 0.04) { e.portionLabel = f.portion.label; e.portionQty = Math.round(n * 2) / 2; e.portionGrams = f.portion.grams; }
        addFoodToDay(key, e);
      });
      plan.done = plan.done || {};
      plan.done[key + mealId] = true;
      writeJSON(STORAGE_SHOP_PLAN, plan);
    }, refreshShopping);
  }

  function planText() {
    var plan = currentPlan();
    return ["Repas NaturaLift — " + SHOP_PERIODS[plan.days]].concat(plan.list.map(function (day, i) {
      return "\n" + addDays(parseDateKey(plan.start), i).toLocaleDateString("fr-FR", { weekday: "long", day: "numeric", month: "long" }).toUpperCase() + "\n" +
        MEALS.filter(function (m) { return day[m.id].length; }).map(function (m) {
          return m.label + " : " + day[m.id].map(function (x) { return servingText(plan.foods[x[0]], x[0], x[1]); }).join(", ");
        }).join("\n");
    })).join("\n");
  }

  function showShopView(view) {
    shopState.view = view;
    $("shopListView").hidden = view !== "list";
    $("planView").hidden = view !== "meals";
    $("shopShare").textContent = view === "meals" ? "Partager les repas" : "Partager la liste";
    $("shopReset").hidden = view === "meals";
  }

  function categoryOfPlanFood(id) {
    var g = shopState.list.groups;
    for (var c in g) if (g.hasOwnProperty(c) && g[c].some(function (r) { return r.key === id; })) return c;
    return null;
  }

  // Refaire le plan efface les cases cochées : on prévient si c'est commencé.
  function confirmRemake(go) {
    if (shopStarted()) uiConfirm("Tu as déjà commencé cette liste. La refaire change les repas et décoche tout.", "Refaire", go, true);
    else go();
  }

  function setupPlan() {
    $("shopViews").addEventListener("change", function (ev) { showShopView(ev.target.value); });
    $("shopVary").checked = readJSON(STORAGE_SHOP_VARY) !== false;
    $("shopVary").addEventListener("change", function () {
      var v = $("shopVary").checked;
      $("shopVary").checked = !v;
      confirmRemake(function () {
        $("shopVary").checked = v;
        writeJSON(STORAGE_SHOP_VARY, v);
        refreshShopping();
      });
    });
    $("planAgain").addEventListener("click", function () {
      confirmRemake(function () {
        var p = readJSON(STORAGE_SHOP_PLAN);
        withUndo([STORAGE_SHOP_PLAN, STORAGE_SHOP_CHECKED], "Nouveaux repas proposés", function () { newPlan((p && p.seed || 0) + 1); }, refreshShopping);
      });
    });
    $("planDays").addEventListener("click", function (ev) {
      var eat = ev.target.closest("[data-eat]"), food = ev.target.closest("[data-food]");
      if (eat) eatPlanMeal(eat.getAttribute("data-eat"));
      else if (food) { var id = food.getAttribute("data-food"), cat = categoryOfPlanFood(id); if (cat) openSwap(id, cat); }
    });
  }

  // Les cases restent cochées toute la durée de la liste (avant, elles
  // repartaient à zéro chaque lundi, même à mi-parcours).
  function shopPeriod() {
    var p = readJSON(STORAGE_SHOP_CHECKED) || {};
    if (!p.map) p = p[weekStartKey()] ? { start: weekStartKey(), map: p[weekStartKey()] } : null; // ancien format
    if (!p || !DATE_RE.test(p.start)) return null;
    var age = daysBetween(p.start, todayKey());
    return age >= 0 && age < shopState.days ? p : null;
  }

  function loadShopChecked() {
    var p = shopPeriod();
    return p ? p.map : {};
  }

  function saveShopChecked(map) {
    var p = shopPeriod();
    var any = Object.keys(map).some(function (k) { return map[k]; });
    writeJSON(STORAGE_SHOP_CHECKED, { start: p && any ? p.start : todayKey(), map: map });
  }

  function refreshShopping() {
    var profile = readJSON(STORAGE_PROFILE);
    $("shopNoProfile").hidden = !!profile;
    $("shopContent").hidden = !profile;
    if (!profile) return;

    var plan = currentPlan();
    if (!plan) return;
    var list = listFromPlan(plan);
    renderMealPlan(plan);
    renderStoreBar();
    shopState.list = list;
    var checked = loadShopChecked();
    var now = plannedTargets(profile, plan.days);
    var moved = Math.abs(now.kcal - plan.target.kcal) >= 50 || Math.abs(now.protein - plan.target.protein) >= 8;
    $("shopDays").value = String(shopState.days);

    $("shopNote").textContent = (list.fromJournal
      ? "D'après tes " + list.journalDays + " derniers jours de journal, "
      : "Ton journal est encore trop court (moins de " + SHOP_MIN_DAYS + " jours) : liste de départ, ") +
      "ajustée à ton objectif (" + OBJECTIVE_CONFIG[profile.objective].label.toLowerCase() + ") : " + list.target.kcal.toLocaleString("fr-FR") + " kcal et " + list.target.protein + " g de protéines par jour. " +
      "Cette liste et ces repas couvrent environ " + list.planned.kcal.toLocaleString("fr-FR") + " kcal et " + list.planned.protein + " g de protéines par jour." +
      (Object.keys(loadSwaps()).length && (list.planned.kcal < list.target.kcal * 0.85 || list.planned.protein < list.target.protein * 0.85) ?
        " C'est trop peu : remplace ou remets un des aliments que tu as enlevés." : "") +
      (moved ? " Tes cibles ont changé depuis : appuie sur « Proposer d'autres repas »." : "");

    var html = "";
    SHOP_ORDER.forEach(function (cat) {
      var rows = list.groups[cat];
      if (!rows || !rows.length) return;
      html += '<h3 class="shop-cat">' + escapeHtml(cat) + '</h3><ul class="shop-list">';
      rows.forEach(function (row) {
        var id = "shop_" + escapeHtml(row.key.replace(/[^A-Za-z0-9_-]/g, "_"));
        var on = !!checked[row.key];
        html +=
          '<li class="shop-item' + (on ? ' shop-done' : '') + '">' +
            '<label class="shop-label" for="' + id + '">' +
              '<input type="checkbox" id="' + id + '" data-shop="' + escapeHtml(row.key) + '"' + (on ? ' checked' : '') + '>' +
              '<span class="shop-name"><span><span aria-hidden="true">' + foodIcon(row.name) + ' </span>' + escapeHtml(row.name) + '</span>' +
                (row.added ? ' <span class="shop-badge">pour tes cibles</span>' : '') +
                (row.code ? '<button type="button" class="shop-prod" data-photo="' + escapeHtml(row.key) + '">' + thumbHtml(row.photo) + '<span>' + (row.prod ? escapeHtml(row.prod) : "Voir la photo") + '</span></button>' :
                  row.prod ? '<span class="shop-prod">' + escapeHtml(row.prod) + '</span>' : '') +
                '<span class="shop-perday">' + (row.need ? 'Il te faut ' + escapeHtml(row.need) + ' · ' : '') + escapeHtml(row.perDay) + '</span>' +
                (row.fresh ? '<span class="shop-perday">' + escapeHtml(row.fresh) + '</span>' : '') +
              '</span>' +
              '<span class="shop-qty">' + escapeHtml(row.qty) + priceHtml(row.key, row.price, row.priceKind) + '</span>' +
            '</label>' +
            (on ? '' : '<button type="button" class="shop-swap" data-swap="' + escapeHtml(row.key) + '" data-cat="' + escapeHtml(cat) + '" aria-label="Changer ' + escapeHtml(row.name) + '">Changer</button>') +
          '</li>';
      });
      html += '</ul>';
    });

    var custom = readJSON(STORAGE_SHOP_CUSTOM) || [], store = loadStore();
    if (custom.length) {
      html += '<h3 class="shop-cat">Ajouts perso</h3><ul class="shop-list">';
      custom.forEach(function (c) {
        var on = !!checked["c:" + c.id];
        html +=
          '<li class="shop-item' + (on ? ' shop-done' : '') + '">' +
            '<label class="shop-label">' +
              '<input type="checkbox" data-shop="c:' + escapeHtml(c.id) + '"' + (on ? ' checked' : '') + '>' +
              '<span class="shop-name">' + escapeHtml(c.text) + '</span>' +
              '<span class="shop-qty">' + priceHtml("c:" + c.id, (store.price[store.brand || "-"] || {})["c:" + c.id], "mine") + '</span>' +
            '</label>' +
            '<button type="button" class="food-del" data-shop-del="' + escapeHtml(c.id) + '" aria-label="Retirer ' + escapeHtml(c.text) + '">×</button>' +
          '</li>';
      });
      html += '</ul>';
    }
    $("shopLists").innerHTML = html;
    renderShopTotal();
    renderBudget(plan);

    var boxes = $("shopLists").querySelectorAll("[data-shop]");
    for (var i = 0; i < boxes.length; i++) {
      boxes[i].addEventListener("change", function (ev) {
        var map = loadShopChecked();
        var key = ev.currentTarget.getAttribute("data-shop");
        if (ev.currentTarget.checked) map[key] = true; else delete map[key];
        saveShopChecked(map);
        refreshShopping();
      });
    }
    var chg = $("shopLists").querySelectorAll("[data-swap]");
    for (var c = 0; c < chg.length; c++) {
      chg[c].addEventListener("click", function (ev) { openSwap(ev.currentTarget.getAttribute("data-swap"), ev.currentTarget.getAttribute("data-cat")); });
    }
    renderSwapped();

    var dels = $("shopLists").querySelectorAll("[data-shop-del]");
    for (var d = 0; d < dels.length; d++) {
      dels[d].addEventListener("click", function (ev) {
        var id = ev.currentTarget.getAttribute("data-shop-del");
        withUndo([STORAGE_SHOP_CUSTOM], "Article retiré", function () {
          writeJSON(STORAGE_SHOP_CUSTOM, (readJSON(STORAGE_SHOP_CUSTOM) || []).filter(function (c) { return c.id !== id; }));
        }, refreshShopping);
      });
    }
  }

  var swapState = { key: null, name: "", choices: [] };
  var swapSheet = null;

  function openSwap(key, cat) {
    var row = null;
    (shopState.list.groups[cat] || []).forEach(function (r) { if (r.key === key) row = r; });
    if (!row) return;
    swapState.key = key;
    swapState.name = row.name;
    swapState.cat = cat;
    swapState.total = row.total;
    $("swapTitle").textContent = "Remplacer : " + row.name;
    $("swapSearch").value = "";
    renderSwapChoices();
    renderStoreChoices();
    swapSheet.open();
  }

  function renderSwapChoices() {
    var swaps = loadSwaps(), inList = {}, seen = {}, list = [];
    var groups = shopState.list.groups;
    for (var g in groups) if (groups.hasOwnProperty(g)) groups[g].forEach(function (r) { inList[r.key] = true; });
    var query = $("swapSearch").value.trim();
    if (query) {
      list = searchFoods(query, 6).concat(searchCiqual(query, 12));
    } else {
      var cat = swapState.cat, names = [cat];
      if (cat === "Fruits & légumes") names = isFruit(swapState.name) ? ["Fruits", "Légumes"] : ["Légumes", "Fruits"];
      else if (!SWAP_CATALOG[cat]) names = ["Féculents & céréales", "Matières grasses", "Fruits"];
      // Tes aliments les plus utilisés du même rayon, puis le catalogue.
      var usage = loadUsage();
      list = loadFoods().filter(function (f) { return usage[f.id] && shopCategory(per100Macros(f), f.name) === cat; })
        .sort(function (a, b) { return usage[b.id] - usage[a.id]; }).slice(0, 5);
      names.forEach(function (n) { list = list.concat(catalogFoods(n)); });
      list = list.filter(function (f) { return !swaps.hasOwnProperty(f.id) && !inList[f.id]; });
    }
    list = list.filter(function (f) {
      var n = normalizeText(f.name);
      if (f.id === swapState.key || seen[f.id] || seen[n]) return false;
      return (seen[f.id] = seen[n] = true);
    });
    swapState.choices = list;
    $("swapEmpty").hidden = list.length > 0;
    $("swapList").innerHTML = list.map(function (f, i) {
      return '<li><button type="button" class="swap-choice" data-i="' + i + '"><span>' + escapeHtml(f.name) + '</span><small>' + round(f.protein) + ' g prot. · ' + round(f.kcal) + ' kcal /100 g</small></button></li>';
    }).join("");
  }

  function isFruit(name) {
    return /banane|pomme(?!s? de terre)|orange|clementine|mandarine|kiwi|poire(?!au)|fraise|raisin|fruit|peche|abricot|ananas|mangue|melon|cerise|framboise|myrtille|prune|compote/.test(normalizeText(name));
  }

  // opt : { store: lié au magasin, pack: format du produit, add: aliment à créer, key, name }.
  function saveSwap(to, opt) {
    opt = opt || {};
    var key = opt.key || swapState.key, name = opt.name || swapState.name, same = to && to.id === key;
    swapSheet.close();
    var plan = readJSON(STORAGE_SHOP_PLAN), swaps = loadSwaps();
    if (to) delete swaps[to.id];
    var done = plan && !same ? replaceInPlan(plan, key, to, swaps) : to;
    withUndo([STORAGE_SHOP_SWAPS, STORAGE_SHOP_PLAN, STORAGE_FOODS, STORAGE_STORE], same ? "Format enregistré" : done ? name + " → " + done.name : name + " : plus proposé", function () {
      if (opt.add) saveFoods(loadFoods().concat([to]));
      if (opt.pack) {
        var st = loadStore();
        st.pack[to.id] = { b: st.brand, q: opt.pack.q, g: opt.pack.g };
        writeJSON(STORAGE_STORE, st);
      }
      if (same) return;
      if (plan) writeJSON(STORAGE_SHOP_PLAN, plan);
      swaps[key] = { name: name, to: to ? { id: to.id, name: to.name, kcal: to.kcal, protein: to.protein, fat: to.fat, carbs: to.carbs, portion: to.portion || null, fiber: to.fiber } : null };
      if (opt.store) swaps[key].store = true;
      writeJSON(STORAGE_SHOP_SWAPS, swaps);
    }, refreshShopping);
  }

  function renderSwapped() {
    var swaps = loadSwaps(), keys = Object.keys(swaps);
    $("swappedWrap").hidden = !keys.length;
    $("swappedTitle").textContent = "Aliments que tu as changés (" + keys.length + ")";
    $("swappedList").innerHTML = keys.map(function (k) {
      return '<li class="shop-item"><span class="shop-label"><span class="shop-name">' + escapeHtml(swaps[k].name) +
        '<span class="shop-perday">' + (swaps[k].to ? "Remplacé par " + escapeHtml(swaps[k].to.name) : swaps[k].store ? "Pas dans ton magasin" : "Plus proposé") + '</span></span></span>' +
        '<button type="button" class="shop-swap" data-back="' + escapeHtml(k) + '" aria-label="Remettre ' + escapeHtml(swaps[k].name) + '">Remettre</button></li>';
    }).join("");
  }

  function setupSwap() {
    swapSheet = makeSheet("swapSheet");
    $("swapClose").addEventListener("click", swapSheet.close);
    $("swapSearch").addEventListener("input", renderSwapChoices);
    $("swapRemove").addEventListener("click", function () { saveSwap(null); });
    $("swapList").addEventListener("click", function (ev) {
      var b = ev.target.closest("[data-i]");
      if (b) saveSwap(swapState.choices[parseInt(b.getAttribute("data-i"), 10)]);
    });
    $("swappedList").addEventListener("click", function (ev) {
      var b = ev.target.closest("[data-back]");
      if (!b) return;
      var k = b.getAttribute("data-back");
      withUndo([STORAGE_SHOP_SWAPS, STORAGE_SHOP_PLAN], "Aliment remis dans les propositions", function () {
        var swaps = loadSwaps();
        delete swaps[k];
        writeJSON(STORAGE_SHOP_SWAPS, swaps);
        if (!shopStarted()) newPlan((readJSON(STORAGE_SHOP_PLAN) || {}).seed || 0);
      }, refreshShopping);
    });
  }

  function shoppingText() {
    var list = shopState.list;
    if (!list) return "";
    var lines = ["Courses NaturaLift — " + SHOP_PERIODS[shopState.days], ""];
    SHOP_ORDER.forEach(function (cat) {
      var rows = list.groups[cat];
      if (!rows || !rows.length) return;
      lines.push(cat.toUpperCase());
      rows.forEach(function (r) { lines.push("☐ " + r.name + (r.prod && r.prod !== "Ton produit habituel" ? " : " + r.prod : "") + " — " + r.qty + (r.price ? " — " + (r.priceKind === "mine" ? "" : "≈ ") + euro(r.price) : "")); });
      lines.push("");
    });
    var custom = readJSON(STORAGE_SHOP_CUSTOM) || [];
    if (custom.length) {
      lines.push("AJOUTS PERSO");
      custom.forEach(function (c) { lines.push("☐ " + c.text); });
    }
    lines.push("", "Total : " + $("shopTotalValue").textContent);
    return lines.join("\n").trim();
  }

  function shareShopping() {
    var text = shopState.view === "meals" ? planText() : shoppingText();
    if (nativeApp() && nativeCall(function (n) { return n.share(text); })) return;
    if (navigator.share) {
      navigator.share({ title: shopState.view === "meals" ? "Repas" : "Liste de courses", text: text }).catch(function () {});
      return;
    }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(function () { showToast("Liste copiée"); }, function () { uiAlert(text); });
      return;
    }
    uiAlert(text);
  }

  /* ---------------------------------------------------------
     Mon magasin — produits de l'enseigne (Open Food Facts, voir ciqual.js),
     produits scannés, aliments introuvables dans ce magasin.
     --------------------------------------------------------- */
  // { brand, town, pick: {enseigne: {aliment: code ou ""}}, parked: {enseigne: changements}, pack: {idAliment: {b: enseigne, q, g}} }
  var STORAGE_STORE = "nl_store_v1";
  var STORES = { leclerc: "E.Leclerc", carrefour: "Carrefour", auchan: "Auchan", intermarche: "Intermarché", lidl: "Lidl", u: "Magasin U", aldi: "Aldi", monoprix: "Monoprix", autre: "Autre magasin" };

  // Aliment de la liste → produit à chercher en rayon : [type, mots, mots exclus].
  var STORE_TYPES = [
    ["petitspois", /petits? pois/], ["poischiches", /pois chiche/, /sec/], ["haricots", /haricots? verts?/],
    ["pates", /^(pates|coquillettes|spaghetti|penne|macaroni|fusilli)\b/, /tartiner|amande|brisee|feuilletee/], ["riz", /^riz\b/, /lait/], ["avoine", /avoine/, /boisson|lait|son/],
    ["quinoa", /quinoa/], ["semoule", /^semoule|^couscous/, /lait/], ["boulgour", /boulgour/], ["lentilles", /lentille/], ["pain", /^pain (complet|de mie complet)/], ["muesli", /muesli/],
    ["poulet", /(blanc|filet|escalope).*poulet/, /fume|tranche/], ["dinde", /(escalope|filet).*dinde/, /fume|tranche/], ["boeuf", /(boeuf hache|steak hache|hache.*boeuf).*5/, /15/], ["jambon", /^jambon (blanc|cuit)/],
    ["thon", /^thon\b(?!.*huile)/], ["saumon", /^saumon|filet de saumon/, /fume/], ["cabillaud", /cabillaud/], ["sardines", /sardine/], ["crevettes", /crevette/], ["oeufs", /^oeufs?\b(?!.*(blanc|jaune))/],
    ["fromageblanc", /fromage blanc/, /fruit|20|40/], ["skyr", /^skyr\b/, /fruit|vanille|fraise|myrtille/], ["yaourtgrec", /yaourt.*grec/], ["lait", /^lait.*(demi|1\/2)/], ["tofu", /^tofu/, /fume/],
    ["olive", /huile d.?olive/], ["colza", /huile de colza/], ["amandes", /^amandes?\b/], ["noisettes", /^noisettes?\b/], ["noix", /^noix\b/, /cajou|coco|pecan|bresil|muscade|macadamia/], ["cacahuete", /beurre de cacahuete/],
    ["brocoli", /^brocolis?\b/], ["epinards", /^epinards?\b/], ["confiture", /^confiture/], ["chocolat", /chocolat noir/]
  ];

  function loadStore() {
    var s = readJSON(STORAGE_STORE);
    if (!s || typeof s !== "object") s = {};
    if (!STORES.hasOwnProperty(s.brand)) s.brand = "";
    ["pick", "parked", "pack", "price"].forEach(function (k) { if (!s[k] || typeof s[k] !== "object") s[k] = {}; });
    s.town = s.town || "";
    if (!BUDGETS.hasOwnProperty(s.budget)) s.budget = "mid";
    return s;
  }

  function storeName(s) { return (s.brand === "autre" ? s.town || STORES.autre : STORES[s.brand] + (s.town ? " " + s.town : "")); }

  function storeType(name) {
    var n = normalizeText(name), cooked = /\bcuit(e|s|es)?\b/.test(n);
    for (var i = 0; i < STORE_TYPES.length; i++) {
      var t = STORE_TYPES[i];
      if (!t[1].test(n) || (t[2] && t[2].test(n))) continue;
      return cooked && t[0] !== "jambon" && t[0] !== "crevettes" ? null : t[0];
    }
    return null;
  }

  // Photos des emballages (Open Food Facts, CC BY-SA). Adresses trouvées en ligne gardées sur l'appareil.
  var STORAGE_PHOTOS = "nl_photos_v1";
  var PHOTO_BASE = "https://images.openfoodfacts.org/images/products/";

  function photoUrl(code, rev) {
    if (!rev) return (readJSON(STORAGE_PHOTOS) || {})[code] || "";
    if (rev.indexOf("https:") === 0) return rev;
    var c = ("0000000000000" + code).slice(-Math.max(13, code.length));
    return PHOTO_BASE + c.slice(0, 3) + "/" + c.slice(3, 6) + "/" + c.slice(6, 9) + "/" + c.slice(9) + "/front_" + rev + ".400.jpg";
  }

  function savePhoto(code, url) {
    if (typeof url !== "string" || url.indexOf(PHOTO_BASE) !== 0) return "";
    var map = readJSON(STORAGE_PHOTOS) || {};
    map[code] = url;
    writeJSON(STORAGE_PHOTOS, map);
    return url;
  }

  function thumbHtml(url) {
    return url ? '<img class="prod-thumb" src="' + escapeHtml(url.replace(".400.jpg", ".200.jpg")) + '" alt="" width="44" height="44" loading="lazy">' : "";
  }

  var photoSheet = null, photoRow = null;

  function showPhoto(url) {
    var img = $("photoImg");
    img.onload = function () { $("photoMsg").hidden = true; img.hidden = false; };
    img.onerror = function () {
      img.hidden = true;
      $("photoMsg").hidden = false;
      $("photoMsg").textContent = navigator.onLine === false ? "Pas de connexion : la photo ne peut pas s'afficher." : "Photo indisponible : pas encore de photo pour ce produit, ou réseau trop faible.";
    };
    img.src = url;
  }

  // Photo du produit en grand, pour le repérer en rayon.
  function openPhoto(key) {
    var row = null, groups = shopState.list.groups;
    for (var c in groups) if (groups.hasOwnProperty(c)) groups[c].forEach(function (r) { if (r.key === key) row = { r: r, cat: c }; });
    if (!row || !row.r.code) return;
    photoRow = row;
    $("photoTitle").textContent = row.r.title || row.r.name;
    $("photoInfo").textContent = "À prendre : " + row.r.qty + (row.r.price ? " · " + (row.r.priceKind === "mine" ? "" : "≈ ") + euro(row.r.price) : "");
    $("photoImg").hidden = true;
    $("photoImg").alt = "Photo de " + (row.r.title || row.r.name);
    $("photoMsg").hidden = false;
    $("photoMsg").textContent = "Chargement de la photo…";
    photoSheet.open();
    if (row.r.photo) { showPhoto(row.r.photo); return; }
    var code = row.r.code;
    fetch(OFF_API_BASE + encodeURIComponent(code) + ".json?fields=image_front_url").then(function (r) { return r.json(); }).then(function (d) {
      var url = savePhoto(code, d && d.product && d.product.image_front_url);
      if (photoRow && photoRow.r.code === code) showPhoto(url || "data:,");
      if (url) refreshShopping();
    }).catch(function () { if (photoRow && photoRow.r.code === code) showPhoto("data:,"); });
  }

  // Produits proposés pour un aliment : [{ code, name, brand, q, g, photo }].
  function storeProducts(s, name) {
    var all = window.STORE_PRODUCTS && window.STORE_PRODUCTS[s.brand], t = all && storeType(name);
    return (t && all[t] || []).map(function (p) { return { code: p[0], name: p[1], brand: p[2], q: p[3], g: p[4], photo: photoUrl(p[0], p[5]), price: p[6] || 0 }; });
  }

  // Le produit à acheter pour une ligne de la liste, ou null (vendu au poids, inconnu…).
  function storeProductFor(s, id, name, total) {
    var pack = s.pack[id];
    var own = findFoodById(loadFoods(), id);
    if (pack && pack.b === s.brand) return { mine: true, name: name, q: pack.q, g: pack.g, code: own && own.barcode, photo: own && own.barcode ? photoUrl(own.barcode) : "" };
    if (own && own.barcode) return null; // déjà un produit précis
    var list = storeProducts(s, name), pick = (s.pick[s.brand] || {})[id];
    if (pick === "") return null;
    return list.filter(function (p) { return p.code === pick; })[0] || (list.length ? budgetProduct(s, list, name, total) : null);
  }

  // Ajoute à une ligne de la liste le produit et le nombre de paquets.
  function storeRow(s, row, total) {
    var p = storeProductFor(s, row.key, row.name, total);
    row.total = total;
    if (!p || !(p.g > 0)) {
      var own = findFoodById(loadFoods(), row.key);
      if (own && own.barcode) { row.code = own.barcode; row.photo = photoUrl(own.barcode); }
      return row;
    }
    row.code = p.code;
    row.photo = p.photo;
    row.title = p.mine ? row.name : p.name + (p.brand ? " — " + p.brand : "");
    row.need = /œuf/.test(row.qty) ? row.qty : total >= 1000 ? fmtNum(Math.ceil(total / 100) / 10) + " kg" : Math.ceil(total / 10) * 10 + " g";
    row.packN = Math.max(1, Math.ceil(total / p.g - 0.05));
    row.packG = p.g;
    row.packQ = p.q;
    row.packPrice = p.price || (p.mine ? (storeProducts(s, row.name).filter(function (x) { return x.code === p.code && x.g === p.g; })[0] || {}).price : 0);
    row.qty = row.packN + " × " + p.q;
    row.prod = p.mine ? "Ton produit habituel" : p.name + (p.brand && normalizeText(p.name).indexOf(normalizeText(p.brand)) < 0 ? " (" + p.brand + ")" : "");
    return row;
  }

  /* ---------------------------------------------------------
     Prix — relevés en magasin en France (Open Prices, voir ciqual.js), sinon
     estimation d'après des produits proches, ou prix saisi par l'utilisateur.
     --------------------------------------------------------- */
  // Fruits et légumes vendus au poids : [clé, mots].
  var FRESH_TYPES = [
    ["pdt", /^pommes? de terre/], ["pommes", /^pommes?\b/], ["bananes", /^bananes?\b/], ["carottes", /^carottes?\b/], ["courgettes", /^courgettes?\b/], ["clementines", /^(clementine|mandarine)s?\b/],
    ["brocoli", /^brocolis?\b/], ["tomates", /^tomates?\b/], ["oranges", /^oranges?\b/], ["kiwis", /^kiwis?\b/], ["poires", /^poires?\b/], ["fraises", /^fraises?\b/], ["raisin", /^raisins?\b/],
    ["poivrons", /^poivrons?\b/], ["epinards", /^epinards?\b/], ["choufleur", /^chou.?fleur/], ["champignons", /^champignons?\b/], ["concombre", /^concombres?\b/], ["avocat", /^avocats?\b/],
    ["patatedouce", /^patates? douces?/], ["haricots", /^haricots? verts?/], ["citron", /^citrons?\b/], ["oignon", /^oignons?\b/]
  ];

  function euro(v) { return v.toFixed(2).replace(".", ",") + " €"; }

  // Prix au kilo habituel d'un aliment dans cette enseigne (ou en général), ou 0.
  function kiloPrice(brand, name, fresh) {
    var P = window.STORE_PRICES, n = normalizeText(name), t = null, g;
    if (!P) return 0;
    if (fresh && !/\b(cuite?s?|seche?s?|secs?|jus|compote|puree|conserve|surgele)/.test(n)) FRESH_TYPES.some(function (f) { if (f[1].test(n)) t = f[0]; return t; });
    g = t && P.fresh[t] && P.fresh[t].all ? P.fresh[t] : P.kg[storeType(name)];
    return g ? g[brand] || g.all || 0 : 0;
  }

  // Ajoute à une ligne : price (total de la ligne), priceKind ("mine", "seen", "est"), priceKey, priceG, priceLabel.
  function priceRow(s, row, total, portion) {
    var egg = !row.packG && portion && /œuf/.test(portion.label);
    var grams = row.packG ? row.packN * row.packG : Math.max(50, Math.ceil(total / 50) * 50);
    row.priceKey = row.packG && row.code || row.key;
    row.priceG = row.packG || (egg ? 12 * portion.grams : 1000);
    row.priceLabel = row.packG ? "un paquet de " + row.packQ : egg ? "12 œufs" : "1 kg";
    var mine = (s.price[s.brand || "-"] || {})[row.priceKey], kg;
    if (mine) {
      row.price = row.packG ? row.packN * mine : grams / row.priceG * mine;
      row.priceKind = "mine";
    } else if (row.packPrice) {
      row.price = row.packN * row.packPrice;
      row.priceKind = "seen";
    } else if ((kg = kiloPrice(s.brand, row.name, !row.packG))) {
      row.price = grams / 1000 * kg;
      row.priceKind = "est";
    }
    return row;
  }

  function priceHtml(key, price, kind) {
    return '<button type="button" class="shop-price' + (price ? "" : " no-price") + '" data-price="' + escapeHtml(key) + '">' + (price ? (kind === "mine" ? "" : "≈ ") + euro(price) : "+ prix") + '</button>';
  }

  // Toutes les lignes qui ont (ou pourraient avoir) un prix, ajouts perso compris.
  function pricedRows() {
    var s = loadStore(), out = [], g = shopState.list.groups;
    SHOP_ORDER.forEach(function (c) { (g[c] || []).forEach(function (r) { out.push(r); }); });
    (readJSON(STORAGE_SHOP_CUSTOM) || []).forEach(function (c) {
      var key = "c:" + c.id, v = (s.price[s.brand || "-"] || {})[key];
      out.push({ key: key, name: c.text, custom: true, priceKey: key, priceLabel: c.text, price: v, priceKind: v ? "mine" : "" });
    });
    return out;
  }

  function renderShopTotal() {
    var sum = 0, cart = 0, n = { mine: 0, seen: 0, est: 0 }, none = 0, checked = loadShopChecked(), all = 0, got = 0;
    pricedRows().forEach(function (r) {
      all++;
      if (checked[r.key]) got++;
      if (!r.price) { none++; return; }
      sum += r.price;
      n[r.priceKind]++;
      if (checked[r.key]) cart += r.price;
    });
    $("shopTotalValue").textContent = (n.seen || n.est ? "≈ " : "") + euro(sum);
    $("shopProgress").style.width = (all ? got / all * 100 : 0) + "%";
    $("shopCount").textContent = got === 0 ? all + " articles à prendre" : got >= all ? "Tout est pris ✓" : got + " sur " + all + " dans le panier";
    $("shopTotalCart").hidden = !(cart > 0);
    $("shopTotalCart").textContent = "Déjà coché : " + euro(cart) + " · reste " + euro(Math.max(0, sum - cart));
    var parts = [];
    if (n.mine) parts.push(n.mine + (n.mine > 1 ? " prix à toi" : " prix à toi"));
    if (n.seen) parts.push(n.seen + (n.seen > 1 ? " prix relevés" : " prix relevé") + " dans des magasins en France");
    if (n.est) parts.push(n.est + (n.est > 1 ? " estimés" : " estimé") + " d'après des produits proches");
    if (none) parts.push(none + " sans prix, non compté" + (none > 1 ? "s" : ""));
    $("shopTotalNote").textContent = parts.join(", ") + ". Le prix de ton magasin peut être différent : touche un prix pour le corriger.";
    return sum;
  }

  // Saisir le vrai prix : retenu pour cette enseigne.
  function askPrice(key) {
    var row = pricedRows().filter(function (r) { return r.key === key; })[0];
    if (!row) return;
    uiPrompt((row.custom ? "Prix de « " + row.name + " » (en €)" : (row.title || row.name) + " : prix pour " + row.priceLabel + " (en €)") + (row.priceKind === "mine" ? ". Mets 0 pour l'effacer." : ""), "Ex : 1,99", function (text) {
      var v = parseNum(text.replace(/€/g, ""));
      if (isNaN(v) || v < 0 || v > 1000) { uiAlert("Écris un prix en euros, par exemple 1,99."); return; }
      withUndo([STORAGE_STORE], v ? "Prix enregistré" : "Prix effacé", function () {
        var s = loadStore(), b = s.brand || "-";
        s.price[b] = s.price[b] || {};
        if (v) s.price[b][row.priceKey] = Math.round(v * 100) / 100; else delete s.price[b][row.priceKey];
        // Le produit dont on donne le prix est celui qu'on achète : il reste proposé.
        if (v && storeProducts(s, row.name).some(function (p) { return p.code === row.priceKey; })) (s.pick[b] = s.pick[b] || {})[row.key] = row.priceKey;
        writeJSON(STORAGE_STORE, s);
      }, refreshShopping);
    });
  }

  /* ---------------------------------------------------------
     Budget des courses : "low", "mid" (réglage de départ) ou "high". Change les
     aliments proposés et les produits du magasin, pas les cibles.
     --------------------------------------------------------- */
  var BUDGETS = { low: "Bas", mid: "Moyen", high: "Élevé" };
  var BUDGET_NOTES = {
    low: "Aliments et paquets les moins chers, protéines au plus près de ta cible.",
    mid: "La liste habituelle, sans chercher le moins cher.",
    high: "Plus de variété, de poisson et de viande, et des produits bio ou fermiers quand il y en a."
  };
  var QUALITY_RE = /\bbio\b|biologique|fermier|label rouge|sauvage|plein air|\baop\b/;

  // Prix d'un paquet : le tien, sinon relevé, sinon estimé au kilo (0 = inconnu).
  function packCost(s, name, p) {
    return (s.price[s.brand || "-"] || {})[p.code] || p.price || p.g / 1000 * kiloPrice(s.brand, name, false);
  }

  // Produit proposé d'office pour `total` grammes, selon le budget.
  function budgetProduct(s, list, name, total) {
    if (s.budget === "high") return list.filter(function (p) { return QUALITY_RE.test(normalizeText(p.name + " " + p.brand)); })[0] || list[0];
    if (s.budget !== "low") return list[0];
    var best = null, min = Infinity;
    list.forEach(function (p) {
      var c = packCost(s, name, p) * (total > 0 ? Math.max(1, Math.ceil(total / p.g - 0.05)) : 1000 / p.g);
      if (c > 0 && c < min) { min = c; best = p; }
    });
    return best || list[0];
  }

  // Prix au kilo d'un aliment avec le produit qu'on achèterait (0 = inconnu).
  function foodCost(s, id, name) {
    var p = storeProductFor(s, id, name);
    if (p && p.g > 0) return packCost(s, name, p) / p.g * 1000;
    return (s.price[s.brand || "-"] || {})[id] || kiloPrice(s.brand, name, true);
  }

  function rowsTotal(list) {
    var t = 0;
    for (var c in list.groups) if (list.groups.hasOwnProperty(c)) list.groups[c].forEach(function (r) { t += r.price || 0; });
    return t;
  }

  // Les trois budgets, avec le total estimé de chacun.
  function renderBudget(plan) {
    var s = loadStore(), cur = s.budget, extra = 0;
    pricedRows().forEach(function (r) { if (r.custom) extra += r.price || 0; });
    Object.keys(BUDGETS).forEach(function (b) {
      var t;
      if (b === cur) t = rowsTotal(shopState.list);
      else { s.budget = b; t = rowsTotal(listFromPlan(buildPlan(plan.days, plan.vary, plan.seed, s), s)); }
      $("budget_" + b).checked = b === cur;
      $("budgetPrice_" + b).textContent = "≈ " + Math.round(t + extra) + " €";
    });
    $("budgetNote").textContent = BUDGET_NOTES[cur];
  }

  function setupBudget() {
    $("shopBudget").addEventListener("change", function (ev) {
      var v = ev.target.value, cur = loadStore().budget;
      $("budget_" + cur).checked = true; // reste comme avant si on annule
      confirmRemake(function () {
        withUndo([STORAGE_STORE, STORAGE_SHOP_PLAN, STORAGE_SHOP_CHECKED], "Budget " + BUDGETS[v].toLowerCase() + " : liste refaite", function () {
          var s = loadStore();
          s.budget = v;
          writeJSON(STORAGE_STORE, s);
          newPlan((readJSON(STORAGE_SHOP_PLAN) || {}).seed || 0);
        }, refreshShopping);
      });
    });
  }

  function renderStoreBar() {
    var s = loadStore();
    $("storeBtn").textContent = s.brand ? "Mon magasin : " + storeName(s) : "Choisir mon magasin";
    $("storeNote").hidden = !s.brand;
    $("storeNote").textContent = s.brand === "autre" ?
      "Je n'ai pas de produits tout prêts pour ce magasin : scanne les tiens avec « Changer », la liste les retiendra." :
      "Touche une photo pour l'agrandir. Exemples de produits de l'enseigne (Open Food Facts). Les stocks de ton magasin ne sont pas connus.";
  }

  var storeSheet = null;

  function openStore() {
    var s = loadStore();
    $("storeBrand").value = s.brand;
    $("storeTown").value = s.town;
    storeSheet.open();
  }

  // Les aliments « introuvables » et les produits scannés dépendent du magasin : on les range en changeant d'enseigne.
  function saveStore() {
    var s = loadStore(), old = s.brand, brand = $("storeBrand").value, town = $("storeTown").value.trim().slice(0, 40);
    storeSheet.close();
    withUndo([STORAGE_STORE, STORAGE_SHOP_SWAPS, STORAGE_SHOP_PLAN, STORAGE_SHOP_CHECKED], brand ? "Magasin enregistré" : "Magasin retiré", function () {
      s.brand = brand;
      s.town = brand ? town : "";
      if (brand !== old) {
        var swaps = loadSwaps(), park = {};
        Object.keys(swaps).forEach(function (k) { if (swaps[k].store) { park[k] = swaps[k]; delete swaps[k]; } });
        var moved = Object.keys(park).length > 0, back = s.parked[brand || "-"] || {};
        s.parked[old || "-"] = park;
        delete s.parked[brand || "-"];
        Object.keys(back).forEach(function (k) { if (!swaps.hasOwnProperty(k)) { swaps[k] = back[k]; moved = true; } });
        writeJSON(STORAGE_SHOP_SWAPS, swaps);
        writeJSON(STORAGE_STORE, s);
        if (moved && !shopStarted()) newPlan((readJSON(STORAGE_SHOP_PLAN) || {}).seed || 0);
      } else writeJSON(STORAGE_STORE, s);
    }, refreshShopping);
  }

  // Dans la fenêtre « Changer » : les produits du magasin pour cet aliment.
  function renderStoreChoices() {
    var s = loadStore(), list = s.brand ? storeProducts(s, swapState.name) : [], cur = storeProductFor(s, swapState.key, swapState.name, swapState.total);
    var own = findFoodById(loadFoods(), swapState.key);
    if (own && own.barcode) list = [];
    $("swapMissing").hidden = !s.brand;
    $("swapMissing").textContent = "Pas dans mon magasin : propose autre chose";
    $("storeChoices").innerHTML = !list.length ? "" : '<p class="add-meal-total">Produit à acheter chez ' + escapeHtml(storeName(s)) + ' :</p><ul class="swap-list">' +
      list.concat([{ code: "", name: "Autre marque, ou au poids", q: "" }]).map(function (p) {
        var on = cur ? cur.code === p.code : p.code === "";
        return '<li><button type="button" class="swap-choice' + (on ? ' swap-on' : '') + '" aria-pressed="' + on + '" data-pick="' + escapeHtml(p.code) + '">' + thumbHtml(p.photo) + '<span class="pick-text"><span>' + escapeHtml(p.name) + '</span>' +
          (p.q ? '<small>' + escapeHtml((p.brand ? p.brand + " · " : "") + p.q + (p.price ? " · ≈ " + euro(p.price) : "")) + '</small>' : '') + '</span></button></li>';
      }).join("") + '</ul>';
  }

  function pickProduct(code) {
    var key = swapState.key;
    swapSheet.close();
    withUndo([STORAGE_STORE], code ? "Produit choisi" : "Produit retiré", function () {
      var s = loadStore();
      (s.pick[s.brand] = s.pick[s.brand] || {})[key] = code;
      writeJSON(STORAGE_STORE, s);
    }, refreshShopping);
  }

  // Scanner le produit qu'on achète vraiment : il remplace l'aliment, avec son format et ses valeurs.
  function scanMyProduct() {
    var key = swapState.key, name = swapState.name;
    swapSheet.close();
    openScanner(function (barcode) {
      var local = findFoodByBarcode(loadFoods(), barcode);
      showToast("Recherche du produit…");
      lookupOpenFoodFacts(barcode, function (r) {
        if (!r.found && !local) {
          uiAlert(r.networkError ? "Impossible de contacter Open Food Facts. Vérifie ta connexion et réessaie." :
            "Ce produit n'est pas dans Open Food Facts (code " + barcode + "). Ajoute-le d'abord dans Aliments, puis choisis-le ici.");
          return;
        }
        var food = local || { id: genId("food"), name: r.name.slice(0, 120), kcal: r.kcal, protein: r.protein, fat: r.fat, carbs: r.carbs, barcode: barcode };
        if (!(food.kcal > 0)) {
          uiAlert("Les valeurs de ce produit sont incomplètes. Ajoute-le d'abord dans Aliments en les complétant, puis choisis-le ici.");
          return;
        }
        if (!local && r.fiber !== undefined && r.fiber !== null) food.fiber = r.fiber;
        if (!local && r.portion) food.portion = r.portion;
        var pack = r.found && r.packG ? { q: r.packQ, g: r.packG } : null;
        uiConfirm("Utiliser « " + food.name + " »" + (pack ? " (" + pack.q + ")" : "") + " à la place de « " + name + " » ?", "Utiliser", function () {
          if (r.found) savePhoto(barcode, r.photo);
          saveSwap(food, { key: key, name: name, store: true, pack: pack, add: !local });
        });
      });
    });
  }

  // Format indiqué sur Open Food Facts : { packQ: "500 g", packG: 500 }.
  function offPack(p) {
    var g = parseNum(p.product_quantity), unit = String(p.product_quantity_unit || "g").toLowerCase();
    if (isNaN(g) || g < 20 || g > 10000) return {};
    g = round(g);
    var u = unit === "ml" ? ["ml", "L"] : ["g", "kg"];
    return { packG: g, packQ: g >= 1000 ? fmtNum(Math.round(g / 10) / 100) + " " + u[1] : g + " " + u[0] };
  }

  function cleanSwaps(src) {
    var out = {};
    Object.keys(src && typeof src === "object" ? src : {}).slice(0, 500).forEach(function (k) {
      var v = src[k], name = v && cleanStr(v.name, 120);
      if (!name || k.length > 140 || k === "__proto__") return;
      out[k] = { name: name, to: v.to ? cleanFood(v.to) : null };
      if (v.store === true) out[k].store = true;
    });
    return out;
  }

  function cleanStore(src) {
    var s = { brand: STORES.hasOwnProperty(src.brand) ? src.brand : "", town: cleanStr(src.town, 40) || "", pick: {}, parked: {}, pack: {}, price: {}, budget: BUDGETS.hasOwnProperty(src.budget) ? src.budget : "mid" };
    Object.keys(STORES).concat("-").forEach(function (b) {
      var p = src.pick && src.pick[b];
      if (p && typeof p === "object") {
        s.pick[b] = {};
        Object.keys(p).slice(0, 500).forEach(function (k) { if (k.length <= 140 && k !== "__proto__" && /^\d{0,14}$/.test(p[k])) s.pick[b][k] = String(p[k]); });
      }
      var pr = src.price && src.price[b];
      if (pr && typeof pr === "object") {
        s.price[b] = {};
        Object.keys(pr).slice(0, 1000).forEach(function (k) { var v = cleanNum(pr[k], 0.01, 1000); if (v && k.length <= 140 && k !== "__proto__") s.price[b][k] = v; });
      }
      if (src.parked && src.parked[b]) s.parked[b] = cleanSwaps(src.parked[b]);
    });
    Object.keys(src.pack && typeof src.pack === "object" ? src.pack : {}).slice(0, 1000).forEach(function (k) {
      var v = src.pack[k], q = v && cleanStr(v.q, 20), g = v && cleanNum(v.g, 1, 20000);
      if (q && g && ID_RE.test(k)) s.pack[k] = { b: STORES.hasOwnProperty(v.b) ? v.b : "", q: q, g: g };
    });
    return s;
  }

  function setupStore() {
    storeSheet = makeSheet("storeSheet");
    photoSheet = makeSheet("photoSheet");
    $("photoClose").addEventListener("click", photoSheet.close);
    $("photoChange").addEventListener("click", function () { var p = photoRow; photoSheet.close(); openSwap(p.r.key, p.cat); });
    $("shopLists").addEventListener("click", function (ev) {
      var pr = ev.target.closest("[data-price]");
      if (pr) { ev.preventDefault(); askPrice(pr.getAttribute("data-price")); return; }
      var b = ev.target.closest("[data-photo]");
      if (b) { ev.preventDefault(); openPhoto(b.getAttribute("data-photo")); }
    });
    // Photo absente ou hors connexion : on retire la miniature cassée.
    document.addEventListener("error", function (ev) { if (ev.target && ev.target.classList && ev.target.classList.contains("prod-thumb")) ev.target.hidden = true; }, true);
    $("storeBrand").innerHTML = '<option value="">Aucun</option>' + Object.keys(STORES).map(function (k) { return '<option value="' + k + '">' + escapeHtml(STORES[k]) + '</option>'; }).join("");
    $("storeBtn").addEventListener("click", openStore);
    $("storeClose").addEventListener("click", storeSheet.close);
    $("storeForm").addEventListener("submit", function (ev) { ev.preventDefault(); saveStore(); });
    $("swapMissing").addEventListener("click", function () { saveSwap(null, { store: true }); });
    $("swapScan").addEventListener("click", scanMyProduct);
    $("storeChoices").addEventListener("click", function (ev) {
      var b = ev.target.closest("[data-pick]");
      if (b) pickProduct(b.getAttribute("data-pick"));
    });
  }

  function setupShopping() {
    setupSwap();
    setupStore();
    setupBudget();
    setupPlan();
    var days = readJSON(STORAGE_SHOP_DAYS);
    if (SHOP_PERIODS.hasOwnProperty(days)) shopState.days = days;
    $("shopDays").addEventListener("change", function () {
      var v = parseInt($("shopDays").value, 10) || 7;
      $("shopDays").value = String(shopState.days); // reste comme avant si on annule
      confirmRemake(function () {
        shopState.days = v;
        writeJSON(STORAGE_SHOP_DAYS, v);
        $("planDays").innerHTML = "";
        refreshShopping();
      });
    });
    $("shopShare").addEventListener("click", shareShopping);
    $("shopReset").addEventListener("click", function () {
      withUndo([STORAGE_SHOP_CHECKED], "Cases décochées", function () { saveShopChecked({}); }, refreshShopping);
    });
    $("shopAddForm").addEventListener("submit", function (e) {
      e.preventDefault();
      var text = $("shopAddInput").value.trim().slice(0, 80);
      if (!text) return;
      var custom = readJSON(STORAGE_SHOP_CUSTOM) || [];
      custom.push({ id: genId("shop"), text: text });
      writeJSON(STORAGE_SHOP_CUSTOM, custom);
      $("shopAddInput").value = "";
      refreshShopping();
    });
    $("goToCalcFromShop").addEventListener("click", openSettings);
  }

  /* ---------------------------------------------------------
     Navigation (barre du bas)
     --------------------------------------------------------- */

  var TAB_PANELS = { track: "panel-track", history: "panel-history", weight: "panel-weight", shop: "panel-shop", foods: "panel-foods" };
  var activeTab = "track";

  function refreshActiveTab() {
    if (activeTab === "track") refreshTracker();
    if (activeTab === "history") refreshHistory();
    if (activeTab === "weight") refreshWeightPanel();
    if (activeTab === "shop") refreshShopping();
    if (activeTab === "foods") {
      refreshFoodsPanel();
      refreshFavoritesManage();
      refreshBackupInfo();
    }
  }

  function switchTab(tabName) {
    // Re-toucher "Aujourd'hui" quand on y est déjà ramène à aujourd'hui.
    if (tabName === "track" && activeTab === "track" && trackState.dateKey) trackState.dateKey = null;

    var items = document.querySelectorAll(".nav-item");
    for (var i = 0; i < items.length; i++) {
      var isActive = items[i].getAttribute("data-tab") === tabName;
      items[i].classList.toggle("active", isActive);
      if (isActive) items[i].setAttribute("aria-current", "page");
      else items[i].removeAttribute("aria-current");
    }

    for (var key in TAB_PANELS) {
      if (!TAB_PANELS.hasOwnProperty(key)) continue;
      var panelEl = $(TAB_PANELS[key]);
      var isTarget = key === tabName;
      panelEl.hidden = !isTarget;
      panelEl.classList.toggle("active", isTarget);
    }

    if (tabName === "foods" && activeTab !== "foods") closeFoodEditForm();
    activeTab = tabName;
    $("fabAdd").hidden = true;
    hideToast();
    refreshActiveTab();
    window.scrollTo(0, 0);
  }

  /* ---------------------------------------------------------
     Bouton « retour » du téléphone : ferme la fenêtre ouverte au lieu
     de quitter l'appli.
     --------------------------------------------------------- */

  var backStack = [], ignorePop = 0;

  function pushBack(closeFn) {
    if (backStack.indexOf(closeFn) >= 0) return;
    backStack.push(closeFn);
    try { window.history.pushState({ nl: backStack.length }, ""); } catch (e) { /* noop */ }
  }

  function popBack(closeFn) {
    var i = backStack.indexOf(closeFn);
    if (i < 0) return; // déjà retirée : fermeture demandée par le bouton retour
    backStack.splice(i, 1);
    ignorePop++;
    try { window.history.back(); } catch (e) { ignorePop--; }
  }

  function setupBack() {
    try { window.history.scrollRestoration = "manual"; } catch (e) { /* noop */ }
    window.addEventListener("popstate", function () {
      if (ignorePop > 0) { ignorePop--; return; }
      var fn = backStack.pop();
      if (fn) fn();
    });
  }

  function makeSheet(id) {
    function close() {
      $(id).hidden = true;
      document.body.classList.remove("no-scroll");
      popBack(close);
    }
    return {
      open: function () {
        $(id).hidden = false;
        $(id).scrollTop = 0;
        document.body.classList.add("no-scroll");
        pushBack(close);
      },
      close: close
    };
  }

  /* ---------------------------------------------------------
     Repas de la journée
     --------------------------------------------------------- */

  var MEALS = [
    { id: "b", label: "Petit-déj" },
    { id: "l", label: "Midi" },
    { id: "s", label: "Collation" },
    { id: "d", label: "Soir" }
  ];

  function mealById(id) {
    for (var i = 0; i < MEALS.length; i++) if (MEALS[i].id === id) return MEALS[i];
    return null;
  }

  function defaultMeal() {
    var d = new Date(), h = d.getHours() + d.getMinutes() / 60;
    if (h < 4) return "d";
    if (h < 10.5) return "b";
    if (h < 15) return "l";
    if (h < 18.5) return "s";
    return "d";
  }

  var addState = { meal: "l" };
  var addSheet = null, bodySheet = null;

  function refreshAddSheet() {
    var r = getDayRecord(currentDayKey());
    var t = sumEntries(r ? r.entries.filter(function (e) { return e.meal === addState.meal; }) : []);
    $("addMealTotal").textContent = mealById(addState.meal).label + (currentDayKey() === todayKey() ? "" : " · " + dayLabel(currentDayKey())) +
      " : " + (t.kcal ? round(t.kcal).toLocaleString("fr-FR") + " kcal · " + round(t.protein) + " g de protéines" : "rien pour l'instant");
  }

  /* ---------------------------------------------------------
     Au resto : un plat, une taille, des à-côtés, sans rien peser.
     Chaque plat est une assiette type : [dessin, nom, [[code Ciqual, grammes], …], autres mots].
     L'huile (17270) ou le beurre (16400) ajoutés comptent la cuisine de resto.
     --------------------------------------------------------- */
  var RESTO = [
    ["🍕", "Pizza", [["25516", 400]], "margherita reine 4 fromages calzone"],
    ["🍔", "Burger", [["25414", 260]], "hamburger cheeseburger"],
    ["🍔", "Burger de fast-food", [["25413", 110]], "hamburger mcdo burger king quick"],
    ["🍗", "Burger au poulet", [["25502", 220]], "kfc chicken"],
    ["🥙", "Kebab", [["25428", 350]], "grec doner sandwich"],
    ["🌯", "Tacos français", [["7815", 100], ["6585", 120], ["4032", 80], ["25509", 60]], "o'tacos viande sauce fromagere"],
    ["🌯", "Burrito ou fajitas", [["25459", 350]], "mexicain tex mex"],
    ["🥖", "Sandwich baguette", [["25543", 230]], "jambon beurre boulangerie poulet crudites"],
    ["🥪", "Panini ou croque", [["25501", 200]], "croque monsieur madame"],
    ["🌯", "Wrap", [["25647", 220]], "poulet crudites"],
    ["🍗", "Nuggets ou poulet frit", [["36027", 160]], "kfc tenders wings mcdo"],
    ["🥩", "Steak frites", [["6110", 180], ["4032", 200], ["16400", 10]], "entrecote bavette viande boeuf"],
    ["🍗", "Poulet rôti et frites", [["36005", 200], ["4032", 200]], "volaille cuisse"],
    ["🥩", "Viande, féculent et légumes", [["6585", 150], ["9104", 180], ["20499", 120], ["17270", 15]], "assiette plat du jour riz boeuf porc agneau"],
    ["🍲", "Viande en sauce et riz", [["25172", 250], ["9104", 200], ["17270", 10]], "blanquette bourguignon plat du jour"],
    ["🐟", "Poisson, féculent et légumes", [["26140", 160], ["9104", 180], ["20499", 120], ["17270", 15]], "saumon cabillaud plat du jour"],
    ["🐟", "Fish and chips", [["25416", 60], ["26249", 130], ["4032", 200], ["17270", 15]], "poisson pane frites"],
    ["🦪", "Moules frites", [["10082", 300], ["4032", 200]], "marinieres"],
    ["🍝", "Pâtes carbonara", [["25135", 420], ["17270", 5]], "spaghetti tagliatelles creme"],
    ["🍝", "Pâtes bolognaise", [["25085", 420], ["17270", 10]], "spaghetti"],
    ["🍝", "Lasagnes", [["25081", 420], ["17270", 5]], "cannelloni"],
    ["🍚", "Risotto", [["25187", 380], ["16400", 15]], "champignon parmesan"],
    ["🍣", "Sushis et makis (12)", [["25456", 360]], "japonais california"],
    ["🍜", "Ramen ou soupe de nouilles", [["9816", 180], ["6585", 70], ["22500", 50], ["25972", 400], ["17270", 15]], "japonais pho udon"],
    ["🥢", "Bo bun", [["9124", 200], ["6585", 100], ["25616", 120], ["25674", 80], ["17270", 10]], "vietnamien nems vermicelles"],
    ["🥡", "Nouilles sautées", [["9085", 400], ["17270", 10]], "asiatique chinois thai wok pad thai"],
    ["🥡", "Riz cantonais et viande", [["25088", 250], ["25172", 180]], "chinois asiatique traiteur"],
    ["🥟", "Nems (4)", [["25674", 200]], "chinois vietnamien rouleaux"],
    ["🍛", "Curry et riz", [["25174", 280], ["9125", 200], ["17270", 10]], "indien thai poulet tikka coco"],
    ["🥗", "Poke bowl", [["9104", 200], ["26036", 100], ["13004", 50], ["25616", 100], ["17270", 10]], "saumon bowl hawaien"],
    ["🍲", "Couscous", [["25127", 550]], "royal merguez semoule"],
    ["🍲", "Tajine", [["25204", 400], ["17270", 10]], "marocain poulet agneau"],
    ["🥗", "Salade composée", [["25669", 350]], "chevre landaise nicoise"],
    ["🥗", "Salade César", [["25628", 350]], "poulet"],
    ["🥞", "Galette complète", [["25562", 250]], "crepe bretonne sarrasin jambon fromage oeuf"],
    ["🍳", "Omelette et frites", [["22511", 200], ["4032", 150]], "oeufs brasserie"],
    ["🧀", "Tartiflette", [["25137", 400]], "savoyard reblochon"],
    ["🧀", "Fondue ou raclette", [["25509", 200], ["7000", 150]], "savoyard fromage pain"],
    ["🥬", "Choucroute", [["25003", 550]], "alsacien brasserie"],
    ["🫘", "Cassoulet", [["25099", 450]], "canard sud ouest"],
    ["🌶️", "Chili con carne et riz", [["25111", 300], ["9104", 180], ["17270", 10]], "mexicain"],
    ["🥧", "Quiche ou tarte salée", [["25573", 180]], "lorraine boulangerie"]
  ];
  var RESTO_EXTRAS = [
    ["🥗", "Entrée", [["25666", 150]]], ["🍟", "Frites", [["4032", 150]]], ["🥖", "Pain", [["7000", 50]]], ["🥫", "Sauce", [["11054", 25]]],
    ["🍰", "Dessert", [["24999", 120]]], ["🥤", "Soda 33 cl", [["18018", 330]]], ["🍺", "Bière 25 cl", [["5001", 250]]], ["🍷", "Verre de vin", [["5214", 125]]]
  ];
  var RESTO_SIZES = { s: ["Petite", 0.7], m: ["Normale", 1], l: ["Grosse", 1.4] };
  var restoState = { dish: null, size: "m", extras: {} };

  // Valeurs d'une assiette (ou null si la table Ciqual manque).
  function restoTotals(parts, factor) {
    var db = getCiqual() || [], t = { grams: 0, kcal: 0, protein: 0, fat: 0, carbs: 0, fiber: 0 }, ok = true;
    parts.forEach(function (p) {
      var f = db.filter(function (x) { return x.code === p[0]; })[0], g = p[1] * factor;
      if (!f) { ok = false; return; }
      t.grams += g;
      ["kcal", "protein", "fat", "carbs"].forEach(function (k) { t[k] += f[k] * g / 100; });
      if (f.fiber === null) t.fiber = null; else if (t.fiber !== null) t.fiber += f.fiber * g / 100;
    });
    return ok ? t : null;
  }

  // Lignes du journal pour le choix en cours : le plat, puis chaque à-côté.
  function restoEntries() {
    var out = [], d = RESTO[restoState.dish];
    if (!d) return out;
    function add(name, parts, factor) {
      var t = restoTotals(parts, factor), k = t && 100 / t.grams;
      if (!t) return;
      var e = { name: name + " (estimé)", kcal: round(t.kcal), protein: round1(t.protein), fat: round1(t.fat), carbs: round1(t.carbs), grams: round(t.grams), resto: true,
        per100: { kcal: round1(t.kcal * k), protein: round1(t.protein * k), fat: round1(t.fat * k), carbs: round1(t.carbs * k) } };
      if (t.fiber !== null) { e.fiber = round1(t.fiber); e.per100.fiber = round1(t.fiber * k); }
      out.push(e);
    }
    add(d[1], d[2], RESTO_SIZES[restoState.size][1]);
    RESTO_EXTRAS.forEach(function (x, i) { if (restoState.extras[i]) add(x[1], x[2], 1); });
    return out;
  }

  function renderRestoList() {
    var q = normalizeText($("restoSearch").value), html = "";
    RESTO.forEach(function (d, i) {
      if (q && !q.split(" ").every(function (w) { return normalizeText(d[1] + " " + d[3]).indexOf(w) >= 0; })) return;
      html += '<button type="button" class="resto-dish" data-dish="' + i + '"><span aria-hidden="true">' + d[0] + '</span>' + escapeHtml(d[1]) + '</button>';
    });
    $("restoList").innerHTML = html;
    $("restoNone").hidden = !!html;
  }

  function renderResto() {
    var d = RESTO[restoState.dish];
    $("restoPick").hidden = !!d;
    $("restoChosen").hidden = !d;
    if (!d) { renderRestoList(); return; }
    $("restoIcon").textContent = d[0];
    $("restoName").textContent = d[1];
    Object.keys(RESTO_SIZES).forEach(function (k) {
      var t = restoTotals(d[2], RESTO_SIZES[k][1]);
      $("restoSize_" + k).checked = restoState.size === k;
      $("restoKcal_" + k).textContent = t ? "≈ " + Math.round(t.kcal / 10) * 10 + " kcal" : "";
    });
    $("restoExtras").innerHTML = RESTO_EXTRAS.map(function (x, i) {
      var t = restoTotals(x[2], 1);
      return '<button type="button" class="resto-extra" data-extra="' + i + '" aria-pressed="' + !!restoState.extras[i] + '"><span aria-hidden="true">' + x[0] + '</span><span>' + x[1] + '<small>' + (t ? "+ " + Math.round(t.kcal / 10) * 10 + " kcal" : "") + '</small></span></button>';
    }).join("");
    var s = sumEntries(restoEntries());
    $("restoTotal").innerHTML = '<strong>≈ ' + (Math.round(s.kcal / 10) * 10).toLocaleString("fr-FR") + ' kcal</strong><span>Protéines ' + round(s.protein) + ' g · Lipides ' + round(s.fat) + ' g · Glucides ' + round(s.carbs) + ' g</span>';
  }

  function openResto() {
    restoState = { dish: null, size: "m", extras: {} };
    $("restoSearch").value = "";
    renderResto();
  }

  function setupResto() {
    $("restoSearch").addEventListener("input", renderRestoList);
    $("restoSearch").addEventListener("keydown", function (ev) { if (ev.key === "Enter") ev.preventDefault(); });
    $("restoList").addEventListener("click", function (ev) {
      var b = ev.target.closest("[data-dish]");
      if (!b) return;
      restoState.dish = parseInt(b.getAttribute("data-dish"), 10);
      renderResto();
      $("addSheet").scrollTop = 0;
    });
    $("restoBack").addEventListener("click", function () { restoState.dish = null; renderResto(); });
    $("restoSizes").addEventListener("change", function (ev) { restoState.size = ev.target.value; renderResto(); });
    $("restoExtras").addEventListener("click", function (ev) {
      var b = ev.target.closest("[data-extra]"), i = b && b.getAttribute("data-extra");
      if (!b) return;
      restoState.extras[i] = !restoState.extras[i];
      renderResto();
      $("restoExtras").querySelector('[data-extra="' + i + '"]').focus();
    });
    $("restoAdd").addEventListener("click", function () {
      var list = restoEntries(), r = list.length && ensureDayRecord(currentDayKey()), name = r && RESTO[restoState.dish][1];
      if (!r) return;
      withUndo([STORAGE_HISTORY], "Ajouté : " + name + (list.length > 1 ? " et " + (list.length - 1) + " à-côté" + (list.length > 2 ? "s" : "") : ""), function () {
        list.forEach(function (e) { e.meal = addState.meal; addFoodToDay(r.date, e); });
      }, function () { refreshTracker(); refreshAddSheet(); });
      openResto();
    });
  }

  function openAdd(meal) {
    addState.meal = meal || defaultMeal();
    $("meal-" + addState.meal).checked = true;
    $("addModeDb").checked = true;
    $("addModeDb").dispatchEvent(new Event("change"));
    refreshAddSheet();
    addSheet.open();
  }

  function foodRowHtml(e) {
    var qty = entryQtyText(e);
    var photo = safePhoto(e.photo);
    var id = escapeHtml(e.id);
    return '<li class="food-item">' +
        '<button type="button" class="food-open" data-id="' + id + '" aria-label="Modifier ' + escapeHtml(e.name) + '">' +
          (photo ? '<img class="food-thumb" src="' + photo + '" alt="">' : foodIconHtml(e.name)) +
          '<span class="food-name">' + escapeHtml(e.name) +
            '<span class="food-macros">' + (qty ? escapeHtml(qty) + ' · ' : '') + 'P ' + fmtNum(round1(e.protein)) + ' · L ' + fmtNum(round1(e.fat)) + ' · G ' + fmtNum(round1(e.carbs)) + '</span>' +
          '</span>' +
          '<span class="food-kcal">' + round(e.kcal) + '<small> kcal</small></span>' +
        '</button>' +
        '<button type="button" class="food-del" data-id="' + id + '" aria-label="Supprimer ' + escapeHtml(e.name) + '">×</button>' +
      '</li>';
  }

  function renderMeals(key, entries) {
    var prev = loadHistory()[dateKeyFromDate(addDays(parseDateKey(key), -1))];
    var prevEntries = prev ? prev.entries : [];
    var html = "";
    MEALS.forEach(function (m) {
      var list = entries.filter(function (e) { return e.meal === m.id; });
      var t = sumEntries(list);
      var before = prevEntries.filter(function (e) { return e.meal === m.id; });
      html += '<li class="meal-head"><span class="meal-name">' + m.label +
          (list.length ? '<span class="meal-sub">' + round(t.kcal).toLocaleString("fr-FR") + ' kcal · ' + round(t.protein) + ' g prot.</span>' : '') + '</span>' +
        (!list.length && before.length ? '<button type="button" class="chip-btn" data-again="' + m.id + '" aria-label="Reprendre le repas de la veille : ' + m.label + '">↺ Comme ' + (key === todayKey() ? "hier" : "la veille") + '</button>' : '') +
        '<button type="button" class="round-btn" data-meal="' + m.id + '" aria-label="Ajouter au repas : ' + m.label + '">+</button></li>' +
        list.map(foodRowHtml).join("");
    });
    var other = entries.filter(function (e) { return !mealById(e.meal); });
    if (other.length) html += '<li class="meal-head"><span class="meal-name">Non classé</span></li>' + other.map(foodRowHtml).join("");

    var el = $("foodLog");
    el.innerHTML = html;
    $("logEmpty").hidden = entries.length > 0;

    function on(sel, attr, fn) {
      var b = el.querySelectorAll(sel);
      for (var i = 0; i < b.length; i++) b[i].addEventListener("click", function (ev) { fn(ev.currentTarget.getAttribute(attr)); });
    }
    on(".food-open", "data-id", function (id) { openEntryEditor(key, id); });
    on(".food-del", "data-id", function (id) {
      withUndo([STORAGE_HISTORY], "Aliment supprimé", function () { removeFoodFromDay(key, id); }, refreshTracker);
    });
    on("[data-meal]", "data-meal", openAdd);
    on("[data-again]", "data-again", function (meal) {
      var list = prevEntries.filter(function (e) { return e.meal === meal; });
      withUndo([STORAGE_HISTORY], mealById(meal).label + " repris de la veille", function () {
        if (!ensureDayRecord(key)) return;
        list.forEach(function (e) { addFoodToDay(key, copyEntryFields(e)); });
      }, refreshTracker);
    });
  }

  // Accueil : un anneau pour les calories, des barres pour le reste.
  function todayGaugesHtml(totals, targets, fiber) {
    function status(value, target, unit, d) {
      var pct = target > 0 ? value / target * 100 : 0;
      if (d.overAbove !== null && pct > d.overAbove) return "+" + round(value - target) + " " + unit + " au-dessus";
      if (pct >= d.okFrom) return "✓ atteint";
      return "reste " + (round(target) - round(value)).toLocaleString("fr-FR") + " " + unit;
    }
    var k = GAUGE_DEFS[0];
    var kp = targets.kcal > 0 ? Math.min(100, totals.kcal / targets.kcal * 100) : 0;
    var html = '<div class="gauge tg-ring"><div class="gauge-ring" style="--pct:' + kp.toFixed(0) + ';--ring-color:' + k.color + '">' +
      '<div class="gauge-ring-inner"></div><div class="gauge-text"><span class="gauge-value">' + round(totals.kcal).toLocaleString("fr-FR") + '</span>' +
      '<span class="gauge-target">/ ' + round(targets.kcal).toLocaleString("fr-FR") + ' kcal</span></div></div></div><div class="tg-bars">';
    for (var i = 1; i < GAUGE_DEFS.length; i++) {
      var d = GAUGE_DEFS[i];
      html += bar(d.label, round(totals[d.key]) + " / " + round(targets[d.key]) + " g", status(totals[d.key], targets[d.key], "g", d), totals[d.key] / (targets[d.key] || 1), d.color);
    }
    html += bar("Fibres", (fiber.unknown ? "≥ " : "") + fiber.grams + " / " + FIBER_TARGET + " g",
      fiber.grams >= FIBER_TARGET ? "✓ atteint" : (fiber.unknown ? fiber.unknown + " aliment" + (fiber.unknown > 1 ? "s" : "") + " sans valeur" : "reste " + (FIBER_TARGET - fiber.grams) + " g"),
      fiber.grams / FIBER_TARGET, "var(--fiber)");
    return html + '</div>';

    function bar(label, value, st, ratio, color) {
      return '<div class="tg-bar"><div class="tg-line"><span class="tg-label">' + label + '</span><span class="tg-value">' + value + '</span></div>' +
        '<div class="tg-track"><i style="width:' + Math.max(0, Math.min(100, ratio * 100)).toFixed(0) + '%;background:' + color + '"></i></div>' +
        '<span class="tg-status">' + st + '</span></div>';
    }
  }

  /* ---------------------------------------------------------
     Bilan de la semaine : compare ce que tu manges à l'évolution réelle
     du poids et propose la nouvelle cible, à accepter d'un geste.
     Changement limité à ±250 kcal par semaine.
     --------------------------------------------------------- */

  var REVIEW_MAX_STEP = 250;

  function weeklyReview(profile) {
    if (!profile || rampInfo(profile, todayKey())) return null;
    if (profile.lastReview && daysBetween(profile.lastReview, todayKey()) < 7) return null;
    var est = estimateRealTdee();
    if (est.status !== "ok") return null;
    var cur = computeTargets(profile);
    var step = Math.max(-REVIEW_MAX_STEP, Math.min(REVIEW_MAX_STEP, est.tdee - cur.tdee));
    var next = JSON.parse(JSON.stringify(profile));
    next.tdeeOverride = Math.round((cur.tdee + step) / 10) * 10;
    var t = computeTargets(next);
    return { est: est, from: cur, to: t, tdee: next.tdeeOverride, delta: t.kcal - profile.targets.kcal };
  }

  function renderReview(profile, isToday) {
    var r = isToday ? weeklyReview(profile) : null;
    $("reviewCard").hidden = !r;
    if (!r) return;
    var small = Math.abs(r.delta) < 50;
    var aim = r.from.weeklyPct / 100 * profile.weight;
    $("reviewText").textContent = "Tu manges en moyenne " + r.est.avgIntake.toLocaleString("fr-FR") + " kcal par jour et ton poids évolue de " +
      signed(r.est.weeklyChange) + " kg par semaine (visé : " + signed(round1(aim)) + " kg). " +
      (small ? "Tes cibles sont bonnes, rien à changer." :
        "Je propose " + r.to.kcal.toLocaleString("fr-FR") + " kcal au lieu de " + profile.targets.kcal.toLocaleString("fr-FR") + "." + (r.to.protein === profile.targets.protein ? " Les protéines ne changent pas." : ""));
    $("reviewAccept").textContent = small ? "OK, je continue" : "Passer à " + r.to.kcal.toLocaleString("fr-FR") + " kcal";
    $("reviewKeep").hidden = small;
  }

  function signed(n) { return (n > 0 ? "+" : "") + fmtNum(n); }

  function answerReview(accept) {
    var profile = readJSON(STORAGE_PROFILE);
    var r = weeklyReview(profile);
    if (!r) return;
    var change = accept && Math.abs(r.delta) >= 50;
    withUndo([STORAGE_PROFILE, STORAGE_HISTORY], change ? "Nouvelle cible : " + r.to.kcal.toLocaleString("fr-FR") + " kcal" : "Cibles gardées, prochain bilan dans 7 jours", function () {
      profile.lastReview = todayKey();
      if (change) { profile.tdeeOverride = r.tdee; applyProfile(profile); }
      else writeJSON(STORAGE_PROFILE, profile);
    }, refreshTracker);
  }

  /* ---------------------------------------------------------
     Masse grasse
     Aucune méthode à la maison n'est exacte : chaque mesure garde sa
     méthode et sa marge, et l'estimation affichée est une moyenne qui
     donne plus de poids aux méthodes les plus fiables.
     - Mètre ruban : équation de l'US Navy (Hodgdon et Beckett, 1984).
     - Pince à plis cutanés (adipomètre) : Jackson et Pollock, 3 plis,
       puis densité → masse grasse par l'équation de Siri.
     - Photo : comparaison à des repères décrits (l'appli ne devine rien
       à partir de l'image).
     - Balance à impédance ou DEXA : valeur recopiée.
     --------------------------------------------------------- */

  var STORAGE_BODYFAT = "nl_bodyfat_v1"; // [ { id, date, method, bf } ]
  var BODY_METHODS = {
    tape: { label: "Mètre ruban", margin: 4 },
    skin: { label: "Pince", margin: 4 },
    visual: { label: "Photo", margin: 5 },
    scale: { label: "Balance", margin: 5 },
    dexa: { label: "DEXA", margin: 2 }
  };
  var BODY_MAX_AGE_DAYS = 60;
  var BF_LIMITS = { H: { min: 8, lean: 12, high: 20 }, F: { min: 16, lean: 20, high: 30 } };

  var BF_LOOKS = {
    H: [
      [8, "6 à 9 %", "Abdos très marqués, veines sur le ventre, visage creusé"],
      [12, "10 à 13 %", "Abdos bien visibles sans contracter, veines sur les bras"],
      [16, "14 à 17 %", "Haut des abdos visible avec une bonne lumière, taille nette"],
      [20, "18 à 22 %", "Abdos cachés, ventre plutôt plat, petites poignées d'amour"],
      [25, "23 à 27 %", "Ventre arrondi, poignées d'amour, muscles peu dessinés"],
      [31, "28 à 34 %", "Ventre qui dépasse, taille plus large que les hanches"],
      [38, "35 % et plus", "Ventre très volumineux, plis sur le ventre et le dos"]
    ],
    F: [
      [16, "14 à 17 %", "Abdos dessinés, veines visibles, très peu de formes"],
      [20, "18 à 22 %", "Ventre ferme, abdos légèrement visibles, jambes dessinées"],
      [25, "23 à 27 %", "Ventre plat, hanches et cuisses arrondies"],
      [30, "28 à 32 %", "Ventre souple, hanches et cuisses pleines"],
      [35, "33 à 37 %", "Ventre arrondi, formes marquées sur les hanches et les bras"],
      [41, "38 % et plus", "Ventre volumineux, plis sur le ventre et le dos"]
    ]
  };

  var BODY_FIELDS = {
    tapeH: [["neck", "Tour de cou (cm)", "Sous la pomme d'Adam"], ["waist", "Tour de taille (cm)", "Au niveau du nombril"]],
    tapeF: [["neck", "Tour de cou (cm)", "Sous le larynx"], ["waist", "Tour de taille (cm)", "À l'endroit le plus fin"], ["hips", "Tour de hanches (cm)", "À l'endroit le plus large"]],
    skinH: [["s1", "Poitrine (mm)", "Pli en diagonale, entre l'aisselle et le mamelon"], ["s2", "Ventre (mm)", "Pli vertical, 2 cm à droite du nombril"], ["s3", "Cuisse (mm)", "Pli vertical, au milieu de l'avant de la cuisse"]],
    skinF: [["s1", "Triceps (mm)", "Pli vertical, au milieu de l'arrière du bras"], ["s2", "Hanche (mm)", "Pli en diagonale, juste au-dessus de l'os de la hanche"], ["s3", "Cuisse (mm)", "Pli vertical, au milieu de l'avant de la cuisse"]]
  };

  function log10(x) { return Math.log(x) / Math.LN10; }

  function tapeBodyFat(sex, height, neck, waist, hips) {
    var girth = sex === "H" ? waist - neck : waist + hips - neck;
    if (!(girth > 0)) return NaN;
    return sex === "H" ?
      495 / (1.0324 - 0.19077 * log10(girth) + 0.15456 * log10(height)) - 450 :
      495 / (1.29579 - 0.35004 * log10(girth) + 0.221 * log10(height)) - 450;
  }

  function skinBodyFat(sex, age, sum) {
    var density = sex === "H" ?
      1.10938 - 0.0008267 * sum + 0.0000016 * sum * sum - 0.0002574 * age :
      1.0994921 - 0.0009929 * sum + 0.0000023 * sum * sum - 0.0001392 * age;
    return 495 / density - 450;
  }

  function loadBodyFat() {
    var a = readJSON(STORAGE_BODYFAT) || [];
    a.sort(function (x, y) { return x.date < y.date ? -1 : (x.date > y.date ? 1 : 0); });
    return a;
  }

  // Dernière mesure de chaque méthode, sur les 60 jours avant la plus récente.
  function bodyFatEstimate() {
    var all = loadBodyFat();
    if (!all.length) return null;
    var lastDate = all[all.length - 1].date;
    var latest = {};
    all.forEach(function (m) { if (daysBetween(m.date, lastDate) <= BODY_MAX_AGE_DAYS) latest[m.method] = m; });
    var sum = 0, w = 0, best = 99, used = [];
    Object.keys(latest).forEach(function (k) {
      var margin = BODY_METHODS[k].margin, weight = 1 / (margin * margin);
      sum += latest[k].bf * weight; w += weight; best = Math.min(best, margin); used.push(k === "dexa" ? "DEXA" : BODY_METHODS[k].label.toLowerCase());
    });
    // Croiser deux méthodes aide un peu, sans faire de miracle.
    return { bf: round1(sum / w), margin: used.length > 1 ? Math.max(2, best - 1) : best, date: lastDate, methods: used,
      old: daysBetween(lastDate, todayKey()) > BODY_MAX_AGE_DAYS };
  }

  // Masse grasse utilisée dans les cibles, ou null.
  function profileBodyFat(profile) {
    if (profile.useBf === false) return null;
    var bf = cleanNum(profile.bodyFat, 3, 60);
    return bf === null ? null : bf / 100;
  }

  // Recopie l'estimation dans le profil et recalcule les cibles.
  function syncBodyFatToProfile() {
    var profile = readJSON(STORAGE_PROFILE);
    if (!profile) return null;
    var before = profile.targets;
    var est = bodyFatEstimate();
    if (est) profile.bodyFat = est.bf; else delete profile.bodyFat;
    return { before: before, after: applyProfile(profile) };
  }

  var bodyState = { method: "tape" };

  function renderBodyForm() {
    var profile = readJSON(STORAGE_PROFILE);
    if (!profile) return;
    var m = bodyState.method, sex = profile.sex, html = "", intro;
    $("bodyError").hidden = true;

    if (m === "tape" || m === "skin") {
      intro = m === "tape" ? "Avec un mètre de couture, debout, détendu, sans rentrer le ventre. Le mètre touche la peau sans serrer." :
        "Avec une pince à plis cutanés (adipomètre). Pince la peau et la graisse, pas le muscle, toujours du côté droit. Mesure chaque pli 2 ou 3 fois et note la moyenne.";
      var last = {};
      loadMeasurements().forEach(function (r) { ["neck", "waist", "hips"].forEach(function (k) { if (r[k] !== undefined) last[k] = r[k]; }); });
      html = BODY_FIELDS[m + sex].map(function (f) {
        return '<div class="field field-wide"><label for="bf-' + f[0] + '">' + f[1] + '</label>' +
          '<input type="text" id="bf-' + f[0] + '" inputmode="decimal" autocomplete="off" value="' + (last[f[0]] !== undefined ? fmtNum(last[f[0]]) : "") + '">' +
          '<span class="field-help">' + f[2] + '</span></div>';
      }).join("");
    } else if (m === "visual") {
      intro = "Prends une photo de face, torse nu ou en brassière, le matin et sans contracter, puis choisis la description la plus proche. C'est toi qui compares : l'appli ne calcule rien à partir de l'image.";
      html = '<div class="field-wide look-list" role="radiogroup" aria-label="Ce que je vois">' + BF_LOOKS[sex].map(function (l, i) {
        return '<label class="look"><input type="radio" name="bfLook" value="' + l[0] + '"><span><b>' + l[1] + '</b>' + l[2] + '</span></label>';
      }).join("") + '</div>';
    } else {
      intro = "Recopie la valeur affichée. Une balance varie beaucoup avec l'eau : mesure-toi toujours le matin à jeun. Un examen DEXA est bien plus précis.";
      html = '<div class="field"><label for="bf-device">Appareil</label><select id="bf-device"><option value="scale">Balance</option><option value="dexa">Examen DEXA</option></select></div>' +
        '<div class="field"><label for="bf-value">Masse grasse (%)</label><input type="text" id="bf-value" inputmode="decimal" autocomplete="off"></div>';
    }
    $("bodyIntro").textContent = intro;
    $("bodyFields").innerHTML = html;
    updateBodyPreview();
  }

  // { method, bf, meas } ou { error }
  function readBodyForm() {
    var profile = readJSON(STORAGE_PROFILE), m = bodyState.method, bf = NaN, method = m, meas = null;
    function val(k) { var el = $("bf-" + k); return el ? parseNum(el.value) : NaN; }
    if (m === "tape") {
      meas = { neck: val("neck"), waist: val("waist") };
      if (profile.sex === "F") meas.hips = val("hips");
      for (var k in meas) if (isNaN(meas[k])) return { error: "Remplis toutes les mesures." };
      if (meas.neck < 20 || meas.neck > 70 || meas.waist < 40 || meas.waist > 200 || (meas.hips !== undefined && (meas.hips < 50 || meas.hips > 200))) return { error: "Une mesure semble fausse : vérifie qu'elles sont en centimètres." };
      bf = tapeBodyFat(profile.sex, profile.height, meas.neck, meas.waist, meas.hips);
    } else if (m === "skin") {
      var a = [val("s1"), val("s2"), val("s3")];
      for (var i = 0; i < 3; i++) {
        if (isNaN(a[i])) return { error: "Remplis les trois plis." };
        if (a[i] < 2 || a[i] > 80) return { error: "Un pli semble faux : il se note en millimètres (entre 2 et 80)." };
      }
      bf = skinBodyFat(profile.sex, profile.age, a[0] + a[1] + a[2]);
    } else if (m === "visual") {
      var c = document.querySelector('input[name="bfLook"]:checked');
      if (!c) return { error: "Choisis une description." };
      bf = parseNum(c.value);
    } else {
      method = $("bf-device").value === "dexa" ? "dexa" : "scale";
      bf = val("value");
      if (isNaN(bf)) return { error: "Note le pourcentage affiché." };
    }
    if (isNaN(bf) || bf < 3 || bf > 60) return { error: "Le résultat n'est pas réaliste : vérifie tes mesures." };
    return { method: method, bf: round1(bf), meas: meas };
  }

  function updateBodyPreview() {
    var r = readBodyForm();
    $("bodyPreview").textContent = r.error ? "" : "≈ " + fmtNum(r.bf) + " % (± " + BODY_METHODS[r.method].margin + " points)";
  }

  function handleBodySubmit(e) {
    e.preventDefault();
    var r = readBodyForm();
    $("bodyError").hidden = !r.error;
    if (r.error) { $("bodyError").textContent = r.error; return; }
    var all = loadBodyFat().filter(function (m) { return !(m.date === todayKey() && m.method === r.method); });
    all.push({ id: genId("bf"), date: todayKey(), method: r.method, bf: r.bf });
    if (!writeJSON(STORAGE_BODYFAT, all)) return;
    if (r.meas) upsertMeasurement(todayKey(), r.meas);
    var t = syncBodyFatToProfile();
    bodySheet.close();
    refreshWeightPanel();
    var moved = t && t.before && t.before.kcal !== t.after.kcal;
    showToast("Mesure enregistrée" + (moved ? " · cible : " + t.before.kcal.toLocaleString("fr-FR") + " → " + t.after.kcal.toLocaleString("fr-FR") + " kcal" : ""));
  }

  function renderBodyCard() {
    var profile = readJSON(STORAGE_PROFILE);
    var est = bodyFatEstimate();
    $("openBody").disabled = !profile;
    $("openBody").textContent = est ? "Nouvelle mesure" : "Mesurer ma masse grasse";
    $("bodyUseRow").hidden = !est || !profile;
    $("bodyHistWrap").hidden = !est;
    $("bodyDate").hidden = !est;
    $("planCard").hidden = !est || !profile;
    if (!est || !profile) {
      $("bodySummary").innerHTML = '<p class="tdee-text">' + (profile ?
        "Mètre ruban, pince à plis cutanés, photo ou balance : une estimation rend tes cibles plus justes et permet de planifier ta sèche ou ta prise de masse." :
        "Configure d'abord ton profil.") + '</p>';
      return;
    }
    var weight = recentAverageWeight(loadWeights()) || profile.weight;
    var fat = weight * est.bf / 100, lean = weight - fat, h = profile.height / 100;
    $("bodyDate").textContent = est.date === todayKey() ? "Aujourd'hui" : formatDateShort(est.date);
    $("bodyUse").checked = profile.useBf !== false;

    // Évolution : uniquement entre deux mesures de la même méthode.
    var all = loadBodyFat(), trend = "", lastM = all[all.length - 1];
    var same = all.filter(function (m) { return m.method === lastM.method; });
    if (same.length > 1) {
      var ref = same[0];
      same.forEach(function (m) { if (daysBetween(m.date, lastM.date) >= 21) ref = m; });
      var delta = round1(lastM.bf - ref.bf);
      trend = " Évolution (" + BODY_METHODS[lastM.method].label.toLowerCase() + ") : " + signed(delta) + " point" + (Math.abs(delta) >= 2 ? "s" : "") + " depuis le " + formatDateShort(ref.date) + ".";
    }
    $("bodySummary").innerHTML =
      '<p class="body-big">≈ ' + fmtNum(round(est.bf)) + '\u00a0% <small>entre ' + Math.max(3, round(est.bf - est.margin)) + ' et ' + round(est.bf + est.margin) + '\u00a0%</small></p>' +
      '<div class="weight-stats-grid">' +
        cell("Muscle, os, eau", fmtNum(round1(lean)) + " kg") + cell("Graisse", fmtNum(round1(fat)) + " kg") + cell("FFMI", fmtNum(round1(lean / (h * h)))) +
      '</div>' +
      '<p class="kcal-source">D\'après : ' + est.methods.join(", ") + "." + trend +
        (est.old ? " Mesure ancienne : refais-en une." : "") + '</p>';
    function cell(l, v) { return '<div class="weight-stat-cell"><span class="ws-label">' + l + '</span><span class="ws-value">' + v + '</span></div>'; }

    $("bodyList").innerHTML = all.slice().reverse().slice(0, 30).map(function (m) {
      return '<li class="weight-row"><span class="wr-date">' + formatDateShort(m.date) + ' · ' + BODY_METHODS[m.method].label + '</span><span class="wr-value">' + fmtNum(m.bf) + ' %</span>' +
        '<button type="button" class="wr-del" data-id="' + escapeHtml(m.id) + '" aria-label="Supprimer cette mesure">×</button></li>';
    }).join("");
    var del = $("bodyList").querySelectorAll(".wr-del");
    for (var i = 0; i < del.length; i++) {
      del[i].addEventListener("click", function (ev) {
        var id = ev.currentTarget.getAttribute("data-id");
        withUndo([STORAGE_BODYFAT, STORAGE_PROFILE, STORAGE_HISTORY], "Mesure supprimée", function () {
          writeJSON(STORAGE_BODYFAT, loadBodyFat().filter(function (m) { return m.id !== id; }));
          syncBodyFatToProfile();
        }, refreshWeightPanel);
      });
    }
    renderPlan(profile, weight, est);
  }

  /* ----- Plan : où aller, combien de kilos, combien de temps ----- */

  function renderPlan(profile, weight, est) {
    var lim = BF_LIMITS[profile.sex], obj = profile.objective, bf = est.bf;
    var minor = profile.age < 18;
    var advice, next = null;
    if (minor) {
      advice = "Avant 18 ans, ton corps est encore en croissance : pas de sèche planifiée ici. Parles-en avec un médecin si ton poids te préoccupe.";
    } else if (bf >= lim.high) {
      advice = "Autour de " + round(bf) + " %, une sèche (ou une recomposition si tu débutes) est le plus logique avant une prise de masse.";
      if (obj === "prise" || obj === "maintien") next = "seche";
    } else if (bf <= lim.lean) {
      advice = "Autour de " + round(bf) + " %, tu es déjà sec : c'est le bon moment pour une prise de masse.";
      if (obj === "seche" || obj === "maintien") next = "prise";
    } else {
      advice = "Autour de " + round(bf) + " %, les deux sont possibles : sèche si tu veux être plus dessiné, prise de masse si tu veux plus de muscle.";
    }
    if (!minor && obj === "seche" && bf <= lim.min) advice = "Tu es déjà très bas en masse grasse. Descendre plus fait perdre du muscle et fatigue : repasse au maintien ou en prise de masse.";
    $("planAdvice").textContent = advice + " Ton objectif actuel : " + OBJECTIVE_CONFIG[obj].label.toLowerCase() + ".";

    $("planSwitch").hidden = !next;
    if (next) {
      $("planSwitch").textContent = "Passer en " + OBJECTIVE_CONFIG[next].label.toLowerCase();
      $("planSwitch").setAttribute("data-objective", next);
    }

    var active = !minor && (obj === "seche" || obj === "prise") && !(obj === "seche" && bf <= lim.min);
    $("planFields").hidden = !active;
    if (!active) return;
    var cut = obj === "seche";
    var goal = cleanNum(profile.goalBf, 3, 50);
    if (goal === null || (cut ? goal >= bf : goal <= bf)) goal = cut ? Math.max(lim.min, Math.min(lim.lean + 1, round(bf) - 2)) : Math.max(lim.high - 2, round(bf) + 2);
    $("planGoalLabel").textContent = cut ? "Masse grasse visée (%)" : "M'arrêter à (% de masse grasse)";
    if (document.activeElement !== $("planGoal")) $("planGoal").value = fmtNum(goal);

    var t = computeTargets(profile), rate = Math.abs(t.weeklyPct) / 100, g = goal / 100, fat = weight * bf / 100, html;
    if (goal < lim.min) {
      html = '<p class="note">En dessous de ' + lim.min + ' %, les risques dépassent l\'intérêt : choisis une valeur plus haute.</p>';
    } else {
      var endWeight, weeks;
      if (cut) {
        endWeight = (weight - fat) / (1 - g);            // muscle conservé
        weeks = Math.log(weight / endWeight) / rate;     // perte en % du poids du moment
      } else {
        var gain = (g * weight - fat) / (0.5 - g);       // moitié muscle, moitié gras
        endWeight = weight + gain;
        weeks = Math.log(endWeight / weight) / rate;
      }
      weeks = Math.max(1, Math.ceil(weeks));
      var end = addDays(new Date(), weeks * 7);
      html = '<div class="weight-stats-grid">' +
          cell(cut ? "À perdre" : "À prendre", fmtNum(round1(Math.abs(endWeight - weight))) + " kg") +
          cell("Poids d'arrivée", fmtNum(round1(endWeight)) + " kg") +
          cell("Durée", weeks + " sem.") + '</div>' +
        '<p class="kcal-source">Vers ' + end.toLocaleDateString("fr-FR", { month: "long", year: "numeric" }) + ", à " + fmtNum(round1(rate * weight)) + " kg par semaine avec " +
          t.kcal.toLocaleString("fr-FR") + " kcal et " + t.protein + " g de protéines par jour. " +
          (cut ? "Calcul qui suppose que tu gardes ton muscle : continue la musculation." : "Calcul qui suppose moitié muscle, moitié gras : très variable d'une personne à l'autre.") +
          (cut && weeks > 12 ? " C'est long : prévois une ou deux semaines au maintien toutes les 8 à 12 semaines." : "") + " La marge de mesure change aussi la durée.</p>";
    }
    $("planResult").innerHTML = html;
    function cell(l, v) { return '<div class="weight-stat-cell"><span class="ws-label">' + l + '</span><span class="ws-value">' + v + '</span></div>'; }
  }

  function handlePlanGoal() {
    var profile = readJSON(STORAGE_PROFILE), v = parseNum($("planGoal").value);
    if (!profile || isNaN(v) || v < 3 || v > 50) return;
    profile.goalBf = round1(v);
    writeJSON(STORAGE_PROFILE, profile);
    renderBodyCard();
  }

  function handlePlanSwitch() {
    var profile = readJSON(STORAGE_PROFILE), next = $("planSwitch").getAttribute("data-objective");
    if (!profile || !OBJECTIVE_CONFIG.hasOwnProperty(next)) return;
    withUndo([STORAGE_PROFILE, STORAGE_HISTORY], "Objectif : " + OBJECTIVE_CONFIG[next].label.toLowerCase(), function () {
      profile.objective = next;
      delete profile.goalBf;
      applyProfile(profile);
    }, refreshWeightPanel);
  }

  /* ---------------------------------------------------------
     Photos de suivi — dans IndexedDB (le localStorage est trop petit),
     uniquement sur l'appareil.
     --------------------------------------------------------- */

  var PHOTO_VIEWS = { front: true, side: true, back: true };
  var photoState = { left: null, right: null };

  function photoDb(mode, work, done) {
    if (!window.indexedDB) { done(null); return; }
    var finished = false;
    function end(v) { if (!finished) { finished = true; done(v); } }
    try {
      var open = window.indexedDB.open("naturalift", 1);
      open.onupgradeneeded = function () { open.result.createObjectStore("photos", { keyPath: "id" }); };
      open.onerror = function () { end(null); };
      open.onsuccess = function () {
        var db = open.result, tx = db.transaction("photos", mode), req;
        try { req = work(tx.objectStore("photos")); } catch (e) { db.close(); end(null); return; }
        tx.oncomplete = function () { db.close(); end(req && req.result !== undefined ? req.result : true); };
        tx.onerror = tx.onabort = function () { db.close(); end(null); };
      };
    } catch (e) { end(null); }
  }

  function allPhotos(done) {
    photoDb("readonly", function (st) { return st.getAll(); }, function (list) {
      list = list instanceof Array ? list : [];
      list.sort(function (a, b) { return a.date < b.date ? -1 : (a.date > b.date ? 1 : (a.id < b.id ? -1 : 1)); });
      done(list);
    });
  }

  function cleanBodyPhoto(p) {
    if (!p || !DATE_RE.test(p.date) || !PHOTO_VIEWS.hasOwnProperty(p.view)) return null;
    var data = safePhoto(p.data);
    return data ? { id: p.id && ID_RE.test(p.id) ? p.id : genId("photo"), date: p.date, view: p.view, data: data } : null;
  }

  function currentPhotoView() { return document.querySelector('input[name="photoView"]:checked').value; }

  function renderPhotos() {
    var view = currentPhotoView();
    allPhotos(function (list) {
      if (view !== currentPhotoView()) return;
      list = list.filter(function (p) { return p.view === view && safePhoto(p.data); });
      var box = $("photoCompare");
      if (!list.length) { box.innerHTML = '<p class="note">Aucune photo pour cette vue. La première servira de point de départ.</p>'; return; }
      function pick(id, def) { for (var i = 0; i < list.length; i++) if (list[i].id === id) return list[i]; return def; }
      var left = pick(photoState.left, list[0]), right = pick(photoState.right, list[list.length - 1]);
      function side(which, p) {
        return '<div class="photo-side"><img src="' + safePhoto(p.data) + '" alt="Photo du ' + formatDateShort(p.date) + '">' +
          '<select data-side="' + which + '" aria-label="Choisir la date">' + list.map(function (q) {
            return '<option value="' + escapeHtml(q.id) + '"' + (q.id === p.id ? " selected" : "") + '>' + parseDateKey(q.date).toLocaleDateString("fr-FR") + '</option>';
          }).join("") + '</select><button type="button" class="btn-ghost" data-del="' + escapeHtml(p.id) + '">Supprimer</button></div>';
      }
      box.innerHTML = list.length === 1 ? side("right", right) : side("left", left) + side("right", right);
      var sel = box.querySelectorAll("select");
      for (var i = 0; i < sel.length; i++) sel[i].addEventListener("change", function (ev) {
        photoState[ev.currentTarget.getAttribute("data-side")] = ev.currentTarget.value;
        renderPhotos();
      });
      var del = box.querySelectorAll("[data-del]");
      for (var j = 0; j < del.length; j++) del[j].addEventListener("click", function (ev) {
        var id = ev.currentTarget.getAttribute("data-del");
        uiConfirm("Supprimer cette photo ? Elle ne pourra pas être récupérée.", "Supprimer", function () {
          photoDb("readwrite", function (st) { return st.delete(id); }, renderPhotos);
        }, true);
      });
    });
  }

  function handleBodyPhoto(e) {
    var file = e.target.files && e.target.files[0];
    e.target.value = "";
    if (!file) return;
    readAndCompressImage(file, 900, 0.75, function (data) {
      var p = cleanBodyPhoto({ date: todayKey(), view: currentPhotoView(), data: data });
      if (!p) { uiAlert("Cette photo n'a pas pu être lue."); return; }
      photoDb("readwrite", function (st) { return st.put(p); }, function (ok) {
        if (!ok) { uiAlert("La photo n'a pas pu être enregistrée (stockage plein ?)."); return; }
        photoState.right = p.id;
        renderPhotos();
        showToast("Photo enregistrée sur ton téléphone");
      });
    });
  }

  function setupNewScreens() {
    setupBack();
    addSheet = makeSheet("addSheet");
    bodySheet = makeSheet("bodySheet");

    $("addMeal").innerHTML = MEALS.map(function (m) {
      return '<input type="radio" id="meal-' + m.id + '" name="addMeal" value="' + m.id + '"><label for="meal-' + m.id + '" class="seg-btn">' + m.label + '</label>';
    }).join("");
    $("addMeal").addEventListener("change", function (ev) { addState.meal = ev.target.value; refreshAddSheet(); });
    $("fabAdd").addEventListener("click", function () { openAdd(null); });
    $("addSheetClose").addEventListener("click", addSheet.close);
    $("reviewAccept").addEventListener("click", function () { answerReview(true); });
    $("reviewKeep").addEventListener("click", function () { answerReview(false); });

    $("openBody").addEventListener("click", function () { renderBodyForm(); bodySheet.open(); });
    $("bodySheetClose").addEventListener("click", bodySheet.close);
    $("bodyMethods").addEventListener("change", function (ev) { bodyState.method = ev.target.value; renderBodyForm(); });
    $("bodyFields").addEventListener("input", updateBodyPreview);
    $("bodyFields").addEventListener("change", updateBodyPreview);
    $("bodyForm").addEventListener("submit", handleBodySubmit);
    $("bodyUse").addEventListener("change", function () {
      var profile = readJSON(STORAGE_PROFILE);
      if (!profile) return;
      profile.useBf = $("bodyUse").checked;
      var t = applyProfile(profile);
      refreshWeightPanel();
      showToast("Cible : " + t.kcal.toLocaleString("fr-FR") + " kcal · " + t.protein + " g de protéines");
    });
    $("planGoal").addEventListener("change", handlePlanGoal);
    $("planSwitch").addEventListener("click", handlePlanSwitch);
    $("bodyPhotoBtn").addEventListener("click", function () { $("bodyPhotoInput").click(); });
    $("bodyPhotoInput").addEventListener("change", handleBodyPhoto);
    ["pvFront", "pvSide", "pvBack"].forEach(function (id) {
      $(id).addEventListener("change", function () { photoState.left = photoState.right = null; renderPhotos(); });
    });
  }

  /* ---------------------------------------------------------
     Initialisation
     --------------------------------------------------------- */

  function init() {
    migrateLegacyLog();
    loadFoods();
    seedDefaultPortions();
    upgradeFoods();
    setupNewScreens();
    setupDialog();
    setupToast();

    $("calcForm").addEventListener("submit", handleCalcSubmit);
    $("job").addEventListener("change", updateActivityHint);
    $("sessions").addEventListener("change", updateActivityHint);
    updateActivityHint();
    setupSleep();
    setupShopping();
    $("resetDay").addEventListener("click", handleResetDay);
    $("creatineBtn").addEventListener("click", toggleCreatine);
    $("rampEnabled").addEventListener("change", function () {
      $("rampFields").hidden = !$("rampEnabled").checked;
      saveRampFromForm();
    });
    $("rampStart").addEventListener("change", saveRampFromForm);
    $("rampStep").addEventListener("change", saveRampFromForm);
    $("healthBtn").addEventListener("click", function () {
      healthState.requested = true;
      nativeCall(function (n) { n.requestHealth(); });
    });
    $("stepsAdjust").addEventListener("change", function () {
      var profile = readJSON(STORAGE_PROFILE);
      if (!profile) return;
      profile.stepsAdjust = $("stepsAdjust").checked;
      writeJSON(STORAGE_PROFILE, profile);
      syncHealth(true);
      if (!profile.stepsAdjust) {
        var history = loadHistory();
        if (history[todayKey()]) { delete history[todayKey()].stepsBonus; saveHistory(history); }
      }
    });
    // L'appli Android prévient quand elle revient au premier plan ou
    // qu'une permission change : on resynchronise.
    window.addEventListener("naturalift-native", function () {
      // Retour de la fenêtre d'autorisation Samsung Health : si rien n'a été
      // accordé (fenêtre refermée tout de suite), on propose la voie manuelle.
      if (healthState.requested) {
        healthState.requested = false;
        var st = healthStatus();
        if (st === "ok") {
          syncHealth(true);
          showToast("Samsung Health connecté");
        } else if (st === "no_permission") {
          offerHealthSettings("L'autorisation n'a pas été accordée.");
        }
      }
      syncHealth(false);
      checkForUpdate();
      refreshNativeSummary();
      var profile = readJSON(STORAGE_PROFILE);
      if (profile && !$("settingsOverlay").hidden) {
        renderHealthBlock(profile);
        renderRemindersBlock();
      }
    });
    $("copyPrevDay").addEventListener("click", handleCopyPrevDay);
    $("scannerClose").addEventListener("click", closeScanner);

    var photoCtrl = setupPhotoCapture({
      btn: $("foodPhotoBtn"),
      input: $("foodPhotoInput"),
      previewEl: $("foodPhotoPreview"),
      imgEl: $("foodPhotoImg"),
      removeBtn: $("foodPhotoRemove")
    });

    setupFoodEntryUI({
      modeDb: $("addModeDb"),
      modeScan: $("addModeScan"),
      modeManual: $("addModeManual"),
      dbForm: $("dbAddForm"),
      scanPanel: $("scanAddPanel"),
      manualForm: $("foodForm"),
      searchInput: $("foodSearch"),
      suggestionsEl: $("foodSuggestions"),
      noMatchEl: $("foodNoMatch"),
      previewEl: $("foodPreview"),
      gramsInput: $("foodGrams"),
      gramsLabel: $("foodGramsLabel"),
      unitRow: $("unitRow"),
      unitPortion: $("unitPortion"),
      unitGrams: $("unitGrams"),
      unitPortionLabel: $("unitPortionLabel"),
      cookRow: $("cookRow"),
      cookRaw: $("cookRaw"),
      cookDone: $("cookDone"),
      totalPreview: $("foodTotalPreview"),
      dbSubmitBtn: $("dbAddSubmit"),
      manualFields: { name: $("foodName"), kcal: $("foodKcal"), protein: $("foodProtein"), fat: $("foodFat"), carbs: $("foodCarbs") },
      photoCtrl: photoCtrl,
      frequentContainer: $("frequentFoods"),
      frequentListEl: $("frequentFoodsList"),
      scan: {
        openBtn: $("openScannerBtn"),
        statusEl: $("scanStatus"),
        notFoundEl: $("scanNotFound"),
        notFoundMsgEl: $("scanNotFoundMsg"),
        createFromNotFoundBtn: $("scanCreateFromScan"),
        useManualBtn: $("scanUseManual"),
        form: $("scanAddForm"),
        nameInput: $("scanProductName"),
        kcalInput: $("scanKcal"),
        proteinInput: $("scanProtein"),
        fatInput: $("scanFat"),
        carbsInput: $("scanCarbs"),
        fiberInput: $("scanFiber"),
        gramsInput: $("scanGrams"),
        portionBtn: $("scanPortionBtn"),
        saveToDbCheckbox: $("scanSaveToDb"),
        incompleteEl: $("scanIncomplete"),
        barcodeLabelEl: $("scanBarcodeLabel"),
        sourceChipEl: $("scanSourceChip")
      },
      getDateKey: function () { var r = ensureDayRecord(currentDayKey()); return r ? r.date : null; },
      save: function (dateKey, entry) { entry.meal = addState.meal; return addFoodToDay(dateKey, entry); },
      onAdded: function () { refreshTracker(); refreshAddSheet(); }
    });

    setupResto();

    // Navigation entre les jours
    $("dayPrev").addEventListener("click", function () {
      setTrackDay(dateKeyFromDate(addDays(parseDateKey(currentDayKey()), -1)));
    });
    $("dayNext").addEventListener("click", function () {
      setTrackDay(dateKeyFromDate(addDays(parseDateKey(currentDayKey()), 1)));
    });
    $("dayToday").addEventListener("click", function () { setTrackDay(null); });

    var dayTypes = { dayTypeRest: "rest", dayTypeNeutral: "neutral", dayTypeTraining: "training" };
    Object.keys(dayTypes).forEach(function (id) {
      $(id).addEventListener("change", function () {
        setDayType(currentDayKey(), dayTypes[id]);
        refreshTracker();
      });
    });

    $("hydrationPlus").addEventListener("click", function () {
      var r = ensureDayRecord(currentDayKey()); if (r) { addWater(r.date, 250); refreshTracker(); }
    });
    $("hydrationMinus").addEventListener("click", function () {
      var r = ensureDayRecord(currentDayKey()); if (r) { addWater(r.date, -250); refreshTracker(); }
    });

    $("saveAsFavorite").addEventListener("click", handleSaveAsFavorite);

    $("entrySheetForm").addEventListener("submit", handleEntrySave);
    $("entryCancel").addEventListener("click", closeEntryEditor);
    $("entryDelete").addEventListener("click", handleEntryDelete);
    $("entryUnitPortion").addEventListener("change", onEntryUnitChange);
    $("entryUnitGrams").addEventListener("change", onEntryUnitChange);
    $("entryQty").addEventListener("input", updateEntryPreview);
    $("entrySheet").addEventListener("click", function (e) {
      if (e.target === $("entrySheet")) closeEntryEditor();
    });
    $("measurementsForm").addEventListener("submit", handleMeasurementsSubmit);

    // Historique : Liste / Calendrier / Bilans
    var historyViews = { viewList: "list", viewCalendar: "calendar", viewStats: "stats" };
    Object.keys(historyViews).forEach(function (id) {
      $(id).addEventListener("change", function () {
        historyState.mode = historyViews[id];
        refreshHistory();
      });
    });

    $("calPrev").addEventListener("click", function () {
      historyState.calendarCursor = new Date(historyState.calendarCursor.getFullYear(), historyState.calendarCursor.getMonth() - 1, 1);
      refreshHistory();
    });
    $("calNext").addEventListener("click", function () {
      historyState.calendarCursor = new Date(historyState.calendarCursor.getFullYear(), historyState.calendarCursor.getMonth() + 1, 1);
      refreshHistory();
    });

    $("showAddFood").addEventListener("click", function () { openFoodEditForm(null); });
    $("cancelFoodEdit").addEventListener("click", closeFoodEditForm);
    $("foodEditForm").addEventListener("submit", handleFoodEditSubmit);
    $("foodsFilter").addEventListener("input", refreshFoodsPanel);

    $("weightForm").addEventListener("submit", handleWeightSubmit);
    $("weightDate").addEventListener("change", syncWeightFormToDate);
    $("weightGoToCalc").addEventListener("click", openSettings);
    $("profileWeightSyncBtn").addEventListener("click", handleProfileWeightSync);

    $("exportDataBtn").addEventListener("click", exportAllData);
    $("importDataBtn").addEventListener("click", function () { $("importDataFile").click(); });
    $("importDataFile").addEventListener("change", function (e) {
      var file = e.target.files && e.target.files[0];
      if (file) importAllData(file);
      e.target.value = "";
    });

    var navItems = document.querySelectorAll(".nav-item");
    for (var i = 0; i < navItems.length; i++) {
      navItems[i].addEventListener("click", function (ev) {
        switchTab(ev.currentTarget.getAttribute("data-tab"));
      });
    }

    $("openSettingsBtn").addEventListener("click", openSettings);
    $("goToCalcFromTrack").addEventListener("click", openSettings);
    $("settingsClose").addEventListener("click", closeSettings);
    $("goToTracker").addEventListener("click", function () {
      closeSettings();
      setTrackDay(null);
      switchTab("track");
    });
    $("tdeeUseBtn").addEventListener("click", handleTdeeUse);
    $("tdeeResetBtn").addEventListener("click", handleTdeeReset);

    switchTab("track");

    // Premier lancement : on ouvre directement le profil.
    if (!readJSON(STORAGE_PROFILE)) openSettings();

    // Demande au navigateur de ne pas effacer les données de l'appli
    // quand l'espace manque (accordé d'office aux PWA installées).
    if (navigator.storage && navigator.storage.persist) {
      navigator.storage.persist().catch(function () { /* non bloquant */ });
    }

    // Pas de service worker dans l'appli Android : les fichiers sont déjà dans l'APK.
    if ("serviceWorker" in navigator && !nativeApp()) {
      window.addEventListener("load", function () {
        var swUrl = new URL("sw.js", document.baseURI).href;
        navigator.serviceWorker.register(swUrl).catch(function () {
          // Échec silencieux : l'appli reste utilisable en ligne.
        });
      });
    }

    // Appli Android : Samsung Health et mises à jour au démarrage.
    syncHealth(true);
    checkForUpdate();

    // Retour sur l'appli (ex : le lendemain matin) : on rafraîchit.
    document.addEventListener("visibilitychange", function () {
      if (document.visibilityState === "visible" && $("settingsOverlay").hidden) refreshActiveTab();
    });
  }

  document.addEventListener("DOMContentLoaded", init);
})();

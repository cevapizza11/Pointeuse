/* ============================================================
   POINTEUSE MOULE & SMILE — accès réservé aux appareils activés (22/10/2026)
   ============================================================ */

// ---------- FIREBASE CONFIG ----------
// ⚠️ Thomas : remplace ces valeurs par celles de TON nouveau projet Firebase
// (Console Firebase > Paramètres du projet > Tes applications > Config SDK)
const firebaseConfig = {
  apiKey: "AIzaSyBZ03rRzX8DL5Xgqn7U1p8PfiL83Zqtmvc",
  authDomain: "pointagemarmitebleue.firebaseapp.com",
  projectId: "pointagemarmitebleue",
  storageBucket: "pointagemarmitebleue.firebasestorage.app",
  messagingSenderId: "483578019330",
  appId: "1:483578019330:web:f15b69bfd7d652b773711b"
};

firebase.initializeApp(firebaseConfig);
const db = firebase.firestore();

// ---------- SÉCURITÉ (22/10/2026) ----------
// Les règles Firestore n'autorisent que ce compte : sans lui, personne ne peut lire
// ni modifier les pointages, même en connaissant l'adresse de la base.
// Le compte se crée dans Firebase > Authentication (projet pointagemarmitebleue).
const EMAIL_POINTEUSE = "tmjumeaux@gmail.com";

// Collections Firestore utilisées :
//   employees   { id, name, pinHash, plannedTime, active, createdAt }
//   punches     { id, employeeId, employeeName, type ('in'|'pause'|'resume'|'out'), timestamp }
//   settings    { id:'general', adminPinHash }

// ---------- STATE ----------
let state = {
  employees: [],          // tous les équipiers actifs
  todayPunches: [],        // pointages du jour, en direct
  settings: { adminPinHash: null },
  selectedEmployee: null,  // employé en cours de pointage
  pinBuffer: "",
  pinMode: "check",        // "check" (existant) ou "create" (1ère fois)
  pinCreateStep: 1,        // 1 = première saisie, 2 = confirmation
  pinFirstEntry: "",
  pendingPunchType: null,
  isAdminUnlocked: false
};

// ---------- UTIL ----------
const ANOMALY_THRESHOLD_MS = 5 * 60 * 60 * 1000;  // 5h : session anormalement longue (probable oubli de pointage)
const MAX_DAILY_WORK_MS = 10 * 60 * 60 * 1000;     // 10h : durée de travail effectif max/jour (Code du travail)
const MAX_AMPLITUDE_MS = 13 * 60 * 60 * 1000;      // 13h : amplitude max de la journée (prise de poste → fin)
const MIN_DAILY_REST_MS = 11 * 60 * 60 * 1000;     // 11h : repos quotidien minimum entre 2 journées
const MAX_WEEKLY_WORK_MS = 48 * 60 * 60 * 1000;    // 48h : plafond absolu hebdomadaire

function pad(n){ return n.toString().padStart(2,"0"); }

// Plus longue période de travail D'AFFILÉE (sans pause ni sortie) dans une liste de pointages.
// C'est ce temps-là qui est comparé au seuil de 5h : une pause pointée remet le compteur à zéro.
// withOpen=true : compte aussi la période en cours (jusqu'à maintenant), pour l'alerte en direct.
function longestStretchMs(punches, withOpen){
  const sorted = [...punches].filter(Boolean).sort((a,b)=>a.timestamp.toMillis()-b.timestamp.toMillis());
  let best = 0, openStart = null;
  sorted.forEach(p=>{
    const t = p.timestamp.toMillis();
    if(p.type==="in" || p.type==="resume") openStart = t;
    else if((p.type==="pause" || p.type==="out") && openStart!==null){
      best = Math.max(best, t - openStart); openStart = null;
    }
  });
  if(withOpen && openStart!==null) best = Math.max(best, Date.now() - openStart);
  return best;
}
function nowParts(){
  const d = new Date();
  return { h: d.getHours(), m: d.getMinutes(), s: d.getSeconds(), d };
}
function fmtTime(d){ return pad(d.getHours())+":"+pad(d.getMinutes()); }
function fmtTimeSec(d){ return pad(d.getHours())+":"+pad(d.getMinutes())+":"+pad(d.getSeconds()); }
function fmtDateLong(d){
  return d.toLocaleDateString('fr-FR', { weekday:'long', day:'numeric', month:'long' });
}
function todayKey(d=new Date()){
  return d.getFullYear()+"-"+pad(d.getMonth()+1)+"-"+pad(d.getDate());
}
function initials(name){
  return name.trim().split(/\s+/).slice(0,2).map(w=>w[0]?.toUpperCase()||"").join("");
}
async function sha256(text){
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(buf)).map(b=>b.toString(16).padStart(2,"0")).join("");
}
function showToast(msg, ms=2400){
  const t = document.getElementById("toast");
  t.textContent = msg;
  t.classList.add("show");
  clearTimeout(t._timer);
  t._timer = setTimeout(()=>t.classList.remove("show"), ms);
}
function showScreen(id){
  document.querySelectorAll(".screen").forEach(s=>s.classList.remove("active"));
  document.getElementById(id).classList.add("active");
}

// ---------- CLOCK ----------
function tickClock(){
  const d = new Date();
  const clockEl = document.getElementById("home-clock");
  const dateEl = document.getElementById("home-date");
  if(clockEl){
    clockEl.childNodes[0].nodeValue = fmtTime(d);
  }
  if(dateEl) dateEl.textContent = fmtDateLong(d);
}
setInterval(tickClock, 1000);
tickClock();

// ---------- ALERTE TEMPS RÉEL : équipier en service depuis plus de 5h ----------
let liveAnomalyShownFor = new Set(); // évite de réafficher la pop-up pour le même équipier en boucle

function checkLiveAnomalies(){
  if(document.getElementById("screen-home").classList.contains("active") === false) return;
  state.employees.forEach(emp=>{
    const {status} = lastStatusFor(emp.id);
    if(status !== "in") { liveAnomalyShownFor.delete(emp.id); return; } // en pause ou sorti : compteur remis à zéro
    // Temps d'affilée depuis la dernière arrivée/reprise (et non le total de la journée)
    const ms = longestStretchMs(state.todayPunches.filter(p=>p.employeeId===emp.id && p.type!=="out"), true);
    if(ms > ANOMALY_THRESHOLD_MS && !liveAnomalyShownFor.has(emp.id)){
      liveAnomalyShownFor.add(emp.id);
      showLiveAnomalyBanner(emp.name, ms);
    }
  });
}
setInterval(checkLiveAnomalies, 60000);

function showLiveAnomalyBanner(name, ms){
  const modal = document.getElementById("anomaly-modal");
  const list = document.getElementById("anomaly-list");
  document.getElementById("anomaly-modal-title").textContent = "⚠ Anomalie détectée";
  list.innerHTML = `
    <div class="anomaly-item">
      <div class="anomaly-item-name">${escapeHtml(name)}</div>
      <div class="anomaly-item-detail">En service depuis plus de 5h d'affilée sans pause (<b>${fmtDuration(ms)}</b>). Vérifiez qu'il ne s'agit pas d'un oubli de dépointage.</div>
    </div>`;
  modal.classList.add("show");
}


// ============================================================
// FIRESTORE LISTENERS
// ============================================================
function listenEmployees(){
  db.collection("employees").where("active","==",true).orderBy("name")
    .onSnapshot(snap=>{
      state.employees = snap.docs.map(d=>({id:d.id, ...d.data()}));
      renderHomeGrid();
      renderEmployeesTable();
    }, err=>console.error("employees listener", err));
}

function listenTodayPunches(){
  const start = new Date(); start.setHours(0,0,0,0);
  db.collection("punches")
    .where("timestamp",">=", start)
    .orderBy("timestamp","asc")
    .onSnapshot(snap=>{
      state.todayPunches = snap.docs.map(d=>({id:d.id, ...d.data()}));
      renderHomeGrid();
      renderTodayTable();
    }, err=>console.error("punches listener", err));
}

async function loadSettings(){
  try{
    const doc = await db.collection("settings").doc("general").get();
    if(doc.exists){
      state.settings = { ...state.settings, ...doc.data() };
    } else {
      await db.collection("settings").doc("general").set(state.settings);
    }
  }catch(e){ console.error("loadSettings", e); }
}

// ============================================================
// ADMIN — CONTRÔLE DES POINTAGES (vue jour par jour)
// ============================================================
let controlDate = new Date(); // date actuellement affichée dans l'onglet contrôle
let controlCache = [];        // dernier jeu de lignes calculé, pour export CSV

function fmtControlDateLabel(d){
  const label = d.toLocaleDateString('fr-FR', { weekday:'long', day:'numeric', month:'long', year:'numeric' });
  return label.charAt(0).toUpperCase() + label.slice(1);
}

function isSameDay(a,b){
  return a.getFullYear()===b.getFullYear() && a.getMonth()===b.getMonth() && a.getDate()===b.getDate();
}

const LEGAL_ANOMALY_LABELS = {
  amplitude: "Amplitude > 13h",
  daily_work: "Travail effectif > 10h/jour",
  daily_rest: "Repos quotidien < 11h",
  weekly_max: "Plafond 48h/semaine dépassé",
  complementary: "Heures complémentaires (temps partiel)",
  long_session: "Plus de 5h d'affilée sans pause"
};

// Enregistre les anomalies détectées dans Firestore avec un ID stable (pas de doublons).
// Chaque anomalie garde sa date de première détection (detectedAt) si elle existe déjà.
async function persistAnomalies(sessionAnomalies, legalAnomalies){
  const all = [
    ...sessionAnomalies.map(r=>({
      type:"long_session", employeeId:r.employeeId, name:r.name, refDateKey:r.refDateKey,
      detail:`Passage ${r.inTime} → ${r.outTime !== "—" ? r.outTime : "en cours"} : ${fmtDuration(r.stretchMs ?? r.totalMs)} d'affilée sans pause`,
      docId: `${r.employeeId}_long_session_${r.refDateKey}_${r.sessionIdx}`
    })),
    ...legalAnomalies.map(a=>({
      ...a,
      docId: `${a.employeeId}_${a.type}_${a.refDateKey}`
    }))
  ];

  for(const a of all){
    try{
      const ref = db.collection("anomalies").doc(a.docId);
      const existing = await ref.get();
      if(!existing.exists){
        await ref.set({
          type:a.type, employeeId:a.employeeId, name:a.name,
          refDateKey:a.refDateKey, detail:a.detail,
          detectedAt: firebase.firestore.Timestamp.now()
        });
      }
    }catch(e){
      console.error("persistAnomalies error", e);
    }
  }
}

// Supprime de Firestore les anomalies enregistrées pour ce jour qui ne sont plus détectées
// (le pointage a été corrigé depuis). Compare les docId actuellement valides à ceux en base.
async function cleanupResolvedAnomalies(refDateKey, sessionAnomalies, legalAnomalies){
  const stillValidIds = new Set([
    ...sessionAnomalies.map(r=>`${r.employeeId}_long_session_${r.refDateKey}_${r.sessionIdx}`),
    ...legalAnomalies.map(a=>`${a.employeeId}_${a.type}_${a.refDateKey}`)
  ]);

  try{
    const snap = await db.collection("anomalies").where("refDateKey","==", refDateKey).get({source: "server"});
    const deletions = [];
    snap.forEach(doc=>{
      if(!stillValidIds.has(doc.id)) deletions.push(db.collection("anomalies").doc(doc.id).delete());
    });
    if(deletions.length>0) await Promise.all(deletions);
  }catch(e){
    console.error("cleanupResolvedAnomalies error", e);
  }
}

// Scanne une plage de jours (du plus ancien au plus récent) et synchronise les anomalies
// détectées (persiste les nouvelles, supprime les résolues), jour par jour.
async function scanAndSyncAnomalies(daysBack=7){
  for(let i=daysBack; i>=0; i--){
    const d = new Date(); d.setDate(d.getDate()-i);
    await syncAnomaliesForDay(d);
  }
}

// Logique de détection + persistance + nettoyage pour un jour donné, sans toucher à l'affichage du tableau.
async function syncAnomaliesForDay(refDate){
  const refDateKey = todayKey(refDate);
  const dayStart = new Date(refDate); dayStart.setHours(0,0,0,0);
  const dayEnd = new Date(refDate); dayEnd.setHours(23,59,59,999);

  let dayPunches;
  try{
    dayPunches = await fetchPunchesBetween(dayStart, dayEnd);
  }catch(e){ console.error("syncAnomaliesForDay fetch error", e); return; }

  const byEmployee = {};
  dayPunches.forEach(p=>{
    if(!byEmployee[p.employeeId]) byEmployee[p.employeeId] = { name:p.employeeName, punches:[] };
    byEmployee[p.employeeId].punches.push(p);
  });

  function splitIntoSessionsLocal(punchList){
    const sorted = [...punchList].sort((a,b)=>a.timestamp.toMillis()-b.timestamp.toMillis());
    const sessions = []; let current = null;
    sorted.forEach(p=>{
      if(p.type === "in"){ current = { in:p, pause:null, resume:null, out:null }; sessions.push(current); }
      else if(current){
        if(p.type==="pause") current.pause = p;
        else if(p.type==="resume") current.resume = p;
        else if(p.type==="out") current.out = p;
      } else {
        current = { in:null, pause:null, resume:null, out:null };
        if(p.type==="pause") current.pause = p;
        else if(p.type==="resume") current.resume = p;
        else if(p.type==="out") current.out = p;
        sessions.push(current);
      }
    });
    return sessions;
  }
  function sessionMs(s){
    let total=0, openStart = s.in ? s.in.timestamp.toMillis() : null;
    if(s.pause && openStart!==null){ total += s.pause.timestamp.toMillis()-openStart; openStart=null; }
    if(s.resume){ openStart = s.resume.timestamp.toMillis(); }
    if(s.out && openStart!==null){ total += s.out.timestamp.toMillis()-openStart; openStart=null; }
    return total;
  }

  const sessionAnomalies = [];
  Object.entries(byEmployee).forEach(([empId, data])=>{
    const sessions = splitIntoSessionsLocal(data.punches);
    sessions.forEach((s, idx)=>{
      const ms = sessionMs(s);
      const stretch = longestStretchMs([s.in, s.pause, s.resume, s.out], false);
      if(stretch > ANOMALY_THRESHOLD_MS){
        sessionAnomalies.push({
          employeeId: empId, name: data.name, refDateKey, sessionIdx: idx,
          inTime: s.in ? fmtTime(s.in.timestamp.toDate()) : "—",
          outTime: s.out ? fmtTime(s.out.timestamp.toDate()) : "—",
          totalMs: ms, stretchMs: stretch
        });
      }
    });
  });

  const legalAnomalies = await checkLegalAnomalies(refDate);
  await persistAnomalies(sessionAnomalies, legalAnomalies);
  await cleanupResolvedAnomalies(refDateKey, sessionAnomalies, legalAnomalies);
}

// ============================================================
// ADMIN — ONGLET ANOMALIES (récap persistant)
// ============================================================
async function renderAnomaliesTab(){
  const tbody = document.getElementById("anomalies-table-body");
  const statsEl = document.getElementById("anomalies-stats");
  tbody.innerHTML = `<tr><td colspan="4" style="text-align:center;padding:30px;color:rgba(30,38,36,0.4);">Chargement…</td></tr>`;

  let snap;
  try{
    snap = await db.collection("anomalies").orderBy("detectedAt","desc").get();
  }catch(e){
    console.error(e);
    tbody.innerHTML = `<tr><td colspan="4" style="text-align:center;padding:30px;color:var(--danger);">Erreur de chargement</td></tr>`;
    return;
  }

  const items = snap.docs.map(d=>({id:d.id, ...d.data()}));

  if(items.length === 0){
    tbody.innerHTML = `<tr><td colspan="4" style="text-align:center;padding:40px;color:rgba(30,38,36,0.4);">✅ Aucune anomalie en attente</td></tr>`;
  } else {
    tbody.innerHTML = items.map(a=>{
      const dateLabel = a.refDateKey ? a.refDateKey.split("-").reverse().join("/") : "—";
      const typeLabel = LEGAL_ANOMALY_LABELS[a.type] || a.type;
      const isLegal = a.type !== "long_session";
      return `<tr${isLegal ? ' style="background:rgba(168,65,43,0.04);"' : ""}>
        <td><b>${escapeHtml(a.name)}</b></td>
        <td>${dateLabel}</td>
        <td>${isLegal ? `<span style="color:var(--danger);font-weight:600;">${typeLabel}</span>` : typeLabel}</td>
        <td>${escapeHtml(a.detail)}</td>
      </tr>`;
    }).join("");
  }

  const legalCount = items.filter(a=>a.type!=="long_session").length;
  statsEl.innerHTML = `
    <div class="stat-card"><div class="stat-num">${items.length}</div><div class="stat-label">Anomalies en attente</div></div>
    <div class="stat-card"><div class="stat-num">${legalCount}</div><div class="stat-label">dont seuils légaux dépassés</div></div>
  `;
}

document.getElementById("anomalies-refresh-btn").addEventListener("click", async ()=>{
  showToast("Vérification en cours…");
  await scanAndSyncAnomalies(30);
  await renderAnomaliesTab();
  showToast("Anomalies à jour ✓");
});

function showAnomalyPopupIfNeeded(rows, legalAnomalies){
  const sessionAnomalies = rows.filter(r=>r.anomaly);
  const hasLegal = legalAnomalies && legalAnomalies.length > 0;
  if(sessionAnomalies.length === 0 && !hasLegal) return;

  const modal = document.getElementById("anomaly-modal");
  const list = document.getElementById("anomaly-list");
  document.getElementById("anomaly-modal-title").textContent = "⚠ Anomalies détectées ce jour-là";

  let html = "";

  sessionAnomalies.forEach(r=>{
    html += `
    <div class="anomaly-item">
      <div class="anomaly-item-name">${escapeHtml(r.name)}${r.sessionLabel ? ` · ${r.sessionLabel}` : ""}</div>
      <div class="anomaly-item-detail">Plus de 5h d'affilée sans pause : ${r.inTime} → ${r.outTime !== "—" ? r.outTime : "toujours en service"} · <b>${fmtDuration(r.stretchMs ?? r.totalMs)}</b> d'affilée<br>Vérifiez qu'il ne s'agit pas d'un oubli de pointage de pause ou de sortie.</div>
    </div>`;
  });

  if(hasLegal){
    legalAnomalies.forEach(a=>{
      html += `
      <div class="anomaly-item anomaly-item-legal">
        <div class="anomaly-item-name">${escapeHtml(a.name)} · <span style="color:var(--danger);">${LEGAL_ANOMALY_LABELS[a.type] || "Seuil légal dépassé"}</span></div>
        <div class="anomaly-item-detail">${escapeHtml(a.detail)}</div>
      </div>`;
    });
  }

  list.innerHTML = html;
  modal.classList.add("show");
}

document.getElementById("anomaly-modal-close").addEventListener("click", ()=>{
  document.getElementById("anomaly-modal").classList.remove("show");
});

// ============================================================
// GARDE-FOUS LÉGAUX (Code du travail)
// ============================================================
// Calcule, pour une liste de pointages déjà triés par heure, le temps de travail
// effectif total (ms) en traitant in/resume comme "ouverture" et pause/out comme "fermeture".
function effectiveWorkMs(sortedPunches){
  let total = 0, openStart = null;
  sortedPunches.forEach(p=>{
    if(p.type==="in" || p.type==="resume") openStart = p.timestamp.toMillis();
    else if((p.type==="pause" || p.type==="out") && openStart!==null){
      total += p.timestamp.toMillis() - openStart;
      openStart = null;
    }
  });
  return total;
}

// Amplitude = du tout premier pointage au tout dernier pointage de la journée
function amplitudeMs(sortedPunches){
  if(sortedPunches.length < 2) return 0;
  return sortedPunches[sortedPunches.length-1].timestamp.toMillis() - sortedPunches[0].timestamp.toMillis();
}

// Récupère tous les pointages entre deux dates (incluses), tous employés confondus
async function fetchPunchesBetween(startDate, endDate){
  const snap = await db.collection("punches")
    .where("timestamp",">=", firebase.firestore.Timestamp.fromDate(startDate))
    .where("timestamp","<=", firebase.firestore.Timestamp.fromDate(endDate))
    .orderBy("timestamp","asc")
    .get({source: "server"}); // lecture serveur forcée : évite un cache local périmé juste après une modification
  return snap.docs.map(d=>({id:d.id, ...d.data()}));
}

// Vérifie les garde-fous légaux pour le jour affiché (controlDate) :
// amplitude >13h, travail effectif >10h/jour, repos <11h avec la veille, >48h sur 7 jours glissants,
// et heures complémentaires temps partiel (>10% du contrat) sur la semaine glissante.
async function checkLegalAnomalies(refDate){
  const legalAnomalies = [];
  const refDateKey = todayKey(refDate);

  const dayStart = new Date(refDate); dayStart.setHours(0,0,0,0);
  const dayEnd = new Date(refDate); dayEnd.setHours(23,59,59,999);
  const prevDayStart = new Date(dayStart); prevDayStart.setDate(prevDayStart.getDate()-1);
  const weekStart = new Date(dayStart); weekStart.setDate(weekStart.getDate()-6); // 7 jours glissants incl. refDate

  let todayP, prevDayP, weekP;
  try{
    [todayP, prevDayP, weekP] = await Promise.all([
      fetchPunchesBetween(dayStart, dayEnd),
      fetchPunchesBetween(prevDayStart, dayStart),
      fetchPunchesBetween(weekStart, dayEnd)
    ]);
  }catch(e){
    console.error("checkLegalAnomalies fetch error", e);
    return legalAnomalies;
  }

  // --- Regroupement par employé pour le jour affiché ---
  const byEmpToday = {};
  todayP.forEach(p=>{
    if(!byEmpToday[p.employeeId]) byEmpToday[p.employeeId] = { name:p.employeeName, punches:[] };
    byEmpToday[p.employeeId].punches.push(p);
  });

  Object.entries(byEmpToday).forEach(([empId, data])=>{
    const sorted = [...data.punches].sort((a,b)=>a.timestamp.toMillis()-b.timestamp.toMillis());

    // Amplitude >13h
    const amp = amplitudeMs(sorted);
    if(amp > MAX_AMPLITUDE_MS){
      legalAnomalies.push({
        type:"amplitude", employeeId:empId, name:data.name, refDateKey,
        detail:`Amplitude de la journée : ${fmtDuration(amp)} (max légal 13h)`
      });
    }

    // Travail effectif >10h/jour
    const work = effectiveWorkMs(sorted);
    if(work > MAX_DAILY_WORK_MS){
      legalAnomalies.push({
        type:"daily_work", employeeId:empId, name:data.name, refDateKey,
        detail:`Travail effectif : ${fmtDuration(work)} sur la journée (max légal 10h)`
      });
    }
  });

  // --- Repos quotidien <11h : comparer dernière sortie de la veille à 1ère entrée du jour ---
  const byEmpPrev = {};
  prevDayP.forEach(p=>{
    if(!byEmpPrev[p.employeeId]) byEmpPrev[p.employeeId] = [];
    byEmpPrev[p.employeeId].push(p);
  });
  Object.entries(byEmpToday).forEach(([empId, data])=>{
    const todaySorted = [...data.punches].sort((a,b)=>a.timestamp.toMillis()-b.timestamp.toMillis());
    const firstInToday = todaySorted.find(p=>p.type==="in");
    const prevPunches = byEmpPrev[empId];
    if(!firstInToday || !prevPunches || prevPunches.length===0) return;
    const prevSorted = [...prevPunches].sort((a,b)=>a.timestamp.toMillis()-b.timestamp.toMillis());
    const lastOfPrevDay = prevSorted[prevSorted.length-1];
    const restMs = firstInToday.timestamp.toMillis() - lastOfPrevDay.timestamp.toMillis();
    if(restMs >= 0 && restMs < MIN_DAILY_REST_MS){
      legalAnomalies.push({
        type:"daily_rest", employeeId:empId, name:data.name, refDateKey,
        detail:`Repos entre les deux journées : ${fmtDuration(restMs)} seulement (minimum légal 11h)`
      });
    }
  });

  // --- >48h sur 7 jours glissants + heures complémentaires temps partiel ---
  const byEmpWeek = {};
  weekP.forEach(p=>{
    if(!byEmpWeek[p.employeeId]) byEmpWeek[p.employeeId] = { name:p.employeeName, punches:[] };
    byEmpWeek[p.employeeId].punches.push(p);
  });
  Object.entries(byEmpWeek).forEach(([empId, data])=>{
    const sorted = [...data.punches].sort((a,b)=>a.timestamp.toMillis()-b.timestamp.toMillis());
    const weekWork = effectiveWorkMs(sorted);
    if(weekWork > MAX_WEEKLY_WORK_MS){
      legalAnomalies.push({
        type:"weekly_max", employeeId:empId, name:data.name, refDateKey,
        detail:`${fmtDuration(weekWork)} sur les 7 derniers jours (plafond légal 48h)`
      });
    }

    const emp = state.employees.find(e=>e.id===empId);
    // Temps partiel = contrat de moins de 35 h, quel que soit le type (CDI, CDD, Extra…) — 19/11/2026
    if(emp && emp.contractHours && emp.contractHours < 35){
      const contractMs = emp.contractHours * 60 * 60 * 1000;
      const thresholdMs = contractMs * 1.10; // 10% d'heures complémentaires max
      if(weekWork > thresholdMs){
        legalAnomalies.push({
          type:"complementary", employeeId:empId, name:data.name, refDateKey,
          detail:`${fmtDuration(weekWork)} cette semaine pour un contrat de ${emp.contractHours}h (dépasse les 10% d'heures complémentaires autorisées)`
        });
      }
    }
  });

  return legalAnomalies;
}

async function renderControlTable(){
  const tbody = document.getElementById("control-table-body");
  const statsEl = document.getElementById("control-stats");
  document.getElementById("control-date-label").textContent = fmtControlDateLabel(controlDate);
  document.getElementById("control-today-btn").style.visibility = isSameDay(controlDate, new Date()) ? "hidden" : "visible";

  tbody.innerHTML = `<tr><td colspan="7" style="text-align:center;padding:30px;color:rgba(30,38,36,0.4);">Chargement…</td></tr>`;

  const start = new Date(controlDate); start.setHours(0,0,0,0);
  const end = new Date(controlDate); end.setHours(23,59,59,999);

  let snap;
  try{
    snap = await db.collection("punches")
      .where("timestamp",">=", firebase.firestore.Timestamp.fromDate(start))
      .where("timestamp","<=", firebase.firestore.Timestamp.fromDate(end))
      .orderBy("timestamp","asc")
      .get({source: "server"});
  }catch(e){
    console.error(e);
    tbody.innerHTML = `<tr><td colspan="7" style="text-align:center;padding:30px;color:var(--danger);">Erreur de chargement</td></tr>`;
    return;
  }

  const punches = snap.docs.map(d=>({id:d.id, ...d.data()}));

  // Regrouper par employé pour ce jour précis
  const byEmployee = {};
  punches.forEach(p=>{
    if(!byEmployee[p.employeeId]) byEmployee[p.employeeId] = { name:p.employeeName, punches:[] };
    byEmployee[p.employeeId].punches.push(p);
  });

  // Découpe la liste de pointages d'un employé en sessions successives.
  // Une session démarre à un "in" et se termine à un "out" (ou reste ouverte).
  // "pause"/"resume" à l'intérieur d'une session sont rattachés à celle-ci.
  function splitIntoSessions(punchList){
    const sorted = [...punchList].sort((a,b)=>a.timestamp.toMillis()-b.timestamp.toMillis());
    const sessions = [];
    let current = null;
    sorted.forEach(p=>{
      if(p.type === "in"){
        current = { in:p, pause:null, resume:null, out:null };
        sessions.push(current);
      } else if(current){
        if(p.type==="pause") current.pause = p;
        else if(p.type==="resume") current.resume = p;
        else if(p.type==="out") current.out = p;
      } else {
        // pointage orphelin (pause/reprise/sortie sans entrée préalable ce jour-là)
        current = { in:null, pause:null, resume:null, out:null };
        if(p.type==="pause") current.pause = p;
        else if(p.type==="resume") current.resume = p;
        else if(p.type==="out") current.out = p;
        sessions.push(current);
      }
    });
    return sessions;
  }

  // Calcule le temps de travail effectif d'une session en traitant TOUS ses pointages
  // dans l'ordre chronologique (gère plusieurs pauses/reprises successives sans en perdre).
  function sessionDurationMs(s){
    const all = [s.in, s.pause, s.resume, s.out].filter(Boolean)
      .sort((a,b)=>a.timestamp.toMillis()-b.timestamp.toMillis());
    let total = 0, openStart = null;
    all.forEach(p=>{
      if(p.type==="in" || p.type==="resume") openStart = p.timestamp.toMillis();
      else if((p.type==="pause" || p.type==="out") && openStart!==null){
        total += p.timestamp.toMillis() - openStart;
        openStart = null;
      }
    });
    return total;
  }

  let rows = [];
  const refDateKeyForRows = todayKey(controlDate);
  Object.entries(byEmployee).forEach(([empId, data])=>{
    const sessions = splitIntoSessions(data.punches);
    sessions.forEach((s, idx)=>{
      const ms = sessionDurationMs(s);
      rows.push({
        employeeId: empId,
        name: data.name,
        refDateKey: refDateKeyForRows,
        sessionLabel: sessions.length > 1 ? `Passage ${idx+1}` : "",
        sessionIdx: idx,
        inP: s.in, pauseP: s.pause, resumeP: s.resume, outP: s.out,
        inTime: s.in ? fmtTime(s.in.timestamp.toDate()) : "—",
        pauseTime: s.pause ? fmtTime(s.pause.timestamp.toDate()) : "—",
        resumeTime: s.resume ? fmtTime(s.resume.timestamp.toDate()) : "—",
        outTime: s.out ? fmtTime(s.out.timestamp.toDate()) : "—",
        totalMs: ms,
        stretchMs: longestStretchMs([s.in, s.pause, s.resume, s.out], false),
        incomplete: !s.in || !s.out,
        anomaly: longestStretchMs([s.in, s.pause, s.resume, s.out], false) > ANOMALY_THRESHOLD_MS
      });
    });
  });

  rows.sort((a,b)=> a.name.localeCompare(b.name) || (a.inTime||"").localeCompare(b.inTime||""));
  controlCache = rows;

  if(rows.length === 0){
    tbody.innerHTML = `<tr><td colspan="7" style="text-align:center;padding:30px;color:rgba(30,38,36,0.4);">Aucun pointage ce jour-là</td></tr>`;
  } else {
    // Regrouper les sessions (rows) par équipier pour n'afficher qu'une seule ligne par personne
    const byEmpDisplay = {};
    rows.forEach((r, i)=>{
      if(!byEmpDisplay[r.employeeId]) byEmpDisplay[r.employeeId] = { name:r.name, sessions:[] };
      byEmpDisplay[r.employeeId].sessions.push({...r, rowIndex:i});
    });

    const cell = (punch, time, rowIndex, type, label)=>{
      if(punch){
        return `<div class="punch-cell">
          <span>${time}</span>
          <button class="punch-edit-btn" data-row="${rowIndex}" data-field="${type}" title="Modifier ${label}">✎</button>
        </div>`;
      } else {
        return `<button class="punch-add-btn" data-row="${rowIndex}" data-field="${type}" title="Ajouter ${label}">+ ${label}</button>`;
      }
    };

    tbody.innerHTML = Object.values(byEmpDisplay).map(emp=>{
      const totalMs = emp.sessions.reduce((sum,s)=>sum+s.totalMs,0);
      const hasIncomplete = emp.sessions.some(s=>s.incomplete);
      const hasAnomaly = emp.sessions.some(s=>s.anomaly);

      return `
      <tr>
        <td><b>${escapeHtml(emp.name)}</b></td>
        <td>${emp.sessions.map(s=>`<div class="slot-line">${cell(s.inP, s.inTime, s.rowIndex, "in", "Entrée")}</div>`).join("")}</td>
        <td>${emp.sessions.map(s=>`<div class="slot-line">${cell(s.pauseP, s.pauseTime, s.rowIndex, "pause", "Pause")}</div>`).join("")}</td>
        <td>${emp.sessions.map(s=>`<div class="slot-line">${cell(s.resumeP, s.resumeTime, s.rowIndex, "resume", "Reprise")}</div>`).join("")}</td>
        <td>${emp.sessions.map(s=>`<div class="slot-line">${cell(s.outP, s.outTime, s.rowIndex, "out", "Sortie")}</div>`).join("")}</td>
        <td><b>${totalMs>0 ? fmtDuration(totalMs) : "—"}</b>${hasIncomplete ? ' <span class="pill pill-late" style="margin-left:4px;">incomplet</span>' : ""}${hasAnomaly ? ' <span class="pill pill-late" style="margin-left:4px;">⚠ anomalie</span>' : ""}</td>
      </tr>`;
    }).join("");

    tbody.querySelectorAll(".punch-edit-btn").forEach(btn=>{
      btn.addEventListener("click", ()=>openPunchEditModal(rows[btn.dataset.row], btn.dataset.field));
    });
    tbody.querySelectorAll(".punch-add-btn").forEach(btn=>{
      btn.addEventListener("click", ()=>openPunchAddModal(rows[btn.dataset.row], btn.dataset.field));
    });
  }

  const totalDayMs = rows.reduce((sum,r)=>sum+r.totalMs,0);
  const uniqueEmployees = new Set(rows.map(r=>r.name)).size;
  statsEl.innerHTML = `
    <div class="stat-card"><div class="stat-num">${uniqueEmployees}</div><div class="stat-label">Équipiers présents</div></div>
    <div class="stat-card"><div class="stat-num">${rows.length}</div><div class="stat-label">Passages enregistrés</div></div>
    <div class="stat-card"><div class="stat-num">${fmtDuration(totalDayMs)}</div><div class="stat-label">Total heures du jour</div></div>
  `;

  const legalAnomalies = await checkLegalAnomalies(controlDate);
  const sessionAnomalies = rows.filter(r=>r.anomaly);
  await persistAnomalies(sessionAnomalies, legalAnomalies);
  await cleanupResolvedAnomalies(refDateKeyForRows, sessionAnomalies, legalAnomalies);
  showAnomalyPopupIfNeeded(rows, legalAnomalies);
}

document.getElementById("control-prev-btn").addEventListener("click", ()=>{
  controlDate.setDate(controlDate.getDate()-1);
  renderControlTable();
});
document.getElementById("control-next-btn").addEventListener("click", ()=>{
  controlDate.setDate(controlDate.getDate()+1);
  renderControlTable();
});
document.getElementById("control-today-btn").addEventListener("click", ()=>{
  controlDate = new Date();
  renderControlTable();
});
document.getElementById("control-date-picker").addEventListener("change", (e)=>{
  if(!e.target.value) return;
  const [y,m,d] = e.target.value.split("-").map(Number);
  controlDate = new Date(y, m-1, d);
  renderControlTable();
});

// ---------- ÉDITION / AJOUT / SUPPRESSION D'UN POINTAGE ----------
const FIELD_LABELS = { in:"Entrée", pause:"Pause", resume:"Reprise", out:"Sortie" };
const FIELD_KEY = { in:"inP", pause:"pauseP", resume:"resumeP", out:"outP" };

function openPunchEditModal(row, field){
  const punch = row[FIELD_KEY[field]];
  if(!punch) return;
  const modal = document.getElementById("punch-modal");
  document.getElementById("punch-modal-title").textContent = `Modifier : ${row.name} — ${FIELD_LABELS[field]}`;
  document.getElementById("punch-modal-id").value = punch.id;
  document.getElementById("punch-modal-employee").value = row.employeeId;
  document.getElementById("punch-modal-type").value = field;
  document.getElementById("punch-modal-mode").value = "edit";
  const d = punch.timestamp.toDate();
  document.getElementById("punch-modal-time").value = pad(d.getHours())+":"+pad(d.getMinutes());
  document.getElementById("punch-modal-delete-btn").style.display = "inline-block";
  modal.classList.add("show");
}

function openPunchAddModal(row, field){
  const modal = document.getElementById("punch-modal");
  document.getElementById("punch-modal-title").textContent = `Ajouter : ${row.name} — ${FIELD_LABELS[field]}`;
  document.getElementById("punch-modal-id").value = "";
  document.getElementById("punch-modal-employee").value = row.employeeId;
  document.getElementById("punch-modal-type").value = field;
  document.getElementById("punch-modal-mode").value = "add";
  document.getElementById("punch-modal-time").value = "12:00";
  document.getElementById("punch-modal-delete-btn").style.display = "none";
  modal.classList.add("show");
}

document.getElementById("punch-modal-cancel").addEventListener("click", ()=>{
  document.getElementById("punch-modal").classList.remove("show");
});

document.getElementById("punch-modal-save").addEventListener("click", async ()=>{
  const mode = document.getElementById("punch-modal-mode").value;
  const id = document.getElementById("punch-modal-id").value;
  const employeeId = document.getElementById("punch-modal-employee").value;
  const type = document.getElementById("punch-modal-type").value;
  const timeVal = document.getElementById("punch-modal-time").value; // "HH:MM"
  if(!timeVal){ showToast("Choisissez une heure"); return; }

  const [h,m] = timeVal.split(":").map(Number);
  const newDate = new Date(controlDate);
  newDate.setHours(h, m, 0, 0);

  try{
    if(mode === "edit"){
      await db.collection("punches").doc(id).update({
        timestamp: firebase.firestore.Timestamp.fromDate(newDate)
      });
      showToast("Pointage modifié ✓");
    } else {
      const emp = state.employees.find(e=>e.id===employeeId);
      await db.collection("punches").add({
        employeeId: employeeId,
        employeeName: emp ? emp.name : "",
        type: type,
        timestamp: firebase.firestore.Timestamp.fromDate(newDate)
      });
      showToast("Pointage ajouté ✓");
    }
    document.getElementById("punch-modal").classList.remove("show");
    renderControlTable();
  }catch(e){
    console.error(e);
    showToast("Erreur lors de l'enregistrement");
  }
});

document.getElementById("punch-modal-delete-btn").addEventListener("click", async ()=>{
  const id = document.getElementById("punch-modal-id").value;
  if(!id) return;
  if(!confirm("Supprimer définitivement ce pointage ?")) return;
  try{
    await db.collection("punches").doc(id).delete();
    showToast("Pointage supprimé ✓");
    document.getElementById("punch-modal").classList.remove("show");
    renderControlTable();
  }catch(e){
    console.error(e);
    showToast("Erreur lors de la suppression");
  }
});

document.getElementById("control-export-btn").addEventListener("click", ()=>{
  if(controlCache.length === 0){ showToast("Aucune donnée à exporter"); return; }
  const dayLabel = todayKey(controlDate);
  let csv = "Équipier;Passage;Entrée;Pause;Reprise;Sortie;Total\n";
  controlCache.forEach(r=>{
    const total = r.totalMs>0 ? fmtDuration(r.totalMs).replace("h",",") : "";
    csv += `${r.name};${r.sessionLabel || "1"};${r.inTime};${r.pauseTime};${r.resumeTime};${r.outTime};${total}\n`;
  });
  const blob = new Blob(["\uFEFF"+csv], {type:"text/csv;charset=utf-8;"});
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `pointage_${dayLabel}.csv`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
  showToast("Export CSV téléchargé ✓");
});


// Renvoie le dernier statut du jour pour un employé : 'out' | 'in' | 'pause'
function lastStatusFor(employeeId){
  const punches = state.todayPunches.filter(p=>p.employeeId===employeeId);
  if(punches.length===0) return {status:"out", last:null};
  const last = punches[punches.length-1];
  let status = "out";
  if(last.type==="in" || last.type==="resume") status = "in";
  else if(last.type==="pause") status = "pause";
  else if(last.type==="out") status = "out";
  return {status, last};
}

function totalWorkedMs(employeeId){
  const punches = state.todayPunches.filter(p=>p.employeeId===employeeId)
    .sort((a,b)=>a.timestamp.toMillis()-b.timestamp.toMillis());
  let total = 0, openStart = null;
  for(const p of punches){
    const t = p.timestamp.toMillis();
    if(p.type==="in" || p.type==="resume"){
      openStart = t;
    } else if((p.type==="pause" || p.type==="out") && openStart!==null){
      total += (t - openStart);
      openStart = null;
    }
  }
  if(openStart!==null) total += (Date.now() - openStart); // session en cours
  return total;
}

function fmtDuration(ms){
  const totalMin = Math.floor(ms/60000);
  const h = Math.floor(totalMin/60), m = totalMin%60;
  return `${h}h${pad(m)}`;
}

// Type de pointage suivant logique : out->in, in->pause, pause->resume, in/resume->out (choix via UI)
function nextActionsFor(status){
  if(status==="out") return [{type:"in", label:"Pointer l'arrivée"}];
  if(status==="in") return [{type:"pause", label:"Partir en pause"}, {type:"out", label:"Pointer la sortie"}];
  if(status==="pause") return [{type:"resume", label:"Reprendre le travail"}, {type:"out", label:"Pointer la sortie"}];
  return [];
}

// ============================================================
// RENDER : HOME GRID
// ============================================================
function renderHomeGrid(){
  const grid = document.getElementById("emp-grid");
  if(state.employees.length===0){
    grid.innerHTML = `<div class="empty-state" style="grid-column:1/-1;">
      <b>Aucun équipier configuré</b>
      Demandez à votre gérant de vous ajouter dans l'espace administration.
    </div>`;
    return;
  }
  grid.innerHTML = state.employees.map(emp=>{
    const {status} = lastStatusFor(emp.id);
    const statusLabel = status==="in" ? "En service" : status==="pause" ? "En pause" : "Hors service";
    const statusClass = status==="in" ? "status-in" : status==="pause" ? "status-pause" : "status-out";
    return `
      <div class="emp-card" data-id="${emp.id}">
        <div class="emp-avatar">${avatarHtml(emp)}</div>
        <div class="emp-name">${escapeHtml(emp.name)}</div>
        <div class="emp-status ${statusClass}">${statusLabel}</div>
      </div>`;
  }).join("");
  grid.querySelectorAll(".emp-card").forEach(card=>{
    card.addEventListener("click", ()=>openPunchChoice(card.dataset.id));
  });
}

// Photo de l'équipier (vignette data:image enregistrée dans sa fiche) ou initiales — 19/11/2026
function avatarHtml(emp){
  if(emp && typeof emp.photo==="string" && emp.photo.startsWith("data:image/")) return `<img src="${emp.photo}" alt="">`;
  return initials(emp ? emp.name : "");
}
// Réduit la photo (entière, sans recadrage) à 360 px maximum en JPEG pour rester léger dans la base
function photoVignette(file){
  return new Promise((ok,ko)=>{
    const img=new Image(), u=URL.createObjectURL(file);
    img.onload=()=>{
      const k=Math.min(1,360/Math.max(img.naturalWidth,img.naturalHeight)), w=Math.round(img.naturalWidth*k), h=Math.round(img.naturalHeight*k);
      const c=document.createElement("canvas"); c.width=w; c.height=h;
      const x=c.getContext("2d"); x.fillStyle="#fff"; x.fillRect(0,0,w,h); x.drawImage(img,0,0,w,h);
      URL.revokeObjectURL(u); ok(c.toDataURL("image/jpeg",0.8));
    };
    img.onerror=ko; img.src=u;
  });
}

function escapeHtml(str){
  const d = document.createElement("div");
  d.textContent = str;
  return d.innerHTML;
}

// ============================================================
// PIN SCREEN
// ============================================================
function buildNumpad(){
  const pad_ = document.getElementById("numpad");
  const keys = ["1","2","3","4","5","6","7","8","9","","0","del"];
  pad_.innerHTML = keys.map(k=>{
    if(k==="") return `<div></div>`;
    if(k==="del") return `<button class="num-btn ghost" data-key="del">Effacer</button>`;
    return `<button class="num-btn" data-key="${k}">${k}</button>`;
  }).join("");
  pad_.querySelectorAll(".num-btn").forEach(btn=>{
    btn.addEventListener("click", ()=>onNumpadPress(btn.dataset.key));
  });
}

function openPinScreen(employeeId){
  const emp = state.employees.find(e=>e.id===employeeId);
  if(!emp) return;
  state.selectedEmployee = emp;
  state.pinBuffer = "";
  state.pinCreateStep = 1;
  state.pinFirstEntry = "";
  state.pinMode = emp.pinHash ? "check" : "create";

  document.getElementById("pin-avatar").innerHTML = avatarHtml(emp);
  document.getElementById("pin-name").textContent = emp.name;
  document.getElementById("pin-msg").textContent = "";

  if(state.pinMode === "create"){
    document.getElementById("pin-sub").textContent = "Première fois ? Créez votre code à 4 chiffres";
  } else {
    document.getElementById("pin-sub").textContent = "Entrez votre code";
  }
  renderPinDots();
  showScreen("screen-pin");
}

function renderPinDots(){
  const dots = document.querySelectorAll("#pin-dots .pin-dot");
  dots.forEach((dot,i)=>{
    dot.className = "pin-dot" + (i < state.pinBuffer.length ? " filled" : "");
  });
}

function shakeDotsError(msg){
  const dots = document.querySelectorAll("#pin-dots .pin-dot");
  dots.forEach(d=>d.classList.add("error"));
  document.getElementById("pin-msg").textContent = msg;
  setTimeout(()=>{
    dots.forEach(d=>d.classList.remove("error"));
    state.pinBuffer = "";
    renderPinDots();
  }, 550);
}

async function onNumpadPress(key){
  if(key === "del"){
    state.pinBuffer = state.pinBuffer.slice(0,-1);
    renderPinDots();
    return;
  }
  if(state.pinBuffer.length >= 4) return;
  state.pinBuffer += key;
  renderPinDots();

  if(state.pinBuffer.length === 4){
    await handlePinComplete();
  }
}

async function handlePinComplete(){
  const emp = state.selectedEmployee;

  if(state.pinMode === "create"){
    if(state.pinCreateStep === 1){
      state.pinFirstEntry = state.pinBuffer;
      state.pinBuffer = "";
      state.pinCreateStep = 2;
      document.getElementById("pin-sub").textContent = "Confirmez votre code";
      renderPinDots();
      return;
    } else {
      if(state.pinBuffer !== state.pinFirstEntry){
        shakeDotsError("Les codes ne correspondent pas");
        state.pinCreateStep = 1;
        state.pinFirstEntry = "";
        document.getElementById("pin-sub").textContent = "Première fois ? Créez votre code à 4 chiffres";
        return;
      }
      // Enregistrer le PIN
      const hash = await sha256(emp.id + ":" + state.pinBuffer);
      try{
        await db.collection("employees").doc(emp.id).update({ pinHash: hash });
        showToast("Code créé ✓ Bienvenue " + emp.name.split(" ")[0]);
        finishPunch(emp);
      }catch(e){
        console.error(e);
        shakeDotsError("Erreur, réessayez");
      }
    }
  } else {
    // mode check
    const hash = await sha256(emp.id + ":" + state.pinBuffer);
    if(hash === emp.pinHash){
      finishPunch(emp);
    } else {
      shakeDotsError("Code incorrect");
    }
  }
}

document.getElementById("pin-back-btn").addEventListener("click", ()=>{
  state.pinBuffer = "";
  state.pendingPunch = null;
  showScreen("screen-home");
});

// ============================================================
// PUNCH FLOW
// ============================================================
// Menu de choix affiché quand on touche son nom : actions de pointage (selon le
// statut) + "Scanner mon QR" (installer l'Espace équipier). — 03/12/2026
const PUNCH_ICON = {in:"🟢", pause:"⏸️", out:"🔴", resume:"▶️"};
function openPunchChoice(empId){
  const emp = state.employees.find(e=>e.id===empId); if(!emp) return;
  const {status} = lastStatusFor(emp.id);
  const actions = nextActionsFor(status);
  const statusLabel = status==="in" ? "En service" : status==="pause" ? "En pause" : "Hors service";
  closeOverlay("punch-choice-ov");
  const o = document.createElement("div"); o.id = "punch-choice-ov";
  o.style.cssText = "position:fixed;inset:0;z-index:9000;background:rgba(6,7,10,.93);display:flex;align-items:center;justify-content:center;padding:22px;font-family:Inter,sans-serif";
  const btns = actions.map(a=>`<button data-type="${a.type}" style="display:flex;align-items:center;gap:12px;width:100%;background:var(--gold,#d4af37);color:#1a1400;border:none;border-radius:16px;padding:18px 20px;font-size:17px;font-weight:700;cursor:pointer;margin-bottom:12px"><span style="font-size:21px">${PUNCH_ICON[a.type]||"⏱️"}</span>${a.label}</button>`).join("");
  o.innerHTML = `<div style="width:100%;max-width:380px;text-align:center">
    <div style="width:84px;height:84px;border-radius:50%;overflow:hidden;margin:0 auto 10px;border:2px solid var(--gold,#d4af37);display:flex;align-items:center;justify-content:center;background:#161616;font-size:30px;font-weight:700;color:var(--gold,#d4af37)">${avatarHtml(emp)}</div>
    <div style="font-size:21px;font-weight:700;color:#f1f1f1">${escapeHtml(emp.name)}</div>
    <div style="font-size:13px;color:#9a9a9a;margin-bottom:22px">${statusLabel}</div>
    ${btns}
    <button data-qr="1" style="display:flex;align-items:center;gap:12px;width:100%;background:transparent;color:#f1f1f1;border:1px solid #2f2f2f;border-radius:16px;padding:18px 20px;font-size:17px;font-weight:600;cursor:pointer;margin-bottom:12px"><span style="font-size:21px">📱</span>Scanner mon QR code</button>
    <button data-cancel="1" style="width:100%;background:none;color:#9a9a9a;border:none;padding:10px;font-size:15px;cursor:pointer">Annuler</button>
  </div>`;
  document.body.appendChild(o);
  o.querySelectorAll("[data-type]").forEach(b=>b.addEventListener("click", ()=>{ state.pendingPunch = b.dataset.type; closeOverlay("punch-choice-ov"); openPinScreen(emp.id); }));
  o.querySelector("[data-qr]").addEventListener("click", ()=>{ closeOverlay("punch-choice-ov"); showMyQr(emp); });
  o.querySelector("[data-cancel]").addEventListener("click", ()=>closeOverlay("punch-choice-ov"));
  o.addEventListener("click", e=>{ if(e.target===o) closeOverlay("punch-choice-ov"); });
}
function closeOverlay(id){ const o=document.getElementById(id); if(o) o.remove(); }
function showMyQr(emp){
  const lien = "https://cevapizza11.github.io/equipier/#moi/" + emp.id;
  closeOverlay("qr-ov");
  const o = document.createElement("div"); o.id = "qr-ov";
  o.style.cssText = "position:fixed;inset:0;z-index:9000;background:rgba(6,7,10,.96);display:flex;align-items:center;justify-content:center;padding:22px;font-family:Inter,sans-serif";
  o.innerHTML = `<div style="width:100%;max-width:360px;text-align:center">
    <div style="font-size:19px;font-weight:700;color:#f1f1f1;margin-bottom:5px">Mon espace équipier</div>
    <div style="font-size:13px;color:#9a9a9a;margin-bottom:16px;line-height:1.5">Scanne ce QR avec l'appareil photo de ton téléphone pour installer ton espace (planning, congés, absences…). Au 1<sup>er</sup> accès, tape ton code PIN.</div>
    <div id="qr-box" style="background:#fff;padding:14px;border-radius:14px;display:inline-block;line-height:0"></div>
    <div style="font-size:18px;font-weight:700;color:var(--gold,#d4af37);margin-top:14px">${escapeHtml(emp.name)}</div>
    <button id="qr-close" style="margin-top:20px;width:100%;background:var(--gold,#d4af37);color:#1a1400;border:none;border-radius:14px;padding:15px;font-size:16px;font-weight:700;cursor:pointer">Fermer</button>
  </div>`;
  document.body.appendChild(o);
  try{ new QRCode(document.getElementById("qr-box"), {text:lien, width:230, height:230, colorDark:"#000000", colorLight:"#ffffff", correctLevel:QRCode.CorrectLevel.M}); }
  catch(e){ document.getElementById("qr-box").textContent = "(QR indisponible)"; }
  document.getElementById("qr-close").addEventListener("click", ()=>closeOverlay("qr-ov"));
  o.addEventListener("click", e=>{ if(e.target===o) closeOverlay("qr-ov"); });
}
// Après le PIN : si une action a été choisie dans le menu, on la réalise directement
function finishPunch(emp){
  if(state.pendingPunch){ const t = state.pendingPunch; state.pendingPunch = null; doPunch(emp, t); }
  else { proceedToPunch(emp); }
}
function proceedToPunch(emp){
  const {status} = lastStatusFor(emp.id);
  const actions = nextActionsFor(status);

  if(actions.length === 1){
    doPunch(emp, actions[0].type);
  } else {
    // plusieurs choix possibles (pause ou sortie) -> mini choix rapide via confirm screen actions
    showChoiceForPunch(emp, actions);
  }
}

function showChoiceForPunch(emp, actions){
  // Réutilise l'écran PIN en mode "choix" simplifié : on construit un petit menu dans pin-msg
  const pinWrap = document.querySelector(".pin-wrap");
  document.getElementById("pin-sub").textContent = "Que voulez-vous faire ?";
  document.getElementById("pin-dots").style.display = "none";
  document.getElementById("numpad").innerHTML = actions.map(a=>
    `<button class="num-btn ghost" style="grid-column:span 3;background:rgba(250,246,238,0.08);border-radius:14px;aspect-ratio:auto;padding:16px;font-family:Inter;font-size:15px;" data-action="${a.type}">${a.label}</button>`
  ).join("");
  document.querySelectorAll("#numpad [data-action]").forEach(btn=>{
    btn.addEventListener("click", ()=>{
      doPunch(emp, btn.dataset.action);
      // reset numpad pour le prochain usage
      setTimeout(()=>{
        document.getElementById("pin-dots").style.display = "flex";
        buildNumpad();
      }, 100);
    });
  });
}

async function doPunch(emp, type){
  const now = new Date();

  try{
    await db.collection("punches").add({
      employeeId: emp.id,
      employeeName: emp.name,
      type: type,
      timestamp: firebase.firestore.Timestamp.fromDate(now)
    });
  }catch(e){
    console.error("doPunch error", e);
    showToast("Erreur réseau, réessayez");
    showScreen("screen-home");
    return;
  }

  showConfirmScreen(emp, type, now);
}

function showConfirmScreen(emp, type, time){
  const icon = document.getElementById("confirm-icon");
  const title = document.getElementById("confirm-title");
  const lateWrap = document.getElementById("confirm-late-wrap");

  const ICONS = {
    in: `<svg viewBox="0 0 24 24" fill="none" stroke="#4C7A5E" stroke-width="2.5"><path d="M5 12l5 5L20 7"/></svg>`,
    resume: `<svg viewBox="0 0 24 24" fill="none" stroke="#4C7A5E" stroke-width="2.5"><path d="M5 12l5 5L20 7"/></svg>`,
    pause: `<svg viewBox="0 0 24 24" fill="none" stroke="#C1602F" stroke-width="2.5"><rect x="6" y="5" width="4" height="14" rx="1"/><rect x="14" y="5" width="4" height="14" rx="1"/></svg>`,
    out: `<svg viewBox="0 0 24 24" fill="none" stroke="#A8412B" stroke-width="2.5"><path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><path d="M16 17l5-5-5-5"/><path d="M21 12H9"/></svg>`
  };
  const TITLES = { in:"Arrivée enregistrée", resume:"Reprise enregistrée", pause:"Bonne pause !", out:"Sortie enregistrée" };
  const CLASS = { in:"in", resume:"in", pause:"pause", out:"out" };

  icon.className = "confirm-icon " + CLASS[type];
  icon.innerHTML = ICONS[type];
  title.textContent = TITLES[type];
  document.getElementById("confirm-name").textContent = emp.name;
  document.getElementById("confirm-time").textContent = fmtTime(time);
  lateWrap.innerHTML = "";

  showScreen("screen-confirm");
  document.getElementById("pin-dots").style.display = "flex";

  setTimeout(()=>{
    showScreen("screen-home");
  }, 2200);
}

// ============================================================
// ADMIN — UNLOCK
// ============================================================
document.getElementById("admin-dot-trigger").addEventListener("click", openLock);
let dotClicks = 0;

function openLock(){
  document.getElementById("lock-screen").style.display = "flex";
  document.getElementById("lock-input").value = "";
  document.getElementById("lock-error").textContent = "";
  setTimeout(()=>document.getElementById("lock-input").focus(), 100);
}
document.getElementById("lock-cancel-btn").addEventListener("click", ()=>{
  document.getElementById("lock-screen").style.display = "none";
});
document.getElementById("lock-confirm-btn").addEventListener("click", checkAdminPin);
document.getElementById("lock-input").addEventListener("keydown", (e)=>{
  if(e.key === "Enter") checkAdminPin();
});

async function checkAdminPin(){
  const val = document.getElementById("lock-input").value.trim();
  if(!val){ return; }
  const hash = await sha256("ADMIN:" + val);
  if(!state.settings.adminPinHash){
    // Premier réglage : on définit ce code comme code admin
    await db.collection("settings").doc("general").set({ ...state.settings, adminPinHash: hash }, {merge:true});
    state.settings.adminPinHash = hash;
    showToast("Code administration défini ✓");
    enterAdmin();
    return;
  }
  if(hash === state.settings.adminPinHash){
    enterAdmin();
  } else {
    document.getElementById("lock-error").textContent = "Code incorrect";
  }
}

function enterAdmin(){
  document.getElementById("lock-screen").style.display = "none";
  state.isAdminUnlocked = true;
  showScreen("screen-admin");
  renderTodayTable();
  renderEmployeesTable();
  populateReportMonths();
  controlDate = new Date();
  renderControlTable();
  scanAndSyncAnomalies(7).then(renderAnomaliesTab); // synchro silencieuse des 7 derniers jours
}

document.getElementById("admin-exit-btn").addEventListener("click", ()=>{
  state.isAdminUnlocked = false;
  showScreen("screen-home");
});

// ---------- ADMIN TABS ----------
document.querySelectorAll(".admin-tab").forEach(tab=>{
  tab.addEventListener("click", ()=>{
    document.querySelectorAll(".admin-tab").forEach(t=>t.classList.remove("active"));
    document.querySelectorAll(".admin-section").forEach(s=>s.classList.remove("active"));
    tab.classList.add("active");
    document.getElementById("tab-"+tab.dataset.tab).classList.add("active");
    if(tab.dataset.tab === "reports"){ renderReportTable(); renderReportDetailTable(); }
    if(tab.dataset.tab === "control") renderControlTable();
    if(tab.dataset.tab === "anomalies") renderAnomaliesTab();
    if(tab.dataset.tab === "paie") initPaie();
  });
});

// ============================================================
// ADMIN — TODAY TABLE
// ============================================================
function renderTodayTable(){
  const tbody = document.getElementById("today-table-body");
  const statsEl = document.getElementById("today-stats");

  if(state.employees.length === 0){
    tbody.innerHTML = `<tr><td colspan="7" style="text-align:center;color:rgba(30,38,36,0.4);padding:30px;">Aucun équipier configuré</td></tr>`;
    statsEl.innerHTML = "";
    return;
  }

  let presentCount = 0;

  tbody.innerHTML = state.employees.map(emp=>{
    const punches = state.todayPunches.filter(p=>p.employeeId===emp.id);
    const get = (type)=> punches.find(p=>p.type===type);
    const inP = get("in"), pauseP = get("pause"), resumeP = get("resume"), outP = get("out");
    const {status} = lastStatusFor(emp.id);
    if(status !== "out" || inP) presentCount++;

    const statusPill = status==="in" ? `<span class="pill pill-in">En service</span>`
      : status==="pause" ? `<span class="pill pill-pause">En pause</span>`
      : inP ? `<span class="pill pill-out">Terminé</span>`
      : `<span class="pill pill-out">—</span>`;

    const total = punches.length>0 ? fmtDuration(totalWorkedMs(emp.id)) : "—";

    return `<tr>
      <td><b>${escapeHtml(emp.name)}</b></td>
      <td>${inP ? fmtTime(inP.timestamp.toDate()) : "—"}</td>
      <td>${pauseP ? fmtTime(pauseP.timestamp.toDate()) : "—"}</td>
      <td>${resumeP ? fmtTime(resumeP.timestamp.toDate()) : "—"}</td>
      <td>${outP ? fmtTime(outP.timestamp.toDate()) : "—"}</td>
      <td>${total}</td>
      <td>${statusPill}</td>
    </tr>`;
  }).join("");

  statsEl.innerHTML = `
    <div class="stat-card"><div class="stat-num">${presentCount}</div><div class="stat-label">Présents aujourd'hui</div></div>
    <div class="stat-card"><div class="stat-num">${state.employees.length}</div><div class="stat-label">Équipiers actifs</div></div>
  `;
}
document.getElementById("refresh-today-btn").addEventListener("click", renderTodayTable);

// ============================================================
// ADMIN — EMPLOYEES TABLE
// ============================================================
function renderEmployeesTable(){
  const tbody = document.getElementById("employees-table-body");
  if(state.employees.length === 0){
    tbody.innerHTML = `<tr><td colspan="7" style="text-align:center;color:rgba(30,38,36,0.4);padding:30px;">Aucun équipier. Cliquez sur "+ Ajouter".</td></tr>`;
    return;
  }
  // Même liste que Planning & RH (anciens libellés gardés pour les fiches existantes)
  const CONTRACT_LABELS = { CDI:"CDI", CDD:"CDD", Extra:"Extra", Apprenti:"Apprenti", Saisonnier:"Saisonnier", Stage:"Stage", temps_plein:"Temps plein", temps_partiel:"Temps partiel" };
  tbody.innerHTML = state.employees.map(emp=>{
    const {status} = lastStatusFor(emp.id);
    const statusPill = status==="in" ? `<span class="pill pill-in">En service</span>`
      : status==="pause" ? `<span class="pill pill-pause">En pause</span>`
      : `<span class="pill pill-out">Hors service</span>`;
    const contractLabel = emp.contractType ? `${CONTRACT_LABELS[emp.contractType]||emp.contractType} · ${emp.contractHours}h${emp.contractHours && emp.contractHours<35 ? " (temps partiel)" : ""}` : "—";
    return `<tr>
      <td><div class="emp-avatar mini">${avatarHtml(emp)}</div></td>
      <td><b>${escapeHtml(emp.name)}</b></td>
      <td>${contractLabel}</td>
      <td>${emp.pinHash ? "✅ Oui" : "— Pas encore"}</td>
      <td>${emp.plannedTime || "—"}</td>
      <td>${statusPill}</td>
      <td style="white-space:nowrap;">
        <button class="btn btn-ghost btn-sm" data-action="edit" data-id="${emp.id}">Modifier</button>
        <button class="btn btn-ghost btn-sm" data-action="reset-pin" data-id="${emp.id}">Réinit. PIN</button>
        <button class="btn btn-danger btn-sm" data-action="remove" data-id="${emp.id}">Retirer</button>
      </td>
    </tr>`;
  }).join("");

  tbody.querySelectorAll("[data-action='edit']").forEach(b=>b.addEventListener("click", ()=>openEmployeeModal(b.dataset.id)));
  tbody.querySelectorAll("[data-action='reset-pin']").forEach(b=>b.addEventListener("click", ()=>resetEmployeePin(b.dataset.id)));
  tbody.querySelectorAll("[data-action='remove']").forEach(b=>b.addEventListener("click", ()=>removeEmployee(b.dataset.id)));
}

async function resetEmployeePin(id){
  const emp = state.employees.find(e=>e.id===id);
  if(!confirm(`Réinitialiser le code PIN de ${emp.name} ?\nIl/elle devra en créer un nouveau au prochain pointage.`)) return;
  await db.collection("employees").doc(id).update({ pinHash: null });
  showToast("Code PIN réinitialisé");
}

async function removeEmployee(id){
  const emp = state.employees.find(e=>e.id===id);
  if(!confirm(`Retirer ${emp.name} de la liste des équipiers actifs ?\n(L'historique de pointage est conservé)`)) return;
  await db.collection("employees").doc(id).update({ active: false });
  showToast("Équipier retiré");
}

// ---------- EMPLOYEE MODAL ----------
document.getElementById("add-employee-btn").addEventListener("click", ()=>openEmployeeModal(null));
document.getElementById("emp-modal-cancel").addEventListener("click", closeEmployeeModal);

// QR code de l'Espace équipier (affiché sur la fiche d'un équipier existant) — 03/12/2026
let _qrEquipier = null;
function afficherQrEquipier(id){
  const box = document.getElementById("emp-qr-box");
  const cont = document.getElementById("emp-qr");
  if(!box || !cont) return;
  if(!id || typeof QRCode === "undefined"){ box.style.display = "none"; cont.innerHTML = ""; return; }
  const lien = "https://cevapizza11.github.io/equipier/#moi/" + id;
  cont.innerHTML = "";
  try{ _qrEquipier = new QRCode(cont, {text:lien, width:120, height:120, colorDark:"#000000", colorLight:"#ffffff", correctLevel:QRCode.CorrectLevel.M}); }
  catch(e){ box.style.display="none"; return; }
  box.style.display = "";
  const cp = document.getElementById("emp-qr-copy");
  if(cp) cp.onclick = ()=>{
    (navigator.clipboard ? navigator.clipboard.writeText(lien) : Promise.reject())
      .then(()=>{ cp.textContent="✓ Lien copié"; setTimeout(()=>cp.textContent="📋 Copier le lien",1600); })
      .catch(()=>{ prompt("Copie ce lien :", lien); });
  };
}
function openEmployeeModal(id){
  const modal = document.getElementById("employee-modal");
  const title = document.getElementById("employee-modal-title");
  if(id){
    const emp = state.employees.find(e=>e.id===id);
    title.textContent = "Modifier l'équipier";
    document.getElementById("emp-id-field").value = emp.id;
    document.getElementById("emp-name-field").value = emp.name;
    document.getElementById("emp-contract-type-field").value = ({temps_plein:"CDI",temps_partiel:"CDI"})[emp.contractType] || emp.contractType || "";
    document.getElementById("emp-contract-hours-field").value = emp.contractHours || "";
    document.getElementById("emp-time-field").value = emp.plannedTime || "";
    document.getElementById("emp-chef-field").checked = (emp.role === "chef");
    photoModal = emp.photo || null;
  } else {
    title.textContent = "Ajouter un équipier";
    document.getElementById("emp-id-field").value = "";
    document.getElementById("emp-name-field").value = "";
    document.getElementById("emp-contract-type-field").value = "";
    document.getElementById("emp-contract-hours-field").value = "";
    document.getElementById("emp-time-field").value = "";
    document.getElementById("emp-chef-field").checked = false;
    photoModal = null;
  }
  photoModifiee = false;
  afficherPhotoModal();
  afficherQrEquipier(id);
  modal.classList.add("show");
}
let photoModal = null, photoModifiee = false;
function afficherPhotoModal(){
  document.getElementById("emp-photo-preview").innerHTML = photoModal ? `<img src="${photoModal}" alt="">` : "—";
  document.getElementById("emp-photo-remove").style.display = photoModal ? "inline-block" : "none";
}
document.getElementById("emp-photo-field").addEventListener("change", async e=>{
  const f = e.target.files[0]; if(!f) return;
  try{ photoModal = await photoVignette(f); photoModifiee = true; afficherPhotoModal(); }
  catch(err){ showToast("Photo illisible"); }
  e.target.value = "";
});
document.getElementById("emp-photo-remove").addEventListener("click", ()=>{ photoModal = null; photoModifiee = true; afficherPhotoModal(); });
function closeEmployeeModal(){
  document.getElementById("employee-modal").classList.remove("show");
}

document.getElementById("emp-modal-save").addEventListener("click", async ()=>{
  const id = document.getElementById("emp-id-field").value;
  const name = document.getElementById("emp-name-field").value.trim();
  const contractType = document.getElementById("emp-contract-type-field").value;
  const contractHoursRaw = document.getElementById("emp-contract-hours-field").value;
  const contractHours = contractHoursRaw ? parseFloat(contractHoursRaw) : null;
  const plannedTime = document.getElementById("emp-time-field").value;
  const estChef = document.getElementById("emp-chef-field").checked;

  if(!name){ showToast("Le nom est obligatoire"); return; }
  if(!contractType){ showToast("Le type de contrat est obligatoire"); return; }
  if(!contractHours || contractHours <= 0){ showToast("Les heures contractuelles sont obligatoires"); return; }
  if(contractHours > 48){
    showToast("Un contrat ne peut pas dépasser 48h/semaine"); return;
  }

  try{
    if(id){
      await db.collection("employees").doc(id).update({ name, contractType, contractHours, plannedTime, role: estChef ? "chef" : firebase.firestore.FieldValue.delete(), ...(photoModifiee ? { photo: photoModal || firebase.firestore.FieldValue.delete() } : {}) });
      showToast("Équipier modifié ✓");
    } else {
      await db.collection("employees").add({
        name, contractType, contractHours, plannedTime, active:true, pinHash:null, ...(estChef ? { role:"chef" } : {}), ...(photoModal ? { photo: photoModal } : {}),
        createdAt: firebase.firestore.Timestamp.now()
      });
      showToast("Équipier ajouté ✓");
    }
    closeEmployeeModal();
  }catch(e){
    console.error(e);
    showToast("Erreur lors de l'enregistrement");
  }
});

// ============================================================
// ADMIN — MONTHLY REPORTS
// ============================================================
function populateReportMonths(){
  const sel = document.getElementById("report-month");
  const now = new Date();
  let opts = [];
  for(let i=0;i<12;i++){
    const d = new Date(now.getFullYear(), now.getMonth()-i, 1);
    const label = d.toLocaleDateString('fr-FR', {month:'long', year:'numeric'});
    const value = d.getFullYear()+"-"+pad(d.getMonth()+1);
    opts.push(`<option value="${value}">${label.charAt(0).toUpperCase()+label.slice(1)}</option>`);
  }
  sel.innerHTML = opts.join("");
  sel.addEventListener("change", ()=>{ renderReportTable(); renderReportDetailTable(); });

  // Sous-onglets Résumé / Détail
  document.querySelectorAll(".report-sub-tab").forEach(btn=>{
    btn.addEventListener("click", ()=>{
      document.querySelectorAll(".report-sub-tab").forEach(b=>b.classList.remove("active"));
      btn.classList.add("active");
      const tab = btn.dataset.rtab;
      document.getElementById("report-view-summary").style.display = tab==="summary" ? "" : "none";
      document.getElementById("report-view-detail").style.display = tab==="detail" ? "" : "none";
      if(tab==="detail") renderReportDetailTable();
    });
  });
}

let reportCache = [];       // résumé (pour export CSV résumé)
let reportDetailCache = []; // détail (pour export CSV détail)

async function renderReportTable(){
  const monthVal = document.getElementById("report-month").value;
  if(!monthVal) return;
  const [year, month] = monthVal.split("-").map(Number);
  const start = new Date(year, month-1, 1, 0,0,0);
  const end = new Date(year, month, 1, 0,0,0);

  const tbody = document.getElementById("report-table-body");
  tbody.innerHTML = `<tr><td colspan="3" style="text-align:center;padding:30px;color:rgba(26,26,26,0.4);">Chargement…</td></tr>`;

  let snap;
  try{
    snap = await db.collection("punches")
      .where("timestamp",">=", firebase.firestore.Timestamp.fromDate(start))
      .where("timestamp","<", firebase.firestore.Timestamp.fromDate(end))
      .orderBy("timestamp","asc")
      .get();
  }catch(e){
    console.error(e);
    tbody.innerHTML = `<tr><td colspan="3" style="text-align:center;padding:30px;color:var(--danger);">Erreur de chargement</td></tr>`;
    return;
  }

  const punches = snap.docs.map(d=>({id:d.id, ...d.data()}));
  const byEmployee = {};
  punches.forEach(p=>{
    if(!byEmployee[p.employeeId]) byEmployee[p.employeeId] = { name:p.employeeName, byDay:{} };
    const day = todayKey(p.timestamp.toDate());
    if(!byEmployee[p.employeeId].byDay[day]) byEmployee[p.employeeId].byDay[day] = [];
    byEmployee[p.employeeId].byDay[day].push(p);
  });

  let rows = [], totalHoursAll = 0;
  Object.entries(byEmployee).forEach(([empId, data])=>{
    let totalMs = 0, daysWorked = 0;
    Object.values(data.byDay).forEach(dayPunches=>{
      daysWorked++;
      dayPunches.sort((a,b)=>a.timestamp.toMillis()-b.timestamp.toMillis());
      let openStart = null;
      dayPunches.forEach(p=>{
        if(p.type==="in"||p.type==="resume") openStart=p.timestamp.toMillis();
        else if((p.type==="pause"||p.type==="out")&&openStart!==null){ totalMs+=p.timestamp.toMillis()-openStart; openStart=null; }
      });
    });
    totalHoursAll += totalMs;
    rows.push({ name:data.name, daysWorked, totalMs });
  });

  rows.sort((a,b)=>a.name.localeCompare(b.name));
  reportCache = rows;

  if(rows.length === 0){
    tbody.innerHTML = `<tr><td colspan="3" style="text-align:center;padding:30px;color:rgba(26,26,26,0.4);">Aucun pointage ce mois-ci</td></tr>`;
  } else {
    tbody.innerHTML = rows.map(r=>`
      <tr>
        <td><b>${escapeHtml(r.name)}</b></td>
        <td>${r.daysWorked}</td>
        <td>${fmtDuration(r.totalMs)}</td>
      </tr>`).join("");
  }

  document.getElementById("report-stats").innerHTML = `
    <div class="stat-card"><div class="stat-num">${fmtDuration(totalHoursAll)}</div><div class="stat-label">Total heures équipe</div></div>
    <div class="stat-card"><div class="stat-num">${rows.length}</div><div class="stat-label">Équipiers actifs ce mois</div></div>
  `;
}

// ---------- RAPPORT DÉTAILLÉ : salarié / date / entrée / sortie / heures du jour ----------
// Initialise les champs de date du détail sur le mois courant au premier affichage
function initDetailDateRange(){
  const startEl = document.getElementById("detail-date-start");
  const endEl = document.getElementById("detail-date-end");
  if(startEl.value && endEl.value) return; // déjà initialisé
  const monthVal = document.getElementById("report-month").value;
  if(!monthVal) return;
  const [year, month] = monthVal.split("-").map(Number);
  const first = new Date(year, month-1, 1);
  const last = new Date(year, month, 0); // dernier jour du mois
  startEl.value = todayKey(first);
  endEl.value = todayKey(last);
}

async function renderReportDetailTable(){
  initDetailDateRange();
  const startVal = document.getElementById("detail-date-start").value;
  const endVal = document.getElementById("detail-date-end").value;

  if(!startVal || !endVal){ showToast("Choisissez une date de début et de fin"); return; }

  const [sy,sm,sd] = startVal.split("-").map(Number);
  const [ey,em,ed] = endVal.split("-").map(Number);
  const start = new Date(sy, sm-1, sd, 0,0,0);
  const end = new Date(ey, em-1, ed, 23,59,59,999);

  if(start > end){ showToast("La date de début doit être avant la date de fin"); return; }

  const tbody = document.getElementById("report-detail-body");
  const totalEl = document.getElementById("report-detail-total");
  tbody.innerHTML = `<tr><td colspan="5" style="text-align:center;padding:30px;color:rgba(26,26,26,0.4);">Chargement…</td></tr>`;
  totalEl.textContent = "";

  let snap;
  try{
    snap = await db.collection("punches")
      .where("timestamp",">=", firebase.firestore.Timestamp.fromDate(start))
      .where("timestamp","<=", firebase.firestore.Timestamp.fromDate(end))
      .orderBy("timestamp","asc")
      .get();
  }catch(e){
    console.error(e);
    tbody.innerHTML = `<tr><td colspan="5" style="text-align:center;padding:30px;color:var(--danger);">Erreur de chargement</td></tr>`;
    return;
  }

  const punches = snap.docs.map(d=>({id:d.id, ...d.data()}));

  const byEmployee = {};
  punches.forEach(p=>{
    if(!byEmployee[p.employeeId]) byEmployee[p.employeeId] = { name:p.employeeName, byDay:{} };
    const day = todayKey(p.timestamp.toDate());
    if(!byEmployee[p.employeeId].byDay[day]) byEmployee[p.employeeId].byDay[day] = [];
    byEmployee[p.employeeId].byDay[day].push(p);
  });

  let detailRows = [], grandTotalMs = 0;

  Object.entries(byEmployee).forEach(([empId, data])=>{
    Object.entries(data.byDay).sort(([a],[b])=>a.localeCompare(b)).forEach(([day, dayPunches])=>{
      const sorted = [...dayPunches].sort((a,b)=>a.timestamp.toMillis()-b.timestamp.toMillis());
      const firstIn = sorted.find(p=>p.type==="in");
      const lastOut = [...sorted].reverse().find(p=>p.type==="out");
      let dayMs = 0, openStart = null;
      sorted.forEach(p=>{
        if(p.type==="in"||p.type==="resume") openStart=p.timestamp.toMillis();
        else if((p.type==="pause"||p.type==="out")&&openStart!==null){ dayMs+=p.timestamp.toMillis()-openStart; openStart=null; }
      });
      grandTotalMs += dayMs;
      const [y,m,d] = day.split("-").map(Number);
      const dateLabel = new Date(y,m-1,d).toLocaleDateString('fr-FR',{weekday:'short',day:'numeric',month:'short'});
      detailRows.push({
        name: data.name, dateLabel,
        inTime: firstIn ? fmtTime(firstIn.timestamp.toDate()) : "—",
        outTime: lastOut ? fmtTime(lastOut.timestamp.toDate()) : "—",
        dayMs
      });
    });
  });

  reportDetailCache = detailRows;

  if(detailRows.length === 0){
    tbody.innerHTML = `<tr><td colspan="5" style="text-align:center;padding:30px;color:rgba(26,26,26,0.4);">Aucun pointage sur cette période</td></tr>`;
  } else {
    const byName = {};
    detailRows.forEach(r=>{ if(!byName[r.name]) byName[r.name]=[]; byName[r.name].push(r); });
    tbody.innerHTML = Object.entries(byName).sort(([a],[b])=>a.localeCompare(b)).map(([name, rows])=>{
      const subTotal = rows.reduce((s,r)=>s+r.dayMs,0);
      const dataRows = rows.map((r,i)=>`
        <tr>
          ${i===0 ? `<td rowspan="${rows.length}" style="vertical-align:top;padding-top:14px;"><b>${escapeHtml(name)}</b></td>` : ""}
          <td>${r.dateLabel}</td>
          <td>${r.inTime}</td>
          <td>${r.outTime}</td>
          <td>${r.dayMs>0 ? fmtDuration(r.dayMs) : "—"}</td>
        </tr>`).join("");
      return dataRows + `<tr style="background:rgba(201,168,76,0.08);border-top:2px solid var(--line);">
        <td></td><td colspan="3" style="font-weight:700;color:var(--teal);">Total ${escapeHtml(name)}</td>
        <td style="font-weight:700;">${fmtDuration(subTotal)}</td>
      </tr>`;
    }).join("");
    totalEl.innerHTML = `Grand total équipe : <span style="color:var(--terracotta);">${fmtDuration(grandTotalMs)}</span>`;
  }
}

document.getElementById("detail-apply-btn").addEventListener("click", renderReportDetailTable);


document.getElementById("export-csv-btn").addEventListener("click", ()=>{
  const monthLabel = document.getElementById("report-month").selectedOptions[0]?.textContent || "rapport";
  const activeTab = document.querySelector(".report-sub-tab.active")?.dataset.rtab || "summary";

  if(activeTab === "summary"){
    if(reportCache.length === 0){ showToast("Aucune donnée à exporter"); return; }
    let csv = "Équipier;Jours travaillés;Heures totales\n";
    reportCache.forEach(r=>{ csv += `${r.name};${r.daysWorked};${fmtDuration(r.totalMs).replace("h",",")}\n`; });
    exportCsv(csv, `resume_${monthLabel.replace(/\s+/g,"_")}.csv`);
  } else {
    if(reportDetailCache.length === 0){ showToast("Aucune donnée à exporter"); return; }
    const startVal = document.getElementById("detail-date-start").value || monthLabel;
    const endVal = document.getElementById("detail-date-end").value || monthLabel;
    const periodLabel = startVal === endVal ? startVal : `${startVal}_au_${endVal}`;
    let csv = "Équipier;Date;Entrée;Sortie;Heures du jour\n";
    const byName = {};
    reportDetailCache.forEach(r=>{ if(!byName[r.name]) byName[r.name]=[]; byName[r.name].push(r); });
    let grandTotalMs = 0;
    Object.entries(byName).sort(([a],[b])=>a.localeCompare(b)).forEach(([name, rows])=>{
      let subTotalMs = 0;
      rows.forEach(r=>{
        const h = r.dayMs>0 ? fmtDuration(r.dayMs) : "—";
        csv += `${r.name};${r.dateLabel};${r.inTime};${r.outTime};${h}\n`;
        subTotalMs += r.dayMs;
      });
      grandTotalMs += subTotalMs;
      csv += `TOTAL ${name};;;;${fmtDuration(subTotalMs)}\n`;
      csv += `\n`;
    });
    csv += `GRAND TOTAL ÉQUIPE;;;;${fmtDuration(grandTotalMs)}\n`;
    exportCsv(csv, `detail_${periodLabel}.csv`);
  }
  showToast("Export CSV téléchargé ✓");
});

function exportCsv(csv, filename){
  const blob = new Blob(["\uFEFF"+csv], {type:"text/csv;charset=utf-8;"});
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url; a.download = filename;
  document.body.appendChild(a); a.click();
  document.body.removeChild(a); URL.revokeObjectURL(url);
}

// ============================================================
// ADMIN — SETTINGS
// ============================================================
document.getElementById("save-settings-btn").addEventListener("click", async ()=>{
  const newAdminPin = document.getElementById("setting-admin-pin").value.trim();
  if(!newAdminPin){ showToast("Entrez un nouveau code admin pour le modifier"); return; }
  if(newAdminPin.length < 4){ showToast("Le code admin doit faire au moins 4 chiffres"); return; }

  const update = { adminPinHash: await sha256("ADMIN:" + newAdminPin) };

  try{
    await db.collection("settings").doc("general").set(update, {merge:true});
    state.settings = { ...state.settings, ...update };
    document.getElementById("setting-admin-pin").value = "";
    showToast("Réglages enregistrés ✓");
  }catch(e){
    console.error(e);
    showToast("Erreur lors de l'enregistrement");
  }
});

// ============================================================
// ADMIN — REMISE À ZÉRO
// ============================================================
async function wipeCollection(name, onProgress){
  let total = 0;
  while(true){
    const snap = await db.collection(name).limit(400).get({source:"server"});
    if(snap.empty) break;
    const batch = db.batch();
    snap.docs.forEach(d=>batch.delete(d.ref));
    await batch.commit();
    total += snap.size;
    if(onProgress) onProgress(total);
  }
  return total;
}

document.getElementById("reset-btn").addEventListener("click", async ()=>{
  const status = document.getElementById("reset-status");
  const targets = [];
  if(document.getElementById("reset-punches").checked)   targets.push(["punches","pointages"]);
  if(document.getElementById("reset-anomalies").checked) targets.push(["anomalies","anomalies"]);
  if(document.getElementById("reset-absences").checked)  targets.push(["absences","absences"]);
  if(!targets.length){ showToast("Coche au moins une case"); return; }

  const pin = document.getElementById("reset-admin-pin").value.trim();
  if(!pin || (await sha256("ADMIN:" + pin)) !== state.settings.adminPinHash){
    showToast("Code admin incorrect"); return;
  }
  if(document.getElementById("reset-confirm").value.trim().toUpperCase() !== "EFFACER"){
    showToast("Tape EFFACER pour confirmer"); return;
  }
  const liste = targets.map(t=>t[1]).join(", ");
  if(!confirm("Effacer définitivement : " + liste + " ?\n\nC'est irréversible. Les équipiers et les réglages sont gardés.")) return;

  const btn = document.getElementById("reset-btn");
  btn.disabled = true;
  const bilan = [];
  try{
    for(const [col, label] of targets){
      status.textContent = "Suppression des " + label + "…";
      const n = await wipeCollection(col, (k)=>{ status.textContent = "Suppression des " + label + "… " + k; });
      bilan.push(n + " " + label);
    }
    status.textContent = "✓ Effacé : " + bilan.join(", ") + ". Rechargement…";
    showToast("Remise à zéro faite ✓", 3000);
    document.getElementById("reset-admin-pin").value = "";
    document.getElementById("reset-confirm").value = "";
    setTimeout(()=>location.reload(), 2500);
  }catch(e){
    console.error(e);
    status.textContent = "Erreur : " + (e.code === "permission-denied"
      ? "les règles Firestore refusent la suppression (connecte-toi avec le compte gérant)."
      : (e.message || e)) + (bilan.length ? " Déjà effacé : " + bilan.join(", ") + "." : "");
    showToast("Erreur pendant la remise à zéro");
  }finally{
    btn.disabled = false;
  }
});

// ============================================================
// INIT
// ============================================================
async function init(){
  buildNumpad();
  await loadSettings();
  listenEmployees();
  listenTodayPunches();
}

// Démarrage : la pointeuse ne s'ouvre que sur un appareil activé (connecté avec le compte de la pointeuse)
let pointeuseDemarree = false;
function afficherActivation(visible){
  document.getElementById("screen-activation").style.display = visible ? "flex" : "none";
  if(visible) setTimeout(()=>document.getElementById("activation-pwd").focus(), 100);
}
async function activerAppareil(){
  const champ = document.getElementById("activation-pwd");
  const err = document.getElementById("activation-err");
  const pwd = champ.value;
  err.style.color = "var(--red)";
  err.textContent = "";
  if(!pwd){ err.textContent = "Entrez le mot de passe"; return; }
  try{
    await firebase.auth().signInWithEmailAndPassword(EMAIL_POINTEUSE, pwd);
    champ.value = "";
  }catch(e){
    console.error(e);
    err.textContent = (e.code === "auth/too-many-requests") ? "Trop d'essais — réessayez dans quelques minutes"
      : (e.code === "auth/network-request-failed") ? "Pas de connexion internet"
      : "❌ Mot de passe incorrect";
  }
}
document.getElementById("activation-btn").addEventListener("click", activerAppareil);
// Mot de passe oublié : Firebase envoie un e-mail de réinitialisation à l'adresse du compte de la pointeuse
document.getElementById("activation-oubli").addEventListener("click", async ()=>{
  const err = document.getElementById("activation-err");
  try{
    await firebase.auth().sendPasswordResetEmail(EMAIL_POINTEUSE);
    err.style.color = "var(--green)";
    err.textContent = "📧 E-mail de réinitialisation envoyé au gérant";
  }catch(e){
    console.error(e);
    err.style.color = "var(--red)";
    err.textContent = "Envoi impossible — réessayez plus tard";
  }
});
document.getElementById("activation-pwd").addEventListener("keydown", e=>{ if(e.key === "Enter") activerAppareil(); });
firebase.auth().onAuthStateChanged(user=>{
  const autorise = !!(user && !user.isAnonymous && user.email === EMAIL_POINTEUSE);
  afficherActivation(!autorise);
  if(autorise && !pointeuseDemarree){ pointeuseDemarree = true; init(); }
});


// ============================================================
// ADMIN — PRÉPARATION DE PAIE (19/11/2026)
// Récapitulatif mensuel par équipier à reporter dans le TESE (Urssaf) ou à transmettre au comptable.
// ============================================================
const PAIE_DEF = { midiDe:"11:00", midiA:"14:30", soirDe:"18:00", soirA:"21:30", presenceMin:30, mg:4.35, feriesGarantis:6, ancienneteMois:12 };
let paieCache = [], paieInit = false;
const ABS_LIB = { CP:"Congés payés", MAL:"Maladie", AT:"Accident du travail", RC:"Repos compensateur", FAM:"Événement familial", FOR:"Formation", CSS:"Congé sans solde", ABI:"Absence injustifiée" };

function paieCfg(){ return { ...PAIE_DEF, ...(state.settings.paie || {}) }; }
function hm2min(v){ const [h,m]=String(v||"0:0").split(":").map(Number); return h*60+(m||0); }
function fmtH(ms){ const min=Math.round(ms/60000); return min ? `${Math.floor(min/60)}h${pad(min%60)}` : "—"; }
function dec(ms){ return (Math.round(ms/36000)/100).toFixed(2).replace(".",","); }
function dateKey(d){ return d.getFullYear()+"-"+pad(d.getMonth()+1)+"-"+pad(d.getDate()); }
function joursFeries(an){
  const a=an%19,b=Math.floor(an/100),c=an%100,d=Math.floor(b/4),e=b%4,f=Math.floor((b+8)/25),g=Math.floor((b-f+1)/3),h=(19*a+b-d-g+15)%30,i=Math.floor(c/4),k=c%4,l=(32+2*e+2*i-h-k)%7,m=Math.floor((a+11*h+22*l)/451);
  const mois=Math.floor((h+l-7*m+114)/31), jour=((h+l-7*m+114)%31)+1, paques=new Date(an,mois-1,jour);
  const plus=n=>{const x=new Date(paques);x.setDate(x.getDate()+n);return dateKey(x);};
  return new Set([`${an}-01-01`,plus(1),`${an}-05-01`,`${an}-05-08`,plus(39),plus(50),`${an}-07-14`,`${an}-08-15`,`${an}-11-01`,`${an}-11-11`,`${an}-12-25`]);
}

function initPaie(){
  if(!paieInit){
    const sel=document.getElementById("paie-month"), now=new Date();
    for(let i=0;i<14;i++){ const d=new Date(now.getFullYear(),now.getMonth()-i,1); const o=document.createElement("option"); o.value=d.getFullYear()+"-"+pad(d.getMonth()+1); o.textContent=d.toLocaleDateString("fr-FR",{month:"long",year:"numeric"}); sel.appendChild(o); }
    sel.addEventListener("change", renderPaie);
    document.getElementById("paie-refresh-btn").addEventListener("click", renderPaie);
    document.getElementById("paie-csv-btn").addEventListener("click", exportPaieCsv);
    document.getElementById("paie-save-btn").addEventListener("click", async ()=>{
      const p={ midiDe:val("paie-midi-de"), midiA:val("paie-midi-a"), soirDe:val("paie-soir-de"), soirA:val("paie-soir-a"), presenceMin:Number(val("paie-presence"))||30, mg:Number(val("paie-mg"))||PAIE_DEF.mg, feriesGarantis:Number(val("paie-fg"))||6, ancienneteMois:Number(val("paie-anc"))||12 };
      await db.collection("settings").doc("general").set({ paie:p }, {merge:true});
      state.settings.paie=p; showToast("Réglages de paie enregistrés ✓"); renderPaie();
    });
    paieInit=true;
  }
  const c=paieCfg();
  [["paie-midi-de",c.midiDe],["paie-midi-a",c.midiA],["paie-soir-de",c.soirDe],["paie-soir-a",c.soirA],["paie-presence",c.presenceMin],["paie-mg",c.mg],["paie-fg",c.feriesGarantis],["paie-anc",c.ancienneteMois]].forEach(([id,v])=>document.getElementById(id).value=v);
  renderPaie();
}
function val(id){ return document.getElementById(id).value; }

function reglesPaie(){
  const c=paieCfg();
  document.getElementById("paie-regles").innerHTML=[
    `<b>Heures du mois</b> : temps de travail effectif pointé (pauses déduites) sur les jours du mois.`,
    `<b>Heures supplémentaires</b> (contrat de 35 h ou plus, et extras) : calculées par <b>semaine civile</b> (lundi → dimanche) au-delà de 35 h : <b>+10 %</b> de la 36e à la 39e heure, <b>+20 %</b> de la 40e à la 43e, <b>+50 %</b> au-delà. Une semaine à cheval sur deux mois est comptée dans le mois où tombe son dimanche.`,
    `<b>Heures complémentaires</b> (contrat de moins de 35 h) : heures de la semaine au-delà du contrat : <b>+10 %</b> jusqu'au dixième des heures du contrat ; au-delà, colonne « au-delà » (majoration à vérifier, normalement +25 %, et alerte de la Pointeuse).`,
    `<b>Repas</b> : 1 repas compté si l'équipier est en service au moins <b>${c.presenceMin} min</b> pendant la plage du midi (${c.midiDe}–${c.midiA}) ou du soir (${c.soirDe}–${c.soirA}) ; 2 repas maximum par jour. Avantage en nature = repas × <b>${String(c.mg).replace(".",",")} €</b> (minimum garanti, à mettre à jour à chaque revalorisation).`,
    `<b>Dimanche</b> : jour de travail normal en restauration, sans majoration obligatoire (compté pour information).`,
    `<b>1er mai</b> : seul férié obligatoirement chômé ; s'il est travaillé, les heures sont <b>payées double</b> (+100 %), pour tous les salariés, sans condition d'ancienneté — alerte rouge dans le tableau.`,
    `<b>Autres jours fériés</b> (1er janvier, lundi de Pâques, 8 mai, Ascension, lundi de Pentecôte, 14 juillet, 15 août, 1er et 11 novembre, 25 décembre) : travaillés, ils sont payés comme une journée normale.`,
    `<b>Fériés garantis (HCR)</b> : après <b>${c.ancienneteMois} mois</b> d'ancienneté (date de début de contrat de Planning &amp; RH), <b>${c.feriesGarantis} fériés garantis</b> par an (hors 1er mai), à donner en repos payé, ou à compenser (jour de repos en plus ou indemnité) s'ils sont travaillés ; un férié tombé pendant des congés ou une absence est reporté. Compteur annuel sous le tableau : « reste dû » = garantis − pris. Pour un établissement saisonnier ou un saisonnier : ancienneté de 9 mois et droits au prorata du contrat — à régler avec Exco.`,
    `<b>Absences</b> : reprises de Planning &amp; RH (congés payés en jours ouvrables, autres absences en jours calendaires).`,
    `<b>Contrôles</b> : un pointage d'entrée sans sortie n'est pas compté et est signalé en haut du tableau — corrige-le dans « Contrôle des pointages ».`,
    `<b>CDI annualisé</b> : les heures supplémentaires se décomptent en fin de période annuelle ; les colonnes HS sont alors indicatives.`
  ].map(t=>`<li>${t}</li>`).join("");
}

async function renderPaie(){
  reglesPaie();
  const tbody=document.getElementById("paie-table-body");
  const [an,mo]=val("paie-month").split("-").map(Number);
  const debMois=new Date(an,mo-1,1), finMois=new Date(an,mo,1);
  const debLun=new Date(debMois); debLun.setDate(debLun.getDate()-((debLun.getDay()+6)%7));
  const finDim=new Date(finMois); finDim.setDate(finDim.getDate()-1); finDim.setDate(finDim.getDate()+(7-finDim.getDay())%7); finDim.setHours(23,59,59,999);
  tbody.innerHTML=`<tr><td colspan="14" style="text-align:center;padding:30px;">Calcul…</td></tr>`;
  let punches=[], absences=[];
  try{
    punches=await fetchPunchesBetween(debLun, finDim);
    try{ absences=(await db.collection("absences").get()).docs.map(d=>({id:d.id,...d.data()})); }catch(e){ console.warn("absences",e); }
  }catch(e){ tbody.innerHTML=`<tr><td colspan="14" style="color:var(--danger);text-align:center;padding:30px;">Erreur de chargement</td></tr>`; return; }

  const c=paieCfg(), feries=new Set([...joursFeries(an-1),...joursFeries(an),...joursFeries(an+1)]);
  const plages=[[hm2min(c.midiDe),hm2min(c.midiA)],[hm2min(c.soirDe),hm2min(c.soirA)]];
  const kDeb=dateKey(debMois), kFin=dateKey(new Date(an,mo,0));
  // tous les équipiers, y compris ceux retirés en cours de mois (leurs heures restent à payer)
  const emps={}; state.employees.forEach(e=>emps[e.id]=e);
  try{ (await db.collection("employees").get()).docs.forEach(d=>{ if(!emps[d.id]) emps[d.id]={id:d.id,...d.data()}; }); }catch(e){ console.warn("employees",e); }
  const parEmp={}, incomplets=[];
  punches.forEach(p=>{ (parEmp[p.employeeId]=parEmp[p.employeeId]||{name:p.employeeName,jours:{}}); const k=dateKey(p.timestamp.toDate()); (parEmp[p.employeeId].jours[k]=parEmp[p.employeeId].jours[k]||[]).push(p); });
  Object.values(emps).forEach(e=>{ if(!parEmp[e.id] && e.active!==false) parEmp[e.id]={name:e.name,jours:{}}; });

  paieCache=[];
  Object.entries(parEmp).forEach(([id,d])=>{
    const emp=emps[id]||{}, C=Number(emp.contractHours)||0, extra=emp.contractType==="Extra", partiel=!extra && C>0 && C<35;
    const r={ id, name:emp.name||d.name, contrat:`${emp.contractType||"—"}${C?" · "+C+"h":""}${partiel?" (temps partiel)":""}`, jours:0, msMois:0, hs10:0, hs20:0, hs50:0, hc10:0, hcPlus:0, repas:0, dim:0, fer:[], detail:[], abs:{} };
    const semaines={};
    Object.entries(d.jours).sort().forEach(([k,ps])=>{
      ps.sort((x,y)=>x.timestamp.toMillis()-y.timestamp.toMillis());
      const sess=[]; let ouvert=null;
      ps.forEach(p=>{ const t=p.timestamp.toDate(); if(p.type==="in"||p.type==="resume") ouvert=t; else if((p.type==="pause"||p.type==="out")&&ouvert){ sess.push([ouvert,t]); ouvert=null; } });
      if(ouvert && k>=kDeb && k<=kFin) incomplets.push(`${r.name} le ${k.split("-").reverse().join("/")}`);
      const ms=sess.reduce((s,[a,b])=>s+(b-a),0); if(!ms) return;
      const j=new Date(k+"T12:00:00"), lun=new Date(j); lun.setDate(lun.getDate()-((lun.getDay()+6)%7)); const dim=new Date(lun); dim.setDate(dim.getDate()+6);
      const kw=dateKey(dim); semaines[kw]=(semaines[kw]||0)+ms;
      if(k<kDeb||k>kFin) return;
      let rep=0;
      plages.forEach(([pd,pf])=>{ const base=new Date(k+"T00:00:00").getTime(); const d1=base+pd*60000, d2=base+pf*60000; const chev=sess.reduce((s,[a,b])=>s+Math.max(0,Math.min(b.getTime(),d2)-Math.max(a.getTime(),d1)),0); if(chev>=c.presenceMin*60000) rep++; });
      r.jours++; r.msMois+=ms; r.repas+=rep;
      if(j.getDay()===0) r.dim++;
      if(feries.has(k)) r.fer.push(k.slice(8)+"/"+k.slice(5,7));
      if(k.slice(5)==="05-01") r.mai1=(r.mai1||0)+ms;
      r.detail.push({k, ms, rep, entree:fmtTime(sess[0][0]), sortie:fmtTime(sess[sess.length-1][1])});
    });
    Object.entries(semaines).forEach(([kDim,ms])=>{
      if(kDim<kDeb||kDim>kFin) return;
      const H=ms/3600000;
      if(partiel){ const hc=Math.max(0,H-C), lim=C*0.1; r.hc10+=Math.min(hc,lim); r.hcPlus+=Math.max(0,hc-lim); }
      else { r.hs10+=Math.max(0,Math.min(H,39)-35); r.hs20+=Math.max(0,Math.min(H,43)-39); r.hs50+=Math.max(0,H-43); }
    });
    absences.filter(x=>x.empId===id && x.start<=kFin && x.end>=kDeb).forEach(x=>{
      let n=0; for(let t=new Date((x.start>kDeb?x.start:kDeb)+"T12:00:00"); dateKey(t)<=(x.end<kFin?x.end:kFin); t.setDate(t.getDate()+1)){ if(x.type==="CP"){ if(t.getDay()!==0 && !feries.has(dateKey(t))) n++; } else n++; }
      r.abs[x.type]=(r.abs[x.type]||0)+n;
    });
    if(r.jours||Object.keys(r.abs).length) paieCache.push(r);
  });
  paieCache.sort((a,b)=>a.name.localeCompare(b.name));
  document.getElementById("paie-alertes").innerHTML = incomplets.length ? `<div style="background:#fdecea;color:#7a1f1a;border:1px solid #e5534b;border-radius:10px;padding:10px 14px;margin-bottom:12px;font-size:13px">⚠️ <b>${incomplets.length} journée(s) avec une entrée sans sortie</b> (heures non comptées) : ${incomplets.map(escapeHtml).join(", ")}. Corrige-les dans « Contrôle des pointages » puis recalcule.</div>` : "";
  const h=v=>v>0.004?String(Math.round(v*100)/100).replace(".",","):"—";
  tbody.innerHTML = paieCache.length ? paieCache.map((r,i)=>`<tr>
    <td><b>${escapeHtml(r.name)}</b></td><td>${escapeHtml(r.contrat)}</td><td>${r.jours}</td><td><b>${fmtH(r.msMois)}</b><br><small>${dec(r.msMois)} h</small></td>
    <td>${h(r.hs10)}</td><td>${h(r.hs20)}</td><td>${h(r.hs50)}</td><td>${h(r.hc10)}</td><td style="${r.hcPlus>0?"color:var(--danger);font-weight:700":""}">${h(r.hcPlus)}</td>
    <td>${r.repas}</td><td>${(r.repas*c.mg).toFixed(2).replace(".",",")} €</td><td>${r.dim} dim.${r.fer.length?"<br>"+r.fer.length+" férié(s) : "+r.fer.join(", "):""}${r.mai1?`<br><b style="color:var(--danger)">1er mai travaillé : ${fmtH(r.mai1)} à payer double</b>`:""}</td>
    <td>${Object.entries(r.abs).map(([t,n])=>`${ABS_LIB[t]||t} : ${n} j`).join("<br>")||"—"}</td>
    <td><button class="btn btn-ghost btn-sm" data-paie="${i}">Détail</button></td></tr>`).join("")
    : `<tr><td colspan="14" style="text-align:center;padding:30px;">Aucun pointage ce mois-ci.</td></tr>`;
  tbody.querySelectorAll("[data-paie]").forEach(b=>b.addEventListener("click",()=>detailPaie(paieCache[b.dataset.paie])));
  document.getElementById("paie-detail").innerHTML="";
  compteurFeries(an, emps, absences);
}
function detailPaie(r){
  document.getElementById("paie-detail").innerHTML=`<div style="margin-top:16px"><div class="admin-h" style="font-size:18px">${escapeHtml(r.name)} — détail des jours</div>
  <table><thead><tr><th>Date</th><th>Entrée</th><th>Sortie</th><th>Heures</th><th>Repas</th></tr></thead><tbody>
  ${r.detail.map(d=>`<tr><td>${new Date(d.k+"T12:00:00").toLocaleDateString("fr-FR",{weekday:"short",day:"2-digit",month:"2-digit"})}</td><td>${d.entree}</td><td>${d.sortie}</td><td>${fmtH(d.ms)}</td><td>${d.rep}</td></tr>`).join("")}
  </tbody></table></div>`;
  document.getElementById("paie-detail").scrollIntoView({behavior:"smooth"});
}
function exportPaieCsv(){
  if(!paieCache.length){ showToast("Rien à exporter"); return; }
  const c=paieCfg(), n=v=>String(Math.round(v*100)/100).replace(".",",");
  let csv="Équipier;Contrat;Jours travaillés;Heures du mois;HS +10%;HS +20%;HS +50%;H. compl. +10%;H. compl. au-delà;Repas;Avantage repas (€);Dimanches;Jours fériés travaillés;1er mai (h payées double);Absences\n";
  paieCache.forEach(r=>{ csv+=[r.name,r.contrat,r.jours,dec(r.msMois),n(r.hs10),n(r.hs20),n(r.hs50),n(r.hc10),n(r.hcPlus),r.repas,(r.repas*c.mg).toFixed(2).replace(".",","),r.dim,r.fer.join(" "),r.mai1?dec(r.mai1):"",Object.entries(r.abs).map(([t,x])=>`${ABS_LIB[t]||t} ${x} j`).join(" / ")].join(";")+"\n"; });
  exportCsv(csv, `preparation_paie_${val("paie-month")}.csv`);
}


// ---------- Compteur annuel des jours fériés garantis (HCR) ----------
const FERIE_NOM={"01-01":"1er janvier","05-01":"1er mai","05-08":"8 mai","07-14":"14 juillet","08-15":"15 août","11-01":"1er novembre","11-11":"11 novembre","12-25":"25 décembre"};
function nomFerie(k,an){
  if(FERIE_NOM[k.slice(5)]) return FERIE_NOM[k.slice(5)];
  const l=[...joursFeries(an)].filter(x=>!FERIE_NOM[x.slice(5)]).sort(); return ["Lundi de Pâques","Ascension","Lundi de Pentecôte"][l.indexOf(k)]||"Férié";
}
async function compteurFeries(an, emps, absences){
  const c=paieCfg(), zone=document.getElementById("paie-feries");
  zone.innerHTML="Calcul du compteur…";
  const jours=[...joursFeries(an)].filter(k=>k.slice(5)!=="05-01").sort();
  const aujourd=dateKey(new Date());
  const travaille={}; // k -> Set(empId)
  for(const k of jours){
    if(k>aujourd) continue;
    const d=new Date(k+"T00:00:00"), f=new Date(k+"T23:59:59");
    try{ (await fetchPunchesBetween(d,f)).forEach(p=>{ (travaille[k]=travaille[k]||new Set()).add(p.employeeId); }); }catch(e){}
  }
  const lignes=[];
  Object.values(emps).forEach(e=>{
    if(e.active===false) return;
    const debut=e.contractStart&&e.contractStart.toDate?e.contractStart.toDate():(e.createdAt&&e.createdAt.toDate?e.createdAt.toDate():null);
    if(!debut) return;
    const ouvre=new Date(debut); ouvre.setMonth(ouvre.getMonth()+c.ancienneteMois); const kOuvre=dateKey(ouvre);
    const res={pris:[],trav:[],rep:[],avenir:[]};
    jours.forEach(k=>{
      if(k<kOuvre) return;
      const nom=nomFerie(k,an)+" ("+k.slice(8)+"/"+k.slice(5,7)+")";
      if(k>aujourd){ res.avenir.push(nom); return; }
      if(travaille[k]&&travaille[k].has(e.id)) res.trav.push(nom);
      else if(absences.some(x=>x.empId===e.id&&x.start<=k&&x.end>=k)) res.rep.push(nom);
      else res.pris.push(nom);
    });
    if(!res.pris.length&&!res.trav.length&&!res.rep.length&&!res.avenir.length) return;
    lignes.push({name:e.name,depuis:kOuvre,...res,du:Math.max(0,c.feriesGarantis-res.pris.length)});
  });
  zone.innerHTML=`<div class="admin-h" style="font-size:18px;margin-top:22px">Jours fériés garantis ${an} (hors 1er mai)</div>
  <p style="font-size:13px;margin:4px 0 10px">Équipiers ayant ${c.ancienneteMois} mois d'ancienneté : ${c.feriesGarantis} fériés garantis par an. « Pris » = férié non travaillé et payé ; « travaillé » = à compenser (repos en plus ou indemnité) ; « reporté » = tombé pendant des congés ou une absence. Fais le point au 31 décembre (ou à la fin d'un contrat saisonnier) : le reste dû se donne en repos ou se paie.</p>
  ${lignes.length?`<table><thead><tr><th>Équipier</th><th>Droit depuis</th><th>Pris</th><th>Travaillés (à compenser)</th><th>Reportés</th><th>À venir</th><th>Reste dû</th></tr></thead><tbody>
  ${lignes.map(l=>`<tr><td><b>${escapeHtml(l.name)}</b></td><td>${l.depuis.split("-").reverse().join("/")}</td><td>${l.pris.length}<br><small>${l.pris.join(", ")}</small></td><td style="${l.trav.length?"color:var(--danger);font-weight:700":""}">${l.trav.length}<br><small>${l.trav.join(", ")}</small></td><td>${l.rep.length}<br><small>${l.rep.join(", ")}</small></td><td>${l.avenir.length}</td><td><b>${l.du}</b></td></tr>`).join("")}</tbody></table>`
  :`<p style="font-size:13px">Aucun équipier n'a encore ${c.ancienneteMois} mois d'ancienneté cette année (date de début de contrat renseignée dans Planning &amp; RH).</p>`}`;
}

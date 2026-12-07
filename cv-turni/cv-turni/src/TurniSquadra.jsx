import React, { useState, useEffect, useMemo, useCallback } from "react";
import seedStorico from "./seed_storico.json";

/* Apre WhatsApp con un messaggio già pronto da inviare al gruppo squadra.
   Non serve alcun server: usa il link ufficiale wa.me / whatsapp://.
   L'utente preme solo "invia" nel gruppo. */
function shareWhatsApp(text) {
  const encoded = encodeURIComponent(text);
  // wa.me funziona su telefono (apre l'app) e su desktop (WhatsApp Web)
  window.open(`https://wa.me/?text=${encoded}`, "_blank");
}

/* =========================================================================
   CROCEVERDE APM — Gestione Turni Squadra
   Singolo file. Salvataggio persistente via window.storage (shared).
   Due aree:
     - COMPAGNI: inserimento disponibilità (semplicissimo)
     - CAPOSQUADRA: dashboard, assegnazione equipaggi, cambusa, classifiche
   ========================================================================= */

/* ---------- Config dominio ---------- */
const CICLO_START = "2026-06-24";   // primo turno notturno
const CICLO_GIORNI = 10;            // un turno ogni 10 giorni
const GIORNI_AVANTI = 90;           // genera i turni fino a ~3 mesi nel futuro
const EQUIPAGGI_PER_META = 2;       // 2 equipaggi prima, 2 dopo mezzanotte
const GIORNI_SETT = ["Dom", "Lun", "Mar", "Mer", "Gio", "Ven", "Sab"];
const MESI = ["gen", "feb", "mar", "apr", "mag", "giu", "lug", "ago", "set", "ott", "nov", "dic"];

/* disponibilità per metà turno */
const DISPO = {
  ASSENTE: { id: "ASSENTE", label: "Assente", short: "—", color: "var(--c-absent)" },
  PRIMA: { id: "PRIMA", label: "Solo prima di mezzanotte", short: "Prima", color: "var(--c-pre)" },
  DOPO: { id: "DOPO", label: "Solo dopo mezzanotte", short: "Dopo", color: "var(--c-post)" },
  ENTRAMBE: { id: "ENTRAMBE", label: "Tutto il turno", short: "Tutto", color: "var(--c-both)" },
  FORSE: { id: "FORSE", label: "Forse", short: "?", color: "#f0a830" },
};

/* ruoli */
const RUOLI = {
  autista: "Autista",
  capo: "Capoequipaggio",
  soccorritore: "Soccorritore",
};

/* motivi assenza (il commento resta privato, il motivo è pubblico nel PDF) */
const MOTIVI = {
  lavoro: { label: "Lavoro", icon: "💼" },
  studio: { label: "Studio", icon: "📚" },
  sanitaria: { label: "Salute", icon: "🩺" },
  altro: { label: "Altro", icon: "•" },
};
const MOTIVI_ORDER = ["lavoro", "studio", "sanitaria", "altro"];

/* ---------- metà turno: notte = prima/dopo mezzanotte, diurna = mattina/pomeriggio ---------- */
const HALF_KEYS = ["pre", "post"];
function isDiurnaTurno(turno) {
  return (turno?.kind === "diurna") || (typeof turno === "string" && turno.endsWith(":diurna"));
}
function halfLabel(turno, key) {
  if (isDiurnaTurno(turno)) return key === "pre" ? "Mattina" : "Pomeriggio";
  return key === "pre" ? "Prima di mezzanotte" : "Dopo mezzanotte";
}
function halfIcon(turno, key) {
  if (isDiurnaTurno(turno)) return key === "pre" ? "🌅" : "🌤️";
  return key === "pre" ? "🌙" : "🌃";
}

/* ---------- util date ---------- */
function parseISO(s) {
  const [y, m, d] = s.split("-").map(Number);
  return new Date(y, m - 1, d);
}
function toISO(date) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}
function addDays(date, n) {
  const d = new Date(date);
  d.setDate(d.getDate() + n);
  return d;
}
function fmt(date) {
  return `${GIORNI_SETT[date.getDay()]} ${date.getDate()} ${MESI[date.getMonth()]}`;
}
// un turno è "passato" se la sua data è prima di oggi (mezzanotte di oggi)
function isPast(turno) {
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  return turno.date < today;
}
// ricostruisce un oggetto turno da un id ("2026-05-05" o "2026-05-30:diurna")
function turnoFromId(id) {
  const isDiurna = id.endsWith(":diurna");
  const dateStr = isDiurna ? id.slice(0, -":diurna".length) : id;
  const d = parseISO(dateStr);
  return {
    id,
    kind: isDiurna ? "diurna" : "notte",
    date: d,
    label: fmt(d),
  };
}

// un turno resta "attivo" (visibile in home, modificabile dal capo) fino alla FINE del giorno dopo il turno.
// Va in archivio solo dal secondo giorno successivo.
function stillActive(turno) {
  const limit = addDays(turno.date, 2); // inizio di due giorni dopo
  limit.setHours(0, 0, 0, 0);
  return new Date() < limit;
}
function genTurni(startISO, n) {
  const start = parseISO(startISO);
  const out = [];
  for (let i = 0; i < n; i++) {
    const d = addDays(start, i * CICLO_GIORNI);
    const iso = toISO(d);
    const wd = d.getDay(); // 1 = lun, 2 = mar
    // regola diurna weekend: lun→sab, mar→dom (5 giorni dopo). Solo lun/mar.
    const hasDiurna = wd === 1 || wd === 2;
    const diurnaISO = hasDiurna ? toISO(addDays(d, 5)) : null;

    out.push({
      id: iso,
      kind: "notte",
      date: d,
      label: fmt(d),
      diurnaWE: diurnaISO,
      diurnaLabel: diurnaISO ? fmt(parseISO(diurnaISO)) : null,
    });

    if (hasDiurna) {
      const dd = parseISO(diurnaISO);
      out.push({
        id: diurnaISO + ":diurna",
        kind: "diurna",
        date: dd,
        label: fmt(dd),
        parentId: iso,
        parentLabel: fmt(d),
      });
    }
  }
  // ordina per data così notte e diurna si susseguono cronologicamente
  out.sort((a, b) => a.date - b.date || (a.kind === "notte" ? -1 : 1));
  return out;
}

/* ---------- storage helpers ---------- */
const KEY_PEOPLE = "cv:people";
const KEY_AVAIL = "cv:availability";      // { [turnoId]: { [personId]: {pre, post} } }
const KEY_ASSIGN = "cv:assignments";      // { [turnoId]: { pre:[crew], post:[crew] } }
const KEY_GALLEY = "cv:galley";           // { [turnoId]: [personId, personId] }
const KEY_CONFIG = "cv:config";           // { [turnoId]: { pre:nCrews, post:nCrews } }
const KEY_ALERTS = "cv:alerts";           // { [turnoId]: { active:bool, resolved:{ [personId]: {sub, role, squad} } } }
const KEY_PUBLISHED = "cv:published";     // { [turnoId]: { at:iso, message:string } }
const KEY_REPORTS = "cv:reports";         // { [YYYY-MM]: { nturni, persone:{ [cognome]: {...counts} } } } — override/storico
const KEY_IMPORTED = "cv:imported";       // { done: bool } — flag storico già importato
const KEY_EMOJIS = "cv:emojis";           // { [personId]: "🦊" } — avatar scelto da ciascuno
const KEY_DIETS = "cv:diets";             // { [personId]: "intolleranza/dieta fissa del profilo" }
const KEY_MANUAL = "cv:manual";           // [ "2026-12-25:diurna", ... ] — turni creati a mano dal capo

async function sget(key, fallback) {
  try {
    const r = await window.storage.get(key, true);
    return r ? JSON.parse(r.value) : fallback;
  } catch {
    return fallback;
  }
}
async function sset(key, value) {
  try {
    await window.storage.set(key, JSON.stringify(value), true);
    return true;
  } catch {
    return false;
  }
}

// scarica un backup completo di TUTTI i dati dell'app (letti freschi dal database)
async function downloadBackup() {
  const keys = [
    KEY_PEOPLE, KEY_AVAIL, KEY_ASSIGN, KEY_GALLEY, KEY_CONFIG,
    KEY_ALERTS, KEY_PUBLISHED, KEY_REPORTS, KEY_IMPORTED, KEY_EMOJIS, KEY_DIETS,
  ];
  const dati = {};
  let errori = 0;
  for (const k of keys) {
    try { dati[k] = await sget(k, null); } catch { errori++; dati[k] = null; }
  }
  const backup = {
    app: "TurniSquadra",
    versione: 1,
    creato: new Date().toISOString(),
    dati,
  };
  const oggi = new Date().toISOString().slice(0, 10);
  const blob = new Blob([JSON.stringify(backup, null, 1)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `backup-turnisquadra-${oggi}.json`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  if (errori > 0) window.alert("Backup scaricato, ma alcune parti non si sono lette (" + errori + "). Riprova se la connessione era instabile.");
}

/* ===========================================================================
   ROOT
   =========================================================================== */
export default function App() {
  const [tab, setTab] = useState("compagni"); // compagni | capo
  const [unlocked, setUnlocked] = useState(false);

  // dati condivisi
  const [people, setPeople] = useState(null);
  const [availability, setAvailability] = useState({});
  const [assignments, setAssignments] = useState({});
  const [galley, setGalley] = useState({});
  const [config, setConfig] = useState({});
  const [alerts, setAlerts] = useState({});
  const [published, setPublished] = useState({});
  const [reports, setReports] = useState({});
  const [imported, setImported] = useState({});
  const [emojis, setEmojis] = useState({});
  const [diets, setDiets] = useState({});
  const [manualTurni, setManualTurni] = useState([]);
  const [loading, setLoading] = useState(true);
  const [saveState, setSaveState] = useState("idle"); // idle | saving | saved | error

  const turni = useMemo(() => {
    const start = parseISO(CICLO_START);
    const end = addDays(new Date(), GIORNI_AVANTI);
    // quanti cicli da CICLO_START fino a end (almeno 6, per sicurezza)
    const giorni = Math.max(0, Math.round((end - start) / (1000 * 60 * 60 * 24)));
    const n = Math.max(6, Math.ceil(giorni / CICLO_GIORNI) + 1);
    const generati = genTurni(CICLO_START, n);
    // aggiungo i turni creati a mano dal capo (se non coincidono con un generato)
    const byId = {};
    generati.forEach((t) => { byId[t.id] = t; });
    (manualTurni || []).forEach((id) => {
      if (!byId[id]) { const t = turnoFromId(id); t.manuale = true; byId[id] = t; }
    });
    return Object.values(byId).sort((a, b) => a.date - b.date || (a.kind === "notte" ? -1 : 1));
  }, [manualTurni]);

  // load
  useEffect(() => {
    (async () => {
      const p = await sget(KEY_PEOPLE, SEED_PEOPLE);
      const a = await sget(KEY_AVAIL, {});
      const as = await sget(KEY_ASSIGN, {});
      const g = await sget(KEY_GALLEY, {});
      const cfg = await sget(KEY_CONFIG, {});
      const al = await sget(KEY_ALERTS, {});
      const pub = await sget(KEY_PUBLISHED, {});
      const rep = await sget(KEY_REPORTS, {});
      const imp = await sget(KEY_IMPORTED, {});
      const emo = await sget(KEY_EMOJIS, {});
      const die = await sget(KEY_DIETS, {});
      const man = await sget(KEY_MANUAL, []);
      setPeople(p);
      setAvailability(a);
      setAssignments(as);
      setGalley(g);
      setConfig(cfg);
      setAlerts(al);
      setPublished(pub);
      setReports(rep);
      setImported(imp);
      setEmojis(emo);
      setDiets(die);
      setManualTurni(Array.isArray(man) ? man : []);
      setLoading(false);
    })();
  }, []);

  // mostra l'esito del salvataggio e lo nasconde da solo (successo 1.5s, errore 5s)
  const reportSave = useCallback((ok) => {
    setSaveState(ok ? "saved" : "error");
    setTimeout(() => setSaveState("idle"), ok ? 1500 : 5000);
  }, []);

  const persist = useCallback(async (key, value) => {
    setSaveState("saving");
    const ok = await sset(key, value);
    reportSave(ok);
  }, [reportSave]);

  const savePeople = (next) => { setPeople(next); persist(KEY_PEOPLE, next); };

  // modifica SICURA dell'anagrafica: rilegge la lista fresca dal database, applica solo
  // la modifica (mutator riceve la lista aggiornata e ne restituisce una nuova), poi salva.
  // Evita che una versione vecchia in memoria sovrascriva modifiche fatte da altri.
  const savePeopleMerge = useCallback(async (mutator) => {
    setSaveState("saving");
    try {
      const fresh = await sget(KEY_PEOPLE, SEED_PEOPLE);
      const merged = mutator(Array.isArray(fresh) ? fresh : SEED_PEOPLE);
      const ok = await sset(KEY_PEOPLE, merged);
      if (ok) setPeople(merged);
      reportSave(ok);
    } catch {
      reportSave(false);
    }
  }, [reportSave]);
  const saveAvail = (next) => { setAvailability(next); persist(KEY_AVAIL, next); };

  // salvataggio SICURO della disponibilità di UNA persona su UN turno:
  // rilegge l'ultima versione dal database e tocca solo la casella di quella persona,
  // così due persone che segnano insieme non si cancellano a vicenda.
  const saveMyAvail = useCallback(async (turnoId, personId, personRow) => {
    // aggiorno subito lo schermo (ottimistico)
    setAvailability((prev) => {
      const n = { ...prev, [turnoId]: { ...(prev[turnoId] || {}), [personId]: personRow } };
      return n;
    });
    setSaveState("saving");
    try {
      // rileggo il blocco fresco dal database e applico solo la mia casella
      const fresh = await sget(KEY_AVAIL, {});
      const merged = { ...fresh, [turnoId]: { ...(fresh[turnoId] || {}), [personId]: personRow } };
      const ok = await sset(KEY_AVAIL, merged);
      // riallineo lo stato locale al dato realmente salvato (con le modifiche altrui)
      if (ok) setAvailability(merged);
      reportSave(ok);
    } catch {
      reportSave(false);
    }
  }, [reportSave]);
  // salvataggio SICURO degli equipaggi: invece di riscrivere tutto il blocco (rischio di
  // cancellare i turni modificati da altri), rilegge la versione fresca dal database e
  // riapplica SOLO i turni che sono effettivamente cambiati rispetto a quanto c'era in memoria.
  const saveAssign = (next) => {
    const prev = assignments; // la versione che il chiamante aveva in mano
    setAssignments(next);     // aggiorno subito lo schermo (ottimistico)
    (async () => {
      setSaveState("saving");
      try {
        const fresh = await sget(KEY_ASSIGN, {});
        const merged = { ...fresh };
        // turni modificati o aggiunti
        Object.keys(next).forEach((tid) => {
          if (JSON.stringify(next[tid]) !== JSON.stringify(prev[tid])) merged[tid] = next[tid];
        });
        // turni rimossi dal chiamante (es. cancellazione volontaria)
        Object.keys(prev).forEach((tid) => { if (!(tid in next)) delete merged[tid]; });
        const ok = await sset(KEY_ASSIGN, merged);
        if (ok) setAssignments(merged); // riallineo con le modifiche altrui
        reportSave(ok);
      } catch {
        reportSave(false);
      }
    })();
  };
  const saveGalley = (next) => { setGalley(next); persist(KEY_GALLEY, next); };
  const saveConfig = (next) => { setConfig(next); persist(KEY_CONFIG, next); };
  const saveAlerts = (next) => { setAlerts(next); persist(KEY_ALERTS, next); };
  const savePublished = (next) => { setPublished(next); persist(KEY_PUBLISHED, next); };
  const saveReports = (next) => { setReports(next); persist(KEY_REPORTS, next); };
  const saveEmojis = (next) => { setEmojis(next); persist(KEY_EMOJIS, next); };
  const saveDiets = (next) => { setDiets(next); persist(KEY_DIETS, next); };
  // crea un turno manuale (data + tipo). addManualTurno("2026-12-25", "diurna")
  const addManualTurno = (dateISO, kind) => {
    const id = kind === "diurna" ? `${dateISO}:diurna` : dateISO;
    if (manualTurni.includes(id)) return id; // già esiste
    const next = [...manualTurni, id];
    setManualTurni(next); persist(KEY_MANUAL, next);
    return id;
  };
  // rimuove un turno manuale e i suoi dati
  const removeManualTurno = (id) => {
    const next = manualTurni.filter((x) => x !== id);
    setManualTurni(next); persist(KEY_MANUAL, next);
    // pulisco anche i dati collegati a quel turno
    const cleanObj = (obj, saver, key) => { if (obj && obj[id]) { const n = { ...obj }; delete n[id]; saver(n); } };
    cleanObj(assignments, saveAssign, KEY_ASSIGN);
    cleanObj(galley, saveGalley, KEY_GALLEY);
    cleanObj(config, saveConfig, KEY_CONFIG);
    cleanObj(published, savePublished, KEY_PUBLISHED);
    cleanObj(availability, saveAvail, KEY_AVAIL);
  };
  const saveImported = (next) => { setImported(next); persist(KEY_IMPORTED, next); };

  // numero equipaggi per metà di un turno (default EQUIPAGGI_PER_META).
  // Una diurna è un turno unico: di default 1 equipaggio sulla metà "pre", 0 sulla "post".
  const crewsFor = (turnoId, half) => {
    const explicit = config[turnoId]?.[half];
    if (explicit !== undefined) return explicit;
    const isDiurna = turnoId.endsWith(":diurna");
    if (isDiurna) return 1;
    return EQUIPAGGI_PER_META;
  };

  if (loading) {
    return (
      <div style={S.shell}>
        <Style />
        <div style={{ padding: 80, textAlign: "center", color: "var(--ink-soft)" }}>Carico i dati della squadra…</div>
      </div>
    );
  }

  // persone con l'emoji scelto iniettato (così compare ovunque compare il nome)
  const peopleE = (people || []).map((p) => (emojis[p.id] ? { ...p, emoji: emojis[p.id] } : p));

  return (
    <div style={S.shell}>
      <Style />
      <SaveToast state={saveState} />
      <Header tab={tab} setTab={setTab} unlocked={unlocked} saveState={saveState} />
      <div key={tab} className="page-anim">
      {tab === "compagni" && (
        <CompagniView
          turni={turni}
          people={peopleE}
          availability={availability}
          saveAvail={saveAvail}
          saveMyAvail={saveMyAvail}
          alerts={alerts}
          saveAlerts={saveAlerts}
          published={published}
          assignments={assignments}
          crewsFor={crewsFor}
          galley={galley}
          emojis={emojis}
          saveEmojis={saveEmojis}
          diets={diets}
          saveDiets={saveDiets}
        />
      )}
      {tab === "capo" && (
        <CapoGate unlocked={unlocked} setUnlocked={setUnlocked}>
          <CapoView
            turni={turni}
            people={peopleE}
            savePeople={savePeople}
            savePeopleMerge={savePeopleMerge}
            addManualTurno={addManualTurno}
            removeManualTurno={removeManualTurno}
            availability={availability}
            assignments={assignments}
            saveAssign={saveAssign}
            galley={galley}
            saveGalley={saveGalley}
            config={config}
            saveConfig={saveConfig}
            crewsFor={crewsFor}
            alerts={alerts}
            saveAlerts={saveAlerts}
            published={published}
            savePublished={savePublished}
            reports={reports}
            saveReports={saveReports}
            imported={imported}
            saveImported={saveImported}
          />
        </CapoGate>
      )}
      </div>
      <footer style={S.footer}>
        Croceverde APM Milano · turni ogni {CICLO_GIORNI} giorni · i dati sono condivisi tra tutti
      </footer>
    </div>
  );
}

/* ===========================================================================
   HEADER
   =========================================================================== */
function Header({ tab, setTab, unlocked, saveState }) {
  return (
    <header style={S.header}>
      <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
        <div style={S.cross}>+</div>
        <div>
          <div style={S.brand}>Turni Squadra</div>
          <div style={S.brandSub}>Croceverde APM · Milano</div>
        </div>
      </div>
      <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
        <SaveDot state={saveState} />
        <div style={S.tabs}>
          <button
            className="tap tabline"
            style={{ ...S.tab, ...(tab === "compagni" ? S.tabOn : {}) }}
            onClick={() => setTab("compagni")}
          >
            Le mie disponibilità
          </button>
          <button
            className="tap tabline"
            style={{ ...S.tab, ...(tab === "capo" ? S.tabOn : {}) }}
            onClick={() => setTab("capo")}
          >
            Caposquadra {unlocked ? "" : "🔒"}
          </button>
        </div>
      </div>
    </header>
  );
}

function SaveDot({ state }) {
  if (state === "idle") return null;
  const map = {
    saving: ["var(--c-post)", "Salvo…"],
    saved: ["var(--c-both)", "Salvato"],
    error: ["var(--c-absent)", "Errore salvataggio"],
  };
  const [color, txt] = map[state];
  return (
    <span style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: 12, color: "var(--ink-soft)" }}>
      <span style={{ width: 8, height: 8, borderRadius: 8, background: color }} />
      {txt}
    </span>
  );
}

// avviso grande e visibile in basso: conferma il salvataggio o segnala l'errore
function SaveToast({ state }) {
  if (state === "idle") return null;
  const cfg = {
    saving: { bg: "rgba(91,155,240,.95)", icon: "⏳", txt: "Sto salvando…" },
    saved: { bg: "rgba(31,174,90,.96)", icon: "✓", txt: "Salvato!" },
    error: { bg: "rgba(226,87,76,.97)", icon: "⚠️", txt: "Non sono riuscito a salvare. Controlla la connessione e riprova." },
  }[state];
  return (
    <div style={{
      position: "fixed", left: "50%", transform: "translateX(-50%)",
      bottom: "calc(18px + env(safe-area-inset-bottom, 0px))", zIndex: 9999,
      maxWidth: "90%", display: "flex", alignItems: "center", gap: 10,
      background: cfg.bg, color: "#fff", padding: state === "error" ? "14px 18px" : "11px 18px",
      borderRadius: 14, boxShadow: "0 6px 24px rgba(0,0,0,.28)",
      fontSize: state === "error" ? 14 : 14.5, fontWeight: 600, lineHeight: 1.3,
    }}>
      <span style={{ fontSize: 20 }}>{cfg.icon}</span>
      <span>{cfg.txt}</span>
    </div>
  );
}

/* ===========================================================================
   COMPAGNI — inserimento disponibilità (semplice, grande, leggibile)
   =========================================================================== */
function NotificationButton() {
  return (
    <div style={{ ...S.notifBar, marginLeft: 4 }}>
      💬 Gli avvisi (turni scoperti, equipaggi pubblicati) arrivano sul gruppo
      WhatsApp della squadra. Tieni d'occhio il gruppo!
    </div>
  );
}

function CompagniView({ turni, people, availability, saveAvail, saveMyAvail, alerts, saveAlerts, published, assignments, crewsFor, galley, emojis, saveEmojis, diets, saveDiets }) {
  // ricorda chi sei tra un'apertura e l'altra (salvato nel browser di questo telefono)
  const [personId, setPersonIdRaw] = useState(() => {
    try { return localStorage.getItem("cv:me") || ""; } catch { return ""; }
  });
  const setPersonId = (id) => {
    setPersonIdRaw(id);
    try { if (id) localStorage.setItem("cv:me", id); else localStorage.removeItem("cv:me"); } catch {}
  };

  const me = people.find((p) => p.id === personId);
  const pById = useMemo(() => Object.fromEntries(people.map((p) => [p.id, p])), [people]);
  const futureTurni = useMemo(() => turni.filter((t) => !isPast(t)), [turni]);
  const publishedTurni = useMemo(() => turni.filter((t) => published[t.id] && stillActive(t)), [turni, published]);

  // turni futuri in cui SONO DI CAMBUSA (assegnato dal capo), col numero di chi mangia
  const myGalleyTurni = useMemo(() => {
    if (!personId) return [];
    return turni
      .filter((t) => !isPast(t) && (galley?.[t.id] || []).includes(personId))
      .map((t) => {
        const sheet = buildSheet(t, people, assignments, availability, crewsFor, pById, alerts, diets);
        return { turno: t, mealCount: sheet.mealCount, diets: sheet.diets };
      });
  }, [personId, turni, galley, people, assignments, availability, crewsFor, pById, alerts]);

  // turni futuri in cui HO dato indisponibilità: qui posso SEMPRE segnalare un rimpiazzo,
  // di mia iniziativa, senza aspettare il via del caposquadra.
  const myAbsentTurni = useMemo(() => {
    if (!personId) return [];
    if (me?.permesso) return []; // chi è in permesso non deve cercare rimpiazzi
    return turni.filter((t) => {
      if (isPast(t)) return false;
      const a = availability[t.id]?.[personId];
      const isAbsent = !a || (a.pre === "ASSENTE" && a.post === "ASSENTE");
      return isAbsent;
    });
  }, [personId, turni, availability, me]);

  // sottoinsieme urgente: turni dove il caposquadra ha attivato il sollecito "cerca rimpiazzo"
  const myUrgentTurni = useMemo(
    () => myAbsentTurni.filter((t) => alerts[t.id]?.active),
    [myAbsentTurni, alerts]
  );

  const saveMySub = (turnoId, field, value) => {
    const next = JSON.parse(JSON.stringify(alerts));
    if (!next[turnoId]) next[turnoId] = { active: false, resolved: {} }; // segnalare NON attiva il sollecito del capo
    if (!next[turnoId].resolved) next[turnoId].resolved = {};
    const cur = next[turnoId].resolved[personId] || { sub: "", role: "soccorritore", squad: "" };
    cur[field] = value;
    next[turnoId].resolved[personId] = cur;
    saveAlerts(next);
  };

  // riga con i campi per segnalare un rimpiazzo su un turno
  const renderSubRow = (t) => {
    const r = alerts[t.id]?.resolved?.[personId] || { sub: "", role: "soccorritore", squad: "" };
    const done = r.sub && r.sub.trim();
    return (
      <div key={t.id} style={S.alertTurno}>
        <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 8 }}>
          <b style={{ textTransform: "capitalize" }}>{t.label}</b>
          {done && <span style={S.doneTag}>✓ rimpiazzo trovato</span>}
        </div>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          <input style={{ ...S.slotSelect, flex: 1, minWidth: 140, maxWidth: "none" }}
            placeholder="Nome del sostituto" value={r.sub}
            onChange={(e) => saveMySub(t.id, "sub", e.target.value)} />
          <input style={{ ...S.slotSelect, width: 130, maxWidth: "none" }}
            placeholder="Sua squadra" value={r.squad}
            onChange={(e) => saveMySub(t.id, "squad", e.target.value)} />
          <select style={{ ...S.slotSelect, maxWidth: "none" }} value={r.role}
            onChange={(e) => saveMySub(t.id, "role", e.target.value)}>
            <option value="soccorritore">Soccorritore</option>
            <option value="autista">Autista</option>
            <option value="capo">Capoequipaggio</option>
          </select>
        </div>
        {done && (
          <div style={{ ...S.mealBox, marginTop: 8 }}>
            <div style={S.mealRow}>
              <span style={S.mealQ}>🍽️ Il rimpiazzo mangia in sede?</span>
              <div style={{ display: "flex", gap: 6 }}>
                <button className="tap" style={{ ...S.mealBtn, ...(r.mealSub === true ? S.mealBtnYes : {}) }}
                  onClick={() => saveMySub(t.id, "mealSub", r.mealSub === true ? null : true)}>Sì</button>
                <button className="tap" style={{ ...S.mealBtn, ...(r.mealSub === false ? S.mealBtnNo : {}) }}
                  onClick={() => saveMySub(t.id, "mealSub", r.mealSub === false ? null : false)}>No</button>
              </div>
            </div>
            {r.mealSub === true && (
              <input style={{ ...S.slotSelect, width: "100%", maxWidth: "none", marginTop: 8 }}
                placeholder="Intolleranze o dieta del rimpiazzo? (facoltativo)"
                value={r.dietSub || ""}
                onChange={(e) => saveMySub(t.id, "dietSub", e.target.value)} />
            )}
          </div>
        )}
      </div>
    );
  };

  const setDispo = (turnoId, half, value, diurna = false) => {
    const cur = availability[turnoId]?.[personId] || { pre: "ASSENTE", post: "ASSENTE" };
    const row = { ...cur };
    if (diurna) { row.pre = value; row.post = value; }
    else { row[half] = value; }
    saveMyAvail(turnoId, personId, row);
  };

  // scorciatoia: imposta entrambe le metà in un colpo
  const setQuick = (turnoId, mode) => {
    const map = {
      ASSENTE: { pre: "ASSENTE", post: "ASSENTE" },
      PRIMA: { pre: "ENTRAMBE", post: "ASSENTE" },
      DOPO: { pre: "ASSENTE", post: "ENTRAMBE" },
      TUTTO: { pre: "ENTRAMBE", post: "ENTRAMBE" },
      FORSE: { pre: "FORSE", post: "FORSE" },
    }[mode];
    const prev = availability[turnoId]?.[personId] || {};
    const row = { ...map, reason: prev.reason || "", note: prev.note || "", meal: prev.meal, diet: prev.diet || "", msg: prev.msg || "" };
    saveMyAvail(turnoId, personId, row);
  };

  const setReasonField = (turnoId, field, value) => {
    const cur = availability[turnoId]?.[personId] || { pre: "ASSENTE", post: "ASSENTE" };
    const row = { ...cur, [field]: value };
    saveMyAvail(turnoId, personId, row);
  };

  return (
    <main style={S.main}>
      {publishedTurni.length > 0 && (
        <div style={{ marginBottom: 26 }}>
          <div style={S.eyebrow}>📋 Equipaggi pubblicati</div>
          <h2 style={{ ...S.h2, marginBottom: 12 }}>Turni confermati dal caposquadra</h2>
          {publishedTurni.map((t) => (
            <div key={t.id} style={{ marginBottom: 14 }}>
              <SheetView
                turno={t}
                sheet={buildSheet(t, people, assignments, availability, crewsFor, pById, alerts, diets)}
                message={published[t.id]?.message}
                pubInfo={published[t.id]}
                showCalendar
                meName={me?.name}
              />
            </div>
          ))}
        </div>
      )}

      <div style={S.bigCard}>
        <div style={S.eyebrow}>Passo 1</div>
        <h2 style={S.h2}>Chi sei?</h2>
        <select
          style={S.bigSelect}
          value={personId}
          onChange={(e) => setPersonId(e.target.value)}
        >
          <option value="">— Scegli il tuo nome —</option>
          {[...people].sort((a, b) => a.name.localeCompare(b.name)).map((p) => (
            <option key={p.id} value={p.id}>{p.name}</option>
          ))}
        </select>
        {!personId && (
          <p style={S.helper}>Seleziona il tuo nome per inserire le disponibilità. Non trovi il tuo nome? Scrivi al caposquadra.</p>
        )}
      </div>

      {me && (
        <>
          {(() => {
            // solo il sollecito URGENTE resta in cima (è un avviso)
            if (myUrgentTurni.length === 0) return null;
            return (
              <div style={S.alertBanner}>
                <div style={{ fontSize: 22 }}>🔴</div>
                <div style={{ flex: 1 }}>
                  <div style={{ fontWeight: 800, fontSize: 16, marginBottom: 4 }}>Devi cercare un rimpiazzo!</div>
                  <p style={{ ...S.helper, color: "#ffd9d4", margin: "0 0 12px" }}>
                    Per {myUrgentTurni.length === 1 ? "questo turno siamo scoperti" : "questi turni siamo scoperti"} e tu hai dato indisponibilità. Trova qualcuno che ti sostituisca e segna qui chi hai trovato.
                  </p>
                  {myUrgentTurni.map((t) => renderSubRow(t))}
                </div>
              </div>
            );
          })()}

          {myGalleyTurni.length > 0 && (
            <div style={S.galleyBanner}>
              <div style={{ fontSize: 26 }}>🍝</div>
              <div style={{ flex: 1 }}>
                <div style={{ fontWeight: 800, fontSize: 16, marginBottom: 4, color: "#9a6a00" }}>
                  Sei di cambusa!
                </div>
                <p style={{ ...S.helper, margin: "0 0 10px" }}>
                  {myGalleyTurni.length === 1 ? "Questo turno tocca a te portare da mangiare:" : "Questi turni tocca a te portare da mangiare:"}
                </p>
                {myGalleyTurni.map(({ turno, mealCount, diets }) => (
                  <div key={turno.id} style={S.galleyBannerRow}>
                    <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                      <b style={{ textTransform: "capitalize" }}>{turno.label}</b>
                      <span style={S.mealPill}>🍽️ {mealCount} {mealCount === 1 ? "persona" : "persone"} a cena</span>
                    </div>
                    {diets && diets.length > 0 && (
                      <div style={{ fontSize: 12.5, color: "var(--c-absent)", marginTop: 5 }}>⚠️ Diete: {diets.join(" · ")}</div>
                    )}
                  </div>
                ))}
                <p style={{ ...S.helper, margin: "6px 0 0", fontSize: 12 }}>
                  Il numero si aggiorna man mano che i compagni segnano se mangiano.
                </p>
              </div>
            </div>
          )}

          <div style={{ ...S.eyebrow, marginTop: 28, marginLeft: 4 }}>Passo 2 · Ciao {(me.cognome && me.name.startsWith(me.cognome) ? me.name.slice(me.cognome.length).trim().split(" ")[0] : me.name.split(" ")[0]) || me.name}!</div>
          <NotificationButton personId={personId} />
          <EmojiPicker current={(emojis || {})[personId] || ""} onPick={(e) => {
            const next = { ...(emojis || {}) };
            if (e) next[personId] = e; else delete next[personId];
            saveEmojis(next);
          }} />

          <div style={S.dietBox}>
            <div style={{ fontWeight: 700, fontSize: 14, color: "var(--ink)" }}>🥗 Le tue intolleranze / dieta</div>
            <div style={{ fontSize: 12, color: "var(--ink-soft)", marginBottom: 8 }}>Scrivile una volta: compariranno a chi porta la cambusa quando mangi in sede. Lascia vuoto se non ne hai.</div>
            <input
              style={{ ...S.slotSelect, width: "100%", maxWidth: "none" }}
              placeholder="Es. celiaco, no lattosio, vegetariano…"
              value={(diets || {})[personId] || ""}
              onChange={(e) => {
                const v = e.target.value;
                const next = { ...(diets || {}) };
                if (v.trim()) next[personId] = v; else delete next[personId];
                saveDiets(next);
              }}
            />
          </div>

          {me.permesso && (
            <div style={{ ...S.bigCard, marginTop: 8, borderColor: "var(--c-post)" }}>
              <h2 style={{ ...S.h2, marginBottom: 6 }}>Sei in permesso 🌴</h2>
              <p style={S.helper}>
                Non sei obbligato a dare disponibilità e non ti verrà chiesto di cercare un rimpiazzo. Ma se in qualche turno puoi scendere, segnalo pure qui sotto: se servi, il caposquadra può metterti in equipaggio.
              </p>
            </div>
          )}
          <>
          <h2 style={{ ...S.h2, marginLeft: 4, marginBottom: 4 }}>{me.permesso ? "Se puoi, segna i turni" : "Segna i turni del mese"}</h2>
          <p style={{ ...S.helper, marginLeft: 4, marginTop: 0, marginBottom: 18 }}>
            Per ogni notte dicci se puoi <b>prima di mezzanotte</b>, <b>dopo</b>, tutto, o se sei assente. I bottoni veloci impostano tutto in un tocco.
          </p>

          <div style={S.turniGrid} className="stagger">
            {futureTurni
              .filter((t) => !(me?.hide?.weekend && t.kind === "diurna"))
              .map((t) => {
              const cur = availability[t.id]?.[personId] || { pre: "ASSENTE", post: "ASSENTE" };
              const isDiurna = t.kind === "diurna";
              const hidePre = !!me?.hide?.pre;
              const hidePost = !!me?.hide?.post;
              const bothHalves = !hidePre && !hidePost;
              const quickActive =
                cur.pre === "ENTRAMBE" && cur.post === "ENTRAMBE" ? "TUTTO" :
                cur.pre === "ENTRAMBE" && cur.post === "ASSENTE" ? "PRIMA" :
                cur.pre === "ASSENTE" && cur.post === "ENTRAMBE" ? "DOPO" :
                cur.pre === "FORSE" && cur.post === "FORSE" ? "FORSE" :
                cur.pre === "ASSENTE" && cur.post === "ASSENTE" ? "ASSENTE" : null;
              return (
                <div key={t.id} className="card-h" style={{ ...S.turnoCard, ...(isDiurna ? S.turnoCardDiurna : {}) }}>
                  <div style={S.turnoHead}>
                    <div>
                      <div style={S.turnoDate}>{isDiurna ? "☀️ " : ""}{t.label}</div>
                      <div style={S.turnoYear}>
                        {isDiurna ? `diurna weekend · da ${t.parentLabel} notte` : `turno notturno · ${t.date.getFullYear()}`}
                      </div>
                    </div>
                  </div>

                  {bothHalves && (
                  <div style={S.quickRow}>
                    {[
                      ["TUTTO", "Tutto il turno"],
                      ["PRIMA", isDiurna ? "Solo mattina" : "Solo prima"],
                      ["DOPO", isDiurna ? "Solo pomeriggio" : "Solo dopo"],
                      ["FORSE", "Forse"],
                      ["ASSENTE", "Assente"],
                    ].map(([mode, lbl]) => (
                      <button
                        key={mode}
                        onClick={() => setQuick(t.id, mode)}
                        className="tap" style={{ ...S.quickBtn, ...(quickActive === mode ? S.quickBtnOn : {}) }}
                      >
                        {lbl}
                      </button>
                    ))}
                  </div>
                  )}

                  {/* i bottoni veloci coprono il caso normale; i selettori per metà restano
                      solo per chi ha una metà nascosta (es. "solo prima di mezzanotte") */}
                  {!bothHalves && (
                    <div style={S.halfRow}>
                      {!hidePre && <HalfPicker label={halfLabel(t, "pre")} value={cur.pre} onChange={(v) => setDispo(t.id, "pre", v)} />}
                      {!hidePost && <HalfPicker label={halfLabel(t, "post")} value={cur.post} onChange={(v) => setDispo(t.id, "post", v)} />}
                    </div>
                  )}

                  {(cur.pre === "ENTRAMBE" || cur.post === "ENTRAMBE") && (
                    <div style={S.mealBox}>
                      <div style={S.mealRow}>
                        <span style={S.mealQ}>🍽️ Mangi in sede?</span>
                        <div style={{ display: "flex", gap: 6 }}>
                          <button className="tap"
                            style={{ ...S.mealBtn, ...(cur.meal === true ? S.mealBtnYes : {}) }}
                            onClick={() => setReasonField(t.id, "meal", cur.meal === true ? null : true)}>Sì</button>
                          <button className="tap"
                            style={{ ...S.mealBtn, ...(cur.meal === false ? S.mealBtnNo : {}) }}
                            onClick={() => setReasonField(t.id, "meal", cur.meal === false ? null : false)}>No</button>
                        </div>
                      </div>
                      {cur.meal === true && (
                        <input
                          style={{ ...S.slotSelect, width: "100%", maxWidth: "none", marginTop: 8 }}
                          placeholder="Intolleranze o dieta particolare? (facoltativo)"
                          value={cur.diet || ""}
                          onChange={(e) => setReasonField(t.id, "diet", e.target.value)}
                        />
                      )}
                      <input
                        style={{ ...S.slotSelect, width: "100%", maxWidth: "none", marginTop: 8 }}
                        placeholder="Un messaggio al caposquadra? (facoltativo)"
                        value={cur.msg || ""}
                        onChange={(e) => setReasonField(t.id, "msg", e.target.value)}
                      />
                    </div>
                  )}

                  {cur.pre === "ASSENTE" && cur.post === "ASSENTE" && (
                    <div style={S.reasonBox}>
                      <div style={S.halfLabel}>Perché sei assente?</div>
                      <div style={S.reasonRow}>
                        {MOTIVI_ORDER.map((mk) => (
                          <button
                            key={mk}
                            onClick={() => setReasonField(t.id, "reason", mk)}
                            style={{ ...S.reasonBtn, ...(cur.reason === mk ? S.reasonBtnOn : {}) }}
                          >
                            {MOTIVI[mk].icon} {MOTIVI[mk].label}
                          </button>
                        ))}
                      </div>
                      <input
                        style={{ ...S.slotSelect, width: "100%", maxWidth: "none", marginTop: 8 }}
                        placeholder="Commento (facoltativo, lo vede solo il caposquadra)"
                        value={cur.note || ""}
                        onChange={(e) => setReasonField(t.id, "note", e.target.value)}
                      />
                    </div>
                  )}

                  {t.diurnaWE && (
                    <div style={S.weNote}>
                      ↳ con questo turno c'è anche la diurna di <b>{t.diurnaLabel}</b> (la trovi qui sotto in elenco)
                    </div>
                  )}

                  {(() => {
                    const gIds = galley?.[t.id] || [];
                    if (gIds.length === 0) return null;
                    const nomi = gIds.map((id) => pById[id]?.name || (typeof id === "string" && id.startsWith("ext:") ? id.slice(4).split("|")[0] : "")).filter(Boolean);
                    if (nomi.length === 0) return null;
                    const ioSono = gIds.includes(personId);
                    return (
                      <div style={{ ...S.cambusaLine, ...(ioSono ? S.cambusaLineMe : {}) }}>
                        🍝 Cambusa: <b>{nomi.join(", ")}</b>{ioSono ? " — tocca a te!" : ""}
                      </div>
                    );
                  })()}
                </div>
              );
            })}
          </div>
          <p style={{ ...S.helper, textAlign: "center", marginTop: 22 }}>
            Le tue scelte si salvano da sole. Puoi tornare quando vuoi a modificarle.
          </p>

          {(() => {
            const nonUrgent = myAbsentTurni.filter((t) => !alerts[t.id]?.active);
            if (nonUrgent.length === 0) return null;
            return (
              <div style={S.subOfferBox}>
                <div style={{ fontWeight: 700, fontSize: 15, marginBottom: 4 }}>🔁 Hai trovato un rimpiazzo?</div>
                <p style={{ ...S.helper, margin: "0 0 12px" }}>
                  Sei assente in {nonUrgent.length === 1 ? "questo turno" : "questi turni"}. Se hai già trovato qualcuno che ti sostituisce, segnalo qui: il caposquadra lo vedrà e potrà inserirlo. (Non sei obbligato: è per darti una mano.)
                </p>
                {nonUrgent.map((t) => renderSubRow(t))}
              </div>
            );
          })()}
          </>
        </>
      )}
    </main>
  );
}

const AVATAR_EMOJIS = [
  "🦊","🐻","🐼","🐨","🦁","🐯","🐶","🐱","🦉","🐧","🦅","🐺","🦄","🐸","🐢","🐝","🦋","🐬","🐙","🦕",
  "🐰","🐹","🐭","🐮","🐷","🐔","🦆","🦇","🦈","🐳","🐡","🦩","🦔","🐲","🦖","🦥","🦦","🐿️","🦨","🦂",
  "🚑","⛰️","🏔️","🚴","🏃","🧗","🏊","⚽","🏀","🎾","🥊","🏋️","🧘","⛷️","🏂","🤸","🎯","🎳","🚵","⛹️",
  "⚡","🔥","🌟","🍀","🎸","☕","🍕","🌈","💪","🛟","🩺","👑","🚀","🎨","🎧","📚","🌵","🌻","🍺","🍉",
  "🌙","☀️","❄️","🍄","🧭","⚓","🎲","🃏","💎","🔦","🧩","🛴","🏆","🎺","🥁","🕹️","🎃","🧵","🪺","🍩",
  "😎","🤙","😀","😂","😜","🤓","🥳","😇","🤠","🫡","🙃","😏","🤩","😴","🤖","👻","💀","🤡","👽","🥶",
];

function EmojiPicker({ current, onPick }) {
  const [open, setOpen] = useState(false);
  return (
    <div style={S.emojiBox}>
      <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
        <span style={{ fontSize: 30 }}>{current || "🙂"}</span>
        <div style={{ flex: 1 }}>
          <div style={{ fontWeight: 700, fontSize: 14, color: "var(--ink)" }}>La tua faccina</div>
          <div style={{ fontSize: 12, color: "var(--ink-soft)" }}>Scegline una: comparirà accanto al tuo nome ovunque.</div>
        </div>
        <button className="tap" style={S.emojiToggle} onClick={() => setOpen((o) => !o)}>
          {open ? "Chiudi" : (current ? "Cambia" : "Scegli")}
        </button>
        {current && <button className="tap" style={S.emojiClear} onClick={() => onPick("")} title="Rimuovi">✕</button>}
      </div>
      {open && (
        <div style={S.emojiGrid}>
          {AVATAR_EMOJIS.map((e) => (
            <button key={e} className="tap"
              style={{ ...S.emojiCell, ...(current === e ? S.emojiCellOn : {}) }}
              onClick={() => { onPick(e); setOpen(false); }}>{e}</button>
          ))}
        </div>
      )}
    </div>
  );
}

function HalfPicker({ label, value, onChange }) {
  const opts = [
    ["ASSENTE", "No", "var(--c-absent)"],
    ["FORSE", "Forse", "#f0a830"],
    ["ENTRAMBE", "Disponibile", "var(--c-both)"],
  ];
  return (
    <div style={{ flex: 1 }}>
      <div style={S.halfLabel}>{label}</div>
      <div style={S.segGroup}>
        {opts.map(([opt, txt, col]) => (
          <button
            key={opt}
            onClick={() => onChange(opt)}
            style={{
              ...S.segBtn,
              ...(value === opt ? { ...S.segBtnOn, background: col } : {}),
            }}
          >
            {txt}
          </button>
        ))}
      </div>
    </div>
  );
}

/* ===========================================================================
   GATE caposquadra
   =========================================================================== */
function CapoGate({ unlocked, setUnlocked, children }) {
  const [pin, setPin] = useState("");
  const [err, setErr] = useState(false);
  if (unlocked) return children;
  const tryUnlock = () => {
    if (pin === "1854") { setUnlocked(true); setErr(false); }
    else setErr(true);
  };
  return (
    <main style={S.main}>
      <div style={{ ...S.bigCard, maxWidth: 420, margin: "40px auto", textAlign: "center" }}>
        <div style={S.cross}>+</div>
        <h2 style={{ ...S.h2, marginTop: 16 }}>Area caposquadra</h2>
        <p style={S.helper}>Questa parte è riservata. Inserisci il PIN.</p>
        <input
          style={{ ...S.bigSelect, textAlign: "center", letterSpacing: 8, fontSize: 24 }}
          value={pin}
          type="password"
          inputMode="numeric"
          placeholder="••••"
          onChange={(e) => setPin(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && tryUnlock()}
        />
        {err && <p style={{ color: "var(--c-absent)", fontSize: 14, marginTop: 8 }}>PIN errato, riprova.</p>}
        <button style={{ ...S.primaryBtn, marginTop: 14, width: "100%" }} onClick={tryUnlock}>Entra</button>
        <p style={{ ...S.helper, marginTop: 14, fontSize: 12 }}>PIN demo: 1854 (l'anno di fondazione). Cambialo nel codice.</p>
      </div>
    </main>
  );
}

/* ===========================================================================
   CAPOSQUADRA — dashboard
   =========================================================================== */
function CapoView(props) {
  const [section, setSection] = useState("turni"); // turni | persone | classifiche | archivio
  return (
    <main style={S.main}>
      <div style={S.subnav}>
        {[
          ["turni", "Turni & equipaggi"],
          ["persone", "Squadra"],
          ["classifiche", "Classifiche"],
          ["report", "Report"],
          ["archivio", "Archivio"],
        ].map(([k, l]) => (
          <button key={k} className="tap tabline" style={{ ...S.subnavBtn, ...(section === k ? S.subnavOn : {}) }} onClick={() => setSection(k)}>
            {l}
          </button>
        ))}
      </div>
      <div key={section} className="page-anim">
      {section === "turni" && <TurniCapo {...props} />}
      {section === "persone" && <PersoneCapo {...props} />}
      {section === "classifiche" && <Classifiche {...props} />}
      {section === "report" && <ReportCapo {...props} />}
      {section === "archivio" && <ArchivioCapo {...props} />}
      </div>
    </main>
  );
}

/* ---------- Report mensili e annuali ---------- */
const REPORT_COLS = [
  { key: "presenze", label: "Presenze" },
  { key: "perc", label: "% pres." },
  { key: "H24", label: "H24" },
  { key: "gettone", label: "Gettone" },
  { key: "stazionamento", label: "Stazion." },
  { key: "dopomezza", label: "Dopo mezza", hot: true },
  { key: "d3", label: "D3", hot: true },
  { key: "centralino", label: "Centralino", hot: true },
  { key: "esuberi", label: "Esuberi" },
];
const MESI_LABEL = ["gennaio","febbraio","marzo","aprile","maggio","giugno","luglio","agosto","settembre","ottobre","novembre","dicembre"];

function emptyRow() {
  return { presenze: 0, perc: 0, H24: 0, gettone: 0, stazionamento: 0, dopomezza: 0, d3: 0, centralino: 0, esuberi: 0 };
}

// id dei turni già presenti nello storico importato (per non ricontarli)
const HIST_IDS = new Set(Object.keys(seedStorico.assignments || {}));

// mese "YYYY-MM" da un turnoId ("2026-05-15" o "2026-05-30:diurna")
function monthOfTurnoId(id) {
  return (id.endsWith(":diurna") ? id.slice(0, -":diurna".length) : id).slice(0, 7);
}

// estrae gli id delle persone in un equipaggio
function crewIds(c) {
  if (!c) return [];
  return [c.autista, c.capo, ...(c.soccorritori || [])].filter(Boolean);
}

// calcola i conteggi report dai turni ASSEGNATI IN APP e già passati (esclude lo storico importato).
// Regola: presenza 1/turno; +1 per equipaggio nella colonna; D3 = 2° equipaggio post se f3d3 include D3.
// Ritorna { [YYYY-MM]: { nturni, persone: { [cognome]: {counts} } } }
function computeReportsFromApp(turni, assignments, pById, availability) {
  const cognomeOf = (id) => pById[id]?.cognome || pById[id]?.name?.split(" ")[0];
  const out = {};
  const ensureMonth = (mk) => { if (!out[mk]) out[mk] = { nturni: 0, persone: {} }; return out[mk]; };
  const ensurePers = (mk, cog) => { const m = ensureMonth(mk); if (!m.persone[cog]) m.persone[cog] = emptyRow(); return m.persone[cog]; };

  turni.forEach((t) => {
    if (!isPast(t)) return;              // solo turni passati
    if (HIST_IDS.has(t.id)) return;      // lo storico importato è già nella base: non ricontarlo
    const a = assignments[t.id];
    if (!a) return;
    const mk = monthOfTurnoId(t.id);
    ensureMonth(mk).nturni += 1;
    const present = new Set();
    const assignedIds = new Set();
    const addCat = (id, cat) => {
      const cog = cognomeOf(id); if (!cog) return;
      if (cat) ensurePers(mk, cog)[cat] += 1; // cat null = solo presenza (es. Lavaggio)
      present.add(cog); assignedIds.add(id);
    };
    // pre: [0]=H24, [1]=gettone, "Stazionamento" a sé, "Lavaggio" = solo presenza
    (a.pre || []).forEach((c, i) => {
      const cat = c.name === "Lavaggio" ? null : (c.name === "Stazionamento" ? "stazionamento" : (i === 0 ? "H24" : "gettone"));
      crewIds(c).forEach((id) => addCat(id, cat));
    });
    // post: tutti gli equipaggi del dopo mezzanotte contano in "dopomezza"; "Stazionamento"/"Lavaggio" a parte
    (a.post || []).forEach((c, i) => {
      const cat = c.name === "Lavaggio" ? null : (c.name === "Stazionamento" ? "stazionamento" : "dopomezza");
      crewIds(c).forEach((id) => addCat(id, cat));
    });
    // D3: le persone indicate come D3 (una o più, scelte dal capo)
    const f3 = normF3D3(a);
    if (f3.active) {
      f3.d3ids.forEach((id) => { const cog = cognomeOf(id); if (cog) ensurePers(mk, cog).d3 += 1; });
    }
    // centralino
    const centr = a.centralino;
    const centrIds = Array.isArray(centr) ? centr : [...(centr?.pre?.people || []), ...(centr?.post?.people || [])];
    centrIds.filter(Boolean).forEach((id) => { addCat(id, "centralino"); });
    // presenze
    present.forEach((cog) => { ensurePers(mk, cog).presenze += 1; });
    // ESUBERI: disponibili (ENTRAMBE in una metà) ma non assegnati a nulla
    const av = (availability && availability[t.id]) || {};
    Object.keys(av).forEach((pid) => {
      const dispo = av[pid] && (av[pid].pre === "ENTRAMBE" || av[pid].post === "ENTRAMBE");
      if (dispo && !assignedIds.has(pid)) {
        const cog = cognomeOf(pid); if (cog) ensurePers(mk, cog).esuberi += 1;
      }
    });
  });
  return out;
}

// fonde base (storico/manuale) + auto (turni app). Le celle della base hanno precedenza se modificate a mano.
function mergeReports(base, auto) {
  const months = new Set([...Object.keys(base || {}), ...Object.keys(auto || {})]);
  const out = {};
  months.forEach((mk) => {
    const b = base?.[mk] || { nturni: 0, persone: {} };
    const au = auto?.[mk] || { nturni: 0, persone: {} };
    const persone = {};
    const cogs = new Set([...Object.keys(b.persone || {}), ...Object.keys(au.persone || {})]);
    cogs.forEach((cog) => {
      const rb = b.persone?.[cog] || emptyRow();
      const ra = au.persone?.[cog] || emptyRow();
      const row = {};
      Object.keys(emptyRow()).forEach((k) => { if (k !== "perc") row[k] = (rb[k] || 0) + (ra[k] || 0); });
      const nturni = (b.nturni || 0) + (au.nturni || 0);
      row.perc = nturni ? Math.round(100 * row.presenze / nturni) : 0;
      persone[cog] = row;
    });
    out[mk] = { nturni: (b.nturni || 0) + (au.nturni || 0), persone };
  });
  return out;
}

function ReportCapo({ turni, people, savePeople, reports, saveReports, imported, saveImported, galley, saveGalley, assignments, saveAssign, config, saveConfig, published, savePublished, availability }) {
  // mesi disponibili: quelli nei reports + il mese corrente
  const pById = useMemo(() => Object.fromEntries(people.map((p) => [p.id, p])), [people]);
  const autoReports = useMemo(() => computeReportsFromApp(turni, assignments, pById, availability), [turni, assignments, pById, availability]);
  const merged = useMemo(() => mergeReports(reports, autoReports), [reports, autoReports]);
  const nowMonth = (() => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`; })();
  const monthKeys = useMemo(() => {
    const set = new Set(Object.keys(merged));
    set.add(nowMonth);
    return [...set].sort().reverse();
  }, [merged, nowMonth]);
  const [view, setView] = useState("mese"); // mese | anno
  const [month, setMonth] = useState(monthKeys[0] || nowMonth);
  const [year, setYear] = useState(String(new Date().getFullYear()));

  const importStorico = () => {
    // 1) anagrafica squadra (già pronta nel seed, con cognome/ruoli/vincoli)
    savePeople(JSON.parse(JSON.stringify(seedStorico.people)));

    // 2) turni storici archiviati: assegnazioni, config, cambusa, pubblicati
    saveAssign({ ...assignments, ...seedStorico.assignments });
    saveConfig({ ...config, ...seedStorico.config });
    savePublished({ ...published, ...seedStorico.published });

    // 3) cambusa: le date storiche sono già dentro i turni (galley per turnoId).
    //    Non serve duplicarle: galleyCounts le conta dai turni stessi.
    saveGalley({ ...galley, ...seedStorico.galley });

    // 4) report mensili
    saveReports({ ...reports, ...seedStorico.reports });

    saveImported({ done: true, at: new Date().toISOString() });
  };

  const setCell = (mk, cognome, col, value) => {
    const next = JSON.parse(JSON.stringify(reports));
    if (!next[mk]) next[mk] = { nturni: 0, persone: {} };
    if (!next[mk].persone[cognome]) next[mk].persone[cognome] = emptyRow();
    next[mk].persone[cognome][col] = Number(value) || 0;
    saveReports(next);
  };
  const setNturni = (mk, value) => {
    const next = JSON.parse(JSON.stringify(reports));
    if (!next[mk]) next[mk] = { nturni: 0, persone: {} };
    next[mk].nturni = Number(value) || 0;
    saveReports(next);
  };

  // cognomi da mostrare: quelli nei report fusi + tutta la squadra
  const cognomeOf = (p) => p.cognome || p.name.trim().split(" ")[0];
  const allCognomi = useMemo(() => {
    const set = new Set(people.map(cognomeOf));
    Object.values(merged).forEach((r) => Object.keys(r.persone || {}).forEach((c) => set.add(c)));
    return [...set].sort((a, b) => a.localeCompare(b));
  }, [people, merged]);

  // totale annuale: somma tutti i mesi dell'anno scelto (dai dati fusi)
  const annual = useMemo(() => {
    const out = {};
    Object.entries(merged).forEach(([mk, r]) => {
      if (!mk.startsWith(year + "-")) return;
      Object.entries(r.persone || {}).forEach(([cognome, v]) => {
        if (!out[cognome]) out[cognome] = emptyRow();
        REPORT_COLS.forEach((c) => { if (c.key !== "perc") out[cognome][c.key] += (v[c.key] || 0); });
      });
    });
    return out;
  }, [merged, year]);

  const years = useMemo(() => {
    const set = new Set(Object.keys(merged).map((k) => k.slice(0, 4)));
    set.add(String(new Date().getFullYear()));
    return [...set].sort().reverse();
  }, [merged]);

  const monthData = merged[month] || { nturni: 0, persone: {} };

  return (
    <>
      <div style={S.toolbar}>
        <div>
          <h2 style={{ ...S.h2, margin: 0 }}>Report</h2>
          <p style={{ ...S.helper, margin: "2px 0 0" }}>
            Somma lo storico importato e i turni che assegni in app (contati quando diventano passati). Dopomezza, centralino e D3 sono evidenziati: chi li fa va premiato. Le celle sono modificabili.
          </p>
        </div>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          <button className="tap" style={S.backupBtn} onClick={downloadBackup}>💾 Scarica backup</button>
          {!imported?.done && (
            <button className="tap" style={S.primaryBtn} onClick={() => {
              // doppia conferma: sovrascrive tutto. Da usare solo su un database vuoto/nuovo.
              if (!window.confirm("ATTENZIONE: questo carica i dati di base e SOVRASCRIVE la squadra e i turni attuali. Va usato solo la primissima volta, su un'app vuota. Se l'app è già in uso, NON procedere. Continuare?")) return;
              if (!window.confirm("Sei davvero sicura? Tutti i dati attuali verranno sostituiti con quelli di base. Questa azione non si annulla.")) return;
              importStorico();
            }}>⬇️ Importa dati iniziali</button>
          )}
        </div>
      </div>

      <div style={S.subnav}>
        <button className="tap" style={{ ...S.subnavBtn, ...(view === "mese" ? S.subnavOn : {}) }} onClick={() => setView("mese")}>Per mese</button>
        <button className="tap" style={{ ...S.subnavBtn, ...(view === "anno" ? S.subnavOn : {}) }} onClick={() => setView("anno")}>Totale annuale</button>
      </div>

      {view === "mese" ? (
        <>
          <div style={{ display: "flex", gap: 10, alignItems: "center", marginBottom: 12, flexWrap: "wrap" }}>
            <select style={S.slotSelect} value={month} onChange={(e) => setMonth(e.target.value)}>
              {monthKeys.map((mk) => {
                const [y, m] = mk.split("-");
                return <option key={mk} value={mk}>{MESI_LABEL[Number(m) - 1]} {y}</option>;
              })}
            </select>
            <label style={{ fontSize: 13, color: "var(--ink-soft)" }}>
              n° turni:{" "}
              <input type="number" min="0" style={{ ...S.slotSelect, width: 70 }} value={monthData.nturni || 0}
                onChange={(e) => setNturni(month, e.target.value)} />
            </label>
          </div>
          <ReportTable
            cognomi={allCognomi}
            getRow={(c) => monthData.persone[c] || emptyRow()}
            editable
            onCell={(c, col, v) => setCell(month, c, col, v)}
          />
        </>
      ) : (
        <>
          <div style={{ display: "flex", gap: 10, alignItems: "center", marginBottom: 12 }}>
            <select style={S.slotSelect} value={year} onChange={(e) => setYear(e.target.value)}>
              {years.map((y) => <option key={y} value={y}>{y}</option>)}
            </select>
            <span style={S.helper}>Somma di tutti i mesi del {year}</span>
          </div>
          <ReportTable
            cognomi={allCognomi}
            getRow={(c) => annual[c] || emptyRow()}
            editable={false}
            hidePerc
          />
        </>
      )}
    </>
  );
}

function ReportTable({ cognomi, getRow, editable, onCell, hidePerc }) {
  const cols = hidePerc ? REPORT_COLS.filter((c) => c.key !== "perc") : REPORT_COLS;
  return (
    <div style={{ overflowX: "auto" }}>
      <table style={S.repTable}>
        <thead>
          <tr>
            <th style={{ ...S.repTh, textAlign: "left" }}>Cognome</th>
            {cols.map((c) => (
              <th key={c.key} style={{ ...S.repTh, ...(c.hot ? S.repThHot : {}) }}>{c.label}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {cognomi.map((cog) => {
            const row = getRow(cog);
            return (
              <tr key={cog}>
                <td style={{ ...S.repTd, textAlign: "left", fontWeight: 600 }}>{cog}</td>
                {cols.map((c) => (
                  <td key={c.key} style={{ ...S.repTd, ...(c.hot ? S.repTdHot : {}) }}>
                    {editable ? (
                      <input
                        type="number" min="0"
                        style={S.repInput}
                        value={row[c.key] || 0}
                        onChange={(e) => onCell(cog, c.key, e.target.value)}
                      />
                    ) : (
                      row[c.key] || 0
                    )}
                  </td>
                ))}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

/* ---------- Archivio: turni passati in sola lettura ---------- */
function ArchivioCapo({ turni, people, availability, assignments, crewsFor, published }) {
  const pById = useMemo(() => Object.fromEntries(people.map((p) => [p.id, p])), [people]);
  const past = useMemo(() => {
    // unisci i turni generati con quelli storici importati (presenti in assignments/published)
    const byId = {};
    turni.forEach((t) => { byId[t.id] = t; });
    [...Object.keys(assignments || {}), ...Object.keys(published || {})].forEach((id) => {
      if (!byId[id]) byId[id] = turnoFromId(id);
    });
    return Object.values(byId)
      .filter((t) => !stillActive(t))
      .sort((a, b) => b.date - a.date);
  }, [turni, assignments, published]);
  const [open, setOpen] = useState(null);

  if (past.length === 0) {
    return (
      <>
        <h2 style={S.h2}>Archivio</h2>
        <p style={S.helper}>Qui finiranno i turni passati, con i loro equipaggi. Per ora non ce ne sono ancora.</p>
      </>
    );
  }

  return (
    <>
      <h2 style={S.h2}>Archivio turni passati</h2>
      <p style={{ ...S.helper, marginTop: -8, marginBottom: 16 }}>
        Turni già trascorsi, in sola lettura. Sono spariti dalla pagina delle disponibilità ma restano qui.
      </p>
      <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
        {past.map((t) => {
          const isOpen = open === t.id;
          const sheet = buildSheet(t, people, assignments, availability, crewsFor, pById);
          return (
            <div key={t.id} className="card-h" style={S.accordion}>
              <button style={S.accHead} onClick={() => setOpen(isOpen ? null : t.id)}>
                <span style={S.accDate}>{t.kind === "diurna" ? "☀️ " : ""}{t.label} {t.date.getFullYear()}</span>
                <span style={{ color: "var(--ink-soft)", fontSize: 13 }}>{isOpen ? "▲" : "▼"}</span>
              </button>
              {isOpen && (
                <div style={S.accBody}>
                  <SheetView turno={t} sheet={sheet} message={null} />
                </div>
              )}
            </div>
          );
        })}
      </div>
    </>
  );
}

/* ---------- generazione PDF (via stampa browser, nessuna libreria) ---------- */
// genera e scarica un evento calendario (.ics) per un turno.
// Se passo meName, l'orario è quello dell'equipaggio in cui quella persona è stata messa.
function downloadTurnoICS(turno, sheet, meName) {
  const pad = (n) => String(n).padStart(2, "0");
  const d = turno.date;
  const isDiurna = turno.kind === "diurna";

  // helper: imposta un orario "HH:MM" su una data base, gestendo il passaggio a dopo mezzanotte
  const hhmm = (base, str, isEnd, afterMidnight) => {
    const m = /(\d{1,2})[:.](\d{2})/.exec(str || "");
    const x = new Date(base);
    if (!m) return null;
    let h = +m[1], mm = +m[2];
    // 00:00 di fine turno = mezzanotte del giorno dopo
    if (afterMidnight || (isEnd && h === 0 && mm === 0)) x.setDate(x.getDate() + 1);
    x.setHours(h, mm, 0, 0);
    return x;
  };

  // trovo l'equipaggio (o gli equipaggi) in cui compare la persona, e prendo le fasce.
  // Attenzione: i nomi nel foglio possono avere un'emoji davanti ("🦊 Dugoni Sergio"),
  // quindi confronto togliendo eventuali simboli/emoji iniziali.
  // NB: niente \p{...} nella regex, perché manda in errore Safari su iPhone (schermo bianco).
  const pulisci = (s) => {
    let t = (s || "").trim();
    // rimuovo dall'inizio tutto ciò che non è una lettera latina (emoji, simboli, spazi)
    while (t.length && !/[A-Za-zÀ-ÿ]/.test(t[0])) t = t.slice(1);
    return t.trim();
  };
  const meClean = pulisci(meName);
  let start = null, end = null, mioEqui = "";
  if (meClean) {
    const fasce = [];
    (sheet.halves || []).forEach((h) => {
      h.crews.forEach((c) => {
        const membri = [c.autista, c.capo, ...(c.soccorritori || [])].filter(Boolean).map((s) => pulisci(s.name));
        if (membri.includes(meClean)) {
          // fascia tipo "20:00-00:00" o "00:00-07:30"; half.key pre = prima mezzanotte
          const mm = /(\d{1,2}[:.]\d{2})\s*[-–]\s*(\d{1,2}[:.]\d{2})/.exec(c.fascia || "");
          if (mm) {
            const isPost = h.key === "post";
            const s = hhmm(d, mm[1], false, isPost);
            const e = hhmm(d, mm[2], true, isPost);
            if (s && e) { fasce.push([s, e]); mioEqui = c.name; }
          }
        }
      });
    });
    if (fasce.length) {
      start = fasce.reduce((a, b) => (b[0] < a ? b[0] : a), fasce[0][0]);
      end = fasce.reduce((a, b) => (b[1] > a ? b[1] : a), fasce[0][1]);
    }
  }
  // se non trovo la persona in nessun equipaggio, uso l'orario pieno del turno
  if (!start || !end) {
    start = new Date(d); end = new Date(d);
    if (isDiurna) { start.setHours(7, 0, 0, 0); end.setHours(18, 30, 0, 0); }
    else { start.setHours(19, 30, 0, 0); end.setDate(end.getDate() + 1); end.setHours(7, 30, 0, 0); }
  }

  const fmt = (x) => `${x.getFullYear()}${pad(x.getMonth() + 1)}${pad(x.getDate())}T${pad(x.getHours())}${pad(x.getMinutes())}00`;
  const righe = [];
  (sheet.halves || []).forEach((h) => {
    h.crews.forEach((c) => {
      const membri = [c.autista, c.capo, ...(c.soccorritori || [])].filter(Boolean).map((s) => s.name);
      if (membri.length) righe.push(`${c.name}: ${membri.join(", ")}`);
    });
  });
  const desc = righe.join("\\n") || "Equipaggio da definire";
  const titolo = `${isDiurna ? "Diurna" : "Notturna"} Croce Verde${mioEqui ? ` (${mioEqui})` : ""}`;
  // UID fisso per turno+persona: così riaggiungendolo aggiorna invece di duplicare
  const who = meName ? "-" + meName.replace(/[^a-zA-Z0-9]/g, "") : "";
  const uid = `turno-${turno.id}${who}@croce-verde.vercel.app`;
  const ics = [
    "BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//TurniSquadra//IT",
    "BEGIN:VEVENT",
    `UID:${uid}`,
    `DTSTAMP:${fmt(new Date())}`,
    `DTSTART:${fmt(start)}`,
    `DTEND:${fmt(end)}`,
    `SUMMARY:${titolo}`,
    `DESCRIPTION:${desc}`,
    "LOCATION:Croce Verde APM Milano",
    "END:VEVENT", "END:VCALENDAR",
  ].join("\r\n");
  const blob = new Blob([ics], { type: "text/calendar;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `turno-${turno.id}.ics`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function downloadSheetPDF(turno, sheet, message) {
  const esc = (s) => String(s || "").replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" }[c]));
  const tipo = turno.kind === "diurna" ? "DIURNA" : "NOTTURNA";
  const titolo = `${tipo} ${esc(turno.label.toUpperCase())} ${turno.date.getFullYear()}`;

  // logo Croce Verde ricostruito in SVG (nitido, leggero, senza file esterni)
  const LOGO = `<svg viewBox="0 0 200 200" xmlns="http://www.w3.org/2000/svg" width="72" height="72">
    <defs><path id="cvtp" d="M 100,100 m -80,0 a 80,80 0 1,1 160,0"/><path id="cvbt" d="M 100,100 m 80,0 a 80,80 0 0,1 -160,0"/></defs>
    <circle cx="100" cy="100" r="98" fill="#1a9e54"/><circle cx="100" cy="100" r="74" fill="#fff"/>
    <text fill="#fff" font-size="12" font-weight="700" letter-spacing="1" font-family="Arial"><textPath href="#cvtp" startOffset="50%" text-anchor="middle">CROCE VERDE · ASSISTENZA PUBBLICA MILANESE</textPath></text>
    <text fill="#fff" font-size="12" font-weight="700" letter-spacing="1" font-family="Arial"><textPath href="#cvbt" startOffset="50%" text-anchor="middle">· VOLONTARI DAL 1899 ·</textPath></text>
    <rect x="80" y="34" width="40" height="132" fill="#1a9e54" stroke="#f0b429" stroke-width="2.5"/>
    <rect x="34" y="80" width="132" height="40" fill="#1a9e54" stroke="#f0b429" stroke-width="2.5"/>
    <path d="M 82,84 h 36 v 24 q 0,14 -18,20 q -18,-6 -18,-20 z" fill="#fff" stroke="#f0b429" stroke-width="2"/>
    <g fill="#e2231a"><rect x="95" y="88" width="10" height="30"/><rect x="86" y="97" width="28" height="10"/></g>
    <text x="60" y="66" fill="#f0b429" font-size="8" font-weight="800" font-family="Arial" transform="rotate(-33 60 66)">AMA</text>
    <text x="126" y="60" fill="#f0b429" font-size="8" font-weight="800" font-family="Arial" transform="rotate(31 126 60)">LAVORA</text>
    <text x="52" y="150" fill="#f0b429" font-size="8" font-weight="800" font-family="Arial" transform="rotate(40 52 150)">SPERA</text>
    <text x="128" y="150" fill="#f0b429" font-size="8" font-weight="800" font-family="Arial" transform="rotate(-33 128 150)">SALVA</text>
  </svg>`;

  // colori per posizione equipaggio (robusti: non dipendono dal nome)
  const CREW_COLORS = ["#1a9e54", "#0e9488", "#5b6bd0", "#7c5cf0", "#d97706", "#be185d"];

  const crewCard = (c, idx) => {
    const col = CREW_COLORS[idx % CREW_COLORS.length];
    const cell = (s) =>
      s
        ? `<td class="val ${s.ext ? "rimp" : ""}">${esc(s.name)}</td>`
        : `<td class="val empty">— scoperto —</td>`;
    const soccRows = c.soccorritori.map((s) => `<tr><td class="rl">SOCC</td>${cell(s)}</tr>`).join("");
    const avRow = c.wantAutista === false ? "" : `<tr><td class="rl">AV</td>${cell(c.autista)}</tr>`;
    const csRow = c.wantCapo === false ? "" : `<tr><td class="rl">CS</td>${cell(c.capo)}</tr>`;
    const orario = `${c.inSede ? `in sede ${esc(c.inSede)} · ` : ""}${esc(c.fascia)}`;
    return `
      <div class="card" style="border-color:${col}">
        <div class="cardhead" style="background:${col}"><span class="cn">${esc(c.name)}</span></div>
        <div class="ct">🕐 ${orario}</div>
        <table>
          ${avRow}
          ${csRow}
          ${soccRows}
        </table>
      </div>`;
  };

  // equipaggi a coppie (due per riga), colore per posizione
  const allCrews = [];
  sheet.halves.forEach((h) => h.crews.forEach((c) => allCrews.push(c)));
  let crewsHtml = "";
  for (let i = 0; i < allCrews.length; i += 2) {
    const left = crewCard(allCrews[i], i);
    const right = allCrews[i + 1] ? crewCard(allCrews[i + 1], i + 1) : "<div class='card empty'></div>";
    crewsHtml += `<div class="row2">${left}${right}</div>`;
  }

  // centralino come chip
  const centralHtml = (sheet.centralino || [])
    .map((c) => `<span class="chip">☎️ <b>${esc(c.orario || c.label)}</b> · ${c.people.map((s) => esc(s.name)).join("-")}</span>`)
    .join("");

  // cambusa
  const cambusaHtml = sheet.cambusa && sheet.cambusa.length
    ? `<div><span class="cambusa">🍕 <b>Cambusa:</b> ${sheet.cambusa.map(esc).join("-")}</span></div>`
    : "";
  const mealHtml = sheet.mealCount > 0
    ? `<div><span class="cambusa">🍽️ <b>A cena in sede:</b> ${sheet.mealCount} ${sheet.mealCount === 1 ? "persona" : "persone"}${sheet.diets && sheet.diets.length ? ` · <span style="color:#c0392b">${sheet.diets.map(esc).join(" · ")}</span>` : ""}</span></div>`
    : "";

  // note in fondo
  const assentiTutte = MOTIVI_ORDER.flatMap((k) => sheet.byReason[k]).sort((a, b) => a.localeCompare(b));
  const noteRows = [];
  if (sheet.rimpiazzi && sheet.rimpiazzi.length) noteRows.push(`<div class="nr"><b>Rimpiazzi:</b> ${sheet.rimpiazzi.map(esc).join(", ")}</div>`);
  if (sheet.permessi && sheet.permessi.length) noteRows.push(`<div><b>Permessi:</b> ${sheet.permessi.map(esc).join(", ")}</div>`);
  if (assentiTutte.length) noteRows.push(`<div><b>Assenze giustificate:</b> ${assentiTutte.map(esc).join(", ")}</div>`);
  if (sheet.esuberi && sheet.esuberi.length) noteRows.push(`<div><b>Esuberi:</b> ${sheet.esuberi.map(esc).join(", ")}</div>`);
  const noteHtml = noteRows.length ? `<div class="note">${noteRows.join("")}</div>` : "";

  const html = `<!doctype html><html lang="it"><head><meta charset="utf-8">
  <title>${titolo}</title>
  <style>
    @page { margin: 13mm; }
    * { box-sizing: border-box; font-family: 'Segoe UI', 'Helvetica Neue', Arial, sans-serif; }
    body { color:#1c2b22; margin:0; }
    .top { display:flex; align-items:center; gap:16px; padding-bottom:12px; border-bottom:3px solid #1a9e54; margin-bottom:16px; }
    .top .tt { flex:1; }
    .top .b { display:inline-block; background:#1a9e54; color:#fff; font-size:10px; letter-spacing:2px; padding:3px 12px; border-radius:20px; text-transform:uppercase; margin-bottom:6px; }
    .top h1 { font-size:22px; margin:0; color:#15833f; letter-spacing:.3px; }
    .top .sm { font-size:11px; color:#8a9a90; margin-top:3px; }
    .row2 { display:flex; gap:14px; margin-bottom:14px; page-break-inside:avoid; }
    .card { flex:1; border:2px solid; border-radius:14px; overflow:hidden; }
    .card.empty { border:none; }
    .cardhead { color:#fff; padding:8px 14px; }
    .cn { font-weight:800; font-size:15px; letter-spacing:.5px; }
    .ct { font-size:11px; color:#66756b; padding:6px 14px 2px; }
    table { width:100%; border-collapse:collapse; }
    td { padding:6px 14px; font-size:13px; }
    td.rl { width:54px; color:#99a4ad; font-weight:800; font-size:10.5px; }
    td.val { font-weight:600; }
    td.rimp { color:#e2574c; }
    td.empty { color:#e2574c; font-weight:500; }
    tr:not(:last-child) td { border-bottom:1px solid #f0f3f1; }
    .sect { margin:16px 0 8px; font-weight:800; color:#15833f; font-size:13px; }
    .chip { display:inline-block; background:#eef8f1; border:1px solid #cfe8d9; border-radius:20px; padding:5px 12px; font-size:12px; margin:0 6px 6px 0; }
    .cambusa { display:inline-block; margin:12px 0; font-size:14px; background:#fdf6e3; padding:10px 14px; border-radius:12px; }
    .note { margin-top:14px; font-size:12px; line-height:1.7; background:#f7faf8; padding:12px 16px; border-radius:12px; }
    .note .nr { color:#e2574c; }
    .msg { margin-top:14px; padding:12px 14px; background:#eef8f1; border-left:4px solid #1fae5a; font-style:italic; font-size:13.5px; border-radius:8px; }
    .foot { margin-top:18px; font-size:10px; color:#9aa7b3; text-align:center; }
    .f3badge { background:#efeafc; border:1px solid #d6c9f5; border-radius:10px; padding:9px 14px; font-size:12.5px; margin-bottom:14px; }
  </style></head><body>
    <div class="top">${LOGO}<div class="tt"><div class="b">Croce Verde · Milano</div><h1>${titolo}</h1><div class="sm">Foglio equipaggi</div></div></div>
    ${sheet.f3active ? `<div class="f3badge">🌗 <b>Notte divisa F3 / D3</b> — chi fa F3 stacca alle 3, chi fa D3 entra dopo le 3${sheet.d3names && sheet.d3names.length ? `. D3: ${sheet.d3names.map(esc).join(", ")}` : ""}</div>` : ""}
    ${crewsHtml}
    ${centralHtml ? `<div class="sect">☎️ Centralino</div>${centralHtml}` : ""}
    ${cambusaHtml}
    ${mealHtml}
    ${noteHtml}
    ${sheet.capoNote && sheet.capoNote.trim() ? `<div class="msg" style="border-left-color:#f0a830;background:#fdf6e3">📝 ${esc(sheet.capoNote)}</div>` : ""}
    ${message && message.trim() ? `<div class="msg">${esc(message)}</div>` : ""}
    <div class="foot">Generato da Turni Squadra · Croceverde APM · ${new Date().toLocaleDateString("it-IT")}</div>
  </body></html>`;

  const w = window.open("", "_blank");
  if (!w) { alert("Abilita i popup per scaricare il PDF, oppure usa Stampa → Salva come PDF."); return; }
  w.document.write(html);
  w.document.close();
  w.focus();
  setTimeout(() => { w.print(); }, 350);
}

/* ---------- helpers eleggibilità ---------- */
function eligibleFor(person, turnoId, half, availability) {
  const a = availability[turnoId]?.[person.id];
  if (!a) return false;
  const v = half === "pre" ? a.pre : a.post;
  return v === "ENTRAMBE"; // solo chi è realmente disponibile in quella metà
}
function canRole(person, role) {
  // gli allievi possono stare SOLO al centralino, mai negli equipaggi
  if (person.roles.includes("allievo")) return false;
  if (role === "autista") return person.roles.includes("autista");
  if (role === "capo") return person.roles.includes("capo");
  // soccorritore semplice: chi NON è autista né capo, oppure forzato
  return true;
}

/* ---------- auto-assegnazione greedy ---------- */
function autoAssign(turni, allPeople, availability, crewsFor) {
  const people = allPeople.filter((p) => !p.permesso);
  // conteggi per bilanciare carico
  const load = {};
  people.forEach((p) => (load[p.id] = 0));
  const result = {};

  for (const t of turni) {
    result[t.id] = { pre: [], post: [] };
    for (const half of ["pre", "post"]) {
      const nCrews = crewsFor(t.id, half);
      const used = new Set();
      const crews = [];
      for (let c = 0; c < nCrews; c++) {
        const crew = { autista: null, capo: null, soccorritori: [] };
        const avail = people.filter(
          (p) => eligibleFor(p, t.id, half, availability) && !used.has(p.id)
        );
        const pick = (pred) => {
          const cands = avail
            .filter((p) => !used.has(p.id) && pred(p))
            .sort((a, b) => load[a.id] - load[b.id]);
          if (cands.length) {
            const chosen = cands[0];
            used.add(chosen.id);
            load[chosen.id]++;
            return chosen.id;
          }
          return null;
        };
        crew.autista = pick((p) => p.roles.includes("autista") && !p.roles.includes("allievo"));
        crew.capo = pick((p) => p.roles.includes("capo") && !p.roles.includes("allievo"));
        // due soccorritori: preferisci chi NON è autista/capo; mai allievi
        let s1 = pick((p) => !p.roles.includes("allievo") && !p.roles.includes("autista") && !p.roles.includes("capo"));
        if (!s1) s1 = pick((p) => !p.roles.includes("allievo"));
        let s2 = pick((p) => !p.roles.includes("allievo") && !p.roles.includes("autista") && !p.roles.includes("capo"));
        if (!s2) s2 = pick((p) => !p.roles.includes("allievo"));
        crew.soccorritori = [s1, s2].filter(Boolean);
        crews.push(crew);
      }
      result[t.id][half] = crews;
    }
  }
  return result;
}

/* ---------- auto cambusa con vincolo distanza ---------- */
/* ---------- statistiche "giro cambusa" ----------
   Dato l'elenco turni in ordine cronologico e le assegnazioni cambusa,
   calcola per ogni persona: quante volte ha portato (count) e a quanti
   turni fa risale l'ultima volta rispetto a un turno target (lastGap).
   Usato sia per proporre chi tocca, sia per avvisare se scegli chi l'ha
   portata da poco. Conta TUTTI i turni allo stesso modo. */
const GALLEY_RECENT = 3; // "da poco" = portata negli ultimi 3 turni

function galleyOrder(turni) {
  return [...turni].sort((a, b) => a.date - b.date);
}
function galleyCounts(turni, galley) {
  const order = galleyOrder(turni);
  const count = {};
  const lastIdx = {};
  const idxById = {}; // turnoId -> indice nell'ordine (per il "gap recente")
  order.forEach((t, idx) => { idxById[t.id] = idx; });

  // Conta OGNI voce cambusa una sola volta. Le chiavi possono essere:
  //  - un turnoId reale ("2026-05-05" o "2026-06-14:diurna")
  //  - una voce storica "histgalley:cognome:data:n" (solo se un turno non è nella lista)
  // Per evitare doppi conteggi: se una data ha già un turno reale con cambusa, ignoro l'eventuale histgalley della stessa data.
  const datesWithRealGalley = new Set();
  Object.keys(galley || {}).forEach((key) => {
    if (key.startsWith("histgalley:")) return;
    const d = key.endsWith(":diurna") ? key.slice(0, -":diurna".length) : key;
    if ((galley[key] || []).some(Boolean)) datesWithRealGalley.add(d);
  });

  Object.entries(galley || {}).forEach(([key, ids]) => {
    if (!key.startsWith("histgalley:")) return;
    const parts = key.split(":"); // histgalley : cognome : data : n
    const d = parts[2];
    if (datesWithRealGalley.has(d)) return; // già contata dal turno reale
    (ids || []).forEach((id) => { if (id) count[id] = (count[id] || 0) + 1; });
  });

  // turni reali (in ordine): contano e aggiornano il "gap"
  Object.entries(galley || {}).forEach(([key, ids]) => {
    if (key.startsWith("histgalley:")) return;
    (ids || []).forEach((id) => {
      if (!id) return;
      count[id] = (count[id] || 0) + 1;
      if (idxById[key] !== undefined) lastIdx[id] = idxById[key];
    });
  });
  return { order, count, lastIdx };
}
// da quanti turni una persona non porta la cambusa, rispetto al turno target
function galleyGapForPerson(turni, galley, turnoId, personId) {
  const { order, lastIdx } = galleyCounts(turni, galley);
  const targetIdx = order.findIndex((t) => t.id === turnoId);
  if (lastIdx[personId] === undefined) return Infinity; // mai portata
  return targetIdx - lastIdx[personId];
}

// ultima volta VERA che una persona ha portato la cambusa, guardando solo i turni PRECEDENTI
// a quello corrente. Ritorna { mai, turniFa, data } dove data è un Date.
function galleyLastInfo(turni, galley, turnoId, personId) {
  const order = galleyOrder(turni);
  const targetIdx = order.findIndex((t) => t.id === turnoId);
  const limite = targetIdx < 0 ? order.length : targetIdx; // conto solo i turni prima
  // scorro all'indietro dal turno prima di quello corrente
  for (let i = limite - 1; i >= 0; i--) {
    const t = order[i];
    const ids = galley[t.id] || [];
    if (ids.includes(personId)) {
      return { mai: false, turniFa: limite - i, data: t.date };
    }
  }
  // non trovata nei turni generati: controllo lo storico (histgalley)
  let ultimaData = null;
  Object.entries(galley || {}).forEach(([key, ids]) => {
    if (!key.startsWith("histgalley:")) return;
    if (!(ids || []).includes(personId)) return;
    const parts = key.split(":"); // histgalley:cognome:data:n
    const d = parseISO(parts[2]);
    if (!ultimaData || d > ultimaData) ultimaData = d;
  });
  if (ultimaData) return { mai: false, turniFa: null, data: ultimaData };
  return { mai: true, turniFa: null, data: null };
}

/* ===========================================================================
   HOTNESS — quanto una persona è "calda" per un posto scomodo (cambusa, centralino, D3)
   Alta (verde) = non lo fa da tanto o mai → tocca a lei. Bassa (rosso) = l'ha fatto da poco.
   Conta TUTTI i turni in ordine cronologico, storico incluso.
   =========================================================================== */

// estrae gli id delle persone che hanno svolto una certa attività in un turno
function extractCentralino(a) {
  const c = a?.centralino;
  if (!c) return [];
  if (Array.isArray(c)) return c.filter(Boolean);
  return [...(c.pre?.people || []), ...(c.post?.people || [])].filter(Boolean);
}
// normalizza f3d3: gestisce sia il vecchio formato stringa ("F3","F3/D3") sia il nuovo oggetto {active, d3ids}
function normF3D3(a) {
  const f = a?.f3d3;
  if (!f) return { active: false, d3ids: [] };
  if (typeof f === "string") {
    if (f.includes("D3")) {
      const crew2 = a?.post?.[1];
      const d3ids = crew2 ? [crew2.autista, crew2.capo, ...(crew2.soccorritori || [])].filter(Boolean) : [];
      return { active: true, d3ids };
    }
    if (f.includes("F3")) return { active: true, d3ids: [] };
    return { active: false, d3ids: [] };
  }
  return { active: !!f.active, d3ids: f.d3ids || [] };
}
// D3 = le persone indicate come D3 (chi entra dopo le 3)
function extractD3(a) {
  const f = normF3D3(a);
  return f.active ? (f.d3ids || []) : [];
}
function extractGalleyFromAssign(a) { return []; } // la cambusa sta nel galley, gestita a parte

// conteggio generico su tutti i turni (storico + generati) per un estrattore su assignments
function activityCounts(turni, assignments, extractor) {
  const order = galleyOrder(turni);
  const count = {}; const lastIdx = {};
  order.forEach((t, idx) => {
    extractor(assignments[t.id]).forEach((id) => {
      count[id] = (count[id] || 0) + 1;
      lastIdx[id] = idx;
    });
  });
  return { order, count, lastIdx };
}

// conteggio di un'attività negli ULTIMI mesi su TUTTI i turni salvati (storico incluso),
// ricavando la data dall'id del turno. Serve a mostrare un totale recente coerente.
function activityCountsRecent(assignments, extractor, months = 3) {
  const limit = new Date();
  limit.setMonth(limit.getMonth() - months);
  limit.setHours(0, 0, 0, 0);
  // ordino i turni per data (dall'id)
  const entries = Object.keys(assignments || {})
    .map((id) => ({ id, date: parseISO(id.endsWith(":diurna") ? id.slice(0, -":diurna".length) : id) }))
    .filter((e) => e.date >= limit)
    .sort((a, b) => a.date - b.date);
  const order = entries.map((e) => ({ id: e.id, date: e.date }));
  const count = {}; const lastIdx = {};
  order.forEach((t, idx) => {
    extractor(assignments[t.id]).forEach((id) => {
      count[id] = (count[id] || 0) + 1;
      lastIdx[id] = idx;
    });
  });
  return { order, count, lastIdx };
}

// hotness 0..1 per una persona: 1 = mai fatto (caldissimo), scende se l'ha fatto di recente
function hotnessFrom(order, lastIdx, count, turnoId, personId) {
  const targetIdx = order.findIndex((t) => t.id === turnoId);
  const li = lastIdx[personId];
  if (li === undefined) return 1; // mai fatto → massimo
  const gap = Math.max(0, (targetIdx < 0 ? order.length : targetIdx) - li);
  // gap 0 (appena fatto) → ~0 ; gap grande → verso 1. Saturazione a ~6 turni.
  return Math.min(1, gap / 6);
}

// colore da hotness: verde (caldo) → giallo → rosso (freddo)
function hotColor(h) {
  if (h >= 0.66) return "#1fae5a";      // verde: tocca a lui
  if (h >= 0.33) return "#f0a830";      // giallo: intermedio
  return "#e2574c";                      // rosso: l'ha fatto da poco
}
function hotLabel(h, count) {
  const c = count || 0;
  if (h >= 0.99 && c === 0) return "mai fatto";
  if (h >= 0.66) return "tocca a lui/lei";
  if (h >= 0.33) return "intermedio";
  return "fatto da poco";
}

// pallino + barra colorata che indica la hotness (verde=tocca a lui, rosso=fatto da poco)
function HotDot({ h, count, title }) {
  const color = hotColor(h);
  return (
    <span title={title || `${hotLabel(h, count)}${count != null ? ` · fatto ${count}×` : ""}`}
      style={{ display: "inline-flex", alignItems: "center", gap: 5 }}>
      <span style={{ width: 9, height: 9, borderRadius: "50%", background: color, flexShrink: 0, boxShadow: `0 0 5px ${color}66` }} />
      <span style={{ display: "inline-block", width: 34, height: 5, borderRadius: 3, background: "var(--panel-2)", overflow: "hidden" }}>
        <span style={{ display: "block", height: "100%", width: `${Math.round(h * 100)}%`, background: color }} />
      </span>
      {count != null && <span style={{ fontSize: 10, color: "var(--ink-soft)" }}>{count}×</span>}
    </span>
  );
}

function autoGalley(turni, people, availability, existing) {
  const order = galleyOrder(turni);
  const lastIndex = {}; // personId -> ultimo indice turno in cui ha portato
  const count = {};     // personId -> volte totali
  const out = {};
  order.forEach((t, idx) => {
    const present = people.filter((p) => {
      if (p.permesso) return false;
      const a = availability[t.id]?.[p.id];
      return a && (a.pre === "ENTRAMBE" || a.post === "ENTRAMBE");
    });
    // ordina per: chi è più indietro nel giro (gap grande), poi chi ha portato meno volte
    const ranked = present
      .map((p) => ({
        id: p.id,
        gap: lastIndex[p.id] === undefined ? 999 : idx - lastIndex[p.id],
        count: count[p.id] || 0,
      }))
      .sort((a, b) => b.gap - a.gap || a.count - b.count);
    const chosen = ranked.slice(0, 2).map((r) => r.id);
    chosen.forEach((id) => { lastIndex[id] = idx; count[id] = (count[id] || 0) + 1; });
    out[t.id] = chosen;
  });
  return out;
}

/* ---------- vista turni caposquadra ---------- */
/* ---------- modale: crea un turno manuale scegliendo data e tipo ---------- */
function NuovoTurnoModal({ onClose, onCreate, esistenti }) {
  const oggi = new Date();
  const [mese, setMese] = useState(new Date(oggi.getFullYear(), oggi.getMonth(), 1));
  const [sel, setSel] = useState(null); // data scelta (Date)
  const [kind, setKind] = useState("notte");

  const primoGiorno = new Date(mese.getFullYear(), mese.getMonth(), 1);
  const giorniNelMese = new Date(mese.getFullYear(), mese.getMonth() + 1, 0).getDate();
  const offset = (primoGiorno.getDay() + 6) % 7; // lun=0
  const celle = [];
  for (let i = 0; i < offset; i++) celle.push(null);
  for (let g = 1; g <= giorniNelMese; g++) celle.push(new Date(mese.getFullYear(), mese.getMonth(), g));

  const selISO = sel ? toISO(sel) : null;
  const idSeScelgo = selISO ? (kind === "diurna" ? `${selISO}:diurna` : selISO) : null;
  const giaEsiste = idSeScelgo && esistenti.includes(idSeScelgo);

  return (
    <div style={S.modalOverlay} onClick={onClose}>
      <div style={S.modalBox} onClick={(e) => e.stopPropagation()}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 12 }}>
          <h3 style={{ margin: 0, fontSize: 18, color: "var(--ink)" }}>➕ Nuovo turno</h3>
          <button className="tap" style={S.modalClose} onClick={onClose}>✕</button>
        </div>
        <p style={{ ...S.helper, marginTop: 0 }}>Scegli il giorno (es. una festività infrasettimanale) e se è notturna o diurna.</p>

        {/* navigazione mese */}
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 8 }}>
          <button className="tap" style={S.calNav} onClick={() => setMese(new Date(mese.getFullYear(), mese.getMonth() - 1, 1))}>‹</button>
          <b style={{ textTransform: "capitalize" }}>{mese.toLocaleDateString("it-IT", { month: "long", year: "numeric" })}</b>
          <button className="tap" style={S.calNav} onClick={() => setMese(new Date(mese.getFullYear(), mese.getMonth() + 1, 1))}>›</button>
        </div>
        {/* intestazione giorni */}
        <div style={S.calGrid}>
          {["L", "M", "M", "G", "V", "S", "D"].map((d, i) => (
            <div key={i} style={{ textAlign: "center", fontSize: 11, color: "var(--ink-soft)", fontWeight: 700 }}>{d}</div>
          ))}
          {celle.map((d, i) => {
            if (!d) return <div key={i} />;
            const isSel = sel && toISO(sel) === toISO(d);
            return (
              <button key={i} className="tap"
                style={{ ...S.calDay, ...(isSel ? S.calDaySel : {}) }}
                onClick={() => setSel(d)}>{d.getDate()}</button>
            );
          })}
        </div>

        {/* tipo turno */}
        <div style={{ display: "flex", gap: 8, marginTop: 14 }}>
          <button className="tap" style={{ ...S.typeBtn, ...(kind === "notte" ? S.typeBtnOn : {}) }} onClick={() => setKind("notte")}>🌙 Notturna</button>
          <button className="tap" style={{ ...S.typeBtn, ...(kind === "diurna" ? S.typeBtnOn : {}) }} onClick={() => setKind("diurna")}>🌅 Diurna</button>
        </div>

        {giaEsiste && <p style={{ color: "var(--c-absent)", fontSize: 13, marginTop: 10 }}>⚠️ Esiste già un turno di quel tipo in questa data.</p>}

        <button className="tap"
          style={{ ...S.primaryBtn, width: "100%", marginTop: 16, opacity: (!sel || giaEsiste) ? 0.5 : 1 }}
          disabled={!sel || giaEsiste}
          onClick={() => sel && !giaEsiste && onCreate(toISO(sel), kind)}>
          Crea il turno
        </button>
      </div>
    </div>
  );
}

function TurniCapo({ turni, people, availability, assignments, saveAssign, galley, saveGalley, config, saveConfig, crewsFor, alerts, saveAlerts, published, savePublished, addManualTurno, removeManualTurno }) {
  const [showNuovo, setShowNuovo] = useState(false);
  const [open, setOpen] = useState(turni[0]?.id);
  const pById = useMemo(() => Object.fromEntries(people.map((p) => [p.id, p])), [people]);

  // proposta automatica SOLO per un turno, senza toccare gli altri
  const runAutoOne = (turnoId) => {
    const t = turni.find((x) => x.id === turnoId);
    if (!t) return;
    // avviso se quel turno ha già qualcuno assegnato (per non sovrascrivere senza volerlo)
    const a = assignments[turnoId];
    const hasData = a && ["pre", "post"].some((half) => (a[half] || []).some((c) => c && (c.autista || c.capo || (c.soccorritori || []).some(Boolean))));
    if (hasData && !window.confirm("Questo turno ha già degli equipaggi compilati. La proposta automatica li sovrascrive (solo per questo turno). Procedere?")) return;
    // calcolo la proposta solo per questo turno e la innesto, lasciando intatti gli altri
    const oneAssign = autoAssign([t], people, availability, crewsFor);
    // la cambusa la calcolo sul giro completo (per rispettare la rotazione) ma applico solo questo turno
    const fullGalley = autoGalley(turni, people, availability, galley);
    saveAssign({ ...assignments, [turnoId]: oneAssign[turnoId] });
    saveGalley({ ...galley, [turnoId]: fullGalley[turnoId] });
  };

  const setCrews = (turnoId, half, n) => {
    const v = Math.max(0, Math.min(6, n));
    const next = JSON.parse(JSON.stringify(config));
    if (!next[turnoId]) next[turnoId] = {};
    next[turnoId][half] = v;
    saveConfig(next);
  };

  const toggleAlert = (turnoId) => {
    const next = JSON.parse(JSON.stringify(alerts));
    const cur = next[turnoId] || { active: false, resolved: {} };
    cur.active = !cur.active;
    next[turnoId] = cur;
    saveAlerts(next);
    if (cur.active) {
      const t = turni.find((x) => x.id === turnoId);
      const msg = t
        ? `🔴 SERVE UN RIMPIAZZO — turno ${t.label}\nSiamo scoperti: chi è assente cerchi un sostituto. Aggiornate le disponibilità sull'app. Grazie!`
        : "🔴 Serve un rimpiazzo per un turno scoperto. Controllate l'app.";
      shareWhatsApp(msg);
    }
  };

  return (
    <>
      <div style={S.toolbar}>
        <div>
          <h2 style={{ ...S.h2, margin: 0 }}>Turni & equipaggi</h2>
          <p style={{ ...S.helper, margin: "2px 0 0" }}>Imposta quanti equipaggi servono per ogni metà (default {EQUIPAGGI_PER_META}+{EQUIPAGGI_PER_META}). Ogni equipaggio è autista + capo + 2 soccorritori. La proposta automatica è dentro ogni turno, così non tocca gli altri.</p>
        </div>
        <button className="tap" style={S.primaryBtn} onClick={() => setShowNuovo(true)}>➕ Nuovo turno</button>
      </div>

      {showNuovo && (
        <NuovoTurnoModal
          onClose={() => setShowNuovo(false)}
          onCreate={(dateISO, kind) => { addManualTurno(dateISO, kind); setShowNuovo(false); setOpen(kind === "diurna" ? `${dateISO}:diurna` : dateISO); }}
          esistenti={turni.map((t) => t.id)}
        />
      )}

      <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
        {turni.filter((t) => stillActive(t)).map((t) => {
          const isOpen = open === t.id;
          const a = assignments[t.id];
          const stats = coverageStats(t, a, crewsFor);
          const al = alerts[t.id];
          const subsFound = al ? Object.entries(al.resolved || {}).filter(([, r]) => r.sub && r.sub.trim()) : [];
          return (
            <div key={t.id} className="card-h" style={S.accordion}>
              <button style={S.accHead} onClick={() => setOpen(isOpen ? null : t.id)}>
                <div style={{ display: "flex", alignItems: "center", gap: 14, flexWrap: "wrap" }}>
                  <span style={S.accDate}>{t.kind === "diurna" ? "☀️ " : ""}{t.label}</span>
                  {t.kind === "diurna" && <span style={S.diurnaTag}>diurna · da {t.parentLabel}</span>}
                  <CoverageBadge stats={stats} />
                  {al?.active && <span style={S.alertTag}>🔴 rimpiazzo richiesto</span>}
                </div>
                <span style={{ color: "var(--ink-soft)", fontSize: 13 }}>
                  presenti: {presentCount(t, availability)} · {isOpen ? "▲" : "▼"}
                </span>
              </button>
              {isOpen && (
                <div style={S.accBody}>
                  {t.kind === "notte" && t.diurnaWE && (
                    <div style={S.weNoteCapo}>
                      ☀️ Con questo turno c'è anche la <b>diurna di {t.diurnaLabel}</b> (lo trovi come turno separato qui in elenco).
                    </div>
                  )}

                  <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center", marginBottom: 14 }}>
                    <button className="tap" style={S.primaryBtn} onClick={() => runAutoOne(t.id)}>⚡ Proposta automatica per questo turno</button>
                    {t.manuale && (
                      <button className="tap" style={S.dangerBtn}
                        onClick={() => { if (window.confirm("Cancellare questo turno creato a mano e tutti i suoi dati? L'azione non si annulla.")) removeManualTurno(t.id); }}>
                        🗑️ Cancella turno
                      </button>
                    )}
                    {t.manuale && <span style={S.manualTag}>turno creato a mano</span>}
                  </div>
                  <p style={{ ...S.helper, margin: "-8px 0 14px" }}>La proposta automatica riempie gli equipaggi e la cambusa solo di questo turno. Non tocca gli altri.</p>

                  {HALF_KEYS.map((half) => {
                    const nCrews = crewsFor(t.id, half);
                    const hl = `${halfIcon(t, half)} ${halfLabel(t, half)}`;
                    return (
                      <div key={half} style={{ marginBottom: 18 }}>
                        <div style={S.halfTitleRow}>
                          <div style={S.halfTitle}>{hl}</div>
                          <div style={S.stepper}>
                            <span style={{ fontSize: 12, color: "var(--ink-soft)" }}>equipaggi</span>
                            <button style={S.stepBtn} onClick={() => setCrews(t.id, half, nCrews - 1)}>−</button>
                            <span style={S.stepVal}>{nCrews}</span>
                            <button style={S.stepBtn} onClick={() => setCrews(t.id, half, nCrews + 1)}>+</button>
                          </div>
                        </div>
                        {nCrews === 0 ? (
                          <div style={S.helper}>Nessun equipaggio richiesto.</div>
                        ) : (
                          <div style={S.crewGrid}>
                            {Array.from({ length: nCrews }).map((_, ci) => (
                              <CrewEditor
                                key={ci}
                                turno={t}
                                half={half}
                                crewIndex={ci}
                                crew={a?.[half]?.[ci]}
                                people={people}
                                pById={pById}
                                availability={availability}
                                assignments={assignments}
                                saveAssign={saveAssign}
                                alerts={alerts}
                              />
                            ))}
                          </div>
                        )}
                      </div>
                    );
                  })}

                  <CentralinoEditor
                    turno={t}
                    turni={turni}
                    people={people}
                    pById={pById}
                    availability={availability}
                    assignments={assignments}
                    saveAssign={saveAssign}
                  />

                  <AbsentDetails turno={t} people={people} availability={availability} />

                  <F3D3Toggle turno={t} turni={turni} assignments={assignments} saveAssign={saveAssign} pById={pById} />

                  <CapoNoteEditor turno={t} assignments={assignments} saveAssign={saveAssign} />

                  <div style={S.alertControlRow}>
                    <button
                      style={{ ...S.alertBtn, ...(al?.active ? S.alertBtnOn : {}) }}
                      onClick={() => toggleAlert(t.id)}
                    >
                      {al?.active ? "✓ Avviso rimpiazzo attivo — annulla" : "💬 Avvisa \"cerca rimpiazzo!\" su WhatsApp"}
                    </button>
                    {al?.active && (
                      <span style={S.helper}>
                        Chi è assente su questo turno vedrà l'avviso aprendo l'app.
                      </span>
                    )}
                  </div>

                  {al?.active && subsFound.length > 0 && (
                    <div style={S.subsRecap}>
                      <div style={{ fontWeight: 700, marginBottom: 8, fontSize: 14 }}>Rimpiazzi trovati dai compagni</div>
                      {subsFound.map(([pid, r]) => (
                        <div key={pid} style={S.subRow}>
                          <span style={{ color: "var(--ink-soft)" }}>{pById[pid]?.name || pid}:</span>
                          <b>{r.sub}</b>
                          <span style={S.extTag}>{RUOLI[r.role] || r.role}{r.squad ? ` · ${r.squad}` : ""}</span>
                        </div>
                      ))}
                    </div>
                  )}

                  <GalleyEditor
                    turno={t}
                    turni={turni}
                    people={people}
                    pById={pById}
                    availability={availability}
                    assignments={assignments}
                    galley={galley}
                    saveGalley={saveGalley}
                  />

                  <PublishBlock
                    turno={t}
                    people={people}
                    pById={pById}
                    availability={availability}
                    assignments={assignments}
                    crewsFor={crewsFor}
                    galley={galley}
                    published={published}
                    savePublished={savePublished}
                    alerts={alerts}
                  />
                </div>
              )}
            </div>
          );
        })}
      </div>
    </>
  );
}

/* ---------- blocco pubblicazione + PDF ---------- */
function PublishBlock({ turno, people, pById, availability, assignments, crewsFor, galley, published, savePublished, alerts }) {
  const pub = published[turno.id];
  const [msg, setMsg] = useState(pub?.message || "");
  const sheet = useMemo(
    () => buildSheet(turno, people, assignments, availability, crewsFor, pById, alerts),
    [turno, people, assignments, availability, crewsFor, pById, alerts]
  );
  // nomi cambusa per questo turno
  const cambusa = useMemo(
    () => (galley[turno.id] || []).map((id) => pById[id]?.name).filter(Boolean),
    [galley, turno.id, pById]
  );
  const sheetFull = { ...sheet, cambusa };

  const buildTextSummary = () => {
    const lines = [`📋 EQUIPAGGI — ${turno.label} ${turno.date.getFullYear()}`, ""];
    sheet.halves.forEach((h) => {
      if (!h.crews.length) return;
      lines.push(`${halfIcon(turno, h.key)} ${h.label}`);
      h.crews.forEach((c) => {
        const orario = `${c.inSede ? `in sede ${c.inSede}, ` : ""}${c.fascia}`;
        lines.push(`  ${c.name} (${orario}):`);
        const line = (role, s) => lines.push(`   • ${role}: ${s ? s.name + (s.ext ? " (rimpiazzo)" : "") : "— scoperto —"}`);
        if (c.wantAutista !== false) line("Autista", c.autista);
        if (c.wantCapo !== false) line("Capo", c.capo);
        c.soccorritori.forEach((s, i) => line(c.soccorritori.length === 1 ? "Soccorritore" : `Soccorritore ${i + 1}`, s));
      });
      lines.push("");
    });
    if (sheet.centralino && sheet.centralino.length) {
      sheet.centralino.forEach((c) => {
        lines.push(`☎️ Centralino ${c.label}${c.orario ? ` ${c.orario}` : ""}: ${c.people.map((s) => s.name).join(", ")}`);
      });
      lines.push("");
    }
    if (cambusa.length) { lines.push(`🍝 Cambusa: ${cambusa.join(", ")}`); lines.push(""); }
    if (sheet.mealCount > 0) {
      lines.push(`🍽️ A cena in sede: ${sheet.mealCount}`);
      if (sheet.diets && sheet.diets.length) lines.push(`  Diete: ${sheet.diets.join("; ")}`);
      lines.push("");
    }
    const anyAbsent = MOTIVI_ORDER.some((k) => sheet.byReason[k].length);
    if (anyAbsent) {
      lines.push("Assenti:");
      MOTIVI_ORDER.forEach((k) => {
        if (sheet.byReason[k].length) lines.push(`  ${MOTIVI[k].label}: ${sheet.byReason[k].join(", ")}`);
      });
      lines.push("");
    }
    if (sheet.permessi && sheet.permessi.length) { lines.push(`Permessi: ${sheet.permessi.join(", ")}`); }
    if (sheet.esuberi && sheet.esuberi.length) { lines.push(`Esuberi: ${sheet.esuberi.join(", ")}`); }
    if (msg && msg.trim()) { lines.push(""); lines.push(msg.trim()); }
    return lines.join("\n");
  };

  const publish = () => {
    const already = !!published[turno.id];           // era già pubblicato prima?
    const next = {
      ...published,
      [turno.id]: { at: new Date().toISOString(), message: msg, republished: already },
    };
    savePublished(next);
    shareWhatsApp(buildTextSummary());
  };
  const unpublish = () => {
    const next = { ...published };
    delete next[turno.id];
    savePublished(next);
  };

  return (
    <div style={S.publishBox}>
      <div style={S.publishTitle}>📋 Foglio del turno</div>
      <p style={{ ...S.helper, margin: "0 0 10px" }}>
        Quando gli equipaggi sono pronti, scrivi una frase di chiusura (facoltativa) e pubblica: i compagni la vedranno in app. Puoi anche scaricare il PDF.
      </p>
      <textarea
        style={S.publishMsg}
        rows={2}
        placeholder="Frase di chiusura (es. «Grazie a tutti, buon turno e occhi aperti!»)"
        value={msg}
        onChange={(e) => setMsg(e.target.value)}
      />
      <div style={{ display: "flex", gap: 10, flexWrap: "wrap", marginTop: 10 }}>
        {pub ? (
          <>
            <button className="tap" style={S.primaryBtn} onClick={publish}>Aggiorna pubblicazione</button>
            <button style={S.ghostBtn} onClick={unpublish}>Ritira</button>
          </>
        ) : (
          <button className="tap" style={S.primaryBtn} onClick={publish}>✅ Pubblica e invia su WhatsApp</button>
        )}
        <button style={S.ghostBtn} onClick={() => downloadSheetPDF(turno, sheetFull, msg)}>⬇️ Scarica PDF</button>
      </div>
      {pub && (
        <div style={{ marginTop: 6, fontSize: 12, color: "var(--c-both)" }}>
          ✓ Pubblicato — visibile ai compagni in app.
        </div>
      )}
      {sheet.notResponded.length > 0 && (
        <div style={S.noResp}>
          ⚠️ Non hanno ancora risposto (esclusi dal foglio): <b>{sheet.notResponded.join(", ")}</b>
        </div>
      )}
    </div>
  );
}

function presentCount(t, availability) {
  const av = availability[t.id] || {};
  return Object.values(av).filter((a) => a.pre === "ENTRAMBE" || a.post === "ENTRAMBE").length;
}
function coverageStats(t, a, crewsFor) {
  let filled = 0;
  let total = 0;
  for (const half of ["pre", "post"]) {
    const nCrews = crewsFor(t.id, half);
    const crews = a?.[half] || [];
    for (let i = 0; i < nCrews; i++) {
      const c = crews[i];
      const shape = crewShape(c);
      total += (shape.wantAutista ? 1 : 0) + (shape.wantCapo ? 1 : 0) + shape.nSocc;
      if (c) {
        if (shape.wantAutista && c.autista) filled++;
        if (shape.wantCapo && c.capo) filled++;
        filled += (c.soccorritori || []).filter(Boolean).slice(0, shape.nSocc).length;
      }
    }
  }
  return { filled, total };
}
function CoverageBadge({ stats }) {
  const pct = stats.total ? stats.filled / stats.total : 0;
  const color = pct >= 1 ? "var(--c-both)" : pct >= 0.5 ? "var(--c-post)" : "var(--c-absent)";
  return (
    <span style={{ ...S.badge, borderColor: color, color }}>
      {stats.filled}/{stats.total} posti
    </span>
  );
}

/* ---------- editor singolo equipaggio ---------- */
function CrewEditor({ turno, half, crewIndex, crew, people, pById, availability, assignments, saveAssign, alerts }) {
  const c = crew || { autista: null, capo: null, soccorritori: [], size: 4 };
  const shape = crewShape(c);
  const wantAutista = shape.wantAutista;
  const wantCapo = shape.wantCapo;
  const nSocc = shape.nSocc; // 0..3 soccorritori

  // rimpiazzi segnalati dagli assenti per QUESTO turno (nome, squadra, ruolo, chi l'ha proposto)
  const subsSuggeriti = useMemo(() => {
    const resolved = alerts?.[turno.id]?.resolved || {};
    return Object.entries(resolved)
      .filter(([, r]) => r.sub && r.sub.trim())
      .map(([pid, r]) => ({ name: r.sub.trim(), squad: (r.squad || "").trim(), role: r.role || "soccorritore", from: pById[pid]?.name || "" }));
  }, [alerts, turno.id, pById]);

  const setSlot = (role, idx, value) => {
    const next = JSON.parse(JSON.stringify(assignments));
    if (!next[turno.id]) next[turno.id] = { pre: [], post: [] };
    if (!next[turno.id][half]) next[turno.id][half] = [];
    while (next[turno.id][half].length <= crewIndex)
      next[turno.id][half].push({ autista: null, capo: null, soccorritori: [], size: 4 });
    const target = next[turno.id][half][crewIndex];
    if (role === "soccorritori") {
      target.soccorritori = target.soccorritori || [];
      target.soccorritori[idx] = value || null;
      target.soccorritori = target.soccorritori.filter((x, i) => i < 3);
    } else {
      target[role] = value || null;
    }
    saveAssign(next);
  };

  // scrive la "forma" dell'equipaggio (autista sì/no, capo sì/no, n. soccorritori 0..3).
  // Passa sempre al nuovo formato (wantAutista/wantCapo/nSocc) e pulisce gli slot disattivati.
  const applyShape = (next) => {
    const nextShape = { wantAutista, wantCapo, nSocc, ...next };
    nextShape.nSocc = Math.max(0, Math.min(3, nextShape.nSocc));
    const data = JSON.parse(JSON.stringify(assignments));
    if (!data[turno.id]) data[turno.id] = { pre: [], post: [] };
    if (!data[turno.id][half]) data[turno.id][half] = [];
    while (data[turno.id][half].length <= crewIndex)
      data[turno.id][half].push({ autista: null, capo: null, soccorritori: [], size: 4 });
    const target = data[turno.id][half][crewIndex];
    target.wantAutista = nextShape.wantAutista;
    target.wantCapo = nextShape.wantCapo;
    target.nSocc = nextShape.nSocc;
    delete target.size; // dal vecchio formato al nuovo
    if (!nextShape.wantAutista) target.autista = null;
    if (!nextShape.wantCapo) target.capo = null;
    target.soccorritori = (target.soccorritori || []).slice(0, nextShape.nSocc);
    saveAssign(data);
  };

  const setField = (field, value) => {
    const next = JSON.parse(JSON.stringify(assignments));
    if (!next[turno.id]) next[turno.id] = { pre: [], post: [] };
    if (!next[turno.id][half]) next[turno.id][half] = [];
    while (next[turno.id][half].length <= crewIndex)
      next[turno.id][half].push({ autista: null, capo: null, soccorritori: [], size: 4 });
    next[turno.id][half][crewIndex][field] = value;
    saveAssign(next);
  };

  // chi è disponibile in questa metà, escludendo già assegnati altrove nello stesso turno+metà
  const assignedElsewhere = useMemo(() => {
    const set = new Set();
    const halfData = assignments[turno.id]?.[half] || [];
    halfData.forEach((cr, i) => {
      if (i === crewIndex) return;
      if (cr.autista) set.add(cr.autista);
      if (cr.capo) set.add(cr.capo);
      (cr.soccorritori || []).forEach((s) => s && set.add(s));
    });
    return set;
  }, [assignments, turno.id, half, crewIndex]);

  const optionsFor = (role, currentVal) =>
    people
      .filter((p) => eligibleFor(p, turno.id, half, availability))
      .filter((p) => canRole(p, role))
      .filter((p) => !assignedElsewhere.has(p.id) || p.id === currentVal);

  return (
    <div style={S.crewCard}>
      <div style={S.crewHeadRow}>
        <input
          style={S.crewNameInput}
          value={c.name ?? defaultCrewName(turno, half, crewIndex)}
          onChange={(e) => setField("name", e.target.value)}
          title="Nome equipaggio (modificabile)"
        />
      </div>
      <div style={S.shapeRow}>
        <button
          style={{ ...S.shapeBtn, ...(wantAutista ? S.shapeBtnOn : {}) }}
          onClick={() => applyShape({ wantAutista: !wantAutista })}
          title="Questo equipaggio ha un autista?"
        >🚑 Autista {wantAutista ? "✓" : "✗"}</button>
        <button
          style={{ ...S.shapeBtn, ...(wantCapo ? S.shapeBtnOn : {}) }}
          onClick={() => applyShape({ wantCapo: !wantCapo })}
          title="Questo equipaggio ha un capoequipaggio?"
        >⭐ Capo {wantCapo ? "✓" : "✗"}</button>
        <div style={S.soccStepper}>
          <span style={S.soccStepLbl}>🧑‍⚕️ Socc.</span>
          <button style={S.stepBtn} onClick={() => applyShape({ nSocc: nSocc - 1 })}>−</button>
          <span style={S.stepVal}>{nSocc}</span>
          <button style={S.stepBtn} onClick={() => applyShape({ nSocc: nSocc + 1 })}>+</button>
        </div>
      </div>
      <div style={S.crewTimesRow}>
        <label style={S.crewTimeField}>
          <span style={S.crewTimeLbl}>🕐 In sede ore</span>
          <input
            style={S.crewTimeInput}
            value={c.inSede ?? defaultInSede(turno, half)}
            onChange={(e) => setField("inSede", e.target.value)}
            placeholder={defaultInSede(turno, half)}
            title="Orario di ritrovo in sede"
          />
        </label>
        <label style={S.crewTimeField}>
          <span style={S.crewTimeLbl}>⏱️ Orario turno</span>
          <input
            style={S.crewTimeInput}
            value={c.fascia ?? defaultFascia(turno, half)}
            onChange={(e) => setField("fascia", e.target.value)}
            placeholder={defaultFascia(turno, half)}
            title="Fascia oraria di operatività"
          />
        </label>
      </div>
      {wantAutista && (
        <SlotSelect
          label="Autista" icon="🚑" role="autista"
          value={c.autista}
          options={optionsFor("autista", c.autista)}
          subsSuggeriti={subsSuggeriti}
          onChange={(v) => setSlot("autista", null, v)}
        />
      )}
      {wantCapo && (
        <SlotSelect
          label="Capoequipaggio" icon="⭐" role="capo"
          value={c.capo}
          options={optionsFor("capo", c.capo)}
          subsSuggeriti={subsSuggeriti}
          onChange={(v) => setSlot("capo", null, v)}
        />
      )}
      {Array.from({ length: nSocc }).map((_, i) => (
        <SlotSelect
          key={i}
          label={nSocc === 1 ? "Soccorritore" : `Soccorritore ${i + 1}`} icon="🧑‍⚕️" role="soccorritore"
          value={c.soccorritori?.[i] || null}
          options={optionsFor("soccorritore", c.soccorritori?.[i])}
          subsSuggeriti={subsSuggeriti}
          onChange={(v) => setSlot("soccorritori", i, v)}
          warnDoubleRole={(pid) => {
            const p = pById[pid];
            return p && (p.roles.includes("autista") || p.roles.includes("capo"));
          }}
        />
      ))}
    </div>
  );
}

// codifica esterno come stringa "ext:Nome|Squadra|Nota" (nota facoltativa)
function isExt(v) { return typeof v === "string" && v.startsWith("ext:"); }
function parseExt(v) {
  const [name, squad, note] = v.slice(4).split("|");
  return { name: name || "Esterno", squad: squad || "", note: note || "" };
}

// risolve il nome di uno slot (persona interna o esterno)
function slotName(v, pById) {
  if (!v) return null;
  if (isExt(v)) { const e = parseExt(v); return { name: e.name, ext: true, squad: e.squad, note: e.note }; }
  const p = pById[v];
  return p ? { name: p.emoji ? `${p.emoji} ${p.name}` : p.name, ext: false } : null;
}

// forma di un equipaggio: quali posti sono previsti.
// Retrocompatibile: se i nuovi campi mancano, uso il vecchio "size" (3 o 4)
// -> autista + capo + (size-2) soccorritori.
function crewShape(c) {
  if (!c) return { wantAutista: true, wantCapo: true, nSocc: 2 };
  const hasNew = c.wantAutista !== undefined || c.wantCapo !== undefined || c.nSocc !== undefined;
  if (hasNew) {
    return {
      wantAutista: c.wantAutista !== false,
      wantCapo: c.wantCapo !== false,
      nSocc: Math.max(0, Math.min(3, c.nSocc ?? 2)),
    };
  }
  const size = c.size || (c.soccorritori?.length === 1 ? 3 : 4);
  return { wantAutista: true, wantCapo: true, nSocc: Math.max(0, size - 2) };
}

// costruisce i dati del foglio per un turno: equipaggi + assenti raggruppati per motivo + non risposto
function buildSheet(turno, people, assignments, availability, crewsFor, pById, alerts, profileDiets) {
  const halfDefs = HALF_KEYS.map((key) => ({ key, label: halfLabel(turno, key) }));
  const halves = halfDefs.map((h) => {
    const savedCrews = assignments[turno.id]?.[h.key] || [];
    // un equipaggio è "reale" solo se ha almeno UNA persona assegnata.
    // (nome/orario da soli non bastano: un equipaggio aggiunto e poi svuotato non deve comparire)
    const isReal = (c) => !!(c && (c.autista || c.capo || (c.soccorritori || []).some(Boolean)));
    let lastReal = -1;
    savedCrews.forEach((c, i) => { if (isReal(c)) lastReal = i; });
    let nCrews = lastReal + 1;
    if (nCrews === 0) nCrews = crewsFor(turno.id, h.key);
    const crews = [];
    for (let i = 0; i < nCrews; i++) {
      const c = savedCrews[i] || { autista: null, capo: null, soccorritori: [], size: 4 };
      const shape = crewShape(c);
      crews.push({
        n: i + 1,
        name: c.name || defaultCrewName(turno, h.key, i),
        inSede: c.inSede || defaultInSede(turno, h.key),
        fascia: c.fascia || defaultFascia(turno, h.key),
        wantAutista: shape.wantAutista,
        wantCapo: shape.wantCapo,
        autista: shape.wantAutista ? slotName(c.autista, pById) : null,
        capo: shape.wantCapo ? slotName(c.capo, pById) : null,
        soccorritori: Array.from({ length: shape.nSocc }).map((_, j) => slotName(c.soccorritori?.[j], pById)).filter(Boolean),
      });
    }
    return { ...h, crews };
  });

  // centralino diviso per metà (pre/post), ciascuna con orario e persone.
  // Retrocompatibilità: se esiste il vecchio formato array, lo metto in "pre".
  const rawCentr = assignments[turno.id]?.centralino;
  const centrData = Array.isArray(rawCentr)
    ? { pre: { people: rawCentr, orario: "" }, post: { people: [], orario: "" } }
    : (rawCentr || {});

  // assenti raggruppati per motivo (solo chi NON è in permesso e ha messo "assente" su tutto)
  const byReason = { lavoro: [], studio: [], sanitaria: [], altro: [] };
  const absentDetails = []; // per il caposquadra: nome + motivo + commento privato
  const notResponded = [];
  people.forEach((p) => {
    if (p.permesso) return; // i permessi non compaiono
    const a = availability[turno.id]?.[p.id];
    if (!a) { notResponded.push(p.name); return; }
    const fullyAbsent = a.pre === "ASSENTE" && a.post === "ASSENTE";
    if (fullyAbsent) {
      const r = MOTIVI[a.reason] ? a.reason : "altro";
      byReason[r].push(p.name);
      absentDetails.push({ name: p.name, reason: r, note: a.note || "" });
    }
  });
  Object.keys(byReason).forEach((k) => byReason[k].sort((x, y) => x.localeCompare(y)));
  absentDetails.sort((a, b) => a.name.localeCompare(b.name));
  notResponded.sort((x, y) => x.localeCompare(y));

  const centralino = HALF_KEYS.map((key) => ({
    key,
    label: halfLabel(turno, key),
    orario: centrData[key]?.orario || "",
    people: (centrData[key]?.people || []).map((cid) => slotName(cid, pById)).filter(Boolean),
  })).filter((c) => c.people.length > 0);

  // persone in permesso (per la sezione Note)
  const permessi = people.filter((p) => p.permesso).map((p) => p.name).sort((a, b) => a.localeCompare(b));

  // mappa nome-rimpiazzo -> chi rimpiazza: sia dai rimpiazzi segnalati dagli assenti, sia dal campo rimp del turno
  const resolved = alerts?.[turno.id]?.resolved || {};
  const proposerByName = {};
  Object.entries(resolved).forEach(([pid, r]) => {
    if (r.sub && r.sub.trim()) proposerByName[r.sub.trim().toLowerCase()] = pById[pid]?.name || "";
  });
  // campo rimp salvato sul turno: { "Carrer": "Di Liberto", ... }
  const rimpMap = assignments[turno.id]?.rimp || {};
  Object.entries(rimpMap).forEach(([ext, chi]) => {
    if (ext && chi) proposerByName[ext.trim().toLowerCase()] = chi;
  });

  // esterni/rimpiazzi negli equipaggi: se sappiamo chi rimpiazzano -> "(per Tizio)", altrimenti nota/squadra
  const rimpiazzi = [];
  halves.forEach((h) => h.crews.forEach((c) => {
    [c.autista, c.capo, ...c.soccorritori].forEach((s) => {
      if (s && s.ext) {
        const proposer = proposerByName[s.name.trim().toLowerCase()];
        let extra = "";
        if (proposer) extra = ` (per ${proposer})`;
        else if (s.note) extra = ` (${s.note})`;
        else if (s.squad) extra = ` (${s.squad})`;
        rimpiazzi.push(s.name + extra);
      }
    });
  }));

  // ESUBERI: chi ha dato disponibilità (almeno una metà ENTRAMBE) ma NON è in equipaggio né al centralino
  const assignedIds = new Set();
  ["pre", "post"].forEach((half) => {
    (assignments[turno.id]?.[half] || []).forEach((c) => {
      [c.autista, c.capo, ...(c.soccorritori || [])].forEach((id) => { if (id) assignedIds.add(id); });
    });
  });
  // centralino (entrambi i formati)
  const cc = assignments[turno.id]?.centralino;
  if (Array.isArray(cc)) cc.forEach((id) => id && assignedIds.add(id));
  else if (cc) ["pre", "post"].forEach((h) => (cc[h]?.people || []).forEach((id) => id && assignedIds.add(id)));

  const esuberi = [];
  people.forEach((p) => {
    const a = availability[turno.id]?.[p.id];
    if (!a) return; // chi non ha risposto è già in notResponded (i permessi che non rispondono restano fuori)
    const disponibile = a.pre === "ENTRAMBE" || a.post === "ENTRAMBE";
    if (disponibile && !assignedIds.has(p.id)) esuberi.push(p.name);
  });
  esuberi.sort((x, y) => x.localeCompare(y));

  // PASTI: quante persone mangiano in sede (solo assegnati a equipaggio/centralino) + rimpiazzi che mangiano
  let mealCount = 0;
  const diets = [];
  people.forEach((p) => {
    if (!assignedIds.has(p.id)) return; // conta solo chi è davvero in turno
    const a = availability[turno.id]?.[p.id];
    if (a && a.meal === true) {
      mealCount++;
      // dieta del turno (ha precedenza) oppure intolleranza fissa del profilo
      const dietaTurno = a.diet && a.diet.trim();
      const dietaProfilo = profileDiets && profileDiets[p.id] && profileDiets[p.id].trim();
      const dieta = dietaTurno || dietaProfilo;
      if (dieta) diets.push(`${p.name}: ${dieta}`);
    }
  });
  // rimpiazzi esterni che mangiano (dai record segnalati)
  Object.values(resolved).forEach((r) => {
    if (r.sub && r.sub.trim() && r.mealSub === true) {
      mealCount++;
      if (r.dietSub && r.dietSub.trim()) diets.push(`${r.sub.trim()}: ${r.dietSub.trim()}`);
    }
  });

  // divisione notte F3/D3 (per mostrarla nel foglio/archivio)
  const f3 = normF3D3(assignments[turno.id]);
  const nameOf = (id) => (pById[id]?.name) || (typeof id === "string" && id.startsWith("ext:") ? id.slice(4).split("|")[0] : "");
  const d3names = f3.active ? f3.d3ids.map(nameOf).filter(Boolean) : [];

  // note libere del capo + rimpiazzi con "di chi" (dal campo rimp o dal nome interno rimpiazzato)
  const capoNote = assignments[turno.id]?.note || "";

  return { halves, byReason, absentDetails, notResponded, centralino, permessi, rimpiazzi, esuberi, mealCount, diets, f3active: f3.active, d3names, capoNote };
}

// nome di default per un equipaggio (H24, Gettone 1, ...) — modificabile dal capo
function defaultCrewName(turno, half, index) {
  if (isDiurnaTurno(turno)) return `${index + 1}° Equipaggio`;
  // notturna: prima metà = H24 / Gettone, seconda metà = 1°/2° Equipaggio (come nel modello)
  if (half === "pre") return index === 0 ? "H24" : `Gettone ${index}`;
  return `${index + 1}° Equipaggio`;
}
// fascia oraria di default
// giorno della settimana del turno: 0=dom, 1=lun ... 6=sab
function dowOf(turno) { return turno.date.getDay(); }

// fascia oraria di operatività di default, in base al giorno della settimana
function defaultFascia(turno, half) {
  const g = dowOf(turno);
  if (isDiurnaTurno(turno)) {
    // diurne (sab/dom): mattina 07:30-12:30, pomeriggio 12:30-18:30
    return half === "pre" ? "07:30-12:30" : "12:30-18:30";
  }
  // NOTTURNE
  if (half === "pre") {
    // sabato e domenica sera iniziano prima (18:30); lun-ven alle 20:00
    return (g === 6 || g === 0) ? "18:30-00:00" : "20:00-00:00";
  } else {
    // dopo mezzanotte: fine 07:30 se il giorno DOPO è sab/dom (cioè notte di ven o sab), altrimenti 06:00
    const fineLunga = (g === 5 || g === 6); // venerdì e sabato notte → 07:30
    return fineLunga ? "00:00-07:30" : "00:00-06:00";
  }
}

// orario di arrivo "in sede" di default = mezz'ora prima dell'inizio della fascia
function defaultInSede(turno, half) {
  const f = defaultFascia(turno, half);
  const m = /^(\d{1,2})[:.](\d{2})/.exec(f || "");
  if (!m) return "";
  let h = +m[1], mm = +m[2];
  mm -= 30;
  if (mm < 0) { mm += 60; h -= 1; if (h < 0) h += 24; }
  return `${String(h).padStart(2, "0")}:${String(mm).padStart(2, "0")}`;
}

// orario di fine del centralino "dopo mezzanotte" di default (= fine del turno)
function defaultCentralinoPostFine(turno) {
  const g = dowOf(turno);
  return (g === 5 || g === 6) ? "07:30" : "06:30";
}
// orario di default del centralino per metà
function defaultCentralinoOrario(turno, half) {
  if (isDiurnaTurno(turno)) return half === "pre" ? "07:30-12:30" : "12:30-18:30";
  const g = dowOf(turno);
  const inizioPre = (g === 6 || g === 0) ? "18:30" : "19:00"; // il centralino inizia poco prima
  if (half === "pre") return `${inizioPre}-00:00`;
  return `00:00-${defaultCentralinoPostFine(turno)}`;
}

// vista del foglio (usata in-app per i compagni)
function SheetView({ turno, sheet, message, pubInfo, showCalendar, meName }) {
  const renderSlot = (role, s) =>
    s ? (
      <div key={role + s.name} style={S.sheetSlot}>
        <span style={S.sheetRole}>{role}</span>
        <span>{s.name}{s.ext && <span style={S.sheetExt}> · rimpiazzo{s.squad ? ` (${s.squad})` : ""}</span>}</span>
      </div>
    ) : (
      <div key={role + Math.random()} style={S.sheetSlot}>
        <span style={S.sheetRole}>{role}</span>
        <span style={{ color: "var(--c-absent)" }}>— scoperto —</span>
      </div>
    );

  const anyAbsent = MOTIVI_ORDER.some((k) => sheet.byReason[k].length);

  return (
    <div style={S.sheet}>
      <div style={S.sheetTitle}>Equipaggi · <span style={{ textTransform: "capitalize" }}>{turno.label} {turno.date.getFullYear()}</span></div>

      {showCalendar && (
        <div style={{ marginBottom: 12 }}>
          {pubInfo?.republished && (
            <div style={S.calWarn}>🔄 Turno aggiornato: se l'avevi già messo in calendario, riaggiungilo per avere la versione giusta.</div>
          )}
          <button className="tap" style={S.calBtn} onClick={() => downloadTurnoICS(turno, sheet, meName)}>📅 Aggiungi al calendario</button>
          <span style={S.calHint}>{meName ? "Orario in base al tuo equipaggio. " : ""}Se il turno cambia, dovrai riaggiungerlo.</span>
        </div>
      )}

      {sheet.f3active && (
        <div style={S.f3d3Badge}>
          🌗 Notte divisa <b>F3 / D3</b> — chi fa F3 stacca alle 3, chi fa D3 entra dopo le 3.
          {sheet.d3names && sheet.d3names.length > 0 && (
            <div style={{ marginTop: 4, fontSize: 12.5 }}>Ha fatto il <b>D3</b>: {sheet.d3names.join(", ")}</div>
          )}
        </div>
      )}

      {sheet.halves.map((h) => (
        <div key={h.key} style={{ marginBottom: 16 }}>
          <div style={S.sheetHalf}>{halfIcon(turno, h.key)} {h.label}</div>
          <div style={S.sheetCrews}>
            {h.crews.length === 0 && <div style={S.helper}>Nessun equipaggio.</div>}
            {h.crews.map((c) => (
              <div key={c.n} style={S.sheetCrew}>
                <div style={S.sheetCrewN}>{c.name}</div>
                <div style={S.sheetTimes}>
                  {c.inSede ? `In sede ore ${c.inSede} · ` : ""}{c.fascia}
                </div>
                {c.wantAutista !== false && renderSlot("Autista", c.autista)}
                {c.wantCapo !== false && renderSlot("Capo", c.capo)}
                {c.soccorritori.map((s, i) => renderSlot(c.soccorritori.length === 1 ? "Soccorritore" : `Soccorritore ${i + 1}`, s))}
              </div>
            ))}
          </div>
        </div>
      ))}

      {sheet.centralino && sheet.centralino.length > 0 && (
        <div style={{ marginBottom: 14 }}>
          <div style={S.sheetHalf}>☎️ Centralino</div>
          {sheet.centralino.map((c) => (
            <div key={c.key} style={S.sheetCentralino}>
              <b>{c.label}{c.orario ? ` (${c.orario})` : ""}:</b> {c.people.map((s) => s.name).join(" · ")}
            </div>
          ))}
        </div>
      )}

      {anyAbsent && (
        <div style={{ marginTop: 10 }}>
          <div style={S.sheetHalf}>Assenti</div>
          <div style={{ display: "flex", flexWrap: "wrap", gap: 14 }}>
            {MOTIVI_ORDER.map((k) =>
              sheet.byReason[k].length ? (
                <div key={k} style={S.absGroup}>
                  <div style={S.absGroupTitle}>{MOTIVI[k].icon} {MOTIVI[k].label}</div>
                  {sheet.byReason[k].map((n) => <div key={n} style={S.absName}>{n}</div>)}
                </div>
              ) : null
            )}
          </div>
        </div>
      )}

      {sheet.esuberi && sheet.esuberi.length > 0 && (
        <div style={{ marginTop: 10 }}>
          <div style={S.sheetHalf}>🔄 Esuberi <span style={{ fontSize: 12, fontWeight: 400, color: "var(--ink-soft)" }}>(disponibili non impiegati)</span></div>
          <div style={S.sheetCentralino}>{sheet.esuberi.join(" · ")}</div>
        </div>
      )}

      {sheet.mealCount > 0 && (
        <div style={{ marginTop: 10 }}>
          <div style={S.sheetHalf}>🍽️ A cena in sede: <span style={{ color: "var(--c-both)" }}>{sheet.mealCount}</span> {sheet.mealCount === 1 ? "persona" : "persone"}</div>
          {sheet.diets && sheet.diets.length > 0 && (
            <div style={S.sheetCentralino}>⚠️ Diete/intolleranze: {sheet.diets.join(" · ")}</div>
          )}
        </div>
      )}

      {sheet.capoNote && sheet.capoNote.trim() && (
        <div style={{ ...S.sheetMsg, borderLeftColor: "#f0a830", background: "rgba(240,168,48,.08)" }}>📝 {sheet.capoNote}</div>
      )}

      {message && message.trim() && (
        <div style={S.sheetMsg}>{message}</div>
      )}
    </div>
  );
}

function SlotSelect({ label, icon, role, value, options, onChange, warnDoubleRole, subsSuggeriti }) {
  const ext = isExt(value);
  const showWarn = !ext && warnDoubleRole && value && warnDoubleRole(value);
  // rimpiazzi segnalati, filtrati per ruolo dello slot:
  // autista → solo rimpiazzi autisti; capo → solo capi; soccorritore → tutti (chi è autista/capo può fare il soccorritore)
  const subs = (subsSuggeriti || []).filter((s) => {
    if (role === "autista") return s.role === "autista";
    if (role === "capo") return s.role === "capo";
    return true; // soccorritore: tutti
  });

  const addExternal = () => {
    const name = window.prompt("Nome dell'esterno (non rimpiazzo):");
    if (!name) return;
    const squad = window.prompt("Da quale squadra arriva? (facoltativo)") || "";
    const note = window.prompt("Nota (facoltativa, es. 'in prova', 'solo prima parte'):") || "";
    onChange(`ext:${name.trim()}|${squad.trim()}|${note.trim()}`);
  };

  if (ext) {
    const e = parseExt(value);
    return (
      <div style={S.slot}>
        <span style={S.slotLabel}>{icon} {label}</span>
        <div style={{ display: "flex", alignItems: "center", gap: 6, flex: 1, justifyContent: "flex-end" }}>
          <span style={S.extChip} title={e.note || (e.squad ? `da ${e.squad}` : "esterno")}>
            🔁 {e.name}{e.squad ? ` · ${e.squad}` : ""}{e.note ? ` · ${e.note}` : ""}
          </span>
          <button style={S.extRemove} onClick={() => onChange("")} title="Rimuovi">✕</button>
        </div>
      </div>
    );
  }

  return (
    <div style={S.slot}>
      <span style={S.slotLabel}>{icon} {label}</span>
      <div style={{ display: "flex", alignItems: "center", gap: 6, flex: 1, justifyContent: "flex-end" }}>
        {showWarn && <span title="Autista/capo usato come soccorritore" style={S.warnDot}>!</span>}
        <select
          style={S.slotSelect}
          value={value || ""}
          onChange={(e) => {
            const v = e.target.value;
            if (v === "__ext__") { addExternal(); return; }
            if (v.startsWith("__sub__")) {
              const idx = Number(v.slice("__sub__".length));
              const s = subs[idx];
              if (s) onChange(`ext:${s.name}|${s.squad}`);
              return;
            }
            onChange(v);
          }}
        >
          <option value="">— vuoto —</option>
          {options.map((p) => (
            <option key={p.id} value={p.id}>{p.name}</option>
          ))}
          {subs.length > 0 && (
            <optgroup label="🔁 Rimpiazzi segnalati">
              {subs.map((s, i) => (
                <option key={i} value={`__sub__${i}`}>
                  {s.name}{s.squad ? ` · ${s.squad}` : ""}{s.from ? ` (per ${s.from})` : ""}
                </option>
              ))}
            </optgroup>
          )}
          <option value="__ext__">+ Esterno (non rimpiazzo) con nota…</option>
        </select>
      </div>
    </div>
  );
}

/* ---------- toggle F3/D3 (notte divisa): scegli CHI fa il D3 ---------- */
function F3D3Toggle({ turno, turni, assignments, saveAssign, pById }) {
  if (turno.kind === "diurna") return null; // le diurne non hanno F3/D3

  const cur = normF3D3(assignments[turno.id]);
  const isActive = cur.active;
  const d3set = new Set(cur.d3ids);

  const save = (active, d3ids) => {
    const next = JSON.parse(JSON.stringify(assignments));
    if (!next[turno.id]) next[turno.id] = { pre: [], post: [] };
    next[turno.id].f3d3 = { active, d3ids };
    saveAssign(next);
  };
  const toggle = () => save(!isActive, isActive ? [] : cur.d3ids);
  const togglePerson = (pid) => {
    const s = new Set(d3set);
    s.has(pid) ? s.delete(pid) : s.add(pid);
    save(true, [...s]);
  };

  // conteggio D3 degli ultimi 6 mesi su tutti i turni (storico incluso) → coerente e recente
  const { order, count, lastIdx } = useMemo(
    () => activityCountsRecent(assignments, extractD3, 6), [assignments]
  );

  // candidati D3 = tutte le persone assegnate dopo mezzanotte (tutti gli equipaggi post)
  const postCrews = assignments[turno.id]?.post || [];
  const candidati = [];
  postCrews.forEach((c, ci) => {
    [c.autista, c.capo, ...(c.soccorritori || [])].filter(Boolean).forEach((pid) => {
      if (!candidati.find((x) => x.pid === pid)) candidati.push({ pid, crew: c.name || `Equi ${ci + 1}` });
    });
  });
  const selezionaCrew = (ci) => {
    const c = postCrews[ci]; if (!c) return;
    const ids = [c.autista, c.capo, ...(c.soccorritori || [])].filter(Boolean);
    save(true, ids);
  };

  return (
    <div style={S.f3d3Box}>
      <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
        <span style={S.f3d3Label}>🌗 Notte divisa in F3 / D3:</span>
        <button className="tap" style={{ ...S.f3d3Btn, ...(isActive ? S.f3d3BtnOn : {}) }} onClick={toggle}>
          {isActive ? "✓ Attiva — disattiva" : "Attiva divisione F3/D3"}
        </button>
      </div>
      {isActive && (
        <div style={{ marginTop: 10 }}>
          <div style={{ fontSize: 12, color: "var(--ink-soft)", marginBottom: 8 }}>
            Chi fa <b>F3</b> stacca alle 3, chi fa <b>D3</b> entra dopo le 3. Spunta chi ha fatto il <b>D3</b> (puoi selezionarne uno solo o un equipaggio intero):
          </div>
          {postCrews.length > 1 && (
            <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginBottom: 8 }}>
              {postCrews.map((c, ci) => (
                <button key={ci} className="tap" style={S.f3d3QuickBtn} onClick={() => selezionaCrew(ci)}>
                  Tutto il {c.name || `Equi ${ci + 1}`}
                </button>
              ))}
            </div>
          )}
          {candidati.length === 0 ? (
            <div style={S.helper}>Assegna prima gli equipaggi del dopo mezzanotte.</div>
          ) : (
            <div style={{ display: "flex", flexDirection: "column", gap: 5 }}>
              {candidati.map(({ pid, crew }) => {
                const nm = pById[pid]?.name
                  || (typeof pid === "string" && pid.startsWith("ext:") ? pid.slice(4).split("|")[0] : null)
                  || "— (da riassegnare) —";
                const sel = d3set.has(pid);
                const h = hotnessFrom(order, lastIdx, count, turno.id, pid);
                return (
                  <button key={pid} className="tap" onClick={() => togglePerson(pid)}
                    style={{ ...S.d3Row, cursor: "pointer", border: sel ? "1.5px solid #7c5cf0" : "1px solid transparent", background: sel ? "rgba(124,92,240,.14)" : "var(--panel-2)" }}>
                    <span style={{ width: 20 }}>{sel ? "✓" : "○"}</span>
                    <span style={{ flex: 1, textAlign: "left" }}>{nm} <span style={{ fontSize: 10, color: "var(--ink-soft)" }}>· {crew}</span></span>
                    <span style={{ fontSize: 11, color: "var(--ink-soft)" }}>D3 (ultimi 6 mesi): <b>{count[pid] || 0}</b></span>
                    <HotDot h={h} count={count[pid] || 0} />
                  </button>
                );
              })}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/* ---------- nota libera del caposquadra sul turno ---------- */
function CapoNoteEditor({ turno, assignments, saveAssign }) {
  const note = assignments[turno.id]?.note || "";
  const setNote = (v) => {
    const next = JSON.parse(JSON.stringify(assignments));
    if (!next[turno.id]) next[turno.id] = { pre: [], post: [] };
    next[turno.id].note = v;
    saveAssign(next);
  };
  return (
    <div style={S.capoNoteBox}>
      <div style={S.f3d3Label}>📝 Note del caposquadra <span style={{ fontWeight: 400, fontSize: 12, color: "var(--ink-soft)" }}>(compaiono sul foglio e nel PDF)</span></div>
      <textarea
        style={S.capoNoteArea}
        value={note}
        onChange={(e) => setNote(e.target.value)}
        placeholder="Es. rimpiazzo di un esterno, avvisi, chi chiude la sede…"
        rows={2}
      />
    </div>
  );
}

/* ---------- dettaglio assenti per il caposquadra (motivo + commento privato) ---------- */
function AbsentDetails({ turno, people, availability }) {
  const rows = useMemo(() => {
    const out = [];
    people.forEach((p) => {
      if (p.permesso) return;
      const a = availability[turno.id]?.[p.id];
      if (!a) return;
      const fullyAbsent = a.pre === "ASSENTE" && a.post === "ASSENTE";
      if (fullyAbsent) {
        const r = MOTIVI[a.reason] ? a.reason : "altro";
        out.push({ name: p.name, reason: r, note: a.note || "" });
      }
    });
    return out.sort((x, y) => x.name.localeCompare(y.name));
  }, [turno.id, people, availability]);

  // messaggi lasciati da chi è disponibile
  const messaggi = useMemo(() => {
    const out = [];
    people.forEach((p) => {
      const a = availability[turno.id]?.[p.id];
      if (!a) return;
      const disponibile = a.pre === "ENTRAMBE" || a.post === "ENTRAMBE";
      if (disponibile && a.msg && a.msg.trim()) out.push({ name: p.name, msg: a.msg.trim() });
    });
    return out.sort((x, y) => x.name.localeCompare(y.name));
  }, [turno.id, people, availability]);

  // chi ha messo "Forse" (incerto): visibile al capo ma non assegnato in automatico
  const forse = useMemo(() => {
    const out = [];
    people.forEach((p) => {
      if (p.permesso) return;
      const a = availability[turno.id]?.[p.id];
      if (!a) return;
      const haForse = a.pre === "FORSE" || a.post === "FORSE";
      if (haForse) {
        const quale = a.pre === "FORSE" && a.post === "FORSE" ? "" : (a.pre === "FORSE" ? " (prima mezzanotte)" : " (dopo mezzanotte)");
        out.push({ name: p.name, quale });
      }
    });
    return out.sort((x, y) => x.name.localeCompare(y.name));
  }, [turno.id, people, availability]);

  if (rows.length === 0 && messaggi.length === 0 && forse.length === 0) return null;

  return (
    <div style={S.absDetailBox}>
      {rows.length > 0 && (
        <>
          <div style={S.galleyTitle}>🙅 Assenti e motivi <span style={S.absDetailPriv}>(solo tu, non finisce nel PDF/WhatsApp)</span></div>
          <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
            {rows.map((r) => (
              <div key={r.name} style={S.absDetailRow}>
                <span style={{ fontWeight: 600 }}>{r.name}</span>
                <span style={S.absDetailReason}>{MOTIVI[r.reason].icon} {MOTIVI[r.reason].label}</span>
                {r.note && <span style={S.absDetailNote}>“{r.note}”</span>}
              </div>
            ))}
          </div>
        </>
      )}
      {forse.length > 0 && (
        <div style={{ marginTop: (rows.length > 0 || messaggi.length > 0) ? 12 : 0 }}>
          <div style={S.galleyTitle}>🤔 Forse (incerti) <span style={S.absDetailPriv}>(non assegnati in automatico)</span></div>
          <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
            {forse.map((f) => (
              <div key={f.name} style={S.absDetailRow}>
                <span style={{ fontWeight: 600 }}>{f.name}</span>
                {f.quale && <span style={S.absDetailNote}>{f.quale}</span>}
              </div>
            ))}
          </div>
        </div>
      )}
      {messaggi.length > 0 && (
        <div style={{ marginTop: (rows.length > 0 || forse.length > 0) ? 12 : 0 }}>
          <div style={S.galleyTitle}>💬 Messaggi dai disponibili <span style={S.absDetailPriv}>(solo tu)</span></div>
          <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
            {messaggi.map((m) => (
              <div key={m.name} style={S.absDetailRow}>
                <span style={{ fontWeight: 600 }}>{m.name}</span>
                <span style={S.absDetailNote}>“{m.msg}”</span>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

/* ---------- editor cambusa (misto: propone il giro, avvisa se scegli chi l'ha fatta da poco) ---------- */
function GalleyEditor({ turno, turni, people, pById, availability, assignments, galley, saveGalley }) {
  const cur = galley[turno.id] || [];

  // SOLO chi è effettivamente in equipaggio o centralino di questo turno
  const present = useMemo(() => {
    const a = assignments[turno.id] || {};
    const ids = new Set();
    ["pre", "post"].forEach((half) => (a[half] || []).forEach((c) => {
      [c.autista, c.capo, ...(c.soccorritori || [])].forEach((id) => { if (id) ids.add(id); });
    }));
    const cen = a.centralino;
    if (Array.isArray(cen)) cen.forEach((id) => id && ids.add(id));
    else if (cen) ["pre", "post"].forEach((h) => (cen[h]?.people || []).forEach((id) => id && ids.add(id)));
    // solo persone interne (no esterni) e che esistono in anagrafica
    return [...ids].map((id) => pById[id]).filter(Boolean);
  }, [assignments, turno.id, pById]);

  const { order, count, lastIdx } = useMemo(() => galleyCounts(turni, galley), [turni, galley]);
  const hot = (pid) => hotnessFrom(order, lastIdx, count, turno.id, pid);
  const lastInfo = (pid) => galleyLastInfo(turni, galley, turno.id, pid);

  // testo "ultima cambusa": es. "4 turni fa · 12 set" oppure "mai"
  const MESI_BREVI = ["gen","feb","mar","apr","mag","giu","lug","ago","set","ott","nov","dic"];
  const ultimaTxt = (pid) => {
    const info = lastInfo(pid);
    if (info.mai) return "mai";
    const dataStr = info.data ? `${info.data.getDate()} ${MESI_BREVI[info.data.getMonth()]}` : "";
    if (info.turniFa != null) return `${info.turniFa} ${info.turniFa === 1 ? "turno" : "turni"} fa${dataStr ? ` · ${dataStr}` : ""}`;
    return dataStr || "tempo fa";
  };

  // ordine: chi non la porta da più tempo (o mai) in cima
  const ranked = useMemo(() => {
    const rank = (p) => {
      const info = lastInfo(p.id);
      if (info.mai) return 1e9;              // mai portata → primissimo
      if (info.turniFa != null) return info.turniFa; // più turni fa → più in alto
      return 1e6;                             // storico senza indice → molto in alto
    };
    return [...present].sort((a, b) => {
      const d = rank(b) - rank(a);
      if (d !== 0) return d;
      return a.name.localeCompare(b.name);
    });
  }, [present, turni, galley, turno.id]);

  const suggeriti = ranked.filter((p) => !cur.includes(p.id)).slice(0, 2);

  const set = (idx, value) => {
    const next = JSON.parse(JSON.stringify(galley));
    const arr = next[turno.id] ? [...next[turno.id]] : [];
    arr[idx] = value || null;
    next[turno.id] = arr.filter((x, i) => i < 2);
    saveGalley(next);
  };
  const applicaSuggeriti = () => {
    const next = JSON.parse(JSON.stringify(galley));
    next[turno.id] = suggeriti.map((p) => p.id).slice(0, 2);
    saveGalley(next);
  };

  return (
    <div style={S.galleyBox}>
      <div style={S.galleyTitle}>🍝 Cambusa — chi porta da mangiare <span style={S.hotHint}>in alto chi non la porta da più tempo</span></div>

      {present.length === 0 ? (
        <div style={S.helper}>Assegna prima gli equipaggi: la cambusa si sceglie tra chi è in turno.</div>
      ) : (
        <>
          <div style={S.galleyHint}>
            <span>
              {suggeriti.length > 0
                ? <>Tocca a: <b>{suggeriti.map((p) => p.name).join(" e ")}</b></>
                : "Nessun suggerimento disponibile"}
            </span>
            {suggeriti.length > 0 && (
              <button className="tap" style={S.galleySuggBtn} onClick={applicaSuggeriti}>Usa suggeriti</button>
            )}
          </div>

          <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
            {[0, 1].map((i) => {
              const val = cur[i];
              return (
                <div key={i} style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                  <select
                    style={{ ...S.slotSelect, minWidth: 220 }}
                    value={val || ""}
                    onChange={(e) => set(i, e.target.value)}
                  >
                    <option value="">— scegli —</option>
                    {ranked.map((p) => (
                      <option key={p.id} value={p.id}>{p.name} — ultima: {ultimaTxt(p.id)}</option>
                    ))}
                  </select>
                  {val && <span style={S.galleyLastLine}>🍝 ultima volta: <b>{ultimaTxt(val)}</b></span>}
                </div>
              );
            })}
          </div>
        </>
      )}
    </div>
  );
}

/* ---------- editor centralino (persone al telefono, diviso per metà) ---------- */
function CentralinoEditor({ turno, turni, people, pById, availability, assignments, saveAssign }) {
  // normalizza il dato (retrocompatibile col vecchio array)
  const raw = assignments[turno.id]?.centralino;
  const data = Array.isArray(raw)
    ? { pre: { people: raw, orario: "" }, post: { people: [], orario: "" } }
    : (raw || {});

  // hotness centralino su tutti i turni
  const { order, count, lastIdx } = useMemo(
    () => activityCounts(turni, assignments, extractCentralino),
    [turni, assignments]
  );
  const hot = (pid) => hotnessFrom(order, lastIdx, count, turno.id, pid);

  const presentIn = (half) =>
    people.filter((p) => {
      const a = availability[turno.id]?.[p.id];
      return a && (half === "pre" ? a.pre === "ENTRAMBE" : a.post === "ENTRAMBE");
    }).sort((a, b) => hot(b.id) - hot(a.id)); // più "caldi" in cima

  const mark = (pid) => { const h = hot(pid); return h >= 0.66 ? "🟢" : h >= 0.33 ? "🟡" : "🔴"; };

  const ensure = (obj) => {
    const next = JSON.parse(JSON.stringify(assignments));
    if (!next[turno.id]) next[turno.id] = { pre: [], post: [] };
    const c = next[turno.id].centralino;
    next[turno.id].centralino = Array.isArray(c)
      ? { pre: { people: c, orario: "" }, post: { people: [], orario: "" } }
      : (c || { pre: { people: [], orario: "" }, post: { people: [], orario: "" } });
    return next;
  };
  const setPerson = (half, idx, value) => {
    const next = ensure();
    const slot = next[turno.id].centralino[half] || { people: [], orario: "" };
    const arr = [...(slot.people || [])];
    arr[idx] = value || null;
    slot.people = arr.filter((x, i) => i < 3);
    next[turno.id].centralino[half] = slot;
    saveAssign(next);
  };
  const setOrario = (half, value) => {
    const next = ensure();
    const slot = next[turno.id].centralino[half] || { people: [], orario: "" };
    slot.orario = value;
    next[turno.id].centralino[half] = slot;
    saveAssign(next);
  };

  return (
    <div style={S.centralinoBox}>
      <div style={S.galleyTitle}>☎️ Centralino — chi risponde al telefono <span style={S.hotHint}>🟢 tocca a lui · 🔴 fatto da poco</span></div>
      {HALF_KEYS.map((half) => {
        const slot = data[half] || { people: [], orario: "" };
        const present = presentIn(half);
        return (
          <div key={half} style={{ marginTop: 10 }}>
            <div style={S.centralinoHalfRow}>
              <span style={S.centralinoHalfLabel}>{halfIcon(turno, half)} {halfLabel(turno, half)}</span>
              <input
                style={{ ...S.crewTimeInput, maxWidth: 160 }}
                value={slot.orario ?? defaultCentralinoOrario(turno, half)}
                onChange={(e) => setOrario(half, e.target.value)}
                placeholder={defaultCentralinoOrario(turno, half)}
              />
            </div>
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
              {[0, 1, 2].map((i) => {
                const val = slot.people?.[i] || "";
                return (
                  <div key={i} style={{ display: "flex", flexDirection: "column", gap: 3 }}>
                    <select style={{ ...S.slotSelect, minWidth: 150 }} value={val} onChange={(e) => setPerson(half, i, e.target.value)}>
                      <option value="">— nessuno —</option>
                      {present.map((p) => (
                        <option key={p.id} value={p.id}>{mark(p.id)} {p.name} ({count[p.id] || 0}×)</option>
                      ))}
                    </select>
                    {val && <HotDot h={hot(val)} count={count[val] || 0} />}
                  </div>
                );
              })}
            </div>
          </div>
        );
      })}
    </div>
  );
}

/* ===========================================================================
   PERSONE — gestione squadra
   =========================================================================== */
function PersoneCapo({ people, savePeople, savePeopleMerge }) {
  const [name, setName] = useState("");
  const [roles, setRoles] = useState({ autista: false, capo: false, allievo: false });
  // usa il salvataggio sicuro se disponibile, altrimenti quello classico
  const mut = savePeopleMerge || ((fn) => savePeople(fn(people)));

  const add = () => {
    if (!name.trim()) return;
    const r = ["soccorritore"];
    if (roles.autista) r.push("autista");
    if (roles.capo) r.push("capo");
    if (roles.allievo) r.push("allievo");
    const id = "p" + Date.now();
    const nuovo = { id, name: name.trim(), roles: r };
    mut((list) => [...list, nuovo]);
    setName(""); setRoles({ autista: false, capo: false, allievo: false });
  };
  const toggleRole = (pid, role) => {
    mut((list) => list.map((p) => {
      if (p.id !== pid) return p;
      const has = p.roles.includes(role);
      let r = has ? p.roles.filter((x) => x !== role) : [...p.roles, role];
      if (!r.includes("soccorritore")) r.push("soccorritore");
      return { ...p, roles: r };
    }));
  };
  const remove = (pid) => mut((list) => list.filter((p) => p.id !== pid));
  const togglePermesso = (pid) =>
    mut((list) => list.map((p) => (p.id === pid ? { ...p, permesso: !p.permesso } : p)));
  const toggleHide = (pid, slot) =>
    mut((list) => list.map((p) => {
      if (p.id !== pid) return p;
      const hide = { ...(p.hide || {}) };
      hide[slot] = !hide[slot];
      return { ...p, hide };
    }));

  return (
    <>
      <h2 style={S.h2}>La squadra</h2>
      <p style={{ ...S.helper, marginTop: -8, marginBottom: 16 }}>
        Marca chi è autista e/o capo. Chi è <b>in permesso</b> non compila. Con i tag "no…" nascondi a quella persona gli slot che non le competono (es. chi fa solo prima di mezzanotte, o niente weekend).
      </p>
      <div style={S.addRow}>
        <input style={{ ...S.slotSelect, flex: 1, minWidth: 160 }} placeholder="Nome e cognome" value={name}
          onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === "Enter" && add()} />
        <label style={S.checkPill}>
          <input type="checkbox" checked={roles.autista} onChange={(e) => setRoles((s) => ({ ...s, autista: e.target.checked }))} /> Autista
        </label>
        <label style={S.checkPill}>
          <input type="checkbox" checked={roles.capo} onChange={(e) => setRoles((s) => ({ ...s, capo: e.target.checked }))} /> Capo
        </label>
        <label style={S.checkPill}>
          <input type="checkbox" checked={roles.allievo} onChange={(e) => setRoles((s) => ({ ...s, allievo: e.target.checked }))} /> Allievo
        </label>
        <button className="tap" style={S.primaryBtn} onClick={add}>Aggiungi</button>
      </div>

      <div style={S.peopleGrid} className="stagger">
        {[...people].sort((a, b) => a.name.localeCompare(b.name)).map((p) => (
          <div key={p.id} style={{ ...S.personCard, ...(p.permesso ? { opacity: 0.6 } : {}) }}>
            <div style={{ flex: 1 }}>
              <div style={{ fontWeight: 600 }}>{p.name} {p.permesso && <span style={S.permTag}>🌴 in permesso</span>}</div>
              <div style={{ display: "flex", gap: 6, marginTop: 6, flexWrap: "wrap" }}>
                <RolePill on={p.roles.includes("autista")} onClick={() => toggleRole(p.id, "autista")}>🚑 Autista</RolePill>
                <RolePill on={p.roles.includes("capo")} onClick={() => toggleRole(p.id, "capo")}>⭐ Capo</RolePill>
                <RolePill on={p.roles.includes("allievo")} onClick={() => toggleRole(p.id, "allievo")}>🎓 Allievo</RolePill>
                <RolePill on={p.permesso} onClick={() => togglePermesso(p.id)}>🌴 Permesso</RolePill>
              </div>
              <div style={{ display: "flex", gap: 6, marginTop: 6, flexWrap: "wrap" }}>
                <span style={S.hideLabel}>Non chiedere:</span>
                <RolePill on={p.hide?.pre} onClick={() => toggleHide(p.id, "pre")}>no prima mezz.</RolePill>
                <RolePill on={p.hide?.post} onClick={() => toggleHide(p.id, "post")}>no dopo mezz.</RolePill>
                <RolePill on={p.hide?.weekend} onClick={() => toggleHide(p.id, "weekend")}>no weekend</RolePill>
              </div>
            </div>
            <button style={S.removeBtn} onClick={() => remove(p.id)} title="Rimuovi">✕</button>
          </div>
        ))}
      </div>
    </>
  );
}

function RolePill({ on, onClick, children }) {
  return (
    <button onClick={onClick} style={{ ...S.rolePill, ...(on ? S.rolePillOn : {}) }}>{children}</button>
  );
}

/* ===========================================================================
   CLASSIFICHE
   =========================================================================== */
function Classifiche({ turni, people, assignments, galley, reports, availability }) {
  const stats = useMemo(() => {
    const cognomeOf = (p) => p.cognome || p.name.trim().split(" ")[0];
    const pById = Object.fromEntries(people.map((p) => [p.id, p]));
    // report fusi: base storica/manuale + auto-calcolo dai turni assegnati in app
    const auto = computeReportsFromApp(turni, assignments, pById, availability);
    const mergedR = mergeReports(reports || {}, auto);
    const byCognome = {};
    people.forEach((p) => {
      byCognome[cognomeOf(p)] = { name: p.emoji ? `${p.emoji} ${p.name}` : p.name, id: p.id, presenze: 0, dopomezza: 0, centralino: 0, d3: 0, galley: 0 };
    });
    Object.values(mergedR).forEach((r) => {
      Object.entries(r.persone || {}).forEach(([cog, v]) => {
        if (!byCognome[cog]) byCognome[cog] = { name: cog, id: null, presenze: 0, dopomezza: 0, centralino: 0, d3: 0, galley: 0 };
        byCognome[cog].presenze += v.presenze || 0;
        byCognome[cog].dopomezza += (v.dopomezza || 0) + (v.equi1 || 0) + (v.equi2 || 0);
        byCognome[cog].centralino += v.centralino || 0;
        byCognome[cog].d3 += v.d3 || 0;
      });
    });
    // cambusa dal "giro" (include storico histgalley: e turni live)
    const { count } = galleyCounts(turni, galley);
    Object.entries(count).forEach(([id, c]) => {
      const p = people.find((pp) => pp.id === id);
      if (p) { const k = cognomeOf(p); if (byCognome[k]) byCognome[k].galley = c; }
    });
    return Object.values(byCognome);
  }, [turni, people, assignments, reports, galley]);

  const ranks = [
    { key: "presenze", title: "🏆 Più presenze in totale", unit: "turni" },
    { key: "dopomezza", title: "🌃 Re del dopomezzanotte", unit: "volte" },
    { key: "centralino", title: "☎️ Re del centralino", unit: "volte" },
    { key: "d3", title: "🌗 Re del D3 (turno sfortunato)", unit: "D3" },
    { key: "galley", title: "🍝 Chef della cambusa", unit: "volte" },
  ];

  return (
    <>
      <h2 style={S.h2}>Classifiche</h2>
      <p style={S.helper}>Basate su tutto lo storico (report + turni assegnati). Per gioco — ma anche per tenere il carico equo e premiare chi fa le cose scomode.</p>
      <div style={S.rankGrid} className="stagger">
        {ranks.map((r) => {
          const sorted = [...stats].filter((s) => s[r.key] > 0).sort((a, b) => b[r.key] - a[r.key]).slice(0, 6);
          const max = sorted[0]?.[r.key] || 1;
          return (
            <div key={r.key} style={S.rankCard}>
              <div style={S.rankTitle}>{r.title}</div>
              {sorted.length === 0 && <div style={S.helper}>Ancora niente da mostrare.</div>}
              {sorted.map((s, i) => (
                <div key={s.name} style={S.rankRow}>
                  <span style={S.rankPos}>{["🥇", "🥈", "🥉"][i] || i + 1}</span>
                  <span style={{ flex: 1, fontSize: 14 }}>{s.name}</span>
                  <div style={S.rankBarWrap}>
                    <div style={{ ...S.rankBar, width: `${(s[r.key] / max) * 100}%` }} />
                  </div>
                  <span style={S.rankVal}>{s[r.key]} {r.unit}</span>
                </div>
              ))}
            </div>
          );
        })}
      </div>
    </>
  );
}

/* ===========================================================================
   SEED gente (esempi modificabili nell'area Squadra)
   =========================================================================== */
const SEED_PEOPLE = [
  { id: "p1", name: "Marco Rossi", roles: ["soccorritore", "autista", "capo"] },
  { id: "p2", name: "Giulia Bianchi", roles: ["soccorritore", "capo"] },
  { id: "p3", name: "Luca Verdi", roles: ["soccorritore", "autista"] },
  { id: "p4", name: "Sara Colombo", roles: ["soccorritore"] },
  { id: "p5", name: "Andrea Ferrari", roles: ["soccorritore", "autista"] },
  { id: "p6", name: "Elena Russo", roles: ["soccorritore"] },
  { id: "p7", name: "Davide Romano", roles: ["soccorritore", "capo"] },
  { id: "p8", name: "Chiara Gallo", roles: ["soccorritore"] },
  { id: "p9", name: "Matteo Conti", roles: ["soccorritore", "autista", "capo"] },
  { id: "p10", name: "Francesca Greco", roles: ["soccorritore"] },
  { id: "p11", name: "Stefano Bruno", roles: ["soccorritore"] },
  { id: "p12", name: "Alice Marino", roles: ["soccorritore", "capo"] },
];

/* ===========================================================================
   STILE
   =========================================================================== */
function Style() {
  return (
    <style>{`
      :root{
        --bg:#0f1419; --panel:#161d26; --panel-2:#1c2530; --line:#27313d;
        --ink:#eef3f7; --ink-soft:#8ea1b3; 
        --cv:#1fae5a;            /* verde croceverde */
        --cv-deep:#15833f;
        --c-absent:#e2574c; --c-pre:#f0a830; --c-post:#5b9bf0; --c-both:#1fae5a;
        --r:14px;
        --ease:cubic-bezier(.22,.61,.36,1);
      }
      *{box-sizing:border-box}
      button{cursor:pointer;font-family:inherit}
      button:focus-visible, select:focus-visible, input:focus-visible{outline:2px solid var(--cv);outline-offset:2px}
      select, input{font-family:inherit}

      @media (prefers-reduced-motion: no-preference){
        /* comparsa del contenuto di ogni pagina/sezione */
        .page-anim{animation:pageIn .32s var(--ease) both}
        .acc-body{animation:fade .2s var(--ease)}

        /* comparsa "a cascata" delle card in una griglia */
        .stagger > *{animation:cardIn .34s var(--ease) both}
        .stagger > *:nth-child(1){animation-delay:.02s}
        .stagger > *:nth-child(2){animation-delay:.06s}
        .stagger > *:nth-child(3){animation-delay:.10s}
        .stagger > *:nth-child(4){animation-delay:.14s}
        .stagger > *:nth-child(5){animation-delay:.18s}
        .stagger > *:nth-child(6){animation-delay:.22s}
        .stagger > *:nth-child(7){animation-delay:.26s}
        .stagger > *:nth-child(8){animation-delay:.30s}
        .stagger > *:nth-child(n+9){animation-delay:.34s}
      }

      @keyframes fade{from{opacity:0;transform:translateY(-4px)}to{opacity:1;transform:none}}
      @keyframes pageIn{from{opacity:0;transform:translateY(10px)}to{opacity:1;transform:none}}
      @keyframes cardIn{from{opacity:0;transform:translateY(12px) scale(.985)}to{opacity:1;transform:none}}

      /* micro-interazioni */
      .tap{transition:transform .12s var(--ease), background .18s var(--ease), color .18s var(--ease), border-color .18s var(--ease), box-shadow .18s var(--ease)}
      .tap:hover{transform:translateY(-1px)}
      .tap:active{transform:translateY(0) scale(.97)}

      .card-h{transition:transform .18s var(--ease), box-shadow .22s var(--ease), border-color .18s var(--ease)}
      .card-h:hover{transform:translateY(-2px); box-shadow:0 8px 22px rgba(0,0,0,.28); border-color:var(--cv)}

      /* barra animata sotto la tab attiva */
      .tabline{transition:background .2s var(--ease), color .2s var(--ease)}

      @media (prefers-reduced-motion: reduce){
        .page-anim,.stagger>*,.acc-body{animation:none !important}
        .tap,.card-h{transition:none !important}
      }
    `}</style>
  );
}

const FONT = "system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif";

const S = {
  shell: { background: "var(--bg)", color: "var(--ink)", minHeight: "100vh", fontFamily: FONT, fontSize: 15 },
  header: {
    display: "flex", justifyContent: "space-between", alignItems: "center",
    padding: "14px 20px", borderBottom: "1px solid var(--line)", position: "sticky", top: 0,
    background: "rgba(15,20,25,.92)", backdropFilter: "blur(8px)", zIndex: 10, flexWrap: "wrap", gap: 12,
  },
  cross: {
    width: 38, height: 38, borderRadius: 10, background: "var(--cv)", color: "#fff",
    display: "grid", placeItems: "center", fontSize: 28, fontWeight: 800, lineHeight: 1,
  },
  brand: { fontWeight: 800, fontSize: 18, letterSpacing: -0.3 },
  brandSub: { fontSize: 12, color: "var(--ink-soft)" },
  tabs: { display: "flex", background: "var(--panel)", borderRadius: 12, padding: 4, gap: 4 },
  tab: { border: 0, background: "transparent", color: "var(--ink-soft)", padding: "8px 14px", borderRadius: 9, fontSize: 14, fontWeight: 600 },
  tabOn: { background: "var(--cv)", color: "#fff" },

  main: { maxWidth: 980, margin: "0 auto", padding: "26px 18px 60px" },
  footer: { textAlign: "center", color: "var(--ink-soft)", fontSize: 12, padding: "0 0 30px" },

  eyebrow: { fontSize: 12, fontWeight: 700, letterSpacing: 1.5, textTransform: "uppercase", color: "var(--cv)" },
  h2: { fontSize: 26, fontWeight: 800, letterSpacing: -0.5, margin: "6px 0 14px" },
  helper: { color: "var(--ink-soft)", fontSize: 14, lineHeight: 1.5 },

  bigCard: { background: "var(--panel)", border: "1px solid var(--line)", borderRadius: 18, padding: 24 },
  bigSelect: {
    width: "100%", padding: "16px 14px", fontSize: 18, borderRadius: 12,
    background: "var(--panel-2)", color: "var(--ink)", border: "1px solid var(--line)", marginTop: 8,
  },

  turniGrid: { display: "grid", gridTemplateColumns: "repeat(auto-fill,minmax(300px,1fr))", gap: 14 },
  turnoCard: { background: "var(--panel)", border: "1px solid var(--line)", borderRadius: 16, padding: 16 },
  turnoCardDiurna: { background: "rgba(240,168,48,.06)", borderColor: "rgba(240,168,48,.4)" },
  diurnaTag: { fontSize: 12, fontWeight: 700, color: "var(--c-pre)", background: "rgba(240,168,48,.14)", padding: "3px 10px", borderRadius: 12 },
  turnoHead: { display: "flex", justifyContent: "space-between", marginBottom: 12 },
  turnoDate: { fontSize: 18, fontWeight: 800, textTransform: "capitalize" },
  turnoYear: { fontSize: 12, color: "var(--ink-soft)" },
  quickRow: { display: "grid", gridTemplateColumns: "1fr 1fr", gap: 6, marginBottom: 12 },
  quickBtn: { padding: "9px 8px", borderRadius: 10, border: "1px solid var(--line)", background: "var(--panel-2)", color: "var(--ink-soft)", fontSize: 13, fontWeight: 600 },
  quickBtnOn: { background: "var(--cv)", color: "#fff", borderColor: "var(--cv)" },
  halfRow: { display: "flex", gap: 10 },
  halfLabel: { fontSize: 12, color: "var(--ink-soft)", marginBottom: 5, fontWeight: 600 },
  segGroup: { display: "flex", gap: 4, background: "var(--panel-2)", padding: 4, borderRadius: 10 },
  segBtn: { flex: 1, padding: "8px 4px", borderRadius: 7, border: 0, background: "transparent", color: "var(--ink-soft)", fontSize: 13, fontWeight: 600 },
  segBtnOn: { color: "#fff" },
  weNote: { marginTop: 12, fontSize: 12, color: "var(--c-pre)", background: "rgba(240,168,48,.08)", padding: "8px 10px", borderRadius: 8 },

  subnav: { display: "flex", gap: 6, marginBottom: 22, background: "var(--panel)", padding: 5, borderRadius: 12, width: "fit-content", flexWrap: "wrap" },
  subnavBtn: { border: 0, background: "transparent", color: "var(--ink-soft)", padding: "9px 16px", borderRadius: 9, fontWeight: 600, fontSize: 14 },
  subnavOn: { background: "var(--panel-2)", color: "var(--ink)" },

  toolbar: { display: "flex", justifyContent: "space-between", alignItems: "flex-end", gap: 14, marginBottom: 18, flexWrap: "wrap" },
  primaryBtn: { background: "var(--cv)", color: "#fff", border: 0, padding: "12px 18px", borderRadius: 11, fontWeight: 700, fontSize: 14 },
  backupBtn: { background: "var(--panel-2)", color: "var(--ink)", border: "1px solid var(--line)", padding: "12px 18px", borderRadius: 11, fontWeight: 700, fontSize: 14 },
  dangerBtn: { background: "rgba(226,87,76,.12)", color: "var(--c-absent)", border: "1px solid var(--c-absent)", padding: "10px 14px", borderRadius: 10, fontWeight: 700, fontSize: 13 },
  manualTag: { fontSize: 11, color: "var(--ink-soft)", fontStyle: "italic" },
  galleyLastLine: { fontSize: 12, color: "var(--ink-soft)" },
  modalOverlay: { position: "fixed", inset: 0, background: "rgba(0,0,0,.5)", zIndex: 9998, display: "flex", alignItems: "center", justifyContent: "center", padding: 16 },
  modalBox: { background: "var(--panel)", border: "1px solid var(--line)", borderRadius: 18, padding: 20, maxWidth: 380, width: "100%", maxHeight: "90vh", overflowY: "auto" },
  modalClose: { background: "var(--panel-2)", border: "1px solid var(--line)", borderRadius: 8, width: 32, height: 32, color: "var(--ink-soft)", fontSize: 14 },
  calNav: { background: "var(--panel-2)", border: "1px solid var(--line)", borderRadius: 8, width: 36, height: 36, fontSize: 18, color: "var(--ink)" },
  calGrid: { display: "grid", gridTemplateColumns: "repeat(7, 1fr)", gap: 4 },
  calDay: { aspectRatio: "1", background: "var(--panel-2)", border: "1px solid var(--line)", borderRadius: 8, color: "var(--ink)", fontSize: 14, cursor: "pointer" },
  calDaySel: { background: "var(--cv)", color: "#fff", borderColor: "var(--cv)", fontWeight: 800 },
  typeBtn: { flex: 1, background: "var(--panel-2)", border: "1px solid var(--line)", borderRadius: 10, padding: "10px", color: "var(--ink-soft)", fontSize: 14, fontWeight: 700 },
  typeBtnOn: { background: "var(--cv)", color: "#fff", borderColor: "var(--cv)" },

  accordion: { background: "var(--panel)", border: "1px solid var(--line)", borderRadius: 14, overflow: "hidden" },
  accHead: { width: "100%", display: "flex", justifyContent: "space-between", alignItems: "center", padding: "16px 18px", background: "transparent", border: 0, color: "var(--ink)" },
  accDate: { fontSize: 17, fontWeight: 700, textTransform: "capitalize" },
  accBody: { padding: "4px 18px 20px", borderTop: "1px solid var(--line)" },
  badge: { fontSize: 12, fontWeight: 700, border: "1.5px solid", borderRadius: 20, padding: "3px 10px" },
  weNoteCapo: { fontSize: 13, color: "var(--c-pre)", background: "rgba(240,168,48,.08)", padding: "10px 12px", borderRadius: 10, margin: "14px 0" },

  halfTitle: { fontSize: 14, fontWeight: 700, margin: "14px 0 8px", color: "var(--ink)" },
  crewGrid: { display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(240px,1fr))", gap: 12 },
  crewCard: { background: "var(--panel-2)", border: "1px solid var(--line)", borderRadius: 12, padding: 14 },
  crewTitle: { fontSize: 12, fontWeight: 700, textTransform: "uppercase", letterSpacing: 1, color: "var(--ink-soft)", marginBottom: 10 },
  slot: { display: "flex", alignItems: "center", gap: 8, marginBottom: 8 },
  slotLabel: { fontSize: 13, color: "var(--ink-soft)", whiteSpace: "nowrap" },
  slotSelect: { background: "var(--panel)", color: "var(--ink)", border: "1px solid var(--line)", borderRadius: 8, padding: "7px 8px", fontSize: 13, maxWidth: 150 },
  warnDot: { background: "var(--c-pre)", color: "#000", width: 18, height: 18, borderRadius: 18, display: "grid", placeItems: "center", fontWeight: 800, fontSize: 12 },

  galleyBox: { background: "rgba(31,174,90,.06)", border: "1px solid var(--line)", borderRadius: 12, padding: 14, marginTop: 6 },
  galleyTitle: { fontSize: 14, fontWeight: 700, marginBottom: 10 },
  galleyHint: { display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10, flexWrap: "wrap", fontSize: 13, color: "var(--ink-soft)", background: "rgba(31,174,90,.08)", borderRadius: 8, padding: "8px 10px", marginBottom: 10 },
  galleySuggBtn: { background: "var(--cv)", color: "#fff", border: 0, padding: "6px 12px", borderRadius: 8, fontWeight: 700, fontSize: 12 },
  galleyWarn: { fontSize: 11, color: "var(--c-pre)" },
  absDetailBox: { background: "rgba(226,87,76,.05)", border: "1px solid var(--line)", borderRadius: 12, padding: 14, marginTop: 12 },
  absDetailPriv: { fontSize: 11, fontWeight: 400, color: "var(--ink-soft)" },
  absDetailRow: { display: "flex", alignItems: "baseline", gap: 10, flexWrap: "wrap", fontSize: 14 },
  absDetailReason: { fontSize: 12, color: "var(--ink-soft)", background: "var(--panel-2)", padding: "2px 8px", borderRadius: 10 },
  absDetailNote: { fontSize: 13, fontStyle: "italic", color: "var(--c-pre)" },

  addRow: { display: "flex", gap: 8, alignItems: "center", marginBottom: 20, flexWrap: "wrap" },
  checkPill: { display: "flex", alignItems: "center", gap: 6, fontSize: 14, color: "var(--ink-soft)", background: "var(--panel)", padding: "8px 12px", borderRadius: 10, border: "1px solid var(--line)" },
  peopleGrid: { display: "grid", gridTemplateColumns: "repeat(auto-fill,minmax(260px,1fr))", gap: 10 },
  personCard: { display: "flex", alignItems: "center", gap: 10, background: "var(--panel)", border: "1px solid var(--line)", borderRadius: 12, padding: 14 },
  rolePill: { fontSize: 12, padding: "4px 10px", borderRadius: 20, border: "1px solid var(--line)", background: "var(--panel-2)", color: "var(--ink-soft)" },
  rolePillOn: { background: "var(--cv)", color: "#fff", borderColor: "var(--cv)" },
  removeBtn: { background: "transparent", border: 0, color: "var(--ink-soft)", fontSize: 16 },

  rankGrid: { display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(280px,1fr))", gap: 14, marginTop: 10 },
  rankCard: { background: "var(--panel)", border: "1px solid var(--line)", borderRadius: 14, padding: 16 },
  rankTitle: { fontWeight: 700, marginBottom: 12 },
  rankRow: { display: "flex", alignItems: "center", gap: 8, marginBottom: 9 },
  rankPos: { width: 26, textAlign: "center", fontWeight: 700 },
  rankBarWrap: { flex: 1, height: 7, background: "var(--panel-2)", borderRadius: 6, overflow: "hidden", minWidth: 40 },
  rankBar: { height: "100%", background: "var(--cv)", borderRadius: 6 },
  rankVal: { fontSize: 12, color: "var(--ink-soft)", whiteSpace: "nowrap", minWidth: 56, textAlign: "right" },

  // --- nuove funzionalità ---
  alertBanner: {
    display: "flex", gap: 14, alignItems: "flex-start", marginTop: 22,
    background: "linear-gradient(135deg, rgba(226,87,76,.22), rgba(226,87,76,.10))",
    border: "1.5px solid var(--c-absent)", borderRadius: 16, padding: 18,
  },
  alertTurno: { background: "rgba(0,0,0,.22)", borderRadius: 10, padding: 12, marginBottom: 8 },
  subOfferBox: { marginTop: 22, background: "rgba(91,155,240,.08)", border: "1px solid var(--line)", borderRadius: 16, padding: 18 },
  doneTag: { fontSize: 11, fontWeight: 700, color: "var(--c-both)", background: "rgba(31,174,90,.16)", padding: "2px 8px", borderRadius: 12 },
  alertTag: { fontSize: 12, fontWeight: 700, color: "var(--c-absent)", background: "rgba(226,87,76,.14)", padding: "3px 10px", borderRadius: 12 },

  halfTitleRow: { display: "flex", justifyContent: "space-between", alignItems: "center", margin: "14px 0 8px" },
  stepper: { display: "flex", alignItems: "center", gap: 8 },
  stepBtn: { width: 28, height: 28, borderRadius: 8, border: "1px solid var(--line)", background: "var(--panel-2)", color: "var(--ink)", fontSize: 18, lineHeight: 1, display: "grid", placeItems: "center" },
  stepVal: { minWidth: 18, textAlign: "center", fontWeight: 700 },

  alertControlRow: { display: "flex", alignItems: "center", gap: 12, flexWrap: "wrap", marginTop: 6 },
  alertBtn: { border: "1.5px solid var(--c-absent)", background: "transparent", color: "var(--c-absent)", padding: "10px 16px", borderRadius: 11, fontWeight: 700, fontSize: 13 },
  alertBtnOn: { background: "var(--c-absent)", color: "#fff" },
  subsRecap: { background: "rgba(31,174,90,.06)", border: "1px solid var(--line)", borderRadius: 12, padding: 14, marginTop: 12 },
  subRow: { display: "flex", alignItems: "center", gap: 8, fontSize: 14, marginBottom: 6, flexWrap: "wrap" },
  extTag: { fontSize: 11, color: "var(--c-post)", background: "rgba(91,155,240,.12)", padding: "2px 8px", borderRadius: 12 },

  extChip: { fontSize: 12, fontWeight: 600, color: "var(--c-post)", background: "rgba(91,155,240,.14)", border: "1px solid rgba(91,155,240,.4)", padding: "5px 9px", borderRadius: 8, maxWidth: 150, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" },
  extRemove: { background: "transparent", border: 0, color: "var(--ink-soft)", fontSize: 13 },

  // motivo assenza (compagni)
  reasonBox: { marginTop: 12, background: "rgba(226,87,76,.07)", border: "1px solid var(--line)", borderRadius: 10, padding: 12 },
  mealBox: { marginTop: 12, background: "rgba(240,180,41,.08)", border: "1px solid var(--line)", borderRadius: 10, padding: 12 },
  galleyBanner: { display: "flex", gap: 14, alignItems: "flex-start", marginTop: 22, background: "linear-gradient(135deg, rgba(240,180,41,.20), rgba(240,180,41,.08))", border: "1.5px solid var(--c-gold, #f0b429)", borderRadius: 16, padding: 18 },
  galleyBannerRow: { background: "rgba(255,255,255,.5)", borderRadius: 10, padding: "8px 12px", marginBottom: 6 },
  mealPill: { background: "var(--c-both)", color: "#fff", fontSize: 12, fontWeight: 700, padding: "2px 10px", borderRadius: 20 },
  cambusaLine: { marginTop: 12, fontSize: 13, color: "var(--ink-soft)", background: "rgba(240,180,41,.08)", borderRadius: 8, padding: "8px 12px" },
  cambusaLineMe: { color: "#9a6a00", background: "rgba(240,180,41,.20)", fontWeight: 600 },
  emojiBox: { marginTop: 12, background: "var(--panel-2)", border: "1px solid var(--line)", borderRadius: 14, padding: 14 },
  dietBox: { marginTop: 12, background: "rgba(31,174,90,.06)", border: "1px solid var(--line)", borderRadius: 14, padding: 14 },
  emojiToggle: { background: "var(--c-both)", color: "#fff", border: "none", borderRadius: 8, padding: "7px 14px", fontSize: 13, fontWeight: 700 },
  emojiClear: { background: "var(--panel)", color: "var(--ink-soft)", border: "1px solid var(--line)", borderRadius: 8, padding: "7px 11px", fontSize: 13 },
  emojiGrid: { display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(44px, 1fr))", gap: 6, marginTop: 12 },
  emojiCell: { fontSize: 24, padding: "6px 0", borderRadius: 10, border: "1px solid var(--line)", background: "var(--panel)", cursor: "pointer" },
  emojiCellOn: { background: "rgba(31,174,90,.18)", borderColor: "var(--c-both)" },
  mealRow: { display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, flexWrap: "wrap" },
  mealQ: { fontSize: 14, fontWeight: 600, color: "var(--ink)" },
  mealBtn: { padding: "7px 16px", borderRadius: 8, border: "1px solid var(--line)", background: "var(--panel-2)", color: "var(--ink-soft)", fontSize: 14, fontWeight: 700 },
  mealBtnYes: { background: "var(--c-both)", color: "#fff", borderColor: "var(--c-both)" },
  mealBtnNo: { background: "var(--c-absent)", color: "#fff", borderColor: "var(--c-absent)" },
  reasonRow: { display: "grid", gridTemplateColumns: "1fr 1fr", gap: 6 },
  reasonBtn: { padding: "8px 6px", borderRadius: 8, border: "1px solid var(--line)", background: "var(--panel-2)", color: "var(--ink-soft)", fontSize: 13, fontWeight: 600 },
  reasonBtnOn: { background: "var(--c-absent)", color: "#fff", borderColor: "var(--c-absent)" },

  // dimensione equipaggio
  crewHeadRow: { display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 8, gap: 8 },
  crewNameInput: { flex: 1, minWidth: 0, background: "var(--panel)", color: "var(--cv)", border: "1px solid var(--line)", borderRadius: 8, padding: "6px 8px", fontSize: 14, fontWeight: 700 },
  crewTimesRow: { display: "flex", gap: 8, marginBottom: 10 },
  crewTimeField: { flex: 1, minWidth: 0, display: "flex", flexDirection: "column", gap: 3 },
  crewTimeLbl: { fontSize: 10.5, color: "var(--ink-soft)", fontWeight: 600 },
  crewTimeInput: { flex: 1, minWidth: 0, background: "var(--panel)", color: "var(--ink-soft)", border: "1px solid var(--line)", borderRadius: 8, padding: "6px 8px", fontSize: 12 },
  centralinoBox: { background: "rgba(91,155,240,.06)", border: "1px solid var(--line)", borderRadius: 12, padding: 14, marginTop: 12 },
  centralinoHalfRow: { display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 6, gap: 8 },
  centralinoHalfLabel: { fontSize: 13, fontWeight: 600, color: "var(--ink)" },
  sheetTimes: { fontSize: 12, color: "var(--ink-soft)", marginBottom: 8 },
  sheetCentralino: { fontSize: 14, background: "var(--panel-2)", border: "1px solid var(--line)", borderRadius: 10, padding: "10px 12px" },
  sizeToggle: { display: "flex", gap: 3, background: "var(--panel)", borderRadius: 8, padding: 3 },
  sizeBtn: { width: 26, height: 24, borderRadius: 6, border: 0, background: "transparent", color: "var(--ink-soft)", fontSize: 13, fontWeight: 700 },
  sizeBtnOn: { background: "var(--cv)", color: "#fff" },
  shapeRow: { display: "flex", flexWrap: "wrap", alignItems: "center", gap: 8, marginBottom: 10 },
  shapeBtn: { padding: "6px 10px", borderRadius: 999, border: "1px solid var(--line)", background: "var(--panel-2)", color: "var(--ink-soft)", fontSize: 12.5, fontWeight: 700, whiteSpace: "nowrap" },
  shapeBtnOn: { background: "var(--cv)", borderColor: "var(--cv)", color: "#fff" },
  soccStepper: { display: "flex", alignItems: "center", gap: 6, marginLeft: "auto" },
  soccStepLbl: { fontSize: 12.5, fontWeight: 700, color: "var(--ink-soft)" },

  // permesso
  permTag: { fontSize: 11, fontWeight: 700, color: "var(--c-post)", marginLeft: 6 },
  hideLabel: { fontSize: 11, color: "var(--ink-soft)", alignSelf: "center" },
  repTable: { borderCollapse: "collapse", width: "100%", fontSize: 13, minWidth: 640 },
  repTh: { background: "var(--panel-2)", color: "var(--ink-soft)", fontWeight: 700, padding: "8px 10px", textAlign: "center", borderBottom: "1px solid var(--line)", whiteSpace: "nowrap" },
  repThHot: { background: "rgba(240,168,48,.18)", color: "var(--c-pre)" },
  repTd: { padding: "6px 8px", textAlign: "center", borderBottom: "1px solid var(--line)", color: "var(--ink)" },
  repTdHot: { background: "rgba(240,168,48,.06)" },
  repInput: { width: 52, background: "var(--panel)", color: "var(--ink)", border: "1px solid var(--line)", borderRadius: 6, padding: "4px 6px", textAlign: "center", fontSize: 13 },
  f3d3Box: { display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap", background: "rgba(155,120,240,.06)", border: "1px solid var(--line)", borderRadius: 12, padding: 12, marginTop: 12 },
  f3d3Label: { fontSize: 13, fontWeight: 600, color: "var(--ink)" },
  f3d3Btn: { background: "var(--panel-2)", color: "var(--ink-soft)", border: "1px solid var(--line)", padding: "5px 10px", borderRadius: 8, fontSize: 12 },
  f3d3BtnOn: { background: "#7c5cf0", color: "#fff", borderColor: "#7c5cf0", fontWeight: 700 },
  f3d3Active: { fontSize: 11, color: "#9b78f0", fontWeight: 700 },
  f3d3QuickBtn: { background: "rgba(124,92,240,.12)", color: "#7c5cf0", border: "1px solid rgba(124,92,240,.35)", borderRadius: 8, padding: "5px 10px", fontSize: 12, fontWeight: 700 },
  capoNoteBox: { background: "rgba(240,168,48,.06)", border: "1px solid var(--line)", borderRadius: 12, padding: 12, marginTop: 12 },
  capoNoteArea: { width: "100%", marginTop: 8, background: "var(--panel)", color: "var(--ink)", border: "1px solid var(--line)", borderRadius: 8, padding: 10, fontSize: 14, fontFamily: "inherit", resize: "vertical", boxSizing: "border-box" },
  hotHint: { fontSize: 10, fontWeight: 400, color: "var(--ink-soft)", marginLeft: 8 },
  d3Row: { display: "flex", alignItems: "center", gap: 10, fontSize: 13, background: "var(--panel-2)", borderRadius: 8, padding: "6px 10px" },

  // pubblicazione
  publishBox: { background: "var(--panel-2)", border: "1px solid var(--line)", borderRadius: 12, padding: 14, marginTop: 12 },
  publishTitle: { fontSize: 14, fontWeight: 700, marginBottom: 8 },
  publishMsg: { width: "100%", background: "var(--panel)", color: "var(--ink)", border: "1px solid var(--line)", borderRadius: 8, padding: "10px 12px", fontSize: 14, resize: "vertical", fontFamily: "inherit" },
  ghostBtn: { background: "transparent", color: "var(--ink)", border: "1px solid var(--line)", padding: "12px 16px", borderRadius: 11, fontWeight: 600, fontSize: 14 },
  noResp: { marginTop: 10, fontSize: 13, color: "var(--c-pre)", background: "rgba(240,168,48,.08)", padding: "8px 10px", borderRadius: 8 },

  // foglio (in-app)
  sheet: { background: "var(--panel)", border: "1px solid var(--line)", borderRadius: 16, padding: 18 },
  sheetTitle: { fontSize: 18, fontWeight: 800, marginBottom: 14, paddingBottom: 10, borderBottom: "2px solid var(--cv)" },
  calBtn: { background: "var(--c-post)", color: "#fff", border: "none", borderRadius: 10, padding: "9px 14px", fontSize: 14, fontWeight: 700 },
  calHint: { display: "block", fontSize: 11, color: "var(--ink-soft)", marginTop: 5 },
  calWarn: { background: "rgba(240,168,48,.14)", border: "1px solid rgba(240,168,48,.45)", borderRadius: 10, padding: "9px 12px", fontSize: 13, color: "var(--ink)", marginBottom: 10 },
  f3d3Badge: { background: "rgba(124,92,240,.12)", border: "1px solid rgba(124,92,240,.35)", borderRadius: 10, padding: "10px 14px", fontSize: 13.5, color: "var(--ink)", marginBottom: 14 },
  sheetHalf: { fontSize: 14, fontWeight: 700, color: "var(--cv)", margin: "0 0 8px" },
  sheetCrews: { display: "flex", flexWrap: "wrap", gap: 10 },
  sheetCrew: { flex: 1, minWidth: 200, background: "var(--panel-2)", border: "1px solid var(--line)", borderRadius: 10, padding: 12 },
  sheetCrewN: { fontSize: 11, textTransform: "uppercase", letterSpacing: 1, color: "var(--ink-soft)", fontWeight: 700, marginBottom: 6 },
  sheetSlot: { display: "flex", gap: 8, fontSize: 13, padding: "2px 0" },
  sheetRole: { color: "var(--ink-soft)", minWidth: 84 },
  sheetExt: { color: "var(--c-post)", fontSize: 11 },
  absGroup: { minWidth: 130 },
  absGroupTitle: { fontWeight: 700, fontSize: 13, marginBottom: 4 },
  absName: { fontSize: 13, color: "var(--ink-soft)" },
  sheetMsg: { marginTop: 16, padding: "12px 14px", background: "rgba(31,174,90,.08)", borderLeft: "3px solid var(--cv)", borderRadius: 6, fontStyle: "italic", fontSize: 14 },

  notifBtn: { background: "var(--panel-2)", color: "var(--ink)", border: "1px solid var(--cv)", padding: "10px 16px", borderRadius: 11, fontWeight: 700, fontSize: 14 },
  notifBar: { fontSize: 13, color: "var(--ink-soft)", background: "var(--panel-2)", border: "1px solid var(--line)", borderRadius: 10, padding: "10px 12px", marginBottom: 8 },
};

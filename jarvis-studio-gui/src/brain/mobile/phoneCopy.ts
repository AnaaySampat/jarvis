/**
 * The phone home screen's own words, in the language chosen in Settings.
 *
 * Only the home and its composer: the deeper screens (Settings, Memory, Docs) are still
 * English, so this file is deliberately the smallest place that makes the phone feel
 * Italian rather than a half-translated interface. Add a screen here when it is covered
 * end to end, not a string at a time.
 */

import type { Language } from "./language";

export interface PhoneCopy {
  morning: string;
  afternoon: string;
  evening: string;
  brief: string;
  listening: string;
  thinking: string;
  working: string;
  speaking: string;
  starters: readonly { text: string; icon: string }[];
  thingsToTry: string;
  askName: (name: string) => string;
  wakeHint: string;
  searchWebFor: string;
  webChipAria: string;
  openChat: string;
  clear: string;
  talk: string;
  sendNow: string;
  send: string;
  stop: string;
  moreTitle: string;
  backLabel: string;
  runRoutineAria: string;
  runNow: string;
  editRoutines: string;
  makeRoutine: string;
  inIdeas: string;
  moreForRequestAria: string;
  photoTitle: string;
  photoSub: string;
  withText: (text: string) => string;
  searchWeb: string;
  searchWebSub: string;
  routines: string;
  savedRoutines: (count: number) => string;
  noneYet: string;
}

const EN: PhoneCopy = {
  morning: "Good morning",
  afternoon: "Good afternoon",
  evening: "Good evening",
  brief: "What can I do for you?",
  listening: "Listening…",
  thinking: "Thinking…",
  working: "Working on it…",
  speaking: "Speaking…",
  starters: [
    { text: "Turn on the flashlight", icon: "sun" },
    { text: "Set a timer for 5 minutes", icon: "hourglass" },
    { text: "Open YouTube", icon: "video" },
  ],
  thingsToTry: "Things to try",
  askName: (name) => `Ask ${name}`,
  wakeHint: "Ask, or say “Hey Jarvis”",
  searchWebFor: "Search the web for…",
  webChipAria: "Web search on for the next request. Turn it off",
  openChat: "Open chat",
  clear: "Clear",
  talk: "Talk",
  sendNow: "Send now",
  send: "Send",
  stop: "Stop",
  moreTitle: "More",
  backLabel: "Routines",
  runRoutineAria: "Run a routine",
  runNow: "Run it now",
  editRoutines: "Edit routines",
  makeRoutine: "Make a routine",
  inIdeas: "In Ideas",
  moreForRequestAria: "More for this request",
  photoTitle: "Ask about a photo or file",
  photoSub: "A photo, a PDF, or a text file",
  withText: (text) => `With “${text}”`,
  searchWeb: "Search the web",
  searchWebSub: "For your next request, then it turns off",
  routines: "Routines",
  savedRoutines: (count) => `${count} saved, one tap to run`,
  noneYet: "None yet",
};

const IT: PhoneCopy = {
  morning: "Buongiorno",
  afternoon: "Buon pomeriggio",
  evening: "Buonasera",
  brief: "Cosa posso fare per te?",
  listening: "In ascolto…",
  thinking: "Sto pensando…",
  working: "Ci sto lavorando…",
  speaking: "Sto parlando…",
  starters: [
    { text: "Accendi la torcia", icon: "sun" },
    { text: "Imposta un timer di 5 minuti", icon: "hourglass" },
    { text: "Apri YouTube", icon: "video" },
  ],
  thingsToTry: "Cose da provare",
  askName: (name) => `Chiedi a ${name}`,
  wakeHint: "Chiedi, o dì “Hey Jarvis”",
  searchWebFor: "Cerca sul web…",
  webChipAria: "Ricerca web attiva per la prossima richiesta. Disattivala",
  openChat: "Apri la chat",
  clear: "Pulisci",
  talk: "Parla",
  sendNow: "Invia ora",
  send: "Invia",
  stop: "Ferma",
  moreTitle: "Altro",
  backLabel: "Routine",
  runRoutineAria: "Esegui una routine",
  runNow: "Esegui ora",
  editRoutines: "Modifica routine",
  makeRoutine: "Crea una routine",
  inIdeas: "In Idee",
  moreForRequestAria: "Altro per questa richiesta",
  photoTitle: "Chiedi su una foto o un file",
  photoSub: "Una foto, un PDF o un file di testo",
  withText: (text) => `Con “${text}”`,
  searchWeb: "Cerca sul web",
  searchWebSub: "Per la prossima richiesta, poi si spegne",
  routines: "Routine",
  savedRoutines: (count) => `${count} salvat${count === 1 ? "a" : "e"}, un tocco per eseguire`,
  noneYet: "Nessuna",
};

export function phoneCopy(language: Language): PhoneCopy {
  return language === "it" ? IT : EN;
}

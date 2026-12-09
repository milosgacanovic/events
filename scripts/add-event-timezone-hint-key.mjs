#!/usr/bin/env node
// Adds the "times are in the event's timezone" hint shown under Start/End.
// Inserted after manage.eventForm.timezone (no re-sorting, small diffs).
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const messagesDir = path.join(__dirname, "../apps/web/i18n/messages");
const KEY = "manage.eventForm.timesInTimezone";
const ANCHOR = "manage.eventForm.timezone";

const T = {
  en: "Start and end are in the event’s timezone: {timezone}",
  ar: "البداية والنهاية بتوقيت الحدث: {timezone}",
  cs: "Začátek a konec jsou v časovém pásmu akce: {timezone}",
  da: "Start og slut er i begivenhedens tidszone: {timezone}",
  de: "Beginn und Ende sind in der Zeitzone der Veranstaltung: {timezone}",
  el: "Η έναρξη και η λήξη είναι στη ζώνη ώρας της εκδήλωσης: {timezone}",
  es: "El inicio y el fin están en la zona horaria del evento: {timezone}",
  fi: "Alku ja loppu ovat tapahtuman aikavyöhykkeellä: {timezone}",
  fr: "Le début et la fin sont dans le fuseau horaire de l’événement : {timezone}",
  he: "ההתחלה והסיום הם באזור הזמן של האירוע: {timezone}",
  hi: "शुरू और समाप्ति इवेंट के समय क्षेत्र में हैं: {timezone}",
  hr: "Početak i kraj su u vremenskoj zoni događaja: {timezone}",
  hu: "A kezdés és a befejezés az esemény időzónájában van: {timezone}",
  id: "Mulai dan selesai dalam zona waktu acara: {timezone}",
  is: "Upphaf og lok eru á tímabelti viðburðarins: {timezone}",
  it: "Inizio e fine sono nel fuso orario dell’evento: {timezone}",
  ja: "開始・終了はイベントのタイムゾーンです：{timezone}",
  ka: "დაწყება და დასრულება ღონისძიების დროის სარტყელშია: {timezone}",
  ko: "시작과 종료는 이벤트 시간대 기준입니다: {timezone}",
  nl: "Begin en einde zijn in de tijdzone van het evenement: {timezone}",
  no: "Start og slutt er i arrangementets tidssone: {timezone}",
  pl: "Początek i koniec są w strefie czasowej wydarzenia: {timezone}",
  pt: "Início e fim estão no fuso horário do evento: {timezone}",
  ro: "Începutul și sfârșitul sunt în fusul orar al evenimentului: {timezone}",
  ru: "Начало и окончание указаны в часовом поясе события: {timezone}",
  sk: "Začiatok a koniec sú v časovom pásme podujatia: {timezone}",
  sl: "Začetek in konec sta v časovnem pasu dogodka: {timezone}",
  sr: "Početak i kraj su u vremenskoj zoni događaja: {timezone}",
  sv: "Start och slut är i evenemangets tidszon: {timezone}",
  th: "เวลาเริ่มและสิ้นสุดเป็นเขตเวลาของกิจกรรม: {timezone}",
  tr: "Başlangıç ve bitiş etkinliğin saat diliminde: {timezone}",
  uk: "Початок і кінець вказано в часовому поясі події: {timezone}",
  vi: "Giờ bắt đầu và kết thúc theo múi giờ của sự kiện: {timezone}",
  zh: "开始和结束时间为活动所在时区：{timezone}",
  zu: "Ukuqala nokuphela kusesikhathini sendawo somcimbi: {timezone}",
};

const files = fs.readdirSync(messagesDir).filter((f) => f.endsWith(".json"));
let updated = 0;
for (const file of files) {
  const locale = file.replace(/\.json$/, "");
  const value = T[locale];
  if (!value) throw new Error(`No translation for ${locale}`);
  const filePath = path.join(messagesDir, file);
  const entries = Object.entries(JSON.parse(fs.readFileSync(filePath, "utf-8")));
  const existing = entries.findIndex(([k]) => k === KEY);
  if (existing >= 0) {
    if (entries[existing][1] === value) continue;
    entries[existing][1] = value;
  } else {
    const anchor = entries.findIndex(([k]) => k === ANCHOR);
    entries.splice(anchor >= 0 ? anchor + 1 : entries.length, 0, [KEY, value]);
  }
  fs.writeFileSync(filePath, JSON.stringify(Object.fromEntries(entries), null, 2) + "\n");
  updated++;
}
console.log(`Done: ${updated} of ${files.length} locale files updated.`);

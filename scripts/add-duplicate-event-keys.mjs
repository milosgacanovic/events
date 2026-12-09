#!/usr/bin/env node
// Adds the Manage "Duplicate event" strings to every locale file.
// Keys are inserted next to related keys (no re-sorting) to keep diffs small.
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const messagesDir = path.join(__dirname, "../apps/web/i18n/messages");

// key -> anchor key it is inserted after
const ANCHORS = {
  "manage.eventCard.duplicate": "manage.eventCard.publish",
  "manage.eventForm.duplicateEvent": "manage.eventForm.createEvent",
  "manage.eventForm.duplicateNotice": "manage.eventForm.duplicateEvent",
  "manage.eventForm.duplicateNewDate": "manage.eventForm.duplicateNotice",
  "manage.eventForm.duplicateJoinSeries": "manage.eventForm.duplicateNewDate",
};

// [duplicate, duplicateEvent, duplicateNotice ({title}), duplicateNewDate, duplicateJoinSeries]
const T = {
  en: ["Duplicate", "Duplicate event", "Copied from “{title}”. Pick a new date before saving.", "New date", "Show together with the original as one series"],
  ar: ["تكرار", "تكرار الحدث", "منسوخ من «{title}». اختر تاريخًا جديدًا قبل الحفظ.", "التاريخ الجديد", "اعرضه مع الحدث الأصلي كسلسلة واحدة"],
  cs: ["Duplikovat", "Duplikovat akci", "Zkopírováno z „{title}“. Před uložením vyberte nové datum.", "Nové datum", "Zobrazit spolu s originálem jako jednu sérii"],
  da: ["Dupliker", "Dupliker begivenhed", "Kopieret fra “{title}”. Vælg en ny dato, før du gemmer.", "Ny dato", "Vis sammen med originalen som én serie"],
  de: ["Duplizieren", "Veranstaltung duplizieren", "Kopiert von „{title}“. Wählen Sie vor dem Speichern ein neues Datum.", "Neues Datum", "Zusammen mit dem Original als eine Reihe anzeigen"],
  el: ["Αντιγραφή", "Αντιγραφή εκδήλωσης", "Αντιγράφηκε από «{title}». Επιλέξτε νέα ημερομηνία πριν την αποθήκευση.", "Νέα ημερομηνία", "Εμφάνιση μαζί με το πρωτότυπο ως μία σειρά"],
  es: ["Duplicar", "Duplicar evento", "Copiado de «{title}». Elige una nueva fecha antes de guardar.", "Nueva fecha", "Mostrar junto con el original como una sola serie"],
  fi: ["Monista", "Monista tapahtuma", "Kopioitu tapahtumasta ”{title}”. Valitse uusi päivämäärä ennen tallentamista.", "Uusi päivämäärä", "Näytä alkuperäisen kanssa yhtenä sarjana"],
  fr: ["Dupliquer", "Dupliquer l’événement", "Copié depuis « {title} ». Choisissez une nouvelle date avant d’enregistrer.", "Nouvelle date", "Afficher avec l’original comme une seule série"],
  he: ["שכפול", "שכפול אירוע", "הועתק מ„{title}”. בחרו תאריך חדש לפני השמירה.", "תאריך חדש", "הצגה יחד עם המקור כסדרה אחת"],
  hi: ["डुप्लिकेट", "इवेंट डुप्लिकेट करें", "“{title}” से कॉपी किया गया। सहेजने से पहले नई तारीख चुनें।", "नई तारीख", "मूल के साथ एक श्रृंखला के रूप में दिखाएँ"],
  hr: ["Dupliciraj", "Dupliciraj događaj", "Kopirano iz „{title}”. Prije spremanja odaberite novi datum.", "Novi datum", "Prikaži zajedno s izvornikom kao jedan niz"],
  hu: ["Másolás", "Esemény másolása", "Másolva innen: „{title}”. Mentés előtt válasszon új dátumot.", "Új dátum", "Megjelenítés az eredetivel együtt egy sorozatként"],
  id: ["Duplikat", "Duplikat acara", "Disalin dari “{title}”. Pilih tanggal baru sebelum menyimpan.", "Tanggal baru", "Tampilkan bersama acara asli sebagai satu seri"],
  is: ["Afrita", "Afrita viðburð", "Afritað af „{title}“. Veldu nýja dagsetningu áður en þú vistar.", "Ný dagsetning", "Sýna með upprunalega viðburðinum sem eina röð"],
  it: ["Duplica", "Duplica evento", "Copiato da “{title}”. Scegli una nuova data prima di salvare.", "Nuova data", "Mostra insieme all’originale come un’unica serie"],
  ja: ["複製", "イベントを複製", "「{title}」からコピーしました。保存する前に新しい日付を選んでください。", "新しい日付", "元のイベントと同じシリーズとして表示"],
  ka: ["დუბლირება", "ღონისძიების დუბლირება", "დაკოპირებულია „{title}“-დან. შენახვამდე აირჩიეთ ახალი თარიღი.", "ახალი თარიღი", "ორიგინალთან ერთად ერთ სერიად ჩვენება"],
  ko: ["복제", "이벤트 복제", "“{title}”에서 복사했습니다. 저장하기 전에 새 날짜를 선택하세요.", "새 날짜", "원본과 함께 하나의 시리즈로 표시"],
  nl: ["Dupliceren", "Evenement dupliceren", "Gekopieerd van ‘{title}’. Kies een nieuwe datum voordat u opslaat.", "Nieuwe datum", "Samen met het origineel als één reeks tonen"],
  no: ["Dupliser", "Dupliser arrangement", "Kopiert fra «{title}». Velg en ny dato før du lagrer.", "Ny dato", "Vis sammen med originalen som én serie"],
  pl: ["Duplikuj", "Duplikuj wydarzenie", "Skopiowano z „{title}”. Przed zapisaniem wybierz nową datę.", "Nowa data", "Pokaż razem z oryginałem jako jedną serię"],
  pt: ["Duplicar", "Duplicar evento", "Copiado de “{title}”. Escolha uma nova data antes de salvar.", "Nova data", "Mostrar junto com o original como uma única série"],
  ro: ["Duplică", "Duplică evenimentul", "Copiat din „{title}”. Alegeți o dată nouă înainte de a salva.", "Dată nouă", "Afișează împreună cu originalul ca o singură serie"],
  ru: ["Дублировать", "Дублировать событие", "Скопировано из «{title}». Перед сохранением выберите новую дату.", "Новая дата", "Показывать вместе с оригиналом как одну серию"],
  sk: ["Duplikovať", "Duplikovať podujatie", "Skopírované z „{title}“. Pred uložením vyberte nový dátum.", "Nový dátum", "Zobraziť spolu s originálom ako jednu sériu"],
  sl: ["Podvoji", "Podvoji dogodek", "Kopirano iz »{title}«. Pred shranjevanjem izberite nov datum.", "Nov datum", "Prikaži skupaj z izvirnikom kot eno serijo"],
  sr: ["Dupliraj", "Dupliraj događaj", "Kopirano iz „{title}”. Izaberite novi datum pre čuvanja.", "Novi datum", "Prikaži zajedno sa originalom kao jednu seriju"],
  sv: ["Duplicera", "Duplicera evenemang", "Kopierat från ”{title}”. Välj ett nytt datum innan du sparar.", "Nytt datum", "Visa tillsammans med originalet som en serie"],
  th: ["ทำซ้ำ", "ทำซ้ำกิจกรรม", "คัดลอกจาก “{title}” เลือกวันที่ใหม่ก่อนบันทึก", "วันที่ใหม่", "แสดงร่วมกับต้นฉบับเป็นซีรีส์เดียวกัน"],
  tr: ["Kopyala", "Etkinliği kopyala", "“{title}” etkinliğinden kopyalandı. Kaydetmeden önce yeni bir tarih seçin.", "Yeni tarih", "Orijinalle birlikte tek bir seri olarak göster"],
  uk: ["Дублювати", "Дублювати подію", "Скопійовано з «{title}». Перед збереженням виберіть нову дату.", "Нова дата", "Показувати разом з оригіналом як одну серію"],
  vi: ["Nhân bản", "Nhân bản sự kiện", "Đã sao chép từ “{title}”. Hãy chọn ngày mới trước khi lưu.", "Ngày mới", "Hiển thị cùng sự kiện gốc như một chuỗi"],
  zh: ["复制", "复制活动", "已从“{title}”复制。保存前请选择新日期。", "新日期", "与原活动合并显示为同一系列"],
  zu: ["Phinda", "Phinda umcimbi", "Kukopishwe ku-“{title}”. Khetha usuku olusha ngaphambi kokulondoloza.", "Usuku olusha", "Bonisa kanye nowokuqala njengochungechunge olulodwa"],
};

const KEYS = Object.keys(ANCHORS);
const files = fs.readdirSync(messagesDir).filter((f) => f.endsWith(".json"));
let updated = 0;
for (const file of files) {
  const locale = file.replace(/\.json$/, "");
  const values = T[locale];
  if (!values) throw new Error(`No translations for locale ${locale}`);
  const filePath = path.join(messagesDir, file);
  let entries = Object.entries(JSON.parse(fs.readFileSync(filePath, "utf-8")));
  let changed = false;
  KEYS.forEach((key, i) => {
    const existing = entries.findIndex(([k]) => k === key);
    if (existing >= 0) {
      if (entries[existing][1] !== values[i]) { entries[existing][1] = values[i]; changed = true; }
      return;
    }
    const anchor = entries.findIndex(([k]) => k === ANCHORS[key]);
    const at = anchor >= 0 ? anchor + 1 : entries.length;
    entries.splice(at, 0, [key, values[i]]);
    changed = true;
  });
  if (changed) {
    fs.writeFileSync(filePath, JSON.stringify(Object.fromEntries(entries), null, 2) + "\n");
    updated++;
  }
}
console.log(`Done: ${updated} of ${files.length} locale files updated.`);

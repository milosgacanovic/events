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
  "manage.eventForm.duplicateJoinSeriesHint": "manage.eventForm.duplicateJoinSeries",
};

// [duplicate, duplicateEvent, duplicateNotice ({title}), duplicateNewDate, duplicateJoinSeries, duplicateJoinSeriesHint]
const T = {
  en: ["Duplicate", "Duplicate event", "Copied from “{title}”. Pick a new date before saving.", "New date", "Show together with the original as one series", "Ticked: search shows one card for both dates. Unticked: each event gets its own card."],
  ar: ["تكرار", "تكرار الحدث", "منسوخ من «{title}». اختر تاريخًا جديدًا قبل الحفظ.", "التاريخ الجديد", "اعرضه مع الحدث الأصلي كسلسلة واحدة", "عند التحديد: يعرض البحث بطاقة واحدة للتاريخين. بدون تحديد: لكل حدث بطاقته الخاصة."],
  cs: ["Duplikovat", "Duplikovat akci", "Zkopírováno z „{title}“. Před uložením vyberte nové datum.", "Nové datum", "Zobrazit spolu s originálem jako jednu sérii", "Zaškrtnuto: vyhledávání ukáže jednu kartu pro oba termíny. Nezaškrtnuto: každá akce má vlastní kartu."],
  da: ["Dupliker", "Dupliker begivenhed", "Kopieret fra “{title}”. Vælg en ny dato, før du gemmer.", "Ny dato", "Vis sammen med originalen som én serie", "Markeret: søgningen viser ét kort for begge datoer. Ikke markeret: hver begivenhed får sit eget kort."],
  de: ["Duplizieren", "Veranstaltung duplizieren", "Kopiert von „{title}“. Wählen Sie vor dem Speichern ein neues Datum.", "Neues Datum", "Zusammen mit dem Original als eine Reihe anzeigen", "Angehakt: Die Suche zeigt eine Karte für beide Termine. Nicht angehakt: Jede Veranstaltung erhält eine eigene Karte."],
  el: ["Αντιγραφή", "Αντιγραφή εκδήλωσης", "Αντιγράφηκε από «{title}». Επιλέξτε νέα ημερομηνία πριν την αποθήκευση.", "Νέα ημερομηνία", "Εμφάνιση μαζί με το πρωτότυπο ως μία σειρά", "Επιλεγμένο: η αναζήτηση δείχνει μία κάρτα και για τις δύο ημερομηνίες. Μη επιλεγμένο: κάθε εκδήλωση έχει δική της κάρτα."],
  es: ["Duplicar", "Duplicar evento", "Copiado de «{title}». Elige una nueva fecha antes de guardar.", "Nueva fecha", "Mostrar junto con el original como una sola serie", "Marcado: la búsqueda muestra una sola tarjeta para ambas fechas. Sin marcar: cada evento tiene su propia tarjeta."],
  fi: ["Monista", "Monista tapahtuma", "Kopioitu tapahtumasta ”{title}”. Valitse uusi päivämäärä ennen tallentamista.", "Uusi päivämäärä", "Näytä alkuperäisen kanssa yhtenä sarjana", "Valittuna: haku näyttää yhden kortin molemmille päivämäärille. Ilman valintaa: jokainen tapahtuma saa oman korttinsa."],
  fr: ["Dupliquer", "Dupliquer l’événement", "Copié depuis « {title} ». Choisissez une nouvelle date avant d’enregistrer.", "Nouvelle date", "Afficher avec l’original comme une seule série", "Coché : la recherche affiche une seule carte pour les deux dates. Décoché : chaque événement a sa propre carte."],
  he: ["שכפול", "שכפול אירוע", "הועתק מ„{title}”. בחרו תאריך חדש לפני השמירה.", "תאריך חדש", "הצגה יחד עם המקור כסדרה אחת", "מסומן: החיפוש מציג כרטיס אחד לשני התאריכים. לא מסומן: לכל אירוע כרטיס משלו."],
  hi: ["डुप्लिकेट", "इवेंट डुप्लिकेट करें", "“{title}” से कॉपी किया गया। सहेजने से पहले नई तारीख चुनें।", "नई तारीख", "मूल के साथ एक श्रृंखला के रूप में दिखाएँ", "चुना हुआ: खोज दोनों तारीखों के लिए एक ही कार्ड दिखाती है। न चुना हुआ: हर इवेंट का अपना कार्ड होता है।"],
  hr: ["Dupliciraj", "Dupliciraj događaj", "Kopirano iz „{title}”. Prije spremanja odaberite novi datum.", "Novi datum", "Prikaži zajedno s izvornikom kao jedan niz", "Označeno: pretraga prikazuje jednu karticu za oba datuma. Neoznačeno: svaki događaj dobiva svoju karticu."],
  hu: ["Másolás", "Esemény másolása", "Másolva innen: „{title}”. Mentés előtt válasszon új dátumot.", "Új dátum", "Megjelenítés az eredetivel együtt egy sorozatként", "Bejelölve: a keresés egy kártyát mutat mindkét időpontra. Bejelöletlenül: minden esemény saját kártyát kap."],
  id: ["Duplikat", "Duplikat acara", "Disalin dari “{title}”. Pilih tanggal baru sebelum menyimpan.", "Tanggal baru", "Tampilkan bersama acara asli sebagai satu seri", "Dicentang: pencarian menampilkan satu kartu untuk kedua tanggal. Tidak dicentang: setiap acara mendapat kartunya sendiri."],
  is: ["Afrita", "Afrita viðburð", "Afritað af „{title}“. Veldu nýja dagsetningu áður en þú vistar.", "Ný dagsetning", "Sýna með upprunalega viðburðinum sem eina röð", "Hakað: leitin sýnir eitt spjald fyrir báðar dagsetningar. Óhakað: hver viðburður fær sitt eigið spjald."],
  it: ["Duplica", "Duplica evento", "Copiato da “{title}”. Scegli una nuova data prima di salvare.", "Nuova data", "Mostra insieme all’originale come un’unica serie", "Selezionato: la ricerca mostra una sola scheda per entrambe le date. Non selezionato: ogni evento ha la propria scheda."],
  ja: ["複製", "イベントを複製", "「{title}」からコピーしました。保存する前に新しい日付を選んでください。", "新しい日付", "元のイベントと同じシリーズとして表示", "オン：検索では両方の日程が1枚のカードにまとまります。オフ：各イベントが個別のカードになります。"],
  ka: ["დუბლირება", "ღონისძიების დუბლირება", "დაკოპირებულია „{title}“-დან. შენახვამდე აირჩიეთ ახალი თარიღი.", "ახალი თარიღი", "ორიგინალთან ერთად ერთ სერიად ჩვენება", "მონიშნული: ძიება ორივე თარიღისთვის ერთ ბარათს აჩვენებს. მოუნიშნავი: თითოეულ ღონისძიებას საკუთარი ბარათი აქვს."],
  ko: ["복제", "이벤트 복제", "“{title}”에서 복사했습니다. 저장하기 전에 새 날짜를 선택하세요.", "새 날짜", "원본과 함께 하나의 시리즈로 표시", "선택 시: 검색에서 두 날짜가 카드 하나로 표시됩니다. 선택 안 함: 각 이벤트가 별도의 카드로 표시됩니다."],
  nl: ["Dupliceren", "Evenement dupliceren", "Gekopieerd van ‘{title}’. Kies een nieuwe datum voordat u opslaat.", "Nieuwe datum", "Samen met het origineel als één reeks tonen", "Aangevinkt: de zoekresultaten tonen één kaart voor beide datums. Niet aangevinkt: elk evenement krijgt een eigen kaart."],
  no: ["Dupliser", "Dupliser arrangement", "Kopiert fra «{title}». Velg en ny dato før du lagrer.", "Ny dato", "Vis sammen med originalen som én serie", "Avkrysset: søket viser ett kort for begge datoene. Ikke avkrysset: hvert arrangement får sitt eget kort."],
  pl: ["Duplikuj", "Duplikuj wydarzenie", "Skopiowano z „{title}”. Przed zapisaniem wybierz nową datę.", "Nowa data", "Pokaż razem z oryginałem jako jedną serię", "Zaznaczone: wyszukiwarka pokaże jedną kartę dla obu terminów. Niezaznaczone: każde wydarzenie ma własną kartę."],
  pt: ["Duplicar", "Duplicar evento", "Copiado de “{title}”. Escolha uma nova data antes de salvar.", "Nova data", "Mostrar junto com o original como uma única série", "Marcado: a pesquisa mostra um único cartão para as duas datas. Desmarcado: cada evento tem o seu próprio cartão."],
  ro: ["Duplică", "Duplică evenimentul", "Copiat din „{title}”. Alegeți o dată nouă înainte de a salva.", "Dată nouă", "Afișează împreună cu originalul ca o singură serie", "Bifat: căutarea afișează un singur card pentru ambele date. Nebifat: fiecare eveniment are propriul card."],
  ru: ["Дублировать", "Дублировать событие", "Скопировано из «{title}». Перед сохранением выберите новую дату.", "Новая дата", "Показывать вместе с оригиналом как одну серию", "Отмечено: в поиске обе даты будут на одной карточке. Не отмечено: у каждого события своя карточка."],
  sk: ["Duplikovať", "Duplikovať podujatie", "Skopírované z „{title}“. Pred uložením vyberte nový dátum.", "Nový dátum", "Zobraziť spolu s originálom ako jednu sériu", "Zaškrtnuté: vyhľadávanie zobrazí jednu kartu pre oba termíny. Nezaškrtnuté: každé podujatie má vlastnú kartu."],
  sl: ["Podvoji", "Podvoji dogodek", "Kopirano iz »{title}«. Pred shranjevanjem izberite nov datum.", "Nov datum", "Prikaži skupaj z izvirnikom kot eno serijo", "Označeno: iskanje prikaže eno kartico za oba datuma. Neoznačeno: vsak dogodek dobi svojo kartico."],
  sr: ["Dupliraj", "Dupliraj događaj", "Kopirano iz „{title}”. Izaberite novi datum pre čuvanja.", "Novi datum", "Prikaži zajedno sa originalom kao jednu seriju", "Označeno: pretraga prikazuje jednu karticu za oba datuma. Neoznačeno: svaki događaj dobija svoju karticu."],
  sv: ["Duplicera", "Duplicera evenemang", "Kopierat från ”{title}”. Välj ett nytt datum innan du sparar.", "Nytt datum", "Visa tillsammans med originalet som en serie", "Markerad: sökningen visar ett kort för båda datumen. Omarkerad: varje evenemang får ett eget kort."],
  th: ["ทำซ้ำ", "ทำซ้ำกิจกรรม", "คัดลอกจาก “{title}” เลือกวันที่ใหม่ก่อนบันทึก", "วันที่ใหม่", "แสดงร่วมกับต้นฉบับเป็นซีรีส์เดียวกัน", "เมื่อเลือก: การค้นหาจะแสดงการ์ดเดียวสำหรับทั้งสองวัน เมื่อไม่เลือก: แต่ละกิจกรรมจะมีการ์ดของตัวเอง"],
  tr: ["Kopyala", "Etkinliği kopyala", "“{title}” etkinliğinden kopyalandı. Kaydetmeden önce yeni bir tarih seçin.", "Yeni tarih", "Orijinalle birlikte tek bir seri olarak göster", "İşaretli: arama her iki tarih için tek bir kart gösterir. İşaretsiz: her etkinliğin kendi kartı olur."],
  uk: ["Дублювати", "Дублювати подію", "Скопійовано з «{title}». Перед збереженням виберіть нову дату.", "Нова дата", "Показувати разом з оригіналом як одну серію", "Позначено: у пошуку обидві дати будуть на одній картці. Не позначено: кожна подія має власну картку."],
  vi: ["Nhân bản", "Nhân bản sự kiện", "Đã sao chép từ “{title}”. Hãy chọn ngày mới trước khi lưu.", "Ngày mới", "Hiển thị cùng sự kiện gốc như một chuỗi", "Khi chọn: tìm kiếm hiển thị một thẻ cho cả hai ngày. Khi bỏ chọn: mỗi sự kiện có thẻ riêng."],
  zh: ["复制", "复制活动", "已从“{title}”复制。保存前请选择新日期。", "新日期", "与原活动合并显示为同一系列", "勾选：搜索中两个日期显示为一张卡片。不勾选：每个活动各有一张卡片。"],
  zu: ["Phinda", "Phinda umcimbi", "Kukopishwe ku-“{title}”. Khetha usuku olusha ngaphambi kokulondoloza.", "Usuku olusha", "Bonisa kanye nowokuqala njengochungechunge olulodwa", "Uma kumakiwe: ukusesha kukhombisa ikhadi elilodwa lazo zombili izinsuku. Uma kungamakiwe: umcimbi ngamunye uthola ikhadi lawo."],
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

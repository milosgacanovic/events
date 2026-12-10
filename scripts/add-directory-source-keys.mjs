#!/usr/bin/env node
// Adds the admin-only "directory source" checkbox label + hint (host form).
// Inserted after manage.hostForm.createHost (keeps alphabetical order).
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const messagesDir = path.join(__dirname, "../apps/web/i18n/messages");
const ANCHOR = "manage.hostForm.createHost";
const LABEL = "manage.hostForm.directorySource";
const HINT = "manage.hostForm.directorySourceHint";

const T = {
  en: ["Directory source, not an organizer", "A listing site that stands in for many unrelated organizers. Its name is left out of event titles and structured data, and its page is hidden from search engines."],
  ar: ["مصدر دليل، وليس منظِّمًا", "موقع قوائم ينوب عن منظمين كثيرين لا علاقة بينهم. لا يظهر اسمه في عناوين الفعاليات ولا في البيانات المنظَّمة، وتُخفى صفحته عن محركات البحث."],
  cs: ["Zdroj z adresáře, ne pořadatel", "Katalogový web, který zastupuje mnoho nesouvisejících pořadatelů. Jeho název se neuvádí v názvech akcí ani ve strukturovaných datech a jeho stránka je skrytá před vyhledávači."],
  da: ["Katalogkilde, ikke en arrangør", "Et katalogsite, der står for mange uafhængige arrangører. Navnet udelades af begivenhedstitler og strukturerede data, og siden skjules for søgemaskiner."],
  de: ["Verzeichnisquelle, kein Veranstalter", "Eine Verzeichnisseite, die für viele unabhängige Veranstalter steht. Ihr Name erscheint nicht in Veranstaltungstiteln und strukturierten Daten, und ihre Seite wird vor Suchmaschinen verborgen."],
  el: ["Πηγή καταλόγου, όχι διοργανωτής", "Ιστότοπος καταλόγου που αντιπροσωπεύει πολλούς άσχετους διοργανωτές. Το όνομά του παραλείπεται από τους τίτλους εκδηλώσεων και τα δομημένα δεδομένα και η σελίδα του κρύβεται από τις μηχανές αναζήτησης."],
  es: ["Fuente de directorio, no organizador", "Un sitio de listados que representa a muchos organizadores sin relación entre sí. Su nombre no aparece en los títulos de eventos ni en los datos estructurados, y su página se oculta a los buscadores."],
  fi: ["Hakemistolähde, ei järjestäjä", "Listaussivusto, joka edustaa monia toisistaan riippumattomia järjestäjiä. Sen nimi jätetään pois tapahtumien otsikoista ja rakenteisesta datasta, ja sen sivu piilotetaan hakukoneilta."],
  fr: ["Source annuaire, pas un organisateur", "Un site d’annuaire qui représente de nombreux organisateurs sans lien entre eux. Son nom n’apparaît pas dans les titres d’événements ni dans les données structurées, et sa page est masquée aux moteurs de recherche."],
  he: ["מקור מדריך, לא מארגן", "אתר רישומים שמייצג מארגנים רבים שאינם קשורים זה לזה. שמו אינו מופיע בכותרות האירועים ובנתונים המובנים, והדף שלו מוסתר ממנועי חיפוש."],
  hi: ["निर्देशिका स्रोत, आयोजक नहीं", "एक लिस्टिंग साइट जो कई असंबंधित आयोजकों का प्रतिनिधित्व करती है। इसका नाम इवेंट शीर्षकों और संरचित डेटा में नहीं दिखाया जाता, और इसका पेज सर्च इंजनों से छिपा रहता है।"],
  hr: ["Izvor iz imenika, nije organizator", "Stranica s popisima koja zastupa mnogo nepovezanih organizatora. Njezin naziv izostavlja se iz naslova događaja i strukturiranih podataka, a stranica je skrivena od tražilica."],
  hu: ["Címtárforrás, nem szervező", "Listázó oldal, amely sok, egymástól független szervezőt képvisel. A neve nem jelenik meg az eseménycímekben és a strukturált adatokban, az oldala pedig rejtve marad a keresők elől."],
  id: ["Sumber direktori, bukan penyelenggara", "Situs daftar yang mewakili banyak penyelenggara yang tidak saling terkait. Namanya tidak dicantumkan di judul acara dan data terstruktur, dan halamannya disembunyikan dari mesin pencari."],
  is: ["Skráarheimild, ekki skipuleggjandi", "Skráarvefur sem stendur fyrir marga ótengda skipuleggjendur. Nafn hans er ekki haft í titlum viðburða né í skipulögðum gögnum og síða hans er falin leitarvélum."],
  it: ["Fonte di directory, non un organizzatore", "Un sito di elenchi che rappresenta molti organizzatori non collegati tra loro. Il suo nome è omesso dai titoli degli eventi e dai dati strutturati, e la sua pagina è nascosta ai motori di ricerca."],
  ja: ["ディレクトリ情報源（主催者ではない）", "多数の無関係な主催者の代わりに掲載している一覧サイトです。名前はイベントのタイトルや構造化データに含まれず、ページは検索エンジンに表示されません。"],
  ka: ["კატალოგის წყარო და არა ორგანიზატორი", "კატალოგის საიტი, რომელიც ბევრ ერთმანეთთან დაუკავშირებელ ორგანიზატორს წარმოადგენს. მისი სახელი არ ჩანს ღონისძიებების სათაურებსა და სტრუქტურირებულ მონაცემებში, ხოლო გვერდი დამალულია საძიებო სისტემებისგან."],
  ko: ["디렉터리 출처, 주최자 아님", "서로 관련 없는 여러 주최자를 대신하는 목록 사이트입니다. 이름은 이벤트 제목과 구조화된 데이터에서 빠지고, 페이지는 검색 엔진에 노출되지 않습니다."],
  nl: ["Bron uit een overzichtssite, geen organisator", "Een overzichtssite die voor veel losse organisatoren staat. De naam wordt weggelaten uit evenementtitels en gestructureerde gegevens, en de pagina wordt verborgen voor zoekmachines."],
  no: ["Katalogkilde, ikke en arrangør", "Et katalognettsted som står for mange urelaterte arrangører. Navnet utelates fra arrangementstitler og strukturerte data, og siden skjules for søkemotorer."],
  pl: ["Źródło katalogowe, nie organizator", "Serwis katalogowy, który reprezentuje wielu niepowiązanych organizatorów. Jego nazwa jest pomijana w tytułach wydarzeń i danych strukturalnych, a strona jest ukryta przed wyszukiwarkami."],
  pt: ["Fonte de diretório, não um organizador", "Um site de listagens que representa muitos organizadores sem relação entre si. O nome é omitido dos títulos dos eventos e dos dados estruturados, e a página fica oculta dos motores de busca."],
  ro: ["Sursă de director, nu organizator", "Un site de listări care reprezintă mulți organizatori fără legătură între ei. Numele său este omis din titlurile evenimentelor și din datele structurate, iar pagina este ascunsă de motoarele de căutare."],
  ru: ["Источник-каталог, не организатор", "Сайт-каталог, который представляет многих не связанных между собой организаторов. Его название не указывается в заголовках событий и структурированных данных, а страница скрыта от поисковых систем."],
  sk: ["Zdroj z adresára, nie organizátor", "Katalógový web, ktorý zastupuje mnoho nesúvisiacich organizátorov. Jeho názov sa neuvádza v názvoch podujatí ani v štruktúrovaných dátach a jeho stránka je skrytá pred vyhľadávačmi."],
  sl: ["Vir iz imenika, ne organizator", "Spletno mesto s seznami, ki zastopa veliko nepovezanih organizatorjev. Njegovo ime je izpuščeno iz naslovov dogodkov in strukturiranih podatkov, njegova stran pa je skrita pred iskalniki."],
  sr: ["Izvor iz imenika, nije organizator", "Sajt sa spiskovima koji zastupa mnogo nepovezanih organizatora. Njegov naziv se izostavlja iz naslova događaja i strukturiranih podataka, a stranica je skrivena od pretraživača."],
  sv: ["Katalogkälla, inte en arrangör", "En katalogsajt som står för många orelaterade arrangörer. Namnet utelämnas i evenemangstitlar och strukturerad data, och sidan döljs för sökmotorer."],
  th: ["แหล่งข้อมูลไดเรกทอรี ไม่ใช่ผู้จัด", "เว็บไซต์รวมรายการที่เป็นตัวแทนของผู้จัดจำนวนมากที่ไม่เกี่ยวข้องกัน ชื่อนี้จะไม่แสดงในชื่อกิจกรรมและข้อมูลที่มีโครงสร้าง และหน้าของแหล่งนี้จะถูกซ่อนจากเครื่องมือค้นหา"],
  tr: ["Dizin kaynağı, düzenleyici değil", "Birbiriyle ilgisi olmayan birçok düzenleyicinin yerine geçen bir listeleme sitesi. Adı etkinlik başlıklarında ve yapılandırılmış verilerde yer almaz, sayfası arama motorlarından gizlenir."],
  uk: ["Джерело-каталог, не організатор", "Сайт-каталог, що представляє багатьох не пов’язаних між собою організаторів. Його назва не вказується в заголовках подій і структурованих даних, а сторінка прихована від пошукових систем."],
  vi: ["Nguồn danh bạ, không phải nhà tổ chức", "Một trang danh bạ đại diện cho nhiều nhà tổ chức không liên quan với nhau. Tên của trang không xuất hiện trong tiêu đề sự kiện và dữ liệu có cấu trúc, và trang của nó bị ẩn khỏi công cụ tìm kiếm."],
  zh: ["目录来源，非主办方", "代表众多互不相关主办方的列表网站。其名称不会出现在活动标题和结构化数据中，其页面也不会被搜索引擎收录。"],
  zu: ["Umthombo wohlu, hhayi umhleli", "Isayithi yohlu emele abahleli abaningi abangahlobene. Igama layo alifakwa ezihlokweni zemicimbi nasedatheni ehlelekile, futhi ikhasi layo lifihliwe ezinjinini zokusesha."],
};

const files = fs.readdirSync(messagesDir).filter((f) => f.endsWith(".json"));
let updated = 0;
for (const file of files) {
  const locale = file.replace(/\.json$/, "");
  const pair = T[locale];
  if (!pair) throw new Error(`No translation for ${locale}`);
  const filePath = path.join(messagesDir, file);
  const entries = Object.entries(JSON.parse(fs.readFileSync(filePath, "utf-8")));
  let changed = false;
  let after = entries.findIndex(([k]) => k === ANCHOR);
  for (const [key, value] of [[LABEL, pair[0]], [HINT, pair[1]]]) {
    const existing = entries.findIndex(([k]) => k === key);
    if (existing >= 0) {
      if (entries[existing][1] !== value) { entries[existing][1] = value; changed = true; }
      after = existing;
      continue;
    }
    const at = after >= 0 ? after + 1 : entries.length;
    entries.splice(at, 0, [key, value]);
    after = at;
    changed = true;
  }
  if (!changed) continue;
  fs.writeFileSync(filePath, JSON.stringify(Object.fromEntries(entries), null, 2) + "\n");
  updated++;
}
console.log(`Done: ${updated} of ${files.length} locale files updated.`);

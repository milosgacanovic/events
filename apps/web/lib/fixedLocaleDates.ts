// Generated from ICU 78.2 (the server's Node) by the date-format comparison of
// 2026-12-17. Chromium ships no date data for these languages and falls back
// to US English ("Dec 17, 2026"), so dates rendered in the browser would
// differ from the server's. For these languages both sides use this table.
// Keys: y = with year, ny = without year, wy/wny = with weekday.
// Weekdays start on Sunday.

export type FixedDateStyle = { template: string; months: string[]; weekdays?: string[] };
export type FixedDateLocale = Record<"y" | "ny" | "wy" | "wny", FixedDateStyle>;

export const FIXED_DATE_LOCALES: Record<string, FixedDateLocale> = {
  "is": {
    "y": {
      "template": "{day}. {month} {year}",
      "months": [
        "jan.",
        "feb.",
        "mar.",
        "apr.",
        "maí",
        "jún.",
        "júl.",
        "ágú.",
        "sep.",
        "okt.",
        "nóv.",
        "des."
      ]
    },
    "ny": {
      "template": "{day}. {month}",
      "months": [
        "jan.",
        "feb.",
        "mar.",
        "apr.",
        "maí",
        "jún.",
        "júl.",
        "ágú.",
        "sep.",
        "okt.",
        "nóv.",
        "des."
      ]
    },
    "wy": {
      "template": "{weekday}, {day}. {month} {year}",
      "months": [
        "jan.",
        "feb.",
        "mar.",
        "apr.",
        "maí",
        "jún.",
        "júl.",
        "ágú.",
        "sep.",
        "okt.",
        "nóv.",
        "des."
      ],
      "weekdays": [
        "sun.",
        "mán.",
        "þri.",
        "mið.",
        "fim.",
        "fös.",
        "lau."
      ]
    },
    "wny": {
      "template": "{weekday}, {day}. {month}",
      "months": [
        "jan.",
        "feb.",
        "mar.",
        "apr.",
        "maí",
        "jún.",
        "júl.",
        "ágú.",
        "sep.",
        "okt.",
        "nóv.",
        "des."
      ],
      "weekdays": [
        "sun.",
        "mán.",
        "þri.",
        "mið.",
        "fim.",
        "fös.",
        "lau."
      ]
    }
  },
  "ka": {
    "y": {
      "template": "{day} {month}. {year}",
      "months": [
        "იან",
        "თებ",
        "მარ",
        "აპრ",
        "მაი",
        "ივნ",
        "ივლ",
        "აგვ",
        "სექ",
        "ოქტ",
        "ნოე",
        "დეკ"
      ]
    },
    "ny": {
      "template": "{day} {month}",
      "months": [
        "იან",
        "თებ",
        "მარ",
        "აპრ",
        "მაი",
        "ივნ",
        "ივლ",
        "აგვ",
        "სექ",
        "ოქტ",
        "ნოე",
        "დეკ"
      ]
    },
    "wy": {
      "template": "{weekday}, {day} {month}. {year}",
      "months": [
        "იან",
        "თებ",
        "მარ",
        "აპრ",
        "მაი",
        "ივნ",
        "ივლ",
        "აგვ",
        "სექ",
        "ოქტ",
        "ნოე",
        "დეკ"
      ],
      "weekdays": [
        "კვი",
        "ორშ",
        "სამ",
        "ოთხ",
        "ხუთ",
        "პარ",
        "შაბ"
      ]
    },
    "wny": {
      "template": "{weekday}, {day} {month}",
      "months": [
        "იან",
        "თებ",
        "მარ",
        "აპრ",
        "მაი",
        "ივნ",
        "ივლ",
        "აგვ",
        "სექ",
        "ოქტ",
        "ნოე",
        "დეკ"
      ],
      "weekdays": [
        "კვი",
        "ორშ",
        "სამ",
        "ოთხ",
        "ხუთ",
        "პარ",
        "შაბ"
      ]
    }
  },
  "zu": {
    "y": {
      "template": "{month} {day}, {year}",
      "months": [
        "Jan",
        "Feb",
        "Mas",
        "Eph",
        "Mey",
        "Jun",
        "Jul",
        "Aga",
        "Sep",
        "Okt",
        "Nov",
        "Dis"
      ]
    },
    "ny": {
      "template": "{month} {day}",
      "months": [
        "Jan",
        "Feb",
        "Mas",
        "Eph",
        "Mey",
        "Jun",
        "Jul",
        "Aga",
        "Sep",
        "Okt",
        "Nov",
        "Dis"
      ]
    },
    "wy": {
      "template": "{weekday}, {month} {day}, {year}",
      "months": [
        "Jan",
        "Feb",
        "Mas",
        "Eph",
        "Mey",
        "Jun",
        "Jul",
        "Aga",
        "Sep",
        "Okt",
        "Nov",
        "Dis"
      ],
      "weekdays": [
        "Son",
        "Mso",
        "Bil",
        "Tha",
        "Sin",
        "Hla",
        "Mgq"
      ]
    },
    "wny": {
      "template": "{weekday}, {month} {day}",
      "months": [
        "Jan",
        "Feb",
        "Mas",
        "Eph",
        "Mey",
        "Jun",
        "Jul",
        "Aga",
        "Sep",
        "Okt",
        "Nov",
        "Dis"
      ],
      "weekdays": [
        "Son",
        "Mso",
        "Bil",
        "Tha",
        "Sin",
        "Hla",
        "Mgq"
      ]
    }
  }
};

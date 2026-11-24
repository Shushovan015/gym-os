import { writeFileSync } from "node:fs";
import converter from "nepali-date-converter";

const { default: NepaliDate, dateConfigMap } = converter;
const years = Object.keys(dateConfigMap).map(Number);
const two = (value) => String(value).padStart(2, "0");
const starts = Object.fromEntries(years.map((year) => [year, Array.from({ length: 12 }, (_, month) => {
  const ad = new NepaliDate(year, month, 1).getAD();
  return `${ad.year}-${two(ad.month + 1)}-${two(ad.date)}`;
})]));
writeFileSync(new URL("../backend/src/bs-month-starts.json", import.meta.url),
  "{\n" + Object.entries(starts).map(([year, dates]) => `  "${year}": ${JSON.stringify(dates)}`).join(",\n") + "\n}\n");

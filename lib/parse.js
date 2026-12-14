// Pure HTML parsers for TeachAssist pages. No network here, so they can be tested offline.
import * as cheerio from "cheerio";

export const BASE = "https://ta.yrdsb.ca";
export const LIST_URL = `${BASE}/live/students/listReports.php`;

const CATEGORY_PATTERNS = [
  ["knowledge_understanding", /knowledge|understanding|^k\s*\/?\s*u$/i],
  ["thinking", /thinking|^t$/i],
  ["communication", /communication|^c$/i],
  ["application", /application|^a$/i],
  ["final_culminating", /final|culminating|^f$/i],
  ["other", /other|^o$/i],
];

const MARK_RE = /(-?\d+(?:\.\d+)?)\s*\/\s*(\d+(?:\.\d+)?)(?:\s*=\s*(-?\d+(?:\.\d+)?)\s*%)?/;
const WEIGHT_RE = /weight\s*=\s*(\d+(?:\.\d+)?)/i;
const PCT_RE = /(\d+(?:\.\d+)?)\s*%/;
const DATE_RE = /\d{4}-\d{2}-\d{2}/g;
const COURSE_CODE_RE = /\b([A-Z]{3}[0-9][A-Z0-9]{1,3}(?:-[A-Z0-9]{1,3})?)\b/;

const clean = (s) => (s || "").replace(/\s+/g, " ").trim();
const num = (s) => {
  const n = parseFloat(s);
  return Number.isFinite(n) ? n : null;
};
const round2 = (n) => Math.round(n * 100) / 100;

// Text of an element with block boundaries turned into spaces (cheerio's .text() glues <br> words).
function text($, el) {
  const $el = $(el).clone();
  $el.find("br").replaceWith(" ");
  $el.find("td,th,div,p,tr").each((_, e) => {
    $(e).prepend(" ").append(" ");
  });
  return clean($el.text());
}

export function categoryKey(header) {
  const h = (header || "").trim();
  for (const [key, pat] of CATEGORY_PATTERNS) if (pat.test(h)) return key;
  return null;
}

/** Remove null / empty values so only data the site actually showed is returned. */
export function prune(v) {
  if (Array.isArray(v)) {
    return v.map(prune).filter((x) => !isEmpty(x));
  }
  if (v && typeof v === "object") {
    const out = {};
    for (const [k, val] of Object.entries(v)) {
      const p = prune(val);
      if (!isEmpty(p)) out[k] = p;
    }
    return out;
  }
  return v;
}
function isEmpty(x) {
  return (
    x === null || x === undefined || x === "" ||
    (Array.isArray(x) && x.length === 0) ||
    (typeof x === "object" && !Array.isArray(x) && Object.keys(x).length === 0)
  );
}

// --------------------------------------------------------------------------
// Course list page (listReports.php)
// --------------------------------------------------------------------------
export function parseCourseList(html) {
  const $ = cheerio.load(html);
  const result = { student: {}, courses: [] };

  const pageText = text($, "body");
  for (const pat of [
    /Student Reports? for[:\s]+([A-Za-z][A-Za-z'\-. ]+?)(?:\s{2,}|Course|$)/,
    /Welcome,?\s+([A-Za-z][A-Za-z'\-. ]+?)(?:\s{2,}|\(|Course|Log|$)/,
    /Student:\s*([A-Za-z][A-Za-z'\-. ]+?)(?:\s{2,}|Course|$)/,
  ]) {
    const m = pageText.match(pat);
    if (m) {
      result.student.full_name = m[1].trim();
      break;
    }
  }

  $("tr").each((_, row) => {
    const cells = $(row).children("td").toArray();
    if (cells.length < 2) return;
    const first = text($, cells[0]);
    const codeM = first.match(COURSE_CODE_RE);
    if (!codeM || !first.includes(":")) return;

    const course = { course_code: codeM[1] };
    let namePart = first.split(":").slice(1).join(":");
    namePart = namePart.split(/\bBlock\b/i)[0].trim();
    course.course_name = namePart || null;
    const bm = first.match(/Block:?\s*([A-Za-z0-9]+)/i);
    if (bm) course.block = bm[1];
    const rm = first.match(/rm\.?\s*([A-Za-z0-9\-]+)/i);
    if (rm) course.room = rm[1];

    const rest = cells.slice(1);
    const allRest = rest.map((c) => text($, c)).join(" ");
    const dates = allRest.match(DATE_RE) || [];
    if (dates[0]) course.start_date = dates[0];
    if (dates[1]) course.end_date = dates[1];

    for (const [key, pat] of [
      ["current_mark", /current mark\s*=\s*(\d+(?:\.\d+)?)\s*%/i],
      ["midterm_mark", /mid[\s-]*term mark\s*[:=]\s*(\d+(?:\.\d+)?)\s*%/i],
      ["final_mark", /final mark\s*[:=]\s*(\d+(?:\.\d+)?)\s*%/i],
    ]) {
      const m = allRest.match(pat);
      if (m) course[key] = num(m[1]);
    }
    const markTxt = text($, rest[rest.length - 1]);
    if (["current_mark", "midterm_mark", "final_mark"].some((k) => k in course)) {
      course.status = "mark_available";
    } else if (/Please see teacher/i.test(markTxt)) {
      course.status = "mark_hidden";
      course.status_message = markTxt;
    }
    if ("current_mark" in course) course.official_displayed_mark = course.current_mark;

    const link = $(row).find('a[href*="viewReport.php"]').first();
    if (link.length) {
      const href = link.attr("href");
      const u = new URL(href, LIST_URL);
      course.report_url = u.toString();
      if (u.searchParams.get("subject_id")) course.course_id = u.searchParams.get("subject_id");
      if (u.searchParams.get("student_id")) result.student.student_id = u.searchParams.get("student_id");
    }
    result.courses.push(course);
  });

  return result;
}

// --------------------------------------------------------------------------
// Course report page (viewReport.php)
// --------------------------------------------------------------------------
function parseMarkCell($, td, category) {
  const marks = [];
  let inner = $(td).find("td").toArray();
  if (inner.length === 0) inner = [td];
  for (const cell of inner) {
    const t = text($, cell);
    if (!t) continue;
    const entry = { category };
    const m = t.match(MARK_RE);
    if (m) {
      entry.points_earned = num(m[1]);
      entry.points_possible = num(m[2]);
      if (m[3] !== undefined) entry.percentage = num(m[3]);
      else if (entry.points_possible) entry.percentage = round2((entry.points_earned / entry.points_possible) * 100);
    } else if (/no mark/i.test(t)) {
      entry.status = "no_mark";
    } else {
      continue;
    }
    const w = t.match(WEIGHT_RE);
    if (w) entry.weight = num(w[1]);
    else if (/no weight/i.test(t)) entry.weight = 0;
    marks.push(entry);
  }
  return marks;
}

export function parseReport(html) {
  const $ = cheerio.load(html);
  const report = { assignments: [], categories: {} };

  const h = $("h2, h3").first();
  if (h.length) report.heading = text($, h);

  // ---- assignments table ----
  let assignTable = null;
  $("table").each((_, table) => {
    if (assignTable) return;
    const firstRow = $(table).find("tr").first();
    const hdr = text($, firstRow);
    if (/Assignment/i.test(hdr) && /Knowledge|Thinking|Application/i.test(hdr)) assignTable = table;
  });

  if (assignTable) {
    // Only this table's own rows, not rows of the small tables nested in each mark cell.
    let rows = $(assignTable).children("tr").toArray();
    if (rows.length === 0) rows = $(assignTable).children("tbody").children("tr").toArray();
    const headerCells = $(rows[0]).children("th,td").toArray();
    const columns = headerCells.slice(1).map((c) => categoryKey(text($, c)));

    let i = 1;
    let aid = 0;
    while (i < rows.length) {
      const cells = $(rows[i]).children("td").toArray();
      const name = cells.length ? text($, cells[0]) : "";
      if (!name) {
        i += 1;
        continue;
      }
      aid += 1;
      const a = { assignment_id: aid, name, marks: [] };
      columns.forEach((key, idx) => {
        const td = cells[idx + 1];
        if (key && td) a.marks.push(...parseMarkCell($, td, key));
      });

      const rowspan = parseInt($(cells[0]).attr("rowspan") || "1", 10) || 1;
      if (rowspan > 1 && i + 1 < rows.length) {
        const fb = text($, rows[i + 1]).replace(/^Feedback:?\s*/i, "").trim();
        if (fb) a.feedback = fb;
        i += rowspan;
      } else {
        i += 1;
      }

      if (a.marks.length) {
        a.categories = [...new Set(a.marks.map((m) => m.category))].sort();
        if (a.marks.every((m) => m.status === "no_mark")) {
          a.status = "no_mark";
        } else {
          a.status = "marked";
          let earned = 0;
          let possible = 0;
          for (const m of a.marks) {
            if (m.points_possible != null) {
              earned += m.points_earned;
              possible += m.points_possible;
            }
          }
          if (possible) a.overall_percentage = round2((earned / possible) * 100);
        }
      }
      report.assignments.push(a);
    }
  }

  // ---- category weighting table ----
  let doneWeights = false;
  $("table").each((_, table) => {
    if (doneWeights) return;
    const rows = $(table).find("tr").toArray();
    if (!rows.length || !/Weighting/i.test(text($, rows[0]))) return;
    doneWeights = true;
    const hdrs = $(rows[0]).children("th,td").toArray().map((c) => text($, c).toLowerCase());
    for (const row of rows.slice(1)) {
      const vals = $(row).children("td,th").toArray().map((c) => text($, c));
      if (!vals.length) continue;
      const key = categoryKey(vals[0]);
      if (!key) continue;
      const cat = { label: vals[0] };
      hdrs.slice(1).forEach((hname, idx) => {
        const pm = (vals[idx + 1] || "").match(PCT_RE);
        if (!pm) return;
        const n = num(pm[1]);
        if (hname.includes("course")) cat.course_weighting = n;
        else if (hname.includes("achievement") || hname.includes("student")) cat.student_achievement = n;
        else if (hname.includes("weight")) cat.weighting = n;
      });
      report.categories[key] = cat;
    }
  });

  const big = text($, "body").match(/(?:Term|Course)\s*Mark\s*[:=]?\s*(\d+(?:\.\d+)?)\s*%/i);
  if (big) report.displayed_mark = num(big[1]);

  addCalculations(report);
  return report;
}

/** Recompute category averages and the course mark from the assignments. */
function addCalculations(report) {
  const perCat = {};
  for (const a of report.assignments) {
    for (const m of a.marks) {
      if (m.percentage == null) continue;
      const w = m.weight ?? 1;
      if (!w) continue;
      perCat[m.category] ??= [0, 0];
      perCat[m.category][0] += m.percentage * w;
      perCat[m.category][1] += w;
    }
  }
  const avgs = Object.fromEntries(
    Object.entries(perCat).filter(([, [, w]]) => w).map(([k, [s, w]]) => [k, round2(s / w)])
  );
  if (!Object.keys(avgs).length) return;

  let contrib = 0;
  let wTotal = 0;
  for (const [k, avg] of Object.entries(avgs)) {
    const c = (report.categories[k] ??= {});
    c.calculated_average = avg;
    const w = c.course_weighting ?? c.weighting;
    if (w == null) continue;
    c.weighted_contribution = round2((avg * w) / 100);
    contrib += avg * w;
    wTotal += w;
  }
  if (wTotal) {
    report.calculated_mark = round2(contrib / wTotal);
    report.calculation_method =
      "weighted mean per category by assignment weight; categories combined by TeachAssist " +
      "course weighting, renormalised over categories that have marks";
  }
}

export function dashboard(courses) {
  const marks = courses.map((c) => c.current_mark).filter((m) => typeof m === "number");
  const d = {
    course_count: courses.length,
    courses_with_visible_mark: marks.length,
    overall_average: marks.length ? round2(marks.reduce((a, b) => a + b, 0) / marks.length) : null,
  };
  if (courses.some((c) => c.report)) {
    const assignments = courses.flatMap((c) => c.report?.assignments || []);
    d.assignment_count = assignments.length;
    d.no_mark_assignment_count = assignments.filter((a) => a.status === "no_mark").length;
    d.zero_weight_assignment_count = assignments.filter(
      (a) => a.marks.length && a.marks.every((m) => m.weight === 0)
    ).length;
  }
  return d;
}

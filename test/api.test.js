import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parseCourseList, parseReport, prune } from "../lib/parse.js";
import { TeachAssist } from "../lib/client.js";
import handler from "../api/teachassist.js";

const fx = (n) => readFileSync(new URL(`./fixtures/${n}`, import.meta.url), "utf8");

test("parses the course list", () => {
  const r = parseCourseList(fx("listReports.html"));
  assert.equal(r.student.full_name, "Jane Doe");
  assert.equal(r.student.student_id, "222222");
  assert.equal(r.courses.length, 3);
  const [cs, math, eng] = r.courses;
  assert.equal(cs.course_code, "ICS4U1-01");
  assert.equal(cs.course_name, "Computer Science");
  assert.equal(cs.block, "P1");
  assert.equal(cs.room, "210");
  assert.equal(cs.start_date, "2026-09-02");
  assert.equal(cs.end_date, "2027-01-29");
  assert.equal(cs.current_mark, 92.4);
  assert.equal(cs.course_id, "111111");
  assert.equal(math.status, "mark_hidden");
  assert.equal(math.current_mark, undefined);
  assert.equal(eng.midterm_mark, 81);
  assert.equal(eng.final_mark, 85);
});

test("parses a course report", () => {
  const r = prune(parseReport(fx("viewReport.html")));
  assert.equal(r.assignments.length, 4);
  const [t1, lab, quiz, proj] = r.assignments;
  assert.equal(t1.name, "Unit 1 Test");
  assert.equal(t1.feedback, "Great work on recursion.");
  assert.deepEqual(t1.categories, ["application", "knowledge_understanding", "thinking"]);
  assert.deepEqual(t1.marks[0], {
    category: "knowledge_understanding", points_earned: 18, points_possible: 20, percentage: 90, weight: 4,
  });
  assert.equal(t1.overall_percentage, 87.5);
  assert.equal(lab.marks[0].category, "communication");
  assert.equal(lab.feedback, undefined);
  assert.equal(quiz.marks[0].weight, 0);
  assert.equal(proj.status, "no_mark");

  assert.equal(r.categories.knowledge_understanding.weighting, 25);
  assert.equal(r.categories.knowledge_understanding.course_weighting, 17.5);
  assert.equal(r.categories.knowledge_understanding.student_achievement, 90);
  assert.equal(r.categories.final_culminating.course_weighting, 30);
  // 0-weight quiz must not drag K/U down
  assert.equal(r.categories.knowledge_understanding.calculated_average, 90);
  // (90*17.5 + 80*17.5 + 70*14 + 90*21) / 70 = 83.5
  assert.equal(r.calculated_mark, 83.5);
});

// Fake ta.yrdsb.ca so the full login -> list -> report flow can be tested offline.
function fakeTA({ goodPassword = "pw" } = {}) {
  const calls = [];
  const fetchImpl = async (url, opts) => {
    calls.push({ url, method: opts.method, cookie: opts.headers.Cookie, body: opts.body });
    const u = new URL(url);
    const html = (body, extra = {}) =>
      new Response(body, { status: 200, headers: { "content-type": "text/html", ...extra } });
    if (u.pathname === "/yrdsb/index.php" && opts.method === "GET") {
      return html(fx("login.html"), { "set-cookie": "BNES_session_token=abc; path=/" });
    }
    if (u.pathname === "/yrdsb/index.php" && opts.method === "POST") {
      const p = new URLSearchParams(opts.body);
      if (p.get("password") !== goodPassword) return html(fx("login.html"));
      const h = new Headers({ location: "/live/students/listReports.php?student_id=222222" });
      h.append("set-cookie", "BNES_session_token=tok; path=/");
      return new Response("", { status: 302, headers: h });
    }
    if (u.pathname === "/live/students/listReports.php") {
      if (!opts.headers.Cookie?.includes("BNES_session_token=tok")) return html(fx("login.html"));
      return html(fx("listReports.html"));
    }
    if (u.pathname === "/live/students/viewReport.php") return html(fx("viewReport.html"));
    return new Response("nope", { status: 404 });
  };
  return { fetchImpl, calls };
}

test("full flow: logs in with the site's form, keeps cookies, fetches reports", async () => {
  const { fetchImpl, calls } = fakeTA();
  const data = await new TeachAssist({ fetchImpl }).fetchAll("123456789", "pw");
  assert.deepEqual(data.errors, undefined);
  assert.equal(data.meta.authenticated, true);
  assert.equal(data.student.student_id, "222222");
  assert.equal(data.courses.length, 3);
  assert.equal(data.courses[0].report.calculated_mark, 83.5);
  assert.equal(data.courses[0].report_url, undefined);
  assert.equal(data.dashboard.course_count, 3);
  assert.equal(data.dashboard.overall_average, 92.4);
  assert.equal(data.dashboard.assignment_count, 4);

  const post = calls.find((c) => c.method === "POST");
  const form = new URLSearchParams(post.body);
  assert.equal(form.get("username"), "123456789");
  assert.equal(form.get("subject_id"), "0");
  assert.equal(form.get("submit"), "Login");
  assert.equal(form.get("__ncforminfo"), "TOKEN123");
  assert.match(post.cookie, /BNES_session_token=abc/);
  // the cookie set by the login redirect must be sent on the list page
  assert.match(calls.find((c) => c.url.includes("listReports")).cookie, /BNES_session_token=tok/);
  // only one course has a report link
  assert.equal(calls.filter((c) => c.url.includes("viewReport")).length, 1);
});

test("full flow: wrong password gives AUTH_FAILED", async () => {
  const { fetchImpl } = fakeTA();
  const data = await new TeachAssist({ fetchImpl }).fetchAll("123456789", "wrong");
  assert.equal(data.meta.authenticated, false);
  assert.equal(data.errors[0].code, "AUTH_FAILED");
  assert.equal(data.status, 401);
  assert.equal(data.courses, undefined);
});

function mockRes() {
  return {
    statusCode: 200, headers: {}, body: undefined,
    setHeader(k, v) { this.headers[k] = v; },
    status(c) { this.statusCode = c; return this; },
    json(b) { this.body = b; return this; },
    end() { return this; },
  };
}

test("handler rejects GET and missing credentials", async () => {
  let res = mockRes();
  await handler({ method: "GET" }, res);
  assert.equal(res.statusCode, 405);
  res = mockRes();
  await handler({ method: "POST", body: { username: "x" } }, res);
  assert.equal(res.statusCode, 400);
  assert.equal(res.headers["Cache-Control"], "no-store");
});

test("network errors include the underlying cause", async () => {
  const fetchImpl = async () => {
    const err = new TypeError("fetch failed");
    err.cause = Object.assign(new Error("socket hang up"), { code: "ECONNRESET" });
    throw err;
  };
  const data = await new TeachAssist({ fetchImpl }).fetchAll("u", "p");
  assert.equal(data.errors[0].code, "NETWORK_ERROR");
  assert.match(data.errors[0].message, /fetch failed \(ECONNRESET: socket hang up\)/);
  assert.equal(data.status, 504);
});

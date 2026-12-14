// Logs in to TeachAssist the same way a browser does (GET login page, submit its
// form, follow redirects, keep cookies) and fetches the pages it can see.
import * as cheerio from "cheerio";
import { BASE, LIST_URL, parseCourseList, parseReport, dashboard, prune } from "./parse.js";

const LOGIN_URL = `${BASE}/yrdsb/index.php`;
const USER_AGENT =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36";

export class TAError extends Error {
  constructor(code, message, status = 502) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

class CookieJar {
  constructor() {
    this.cookies = new Map(); // name -> { value, expires }
  }
  store(res) {
    const list = typeof res.headers.getSetCookie === "function" ? res.headers.getSetCookie() : [];
    for (const raw of list) {
      const [pair, ...attrs] = raw.split(";");
      const eq = pair.indexOf("=");
      if (eq < 0) continue;
      const name = pair.slice(0, eq).trim();
      const value = pair.slice(eq + 1).trim();
      let expires = null;
      for (const a of attrs) {
        const [k, v] = a.split("=").map((s) => s && s.trim());
        if (/^expires$/i.test(k) && v) expires = new Date(v);
        if (/^max-age$/i.test(k) && v) expires = new Date(Date.now() + Number(v) * 1000);
      }
      if (value === "" || value === "deleted") this.cookies.delete(name);
      else this.cookies.set(name, { value, expires });
    }
  }
  get(name) {
    return this.cookies.get(name)?.value;
  }
  header() {
    return [...this.cookies].map(([k, v]) => `${k}=${v.value}`).join("; ");
  }
  earliestExpiry() {
    const ds = [...this.cookies.values()].map((c) => c.expires).filter((d) => d && !isNaN(d));
    return ds.length ? new Date(Math.min(...ds)).toISOString() : null;
  }
}

export class TeachAssist {
  constructor({ timeoutMs = 15000, fetchImpl = globalThis.fetch } = {}) {
    this.jar = new CookieJar();
    this.timeoutMs = timeoutMs;
    this.fetch = fetchImpl;
    this.studentId = null;
    this.listHtml = null;
  }

  /** One request with cookies; follows redirects manually so every Set-Cookie is kept. */
  async request(url, { method = "GET", body } = {}) {
    let current = url;
    let m = method;
    let b = body;
    for (let hop = 0; hop < 8; hop++) {
      let res;
      try {
        res = await this.fetch(current, {
          method: m,
          body: b,
          redirect: "manual",
          signal: AbortSignal.timeout(this.timeoutMs),
          headers: {
            "User-Agent": USER_AGENT,
            Accept: "text/html,application/xhtml+xml",
            ...(b ? { "Content-Type": "application/x-www-form-urlencoded" } : {}),
            ...(this.jar.header() ? { Cookie: this.jar.header() } : {}),
          },
        });
      } catch (e) {
        // undici hides the real reason (ECONNRESET, timeout, TLS...) in e.cause
        const cause = e.cause ? ` (${[e.cause.code, e.cause.message].filter(Boolean).join(": ")})` : "";
        throw new TAError("NETWORK_ERROR", `Could not reach TeachAssist: ${e.message}${cause}`, 504);
      }
      this.jar.store(res);
      const loc = res.headers.get("location");
      if (res.status >= 300 && res.status < 400 && loc) {
        current = new URL(loc, current).toString();
        m = "GET";
        b = undefined;
        continue;
      }
      if (res.status >= 400) throw new TAError("HTTP_ERROR", `TeachAssist returned HTTP ${res.status}`);
      return { url: current, html: await res.text() };
    }
    throw new TAError("HTTP_ERROR", "Too many redirects from TeachAssist");
  }

  async login(username, password) {
    const page = await this.request(LOGIN_URL);
    const $ = cheerio.load(page.html);

    // Fill in the site's own login form.
    const form = $("form").filter((_, f) => $(f).find('input[type="password"]').length > 0).first();
    const data = new URLSearchParams();
    let action = LOGIN_URL;
    let userField = "username";
    let passField = "password";
    if (form.length) {
      action = new URL(form.attr("action") || page.url, page.url).toString();
      form.find("input").each((_, inp) => {
        const name = $(inp).attr("name");
        if (!name) return;
        const type = ($(inp).attr("type") || "text").toLowerCase();
        if (type === "password") passField = name;
        else if (type === "text" || type === "email") userField = name;
        else if (type === "hidden" || type === "submit") data.set(name, $(inp).attr("value") || "");
      });
    }
    data.set(userField, username);
    data.set(passField, password);

    const res = await this.request(action, { method: "POST", body: data.toString() });
    // Success = TeachAssist redirected us to the student's report list. (The site sits
    // behind a firewall that renames/encrypts cookies to BNES_*, so cookies can't be read
    // for the student id; it comes from the redirect URL or the page's own links.)
    const onList = /listReports/i.test(res.url);
    const hasLoginForm = /type=["']?password/i.test(res.html);
    if (!onList || hasLoginForm) {
      throw new TAError("AUTH_FAILED", "TeachAssist rejected the username or password.", 401);
    }
    this.studentId = new URL(res.url).searchParams.get("student_id");
    this.listHtml = res.html;
  }

  async courseListHtml() {
    if (this.listHtml) return this.listHtml;
    const res = await this.request(`${LIST_URL}?student_id=${encodeURIComponent(this.studentId)}`);
    if (/type=["']?password/i.test(res.html)) {
      throw new TAError("SESSION_EXPIRED", "Session expired; TeachAssist sent the login page.", 401);
    }
    return res.html;
  }

  async fetchAll(username, password, { includeReports = true } = {}) {
    const out = {
      meta: { data_source: BASE, retrieved_at: new Date().toISOString(), authenticated: false },
      errors: [],
    };
    try {
      await this.login(username, password);
      out.meta.authenticated = true;
      out.meta.session_expires_at = this.jar.earliestExpiry();

      const listing = parseCourseList(await this.courseListHtml());
      out.student = { ...listing.student };
      out.student.student_id ??= this.studentId;
      const courses = listing.courses;
      if (!courses.length) {
        out.errors.push({ code: "PARSE_ERROR", message: "No courses found on the course list page." });
      }

      if (includeReports) {
        // Reports are independent pages; load them a couple at a time to stay polite.
        const queue = courses.filter((c) => c.report_url);
        const worker = async () => {
          for (let c = queue.shift(); c; c = queue.shift()) {
            try {
              c.report = parseReport((await this.request(c.report_url)).html);
            } catch (e) {
              out.errors.push({ code: e.code || "PARSE_ERROR", message: e.message, course: c.course_code });
            }
          }
        };
        await Promise.all([worker(), worker()]);
      }
      for (const c of courses) delete c.report_url;

      out.courses = courses;
      out.dashboard = dashboard(courses);
      out.meta.last_successful_sync_at = new Date().toISOString();
    } catch (e) {
      out.errors.push({ code: e.code || "INTERNAL_ERROR", message: e.message });
      out.status = e.status || 500;
    }
    return prune(out);
  }
}

# teachassist-api

A Vercel serverless endpoint that logs in to **YRDSB TeachAssist** (`ta.yrdsb.ca`) with *your own*
student credentials, the same way a browser does, and returns what the site shows as JSON.

TeachAssist has no official API. This endpoint loads the real login page, submits its form
(including the hidden anti-bot token), follows redirects with cookies, then reads the
course list and each course report page.

> Unofficial and not affiliated with YRDSB. Use it only with your own account. If TeachAssist
> changes its HTML, the parser may need updating.

## Deploy

[![Deploy with Vercel](https://vercel.com/button)](https://vercel.com/new/clone?repository-url=https://github.com/orangetheorange/teachassist-api)

Or from the command line:

```bash
npm i -g vercel && vercel deploy --prod
```

There's no configuration. Vercel picks up `api/teachassist.js` as a Node function (Node 20+).

## Use

```bash
curl -X POST https://<your-app>.vercel.app/api/teachassist \
  -H "Content-Type: application/json" \
  -d '{"username":"123456789","password":"your-password"}'
```

| Body field        | Required | Notes                                                      |
|-------------------|----------|------------------------------------------------------------|
| `username`        | yes      | Your TeachAssist username (student number)                 |
| `password`        | yes      | Your TeachAssist password                                  |
| `include_reports` | no       | `false` = course list only (one page load, faster)         |

Credentials go **only in the POST body** (never the URL). They aren't stored or logged, and
responses are sent with `Cache-Control: no-store`. Anyone who runs a deployment can still see
what passes through it, so deploy your own copy instead of sending your password to someone else's.

**Status codes:** `200` OK · `400` missing username/password · `401` login rejected / session expired ·
`405` not POST · `502`/`504` TeachAssist unreachable or erroring.

## Response

Only data TeachAssist actually displays is returned. Empty or missing fields are left out
instead of being sent as `null`.

```jsonc
{
  "meta": {
    "data_source": "https://ta.yrdsb.ca",
    "retrieved_at": "2026-12-13T19:02:11.000Z",
    "authenticated": true,
    "last_successful_sync_at": "2026-12-13T19:02:13.000Z"
    // "session_expires_at" only if TeachAssist sets an expiring cookie
  },
  "student": { "student_id": "222222", "full_name": "Jane Doe" },
  "courses": [
    {
      "course_code": "ICS4U1-01",
      "course_name": "Computer Science",
      "block": "P1",
      "room": "210",
      "start_date": "2026-09-02",
      "end_date": "2027-01-29",
      "current_mark": 92.4,            // also midterm_mark / final_mark when shown
      "official_displayed_mark": 92.4,
      "status": "mark_available",      // or "mark_hidden" + status_message
      "course_id": "111111",
      "report": {
        "heading": "ICS4U1-01",
        "assignments": [
          {
            "assignment_id": 1,        // position on the page (TeachAssist has no assignment ids)
            "name": "Unit 1 Test",
            "marks": [
              { "category": "knowledge_understanding", "points_earned": 18,
                "points_possible": 20, "percentage": 90, "weight": 4 }
            ],
            "categories": ["knowledge_understanding"],
            "status": "marked",        // or "no_mark"
            "overall_percentage": 87.5,
            "feedback": "Great work on recursion."
          }
        ],
        "categories": {
          "knowledge_understanding": {
            "label": "Knowledge/Understanding",
            "weighting": 25, "course_weighting": 17.5, "student_achievement": 90,
            "calculated_average": 90, "weighted_contribution": 15.75
          }
          // thinking, communication, application, other, final_culminating
        },
        "calculated_mark": 83.5,
        "calculation_method": "..."
      }
    }
  ],
  "dashboard": {
    "course_count": 3,
    "courses_with_visible_mark": 1,
    "overall_average": 92.4,
    "assignment_count": 4,
    "no_mark_assignment_count": 1,
    "zero_weight_assignment_count": 1
  }
  // "errors": [{ "code": "AUTH_FAILED", "message": "..." }] only when something went wrong
}
```

Error codes: `AUTH_FAILED`, `SESSION_EXPIRED`, `NETWORK_ERROR`, `HTTP_ERROR`, `PARSE_ERROR`,
`BAD_REQUEST`, `METHOD_NOT_ALLOWED`, `INTERNAL_ERROR`.

## Not included (TeachAssist doesn't show it)

Timetables, attendance/absences/lates, school calendar, holidays, PA days, exam dates, teacher
names and emails, rubrics, assignment due/submission dates, school name/code, grade level,
preferred name, and pagination. These aren't on the student pages, so they're left out
rather than made up.

## Develop

```bash
npm install
npm test
```

The tests run the parsers on sample pages and run the whole login → course list → report flow
against a fake TeachAssist server, so they need no real account.

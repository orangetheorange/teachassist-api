// Vercel serverless function: POST /api/teachassist
// Body (JSON): { "username": "...", "password": "...", "include_reports": true }
// Credentials go in the POST body only (never the URL) and are not stored or logged.
import { TeachAssist } from "../lib/client.js";

export default async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");

  if (req.method === "OPTIONS") {
    res.setHeader("Allow", "POST, OPTIONS");
    return res.status(204).end();
  }
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST, OPTIONS");
    return res.status(405).json({
      errors: [{ code: "METHOD_NOT_ALLOWED", message: "Use POST with a JSON body: { username, password }." }],
    });
  }

  let body = req.body;
  if (typeof body === "string") {
    try {
      body = JSON.parse(body);
    } catch {
      body = null;
    }
  }
  const username = body?.username?.toString().trim();
  const password = body?.password?.toString();
  if (!username || !password) {
    return res.status(400).json({
      errors: [{ code: "BAD_REQUEST", message: "JSON body must include username and password." }],
    });
  }

  const data = await new TeachAssist().fetchAll(username, password, {
    includeReports: body.include_reports !== false,
  });
  const status = data.status || 200;
  delete data.status;
  return res.status(status).json(data);
}
